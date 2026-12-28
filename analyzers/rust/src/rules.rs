use crate::catalog::{Catalog, DEFAULT_ENABLED_PARADIGMS};
use crate::discover::SourceFile;
use crate::graph::AnalyzedGraph;
use crate::model::{
    CategoryHealth, Config, Diagnostic, Finding, Health, Location, Measured, SkippedRule,
    ANALYZER_NAME, ANALYZER_VERSION, round3,
};
use crate::parser::ParsedProject;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

pub struct RulesOutput {
    pub findings: Vec<Finding>,
    pub skipped: Vec<SkippedRule>,
    pub diagnostics: Vec<Diagnostic>,
    pub module_health: BTreeMap<String, Health>,
    pub project_health: Health,
}

pub fn run_rules(
    catalog: &Catalog,
    config: &Config,
    only_rules: Option<&BTreeSet<String>>,
    practice_rules: Option<&BTreeSet<String>>,
    project: &ParsedProject,
    graph: &AnalyzedGraph,
    source_files: &[SourceFile],
) -> RulesOutput {
    let mut skipped: Vec<SkippedRule> = Vec::new();
    let mut active_rules: BTreeSet<String> = BTreeSet::new();

    // Determine enabled paradigms for rust
    let enabled_paradigms: BTreeSet<String> = config
        .paradigms
        .get("rust")
        .map(|v| v.iter().cloned().collect())
        .unwrap_or_else(|| {
            DEFAULT_ENABLED_PARADIGMS
                .iter()
                .map(|s| (*s).to_string())
                .collect()
        });

    // Check every shared rule in spec
    for (id, rule) in &catalog.rules {
        if let Some(filter) = only_rules {
            if !filter.contains(id) {
                continue;
            }
        }
        if !catalog.supported.contains(id) {
            skipped.push(SkippedRule {
                rule_id: id.clone(),
                module: None,
                reason: "not-supported".to_string(),
                message: format!("Rule {} is not supported by iris-rust", id),
            });
            continue;
        }
        let explicit = config.rules.get(id).and_then(|o| o.enabled);
        let allowed_by_practice = practice_rules.map(|s| s.contains(id)).unwrap_or(true);
        let enabled = match explicit {
            Some(v) => v,
            None => allowed_by_practice,
        };
        if !enabled {
            let msg = if explicit == Some(false) {
                format!("Rule {} disabled by configuration", id)
            } else {
                format!("Rule {} is not in the selected practices", id)
            };
            skipped.push(SkippedRule {
                rule_id: id.clone(),
                module: None,
                reason: "disabled-by-config".to_string(),
                message: msg,
            });
            if !rule.paradigms.is_empty() {
                for mod_id in project.modules.keys() {
                    let act_p: BTreeSet<&str> = graph
                        .module_active_paradigms
                        .get(mod_id)
                        .map(|v| v.iter().map(|s| s.as_str()).collect())
                        .unwrap_or_default();
                    if !rule.paradigms.iter().any(|p| act_p.contains(p.as_str())) {
                        skipped.push(SkippedRule {
                            rule_id: id.clone(),
                            module: Some(mod_id.clone()),
                            reason: "paradigm-not-detected".to_string(),
                            message: format!(
                                "{} rule not applicable: no {} evidence in module {}",
                                rule.paradigms.join("/"),
                                rule.paradigms.join("/"),
                                mod_id
                            ),
                        });
                    }
                }
            }
            continue;
        }
        // Keep paradigm-disabled rules in a separate set so per-module paradigm-not-detected is still reported (spec/paradigms.md).
        if !rule.paradigms.is_empty()
            && !rule.paradigms.iter().any(|p| enabled_paradigms.contains(p))
        {
            skipped.push(SkippedRule {
                rule_id: id.clone(),
                module: None,
                reason: "disabled-by-config".to_string(),
                message: "Paradigm disabled for rust by configuration".to_string(),
            });
            // Still record paradigm-not-detected for modules lacking the paradigm.
            for mod_id in project.modules.keys() {
                let act_p: BTreeSet<&str> = graph
                    .module_active_paradigms
                    .get(mod_id)
                    .map(|v| v.iter().map(|s| s.as_str()).collect())
                    .unwrap_or_default();
                let has_active = rule.paradigms.iter().any(|p| act_p.contains(p.as_str()));
                if !has_active {
                    skipped.push(SkippedRule {
                        rule_id: id.clone(),
                        module: Some(mod_id.clone()),
                        reason: "paradigm-not-detected".to_string(),
                        message: format!(
                            "{} rule not applicable: no {} evidence in module {}",
                            rule.paradigms.join("/"),
                            rule.paradigms.join("/"),
                            mod_id
                        ),
                    });
                }
            }
            continue;
        }
        active_rules.insert(id.clone());
    }

    // Check missing-input rules (DSN003, MNT004)
    if active_rules.contains("DSN003") && config.layers.is_empty() {
        active_rules.remove("DSN003");
        skipped.push(SkippedRule {
            rule_id: "DSN003".to_string(),
            module: None,
            reason: "missing-input".to_string(),
            message: "No layers configured in config".to_string(),
        });
    }
    if active_rules.contains("MNT004") && !graph.coverage_report_found {
        active_rules.remove("MNT004");
        skipped.push(SkippedRule {
            rule_id: "MNT004".to_string(),
            module: None,
            reason: "missing-input".to_string(),
            message: "No coverage report configured or file not found".to_string(),
        });
    }

    // Per-module paradigm applicability
    let mut mod_rule_allowed: BTreeMap<(String, String), bool> = BTreeMap::new();
    let mut mod_active_categories: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();

    for mod_id in project.modules.keys() {
        let act_p: BTreeSet<&str> = graph
            .module_active_paradigms
            .get(mod_id)
            .map(|v| v.iter().map(|s| s.as_str()).collect())
            .unwrap_or_default();

        for rid in &active_rules {
            let rule = &catalog.rules[rid];
            if rule.paradigms.is_empty() {
                mod_rule_allowed.insert((mod_id.clone(), rid.clone()), true);
                mod_active_categories
                    .entry(mod_id.clone())
                    .or_default()
                    .insert(rule.category.clone());
                continue;
            }
            let has_active = rule.paradigms.iter().any(|p| act_p.contains(p.as_str()));
            if !has_active {
                skipped.push(SkippedRule {
                    rule_id: rid.clone(),
                    module: Some(mod_id.clone()),
                    reason: "paradigm-not-detected".to_string(),
                    message: format!(
                        "{} rule not applicable: no {} evidence in module {}",
                        rule.paradigms.join("/"),
                        rule.paradigms.join("/"),
                        mod_id
                    ),
                });
                mod_rule_allowed.insert((mod_id.clone(), rid.clone()), false);
            } else {
                let has_enabled_active = rule
                    .paradigms
                    .iter()
                    .any(|p| act_p.contains(p.as_str()) && enabled_paradigms.contains(p));
                if !has_enabled_active {
                    skipped.push(SkippedRule {
                        rule_id: rid.clone(),
                        module: Some(mod_id.clone()),
                        reason: "disabled-by-config".to_string(),
                        message: format!(
                            "Active paradigm disabled by configuration for module {}",
                            mod_id
                        ),
                    });
                    mod_rule_allowed.insert((mod_id.clone(), rid.clone()), false);
                } else {
                    mod_rule_allowed.insert((mod_id.clone(), rid.clone()), true);
                    mod_active_categories
                        .entry(mod_id.clone())
                        .or_default()
                        .insert(rule.category.clone());
                }
            }
        }
    }

    let can_run = |mod_id: &str, rid: &str| -> bool {
        active_rules.contains(rid)
            && mod_rule_allowed
                .get(&(mod_id.to_string(), rid.to_string()))
                .copied()
                .unwrap_or(true)
    };

    let mut raw_findings: Vec<Finding> = Vec::new();

    let push_finding = |out: &mut Vec<Finding>,
                        rid: &str,
                        confidence: &str,
                        msg_id: &str,
                        msg_args: Vec<String>,
                        exp_id: &str,
                        exp_args: Vec<String>,
                        loc: Location,
                        module: Option<String>,
                        entity: Option<String>,
                        measured: Option<Measured>| {
        let cat = catalog
            .rules
            .get(rid)
            .map(|r| r.category.clone())
            .unwrap_or_default();
        let sev = catalog.severity(config, rid);
        let msg_text = catalog.format_message(rid, msg_id, &msg_args);
        let exp_text = catalog.format_message(rid, exp_id, &exp_args);
        out.push(Finding {
            rule_id: rid.to_string(),
            category: cat,
            severity: sev,
            confidence: confidence.to_string(),
            message_id: msg_id.to_string(),
            message_args: msg_args,
            message_text: msg_text,
            explanation_id: exp_id.to_string(),
            explanation_args: exp_args,
            explanation_text: exp_text,
            location: loc,
            module,
            entity,
            measured,
        });
    };

    // --- Function-level rules ---
    let cc001_max = catalog.threshold_usize(config, "CC001", "maxLines", 40);
    let cc003_max = catalog.threshold_usize(config, "CC003", "maxParameters", 5);
    let cc004_max = catalog.threshold_usize(config, "CC004", "maxDepth", 4);
    let mnt001_max = catalog.threshold_usize(config, "MNT001", "maxComplexity", 10);
    let mnt002_min = catalog.threshold_f64(config, "MNT002", "minIndex", 20.0);
    let alg001_deg = catalog.threshold_usize(config, "ALG001", "reportFromDegree", 2);
    let alg003_depth = catalog.threshold_usize(config, "ALG003", "minDepthForObjects", 2);
    let alg004_deg = catalog.threshold_usize(config, "ALG004", "reportFromDegree", 2);
    let fun005_ord = catalog.threshold_usize(config, "FUN005", "maxOrder", 3);
    let fun005_lam = catalog.threshold_usize(config, "FUN005", "maxLambdaNesting", 3);
    let oop003_min = catalog.threshold_usize(config, "OOP003", "minTypeTests", 3);
    let dsn005_min = catalog.threshold_usize(config, "DSN005", "minForeignMembers", 3);
    let prn007_ops = catalog.threshold_usize(config, "PRN007", "maxBooleanOperators", 3);

    for f in project.functions.values() {
        let m = &f.module;

        // CC001
        if can_run(m, "CC001") && f.has_body && f.lines > cc001_max {
            push_finding(
                &mut raw_findings,
                "CC001",
                "high",
                "lines",
                vec![f.id.clone(), f.lines.to_string()],
                "limit",
                vec![cc001_max.to_string()],
                f.location.clone(),
                Some(m.clone()),
                Some(f.id.clone()),
                Some(Measured {
                    value: json!(f.lines),
                    threshold: json!(cc001_max),
                    metric: "lines".to_string(),
                }),
            );
        }

        // CC003
        if can_run(m, "CC003") && f.parameters.len() > cc003_max {
            push_finding(
                &mut raw_findings,
                "CC003",
                "high",
                "count",
                vec![f.id.clone(), f.parameters.len().to_string()],
                "limitStruct",
                vec![cc003_max.to_string()],
                f.location.clone(),
                Some(m.clone()),
                Some(f.id.clone()),
                Some(Measured {
                    value: json!(f.parameters.len()),
                    threshold: json!(cc003_max),
                    metric: "parameterCount".to_string(),
                }),
            );
        }

        // CC004
        if can_run(m, "CC004") && f.has_body && f.max_nesting > cc004_max {
            push_finding(
                &mut raw_findings,
                "CC004",
                "high",
                "depth",
                vec![f.id.clone(), f.max_nesting.to_string()],
                "limitFunctions",
                vec![cc004_max.to_string()],
                f.location.clone(),
                Some(m.clone()),
                Some(f.id.clone()),
                Some(Measured {
                    value: json!(f.max_nesting),
                    threshold: json!(cc004_max),
                    metric: "maxNesting".to_string(),
                }),
            );
        }

        // CC006 (unimplemented!/todo!)
        if can_run(m, "CC006") && f.not_implemented {
            push_finding(
                &mut raw_findings,
                "CC006",
                "high",
                "notImplemented",
                vec![f.id.clone()],
                "notImplementedThrows",
                vec![],
                f.location.clone(),
                Some(m.clone()),
                Some(f.id.clone()),
                None,
            );
        }

        // MNT001
        if can_run(m, "MNT001") && f.has_body && f.cyclomatic > mnt001_max {
            push_finding(
                &mut raw_findings,
                "MNT001",
                "high",
                "complexity",
                vec![f.id.clone(), f.cyclomatic.to_string()],
                "paths",
                vec![mnt001_max.to_string()],
                f.location.clone(),
                Some(m.clone()),
                Some(f.id.clone()),
                Some(Measured {
                    value: json!(f.cyclomatic),
                    threshold: json!(mnt001_max),
                    metric: "cyclomatic".to_string(),
                }),
            );
        }

        // MNT002
        if can_run(m, "MNT002") {
            if let Some(mi) = f.maintainability_index {
                if mi < mnt002_min {
                    let mi_r = round3(mi);
                    push_finding(
                        &mut raw_findings,
                        "MNT002",
                        "medium",
                        "index",
                        vec![f.id.clone(), format!("{:.1}", mi_r)],
                        "ranking",
                        vec![format!("{}", mnt002_min)],
                        f.location.clone(),
                        Some(m.clone()),
                        Some(f.id.clone()),
                        Some(Measured {
                            value: json!(mi_r),
                            threshold: json!(mnt002_min),
                            metric: "maintainabilityIndex".to_string(),
                        }),
                    );
                }
            }
        }

        // ALG001
        if can_run(m, "ALG001") && f.has_body {
            let (eff_deg, eff_log, eff_exp) = graph
                .fn_effective_time
                .get(&f.id)
                .copied()
                .unwrap_or((f.time_degree, f.time_log_factor, f.time_exponential));
            if eff_exp {
                push_finding(
                    &mut raw_findings,
                    "ALG001",
                    "low",
                    "likely",
                    vec![f.id.clone(), "O(2^n)".to_string()],
                    "recursion",
                    vec![],
                    f.location.clone(),
                    Some(m.clone()),
                    Some(f.id.clone()),
                    Some(Measured {
                        value: json!(1),
                        threshold: json!(alg001_deg),
                        metric: "timeExponential".to_string(),
                    }),
                );
            } else if let Some(deg) = eff_deg {
                if deg >= alg001_deg {
                    let log_f = eff_log.unwrap_or(0);
                    let big_o = format_big_o(deg, log_f);
                    let exp_key = if f.time_from_recursion_or_while {
                        "recursion"
                    } else {
                        "loops"
                    };
                    push_finding(
                        &mut raw_findings,
                        "ALG001",
                        "low",
                        "likely",
                        vec![f.id.clone(), big_o],
                        exp_key,
                        vec![],
                        f.location.clone(),
                        Some(m.clone()),
                        Some(f.id.clone()),
                        Some(Measured {
                            value: json!(deg),
                            threshold: json!(alg001_deg),
                            metric: "timeDegree".to_string(),
                        }),
                    );
                }
            }
        }

        // ALG002
        if can_run(m, "ALG002") {
            for (qkind, op, target, loc) in &f.quadratic_sites {
                match qkind.as_str() {
                    "search" => push_finding(
                        &mut raw_findings,
                        "ALG002",
                        "low",
                        "searchOn",
                        vec![op.clone(), target.clone()],
                        "searchHashMap",
                        vec![],
                        loc.clone(),
                        Some(m.clone()),
                        Some(f.id.clone()),
                        None,
                    ),
                    "front" => push_finding(
                        &mut raw_findings,
                        "ALG002",
                        "low",
                        "frontCall",
                        vec![op.clone()],
                        "frontInsertPush",
                        vec![],
                        loc.clone(),
                        Some(m.clone()),
                        Some(f.id.clone()),
                        None,
                    ),
                    _ => push_finding(
                        &mut raw_findings,
                        "ALG002",
                        "low",
                        "concat",
                        vec![],
                        "concatJoin",
                        vec![],
                        loc.clone(),
                        Some(m.clone()),
                        Some(f.id.clone()),
                        None,
                    ),
                }
            }
        }

        // ALG003
        if can_run(m, "ALG003") {
            for (op, loc) in &f.materialize_sites {
                push_finding(
                    &mut raw_findings,
                    "ALG003",
                    "low",
                    "materialize",
                    vec![op.clone()],
                    "materializeBuffer",
                    vec![],
                    loc.clone(),
                    Some(m.clone()),
                    Some(f.id.clone()),
                    None,
                );
            }
            for (depth, label, loc, is_lam) in &f.alloc_sites {
                if *depth >= alg003_depth {
                    let (mid, margs, eid) = if *is_lam {
                        ("lambda", vec![], "lambdaClosure")
                    } else {
                        ("allocationOf", vec![label.clone()], "hot")
                    };
                    push_finding(
                        &mut raw_findings,
                        "ALG003",
                        "low",
                        mid,
                        margs,
                        eid,
                        vec![],
                        loc.clone(),
                        Some(m.clone()),
                        Some(f.id.clone()),
                        Some(Measured {
                            value: json!(f.allocation_depth),
                            threshold: json!(alg003_depth),
                            metric: "allocationDepth".to_string(),
                        }),
                    );
                }
            }
        }

        // ALG004
        if can_run(m, "ALG004") && f.has_body && f.space_degree >= alg004_deg {
            push_finding(
                &mut raw_findings,
                "ALG004",
                "low",
                "likely",
                vec![f.id.clone(), format_big_o(f.space_degree, 0)],
                "collections",
                vec![],
                f.location.clone(),
                Some(m.clone()),
                Some(f.id.clone()),
                Some(Measured {
                    value: json!(f.space_degree),
                    threshold: json!(alg004_deg),
                    metric: "spaceDegree".to_string(),
                }),
            );
        }

        // FUN005
        if can_run(m, "FUN005") {
            if f.hof_order > fun005_ord {
                push_finding(
                    &mut raw_findings,
                    "FUN005",
                    "high",
                    "order",
                    vec![f.id.clone(), f.hof_order.to_string()],
                    "orderLimit",
                    vec![fun005_ord.to_string()],
                    f.location.clone(),
                    Some(m.clone()),
                    Some(f.id.clone()),
                    Some(Measured {
                        value: json!(f.hof_order),
                        threshold: json!(fun005_ord),
                        metric: "hofOrder".to_string(),
                    }),
                );
            }
            if f.lambda_nesting > fun005_lam {
                push_finding(
                    &mut raw_findings,
                    "FUN005",
                    "high",
                    "lambdas",
                    vec![f.id.clone(), f.lambda_nesting.to_string()],
                    "lambdasNamed",
                    vec![fun005_lam.to_string()],
                    f.location.clone(),
                    Some(m.clone()),
                    Some(f.id.clone()),
                    Some(Measured {
                        value: json!(f.lambda_nesting),
                        threshold: json!(fun005_lam),
                        metric: "lambdaNesting".to_string(),
                    }),
                );
            }
        }

        // OOP003
        if can_run(m, "OOP003") {
            if let Some(tests) = graph.fn_resolved_type_tests.get(&f.id) {
                if tests.len() >= oop003_min {
                    push_finding(
                        &mut raw_findings,
                        "OOP003",
                        "medium",
                        "tests",
                        vec![f.id.clone(), tests.len().to_string()],
                        "interface",
                        vec![],
                        f.location.clone(),
                        Some(m.clone()),
                        Some(f.id.clone()),
                        Some(Measured {
                            value: json!(tests.len()),
                            threshold: json!(oop003_min),
                            metric: "typeTests".to_string(),
                        }),
                    );
                }
            }
        }

        // DSN005 (Feature Envy)
        if can_run(m, "DSN005") {
            if let Some((foreign_max, Some((target_id, fnames)), own_cnt)) =
                graph.fn_foreign_members.get(&f.id)
            {
                if *foreign_max >= dsn005_min && foreign_max > own_cnt {
                    let owner = f.owner_type.clone().unwrap_or_else(|| f.id.clone());
                    push_finding(
                        &mut raw_findings,
                        "DSN005",
                        "medium",
                        "envy",
                        vec![f.id.clone(), target_id.clone(), owner],
                        "members",
                        vec![
                            foreign_max.to_string(),
                            target_id.clone(),
                            fnames.join(", "),
                            own_cnt.to_string(),
                        ],
                        f.location.clone(),
                        Some(m.clone()),
                        Some(f.id.clone()),
                        Some(Measured {
                            value: json!(foreign_max),
                            threshold: json!(dsn005_min),
                            metric: "foreignMembers".to_string(),
                        }),
                    );
                }
            }
        }

        // PRN007
        if can_run(m, "PRN007") {
            for (ops, loc) in &f.complex_conditions {
                if *ops > prn007_ops {
                    push_finding(
                        &mut raw_findings,
                        "PRN007",
                        "high",
                        "operators",
                        vec![ops.to_string()],
                        "intent",
                        vec![prn007_ops.to_string()],
                        loc.clone(),
                        Some(m.clone()),
                        Some(f.id.clone()),
                        Some(Measured {
                            value: json!(ops),
                            threshold: json!(prn007_ops),
                            metric: "booleanOperators".to_string(),
                        }),
                    );
                }
            }
        }

        // SEC001
        if can_run(m, "SEC001") {
            for (name, is_cred, loc) in &f.secrets {
                let (mid, eid, conf) = if *is_cred {
                    ("credential", "rotate", "medium")
                } else {
                    ("secret", "placeholder", "low")
                };
                push_finding(
                    &mut raw_findings,
                    "SEC001",
                    conf,
                    mid,
                    vec![name.clone()],
                    eid,
                    vec![],
                    loc.clone(),
                    Some(m.clone()),
                    Some(f.id.clone()),
                    None,
                );
            }
        }

        // SEC003
        if can_run(m, "SEC003") {
            for loc in &f.sql_injections {
                push_finding(
                    &mut raw_findings,
                    "SEC003",
                    "medium",
                    "sql",
                    vec![],
                    "injection",
                    vec![],
                    loc.clone(),
                    Some(m.clone()),
                    Some(f.id.clone()),
                    None,
                );
            }
        }

        // CON001
        if can_run(m, "CON001") {
            for (call_name, loc) in &f.blocking_in_async {
                push_finding(
                    &mut raw_findings,
                    "CON001",
                    "medium",
                    "blockingCall",
                    vec![f.id.clone(), call_name.clone()],
                    "blockingExplain",
                    vec![call_name.clone()],
                    loc.clone(),
                    Some(m.clone()),
                    Some(f.id.clone()),
                    None,
                );
            }
        }

        // CON002
        if can_run(m, "CON002") {
            for (spawn_name, loc) in &f.unobserved_spawns {
                push_finding(
                    &mut raw_findings,
                    "CON002",
                    "medium",
                    "unobservedTask",
                    vec![f.id.clone(), spawn_name.clone()],
                    "unobservedTaskExplain",
                    vec![spawn_name.clone()],
                    loc.clone(),
                    Some(m.clone()),
                    Some(f.id.clone()),
                    None,
                );
            }
        }

        // CON003
        if can_run(m, "CON003") {
            for loc in &f.await_in_loop {
                push_finding(
                    &mut raw_findings,
                    "CON003",
                    "low",
                    "awaitInLoop",
                    vec![f.id.clone()],
                    "awaitInLoopExplain",
                    vec![],
                    loc.clone(),
                    Some(m.clone()),
                    Some(f.id.clone()),
                    None,
                );
            }
            for (guard, loc) in &f.lock_across_await {
                push_finding(
                    &mut raw_findings,
                    "CON003",
                    "medium",
                    "lockAcrossAwait",
                    vec![f.id.clone()],
                    "lockAcrossAwaitExplain",
                    vec![guard.clone()],
                    loc.clone(),
                    Some(m.clone()),
                    Some(f.id.clone()),
                    None,
                );
            }
        }
    }

    // --- Type-level rules ---
    let cc002_lines = catalog.threshold_usize(config, "CC002", "maxLines", 400);
    let cc002_members = catalog.threshold_usize(config, "CC002", "maxMembers", 30);
    let oop002_max = catalog.threshold_usize(config, "OOP002", "maxDepth", 4);
    let oop004_lcom = catalog.threshold_usize(config, "OOP004", "maxLcom", 2);
    let oop004_methods = catalog.threshold_usize(config, "OOP004", "minMethods", 4);
    let oop005_cbo = catalog.threshold_usize(config, "OOP005", "maxCoupling", 15);
    let dsn004_wmc = catalog.threshold_usize(config, "DSN004", "minWmc", 47);
    let dsn004_atfd = catalog.threshold_usize(config, "DSN004", "minAtfd", 5);
    let dsn004_tcc = catalog.threshold_f64(config, "DSN004", "maxTcc", 0.3333);
    let dsn006_max = catalog.threshold_usize(config, "DSN006", "maxDependents", 20);
    let prn004_max = catalog.threshold_usize(config, "PRN004", "maxMembers", 10);

    for t in project.types.values() {
        let m = &t.module;
        let tm = &graph.type_metrics[&t.id];

        // CC002
        if can_run(m, "CC002") && (tm.lines > cc002_lines || tm.member_count > cc002_members) {
            push_finding(
                &mut raw_findings,
                "CC002",
                "high",
                "size",
                vec![
                    t.id.clone(),
                    tm.lines.to_string(),
                    tm.member_count.to_string(),
                ],
                "limits",
                vec![cc002_lines.to_string(), cc002_members.to_string()],
                t.location.clone(),
                Some(m.clone()),
                Some(t.id.clone()),
                Some(Measured {
                    value: json!(if tm.lines > cc002_lines { tm.lines } else { tm.member_count }),
                    threshold: json!(if tm.lines > cc002_lines { cc002_lines } else { cc002_members }),
                    metric: if tm.lines > cc002_lines { "lines" } else { "memberCount" }.to_string(),
                }),
            );
        }

        // OOP001 (public field on struct with methods)
        if can_run(m, "OOP001") && t.kind == "struct" && tm.method_count > 0 {
            for mem in &t.members {
                if mem.fact.kind == "field" && mem.fact.visibility.as_deref() == Some("public") {
                    push_finding(
                        &mut raw_findings,
                        "OOP001",
                        "medium",
                        "field",
                        vec![t.id.clone(), mem.fact.name.clone()],
                        "invariants",
                        vec![],
                        mem.location.clone(),
                        Some(m.clone()),
                        Some(t.id.clone()),
                        None,
                    );
                }
            }
        }

        // OOP002
        if can_run(m, "OOP002") {
            if let Some(dit) = tm.dit {
                if dit > oop002_max {
                    push_finding(
                        &mut raw_findings,
                        "OOP002",
                        "high",
                        "depth",
                        vec![t.id.clone(), dit.to_string()],
                        "composition",
                        vec![oop002_max.to_string()],
                        t.location.clone(),
                        Some(m.clone()),
                        Some(t.id.clone()),
                        Some(Measured {
                            value: json!(dit),
                            threshold: json!(oop002_max),
                            metric: "dit".to_string(),
                        }),
                    );
                }
            }
        }

        // OOP004
        if can_run(m, "OOP004") && tm.method_count >= oop004_methods {
            if let Some(lcom) = tm.lcom4 {
                if lcom > oop004_lcom {
                    push_finding(
                        &mut raw_findings,
                        "OOP004",
                        "medium",
                        "splits",
                        vec![t.id.clone(), lcom.to_string()],
                        "lcom",
                        vec![],
                        t.location.clone(),
                        Some(m.clone()),
                        Some(t.id.clone()),
                        Some(Measured {
                            value: json!(lcom),
                            threshold: json!(oop004_lcom),
                            metric: "lcom4".to_string(),
                        }),
                    );
                }
            }
        }

        // OOP005
        if can_run(m, "OOP005") {
            if let Some(cbo) = tm.cbo {
                if cbo > oop005_cbo {
                    push_finding(
                        &mut raw_findings,
                        "OOP005",
                        "high",
                        "dependsOn",
                        vec![t.id.clone(), cbo.to_string()],
                        "collaborators",
                        vec![oop005_cbo.to_string()],
                        t.location.clone(),
                        Some(m.clone()),
                        Some(t.id.clone()),
                        Some(Measured {
                            value: json!(cbo),
                            threshold: json!(oop005_cbo),
                            metric: "cbo".to_string(),
                        }),
                    );
                }
            }
        }

        // DSN004 (God class)
        if can_run(m, "DSN004") {
            if let (Some(wmc), Some(atfd), Some(tcc)) = (tm.wmc, tm.atfd, tm.tcc) {
                if wmc >= dsn004_wmc && atfd >= dsn004_atfd && tcc < dsn004_tcc {
                    push_finding(
                        &mut raw_findings,
                        "DSN004",
                        "medium",
                        "god",
                        vec![t.id.clone()],
                        "metrics",
                        vec![
                            wmc.to_string(),
                            dsn004_wmc.to_string(),
                            atfd.to_string(),
                            dsn004_atfd.to_string(),
                            format!("{:.2}", tcc),
                            format!("{:.2}", dsn004_tcc),
                        ],
                        t.location.clone(),
                        Some(m.clone()),
                        Some(t.id.clone()),
                        Some(Measured {
                            value: json!(wmc),
                            threshold: json!(dsn004_wmc),
                            metric: "wmc".to_string(),
                        }),
                    );
                }
            }
        }

        // PRN004 (Wide trait)
        if can_run(m, "PRN004") && t.kind == "trait" && tm.member_count > prn004_max {
            push_finding(
                &mut raw_findings,
                "PRN004",
                "medium",
                "wide",
                vec![t.id.clone(), tm.member_count.to_string()],
                "roles",
                vec![prn004_max.to_string()],
                t.location.clone(),
                Some(m.clone()),
                Some(t.id.clone()),
                Some(Measured {
                    value: json!(tm.member_count),
                    threshold: json!(prn004_max),
                    metric: "memberCount".to_string(),
                }),
            );
        }
    }

    // DSN006 (Blast radius for units)
    for (unit_id, (total, direct, max_hops)) in &graph.unit_blast_radius {
        if *total > dsn006_max {
            let (mod_id, loc) = if let Some(t) = project.types.get(unit_id) {
                (t.module.clone(), t.location.clone())
            } else if let Some(f) = project.functions.get(unit_id) {
                (f.module.clone(), f.location.clone())
            } else {
                continue;
            };
            if can_run(&mod_id, "DSN006") {
                push_finding(
                    &mut raw_findings,
                    "DSN006",
                    "medium",
                    "units",
                    vec![unit_id.clone(), total.to_string()],
                    "typesHops",
                    vec![direct.to_string(), max_hops.to_string()],
                    loc,
                    Some(mod_id),
                    Some(unit_id.clone()),
                    Some(Measured {
                        value: json!(total),
                        threshold: json!(dsn006_max),
                        metric: "blastRadius".to_string(),
                    }),
                );
            }
        }
    }

    // --- Module & file-level rules ---
    let dsn001_dist = catalog.threshold_f64(config, "DSN001", "maxDistance", 0.7);
    let dsn001_min_c = catalog.threshold_usize(config, "DSN001", "minCoupling", 3);
    let str003_mod = catalog.threshold_usize(config, "STR003", "maxModuleLines", 3000);
    let str003_file = catalog.threshold_usize(config, "STR003", "maxFileLines", 800);
    let mnt004_min = catalog.threshold_f64(config, "MNT004", "minCoverage", 50.0);
    let cov_report = catalog.threshold_str(config, "MNT004", "report");

    for (mod_id, m) in &project.modules {
        let first_file = m.files.iter().next().cloned().unwrap_or_default();
        let mod_loc = Location {
            file: first_file.clone(),
            start_line: 1,
            start_column: Some(1),
            end_line: None,
            end_column: None,
        };

        // DSN001
        if can_run(mod_id, "DSN001") {
            let mm = &graph.module_metrics[mod_id];
            if mm.ca + mm.ce >= dsn001_min_c {
                if let (Some(a), Some(i), Some(d)) = (mm.abstractness, mm.instability, mm.distance) {
                    if d > dsn001_dist {
                        let eid = if a + i < 1.0 { "pain" } else { "uselessness" };
                        push_finding(
                            &mut raw_findings,
                            "DSN001",
                            "medium",
                            "distance",
                            vec![mod_id.clone(), format!("{:.2}", d)],
                            eid,
                            vec![format!("{:.2}", a), format!("{:.2}", i)],
                            mod_loc.clone(),
                            Some(mod_id.clone()),
                            None,
                            Some(Measured {
                                value: json!(round3(d)),
                                threshold: json!(dsn001_dist),
                                metric: "distance".to_string(),
                            }),
                        );
                    }
                }
            }
        }

        // STR002
        if can_run(mod_id, "STR002") {
            for (gname, gloc, _) in &m.global_mutables {
                push_finding(
                    &mut raw_findings,
                    "STR002",
                    "high",
                    "variable",
                    vec![gname.clone()],
                    "history",
                    vec![],
                    gloc.clone(),
                    Some(mod_id.clone()),
                    None,
                    None,
                );
            }
        }

        // STR003 (module loc)
        if can_run(mod_id, "STR003") && m.loc > str003_mod {
            push_finding(
                &mut raw_findings,
                "STR003",
                "high",
                "module",
                vec![mod_id.clone(), m.loc.to_string()],
                "unit",
                vec![str003_mod.to_string()],
                mod_loc.clone(),
                Some(mod_id.clone()),
                None,
                Some(Measured {
                    value: json!(m.loc),
                    threshold: json!(str003_mod),
                    metric: "loc".to_string(),
                }),
            );
        }

        // CON004 (shared mutable state in concurrent module without locks)
        if can_run(mod_id, "CON004") && m.conc_locks.is_empty() {
            let unsynced: Vec<String> = m
                .global_mutables
                .iter()
                .filter(|(_, _, synced)| !*synced)
                .map(|(n, _, _)| n.clone())
                .collect();
            if !unsynced.is_empty() {
                let first_loc = m
                    .global_mutables
                    .iter()
                    .find(|(_, _, s)| !*s)
                    .map(|(_, l, _)| l.clone())
                    .unwrap_or_else(|| mod_loc.clone());
                let names = unsynced.join(", ");
                push_finding(
                    &mut raw_findings,
                    "CON004",
                    "low",
                    "sharedMutable",
                    vec![mod_id.clone(), names.clone()],
                    "sharedMutableExplain",
                    vec![names],
                    first_loc,
                    Some(mod_id.clone()),
                    None,
                    None,
                );
            }
        }
    }

    // File-level rules: STR003 (file), CC006 (TODO comments), MNT004 (coverage)
    for sf in source_files {
        let m = &sf.module_id;
        if can_run(m, "STR003") && sf.lines > str003_file {
            push_finding(
                &mut raw_findings,
                "STR003",
                "high",
                "file",
                vec![sf.rel_path.clone(), sf.lines.to_string()],
                "limit",
                vec![str003_file.to_string()],
                Location {
                    file: sf.rel_path.clone(),
                    start_line: 1,
                    start_column: Some(1),
                    end_line: None,
                    end_column: None,
                },
                Some(m.clone()),
                None,
                Some(Measured {
                    value: json!(sf.lines),
                    threshold: json!(str003_file),
                    metric: "lines".to_string(),
                }),
            );
        }

        if can_run(m, "CC006") {
            for (line, marker) in &sf.todo_comments {
                push_finding(
                    &mut raw_findings,
                    "CC006",
                    "high",
                    "comment",
                    vec![marker.clone()],
                    "commentTracker",
                    vec![],
                    Location {
                        file: sf.rel_path.clone(),
                        start_line: *line,
                        start_column: Some(1),
                        end_line: None,
                        end_column: None,
                    },
                    Some(m.clone()),
                    None,
                    None,
                );
            }
        }

        if can_run(m, "MNT004") {
            if let Some(&cov) = graph.file_coverage.get(&sf.rel_path) {
                if cov < mnt004_min {
                    let cov_r = round3(cov);
                    push_finding(
                        &mut raw_findings,
                        "MNT004",
                        "high",
                        "coverage",
                        vec![sf.rel_path.clone(), format!("{:.1}", cov_r)],
                        "minimum",
                        vec![cov_report.clone(), format!("{}", mnt004_min)],
                        Location {
                            file: sf.rel_path.clone(),
                            start_line: 1,
                            start_column: Some(1),
                            end_line: None,
                            end_column: None,
                        },
                        Some(m.clone()),
                        None,
                        Some(Measured {
                            value: json!(cov_r),
                            threshold: json!(mnt004_min),
                            metric: "coverage".to_string(),
                        }),
                    );
                }
            }
        }
    }

    // DSN002 (Cycles)
    if active_rules.contains("DSN002") {
        for cyc in &graph.cycles {
            if cyc.level == "module" {
                let first_mod = &cyc.members[0];
                let file = project
                    .modules
                    .get(first_mod)
                    .and_then(|m| m.files.iter().next().cloned())
                    .unwrap_or_default();
                push_finding(
                    &mut raw_findings,
                    "DSN002",
                    "high",
                    "modules",
                    vec![cyc.members.join(" -> ")],
                    "modulesAlone",
                    vec![],
                    Location {
                        file,
                        start_line: 1,
                        start_column: Some(1),
                        end_line: None,
                        end_column: None,
                    },
                    Some(first_mod.clone()),
                    None,
                    None,
                );
            } else {
                let first_unit = &cyc.members[0];
                let (mod_id, loc) = if let Some(t) = project.types.get(first_unit) {
                    (t.module.clone(), t.location.clone())
                } else if let Some(f) = project.functions.get(first_unit) {
                    (f.module.clone(), f.location.clone())
                } else {
                    continue;
                };
                push_finding(
                    &mut raw_findings,
                    "DSN002",
                    "high",
                    "types",
                    vec![cyc.members.len().to_string(), cyc.members.join(" -> ")],
                    "unitsRipple",
                    vec![],
                    loc,
                    Some(mod_id),
                    Some(first_unit.clone()),
                    None,
                );
            }
        }
    }

    // DSN003 (Layers)
    if active_rules.contains("DSN003") && !config.layers.is_empty() {
        for dep in &graph.dependencies {
            if dep.external == Some(true) || dep.kind == "import" {
                continue;
            }
            let from_mod = entity_module(&dep.from, project);
            let to_mod = entity_module(&dep.to, project);
            let (Some(fm), Some(tm)) = (from_mod, to_mod) else {
                continue;
            };
            if fm == tm {
                continue;
            }
            let fl = find_layer(&fm, &config.layers);
            let tl = find_layer(&tm, &config.layers);
            if let (Some(src_l), Some(dst_l)) = (fl, tl) {
                if src_l.name != dst_l.name && !src_l.may_depend_on.iter().any(|x| x == &dst_l.name)
                {
                    let (eid, eargs) = if src_l.may_depend_on.is_empty() {
                        (
                            "allowedNone",
                            vec![
                                dep.from.clone(),
                                src_l.name.clone(),
                                dep.to.clone(),
                                dst_l.name.clone(),
                            ],
                        )
                    } else {
                        (
                            "allowed",
                            vec![
                                dep.from.clone(),
                                src_l.name.clone(),
                                dep.to.clone(),
                                dst_l.name.clone(),
                                src_l.may_depend_on.join(", "),
                            ],
                        )
                    };
                    let loc = dep.location.clone().unwrap_or(Location {
                        file: project
                            .modules
                            .get(&fm)
                            .and_then(|m| m.files.iter().next().cloned())
                            .unwrap_or_default(),
                        start_line: 1,
                        start_column: Some(1),
                        end_line: None,
                        end_column: None,
                    });
                    push_finding(
                        &mut raw_findings,
                        "DSN003",
                        "high",
                        "violation",
                        vec![src_l.name.clone(), dst_l.name.clone()],
                        eid,
                        eargs,
                        loc,
                        Some(fm),
                        Some(dep.from.clone()),
                        None,
                    );
                }
            }
        }
    }

    // MNT003 (Clones)
    if active_rules.contains("MNT003") {
        let min_toks = catalog.threshold_usize(config, "MNT003", "minTokens", 100);
        for cl in &graph.clones {
            push_finding(
                &mut raw_findings,
                "MNT003",
                "high",
                "clone",
                vec![
                    cl.tokens.to_string(),
                    cl.other_file.clone(),
                    cl.other_line.to_string(),
                ],
                "identical",
                vec![],
                Location {
                    file: cl.file.clone(),
                    start_line: cl.line,
                    start_column: Some(1),
                    end_line: None,
                    end_column: None,
                },
                Some(cl.module.clone()),
                None,
                Some(Measured {
                    value: json!(cl.tokens),
                    threshold: json!(min_toks),
                    metric: "cloneTokens".to_string(),
                }),
            );
        }
    }

    // Apply suppressions (spec/suppressions.md)
    let supp_map: BTreeMap<&str, &crate::discover::FileSuppressions> = source_files
        .iter()
        .map(|sf| (sf.rel_path.as_str(), &sf.suppressions))
        .collect();

    let mut findings: Vec<Finding> = Vec::new();
    let mut suppressed_count = 0usize;
    for f in raw_findings {
        let suppressed = supp_map
            .get(f.location.file.as_str())
            .map(|s| s.is_suppressed(f.location.start_line, &f.rule_id))
            .unwrap_or(false);
        if suppressed {
            suppressed_count += 1;
        } else {
            findings.push(f);
        }
    }

    // Deterministic SARIF order: (uri, startLine, startColumn, ruleId, message)
    findings.sort_by(|a, b| {
        a.location
            .file
            .cmp(&b.location.file)
            .then_with(|| a.location.start_line.cmp(&b.location.start_line))
            .then_with(|| {
                a.location
                    .start_column
                    .unwrap_or(1)
                    .cmp(&b.location.start_column.unwrap_or(1))
            })
            .then_with(|| a.rule_id.cmp(&b.rule_id))
            .then_with(|| a.message_text.cmp(&b.message_text))
    });

    skipped.sort_by(|a, b| {
        a.rule_id
            .cmp(&b.rule_id)
            .then_with(|| a.module.cmp(&b.module))
    });

    let mut diagnostics = Vec::new();
    if suppressed_count > 0 {
        diagnostics.push(Diagnostic {
            level: "info".to_string(),
            message: format!("{} finding(s) suppressed by directives", suppressed_count),
            file: None,
            code: Some("suppressed".to_string()),
        });
    }

    // Compute Health scores (spec/metrics.md)
    let (module_health, project_health) =
        compute_health(config, project, &mod_active_categories, &findings);

    RulesOutput {
        findings,
        skipped,
        diagnostics,
        module_health,
        project_health,
    }
}

