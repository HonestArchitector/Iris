use crate::discover::SourceFile;
use crate::model::{
    Cycle, Dependency, Evidence, Location,
};
use crate::parser::{ParsedModule, ParsedProject};
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::fs;
use std::path::Path;

#[derive(Debug, Clone)]
pub struct AnalyzedGraph {
    pub dependencies: Vec<Dependency>,
    pub cycles: Vec<Cycle>,
    pub module_metrics: BTreeMap<String, ModuleMetrics>,
    pub type_metrics: BTreeMap<String, TypeMetrics>,
    pub fn_foreign_members: BTreeMap<String, (usize, Option<(String, Vec<String>)>, usize)>, // fn_id -> (foreign_max, best_target, own)
    pub unit_blast_radius: BTreeMap<String, (usize, usize, usize)>, // unit -> (total, direct, max_hops)
    pub member_resolved_types: BTreeMap<(String, String), String>, // (type_id, member_name) -> target_type_id
    pub module_evidence: BTreeMap<String, Vec<Evidence>>,
    pub module_active_paradigms: BTreeMap<String, Vec<String>>,
    pub fn_resolved_type_tests: BTreeMap<String, Vec<String>>,
    pub fn_effective_time: BTreeMap<String, (Option<usize>, Option<usize>, bool)>,
    pub clones: Vec<CloneHit>,
    pub file_coverage: BTreeMap<String, f64>,
    pub coverage_report_found: bool,
}

#[derive(Debug, Clone, Default)]
pub struct ModuleMetrics {
    pub ca: usize,
    pub ce: usize,
    pub instability: Option<f64>,
    pub abstractness: Option<f64>,
    pub distance: Option<f64>,
}

#[derive(Debug, Clone, Default)]
pub struct TypeMetrics {
    pub lines: usize,
    pub member_count: usize,
    pub method_count: usize,
    pub dit: Option<usize>,
    pub cbo: Option<usize>,
    pub lcom4: Option<usize>,
    pub wmc: Option<usize>,
    pub atfd: Option<usize>,
    pub tcc: Option<f64>,
    pub blast_radius: usize,
}

#[derive(Debug, Clone)]
pub struct CloneHit {
    pub tokens: usize,
    pub file: String,
    pub line: usize,
    pub other_file: String,
    pub other_line: usize,
    pub module: String,
}

