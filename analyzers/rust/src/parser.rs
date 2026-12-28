use crate::cache::{
    file_stat, load_cache, read_project_cache_meta, save_cache, sha256_hex, CachedFileEntry,
};
use crate::discover::{scan_lines_and_comments, SourceFile};
use crate::graph::tokenize_for_clones;
use crate::model::{Diagnostic, Location, MemberFact, ParameterFact};
use proc_macro2::Span;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use syn::spanned::Spanned;
use syn::visit::{self, Visit};
use syn::{
    Attribute, BinOp, Block, Expr, ExprCall, ExprClosure, ExprForLoop, ExprIf, ExprLoop, ExprMatch,
    ExprMethodCall, ExprPath, ExprWhile, Fields, FnArg, GenericArgument, GenericParam, Generics,
    ImplItem, Item, ItemEnum, ItemImpl, ItemStatic, ItemStruct, ItemTrait,
    ItemUnion, Lit, Pat, PathArguments, ReturnType, Signature, Stmt, TraitItem, Type, UseTree,
    Visibility,
};

#[derive(Debug, Clone)]
pub struct ParsedProject {
    pub files: Vec<ParsedFile>,
    pub modules: BTreeMap<String, ParsedModule>,
    pub types: BTreeMap<String, ParsedType>,
    pub functions: BTreeMap<String, ParsedFunction>,
    pub diagnostics: Vec<Diagnostic>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParsedFile {
    pub rel_path: String,
    pub module_id: String,
    pub lines: usize,
    pub loc: usize,
    pub parsed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParsedModule {
    pub id: String,
    pub name: String,
    pub files: BTreeSet<String>,
    pub loc: usize,
    pub imports: Vec<(String, Location)>, // raw use path segments joined by "::"
    pub imported_aliases: BTreeMap<String, String>, // short_name -> full use path
    pub global_mutables: Vec<(String, Location, bool)>, // (name, loc, is_synced)
    pub conc_async: BTreeSet<String>,
    pub conc_threads: BTreeSet<String>,
    pub conc_channels: BTreeSet<String>,
    pub conc_reactive: BTreeSet<String>,
    pub conc_locks: BTreeSet<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParsedType {
    pub id: String,
    pub name: String,
    pub module: String,
    pub kind: String, // "struct" | "enum" | "trait"
    pub is_abstract: bool,
    pub location: Location,
    pub lines: usize,
    pub type_parameters: Vec<String>,
    pub members: Vec<ParsedMember>,
    pub super_types: Vec<(String, Location)>, // traits implemented or supertraits
    pub has_mut_self_method: bool,
    pub has_interior_mutability: bool,
    pub raw_refs: Vec<RawRef>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParsedMember {
    pub fact: MemberFact,
    pub raw_target: Option<String>,
    pub location: Location,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RawRef {
    pub target: String,
    pub kind: String, // "call" | "type-ref" | "inheritance"
    pub location: Location,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParsedFunction {
    pub id: String,
    pub name: String,
    pub module: String,
    pub owner_type: Option<String>,
    pub kind: String, // "function" | "method"
    pub visibility: String,
    pub location: Location,
    pub lines: usize,
    pub parameters: Vec<ParameterFact>,
    #[allow(dead_code)]
    pub param_types: BTreeMap<String, String>, // param_name -> raw type name
    pub return_type_name: Option<String>,
    pub is_static: bool,
    pub is_abstract: bool,
    #[allow(dead_code)]
    pub is_async: bool,
    pub has_mut_self: bool,
    pub has_body: bool,
    pub cyclomatic: usize,
    pub max_nesting: usize,
    pub halstead_volume: Option<f64>,
    pub maintainability_index: Option<f64>,
    pub hof_order: usize,
    pub lambda_nesting: usize,
    pub lambda_arg_count: usize,
    pub type_tests: BTreeSet<String>,
    pub raw_refs: Vec<RawRef>,
    pub own_fields: BTreeSet<String>,
    pub foreign_fields: Vec<(String, String)>, // (target_type_raw, field_name)
    pub own_method_calls: BTreeSet<String>,
    pub called_names: BTreeSet<String>,
    pub project_call_depths: Vec<(String, usize, usize)>,
    pub pure_local_ok: bool,
    // Complexity estimates
    pub time_degree: Option<usize>,
    pub time_log_factor: Option<usize>,
    pub time_exponential: bool,
    pub time_from_recursion_or_while: bool,
    pub space_degree: usize,
    pub allocation_depth: usize,
    pub alloc_sites: Vec<(usize, String, Location, bool)>, // (depth, label, loc, is_lambda)
    pub materialize_sites: Vec<(String, Location)>,
    pub quadratic_sites: Vec<(String, String, String, Location)>, // (kind, op, target, loc)
    // Concurrency & extra rule sites
    pub blocking_in_async: Vec<(String, Location)>,
    pub unobserved_spawns: Vec<(String, Location)>,
    pub await_in_loop: Vec<Location>,
    pub lock_across_await: Vec<(String, Location)>,
    pub complex_conditions: Vec<(usize, Location)>,
    pub secrets: Vec<(String, bool, Location)>, // (name, looks_like_credential, loc)
    pub sql_injections: Vec<Location>,
    pub not_implemented: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CachedFileData {
    pub file: ParsedFile,
    pub modules: BTreeMap<String, ParsedModule>,
    pub types: BTreeMap<String, ParsedType>,
    pub functions: BTreeMap<String, ParsedFunction>,
    pub diagnostics: Vec<Diagnostic>,
    pub pending_impls: Vec<CachedImpl>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CachedImpl {
    pub rel_path: String,
    pub module_id: String,
    pub self_ty_name: String,
    pub trait_ref: Option<(String, Location)>,
    pub methods: Vec<CachedImplMethod>,
    pub consts: Vec<ParsedMember>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CachedImplMethod {
    pub func: ParsedFunction,
    pub saw_async: bool,
    pub saw_threads: bool,
    pub saw_channels: bool,
    pub saw_reactive: bool,
    pub saw_locks: bool,
}

#[derive(Debug, Clone, Default)]
struct ConcurrencySignals {
    saw_async: bool,
    saw_threads: bool,
    saw_channels: bool,
    saw_reactive: bool,
    saw_locks: bool,
}

pub fn parse_single_file(sf: &SourceFile) -> CachedFileData {
    let mut data = CachedFileData {
        file: ParsedFile {
            rel_path: sf.rel_path.clone(),
            module_id: sf.module_id.clone(),
            lines: sf.lines,
            loc: sf.loc,
            parsed: true,
        },
        modules: BTreeMap::new(),
        types: BTreeMap::new(),
        functions: BTreeMap::new(),
        diagnostics: Vec::new(),
        pending_impls: Vec::new(),
    };

    match syn::parse_file(&sf.content) {
        Ok(ast) => {
            ensure_module(&mut data.modules, &sf.module_id, &sf.rel_path, sf.loc);
            collect_items(&ast.items, sf, &sf.module_id, &mut data);
        }
        Err(err) => {
            data.file.parsed = false;
            data.diagnostics.push(Diagnostic {
                level: "error".to_string(),
                message: format!("Failed to parse Rust file: {}", err),
                file: Some(sf.rel_path.clone()),
                code: Some("parse-error".to_string()),
            });
        }
    }

    data
}

pub fn assemble_project(files: &[CachedFileData]) -> ParsedProject {
    let mut project = ParsedProject {
        files: Vec::with_capacity(files.len()),
        modules: BTreeMap::new(),
        types: BTreeMap::new(),
        functions: BTreeMap::new(),
        diagnostics: Vec::new(),
    };

    for cfd in files {
        project.files.push(cfd.file.clone());
        project.diagnostics.extend(cfd.diagnostics.iter().cloned());

        for (id, fm) in &cfd.modules {
            let entry = project.modules.entry(id.clone()).or_insert_with(|| ParsedModule {
                id: fm.id.clone(),
                name: fm.name.clone(),
                files: BTreeSet::new(),
                loc: 0,
                imports: Vec::new(),
                imported_aliases: BTreeMap::new(),
                global_mutables: Vec::new(),
                conc_async: BTreeSet::new(),
                conc_threads: BTreeSet::new(),
                conc_channels: BTreeSet::new(),
                conc_reactive: BTreeSet::new(),
                conc_locks: BTreeSet::new(),
            });
            let mut added_file = false;
            for fp in &fm.files {
                if entry.files.insert(fp.clone()) {
                    added_file = true;
                }
            }
            if added_file {
                entry.loc += fm.loc;
            }
            entry.imports.extend(fm.imports.iter().cloned());
            for (k, v) in &fm.imported_aliases {
                entry.imported_aliases.insert(k.clone(), v.clone());
            }
            entry.global_mutables.extend(fm.global_mutables.iter().cloned());
            entry.conc_async.extend(fm.conc_async.iter().cloned());
            entry.conc_threads.extend(fm.conc_threads.iter().cloned());
            entry.conc_channels.extend(fm.conc_channels.iter().cloned());
            entry.conc_reactive.extend(fm.conc_reactive.iter().cloned());
            entry.conc_locks.extend(fm.conc_locks.iter().cloned());
        }

        for (id, t) in &cfd.types {
            project.types.insert(id.clone(), t.clone());
        }

        for (id, func) in &cfd.functions {
            if func.owner_type.is_some() {
                project.functions.insert(id.clone(), func.clone());
            } else {
                let mut f = func.clone();
                let base_id = format!("{}::{}", f.module, f.name);
                let mut unique_id = base_id.clone();
                let mut n = 2usize;
                while project.functions.contains_key(&unique_id) {
                    unique_id = format!("{}~{}", base_id, n);
                    n += 1;
                }
                f.id = unique_id.clone();
                project.functions.insert(unique_id, f);
            }
        }
    }

    // Attach impl blocks to project types in deterministic file/AST order.
    let type_lookup: BTreeMap<(String, String), String> = project
        .types
        .values()
        .map(|t| ((t.module.clone(), t.name.clone()), t.id.clone()))
        .collect();
    let short_type_lookup: BTreeMap<String, Vec<String>> = {
        let mut m: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for t in project.types.values() {
            m.entry(t.name.clone()).or_default().push(t.id.clone());
        }
        m
    };

    for cfd in files {
        for ci in &cfd.pending_impls {
            if ci.self_ty_name.is_empty() {
                continue;
            }
            let target_type_id = type_lookup
                .get(&(ci.module_id.clone(), ci.self_ty_name.clone()))
                .cloned()
                .or_else(|| {
                    short_type_lookup
                        .get(&ci.self_ty_name)
                        .and_then(|v| if v.len() == 1 { v.first().cloned() } else { None })
                });

            let Some(type_id) = target_type_id else {
                continue;
            };

            if let Some((trait_name, loc)) = &ci.trait_ref {
                if let Some(t) = project.types.get_mut(&type_id) {
                    t.super_types.push((trait_name.clone(), loc.clone()));
                }
            }

            let owner_module = project
                .types
                .get(&type_id)
                .map(|t| t.module.clone())
                .unwrap_or_else(|| ci.module_id.clone());

            for cm in &ci.methods {
                let mut func = cm.func.clone();
                let base_id = format!("{}::{}", type_id, func.name);
                func.module = owner_module.clone();
                func.owner_type = Some(type_id.clone());

                if let Some(m) = project.modules.get_mut(&owner_module) {
                    if cm.saw_async {
                        m.conc_async.insert(base_id.clone());
                    }
                    if cm.saw_threads {
                        m.conc_threads.insert(base_id.clone());
                    }
                    if cm.saw_channels {
                        m.conc_channels.insert(base_id.clone());
                    }
                    if cm.saw_reactive {
                        m.conc_reactive.insert(base_id.clone());
                    }
                    if cm.saw_locks {
                        m.conc_locks.insert(base_id.clone());
                    }
                }

                if func.has_mut_self {
                    if let Some(t) = project.types.get_mut(&type_id) {
                        t.has_mut_self_method = true;
                    }
                }

                // Disambiguate duplicate method names (e.g. trait impl vs inherent)
                let mut unique_id = base_id.clone();
                let mut n = 2usize;
                while project.functions.contains_key(&unique_id) {
                    unique_id = format!("{}~{}", base_id, n);
                    n += 1;
                }
                func.id = unique_id.clone();
                project.functions.insert(unique_id, func);
            }

            if !ci.consts.is_empty() {
                if let Some(t) = project.types.get_mut(&type_id) {
                    t.members.extend(ci.consts.iter().cloned());
                }
            }
        }
    }

    project
}

pub fn parse_project(source_files: &[SourceFile]) -> ParsedProject {
    let parsed_files: Vec<CachedFileData> = source_files.iter().map(parse_single_file).collect();
    assemble_project(&parsed_files)
}

pub fn parse_project_with_cache(
    file_paths: Vec<(String, PathBuf, String)>,
    root_dir: &Path,
    cache_dir: &Path,
    changed: Option<&BTreeSet<String>>,
    min_clone_tokens: usize,
) -> (ParsedProject, Vec<SourceFile>, BTreeMap<String, Vec<(u32, usize)>>) {
    let (crate_name, has_src_dir) = read_project_cache_meta(root_dir);
    let mut cache = load_cache(
        cache_dir,
        crate_name.as_deref(),
        has_src_dir,
        min_clone_tokens,
    );
    let mut existing_files = std::mem::take(&mut cache.files);
    let mut new_files: BTreeMap<String, CachedFileEntry> = BTreeMap::new();
    let mut source_files: Vec<SourceFile> = Vec::with_capacity(file_paths.len());
    let mut dirty = false;

    for (rel_path, abs_path, module_id) in file_paths {
        let is_changed = changed.map(|s| s.contains(&rel_path)).unwrap_or(false);
        let stat = file_stat(&abs_path);

        let fast_hit = !is_changed
            && matches!(
                (stat, existing_files.get(&rel_path)),
                (Some((size, mtime_ns)), Some(entry))
                    if entry.size == size
                        && entry.mtime_ns == mtime_ns
                        && entry.module_id == module_id
            );

        if fast_hit {
            let entry = existing_files.remove(&rel_path).unwrap();
            source_files.push(SourceFile {
                rel_path: rel_path.clone(),
                abs_path,
                content: String::new(),
                module_id,
                lines: entry.lines,
                loc: entry.loc,
                suppressions: entry.suppressions.clone(),
                todo_comments: entry.todo_comments.clone(),
            });
            new_files.insert(rel_path, entry);
            continue;
        }

        let content = fs::read_to_string(&abs_path).unwrap_or_default();
        let content_hash = sha256_hex(content.as_bytes());
        let (size, mtime_ns) = stat.unwrap_or((0, 0));

        let hash_hit = matches!(
            existing_files.get(&rel_path),
            Some(entry) if entry.content_hash == content_hash && entry.module_id == module_id
        );

        if hash_hit {
            let mut entry = existing_files.remove(&rel_path).unwrap();
            if entry.size != size || entry.mtime_ns != mtime_ns {
                entry.size = size;
                entry.mtime_ns = mtime_ns;
                dirty = true;
            }
            source_files.push(SourceFile {
                rel_path: rel_path.clone(),
                abs_path,
                content: String::new(),
                module_id,
                lines: entry.lines,
                loc: entry.loc,
                suppressions: entry.suppressions.clone(),
                todo_comments: entry.todo_comments.clone(),
            });
            new_files.insert(rel_path, entry);
            continue;
        }

        let (lines, loc, suppressions, todo_comments) = scan_lines_and_comments(&content);
        let clone_tokens = if min_clone_tokens > 0 && content.len() >= min_clone_tokens {
            tokenize_for_clones(&content)
        } else {
            Vec::new()
        };
        let mut sf = SourceFile {
            rel_path: rel_path.clone(),
            abs_path,
            content,
            module_id: module_id.clone(),
            lines,
            loc,
            suppressions: suppressions.clone(),
            todo_comments: todo_comments.clone(),
        };
        let data = parse_single_file(&sf);
        sf.content = String::new();

        new_files.insert(
            rel_path,
            CachedFileEntry {
                content_hash,
                module_id,
                size,
                mtime_ns,
                lines,
                loc,
                suppressions,
                todo_comments,
                clone_tokens,
                data,
            },
        );
        source_files.push(sf);
        dirty = true;
    }

    if !existing_files.is_empty() {
        dirty = true;
    }

    cache.files = new_files;
    if dirty {
        save_cache(cache_dir, &cache);
    }

    let mut parsed_files = Vec::with_capacity(cache.files.len());
    let mut clone_tokens_map = BTreeMap::new();
    for (rel_path, entry) in cache.files {
        parsed_files.push(entry.data);
        clone_tokens_map.insert(rel_path, entry.clone_tokens);
    }

    let project = assemble_project(&parsed_files);
    (project, source_files, clone_tokens_map)
}

fn ensure_module(
    modules: &mut BTreeMap<String, ParsedModule>,
    id: &str,
    rel_path: &str,
    loc: usize,
) {
    let entry = modules.entry(id.to_string()).or_insert_with(|| {
        let name = id.rsplit("::").next().unwrap_or(id).to_string();
        ParsedModule {
            id: id.to_string(),
            name,
            files: BTreeSet::new(),
            loc: 0,
            imports: Vec::new(),
            imported_aliases: BTreeMap::new(),
            global_mutables: Vec::new(),
            conc_async: BTreeSet::new(),
            conc_threads: BTreeSet::new(),
            conc_channels: BTreeSet::new(),
            conc_reactive: BTreeSet::new(),
            conc_locks: BTreeSet::new(),
        }
    });
    if entry.files.insert(rel_path.to_string()) {
        entry.loc += loc;
    }
}

fn collect_items(
    items: &[Item],
    sf: &SourceFile,
    module_id: &str,
    data: &mut CachedFileData,
) {
    for item in items {
        match item {
            Item::Mod(m) => {
                if has_cfg_test_attr(&m.attrs) {
                    continue;
                }
                if let Some((_, sub_items)) = &m.content {
                    let sub_id = format!("{}::{}", module_id, m.ident);
                    let sub_loc = count_span_lines(m.span());
                    ensure_module(&mut data.modules, &sub_id, &sf.rel_path, sub_loc);
                    collect_items(sub_items, sf, &sub_id, data);
                }
            }
            Item::Use(u) => {
                let loc = span_to_loc(&sf.rel_path, u.span());
                let mut paths = Vec::new();
                flatten_use_tree(&u.tree, "", &mut paths);
                if let Some(m) = data.modules.get_mut(module_id) {
                    for (full, alias) in paths {
                        m.imports.push((full.clone(), loc.clone()));
                        if let Some(short) = alias {
                            m.imported_aliases.insert(short, full.clone());
                        }
                        record_concurrency_path(&full, &full, m);
                    }
                }
            }
            Item::Struct(s) => {
                let parsed =
                    parse_struct(s, &sf.rel_path, module_id, data.modules.get_mut(module_id));
                data.types.insert(parsed.id.clone(), parsed);
            }
            Item::Union(u) => {
                let parsed = parse_union(u, &sf.rel_path, module_id);
                data.types.insert(parsed.id.clone(), parsed);
            }
            Item::Enum(e) => {
                let parsed = parse_enum(e, &sf.rel_path, module_id);
                data.types.insert(parsed.id.clone(), parsed);
            }
            Item::Trait(tr) => {
                let (parsed, methods) =
                    parse_trait(tr, sf, module_id, data.modules.get_mut(module_id));
                data.types.insert(parsed.id.clone(), parsed);
                for f in methods {
                    data.functions.insert(f.id.clone(), f);
                }
            }
            Item::Impl(imp) => {
                if !has_cfg_test_attr(&imp.attrs) {
                    let cached_imp = parse_impl_block(imp, sf, module_id);
                    if !cached_imp.self_ty_name.is_empty() {
                        data.pending_impls.push(cached_imp);
                    }
                }
            }
            Item::Fn(f) => {
                if has_test_attr(&f.attrs) || has_cfg_test_attr(&f.attrs) {
                    continue;
                }
                let vis = vis_to_str(&f.vis);
                let mut func = analyze_function(
                    &f.sig,
                    Some(&f.block),
                    &sf.rel_path,
                    &sf.content,
                    module_id,
                    None,
                    "function",
                    &vis,
                    data.modules.get_mut(module_id),
                );
                let base_id = func.id.clone();
                let mut unique_id = base_id.clone();
                let mut n = 2usize;
                while data.functions.contains_key(&unique_id) {
                    unique_id = format!("{}~{}", base_id, n);
                    n += 1;
                }
                func.id = unique_id.clone();
                data.functions.insert(unique_id, func);
            }
            Item::Static(st) => {
                handle_static(st, &sf.rel_path, module_id, data.modules.get_mut(module_id));
            }
            _ => {}
        }
    }
}

fn parse_impl_block(imp: &ItemImpl, sf: &SourceFile, module_id: &str) -> CachedImpl {
    let self_ty_name = type_short_name(&imp.self_ty);
    if self_ty_name.is_empty() {
        return CachedImpl {
            rel_path: sf.rel_path.clone(),
            module_id: module_id.to_string(),
            self_ty_name,
            trait_ref: None,
            methods: Vec::new(),
            consts: Vec::new(),
        };
    }

    let trait_ref = imp
        .trait_
        .as_ref()
        .map(|(_, path, _)| (path_to_string(path), span_to_loc(&sf.rel_path, path.span())));

    let mut methods = Vec::new();
    let mut consts = Vec::new();

    for item in &imp.items {
        match item {
            ImplItem::Fn(method) => {
                if has_test_attr(&method.attrs) {
                    continue;
                }
                let vis = if trait_ref.is_some() {
                    "public".to_string()
                } else {
                    vis_to_str(&method.vis)
                };
                // Pass a placeholder owner_type (Some) because FnBodyVisitor and analyze_function
                // only test owner_type.is_some()/is_none(); id, module, and owner_type are rebound
                // in assemble_project once the target type is resolved across files.
                let (func, signals) = analyze_function_with_signals(
                    &method.sig,
                    Some(&method.block),
                    &sf.rel_path,
                    &sf.content,
                    module_id,
                    Some("__PENDING_IMPL__"),
                    "method",
                    &vis,
                );
                methods.push(CachedImplMethod {
                    func,
                    saw_async: signals.saw_async,
                    saw_threads: signals.saw_threads,
                    saw_channels: signals.saw_channels,
                    saw_reactive: signals.saw_reactive,
                    saw_locks: signals.saw_locks,
                });
            }
            ImplItem::Const(c) => {
                let loc = span_to_loc(&sf.rel_path, c.ident.span());
                let type_name = type_to_string(&c.ty);
                let (raw_target, is_collection) = extract_type_target(&c.ty);
                consts.push(ParsedMember {
                    fact: MemberFact {
                        name: c.ident.to_string(),
                        kind: "constant".to_string(),
                        visibility: Some(vis_to_str(&c.vis)),
                        type_name: Some(type_name),
                        target_type: None,
                        is_static: Some(false),
                        is_collection: if is_collection { Some(true) } else { None },
                    },
                    raw_target,
                    location: loc,
                });
            }
            _ => {}
        }
    }

    CachedImpl {
        rel_path: sf.rel_path.clone(),
        module_id: module_id.to_string(),
        self_ty_name,
        trait_ref,
        methods,
        consts,
    }
}

fn handle_static(
    st: &ItemStatic,
    rel_path: &str,
    module_id: &str,
    module: Option<&mut ParsedModule>,
) {
    let Some(m) = module else {
        return;
    };
    let name = st.ident.to_string();
    let ty_str = type_to_string(&st.ty);
    let is_mut = !matches!(st.mutability, syn::StaticMutability::None);
    let has_sync = is_sync_type(&ty_str);
    let is_interior_mut = has_sync
        || ty_str.contains("OnceLock")
        || ty_str.contains("LazyLock")
        || ty_str.contains("Cell");
    if has_sync {
        m.conc_locks.insert(format!("{}::{}", module_id, name));
    }
    if is_mut || is_interior_mut {
        let loc = span_to_loc(rel_path, st.ident.span());
        m.global_mutables.push((name, loc, has_sync));
    }
}

fn parse_struct(
    s: &ItemStruct,
    rel_path: &str,
    module_id: &str,
    mut module: Option<&mut ParsedModule>,
) -> ParsedType {
    let name = s.ident.to_string();
    let id = format!("{}::{}", module_id, name);
    let sig_start = s.struct_token.span().start().line;
    let end_line = s.span().end().line;
    let loc = Location {
        file: rel_path.to_string(),
        start_line: sig_start,
        start_column: Some(s.struct_token.span().start().column + 1),
        end_line: Some(end_line),
        end_column: Some(s.span().end().column + 1),
    };
    let lines = end_line.saturating_sub(sig_start) + 1;
    let type_parameters = extract_type_params(&s.generics);

    let mut members = Vec::new();
    let mut raw_refs = Vec::new();
    let mut has_interior_mut = false;

    match &s.fields {
        Fields::Named(named) => {
            for field in &named.named {
                let fname = field
                    .ident
                    .as_ref()
                    .map(|i| i.to_string())
                    .unwrap_or_default();
                let floc = span_to_loc(rel_path, field.span());
                let tname = type_to_string(&field.ty);
                if is_interior_mut_type(&tname) {
                    has_interior_mut = true;
                }
                if is_sync_type(&tname) {
                    if let Some(m) = module.as_deref_mut() {
                        m.conc_locks.insert(format!("{}::{}", id, fname));
                    }
                }
                let (raw_target, is_collection) = extract_type_target(&field.ty);
                collect_type_refs(&field.ty, rel_path, &mut raw_refs);
                members.push(ParsedMember {
                    fact: MemberFact {
                        name: fname,
                        kind: "field".to_string(),
                        visibility: Some(vis_to_str(&field.vis)),
                        type_name: Some(tname),
                        target_type: None,
                        is_static: Some(false),
                        is_collection: if is_collection { Some(true) } else { None },
                    },
                    raw_target,
                    location: floc,
                });
            }
        }
        Fields::Unnamed(unnamed) => {
            for (idx, field) in unnamed.unnamed.iter().enumerate() {
                let floc = span_to_loc(rel_path, field.span());
                let tname = type_to_string(&field.ty);
                if is_interior_mut_type(&tname) {
                    has_interior_mut = true;
                }
                let (raw_target, is_collection) = extract_type_target(&field.ty);
                collect_type_refs(&field.ty, rel_path, &mut raw_refs);
                members.push(ParsedMember {
                    fact: MemberFact {
                        name: idx.to_string(),
                        kind: "field".to_string(),
                        visibility: Some(vis_to_str(&field.vis)),
                        type_name: Some(tname),
                        target_type: None,
                        is_static: Some(false),
                        is_collection: if is_collection { Some(true) } else { None },
                    },
                    raw_target,
                    location: floc,
                });
            }
        }
        Fields::Unit => {}
    }

    ParsedType {
        id,
        name,
        module: module_id.to_string(),
        kind: "struct".to_string(),
        is_abstract: false,
        location: loc,
        lines,
        type_parameters,
        members,
        super_types: Vec::new(),
        has_mut_self_method: false,
        has_interior_mutability: has_interior_mut,
        raw_refs,
    }
}

fn parse_union(u: &ItemUnion, rel_path: &str, module_id: &str) -> ParsedType {
    let name = u.ident.to_string();
    let id = format!("{}::{}", module_id, name);
    let sig_start = u.union_token.span().start().line;
    let end_line = u.span().end().line;
    let loc = Location {
        file: rel_path.to_string(),
        start_line: sig_start,
        start_column: Some(u.union_token.span().start().column + 1),
        end_line: Some(end_line),
        end_column: Some(u.span().end().column + 1),
    };
    let mut members = Vec::new();
    let mut raw_refs = Vec::new();
    for field in &u.fields.named {
        let fname = field
            .ident
            .as_ref()
            .map(|i| i.to_string())
            .unwrap_or_default();
        let floc = span_to_loc(rel_path, field.span());
        let tname = type_to_string(&field.ty);
        let (raw_target, is_collection) = extract_type_target(&field.ty);
        collect_type_refs(&field.ty, rel_path, &mut raw_refs);
        members.push(ParsedMember {
            fact: MemberFact {
                name: fname,
                kind: "field".to_string(),
                visibility: Some(vis_to_str(&field.vis)),
                type_name: Some(tname),
                target_type: None,
                is_static: Some(false),
                is_collection: if is_collection { Some(true) } else { None },
            },
            raw_target,
            location: floc,
        });
    }
    ParsedType {
        id,
        name,
        module: module_id.to_string(),
        kind: "struct".to_string(),
        is_abstract: false,
        location: loc,
        lines: end_line.saturating_sub(sig_start) + 1,
        type_parameters: extract_type_params(&u.generics),
        members,
        super_types: Vec::new(),
        has_mut_self_method: false,
        has_interior_mutability: false,
        raw_refs,
    }
}

fn parse_enum(e: &ItemEnum, rel_path: &str, module_id: &str) -> ParsedType {
    let name = e.ident.to_string();
    let id = format!("{}::{}", module_id, name);
    let sig_start = e.enum_token.span().start().line;
    let end_line = e.span().end().line;
    let loc = Location {
        file: rel_path.to_string(),
        start_line: sig_start,
        start_column: Some(e.enum_token.span().start().column + 1),
        end_line: Some(end_line),
        end_column: Some(e.span().end().column + 1),
    };
    let mut members = Vec::new();
    let mut raw_refs = Vec::new();
    for v in &e.variants {
        let vloc = span_to_loc(rel_path, v.span());
        for f in &v.fields {
            collect_type_refs(&f.ty, rel_path, &mut raw_refs);
        }
        members.push(ParsedMember {
            fact: MemberFact {
                name: v.ident.to_string(),
                kind: "literal".to_string(),
                visibility: Some("public".to_string()),
                type_name: None,
                target_type: None,
                is_static: Some(false),
                is_collection: None,
            },
            raw_target: None,
            location: vloc,
        });
    }
    ParsedType {
        id,
        name,
        module: module_id.to_string(),
        kind: "enum".to_string(),
        is_abstract: false,
        location: loc,
        lines: end_line.saturating_sub(sig_start) + 1,
        type_parameters: extract_type_params(&e.generics),
        members,
        super_types: Vec::new(),
        has_mut_self_method: false,
        has_interior_mutability: false,
        raw_refs,
    }
}

fn parse_trait(
    tr: &ItemTrait,
    sf: &SourceFile,
    module_id: &str,
    mut module: Option<&mut ParsedModule>,
) -> (ParsedType, Vec<ParsedFunction>) {
    let name = tr.ident.to_string();
    let id = format!("{}::{}", module_id, name);
    let sig_start = tr.trait_token.span().start().line;
    let end_line = tr.span().end().line;
    let loc = Location {
        file: sf.rel_path.clone(),
        start_line: sig_start,
        start_column: Some(tr.trait_token.span().start().column + 1),
        end_line: Some(end_line),
        end_column: Some(tr.span().end().column + 1),
    };
    let mut super_types = Vec::new();
    for bound in &tr.supertraits {
        if let syn::TypeParamBound::Trait(tb) = bound {
            super_types.push((
                path_to_string(&tb.path),
                span_to_loc(&sf.rel_path, tb.path.span()),
            ));
        }
    }

    let mut members = Vec::new();
    let mut methods = Vec::new();
    for item in &tr.items {
        match item {
            TraitItem::Fn(m) => {
                let func = analyze_function(
                    &m.sig,
                    m.default.as_ref(),
                    &sf.rel_path,
                    &sf.content,
                    module_id,
                    Some(&id),
                    "method",
                    "public",
                    module.as_deref_mut(),
                );
                methods.push(func);
            }
            TraitItem::Const(c) => {
                let cloc = span_to_loc(&sf.rel_path, c.ident.span());
                let tname = type_to_string(&c.ty);
                let (raw_target, is_collection) = extract_type_target(&c.ty);
                members.push(ParsedMember {
                    fact: MemberFact {
                        name: c.ident.to_string(),
                        kind: "constant".to_string(),
                        visibility: Some("public".to_string()),
                        type_name: Some(tname),
                        target_type: None,
                        is_static: Some(false),
                        is_collection: if is_collection { Some(true) } else { None },
                    },
                    raw_target,
                    location: cloc,
                });
            }
            _ => {}
        }
    }

    let parsed = ParsedType {
        id,
        name,
        module: module_id.to_string(),
        kind: "trait".to_string(),
        is_abstract: true,
        location: loc,
        lines: end_line.saturating_sub(sig_start) + 1,
        type_parameters: extract_type_params(&tr.generics),
        members,
        super_types,
        has_mut_self_method: false,
        has_interior_mutability: false,
        raw_refs: Vec::new(),
    };
    (parsed, methods)
}

#[allow(clippy::too_many_arguments)]
fn analyze_function(
    sig: &Signature,
    body: Option<&Block>,
    rel_path: &str,
    source: &str,
    module_id: &str,
    owner_type: Option<&str>,
    kind: &str,
    visibility: &str,
    module: Option<&mut ParsedModule>,
) -> ParsedFunction {
    let (func, signals) = analyze_function_with_signals(
        sig, body, rel_path, source, module_id, owner_type, kind, visibility,
    );
    if let Some(m) = module {
        if signals.saw_async {
            m.conc_async.insert(func.id.clone());
        }
        if signals.saw_threads {
            m.conc_threads.insert(func.id.clone());
        }
        if signals.saw_channels {
            m.conc_channels.insert(func.id.clone());
        }
        if signals.saw_reactive {
            m.conc_reactive.insert(func.id.clone());
        }
        if signals.saw_locks {
            m.conc_locks.insert(func.id.clone());
        }
    }
    func
}

#[allow(clippy::too_many_arguments)]
fn analyze_function_with_signals(
    sig: &Signature,
    body: Option<&Block>,
    rel_path: &str,
    source: &str,
    module_id: &str,
    owner_type: Option<&str>,
    kind: &str,
    visibility: &str,
) -> (ParsedFunction, ConcurrencySignals) {
    let name = sig.ident.to_string();
    let id = match owner_type {
        Some(t) => format!("{}::{}", t, name),
        None => format!("{}::{}", module_id, name),
    };
    let is_async = sig.asyncness.is_some();
    let sig_start = sig.fn_token.span().start().line;
    let end_line = body
        .map(|b| b.span().end().line)
        .unwrap_or_else(|| sig.span().end().line);
    let end_col = body
        .map(|b| b.span().end().column + 1)
        .unwrap_or_else(|| sig.span().end().column + 1);
    let location = Location {
        file: rel_path.to_string(),
        start_line: sig_start,
        start_column: Some(sig.fn_token.span().start().column + 1),
        end_line: Some(end_line),
        end_column: Some(end_col),
    };
    let lines = end_line.saturating_sub(sig_start) + 1;

    let mut has_self = false;
    let mut has_mut_self = false;
    let mut has_mut_param = false;
    let mut parameters = Vec::new();
    let mut param_types = BTreeMap::new();
    let mut raw_refs = Vec::new();
    let mut max_fn_type_depth = 0usize;
    for gp in &sig.generics.params {
        if let GenericParam::Type(tp) = gp {
            let d = bounds_fn_depth(&tp.bounds);
            if d > max_fn_type_depth {
                max_fn_type_depth = d;
            }
        }
    }
    if let Some(wc) = &sig.generics.where_clause {
        for pred in &wc.predicates {
            if let syn::WherePredicate::Type(pt) = pred {
                let d = bounds_fn_depth(&pt.bounds);
                if d > max_fn_type_depth {
                    max_fn_type_depth = d;
                }
            }
        }
    }

    for input in &sig.inputs {
        match input {
            FnArg::Receiver(r) => {
                has_self = true;
                if r.mutability.is_some() {
                    has_mut_self = true;
                }
            }
            FnArg::Typed(pt) => {
                let pname = pat_to_name(&pt.pat);
                let tname = type_to_string(&pt.ty);
                if matches!(&*pt.ty, Type::Reference(r) if r.mutability.is_some()) {
                    has_mut_param = true;
                }
                let d = fn_type_depth(&pt.ty);
                if d > max_fn_type_depth {
                    max_fn_type_depth = d;
                }
                collect_type_refs(&pt.ty, rel_path, &mut raw_refs);
                if let Some(raw_t) = extract_type_target(&pt.ty).0 {
                    param_types.insert(pname.clone(), raw_t);
                }
                parameters.push(ParameterFact {
                    name: pname,
                    type_name: Some(tname),
                });
            }
        }
    }

    let return_type_name = match &sig.output {
        ReturnType::Default => None,
        ReturnType::Type(_, ty) => {
            let s = type_to_string(ty);
            let d = fn_type_depth(ty);
            if d > max_fn_type_depth {
                max_fn_type_depth = d;
            }
            collect_type_refs(ty, rel_path, &mut raw_refs);
            if s == "()" {
                None
            } else {
                Some(s)
            }
        }
    };

    let hof_order = 1 + max_fn_type_depth;
    let is_static = owner_type.is_some() && !has_self;
    let is_abstract = owner_type.is_some() && body.is_none();

    let mut visitor = FnBodyVisitor::new(
        rel_path,
        &name,
        owner_type,
        is_async,
        param_types.clone(),
        !has_mut_self && !has_mut_param && !is_async,
    );

    if let Some(blk) = body {
        visitor.visit_block(blk);
    }

    let signals = ConcurrencySignals {
        saw_async: is_async || visitor.saw_async,
        saw_threads: visitor.saw_threads,
        saw_channels: visitor.saw_channels,
        saw_reactive: visitor.saw_reactive,
        saw_locks: visitor.saw_locks,
    };

    raw_refs.extend(visitor.raw_refs);

    let FnBodyVisitor {
        cyclomatic,
        max_nesting,
        max_time_degree,
        max_time_log,
        max_space_degree,
        max_alloc_depth,
        max_lambda_nesting,
        lambda_arg_count,
        direct_self_calls,
        max_branch_self_calls,
        has_halving_recursion,
        has_memoization,
        saw_while_or_loop,
        pure_local_ok,
        type_tests,
        own_fields,
        foreign_fields,
        own_method_calls,
        called_names,
        project_call_depths,
        alloc_sites,
        materialize_sites,
        quadratic_sites,
        blocking_in_async,
        unobserved_spawns,
        await_in_loop,
        lock_across_await,
        complex_conditions,
        secrets,
        sql_injections,
        ..
    } = visitor;

    // Compute Halstead & Maintainability Index from source slice.
    let (halstead_volume, maintainability_index) = if body.is_some() && lines > 0 {
        let slice = slice_lines(source, sig_start, end_line);
        let v = compute_halstead_volume(&slice);
        let mi = v.map(|vol| {
            let g = cyclomatic as f64;
            let l = lines as f64;
            let raw = (171.0 - 5.2 * vol.ln() - 0.23 * g - 16.2 * l.ln()) * 100.0 / 171.0;
            raw.clamp(0.0, 100.0)
        });
        (v, mi)
    } else {
        (None, None)
    };

    // Compute complexity estimates (timeDegree, timeLogFactor, timeExponential, spaceDegree)
    let (time_degree, time_log_factor, time_exponential, time_from_rec_or_while) = if body.is_none()
    {
        (None, None, false, false)
    } else {
        let mut deg = max_time_degree;
        let mut log_f = max_time_log;
        let mut exp = false;
        let mut from_rec = saw_while_or_loop;

        if direct_self_calls > 0 {
            from_rec = true;
            let c = max_branch_self_calls.max(1);
            if c <= 1 {
                if has_halving_recursion {
                    log_f += 1;
                } else {
                    deg += 1;
                }
            } else if has_halving_recursion {
                deg = deg.max(1);
                log_f += 1;
            } else if has_memoization {
                deg += 1;
            } else {
                exp = true;
            }
        }
        if exp {
            (None, None, true, true)
        } else {
            (Some(deg), Some(log_f), false, from_rec)
        }
    };

    let space_degree = if body.is_none() {
        0
    } else {
        let rec_space = if direct_self_calls > 0 { 1 } else { 0 };
        max_space_degree.max(rec_space)
    };

    let not_implemented = body.map(is_only_unimplemented).unwrap_or(false);

    let func = ParsedFunction {
        id,
        name,
        module: module_id.to_string(),
        owner_type: owner_type.map(|s| s.to_string()),
        kind: kind.to_string(),
        visibility: visibility.to_string(),
        location,
        lines,
        parameters,
        param_types,
        return_type_name,
        is_static,
        is_abstract,
        is_async,
        has_mut_self,
        has_body: body.is_some(),
        cyclomatic,
        max_nesting,
        halstead_volume,
        maintainability_index,
        hof_order,
        lambda_nesting: max_lambda_nesting,
        lambda_arg_count,
        type_tests,
        raw_refs,
        own_fields,
        foreign_fields,
        own_method_calls,
        called_names,
        project_call_depths,
        pure_local_ok,
        time_degree,
        time_log_factor,
        time_exponential,
        time_from_recursion_or_while: time_from_rec_or_while,
        space_degree,
        allocation_depth: max_alloc_depth,
        alloc_sites,
        materialize_sites,
        quadratic_sites,
        blocking_in_async,
        unobserved_spawns,
        await_in_loop,
        lock_across_await,
        complex_conditions,
        secrets,
        sql_injections,
        not_implemented,
    };
    (func, signals)
}

struct FnBodyVisitor<'a> {
    rel_path: &'a str,
    fn_name: &'a str,
    owner_type: Option<&'a str>,
    in_async: bool,
    local_types: BTreeMap<String, String>,
    cyclomatic: usize,
    nesting: usize,
    max_nesting: usize,
    loop_depth: usize,
    effective_loop_deg: usize,
    effective_loop_log: usize,
    max_time_degree: usize,
    max_time_log: usize,
    max_space_degree: usize,
    max_alloc_depth: usize,
    lambda_depth: usize,
    max_lambda_nesting: usize,
    lambda_arg_count: usize,
    direct_self_calls: usize,
    max_branch_self_calls: usize,
    current_branch_self_calls: usize,
    has_halving_recursion: bool,
    has_memoization: bool,
    saw_while_or_loop: bool,
    pure_local_ok: bool,
    // Concurrency
    saw_async: bool,
    saw_threads: bool,
    saw_channels: bool,
    saw_reactive: bool,
    saw_locks: bool,
    held_lock_var: Option<String>,
    // Outputs
    type_tests: BTreeSet<String>,
    raw_refs: Vec<RawRef>,
    own_fields: BTreeSet<String>,
    foreign_fields: Vec<(String, String)>,
    own_method_calls: BTreeSet<String>,
    called_names: BTreeSet<String>,
    project_call_depths: Vec<(String, usize, usize)>,
    alloc_sites: Vec<(usize, String, Location, bool)>,
    materialize_sites: Vec<(String, Location)>,
    quadratic_sites: Vec<(String, String, String, Location)>,
    blocking_in_async: Vec<(String, Location)>,
    unobserved_spawns: Vec<(String, Location)>,
    await_in_loop: Vec<Location>,
    lock_across_await: Vec<(String, Location)>,
    complex_conditions: Vec<(usize, Location)>,
    secrets: Vec<(String, bool, Location)>,
    sql_injections: Vec<Location>,
}

impl<'a> FnBodyVisitor<'a> {
    fn new(
        rel_path: &'a str,
        fn_name: &'a str,
        owner_type: Option<&'a str>,
        in_async: bool,
        local_types: BTreeMap<String, String>,
        pure_local_ok: bool,
    ) -> Self {
        Self {
            rel_path,
            fn_name,
            owner_type,
            in_async,
            local_types,
            cyclomatic: 1,
            nesting: 0,
            max_nesting: 0,
            loop_depth: 0,
            effective_loop_deg: 0,
            effective_loop_log: 0,
            max_time_degree: 0,
            max_time_log: 0,
            max_space_degree: 0,
            max_alloc_depth: 0,
            lambda_depth: 0,
            max_lambda_nesting: 0,
            lambda_arg_count: 0,
            direct_self_calls: 0,
            max_branch_self_calls: 0,
            current_branch_self_calls: 0,
            has_halving_recursion: false,
            has_memoization: false,
            saw_while_or_loop: false,
            pure_local_ok,
            saw_async: in_async,
            saw_threads: false,
            saw_channels: false,
            saw_reactive: false,
            saw_locks: false,
            held_lock_var: None,
            type_tests: BTreeSet::new(),
            raw_refs: Vec::new(),
            own_fields: BTreeSet::new(),
            foreign_fields: Vec::new(),
            own_method_calls: BTreeSet::new(),
            called_names: BTreeSet::new(),
            project_call_depths: Vec::new(),
            alloc_sites: Vec::new(),
            materialize_sites: Vec::new(),
            quadratic_sites: Vec::new(),
            blocking_in_async: Vec::new(),
            unobserved_spawns: Vec::new(),
            await_in_loop: Vec::new(),
            lock_across_await: Vec::new(),
            complex_conditions: Vec::new(),
            secrets: Vec::new(),
            sql_injections: Vec::new(),
        }
    }

    fn record_time(&mut self, deg: usize, log: usize) {
        if deg > self.max_time_degree || (deg == self.max_time_degree && log > self.max_time_log) {
            self.max_time_degree = deg;
            self.max_time_log = log;
        }
    }

    fn push_nesting(&mut self) {
        self.nesting += 1;
        if self.nesting > self.max_nesting {
            self.max_nesting = self.nesting;
        }
    }

    fn pop_nesting(&mut self) {
        self.nesting = self.nesting.saturating_sub(1);
    }

    fn check_condition_complexity(&mut self, expr: &Expr) {
        let ops = count_bool_ops(expr);
        if ops > 0 {
            self.complex_conditions
                .push((ops, span_to_loc(self.rel_path, expr.span())));
        }
    }

    fn check_secret_init(&mut self, name: &str, init: &Expr, span: Span) {
        if let Some(val) = extract_str_literal(init) {
            if !val.is_empty() {
                if looks_like_credential(&val) {
                    self.secrets
                        .push((name.to_string(), true, span_to_loc(self.rel_path, span)));
                } else if looks_like_secret_name(name) && val.len() >= 4 {
                    self.secrets
                        .push((name.to_string(), false, span_to_loc(self.rel_path, span)));
                }
            }
        }
    }
}

impl<'ast, 'a> Visit<'ast> for FnBodyVisitor<'a> {
    fn visit_stmt(&mut self, stmt: &'ast Stmt) {
        match stmt {
            Stmt::Local(local) => {
                let var_name = pat_to_name(&local.pat);
                // Extract declared or inferred type for local variable
                if let Pat::Type(pt) = &local.pat {
                    if let Some(raw_t) = extract_type_target(&pt.ty).0 {
                        self.local_types.insert(var_name.clone(), raw_t);
                    }
                    collect_type_refs(&pt.ty, self.rel_path, &mut self.raw_refs);
                }
                if let Some(init) = &local.init {
                    self.check_secret_init(&var_name, &init.expr, local.span());
                    if let Some(inferred) = infer_expr_type(&init.expr) {
                        self.local_types.entry(var_name.clone()).or_insert(inferred);
                    }
                    // Detect lock guard acquisition: let guard = mutex.lock()...
                    if expr_contains_lock_call(&init.expr) {
                        self.saw_locks = true;
                        self.held_lock_var = Some(var_name);
                    }
                }
                visit::visit_stmt(self, stmt);
            }
            Stmt::Expr(expr, Some(_semi)) => {
                // Check fire-and-forget spawn: tokio::spawn(...); or thread::spawn(...);
                if let Some(spawn_name) = detect_spawn_call(expr) {
                    self.saw_threads = true;
                    self.unobserved_spawns
                        .push((spawn_name, span_to_loc(self.rel_path, expr.span())));
                }
                visit::visit_stmt(self, stmt);
            }
            _ => visit::visit_stmt(self, stmt),
        }
    }

    fn visit_expr_if(&mut self, node: &'ast ExprIf) {
        self.cyclomatic += 1;
        self.check_condition_complexity(&node.cond);
        self.push_nesting();
        let before = self.current_branch_self_calls;
        self.visit_expr(&node.cond);
        self.visit_block(&node.then_branch);
        let then_calls = self.current_branch_self_calls;
        self.pop_nesting();

        if let Some((_, else_expr)) = &node.else_branch {
            self.current_branch_self_calls = before;
            // else if stays at same nesting level
            if let Expr::If(nested_if) = &**else_expr {
                self.visit_expr_if(nested_if);
            } else {
                self.visit_expr(else_expr);
            }
            let else_calls = self.current_branch_self_calls;
            self.current_branch_self_calls = then_calls.max(else_calls);
        }
        if self.current_branch_self_calls > self.max_branch_self_calls {
            self.max_branch_self_calls = self.current_branch_self_calls;
        }
    }

    fn visit_expr_match(&mut self, node: &'ast ExprMatch) {
        self.push_nesting();
        self.visit_expr(&node.expr);
        let before = self.current_branch_self_calls;
        let mut max_arm = before;
        for arm in &node.arms {
            let is_wild = matches!(arm.pat, Pat::Wild(_)) && arm.guard.is_none();
            if !is_wild {
                let alts = count_pat_alternatives(&arm.pat);
                self.cyclomatic += alts;
            }
            // Collect type tests from enum/struct patterns
            collect_pat_type_tests(&arm.pat, &mut self.type_tests);
            self.current_branch_self_calls = before;
            if let Some((_, g)) = &arm.guard {
                self.visit_expr(g);
            }
            self.visit_expr(&arm.body);
            if self.current_branch_self_calls > max_arm {
                max_arm = self.current_branch_self_calls;
            }
        }
        self.current_branch_self_calls = max_arm;
        if max_arm > self.max_branch_self_calls {
            self.max_branch_self_calls = max_arm;
        }
        self.pop_nesting();
    }

    fn visit_expr_for_loop(&mut self, node: &'ast ExprForLoop) {
        self.cyclomatic += 1;
        self.visit_expr(&node.expr);

        let is_const_bound = is_literal_range_or_array(&node.expr);
        let inc_deg = if is_const_bound { 0 } else { 1 };

        self.push_nesting();
        self.loop_depth += 1;
        self.effective_loop_deg += inc_deg;
        self.record_time(self.effective_loop_deg, self.effective_loop_log);

        self.visit_block(&node.body);

        self.effective_loop_deg -= inc_deg;
        self.loop_depth -= 1;
        self.pop_nesting();
    }

    fn visit_expr_while(&mut self, node: &'ast ExprWhile) {
        self.cyclomatic += 1;
        self.saw_while_or_loop = true;
        self.check_condition_complexity(&node.cond);
        self.visit_expr(&node.cond);

        let is_halving = block_has_halving_step(&node.body);
        let inc_deg = if is_halving { 0 } else { 1 };
        let inc_log = if is_halving { 1 } else { 0 };

        self.push_nesting();
        self.loop_depth += 1;
        self.effective_loop_deg += inc_deg;
        self.effective_loop_log += inc_log;
        self.record_time(self.effective_loop_deg, self.effective_loop_log);

        self.visit_block(&node.body);

        self.effective_loop_deg -= inc_deg;
        self.effective_loop_log -= inc_log;
        self.loop_depth -= 1;
        self.pop_nesting();
    }

    fn visit_expr_loop(&mut self, node: &'ast ExprLoop) {
        self.cyclomatic += 1;
        self.saw_while_or_loop = true;
        self.push_nesting();
        self.loop_depth += 1;
        self.effective_loop_deg += 1;
        self.record_time(self.effective_loop_deg, self.effective_loop_log);

        self.visit_block(&node.body);

        self.effective_loop_deg -= 1;
        self.loop_depth -= 1;
        self.pop_nesting();
    }

    fn visit_expr_binary(&mut self, node: &'ast syn::ExprBinary) {
        match node.op {
            BinOp::And(_) | BinOp::Or(_) => self.cyclomatic += 1,
            BinOp::AddAssign(_) => {
                // Check String += in loop (ALG002)
                if self.loop_depth > 0 {
                    if let Expr::Path(p) = &*node.left {
                        let name = path_to_string(&p.path);
                        if self.local_types.get(&name).map(|s| s.as_str()) == Some("String") {
                            self.quadratic_sites.push((
                                "concat".to_string(),
                                "+=".to_string(),
                                name,
                                span_to_loc(self.rel_path, node.span()),
                            ));
                        }
                    }
                }
            }
            _ => {}
        }
        visit::visit_expr_binary(self, node);
    }

    fn visit_expr_assign(&mut self, node: &'ast syn::ExprAssign) {
        if let Expr::Field(_) = &*node.left {
            self.pure_local_ok = false;
        }
        visit::visit_expr_assign(self, node);
    }

    fn visit_expr_unsafe(&mut self, node: &'ast syn::ExprUnsafe) {
        self.pure_local_ok = false;
        self.push_nesting();
        visit::visit_expr_unsafe(self, node);
        self.pop_nesting();
    }

    fn visit_expr_async(&mut self, node: &'ast syn::ExprAsync) {
        self.pure_local_ok = false;
        self.saw_async = true;
        let prev = self.in_async;
        self.in_async = true;
        visit::visit_expr_async(self, node);
        self.in_async = prev;
    }

    fn visit_expr_await(&mut self, node: &'ast syn::ExprAwait) {
        self.pure_local_ok = false;
        self.saw_async = true;
        let loc = span_to_loc(self.rel_path, node.span());
        if self.loop_depth > 0 {
            self.await_in_loop.push(loc.clone());
        }
        if let Some(guard) = &self.held_lock_var {
            self.lock_across_await.push((guard.clone(), loc));
        }
        visit::visit_expr_await(self, node);
    }

    fn visit_expr_closure(&mut self, node: &'ast ExprClosure) {
        self.pure_local_ok = false;
        self.lambda_depth += 1;
        if self.lambda_depth > self.max_lambda_nesting {
            self.max_lambda_nesting = self.lambda_depth;
        }
        if self.loop_depth > 0 {
            if self.loop_depth > self.max_alloc_depth {
                self.max_alloc_depth = self.loop_depth;
            }
            self.alloc_sites.push((
                self.loop_depth,
                "closure".to_string(),
                span_to_loc(self.rel_path, node.span()),
                true,
            ));
        }
        visit::visit_expr_closure(self, node);
        self.lambda_depth -= 1;
    }

    fn visit_expr_call(&mut self, node: &'ast ExprCall) {
        let loc = span_to_loc(self.rel_path, node.span());
        for arg in &node.args {
            if matches!(arg, Expr::Closure(_)) {
                self.lambda_arg_count += 1;
            }
        }
        if let Expr::Path(ep) = &*node.func {
            let full = path_to_string(&ep.path);
            let last = ep
                .path
                .segments
                .last()
                .map(|s| s.ident.to_string())
                .unwrap_or_default();

            // Self-recursion check
            if last == self.fn_name && ep.path.segments.len() == 1 && self.owner_type.is_none() {
                self.direct_self_calls += 1;
                self.current_branch_self_calls += 1;
                if args_have_halving(&node.args) {
                    self.has_halving_recursion = true;
                }
            }

            self.called_names.insert(full.clone());
            if !(last == self.fn_name && ep.path.segments.len() == 1 && self.owner_type.is_none()) {
                self.project_call_depths.push((
                    full.clone(),
                    self.effective_loop_deg,
                    self.effective_loop_log,
                ));
            }

            // Check concurrency patterns
            if full.contains("thread::spawn") || full.contains("tokio::spawn") || full.contains("spawn_blocking") {
                self.saw_threads = true;
            }
            if full.contains("channel") || full.contains("mpsc::") || full.contains("oneshot::") || full.contains("broadcast::") {
                self.saw_channels = true;
            }
            if full.contains("Mutex::") || full.contains("RwLock::") || full.contains("Semaphore::") || full.contains("Atomic") {
                self.saw_locks = true;
            }

            // Blocking call inside async (CON001)
            if self.in_async && is_blocking_path(&full) {
                self.blocking_in_async.push((full.clone(), loc.clone()));
            }

            // Allocations in loop
            if self.loop_depth > 0 && is_alloc_call(&full) {
                if self.loop_depth > self.max_alloc_depth {
                    self.max_alloc_depth = self.loop_depth;
                }
                self.alloc_sites
                    .push((self.loop_depth, full.clone(), loc.clone(), false));
            }

            // Sized vector allocation: Vec::with_capacity(n)
            if (full == "Vec::with_capacity" || full == "HashMap::with_capacity")
                && !args_all_literal(&node.args)
            {
                let space = self.loop_depth + 1;
                if space > self.max_space_degree {
                    self.max_space_degree = space;
                }
            }

            // Record dependency ref
            if ep.path.segments.len() >= 2 {
                let first = ep.path.segments[0].ident.to_string();
                let prefix = ep
                    .path
                    .segments
                    .iter()
                    .take(ep.path.segments.len() - 1)
                    .map(|s| s.ident.to_string())
                    .collect::<Vec<_>>()
                    .join("::");
                if first != "self" && first != "Self" {
                    self.raw_refs.push(RawRef {
                        target: prefix,
                        kind: "call".to_string(),
                        location: loc.clone(),
                    });
                }
            } else {
                self.raw_refs.push(RawRef {
                    target: full,
                    kind: "call".to_string(),
                    location: loc,
                });
            }
        }
        visit::visit_expr_call(self, node);
    }

    fn visit_expr_method_call(&mut self, node: &'ast ExprMethodCall) {
        let mname = node.method.to_string();
        let loc = span_to_loc(self.rel_path, node.span());

        for arg in &node.args {
            if matches!(arg, Expr::Closure(_)) {
                self.lambda_arg_count += 1;
            }
        }

        // Self method call & recursion
        if is_self_expr(&node.receiver) {
            self.own_method_calls.insert(mname.clone());
            if mname == self.fn_name && self.owner_type.is_some() {
                self.direct_self_calls += 1;
                self.current_branch_self_calls += 1;
                if args_have_halving(&node.args) {
                    self.has_halving_recursion = true;
                }
            }
        } else if let Some(recv_type) = resolve_receiver_type(&node.receiver, &self.local_types) {
            self.raw_refs.push(RawRef {
                target: recv_type.clone(),
                kind: "call".to_string(),
                location: loc.clone(),
            });

            // ALG002: quadratic operations on Vec/String in loop
            if self.loop_depth > 0 {
                if recv_type == "Vec" {
                    if mname == "contains" || mname == "position" {
                        self.quadratic_sites.push((
                            "search".to_string(),
                            mname.clone(),
                            "Vec".to_string(),
                            loc.clone(),
                        ));
                    } else if mname == "insert" && first_arg_is_zero(&node.args) {
                        self.quadratic_sites.push((
                            "front".to_string(),
                            "insert".to_string(),
                            "Vec".to_string(),
                            loc.clone(),
                        ));
                    }
                } else if recv_type == "String" && mname == "push_str" {
                    self.quadratic_sites.push((
                        "concat".to_string(),
                        "push_str".to_string(),
                        "String".to_string(),
                        loc.clone(),
                    ));
                }
            }
        }

        // Memoization check
        if matches!(mname.as_str(), "contains_key" | "get" | "entry") {
            self.has_memoization = true;
        }

        // Concurrency signals
        if matches!(mname.as_str(), "par_iter" | "into_par_iter" | "par_chunks") {
            self.saw_threads = true;
        }
        if matches!(mname.as_str(), "lock" | "read" | "write" | "try_lock") {
            self.saw_locks = true;
            if self.in_async && mname == "lock" {
                self.blocking_in_async.push(("Mutex::lock".to_string(), loc.clone()));
            }
        }

        // Linear / Sort / Growing / Materialize
        if is_sort_method(&mname) {
            self.record_time(self.effective_loop_deg + 1, self.effective_loop_log + 1);
        } else if is_linear_method(&mname) {
            self.record_time(self.effective_loop_deg + 1, self.effective_loop_log);
        }

        if is_growing_method(&mname) && self.loop_depth > 0 {
            if self.loop_depth > self.max_space_degree {
                self.max_space_degree = self.loop_depth;
            }
        }

        if self.loop_depth > 0 && is_materialize_method(&mname) {
            self.materialize_sites.push((mname.clone(), loc.clone()));
            if self.loop_depth > self.max_alloc_depth {
                self.max_alloc_depth = self.loop_depth;
            }
        }

        if self.loop_depth > 0 && matches!(mname.as_str(), "to_string" | "clone" | "to_owned") {
            if self.loop_depth > self.max_alloc_depth {
                self.max_alloc_depth = self.loop_depth;
            }
            self.alloc_sites
                .push((self.loop_depth, mname.clone(), loc.clone(), false));
        }

        if !is_pure_std_method(&mname) && !is_self_expr(&node.receiver) {
            self.called_names.insert(mname);
        }

        visit::visit_expr_method_call(self, node);
    }

    fn visit_expr_field(&mut self, node: &'ast syn::ExprField) {
        let field_name = match &node.member {
            syn::Member::Named(id) => id.to_string(),
            syn::Member::Unnamed(idx) => idx.index.to_string(),
        };
        if is_self_expr(&node.base) {
            self.own_fields.insert(field_name);
        } else if let Some(base_type) = resolve_receiver_type(&node.base, &self.local_types) {
            self.foreign_fields.push((base_type.clone(), field_name));
            self.raw_refs.push(RawRef {
                target: base_type,
                kind: "type-ref".to_string(),
                location: span_to_loc(self.rel_path, node.span()),
            });
        }
        visit::visit_expr_field(self, node);
    }

    fn visit_expr_struct(&mut self, node: &'ast syn::ExprStruct) {
        let tname = path_to_string(&node.path);
        let loc = span_to_loc(self.rel_path, node.path.span());
        if tname != "Self" {
            self.raw_refs.push(RawRef {
                target: tname.clone(),
                kind: "call".to_string(),
                location: loc.clone(),
            });
        }
        visit::visit_expr_struct(self, node);
    }

    fn visit_expr_macro(&mut self, node: &'ast syn::ExprMacro) {
        let mname = path_to_string(&node.mac.path);
        let loc = span_to_loc(self.rel_path, node.span());
        let tokens_str = node.mac.tokens.to_string();

        if matches!(
            mname.as_str(),
            "println" | "eprintln" | "print" | "eprint" | "dbg" | "panic" | "todo" | "unimplemented"
        ) {
            self.pure_local_ok = false;
        }

        // vec![...] allocation
        if mname == "vec" {
            if self.loop_depth > 0 {
                if self.loop_depth > self.max_alloc_depth {
                    self.max_alloc_depth = self.loop_depth;
                }
                self.alloc_sites
                    .push((self.loop_depth, "vec!".to_string(), loc.clone(), false));
            }
            if tokens_str.contains(';') {
                // vec![0; n]
                let rhs = tokens_str.split(';').nth(1).unwrap_or("").trim();
                if rhs.parse::<usize>().is_err() {
                    let space = self.loop_depth + 1;
                    if space > self.max_space_degree {
                        self.max_space_degree = space;
                    }
                }
            }
        }

        // SEC003: format!("SELECT ... {}", user_input)
        if mname == "format" && looks_like_sql_format(&tokens_str) {
            self.sql_injections.push(loc);
        }

        visit::visit_expr_macro(self, node);
    }

    fn visit_expr_path(&mut self, node: &'ast ExprPath) {
        // Detect Enum::Variant or Type::CONST references
        if node.path.segments.len() >= 2 {
            let prefix = node
                .path
                .segments
                .iter()
                .take(node.path.segments.len() - 1)
                .map(|s| s.ident.to_string())
                .collect::<Vec<_>>()
                .join("::");
            if !prefix.starts_with("self") && prefix != "Self" {
                self.raw_refs.push(RawRef {
                    target: prefix,
                    kind: "type-ref".to_string(),
                    location: span_to_loc(self.rel_path, node.path.span()),
                });
            }
        }
        visit::visit_expr_path(self, node);
    }
}

// --- Helpers ---

fn has_cfg_test_attr(attrs: &[Attribute]) -> bool {
    attrs.iter().any(|a| {
        a.path().is_ident("cfg")
            && a.meta
                .require_list()
                .map(|l| l.tokens.to_string().trim() == "test")
                .unwrap_or(false)
    })
}

fn has_test_attr(attrs: &[Attribute]) -> bool {
    attrs.iter().any(|a| {
        let p = path_to_string(a.path());
        p == "test" || p.ends_with("::test")
    })
}

fn vis_to_str(vis: &Visibility) -> String {
    match vis {
        Visibility::Public(_) => "public".to_string(),
        Visibility::Restricted(_) => "internal".to_string(),
        Visibility::Inherited => "private".to_string(),
    }
}

fn span_to_loc(rel_path: &str, span: Span) -> Location {
    let start = span.start();
    let end = span.end();
    Location {
        file: rel_path.to_string(),
        start_line: start.line.max(1),
        start_column: Some(start.column + 1),
        end_line: Some(end.line.max(1)),
        end_column: Some(end.column + 1),
    }
}

fn count_span_lines(span: Span) -> usize {
    span.end().line.saturating_sub(span.start().line) + 1
}

pub fn path_to_string(path: &syn::Path) -> String {
    path.segments
        .iter()
        .map(|s| s.ident.to_string())
        .collect::<Vec<_>>()
        .join("::")
}

fn flatten_use_tree(tree: &UseTree, prefix: &str, out: &mut Vec<(String, Option<String>)>) {
    match tree {
        UseTree::Path(p) => {
            let next = if prefix.is_empty() {
                p.ident.to_string()
            } else {
                format!("{}::{}", prefix, p.ident)
            };
            flatten_use_tree(&p.tree, &next, out);
        }
        UseTree::Name(n) => {
            let ident = n.ident.to_string();
            let full = if prefix.is_empty() {
                ident.clone()
            } else if ident == "self" {
                prefix.to_string()
            } else {
                format!("{}::{}", prefix, ident)
            };
            let alias = if ident == "self" {
                prefix.rsplit("::").next().map(|s| s.to_string())
            } else {
                Some(ident)
            };
            out.push((full, alias));
        }
        UseTree::Rename(r) => {
            let full = if prefix.is_empty() {
                r.ident.to_string()
            } else {
                format!("{}::{}", prefix, r.ident)
            };
            out.push((full, Some(r.rename.to_string())));
        }
        UseTree::Glob(_) => {
            if !prefix.is_empty() {
                out.push((format!("{}::*", prefix), None));
            }
        }
        UseTree::Group(g) => {
            for item in &g.items {
                flatten_use_tree(item, prefix, out);
            }
        }
    }
}

fn record_concurrency_path(full: &str, example: &str, m: &mut ParsedModule) {
    if full.starts_with("tokio::") || full.starts_with("futures::") || full.starts_with("async_std::")
    {
        if full.contains("sync::mpsc")
            || full.contains("sync::oneshot")
            || full.contains("sync::broadcast")
            || full.contains("sync::watch")
        {
            m.conc_channels.insert(example.to_string());
        } else if full.contains("sync::Mutex")
            || full.contains("sync::RwLock")
            || full.contains("sync::Semaphore")
        {
            m.conc_locks.insert(example.to_string());
        } else if full.contains("Stream") || full.starts_with("tokio_stream") {
            m.conc_reactive.insert(example.to_string());
        } else {
            m.conc_async.insert(example.to_string());
        }
    }
    if full.starts_with("tokio_stream") {
        m.conc_reactive.insert(example.to_string());
    }
    if full.starts_with("std::thread") || full.starts_with("rayon::") {
        m.conc_threads.insert(example.to_string());
    }
    if full.starts_with("std::sync::mpsc") || full.starts_with("crossbeam_channel") || full.starts_with("flume") {
        m.conc_channels.insert(example.to_string());
    }
    if full.starts_with("std::sync::Mutex")
        || full.starts_with("std::sync::RwLock")
        || full.starts_with("std::sync::Condvar")
        || full.starts_with("std::sync::Barrier")
        || full.starts_with("std::sync::atomic")
        || full.starts_with("parking_lot::")
    {
        m.conc_locks.insert(example.to_string());
    }
}

fn extract_type_params(generics: &Generics) -> Vec<String> {
    generics
        .params
        .iter()
        .filter_map(|p| match p {
            GenericParam::Type(tp) => Some(tp.ident.to_string()),
            _ => None,
        })
        .collect()
}

pub fn type_to_string(ty: &Type) -> String {
    let raw = quote_type(ty);
    raw.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn quote_type(ty: &Type) -> String {
    match ty {
        Type::Path(tp) => {
            let mut parts = Vec::new();
            for seg in &tp.path.segments {
                let mut s = seg.ident.to_string();
                match &seg.arguments {
                    PathArguments::AngleBracketed(ab) => {
                        let args: Vec<String> = ab
                            .args
                            .iter()
                            .filter_map(|a| match a {
                                GenericArgument::Type(t) => Some(quote_type(t)),
                                GenericArgument::Lifetime(lt) => Some(format!("'{}", lt.ident)),
                                _ => None,
                            })
                            .collect();
                        if !args.is_empty() {
                            s.push('<');
                            s.push_str(&args.join(", "));
                            s.push('>');
                        }
                    }
                    PathArguments::Parenthesized(p) => {
                        let ins: Vec<String> = p.inputs.iter().map(quote_type).collect();
                        s.push('(');
                        s.push_str(&ins.join(", "));
                        s.push(')');
                        if let ReturnType::Type(_, out) = &p.output {
                            s.push_str(" -> ");
                            s.push_str(&quote_type(out));
                        }
                    }
                    PathArguments::None => {}
                }
                parts.push(s);
            }
            parts.join("::")
        }
        Type::Reference(r) => {
            let mut s = String::from("&");
            if let Some(lt) = &r.lifetime {
                s.push('\'');
                s.push_str(&lt.ident.to_string());
                s.push(' ');
            }
            if r.mutability.is_some() {
                s.push_str("mut ");
            }
            s.push_str(&quote_type(&r.elem));
            s
        }
        Type::Slice(sl) => format!("[{}]", quote_type(&sl.elem)),
        Type::Array(arr) => format!("[{}; _]", quote_type(&arr.elem)),
        Type::Tuple(tup) => {
            let elems: Vec<String> = tup.elems.iter().map(quote_type).collect();
            format!("({})", elems.join(", "))
        }
        Type::ImplTrait(it) => {
            let b: Vec<String> = it
                .bounds
                .iter()
                .filter_map(|tb| match tb {
                    syn::TypeParamBound::Trait(t) => Some(path_to_string(&t.path)),
                    _ => None,
                })
                .collect();
            format!("impl {}", b.join(" + "))
        }
        Type::TraitObject(to) => {
            let b: Vec<String> = to
                .bounds
                .iter()
                .filter_map(|tb| match tb {
                    syn::TypeParamBound::Trait(t) => Some(path_to_string(&t.path)),
                    _ => None,
                })
                .collect();
            format!("dyn {}", b.join(" + "))
        }
        Type::BareFn(bf) => {
            let ins: Vec<String> = bf.inputs.iter().map(|i| quote_type(&i.ty)).collect();
            let mut s = format!("fn({})", ins.join(", "));
            if let ReturnType::Type(_, out) = &bf.output {
                s.push_str(" -> ");
                s.push_str(&quote_type(out));
            }
            s
        }
        _ => "_".to_string(),
    }
}

fn type_short_name(ty: &Type) -> String {
    match ty {
        Type::Path(tp) => tp
            .path
            .segments
            .last()
            .map(|s| s.ident.to_string())
            .unwrap_or_default(),
        _ => String::new(),
    }
}

/// Returns (target_type_path, is_collection) following spec/structure.md for Rust.
pub fn extract_type_target(ty: &Type) -> (Option<String>, bool) {
    match ty {
        Type::Reference(r) => extract_type_target(&r.elem),
        Type::Slice(sl) => (extract_type_target(&sl.elem).0, true),
        Type::Array(arr) => (extract_type_target(&arr.elem).0, true),
        Type::Path(tp) => {
            let Some(last) = tp.path.segments.last() else {
                return (None, false);
            };
            let name = last.ident.to_string();
            let type_args: Vec<&Type> = match &last.arguments {
                PathArguments::AngleBracketed(ab) => ab
                    .args
                    .iter()
                    .filter_map(|a| match a {
                        GenericArgument::Type(t) => Some(t),
                        _ => None,
                    })
                    .collect(),
                _ => Vec::new(),
            };
            if is_collection_name(&name) {
                if let Some(elem) = type_args.last() {
                    return (extract_type_target(elem).0, true);
                }
                return (Some(name), true);
            }
            if is_wrapper_name(&name) {
                if let Some(inner) = type_args.first() {
                    return extract_type_target(inner);
                }
            }
            (Some(path_to_string(&tp.path)), false)
        }
        Type::TraitObject(to) => {
            for b in &to.bounds {
                if let syn::TypeParamBound::Trait(t) = b {
                    return (Some(path_to_string(&t.path)), false);
                }
            }
            (None, false)
        }
        Type::ImplTrait(it) => {
            for b in &it.bounds {
                if let syn::TypeParamBound::Trait(t) = b {
                    return (Some(path_to_string(&t.path)), false);
                }
            }
            (None, false)
        }
        _ => (None, false),
    }
}

fn collect_type_refs(ty: &Type, rel_path: &str, out: &mut Vec<RawRef>) {
    match ty {
        Type::Reference(r) => collect_type_refs(&r.elem, rel_path, out),
        Type::Slice(sl) => collect_type_refs(&sl.elem, rel_path, out),
        Type::Array(arr) => collect_type_refs(&arr.elem, rel_path, out),
        Type::Tuple(tup) => {
            for e in &tup.elems {
                collect_type_refs(e, rel_path, out);
            }
        }
        Type::Path(tp) => {
            let full = path_to_string(&tp.path);
            if !full.is_empty() && full != "Self" {
                out.push(RawRef {
                    target: full,
                    kind: "type-ref".to_string(),
                    location: span_to_loc(rel_path, tp.path.span()),
                });
            }
            for seg in &tp.path.segments {
                if let PathArguments::AngleBracketed(ab) = &seg.arguments {
                    for arg in &ab.args {
                        if let GenericArgument::Type(t) = arg {
                            collect_type_refs(t, rel_path, out);
                        }
                    }
                }
            }
        }
        Type::TraitObject(to) => {
            for b in &to.bounds {
                if let syn::TypeParamBound::Trait(t) = b {
                    out.push(RawRef {
                        target: path_to_string(&t.path),
                        kind: "type-ref".to_string(),
                        location: span_to_loc(rel_path, t.path.span()),
                    });
                }
            }
        }
        Type::ImplTrait(it) => {
            for b in &it.bounds {
                if let syn::TypeParamBound::Trait(t) = b {
                    out.push(RawRef {
                        target: path_to_string(&t.path),
                        kind: "type-ref".to_string(),
                        location: span_to_loc(rel_path, t.path.span()),
                    });
                }
            }
        }
        _ => {}
    }
}

fn fn_type_depth(ty: &Type) -> usize {
    match ty {
        Type::BareFn(bf) => {
            let max_in = bf.inputs.iter().map(|i| fn_type_depth(&i.ty)).max().unwrap_or(0);
            let out = match &bf.output {
                ReturnType::Type(_, t) => fn_type_depth(t),
                ReturnType::Default => 0,
            };
            1 + max_in.max(out)
        }
        Type::ImplTrait(it) => bounds_fn_depth(&it.bounds),
        Type::TraitObject(to) => bounds_fn_depth(&to.bounds),
        Type::Reference(r) => fn_type_depth(&r.elem),
        Type::Path(tp) => {
            let mut max_d = 0;
            for seg in &tp.path.segments {
                let is_fn_trait = matches!(seg.ident.to_string().as_str(), "Fn" | "FnMut" | "FnOnce");
                match &seg.arguments {
                    PathArguments::Parenthesized(p) => {
                        let sub_in = p.inputs.iter().map(fn_type_depth).max().unwrap_or(0);
                        let sub_out = match &p.output {
                            ReturnType::Type(_, t) => fn_type_depth(t),
                            ReturnType::Default => 0,
                        };
                        let d = if is_fn_trait { 1 + sub_in.max(sub_out) } else { sub_in.max(sub_out) };
                        max_d = max_d.max(d);
                    }
                    PathArguments::AngleBracketed(ab) => {
                        for a in &ab.args {
                            if let GenericArgument::Type(t) = a {
                                max_d = max_d.max(fn_type_depth(t));
                            }
                        }
                    }
                    PathArguments::None => {
                        if is_fn_trait {
                            max_d = max_d.max(1);
                        }
                    }
                }
            }
            max_d
        }
        _ => 0,
    }
}

fn bounds_fn_depth(bounds: &syn::punctuated::Punctuated<syn::TypeParamBound, syn::token::Plus>) -> usize {
    let mut max_d = 0;
    for b in bounds {
        if let syn::TypeParamBound::Trait(t) = b {
            let fake = Type::Path(syn::TypePath {
                qself: None,
                path: t.path.clone(),
            });
            max_d = max_d.max(fn_type_depth(&fake));
        }
    }
    max_d
}

fn is_collection_name(name: &str) -> bool {
    matches!(
        name,
        "Vec" | "VecDeque" | "LinkedList" | "HashSet" | "BTreeSet" | "HashMap" | "BTreeMap" | "BinaryHeap"
    )
}

fn is_wrapper_name(name: &str) -> bool {
    matches!(
        name,
        "Option" | "Result" | "Box" | "Rc" | "Arc" | "RefCell" | "Cell" | "Mutex" | "RwLock" | "Pin"
    )
}

fn is_interior_mut_type(tname: &str) -> bool {
    tname.contains("Cell<")
        || tname.contains("RefCell<")
        || is_sync_type(tname)
}

fn is_sync_type(tname: &str) -> bool {
    tname.contains("Mutex<")
        || tname.contains("RwLock<")
        || tname.contains("Condvar")
        || tname.contains("Barrier")
        || tname.contains("Semaphore")
        || tname.contains("Atomic")
}

fn pat_to_name(pat: &Pat) -> String {
    match pat {
        Pat::Ident(pi) => pi.ident.to_string(),
        Pat::Type(pt) => pat_to_name(&pt.pat),
        Pat::Reference(pr) => pat_to_name(&pr.pat),
        Pat::Wild(_) => "_".to_string(),
        _ => "_".to_string(),
    }
}

fn count_pat_alternatives(pat: &Pat) -> usize {
    match pat {
        Pat::Or(po) => po.cases.iter().map(count_pat_alternatives).sum(),
        _ => 1,
    }
}

fn collect_pat_type_tests(pat: &Pat, out: &mut BTreeSet<String>) {
    match pat {
        Pat::Or(po) => {
            for c in &po.cases {
                collect_pat_type_tests(c, out);
            }
        }
        Pat::Struct(ps) => {
            out.insert(path_to_string(&ps.path));
        }
        Pat::TupleStruct(pts) => {
            let p = path_to_string(&pts.path);
            if let Some((prefix, _)) = p.rsplit_once("::") {
                out.insert(prefix.to_string());
            } else {
                out.insert(p);
            }
        }
        Pat::Path(pp) => {
            if pp.path.segments.len() >= 2 {
                let p = path_to_string(&pp.path);
                if let Some((prefix, _)) = p.rsplit_once("::") {
                    out.insert(prefix.to_string());
                }
            }
        }
        _ => {}
    }
}

fn is_self_expr(expr: &Expr) -> bool {
    matches!(expr, Expr::Path(ep) if ep.path.is_ident("self"))
}

fn resolve_receiver_type(expr: &Expr, locals: &BTreeMap<String, String>) -> Option<String> {
    match expr {
        Expr::Path(ep) => {
            if ep.path.segments.len() == 1 {
                let name = ep.path.segments[0].ident.to_string();
                locals.get(&name).cloned()
            } else {
                None
            }
        }
        Expr::Reference(r) => resolve_receiver_type(&r.expr, locals),
        _ => None,
    }
}

fn infer_expr_type(expr: &Expr) -> Option<String> {
    match expr {
        Expr::Struct(es) => Some(path_to_string(&es.path)),
        Expr::Call(ec) => {
            if let Expr::Path(ep) = &*ec.func {
                if ep.path.segments.len() >= 2 {
                    let prefix = ep
                        .path
                        .segments
                        .iter()
                        .take(ep.path.segments.len() - 1)
                        .map(|s| s.ident.to_string())
                        .collect::<Vec<_>>()
                        .join("::");
                    return Some(prefix);
                }
            }
            None
        }
        Expr::Macro(em) => {
            let m = path_to_string(&em.mac.path);
            if m == "vec" {
                Some("Vec".to_string())
            } else if m == "format" {
                Some("String".to_string())
            } else {
                None
            }
        }
        Expr::Lit(el) => match &el.lit {
            Lit::Str(_) => Some("str".to_string()),
            _ => None,
        },
        Expr::MethodCall(mc) => {
            let m = mc.method.to_string();
            if m == "to_string" || m == "to_owned" {
                Some("String".to_string())
            } else if m == "to_vec" {
                Some("Vec".to_string())
            } else {
                None
            }
        }
        _ => None,
    }
}

fn is_literal_range_or_array(expr: &Expr) -> bool {
    match expr {
        Expr::Range(r) => {
            let start_lit = r
                .start
                .as_ref()
                .map(|e| matches!(&**e, Expr::Lit(_)))
                .unwrap_or(true);
            let end_lit = r
                .end
                .as_ref()
                .map(|e| matches!(&**e, Expr::Lit(_)))
                .unwrap_or(false);
            start_lit && end_lit
        }
        Expr::Array(_) => true,
        Expr::Reference(r) => is_literal_range_or_array(&r.expr),
        _ => false,
    }
}

fn block_has_halving_step(block: &Block) -> bool {
    struct HalveCheck(bool);
    impl<'ast> Visit<'ast> for HalveCheck {
        fn visit_expr_binary(&mut self, node: &'ast syn::ExprBinary) {
            if matches!(
                node.op,
                BinOp::DivAssign(_) | BinOp::ShrAssign(_) | BinOp::MulAssign(_) | BinOp::ShlAssign(_)
            ) {
                self.0 = true;
            }
            if matches!(node.op, BinOp::Div(_) | BinOp::Shr(_)) {
                if let Expr::Lit(el) = &*node.right {
                    if let Lit::Int(li) = &el.lit {
                        if li.base10_digits() == "2" || li.base10_digits() == "1" {
                            self.0 = true;
                        }
                    }
                }
            }
            visit::visit_expr_binary(self, node);
        }
    }
    let mut c = HalveCheck(false);
    c.visit_block(block);
    c.0
}

fn args_have_halving(args: &syn::punctuated::Punctuated<Expr, syn::token::Comma>) -> bool {
    for a in args {
        if let Expr::Binary(b) = a {
            if matches!(b.op, BinOp::Div(_) | BinOp::Shr(_)) {
                return true;
            }
        }
    }
    false
}

fn args_all_literal(args: &syn::punctuated::Punctuated<Expr, syn::token::Comma>) -> bool {
    args.iter().all(|a| matches!(a, Expr::Lit(_)))
}

fn first_arg_is_zero(args: &syn::punctuated::Punctuated<Expr, syn::token::Comma>) -> bool {
    matches!(
        args.first(),
        Some(Expr::Lit(el)) if matches!(&el.lit, Lit::Int(li) if li.base10_digits() == "0")
    )
}

fn is_blocking_path(full: &str) -> bool {
    full == "thread::sleep"
        || full == "std::thread::sleep"
        || full.starts_with("std::fs::")
        || full.starts_with("fs::read")
        || full.starts_with("fs::write")
        || full.starts_with("std::net::")
}

fn detect_spawn_call(expr: &Expr) -> Option<String> {
    if let Expr::Call(ec) = expr {
        if let Expr::Path(ep) = &*ec.func {
            let full = path_to_string(&ep.path);
            if full == "tokio::spawn"
                || full == "tokio::task::spawn"
                || full == "tokio::task::spawn_blocking"
                || full == "thread::spawn"
                || full == "std::thread::spawn"
            {
                return Some(full);
            }
        }
    }
    None
}

fn expr_contains_lock_call(expr: &Expr) -> bool {
    match expr {
        Expr::MethodCall(mc) => {
            let m = mc.method.to_string();
            m == "lock" || m == "read" || m == "write" || expr_contains_lock_call(&mc.receiver)
        }
        Expr::Try(t) => expr_contains_lock_call(&t.expr),
        _ => false,
    }
}

fn is_alloc_call(full: &str) -> bool {
    matches!(
        full,
        "Box::new"
            | "Rc::new"
            | "Arc::new"
            | "Vec::new"
            | "Vec::with_capacity"
            | "HashMap::new"
            | "HashSet::new"
            | "String::new"
            | "String::from"
    )
}

fn is_sort_method(m: &str) -> bool {
    matches!(m, "sort" | "sort_by" | "sort_by_key" | "sort_unstable" | "sort_unstable_by")
}

fn is_linear_method(m: &str) -> bool {
    matches!(
        m,
        "filter"
            | "map"
            | "fold"
            | "for_each"
            | "find"
            | "any"
            | "all"
            | "position"
            | "contains"
            | "collect"
            | "sum"
            | "count"
            | "retain"
            | "dedup"
            | "join"
    )
}

fn is_growing_method(m: &str) -> bool {
    matches!(
        m,
        "push" | "push_back" | "push_front" | "insert" | "extend" | "append" | "push_str"
    )
}

fn is_materialize_method(m: &str) -> bool {
    matches!(m, "collect" | "to_vec")
}

fn is_pure_std_method(m: &str) -> bool {
    matches!(
        m,
        "len"
            | "is_empty"
            | "abs"
            | "min"
            | "max"
            | "clamp"
            | "trim"
            | "to_lowercase"
            | "to_uppercase"
            | "contains"
            | "starts_with"
            | "ends_with"
            | "clone"
            | "to_string"
            | "unwrap_or"
    )
}

fn is_only_unimplemented(block: &Block) -> bool {
    if block.stmts.len() != 1 {
        return false;
    }
    let expr = match &block.stmts[0] {
        Stmt::Expr(e, _) => e,
        Stmt::Macro(m) => {
            let name = path_to_string(&m.mac.path);
            return name == "unimplemented" || name == "todo";
        }
        _ => return false,
    };
    if let Expr::Macro(em) = expr {
        let name = path_to_string(&em.mac.path);
        return name == "unimplemented" || name == "todo";
    }
    false
}

fn count_bool_ops(expr: &Expr) -> usize {
    match expr {
        Expr::Binary(b) if matches!(b.op, BinOp::And(_) | BinOp::Or(_)) => {
            1 + count_bool_ops(&b.left) + count_bool_ops(&b.right)
        }
        Expr::Paren(p) => count_bool_ops(&p.expr),
        Expr::Unary(u) => count_bool_ops(&u.expr),
        _ => 0,
    }
}

fn extract_str_literal(expr: &Expr) -> Option<String> {
    match expr {
        Expr::Lit(el) => match &el.lit {
            Lit::Str(s) => Some(s.value()),
            _ => None,
        },
        Expr::MethodCall(mc) => {
            let m = mc.method.to_string();
            if m == "to_string" || m == "to_owned" || m == "into" {
                extract_str_literal(&mc.receiver)
            } else {
                None
            }
        }
        Expr::Call(ec) => {
            if let Expr::Path(ep) = &*ec.func {
                if path_to_string(&ep.path) == "String::from" {
                    return ec.args.first().and_then(extract_str_literal);
                }
            }
            None
        }
        _ => None,
    }
}

fn looks_like_credential(val: &str) -> bool {
    val.starts_with("AKIA")
        || val.starts_with("ghp_")
        || val.starts_with("sk-")
        || val.starts_with("xoxb-")
        || val.starts_with("-----BEGIN ")
}

fn looks_like_secret_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.contains("password")
        || lower.contains("passwd")
        || lower.contains("secret")
        || lower.contains("api_key")
        || lower.contains("apikey")
        || lower.contains("token")
        || lower.contains("private_key")
}

fn looks_like_sql_format(tokens: &str) -> bool {
    let upper = tokens.to_ascii_uppercase();
    let has_sql = upper.contains("SELECT ")
        || upper.contains("INSERT INTO")
        || upper.contains("UPDATE ")
        || upper.contains("DELETE FROM");
    let has_placeholder = tokens.contains("{}") || tokens.contains("{:");
    let has_arg = tokens.contains(',');
    has_sql && has_placeholder && has_arg
}

fn slice_lines(source: &str, start_line: usize, end_line: usize) -> String {
    source
        .lines()
        .skip(start_line.saturating_sub(1))
        .take(end_line.saturating_sub(start_line) + 1)
        .collect::<Vec<_>>()
        .join("\n")
}

/// Computes Halstead Volume = N * log2(n) per spec/metrics.md.
pub fn compute_halstead_volume(code: &str) -> Option<f64> {
    let tokens = tokenize_rust_for_halstead(code);
    if tokens.is_empty() {
        return None;
    }
    let total = tokens.len() as f64;
    let unique: BTreeSet<&str> = tokens.iter().map(|s| s.as_str()).collect();
    let n = unique.len() as f64;
    if n <= 1.0 {
        return None;
    }
    Some(total * n.log2())
}

fn tokenize_rust_for_halstead(code: &str) -> Vec<String> {
    let bytes = code.as_bytes();
    let len = bytes.len();
    let mut i = 0;
    let mut out = Vec::new();
    while i < len {
        let b = bytes[i];
        if b.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        // Comments
        if b == b'/' && i + 1 < len && bytes[i + 1] == b'/' {
            while i < len && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if b == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
            i += 2;
            let mut depth = 1;
            while i < len && depth > 0 {
                if bytes[i] == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
                    depth += 1;
                    i += 2;
                } else if bytes[i] == b'*' && i + 1 < len && bytes[i + 1] == b'/' {
                    depth -= 1;
                    i += 2;
                } else {
                    i += 1;
                }
            }
            continue;
        }
        // Delimiters excluded per spec/metrics.md: ( ) { } [ ] ; ,
        if matches!(b, b'(' | b')' | b'{' | b'}' | b'[' | b']' | b';' | b',') {
            i += 1;
            continue;
        }
        // String literal
        if b == b'"' {
            let start = i;
            i += 1;
            while i < len {
                if bytes[i] == b'\\' {
                    i += 2;
                } else if bytes[i] == b'"' {
                    i += 1;
                    break;
                } else {
                    i += 1;
                }
            }
            out.push(String::from_utf8_lossy(&bytes[start..i]).into_owned());
            continue;
        }
        // Identifier or keyword
        if b.is_ascii_alphabetic() || b == b'_' {
            let start = i;
            while i < len && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                i += 1;
            }
            out.push(String::from_utf8_lossy(&bytes[start..i]).into_owned());
            continue;
        }
        // Number
        if b.is_ascii_digit() {
            let start = i;
            while i < len
                && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_' || bytes[i] == b'.')
            {
                i += 1;
            }
            out.push(String::from_utf8_lossy(&bytes[start..i]).into_owned());
            continue;
        }
        // Multi-char operators
        if i + 1 < len {
            let two = &code[i..i + 2];
            if matches!(
                two,
                "==" | "!=" | "<=" | ">=" | "&&" | "||" | "+=" | "-=" | "*=" | "/=" | "->" | "=>"
                    | "::" | ".." | "<<" | ">>"
            ) {
                out.push(two.to_string());
                i += 2;
                continue;
            }
        }
        out.push((b as char).to_string());
        i += 1;
    }
    out
}