fn compute_health(
    config: &Config,
    project: &ParsedProject,
    mod_active_categories: &BTreeMap<String, BTreeSet<String>>,
    findings: &[Finding],
) -> (BTreeMap<String, Health>, Health) {
    let sc = config.scoring.as_ref();
    let decay = sc.and_then(|s| s.decay_per_kloc).unwrap_or(20.0);
    let min_kloc = sc.and_then(|s| s.min_kloc).unwrap_or(0.2);

    let sev_pen = |sev: &str| -> f64 {
        if let Some(v) = sc.and_then(|s| s.severity_penalties.get(sev)) {
            return *v;
        }
        match sev {
            "info" => 0.0,
            "minor" => 1.0,
            "major" => 3.0,
            "critical" => 8.0,
            _ => 1.0,
        }
    };
    let conf_fac = |conf: &str| -> f64 {
        if let Some(v) = sc.and_then(|s| s.confidence_factors.get(conf)) {
            return *v;
        }
        match conf {
            "low" => 0.25,
            "medium" => 0.6,
            "high" => 1.0,
            _ => 1.0,
        }
    };
    let cat_weight = |cat: &str| -> f64 {
        sc.and_then(|s| s.category_weights.get(cat).copied())
            .unwrap_or(1.0)
    };

    let mut mod_cat_penalties: BTreeMap<(&str, &str), (f64, usize)> = BTreeMap::new();
    for f in findings {
        if let Some(mod_id) = f.module.as_deref() {
            let entry = mod_cat_penalties
                .entry((mod_id, f.category.as_str()))
                .or_insert((0.0, 0));
            entry.0 += sev_pen(&f.severity) * conf_fac(&f.confidence);
            entry.1 += 1;
        }
    }

    let mut mod_health_map: BTreeMap<String, Health> = BTreeMap::new();
    let mut weighted_sum = 0.0;
    let mut total_loc = 0usize;
    let mut proj_cat_penalties: BTreeMap<String, (f64, usize)> = BTreeMap::new();
    let mut proj_cats: BTreeSet<String> = BTreeSet::new();

    for (mod_id, m) in &project.modules {
        let kloc = (m.loc as f64 / 1000.0).max(min_kloc);
        let cats = mod_active_categories
            .get(mod_id)
            .cloned()
            .unwrap_or_default();
        let mut cat_list = Vec::new();
        let mut num = 0.0;
        let mut den = 0.0;
        let mut expl = Vec::new();

        for cat in &cats {
            proj_cats.insert(cat.clone());
            let (penalty, count) = mod_cat_penalties
                .get(&(mod_id.as_str(), cat.as_str()))
                .copied()
                .unwrap_or((0.0, 0));
            let e = proj_cat_penalties.entry(cat.clone()).or_insert((0.0, 0));
            e.0 += penalty;
            e.1 += count;

            let score = 100.0 * (-penalty / kloc / decay).exp();
            let w = cat_weight(cat);
            num += score * w;
            den += w;
            if count > 0 {
                expl.push(format!(
                    "{}: {:.1} ({} finding(s), penalty {:.2})",
                    cat, score, count, penalty
                ));
            }
            cat_list.push(CategoryHealth {
                category: cat.clone(),
                score: round3(score),
                weight: w,
                penalty: round3(penalty),
                finding_count: count,
            });
        }
        let mscore = if den > 0.0 { num / den } else { 100.0 };
        if expl.is_empty() {
            expl.push(format!("No findings in module {} (loc {})", mod_id, m.loc));
        }
        weighted_sum += mscore * (m.loc as f64);
        total_loc += m.loc;

        mod_health_map.insert(
            mod_id.clone(),
            Health {
                score: round3(mscore),
                categories: cat_list,
                explanation: expl,
            },
        );
    }

    let proj_score = if total_loc > 0 {
        weighted_sum / (total_loc as f64)
    } else {
        100.0
    };
    let proj_kloc = (total_loc as f64 / 1000.0).max(min_kloc);
    let mut proj_cat_list = Vec::new();
    let mut proj_expl = Vec::new();
    for cat in proj_cats {
        let (pen, cnt) = proj_cat_penalties.get(&cat).copied().unwrap_or((0.0, 0));
        let sc_v = 100.0 * (-pen / proj_kloc / decay).exp();
        if cnt > 0 {
            proj_expl.push(format!(
                "{}: {:.1} ({} finding(s), penalty {:.2})",
                cat, sc_v, cnt, pen
            ));
        }
        proj_cat_list.push(CategoryHealth {
            category: cat.clone(),
            score: round3(sc_v),
            weight: cat_weight(&cat),
            penalty: round3(pen),
            finding_count: cnt,
        });
    }
    if proj_expl.is_empty() {
        proj_expl.push("No findings across analyzed modules".to_string());
    }

    let project_health = Health {
        score: round3(proj_score),
        categories: proj_cat_list,
        explanation: proj_expl,
    };

    (mod_health_map, project_health)
}