pub fn analyze_graph(
    project: &ParsedProject,
    source_files: &[SourceFile],
    root: &Path,
    min_clone_tokens: usize,
    coverage_report: &str,
) -> AnalyzedGraph {
    // Build symbol lookup indices
    let mut types_by_mod_name: BTreeMap<(String, String), String> = BTreeMap::new();
    let mut types_by_short: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut funcs_by_mod_name: BTreeMap<(String, String), String> = BTreeMap::new();
    let mut funcs_by_short: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let module_ids: BTreeSet<String> = project.modules.keys().cloned().collect();

    for t in project.types.values() {
        types_by_mod_name.insert((t.module.clone(), t.name.clone()), t.id.clone());
        types_by_short
            .entry(t.name.clone())
            .or_default()
            .push(t.id.clone());
    }
    for f in project.functions.values() {
        if f.owner_type.is_none() {
            funcs_by_mod_name.insert((f.module.clone(), f.name.clone()), f.id.clone());
            funcs_by_short
                .entry(f.name.clone())
                .or_default()
                .push(f.id.clone());
        }
    }

    let resolver = Resolver {
        module_ids: &module_ids,
        types_by_id: &project.types,
        types_by_mod_name: &types_by_mod_name,
        types_by_short: &types_by_short,
        funcs_by_mod_name: &funcs_by_mod_name,
        funcs_by_short: &funcs_by_short,
    };

    // Map (from, to, kind, phase) -> (external, stdlib, count, first_location)
    let mut edge_map: BTreeMap<(String, String, String, String), (bool, bool, usize, Location)> =
        BTreeMap::new();

    let mut add_edge = |from: &str,
                        to: &str,
                        kind: &str,
                        external: bool,
                        stdlib: bool,
                        loc: &Location| {
        if from == to || to.is_empty() {
            return;
        }
        let key = (
            from.to_string(),
            to.to_string(),
            kind.to_string(),
            "runtime".to_string(),
        );
        edge_map
            .entry(key)
            .and_modify(|e| {
                e.2 += 1;
                if *loc < e.3 {
                    e.3 = loc.clone();
                }
            })
            .or_insert((external, stdlib, 1, loc.clone()));
    };

    // 1. Module import edges
    for (mod_id, m) in &project.modules {
        for (raw_use, loc) in &m.imports {
            if let Some((target_mod, ext, stdlib)) = resolver.resolve_import_module(raw_use, mod_id)
            {
                if target_mod != *mod_id {
                    add_edge(mod_id, &target_mod, "import", ext, stdlib, loc);
                }
            }
        }
    }

    // 2. Type members & inheritance & type-refs
    let mut member_resolved_types: BTreeMap<(String, String), String> = BTreeMap::new();
    for t in project.types.values() {
        let m = project.modules.get(&t.module);
        for (sup, loc) in &t.super_types {
            if let Some((target, ext, stdlib)) = resolver.resolve_symbol(sup, &t.module, m) {
                add_edge(&t.id, &target, "inheritance", ext, stdlib, loc);
            }
        }
        for mem in &t.members {
            if let Some(raw) = &mem.raw_target {
                if let Some((target, ext, _)) = resolver.resolve_symbol(raw, &t.module, m) {
                    if !ext && project.types.contains_key(&target) {
                        member_resolved_types
                            .insert((t.id.clone(), mem.fact.name.clone()), target);
                    }
                }
            }
        }
        for r in &t.raw_refs {
            if let Some((target, ext, stdlib)) = resolver.resolve_symbol(&r.target, &t.module, m) {
                add_edge(&t.id, &target, &r.kind, ext, stdlib, &r.location);
            }
        }
    }

    // 3. Function refs & type tests
    let mut fn_resolved_type_tests: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for f in project.functions.values() {
        let m = project.modules.get(&f.module);
        let from_id = f.owner_type.as_deref().unwrap_or(&f.id);
        for r in &f.raw_refs {
            if let Some((target, ext, stdlib)) = resolver.resolve_symbol(&r.target, &f.module, m) {
                add_edge(from_id, &target, &r.kind, ext, stdlib, &r.location);
            }
        }
        let mut tests = BTreeSet::new();
        for raw_t in &f.type_tests {
            if let Some((target, ext, _)) = resolver.resolve_symbol(raw_t, &f.module, m) {
                if !ext && project.types.contains_key(&target) {
                    tests.insert(target);
                }
            }
        }
        if !tests.is_empty() {
            fn_resolved_type_tests.insert(f.id.clone(), tests.into_iter().collect());
        }
    }

    let dependencies: Vec<Dependency> = edge_map
        .into_iter()
        .map(|((from, to, kind, phase), (ext, stdlib, count, loc))| Dependency {
            from,
            to,
            kind,
            phase,
            external: if ext { Some(true) } else { None },
            stdlib: if stdlib { Some(true) } else { None },
            count,
            location: Some(loc),
        })
        .collect();

    // Unit mapping: entity -> (unit_id, module_id)
    let mut unit_module: BTreeMap<String, String> = BTreeMap::new();
    for t in project.types.values() {
        unit_module.insert(t.id.clone(), t.module.clone());
    }
    for f in project.functions.values() {
        if f.owner_type.is_none() {
            unit_module.insert(f.id.clone(), f.module.clone());
        }
    }

    // Build project unit graph & module graph
    let mut unit_out: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut unit_in: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut mod_out: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for u in unit_module.keys() {
        unit_out.insert(u.clone(), BTreeSet::new());
        unit_in.insert(u.clone(), BTreeSet::new());
    }
    for m in project.modules.keys() {
        mod_out.insert(m.clone(), BTreeSet::new());
    }

    for dep in &dependencies {
        if dep.external == Some(true) {
            continue;
        }
        if dep.kind == "import" {
            if project.modules.contains_key(&dep.from)
                && project.modules.contains_key(&dep.to)
                && dep.from != dep.to
            {
                mod_out
                    .entry(dep.from.clone())
                    .or_default()
                    .insert(dep.to.clone());
            }
            continue;
        }
        let from_u = to_unit(&dep.from, project);
        let to_u = to_unit(&dep.to, project);
        if from_u != to_u && unit_module.contains_key(&from_u) && unit_module.contains_key(&to_u) {
            unit_out
                .entry(from_u.clone())
                .or_default()
                .insert(to_u.clone());
            unit_in
                .entry(to_u.clone())
                .or_default()
                .insert(from_u.clone());
            let fm = &unit_module[&from_u];
            let tm = &unit_module[&to_u];
            if fm != tm {
                mod_out.entry(fm.clone()).or_default().insert(tm.clone());
            }
        }
    }

    // 4. Tarjan cycles (module + type levels)
    let mut cycles = Vec::new();
    for scc in tarjan_scc(&mod_out) {
        cycles.push(Cycle {
            level: "module".to_string(),
            members: scc,
        });
    }
    for scc in tarjan_scc(&unit_out) {
        cycles.push(Cycle {
            level: "type".to_string(),
            members: scc,
        });
    }

    // 5. Blast radius per project unit
    let mut unit_blast_radius: BTreeMap<String, (usize, usize, usize)> = BTreeMap::new();
    for u in unit_module.keys() {
        let mut visited: BTreeMap<String, usize> = BTreeMap::new();
        let mut queue: VecDeque<(String, usize)> = VecDeque::new();
        let direct = unit_in.get(u).map(|s| s.len()).unwrap_or(0);
        if let Some(parents) = unit_in.get(u) {
            for p in parents {
                visited.insert(p.clone(), 1);
                queue.push_back((p.clone(), 1));
            }
        }
        let mut max_hops = 0usize;
        while let Some((cur, dist)) = queue.pop_front() {
            if dist > max_hops {
                max_hops = dist;
            }
            if let Some(parents) = unit_in.get(&cur) {
                for p in parents {
                    if p != u && !visited.contains_key(p) {
                        visited.insert(p.clone(), dist + 1);
                        queue.push_back((p.clone(), dist + 1));
                    }
                }
            }
        }
        unit_blast_radius.insert(u.clone(), (visited.len(), direct, max_hops));
    }

    // 6. Martin metrics per module
    let mut module_metrics: BTreeMap<String, ModuleMetrics> = BTreeMap::new();
    for mod_id in project.modules.keys() {
        let mod_units: BTreeSet<&String> = unit_module
            .iter()
            .filter(|(_, m)| *m == mod_id)
            .map(|(u, _)| u)
            .collect();

        let mut ca_set: BTreeSet<String> = BTreeSet::new();
        let mut ce_set: BTreeSet<String> = BTreeSet::new();
        for u in &mod_units {
            if let Some(ins) = unit_in.get(*u) {
                for src in ins {
                    if unit_module.get(src).map(|m| m != mod_id).unwrap_or(false) {
                        ca_set.insert(src.clone());
                    }
                }
            }
            if let Some(outs) = unit_out.get(*u) {
                for dst in outs {
                    if unit_module.get(dst).map(|m| m != mod_id).unwrap_or(false) {
                        ce_set.insert(dst.clone());
                    }
                }
            }
        }
        let ca = ca_set.len();
        let ce = ce_set.len();
        let instability = if ca + ce == 0 {
            None
        } else {
            Some(ce as f64 / (ca + ce) as f64)
        };

        let mod_types: Vec<_> = project
            .types
            .values()
            .filter(|t| t.module == *mod_id)
            .collect();
        let abstractness = if mod_types.is_empty() {
            None
        } else {
            let abs_count = mod_types.iter().filter(|t| t.is_abstract).count();
            Some(abs_count as f64 / mod_types.len() as f64)
        };
        let distance = match (abstractness, instability) {
            (Some(a), Some(i)) => Some((a + i - 1.0).abs()),
            _ => None,
        };

        module_metrics.insert(
            mod_id.clone(),
            ModuleMetrics {
                ca,
                ce,
                instability,
                abstractness,
                distance,
            },
        );
    }

    // 7. OOP type metrics + foreignMembers/ownMembers
    let mut type_metrics: BTreeMap<String, TypeMetrics> = BTreeMap::new();
    let mut fn_foreign_members: BTreeMap<String, (usize, Option<(String, Vec<String>)>, usize)> =
        BTreeMap::new();

    for t in project.types.values() {
        let methods: Vec<_> = project
            .functions
            .values()
            .filter(|f| f.owner_type.as_deref() == Some(t.id.as_str()))
            .collect();

        let method_count = methods.len();
        let member_count = t.members.len() + method_count;
        let blast_radius = unit_blast_radius.get(&t.id).map(|x| x.0).unwrap_or(0);

        if t.kind == "trait" {
            type_metrics.insert(
                t.id.clone(),
                TypeMetrics {
                    lines: t.lines,
                    member_count,
                    method_count,
                    dit: None,
                    cbo: None,
                    lcom4: None,
                    wmc: None,
                    atfd: None,
                    tcc: None,
                    blast_radius,
                },
            );
            continue;
        }

        // CBO: distinct non-stdlib targets from this type
        let mut cbo_targets: BTreeSet<String> = BTreeSet::new();
        for dep in &dependencies {
            if dep.from == t.id && dep.to != t.id && dep.stdlib != Some(true) && dep.kind != "import"
            {
                if project.types.contains_key(&dep.to) || dep.external == Some(true) {
                    cbo_targets.insert(dep.to.clone());
                }
            }
        }

        let wmc: usize = methods.iter().map(|m| m.cyclomatic).sum();

        // Instance methods with bodies for LCOM4, TCC, ATFD, foreignMembers
        let instance_methods: Vec<&crate::parser::ParsedFunction> = methods
            .iter()
            .copied()
            .filter(|m| !m.is_static && m.has_body)
            .collect();

        let lcom4 = if instance_methods.is_empty() {
            None
        } else {
            Some(compute_lcom4(&instance_methods))
        };

        let visible_methods: Vec<_> = instance_methods
            .iter()
            .copied()
            .filter(|m| m.visibility != "private")
            .collect();
        let tcc = if visible_methods.len() < 2 {
            None
        } else {
            let n = visible_methods.len();
            let np = n * (n - 1) / 2;
            let mut connected = 0usize;
            for i in 0..n {
                for j in (i + 1)..n {
                    if !visible_methods[i]
                        .own_fields
                        .is_disjoint(&visible_methods[j].own_fields)
                    {
                        connected += 1;
                    }
                }
            }
            Some(connected as f64 / np as f64)
        };

        // ATFD and per-method foreignMembers
        let mut type_atfd: BTreeSet<(String, String)> = BTreeSet::new();
        let m_ctx = project.modules.get(&t.module);
        for meth in &instance_methods {
            let mut by_target: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
            for (raw_target, field_name) in &meth.foreign_fields {
                if let Some((target_id, ext, _)) =
                    resolver.resolve_symbol(raw_target, &t.module, m_ctx)
                {
                    if !ext && target_id != t.id && project.types.contains_key(&target_id) {
                        type_atfd.insert((target_id.clone(), field_name.clone()));
                        by_target
                            .entry(target_id)
                            .or_default()
                            .insert(field_name.clone());
                    }
                }
            }
            let mut best_count = 0usize;
            let mut best_target: Option<(String, Vec<String>)> = None;
            for (tid, fset) in by_target {
                if fset.len() > best_count {
                    best_count = fset.len();
                    best_target = Some((tid, fset.into_iter().collect()));
                }
            }
            fn_foreign_members.insert(
                meth.id.clone(),
                (best_count, best_target, meth.own_fields.len()),
            );
        }

        type_metrics.insert(
            t.id.clone(),
            TypeMetrics {
                lines: t.lines,
                member_count,
                method_count,
                dit: Some(0),
                cbo: Some(cbo_targets.len()),
                lcom4,
                wmc: Some(wmc),
                atfd: Some(type_atfd.len()),
                tcc,
                blast_radius,
            },
        );
    }

    // 8. Pure functions fixed point + Paradigm evidence per module
    let pure_fns = compute_pure_functions(project);
    let (module_evidence, module_active_paradigms) = compute_paradigms(project, &pure_fns);

    // 9. Token clones (MNT003)
    let clones = detect_clones(source_files, min_clone_tokens);

    // 10. Coverage report (MNT004)
    let (file_coverage, coverage_report_found) = load_coverage(root, coverage_report, source_files);

    // 11. Callee time complexity propagation in Ordinal order (spec/metrics.md)
    let mut fn_effective_time: BTreeMap<String, (Option<usize>, Option<usize>, bool)> = BTreeMap::new();
    for (fid, f) in &project.functions {
        fn_effective_time.insert(fid.clone(), (f.time_degree, f.time_log_factor, f.time_exponential));
    }
    let fn_ids: Vec<String> = project.functions.keys().cloned().collect();
    for fid in &fn_ids {
        let f = &project.functions[fid];
        if !f.has_body || f.time_exponential {
            continue;
        }
        let m = project.modules.get(&f.module);
        let mut best_deg = f.time_degree.unwrap_or(0);
        let mut best_log = f.time_log_factor.unwrap_or(0);
        let mut best_exp = false;
        for (raw_callee, ldeg, llog) in &f.project_call_depths {
            if let Some((target_id, ext, _)) = resolver.resolve_symbol(raw_callee, &f.module, m) {
                if !ext && target_id != *fid {
                    if let Some(&(cdeg, clog, cexp)) = fn_effective_time.get(&target_id) {
                        if cexp {
                            best_exp = true;
                            break;
                        }
                        let tot_d = ldeg + cdeg.unwrap_or(0);
                        let tot_l = llog + clog.unwrap_or(0);
                        if tot_d > best_deg || (tot_d == best_deg && tot_l > best_log) {
                            best_deg = tot_d;
                            best_log = tot_l;
                        }
                    }
                }
            }
        }
        if best_exp {
            fn_effective_time.insert(fid.clone(), (None, None, true));
        } else {
            fn_effective_time.insert(fid.clone(), (Some(best_deg), Some(best_log), false));
        }
    }

    AnalyzedGraph {
        dependencies,
        cycles,
        module_metrics,
        type_metrics,
        fn_foreign_members,
        unit_blast_radius,
        member_resolved_types,
        module_evidence,
        module_active_paradigms,
        fn_resolved_type_tests,
        fn_effective_time,
        clones,
        file_coverage,
        coverage_report_found,
    }
}

