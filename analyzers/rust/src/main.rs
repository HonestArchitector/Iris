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
            "--cache" | "--changed" => {
                // Optional flags from contract 1.3.0; ignored when incremental is false.
                i += 1;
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

    let source_files = discover::discover_files(&root_dir, explicit_files.as_deref());
    let project = parser::parse_project(&source_files);

    let min_clone_tokens = catalog.threshold_usize(&config, "MNT003", "minTokens", 100);
    let cov_report = catalog.threshold_str(&config, "MNT004", "report");

    let graph = graph::analyze_graph(
        &project,
        &source_files,
        &root_dir,
        min_clone_tokens,
        &cov_report,
    );

    let rules_out = rules::run_rules(
        catalog,
        &config,
        only_rules.as_ref(),
        practice_rules.as_ref(),
        &project,
        &graph,
        &source_files,
    );

    let checks = if let Some(sp) = &sarif_path {
        let sarif = rules::build_sarif(catalog, &rules_out.findings);
        if let Some(parent) = PathBuf::from(sp).parent() {
            if !parent.as_os_str().is_empty() {
                let _ = fs::create_dir_all(parent);
            }
        }
        if let Err(err) = fs::write(sp, serde_json::to_string_pretty(&sarif).unwrap() + "\n") {
            eprintln!("Failed to write SARIF '{}': {}", sp, err);
            process::exit(1);
        }
        Some(Checks {
            sarif_file: Some(sp.replace('\\', "/")),
            result_count: rules_out.findings.len(),
        })
    } else {
        None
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
    println!("{}", serde_json::to_string_pretty(&facts).unwrap());
    if has_parse_errors {
        process::exit(4);
    }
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
        let src = "// iris-disable-next-line CC001, MNT001 -- ok\nfn foo() {}\n// nomos-disable-line STR002\nstatic mut X: i32 = 0;\n";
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
        let files = discover::discover_files(&root, None);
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
}