pub fn build_sarif(catalog: &Catalog, findings: &[Finding]) -> Value {
    let mut rules_arr = Vec::new();
    let mut rule_index_map: BTreeMap<String, usize> = BTreeMap::new();
    for id in &catalog.supported {
        let Some(r) = catalog.rules.get(id) else {
            continue;
        };
        rule_index_map.insert(r.id.clone(), rules_arr.len());
        let mut msg_strings = serde_json::Map::new();
        for (k, m) in &r.messages {
            msg_strings.insert(k.clone(), json!({ "text": m.text }));
        }
        let mut rule_obj = json!({
            "id": r.id,
            "name": r.title,
            "shortDescription": { "text": r.description },
            "fullDescription": { "text": r.rationale },
            "defaultConfiguration": { "level": severity_to_sarif_level(&r.severity) },
            "properties": {
                "category": r.category,
                "paradigms": r.paradigms
            }
        });
        if !msg_strings.is_empty() {
            rule_obj["messageStrings"] = Value::Object(msg_strings);
        }
        rules_arr.push(rule_obj);
    }

    let results_arr: Vec<Value> = findings
        .iter()
        .map(|f| {
            let mut region = json!({
                "startLine": f.location.start_line
            });
            if let Some(c) = f.location.start_column {
                region["startColumn"] = json!(c);
            }
            if let Some(el) = f.location.end_line {
                region["endLine"] = json!(el);
            }
            if let Some(ec) = f.location.end_column {
                region["endColumn"] = json!(ec);
            }

            let mut props = json!({
                "severity": f.severity,
                "confidence": f.confidence,
                "explanation": f.explanation_text,
                "explanationMessage": {
                    "id": f.explanation_id,
                    "arguments": f.explanation_args
                }
            });
            if let Some(m) = &f.module {
                props["module"] = json!(m);
            }
            if let Some(e) = &f.entity {
                props["entity"] = json!(e);
            }
            if let Some(meas) = &f.measured {
                props["measured"] = json!(meas);
            }

            let fp = fingerprint(
                &f.rule_id,
                f.entity.as_deref().unwrap_or(&f.location.file),
                &f.message_text,
            );

            let mut res = json!({
                "ruleId": f.rule_id,
                "level": severity_to_sarif_level(&f.severity),
                "message": {
                    "text": f.message_text,
                    "id": f.message_id,
                    "arguments": f.message_args
                },
                "locations": [{
                    "physicalLocation": {
                        "artifactLocation": { "uri": f.location.file },
                        "region": region
                    }
                }],
                "partialFingerprints": {
                    "iris/v1": fp
                },
                "properties": props
            });
            if let Some(&ridx) = rule_index_map.get(&f.rule_id) {
                res["ruleIndex"] = json!(ridx);
            }
            res
        })
        .collect();

    json!({
        "$schema": "https://json.schemastore.org/sarif-2.1.0.json",
        "version": "2.1.0",
        "runs": [{
            "tool": {
                "driver": {
                    "name": ANALYZER_NAME,
                    "version": ANALYZER_VERSION,
                    "rules": rules_arr
                }
            },
            "results": results_arr
        }]
    })
}