struct Resolver<'a> {
    module_ids: &'a BTreeSet<String>,
    types_by_id: &'a BTreeMap<String, crate::parser::ParsedType>,
    types_by_mod_name: &'a BTreeMap<(String, String), String>,
    types_by_short: &'a BTreeMap<String, Vec<String>>,
    funcs_by_mod_name: &'a BTreeMap<(String, String), String>,
    funcs_by_short: &'a BTreeMap<String, Vec<String>>,
}

impl<'a> Resolver<'a> {
    fn resolve_import_module(
        &self,
        raw_use: &str,
        current_mod: &str,
    ) -> Option<(String, bool, bool)> {
        let cleaned = raw_use.trim_end_matches("::*");
        let first = cleaned.split("::").next().unwrap_or("");
        if matches!(first, "std" | "core" | "alloc") {
            return Some((first.to_string(), true, true));
        }
        let normalized = self.normalize_path(cleaned, current_mod);
        // Check exact module match
        if self.module_ids.contains(&normalized) {
            return Some((normalized, false, false));
        }
        // Check parent module (e.g. `use orders::cart::Cart` -> `orders::cart`)
        if let Some((parent, _)) = normalized.rsplit_once("::") {
            if self.module_ids.contains(parent) {
                return Some((parent.to_string(), false, false));
            }
        }
        // Suffix match for workspace / crate-prefixed paths
        for m in self.module_ids {
            if m.ends_with(&format!("::{}", normalized)) || normalized.ends_with(&format!("::{}", m))
            {
                return Some((m.clone(), false, false));
            }
            if let Some((parent, _)) = normalized.rsplit_once("::") {
                if m == parent || m.ends_with(&format!("::{}", parent)) {
                    return Some((m.clone(), false, false));
                }
            }
        }
        // External crate
        if !first.is_empty() && first != "crate" && first != "self" && first != "super" {
            return Some((first.to_string(), true, false));
        }
        None
    }

