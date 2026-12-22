use crate::model::{
    Capabilities, CatalogRule, Config, Manifest, ManifestRule, PracticeEntry, ANALYZER_NAME,
    ANALYZER_VERSION, LANGUAGE, SCHEMA_VERSION,
};
use std::collections::{BTreeMap, BTreeSet};

const RULES_JSON: &str = include_str!("rules.json");
const PRACTICES_JSON: &str = include_str!("practices.json");

pub const SUPPORTED_RULES: &[&str] = &[
    "ALG001", "ALG002", "ALG003", "ALG004",
    "CC001", "CC002", "CC003", "CC004", "CC006",
    "CON001", "CON002", "CON003", "CON004",
    "DSN001", "DSN002", "DSN003", "DSN004", "DSN005", "DSN006",
    "FUN005",
    "MNT001", "MNT002", "MNT003", "MNT004",
    "OOP001", "OOP002", "OOP003", "OOP004", "OOP005",
    "PRN004", "PRN007",
    "SEC001", "SEC003",
    "STR002", "STR003",
];

pub const PARADIGMS: &[&str] = &["concurrency", "functional", "oop", "structural"];
pub const DEFAULT_ENABLED_PARADIGMS: &[&str] = &["concurrency", "oop", "structural"];

pub struct Catalog {
    pub rules: BTreeMap<String, CatalogRule>,
    pub practices: BTreeMap<String, PracticeEntry>,
    pub supported: BTreeSet<String>,
}

impl Catalog {
    pub fn load() -> Self {
        let raw_rules: Vec<CatalogRule> =
            serde_json::from_str(RULES_JSON).expect("embedded rules.json must be valid");
        let raw_practices: Vec<PracticeEntry> =
            serde_json::from_str(PRACTICES_JSON).expect("embedded practices.json must be valid");
        let mut rules = BTreeMap::new();
        for r in raw_rules {
            // Keep shared rules (no language prefix).
            if !r.id.contains('.') {
                rules.insert(r.id.clone(), r);
            }
        }
        let mut practices = BTreeMap::new();
        for p in raw_practices {
            practices.insert(p.id.clone(), p);
        }
        let supported: BTreeSet<String> = SUPPORTED_RULES.iter().map(|s| (*s).to_string()).collect();
        Self {
            rules,
            practices,
            supported,
        }
    }

    pub fn build_manifest(&self) -> Manifest {
        let mut supported_rules: Vec<String> = self.supported.iter().cloned().collect();
        supported_rules.sort();

        let mut manifest_rules = Vec::new();
        for id in &supported_rules {
            if let Some(r) = self.rules.get(id) {
                manifest_rules.push(ManifestRule {
                    id: r.id.clone(),
                    category: r.category.clone(),
                    paradigms: r.paradigms.clone(),
                    title: Some(r.title.clone()),
                });
            }
        }

        Manifest {
            name: ANALYZER_NAME.to_string(),
            language: LANGUAGE.to_string(),
            version: ANALYZER_VERSION.to_string(),
            schema_version: SCHEMA_VERSION.to_string(),
            paradigms: PARADIGMS.iter().map(|s| (*s).to_string()).collect(),
            files: vec!["**/*.rs".to_string()],
            capabilities: Capabilities {
                semantic: false,
                supported_rules,
                partial_analysis: false,
                sarif: true,
                incremental: false,
            },
            rules: manifest_rules,
        }
    }

    pub fn validate_practices(&self, config: &Config) -> Result<Option<BTreeSet<String>>, String> {
        let Some(selected) = &config.practices else {
            return Ok(None);
        };
        let mut allowed = BTreeSet::new();
        for id in selected {
            let Some(p) = self.practices.get(id) else {
                return Err(format!("Unknown practice '{}'", id));
            };
            for r in &p.rules {
                allowed.insert(r.clone());
            }
        }
        Ok(Some(allowed))
    }

    pub fn format_message(&self, rule_id: &str, key: &str, args: &[String]) -> String {
        let template = self
            .rules
            .get(rule_id)
            .and_then(|r| r.messages.get(key))
            .map(|m| m.text.as_str())
            .unwrap_or("");
        let mut out = template.to_string();
        for (i, arg) in args.iter().enumerate() {
            let placeholder = format!("{{{}}}", i);
            out = out.replace(&placeholder, arg);
        }
        out
    }

    pub fn threshold_f64(&self, config: &Config, rule_id: &str, key: &str, fallback: f64) -> f64 {
        if let Some(ov) = config.rules.get(rule_id) {
            if let Some(v) = ov.threshold.get(key).and_then(|v| v.as_f64()) {
                return v;
            }
        }
        if let Some(r) = self.rules.get(rule_id) {
            if let Some(v) = r.threshold.get(key).and_then(|v| v.as_f64()) {
                return v;
            }
        }
        fallback
    }

    pub fn threshold_usize(
        &self,
        config: &Config,
        rule_id: &str,
        key: &str,
        fallback: usize,
    ) -> usize {
        if let Some(ov) = config.rules.get(rule_id) {
            if let Some(v) = ov.threshold.get(key).and_then(|v| v.as_u64()) {
                return v as usize;
            }
        }
        if let Some(r) = self.rules.get(rule_id) {
            if let Some(v) = r.threshold.get(key).and_then(|v| v.as_u64()) {
                return v as usize;
            }
        }
        fallback
    }

    pub fn threshold_str(&self, config: &Config, rule_id: &str, key: &str) -> String {
        if let Some(ov) = config.rules.get(rule_id) {
            if let Some(v) = ov.threshold.get(key).and_then(|v| v.as_str()) {
                return v.to_string();
            }
        }
        if let Some(r) = self.rules.get(rule_id) {
            if let Some(v) = r.threshold.get(key).and_then(|v| v.as_str()) {
                return v.to_string();
            }
        }
        String::new()
    }

    pub fn severity(&self, config: &Config, rule_id: &str) -> String {
        if let Some(ov) = config.rules.get(rule_id) {
            if let Some(s) = &ov.severity {
                return s.clone();
            }
        }
        self.rules
            .get(rule_id)
            .map(|r| r.severity.clone())
            .unwrap_or_else(|| "minor".to_string())
    }
}