fn severity_to_sarif_level(sev: &str) -> &'static str {
    match sev {
        "info" => "note",
        "critical" => "error",
        _ => "warning",
    }
}

fn format_big_o(deg: usize, log_f: usize) -> String {
    match (deg, log_f) {
        (0, 0) => "O(1)".to_string(),
        (0, 1) => "O(log n)".to_string(),
        (1, 0) => "O(n)".to_string(),
        (1, 1) => "O(n log n)".to_string(),
        (k, 0) => format!("O(n^{})", k),
        (k, 1) => format!("O(n^{} log n)", k),
        (k, l) => format!("O(n^{} log^{} n)", k, l),
    }
}

fn entity_module(entity_id: &str, project: &ParsedProject) -> Option<String> {
    if let Some(t) = project.types.get(entity_id) {
        return Some(t.module.clone());
    }
    if let Some(f) = project.functions.get(entity_id) {
        return Some(f.module.clone());
    }
    if project.modules.contains_key(entity_id) {
        return Some(entity_id.to_string());
    }
    None
}

fn find_layer<'a>(mod_id: &str, layers: &'a [crate::model::LayerConfig]) -> Option<&'a crate::model::LayerConfig> {
    let lower = mod_id.to_ascii_lowercase();
    for layer in layers {
        for pat in &layer.patterns {
            if glob_match_ci(&pat.to_ascii_lowercase(), &lower) {
                return Some(layer);
            }
        }
    }
    None
}

fn glob_match_ci(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    let (mut pi, mut ti) = (0, 0);
    let (mut star_p, mut star_t) = (None, 0);
    while ti < t.len() {
        if pi < p.len() && p[pi] == t[ti] {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_p = Some(pi);
            pi += 1;
            star_t = ti;
        } else if let Some(sp) = star_p {
            pi = sp + 1;
            star_t += 1;
            ti = star_t;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

/// Deterministic 64-bit FNV-1a hex fingerprint (line-independent).
fn fingerprint(rule_id: &str, entity: &str, message: &str) -> String {
    let input = format!("{}|{}|{}", rule_id, entity, message);
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in input.as_bytes() {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{:016x}", hash)
}