    fn resolve_symbol(
        &self,
        raw: &str,
        current_mod: &str,
        module: Option<&ParsedModule>,
    ) -> Option<(String, bool, bool)> {
        let raw = raw.trim();
        if raw.is_empty() || raw == "Self" || raw == "self" || raw == "_" {
            return None;
        }
        if is_rust_primitive_or_std(raw) {
            return Some((raw.to_string(), true, true));
        }
        let first = raw.split("::").next().unwrap_or("");
        if matches!(first, "std" | "core" | "alloc") {
            return Some((raw.to_string(), true, true));
        }

        // Expand alias from `use`
        let expanded = if let Some(m) = module {
            if let Some(full) = m.imported_aliases.get(raw) {
                full.clone()
            } else if let Some((head, tail)) = raw.split_once("::") {
                if let Some(full_head) = m.imported_aliases.get(head) {
                    format!("{}::{}", full_head, tail)
                } else {
                    raw.to_string()
                }
            } else {
                raw.to_string()
            }
        } else {
            raw.to_string()
        };

        let normalized = self.normalize_path(&expanded, current_mod);

        // 1. Direct type id match
        if self.types_by_id.contains_key(&normalized) {
            return Some((normalized, false, false));
        }
        // 2. Same module type or free function
        if !normalized.contains("::") {
            if let Some(tid) = self
                .types_by_mod_name
                .get(&(current_mod.to_string(), normalized.clone()))
            {
                return Some((tid.clone(), false, false));
            }
            if let Some(fid) = self
                .funcs_by_mod_name
                .get(&(current_mod.to_string(), normalized.clone()))
            {
                return Some((fid.clone(), false, false));
            }
        }
        // 3. Suffix match on project types (e.g. `orders::Order` matches `shop::orders::Order`)
        for tid in self.types_by_id.keys() {
            if tid == &normalized || tid.ends_with(&format!("::{}", normalized)) {
                return Some((tid.clone(), false, false));
            }
        }
        // 4. Module::name match for functions
        if let Some((mod_part, fn_part)) = normalized.rsplit_once("::") {
            if let Some(fid) = self
                .funcs_by_mod_name
                .get(&(mod_part.to_string(), fn_part.to_string()))
            {
                return Some((fid.clone(), false, false));
            }
        }
        // 5. Unique short name match across project (for glob imports)
        let short = normalized.rsplit("::").next().unwrap_or(&normalized);
        if let Some(cands) = self.types_by_short.get(short) {
            if cands.len() == 1 {
                return Some((cands[0].clone(), false, false));
            }
        }
        if let Some(cands) = self.funcs_by_short.get(short) {
            if cands.len() == 1 && !raw.contains("::") {
                return Some((cands[0].clone(), false, false));
            }
        }

        // External non-std symbol (only if capitalized type-like or qualified crate path)
        let last = normalized.rsplit("::").next().unwrap_or("");
        if normalized.contains("::") && !matches!(first, "crate" | "super" | "self") {
            return Some((normalized, true, false));
        }
        if last.chars().next().map(|c| c.is_ascii_uppercase()).unwrap_or(false) && last.len() > 1 {
            return Some((last.to_string(), true, false));
        }
        None
    }

