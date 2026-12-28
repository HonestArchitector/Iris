mod cache;
mod catalog;
mod discover;
mod graph;
mod model;
mod parser;
mod rules;

use catalog::Catalog;
use model::{
    AnalyzerInfo, Checks, Config, Facts, FileFact, FunctionFact, ModuleFact, TypeFact,
    ANALYZER_NAME, ANALYZER_VERSION, LANGUAGE, SCHEMA_VERSION, j_f64, j_int, round3,
};
use std::collections::{BTreeMap, BTreeSet};
use std::env;
use std::fs;
use std::path::PathBuf;
use std::process;

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.is_empty() {
        eprintln!("Usage: iris-rust <manifest|analyze> [options]");
        process::exit(2);
    }

    let catalog = Catalog::load();

    match args[0].as_str() {
        "manifest" => {
            let manifest = catalog.build_manifest();
            println!("{}", serde_json::to_string_pretty(&manifest).unwrap());
        }
        "analyze" => {
            run_analyze(&catalog, &args[1..]);
        }
        other => {
            eprintln!("Unknown command '{}'. Expected 'manifest' or 'analyze'.", other);
            process::exit(2);
        }
    }
}

fn run_analyze(catalog: &Catalog, args: &[String]) {
    let mut root: Option<PathBuf> = None;
    let mut explicit_files: Option<Vec<String>> = None;
    let mut sarif_path: Option<String> = None;
    let mut config_path: Option<PathBuf> = None;
    let mut only_rules: Option<BTreeSet<String>> = None;
    let mut cache_dir: Option<PathBuf> = None;
    let mut changed_set: Option<BTreeSet<String>> = None;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--root" => {
                i += 1;
                if i >= args.len() {
                    eprintln!("--root requires a path");
                    process::exit(2);
                }
                root = Some(PathBuf::from(&args[i]));
            }
            "--files" => {
                i += 1;
                if i >= args.len() {
                    eprintln!("--files requires a list");
                    process::exit(2);
                }
                let list: Vec<String> = args[i]
                    .split(',')
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
                explicit_files = Some(list);
            }
            "--sarif" => {
                i += 1;
                if i >= args.len() {
                    eprintln!("--sarif requires a path");
                    process::exit(2);
                }
                sarif_path = Some(args[i].clone());
            }
            "--config" => {
                i += 1;
                if i >= args.len() {
                    eprintln!("--config requires a path");
                    process::exit(2);
                }
                config_path = Some(PathBuf::from(&args[i]));
            }
            "--rules" => {
                i += 1;
                if i >= args.len() {
                    eprintln!("--rules requires a list");
                    process::exit(2);
                }
                let set: BTreeSet<String> = args[i]
                    .split(',')
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
                only_rules = Some(set);
            }
            "--cache" => {
                i += 1;
                if i >= args.len() {
                    eprintln!("--cache requires a directory path");
                    process::exit(2);
                }
                cache_dir = Some(PathBuf::from(&args[i]));
            }
            "--changed" => {
                i += 1;
                if i >= args.len() {
                    eprintln!("--changed requires a file list or @file");
                    process::exit(2);
                }
                let parsed = cache::parse_changed_arg(&args[i]);
                changed_set
                    .get_or_insert_with(BTreeSet::new)
                    .extend(parsed);
            }
            other => {
                eprintln!("Unknown option '{}'", other);
                process::exit(2);
            }
        }
        i += 1;
    }

    let Some(root_dir) = root else {
        eprintln!("--root is required");
        process::exit(2);
    };
    if !root_dir.is_dir() {
        eprintln!("Root path '{}' is not a directory", root_dir.display());
        process::exit(2);
    }

    let config: Config = if let Some(cp) = config_path {
        match fs::read_to_string(&cp) {
            Ok(text) => match serde_json::from_str(&text) {
                Ok(c) => c,
                Err(err) => {
                    eprintln!("Invalid config '{}': {}", cp.display(), err);
                    process::exit(3);
                }
            },
            Err(err) => {
                eprintln!("Cannot read config '{}': {}", cp.display(), err);
                process::exit(3);
            }
        }
    } else {
        Config::default()
    };

    let practice_rules = match catalog.validate_practices(&config) {
        Ok(p) => p,
        Err(err) => {
            eprintln!("{}", err);
            process::exit(3);
        }
    };

    let (facts_json, sarif_json, has_parse_errors) = execute_analysis(
        catalog,
        &config,
        &root_dir,
        explicit_files.as_deref(),
        only_rules.as_ref(),
        practice_rules.as_ref(),
        sarif_path.as_deref(),
        cache_dir.as_deref(),
        changed_set.as_ref(),
    );

    if let (Some(sp), Some(sarif_text)) = (&sarif_path, sarif_json) {
        if let Some(parent) = PathBuf::from(sp).parent() {
            if !parent.as_os_str().is_empty() {
                let _ = fs::create_dir_all(parent);
            }
        }
        if let Err(err) = fs::write(sp, sarif_text) {
            eprintln!("Failed to write SARIF '{}': {}", sp, err);
            process::exit(1);
        }
    }

    println!("{}", facts_json);
    if has_parse_errors {
        process::exit(4);
    }
}