    fn normalize_path(&self, raw: &str, current_mod: &str) -> String {
        if let Some(rest) = raw.strip_prefix("crate::") {
            return rest.to_string();
        }
        if let Some(rest) = raw.strip_prefix("self::") {
            return format!("{}::{}", current_mod, rest);
        }
        if let Some(rest) = raw.strip_prefix("super::") {
            let parent = current_mod.rsplit_once("::").map(|(p, _)| p).unwrap_or("");
            if parent.is_empty() {
                return rest.to_string();
            }
            return format!("{}::{}", parent, rest);
        }
        raw.to_string()
    }
}

fn is_rust_primitive_or_std(s: &str) -> bool {
    let short = s.rsplit("::").next().unwrap_or(s);
    matches!(
        short,
        "bool" | "char" | "str" | "i8" | "i16" | "i32" | "i64" | "i128" | "isize"
            | "u8" | "u16" | "u32" | "u64" | "u128" | "usize" | "f32" | "f64"
            | "String" | "Vec" | "VecDeque" | "LinkedList" | "HashMap" | "HashSet"
            | "BTreeMap" | "BTreeSet" | "BinaryHeap" | "Option" | "Result"
            | "Box" | "Rc" | "Arc" | "Cell" | "RefCell" | "Mutex" | "RwLock" | "Pin"
            | "Cow" | "Path" | "PathBuf" | "OsStr" | "OsString" | "Duration" | "Instant"
            | "Send" | "Sync" | "Clone" | "Copy" | "Debug" | "Display" | "Default"
            | "PartialEq" | "Eq" | "PartialOrd" | "Ord" | "Hash" | "Iterator"
            | "IntoIterator" | "From" | "Into" | "TryFrom" | "TryInto" | "AsRef"
            | "AsMut" | "Deref" | "DerefMut" | "Drop" | "Error" | "Future"
            | "Fn" | "FnMut" | "FnOnce" | "PhantomData" | "OnceLock" | "LazyLock"
            | "Some" | "None" | "Ok" | "Err"
    )
}

fn to_unit(entity_id: &str, project: &ParsedProject) -> String {
    if let Some(f) = project.functions.get(entity_id) {
        if let Some(owner) = &f.owner_type {
            return owner.clone();
        }
    }
    entity_id.to_string()
}

fn compute_lcom4(methods: &[&crate::parser::ParsedFunction]) -> usize {
    let n = methods.len();
    let mut adj: Vec<Vec<usize>> = vec![Vec::new(); n];
    for i in 0..n {
        for j in (i + 1)..n {
            let shared_field = !methods[i].own_fields.is_disjoint(&methods[j].own_fields);
            let calls = methods[i].own_method_calls.contains(&methods[j].name)
                || methods[j].own_method_calls.contains(&methods[i].name);
            if shared_field || calls {
                adj[i].push(j);
                adj[j].push(i);
            }
        }
    }
    let mut visited = vec![false; n];
    let mut components = 0usize;
    for i in 0..n {
        if !visited[i] {
            components += 1;
            let mut stack = vec![i];
            visited[i] = true;
            while let Some(u) = stack.pop() {
                for &v in &adj[u] {
                    if !visited[v] {
                        visited[v] = true;
                        stack.push(v);
                    }
                }
            }
        }
    }
    components
}

fn tarjan_scc(graph: &BTreeMap<String, BTreeSet<String>>) -> Vec<Vec<String>> {
    struct State<'a> {
        graph: &'a BTreeMap<String, BTreeSet<String>>,
        index: usize,
        indices: BTreeMap<String, usize>,
        lowlink: BTreeMap<String, usize>,
        on_stack: BTreeSet<String>,
        stack: Vec<String>,
        result: Vec<Vec<String>>,
    }

    fn strongconnect(v: &str, st: &mut State) {
        st.indices.insert(v.to_string(), st.index);
        st.lowlink.insert(v.to_string(), st.index);
        st.index += 1;
        st.stack.push(v.to_string());
        st.on_stack.insert(v.to_string());

        if let Some(neighbors) = st.graph.get(v) {
            for w in neighbors {
                if !st.indices.contains_key(w) {
                    strongconnect(w, st);
                    let lw = st.lowlink[w];
                    let lv = st.lowlink.get_mut(v).unwrap();
                    if lw < *lv {
                        *lv = lw;
                    }
                } else if st.on_stack.contains(w) {
                    let iw = st.indices[w];
                    let lv = st.lowlink.get_mut(v).unwrap();
                    if iw < *lv {
                        *lv = iw;
                    }
                }
            }
        }

        if st.lowlink[v] == st.indices[v] {
            let mut comp = Vec::new();
            while let Some(w) = st.stack.pop() {
                st.on_stack.remove(&w);
                let done = w == v;
                comp.push(w);
                if done {
                    break;
                }
            }
            if comp.len() >= 2 {
                comp.sort();
                st.result.push(comp);
            }
        }
    }

    let mut st = State {
        graph,
        index: 0,
        indices: BTreeMap::new(),
        lowlink: BTreeMap::new(),
        on_stack: BTreeSet::new(),
        stack: Vec::new(),
        result: Vec::new(),
    };
    for node in graph.keys() {
        if !st.indices.contains_key(node) {
            strongconnect(node, &mut st);
        }
    }
    st.result.sort_by(|a, b| a[0].cmp(&b[0]));
    st.result
}

fn compute_pure_functions(project: &ParsedProject) -> BTreeSet<String> {
    let mut pure: BTreeSet<String> = project
        .functions
        .values()
        .filter(|f| f.has_body && f.pure_local_ok)
        .map(|f| f.id.clone())
        .collect();

    let all_fn_names: BTreeMap<String, Vec<String>> = {
        let mut m: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for f in project.functions.values() {
            m.entry(f.name.clone()).or_default().push(f.id.clone());
        }
        m
    };

    // Greatest fixed point
    loop {
        let mut removed = Vec::new();
        for fid in &pure {
            let f = &project.functions[fid];
            for callee in &f.called_names {
                let short = callee.rsplit("::").next().unwrap_or(callee);
                if is_rust_primitive_or_std(short) {
                    continue;
                }
                if let Some(cands) = all_fn_names.get(short) {
                    if !cands.iter().any(|c| pure.contains(c)) {
                        removed.push(fid.clone());
                        break;
                    }
                } else {
                    // External unknown function -> conservative: not pure
                    removed.push(fid.clone());
                    break;
                }
            }
        }
        if removed.is_empty() {
            break;
        }
        for r in removed {
            pure.remove(&r);
        }
    }

    pure
}