#[allow(clippy::too_many_arguments)]
fn execute_analysis(
    catalog: &Catalog,
    config: &Config,
    root_dir: &std::path::Path,
    explicit_files: Option<&[String]>,
    only_rules: Option<&BTreeSet<String>>,
    practice_rules: Option<&BTreeSet<String>>,
    sarif_path: Option<&str>,
    cache_dir: Option<&std::path::Path>,
    changed_set: Option<&BTreeSet<String>>,
) -> (String, Option<String>, bool) {
    let min_clone_tokens = catalog.threshold_usize(config, "MNT003", "minTokens", 100);
    let cov_report = catalog.threshold_str(config, "MNT004", "report");
    let (include, exclude) = config.scope();

    let (project, source_files, precomputed_clone_tokens) = if let Some(cdir) = cache_dir {
        let file_paths = discover::discover_file_paths(root_dir, explicit_files, &include, &exclude);
        let (proj, sfs, toks) = parser::parse_project_with_cache(
            file_paths,
            root_dir,
            cdir,
            changed_set,
            min_clone_tokens,
        );
        (proj, sfs, Some(toks))
    } else {
        let sfs = discover::discover_files(root_dir, explicit_files, &include, &exclude);
        let proj = parser::parse_project(&sfs);
        (proj, sfs, None)
    };

    let graph = graph::analyze_graph_with_tokens(
        &project,
        &source_files,
        root_dir,
        min_clone_tokens,
        &cov_report,
        precomputed_clone_tokens.as_ref(),
    );

    let rules_out = rules::run_rules(
        catalog,
        config,
        only_rules,
        practice_rules,
        &project,
        &graph,
        &source_files,
    );

    let (checks, sarif_json) = if let Some(sp) = sarif_path {
        let sarif = rules::build_sarif(catalog, &rules_out.findings);
        (
            Some(Checks {
                sarif_file: Some(sp.replace('\\', "/")),
                result_count: rules_out.findings.len(),
            }),
            Some(serde_json::to_string_pretty(&sarif).unwrap() + "\n"),
        )
    } else {
        (None, None)
    };

    // Assemble Facts document (contracts/facts.schema.json 1.3.0)
    let files: Vec<FileFact> = project
        .files
        .iter()
        .map(|f| FileFact {
            path: f.rel_path.clone(),
            lines: f.lines,
            loc: f.loc,
            coverage: graph.file_coverage.get(&f.rel_path).map(|v| round3(*v)),
            module: Some(f.module_id.clone()),
            parsed: f.parsed,
        })
        .collect();

    let modules: Vec<ModuleFact> = project
        .modules
        .values()
        .map(|m| {
            let mm = &graph.module_metrics[&m.id];
            let mut metrics = BTreeMap::new();
            metrics.insert("ca".to_string(), j_int(mm.ca));
            metrics.insert("ce".to_string(), j_int(mm.ce));
            metrics.insert("instability".to_string(), mm.instability.and_then(|v| j_f64(round3(v))));
            metrics.insert("abstractness".to_string(), mm.abstractness.and_then(|v| j_f64(round3(v))));
            metrics.insert("distance".to_string(), mm.distance.and_then(|v| j_f64(round3(v))));

            ModuleFact {
                id: m.id.clone(),
                name: m.name.clone(),
                files: m.files.iter().cloned().collect(),
                loc: m.loc,
                metrics,
                paradigm_evidence: graph.module_evidence.get(&m.id).cloned().unwrap_or_default(),
                active_paradigms: graph
                    .module_active_paradigms
                    .get(&m.id)
                    .cloned()
                    .unwrap_or_default(),
                health: rules_out.module_health.get(&m.id).cloned(),
            }
        })
        .collect();

    let types: Vec<TypeFact> = project
        .types
        .values()
        .map(|t| {
            let tm = &graph.type_metrics[&t.id];
            let mut metrics = BTreeMap::new();
            metrics.insert("lines".to_string(), j_int(tm.lines));
            metrics.insert("memberCount".to_string(), j_int(tm.member_count));
            metrics.insert("methodCount".to_string(), j_int(tm.method_count));
            metrics.insert("dit".to_string(), tm.dit.and_then(j_int));
            metrics.insert("cbo".to_string(), tm.cbo.and_then(j_int));
            metrics.insert("lcom4".to_string(), tm.lcom4.and_then(j_int));
            metrics.insert("wmc".to_string(), tm.wmc.and_then(j_int));
            metrics.insert("atfd".to_string(), tm.atfd.and_then(j_int));
            metrics.insert("tcc".to_string(), tm.tcc.and_then(|v| j_f64(round3(v))));
            metrics.insert("blastRadius".to_string(), j_int(tm.blast_radius));

            let members: Vec<_> = t
                .members
                .iter()
                .map(|pm| {
                    let mut fact = pm.fact.clone();
                    if let Some(resolved) =
                        graph.member_resolved_types.get(&(t.id.clone(), fact.name.clone()))
                    {
                        fact.target_type = Some(resolved.clone());
                    }
                    fact
                })
                .collect();

            TypeFact {
                id: t.id.clone(),
                name: t.name.clone(),
                module: t.module.clone(),
                kind: t.kind.clone(),
                is_abstract: t.is_abstract,
                location: t.location.clone(),
                type_parameters: if t.type_parameters.is_empty() {
                    None
                } else {
                    Some(t.type_parameters.clone())
                },
                members: Some(members),
                metrics,
            }
        })
        .collect();

    let functions: Vec<FunctionFact> = project
        .functions
        .values()
        .map(|f| {
            let mut metrics = BTreeMap::new();
            metrics.insert("cyclomatic".to_string(), j_int(f.cyclomatic));
            metrics.insert("maxNesting".to_string(), j_int(f.max_nesting));
            metrics.insert("parameterCount".to_string(), j_int(f.parameters.len()));
            metrics.insert("lines".to_string(), j_int(f.lines));
            metrics.insert(
                "halsteadVolume".to_string(),
                f.halstead_volume.and_then(|v| j_f64(round3(v))),
            );
            metrics.insert(
                "maintainabilityIndex".to_string(),
                f.maintainability_index.and_then(|v| j_f64(round3(v))),
            );
            let br_unit = f.owner_type.as_deref().unwrap_or(&f.id);
            let br = graph.unit_blast_radius.get(br_unit).map(|x| x.0).unwrap_or(0);
            metrics.insert("blastRadius".to_string(), j_int(br));
            metrics.insert("hofOrder".to_string(), j_int(f.hof_order));
            metrics.insert("lambdaNesting".to_string(), j_int(f.lambda_nesting));
            let tt_count = graph
                .fn_resolved_type_tests
                .get(&f.id)
                .map(|v| v.len())
                .unwrap_or(0);
            metrics.insert("typeTests".to_string(), j_int(tt_count));

            if f.has_body {
                let (tdeg, tlog, texp) = graph
                    .fn_effective_time
                    .get(&f.id)
                    .copied()
                    .unwrap_or((f.time_degree, f.time_log_factor, f.time_exponential));
                metrics.insert("timeDegree".to_string(), tdeg.and_then(j_int));
                metrics.insert("timeLogFactor".to_string(), tlog.and_then(j_int));
                metrics.insert(
                    "timeExponential".to_string(),
                    j_int(if texp { 1 } else { 0 }),
                );
                metrics.insert("spaceDegree".to_string(), j_int(f.space_degree));
                metrics.insert("allocationDepth".to_string(), j_int(f.allocation_depth));
            } else {
                metrics.insert("timeDegree".to_string(), None);
                metrics.insert("timeLogFactor".to_string(), None);
                metrics.insert("timeExponential".to_string(), None);
                metrics.insert("spaceDegree".to_string(), None);
                metrics.insert("allocationDepth".to_string(), None);
            }

            if let Some((fm, _, om)) = graph.fn_foreign_members.get(&f.id) {
                metrics.insert("foreignMembers".to_string(), j_int(*fm));
                metrics.insert("ownMembers".to_string(), j_int(*om));
            } else {
                metrics.insert("foreignMembers".to_string(), None);
                metrics.insert("ownMembers".to_string(), None);
            }

            FunctionFact {
                id: f.id.clone(),
                name: f.name.clone(),
                module: f.module.clone(),
                owner_type: f.owner_type.clone(),
                kind: f.kind.clone(),
                visibility: f.visibility.clone(),
                location: f.location.clone(),
                parameters: Some(f.parameters.clone()),
                return_type_name: f.return_type_name.clone(),
                is_static: Some(f.is_static),
                is_abstract: Some(f.is_abstract),
                metrics,
            }
        })
        .collect();

    let mut diagnostics = project.diagnostics;
    diagnostics.extend(rules_out.diagnostics);

    let facts = Facts {
        schema_version: SCHEMA_VERSION.to_string(),
        analyzer: AnalyzerInfo {
            name: ANALYZER_NAME.to_string(),
            version: ANALYZER_VERSION.to_string(),
            language: LANGUAGE.to_string(),
            semantic: false,
        },
        files,
        modules,
        types,
        functions,
        dependencies: graph.dependencies,
        cycles: Some(graph.cycles),
        health: Some(rules_out.project_health),
        skipped_rules: rules_out.skipped,
        checks,
        diagnostics,
    };

    let has_parse_errors = facts.files.iter().any(|f| !f.parsed);
    let facts_json = serde_json::to_string_pretty(&facts).unwrap();
    (facts_json, sarif_json, has_parse_errors)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manifest_is_valid_and_deterministic() {
        let cat = Catalog::load();
        let m1 = serde_json::to_string_pretty(&cat.build_manifest()).unwrap();
        let m2 = serde_json::to_string_pretty(&cat.build_manifest()).unwrap();
        assert_eq!(m1, m2);
        assert!(m1.contains("\"language\": \"rust\""));
        assert!(m1.contains("\"CON001\""));
        assert!(m1.contains("\"incremental\": true"));
    }

    #[test]
    fn all_supported_rules_exist_in_spec() {
        let cat = Catalog::load();
        for id in catalog::SUPPORTED_RULES {
            assert!(
                cat.rules.contains_key(*id),
                "Supported rule {} missing from spec rules.json",
                id
            );
        }
    }

    #[test]
    fn suppression_directives_parse_correctly() {
        let src = "// iris-disable-next-line CC001, MNT001 -- ok\nfn foo() {}\n// iris-disable-line STR002\nstatic mut X: i32 = 0;\n";
        let (lines, loc, supp, _) = discover::scan_lines_and_comments(src);
        assert_eq!(lines, 4);
        assert_eq!(loc, 2);
        assert!(supp.is_suppressed(2, "CC001"));
        assert!(supp.is_suppressed(2, "mnt001"));
        assert!(!supp.is_suppressed(2, "CC002"));
        assert!(supp.is_suppressed(3, "STR002"));
    }

    #[test]
    fn self_analysis_produces_deterministic_facts() {
        let cat = Catalog::load();
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let files = discover::discover_files(&root, None, &[], &[]);
        assert!(files.len() >= 5);
        let proj = parser::parse_project(&files);
        assert!(proj.files.iter().all(|f| f.parsed));
        let g = graph::analyze_graph(&proj, &files, &root, 100, "");
        assert!(!proj.types.is_empty());
        assert!(!proj.functions.is_empty());
        assert!(!g.dependencies.is_empty());
        let out = rules::run_rules(&cat, &Config::default(), None, None, &proj, &g, &files);
        let sarif = rules::build_sarif(&cat, &out.findings);
        assert_eq!(sarif["version"], "2.1.0");
    }

    #[test]
    fn incremental_cache_matches_clean_analysis_byte_for_byte() {
        use std::time::{SystemTime, UNIX_EPOCH};

        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base = std::env::temp_dir().join(format!(
            "iris_rust_inc_test_{}_{}",
            std::process::id(),
            nanos
        ));
        let proj_dir = base.join("proj");
        let src_dir = proj_dir.join("src");
        let cache_dir = base.join("cache");
        fs::create_dir_all(&src_dir).unwrap();

        fs::write(
            proj_dir.join("Cargo.toml"),
            "[package]\nname = \"demo-inc\"\nversion = \"0.1.0\"\nedition = \"2021\"\n",
        )
        .unwrap();
        fs::write(
            src_dir.join("lib.rs"),
            "pub mod worker;\npub mod types;\n",
        )
        .unwrap();
        fs::write(
            src_dir.join("types.rs"),
            "use std::sync::Mutex;\n\
             pub trait Runner { fn run(&self, x: i32) -> i32; }\n\
             pub struct Service {\n\
                 pub state: Mutex<i32>,\n\
                 pub name: String,\n\
             }\n\
             impl Service {\n\
                 pub const MAX_ITEMS: usize = 16;\n\
                 pub fn update(&mut self, v: i32) -> i32 { v + 1 }\n\
             }\n",
        )
        .unwrap();
        let worker_v1 = "use crate::types::{Runner, Service};\n\
             use std::thread;\n\
             impl Runner for Service {\n\
                 fn run(&self, x: i32) -> i32 {\n\
                     let _g = self.state.lock();\n\
                     if x > 0 { x * 2 } else { 0 }\n\
                 }\n\
             }\n\
             impl Service {\n\
                 pub async fn fetch(&self) {\n\
                     thread::sleep(std::time::Duration::from_millis(1));\n\
                 }\n\
                 pub fn update(&mut self, v: i32) -> i32 { v * 2 }\n\
             }\n\
             pub fn helper(n: usize) -> usize { n + 1 }\n";
        fs::write(src_dir.join("worker.rs"), worker_v1).unwrap();

        let cat = Catalog::load();
        let cfg = Config::default();
        let sarif_path = "out.sarif";

        // (a) Clean run vs cold cache
        let (clean_facts, clean_sarif, clean_err) =
            execute_analysis(&cat, &cfg, &proj_dir, None, None, None, Some(sarif_path), None, None);
        let (cold_facts, cold_sarif, cold_err) = execute_analysis(
            &cat,
            &cfg,
            &proj_dir,
            None,
            None,
            None,
            Some(sarif_path),
            Some(&cache_dir),
            None,
        );
        assert_eq!(clean_err, cold_err);
        assert_eq!(clean_facts, cold_facts);
        assert_eq!(clean_sarif, cold_sarif);
        assert!(cache::cache_file_path(&cache_dir).is_file());

        // (b) Clean run vs warm cache (must not rewrite cache file when dirty == false)
        let cache_path = cache::cache_file_path(&cache_dir);
        let mtime_before = fs::metadata(&cache_path).unwrap().modified().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(25));
        let (warm_facts, warm_sarif, warm_err) = execute_analysis(
            &cat,
            &cfg,
            &proj_dir,
            None,
            None,
            None,
            Some(sarif_path),
            Some(&cache_dir),
            None,
        );
        let mtime_after = fs::metadata(&cache_path).unwrap().modified().unwrap();
        assert_eq!(mtime_before, mtime_after, "warm cache run must not rewrite cache");
        assert_eq!(clean_err, warm_err);
        assert_eq!(clean_facts, warm_facts);
        assert_eq!(clean_sarif, warm_sarif);

        // (c) Edit 1 file + --cache --changed vs clean run after edit
        let worker_v2 = "use crate::types::{Runner, Service};\n\
             impl Runner for Service {\n\
                 fn run(&self, x: i32) -> i32 {\n\
                     if x > 10 { x + 5 } else if x > 0 { x * 2 } else { -1 }\n\
                 }\n\
             }\n\
             impl Service {\n\
                 pub async fn fetch(&self) {}\n\
             }\n\
             pub fn helper(n: usize) -> usize { n * 3 }\n\
             pub fn extra_fn(v: Vec<i32>) -> usize { v.len() }\n";
        fs::write(src_dir.join("worker.rs"), worker_v2).unwrap();

        let changed = cache::parse_changed_arg("src/worker.rs");
        let (inc_facts, inc_sarif, inc_err) = execute_analysis(
            &cat,
            &cfg,
            &proj_dir,
            None,
            None,
            None,
            Some(sarif_path),
            Some(&cache_dir),
            Some(&changed),
        );
        let (clean2_facts, clean2_sarif, clean2_err) =
            execute_analysis(&cat, &cfg, &proj_dir, None, None, None, Some(sarif_path), None, None);
        assert_eq!(clean2_err, inc_err);
        assert_eq!(clean2_facts, inc_facts);
        assert_eq!(clean2_sarif, inc_sarif);
        assert_ne!(clean_facts, clean2_facts);

        // (d) Corrupt cache JSON falls back transparently and matches clean run byte-for-byte
        fs::write(cache::cache_file_path(&cache_dir), "{{{CORRUPT").unwrap();
        let (corrupt_facts, corrupt_sarif, corrupt_err) = execute_analysis(
            &cat,
            &cfg,
            &proj_dir,
            None,
            None,
            None,
            Some(sarif_path),
            Some(&cache_dir),
            None,
        );
        assert_eq!(clean2_err, corrupt_err);
        assert_eq!(clean2_facts, corrupt_facts);
        assert_eq!(clean2_sarif, corrupt_sarif);

        // (e) Deleting a file removes its stale cache entry and matches clean run byte-for-byte
        fs::remove_file(src_dir.join("worker.rs")).unwrap();
        let (clean3_facts, clean3_sarif, clean3_err) =
            execute_analysis(&cat, &cfg, &proj_dir, None, None, None, Some(sarif_path), None, None);
        let (del_facts, del_sarif, del_err) = execute_analysis(
            &cat,
            &cfg,
            &proj_dir,
            None,
            None,
            None,
            Some(sarif_path),
            Some(&cache_dir),
            None,
        );
        assert_eq!(clean3_err, del_err);
        assert_eq!(clean3_facts, del_facts);
        assert_eq!(clean3_sarif, del_sarif);
        let saved = cache::load_cache(&cache_dir, Some("demo_inc"), true, 100);
        assert!(!saved.files.contains_key("src/worker.rs"));

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn incremental_cache_self_analysis_byte_identical() {
        use std::time::{SystemTime, UNIX_EPOCH};

        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let cache_dir = std::env::temp_dir().join(format!(
            "iris_rust_self_cache_{}_{}",
            std::process::id(),
            nanos
        ));
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let cat = Catalog::load();
        let cfg = Config::default();

        let (clean_facts, clean_sarif, _) =
            execute_analysis(&cat, &cfg, &root, None, None, None, Some("self.sarif"), None, None);
        let (cold_facts, cold_sarif, _) = execute_analysis(
            &cat,
            &cfg,
            &root,
            None,
            None,
            None,
            Some("self.sarif"),
            Some(&cache_dir),
            None,
        );
        let (warm_facts, warm_sarif, _) = execute_analysis(
            &cat,
            &cfg,
            &root,
            None,
            None,
            None,
            Some("self.sarif"),
            Some(&cache_dir),
            None,
        );

        assert_eq!(clean_facts, cold_facts);
        assert_eq!(clean_sarif, cold_sarif);
        assert_eq!(clean_facts, warm_facts);
        assert_eq!(clean_sarif, warm_sarif);

        let _ = fs::remove_dir_all(&cache_dir);
    }
}