fn compute_paradigms(
    project: &ParsedProject,
    pure_fns: &BTreeSet<String>,
) -> (BTreeMap<String, Vec<Evidence>>, BTreeMap<String, Vec<String>>) {
    let mut out_ev: BTreeMap<String, Vec<Evidence>> = BTreeMap::new();
    let mut out_act: BTreeMap<String, Vec<String>> = BTreeMap::new();

    for (mod_id, m) in &project.modules {
        let mut evidence: Vec<Evidence> = Vec::new();
        let mut active: BTreeSet<String> = BTreeSet::new();

        let mod_types: Vec<_> = project
            .types
            .values()
            .filter(|t| t.module == *mod_id)
            .collect();
        let mod_fns: Vec<_> = project
            .functions
            .values()
            .filter(|f| f.module == *mod_id)
            .collect();

        // OOP
        let oop_classes: Vec<String> = mod_types
            .iter()
            .filter(|t| {
                (t.kind == "struct" || t.kind == "enum")
                    && (!t.members.is_empty()
                        || mod_fns
                            .iter()
                            .any(|f| f.owner_type.as_deref() == Some(t.id.as_str())))
            })
            .map(|t| t.id.clone())
            .collect();
        if !oop_classes.is_empty() {
            active.insert("oop".to_string());
            evidence.push(mk_ev("oop", "oop.classes", "structs and enums with fields or methods", &oop_classes));
        }

        let mutable_classes: Vec<String> = mod_types
            .iter()
            .filter(|t| {
                t.kind == "struct"
                    && !t.members.is_empty()
                    && (t.has_mut_self_method || t.has_interior_mutability)
            })
            .map(|t| t.id.clone())
            .collect();
        if !mutable_classes.is_empty() {
            evidence.push(mk_ev("oop", "oop.mutable-state-classes", "structs with mutable state", &mutable_classes));
        }

        let inheritance: Vec<String> = mod_types
            .iter()
            .filter(|t| !t.super_types.is_empty())
            .map(|t| t.id.clone())
            .collect();
        if !inheritance.is_empty() {
            evidence.push(mk_ev("oop", "oop.inheritance", "types implementing traits or supertraits", &inheritance));
        }

        let abstractions: Vec<String> = mod_types
            .iter()
            .filter(|t| t.is_abstract)
            .map(|t| t.id.clone())
            .collect();
        if !abstractions.is_empty() {
            evidence.push(mk_ev("oop", "oop.abstractions", "traits", &abstractions));
        }

        // Functional
        let pure_in_mod: Vec<String> = mod_fns
            .iter()
            .filter(|f| pure_fns.contains(&f.id))
            .map(|f| f.id.clone())
            .collect();
        if !pure_in_mod.is_empty() {
            active.insert("functional".to_string());
            evidence.push(mk_ev("functional", "fp.pure-functions", "pure functions", &pure_in_mod));
        }

        let hof_in_mod: Vec<String> = mod_fns
            .iter()
            .filter(|f| f.hof_order >= 2)
            .map(|f| f.id.clone())
            .collect();
        if !hof_in_mod.is_empty() {
            active.insert("functional".to_string());
            evidence.push(mk_ev("functional", "fp.higher-order", "higher-order functions", &hof_in_mod));
        }

        let lambda_fns: Vec<String> = mod_fns
            .iter()
            .filter(|f| f.lambda_arg_count > 0)
            .map(|f| f.id.clone())
            .collect();
        if !lambda_fns.is_empty() {
            evidence.push(mk_ev("functional", "fp.lambdas", "closures passed as arguments", &lambda_fns));
        }

        let immut_types: Vec<String> = mod_types
            .iter()
            .filter(|t| {
                t.kind == "struct"
                    && !t.members.is_empty()
                    && !t.has_mut_self_method
                    && !t.has_interior_mutability
            })
            .map(|t| t.id.clone())
            .collect();
        if !immut_types.is_empty() {
            evidence.push(mk_ev("functional", "fp.immutable-types", "immutable structs", &immut_types));
        }

        // Structural
        let free_fns: Vec<String> = mod_fns
            .iter()
            .filter(|f| f.owner_type.is_none())
            .map(|f| f.id.clone())
            .collect();
        if !free_fns.is_empty() {
            active.insert("structural".to_string());
            evidence.push(mk_ev("structural", "str.free-functions", "free functions", &free_fns));
        }

        let cf_fns: Vec<String> = mod_fns
            .iter()
            .filter(|f| f.cyclomatic > 1)
            .map(|f| f.id.clone())
            .collect();
        if !cf_fns.is_empty() {
            active.insert("structural".to_string());
            evidence.push(mk_ev("structural", "str.control-flow", "functions with control flow", &cf_fns));
        }

        let globals: Vec<String> = m
            .global_mutables
            .iter()
            .map(|(n, _, _)| format!("{}::{}", mod_id, n))
            .collect();
        if !globals.is_empty() {
            evidence.push(mk_ev("structural", "str.global-state", "mutable static variables", &globals));
        }

        // Concurrency
        if !m.conc_async.is_empty() {
            active.insert("concurrency".to_string());
            let ex: Vec<String> = m.conc_async.iter().cloned().collect();
            evidence.push(mk_ev("concurrency", "conc.async", "async functions and futures", &ex));
        }
        if !m.conc_threads.is_empty() {
            active.insert("concurrency".to_string());
            let ex: Vec<String> = m.conc_threads.iter().cloned().collect();
            evidence.push(mk_ev("concurrency", "conc.threads", "threads and spawned tasks", &ex));
        }
        if !m.conc_channels.is_empty() {
            active.insert("concurrency".to_string());
            let ex: Vec<String> = m.conc_channels.iter().cloned().collect();
            evidence.push(mk_ev("concurrency", "conc.channels", "channels", &ex));
        }
        if !m.conc_reactive.is_empty() {
            active.insert("concurrency".to_string());
            let ex: Vec<String> = m.conc_reactive.iter().cloned().collect();
            evidence.push(mk_ev("concurrency", "conc.reactive", "async streams", &ex));
        }
        if !m.conc_locks.is_empty() {
            let ex: Vec<String> = m.conc_locks.iter().cloned().collect();
            evidence.push(mk_ev("concurrency", "conc.locks", "synchronization primitives", &ex));
        }

        out_ev.insert(mod_id.clone(), evidence);
        out_act.insert(mod_id.clone(), active.into_iter().collect());
    }

    (out_ev, out_act)
}

fn mk_ev(paradigm: &str, kind: &str, desc: &str, items: &[String]) -> Evidence {
    let mut sorted: Vec<String> = items.to_vec();
    sorted.sort();
    sorted.dedup();
    let count = sorted.len();
    sorted.truncate(5);
    Evidence {
        paradigm: paradigm.to_string(),
        kind: kind.to_string(),
        count,
        description: desc.to_string(),
        examples: sorted,
    }
}

fn detect_clones(source_files: &[SourceFile], min_tokens: usize) -> Vec<CloneHit> {
    if min_tokens == 0 {
        return Vec::new();
    }
    let mut file_tokens: Vec<(String, String, Vec<(String, usize)>)> = Vec::new();
    for sf in source_files {
        let toks = normalize_tokens_for_clones(&sf.content);
        if toks.len() >= min_tokens {
            file_tokens.push((sf.rel_path.clone(), sf.module_id.clone(), toks));
        }
    }

    let mut seen: BTreeMap<Vec<String>, (usize, usize)> = BTreeMap::new();
    let mut hits: Vec<CloneHit> = Vec::new();
    let mut reported_lines: BTreeSet<(String, usize)> = BTreeSet::new();

    for (fi, (path, mod_id, toks)) in file_tokens.iter().enumerate() {
        let mut idx = 0;
        while idx + min_tokens <= toks.len() {
            if toks[idx].0 == "}" {
                idx += 1;
                continue;
            }
            let window: Vec<String> = toks[idx..idx + min_tokens]
                .iter()
                .map(|(t, _)| t.clone())
                .collect();
            if let Some(&(other_fi, other_idx)) = seen.get(&window) {
                let same_overlap = other_fi == fi && idx < other_idx + min_tokens;
                if !same_overlap {
                    // Extend match to its full maximal clone length
                    let other_toks = &file_tokens[other_fi].2;
                    let mut clone_len = min_tokens;
                    while idx + clone_len < toks.len()
                        && other_idx + clone_len < other_toks.len()
                        && toks[idx + clone_len].0 == other_toks[other_idx + clone_len].0
                    {
                        clone_len += 1;
                    }
                    let line = toks[idx].1;
                    let other_file = file_tokens[other_fi].0.clone();
                    let other_line = other_toks[other_idx].1;
                    if reported_lines.insert((path.clone(), line)) {
                        hits.push(CloneHit {
                            tokens: clone_len,
                            file: path.clone(),
                            line,
                            other_file,
                            other_line,
                            module: mod_id.clone(),
                        });
                    }
                    idx += clone_len;
                    continue;
                }
            } else {
                seen.insert(window, (fi, idx));
            }
            idx += 1;
        }
    }

    hits
}

fn normalize_tokens_for_clones(content: &str) -> Vec<(String, usize)> {
    let mut out = Vec::new();
    for (line_idx, raw_line) in content.lines().enumerate() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty()
            || trimmed.starts_with("//")
            || trimmed.starts_with("use ")
            || trimmed.starts_with("pub use ")
        {
            continue;
        }
        let line_no = line_idx + 1;
        let bytes = trimmed.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            let b = bytes[i];
            if b.is_ascii_whitespace() {
                i += 1;
                continue;
            }
            if b == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'/' {
                break;
            }
            if b == b'"' {
                i += 1;
                while i < bytes.len() {
                    if bytes[i] == b'\\' {
                        i += 2;
                    } else if bytes[i] == b'"' {
                        i += 1;
                        break;
                    } else {
                        i += 1;
                    }
                }
                out.push(("$LIT".to_string(), line_no));
                continue;
            }
            if b.is_ascii_digit() {
                while i < bytes.len()
                    && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_' || bytes[i] == b'.')
                {
                    i += 1;
                }
                out.push(("$LIT".to_string(), line_no));
                continue;
            }
            if b.is_ascii_alphabetic() || b == b'_' {
                let start = i;
                while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                    i += 1;
                }
                let word = &trimmed[start..i];
                if is_rust_keyword(word) {
                    out.push((word.to_string(), line_no));
                } else {
                    out.push(("$ID".to_string(), line_no));
                }
                continue;
            }
            out.push(((b as char).to_string(), line_no));
            i += 1;
        }
    }
    out
}

fn is_rust_keyword(w: &str) -> bool {
    matches!(
        w,
        "as" | "async" | "await" | "break" | "const" | "continue" | "crate" | "else" | "enum"
            | "extern" | "false" | "fn" | "for" | "if" | "impl" | "in" | "let" | "loop" | "match"
            | "mod" | "move" | "mut" | "pub" | "ref" | "return" | "self" | "Self" | "static"
            | "struct" | "super" | "trait" | "true" | "type" | "unsafe" | "use" | "where" | "while"
    )
}

fn load_coverage(
    root: &Path,
    report_rel: &str,
    source_files: &[SourceFile],
) -> (BTreeMap<String, f64>, bool) {
    let mut map = BTreeMap::new();
    if report_rel.is_empty() {
        return (map, false);
    }
    let path = root.join(report_rel);
    let Ok(text) = fs::read_to_string(&path) else {
        return (map, false);
    };

    // Parse LCOV (SF: / DA:line,hits / end_of_record)
    let mut entries: Vec<(String, usize, usize)> = Vec::new();
    if report_rel.to_ascii_lowercase().ends_with(".xml") {
        // Basic Cobertura XML parsing: <class filename="..."> ... <line number="..." hits="..."/>
        let mut cur_file: Option<String> = None;
        let mut total = 0usize;
        let mut covered = 0usize;
        for line in text.lines() {
            let t = line.trim();
            if let Some(pos) = t.find("filename=\"") {
                if let Some(f) = cur_file.take() {
                    entries.push((f, covered, total));
                }
                let rest = &t[pos + 10..];
                if let Some(end) = rest.find('"') {
                    cur_file = Some(rest[..end].replace('\\', "/"));
                    total = 0;
                    covered = 0;
                }
            } else if t.starts_with("<line ") {
                if let Some(hpos) = t.find("hits=\"") {
                    let rest = &t[hpos + 6..];
                    if let Some(end) = rest.find('"') {
                        if let Ok(hits) = rest[..end].parse::<usize>() {
                            total += 1;
                            if hits > 0 {
                                covered += 1;
                            }
                        }
                    }
                }
            }
        }
        if let Some(f) = cur_file {
            entries.push((f, covered, total));
        }
    } else {
        let mut cur_file: Option<String> = None;
        let mut total = 0usize;
        let mut covered = 0usize;
        for line in text.lines() {
            let t = line.trim();
            if let Some(sf) = t.strip_prefix("SF:") {
                cur_file = Some(sf.trim().replace('\\', "/"));
                total = 0;
                covered = 0;
            } else if let Some(da) = t.strip_prefix("DA:") {
                if let Some((_, hits_s)) = da.split_once(',') {
                    if let Ok(hits) = hits_s.trim().parse::<usize>() {
                        total += 1;
                        if hits > 0 {
                            covered += 1;
                        }
                    }
                }
            } else if t == "end_of_record" {
                if let Some(f) = cur_file.take() {
                    entries.push((f, covered, total));
                }
            }
        }
        if let Some(f) = cur_file {
            entries.push((f, covered, total));
        }
    }

    for sf in source_files {
        let sf_lower = sf.rel_path.to_ascii_lowercase();
        for (rep_path, cov, tot) in &entries {
            let rep_lower = rep_path.to_ascii_lowercase();
            if rep_lower == sf_lower || rep_lower.ends_with(&format!("/{}", sf_lower)) {
                let pct = if *tot == 0 {
                    100.0
                } else {
                    100.0 * (*cov as f64) / (*tot as f64)
                };
                map.insert(sf.rel_path.clone(), pct);
                break;
            }
        }
    }

    (map, true)
}
