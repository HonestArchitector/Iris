use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const SCHEMA_VERSION: &str = "1.3.0";
pub const ANALYZER_NAME: &str = "iris-rust";
pub const ANALYZER_VERSION: &str = env!("CARGO_PKG_VERSION");
pub const LANGUAGE: &str = "rust";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub name: String,
    pub language: String,
    pub version: String,
    pub schema_version: String,
    pub paradigms: Vec<String>,
    pub files: Vec<String>,
    pub capabilities: Capabilities,
    pub rules: Vec<ManifestRule>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    pub semantic: bool,
    pub supported_rules: Vec<String>,
    pub partial_analysis: bool,
    pub sarif: bool,
    pub incremental: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestRule {
    pub id: String,
    pub category: String,
    pub paradigms: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Facts {
    pub schema_version: String,
    pub analyzer: AnalyzerInfo,
    pub files: Vec<FileFact>,
    pub modules: Vec<ModuleFact>,
    pub types: Vec<TypeFact>,
    pub functions: Vec<FunctionFact>,
    pub dependencies: Vec<Dependency>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cycles: Option<Vec<Cycle>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub health: Option<Health>,
    pub skipped_rules: Vec<SkippedRule>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checks: Option<Checks>,
    pub diagnostics: Vec<Diagnostic>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyzerInfo {
    pub name: String,
    pub version: String,
    pub language: String,
    pub semantic: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileFact {
    pub path: String,
    pub lines: usize,
    pub loc: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub coverage: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub module: Option<String>,
    pub parsed: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModuleFact {
    pub id: String,
    pub name: String,
    pub files: Vec<String>,
    pub loc: usize,
    pub metrics: BTreeMap<String, Option<serde_json::Value>>,
    pub paradigm_evidence: Vec<Evidence>,
    pub active_paradigms: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub health: Option<Health>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Evidence {
    pub paradigm: String,
    pub kind: String,
    pub count: usize,
    pub description: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub examples: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TypeFact {
    pub id: String,
    pub name: String,
    pub module: String,
    pub kind: String,
    pub is_abstract: bool,
    pub location: Location,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub type_parameters: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub members: Option<Vec<MemberFact>>,
    pub metrics: BTreeMap<String, Option<serde_json::Value>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemberFact {
    pub name: String,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub visibility: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub type_name: Option<String>,
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    pub target_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_static: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_collection: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FunctionFact {
    pub id: String,
    pub name: String,
    pub module: String,
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    pub owner_type: Option<String>,
    pub kind: String,
    pub visibility: String,
    pub location: Location,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parameters: Option<Vec<ParameterFact>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub return_type_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_static: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_abstract: Option<bool>,
    pub metrics: BTreeMap<String, Option<serde_json::Value>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParameterFact {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub type_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub struct Location {
    pub file: String,
    pub start_line: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start_column: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end_line: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end_column: Option<usize>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Dependency {
    pub from: String,
    pub to: String,
    pub kind: String,
    pub phase: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub external: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stdlib: Option<bool>,
    pub count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location: Option<Location>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cycle {
    pub level: String,
    pub members: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Health {
    pub score: f64,
    pub categories: Vec<CategoryHealth>,
    pub explanation: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryHealth {
    pub category: String,
    pub score: f64,
    pub weight: f64,
    pub penalty: f64,
    pub finding_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedRule {
    pub rule_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub module: Option<String>,
    pub reason: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Checks {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sarif_file: Option<String>,
    pub result_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostic {
    pub level: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
}

// --- Configuration (iris.json) ---

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyzerConfig {
    pub language: String,
    #[serde(default)]
    pub include: Vec<String>,
    #[serde(default)]
    pub exclude: Vec<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    #[serde(default)]
    pub analyzers: Vec<AnalyzerConfig>,
    #[serde(default)]
    pub exclude: Vec<String>,
    #[serde(default)]
    pub practices: Option<Vec<String>>,
    #[serde(default)]
    pub rules: BTreeMap<String, RuleOverride>,
    #[serde(default)]
    pub paradigms: BTreeMap<String, Vec<String>>,
    #[serde(default)]
    pub layers: Vec<LayerConfig>,
    #[serde(default)]
    pub scoring: Option<ScoringConfig>,
}

impl Config {
    pub fn scope(&self) -> (Vec<String>, Vec<String>) {
        let mut include = Vec::new();
        let mut exclude = self.exclude.clone();
        if let Some(own) = self.analyzers.iter().find(|a| a.language == LANGUAGE) {
            include.extend(own.include.iter().cloned());
            exclude.extend(own.exclude.iter().cloned());
        }
        (include, exclude)
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleOverride {
    pub enabled: Option<bool>,
    pub severity: Option<String>,
    #[serde(default)]
    pub threshold: BTreeMap<String, serde_json::Value>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayerConfig {
    pub name: String,
    pub patterns: Vec<String>,
    pub may_depend_on: Vec<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScoringConfig {
    #[serde(default)]
    pub category_weights: BTreeMap<String, f64>,
    #[serde(default)]
    pub severity_penalties: BTreeMap<String, f64>,
    #[serde(default)]
    pub confidence_factors: BTreeMap<String, f64>,
    pub decay_per_kloc: Option<f64>,
    pub min_kloc: Option<f64>,
}

// --- Spec catalogs (rules.json, practices.json) ---

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogRule {
    pub id: String,
    pub category: String,
    pub title: String,
    pub description: String,
    pub rationale: String,
    #[serde(default)]
    pub paradigms: Vec<String>,
    pub severity: String,
    #[allow(dead_code)]
    pub confidence: String,
    #[serde(default)]
    pub threshold: BTreeMap<String, serde_json::Value>,
    #[serde(default)]
    pub messages: BTreeMap<String, CatalogMessage>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogMessage {
    pub text: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PracticeEntry {
    pub id: String,
    #[serde(default)]
    pub rules: Vec<String>,
}

// --- Finding & SARIF 2.1.0 ---

#[derive(Debug, Clone)]
pub struct Finding {
    pub rule_id: String,
    pub category: String,
    pub severity: String,
    #[allow(dead_code)]
    pub confidence: String,
    pub message_id: String,
    pub message_args: Vec<String>,
    pub message_text: String,
    pub explanation_id: String,
    pub explanation_args: Vec<String>,
    pub explanation_text: String,
    pub location: Location,
    pub module: Option<String>,
    pub entity: Option<String>,
    pub measured: Option<Measured>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Measured {
    pub value: serde_json::Value,
    pub threshold: serde_json::Value,
    pub metric: String,
}

pub fn round3(v: f64) -> f64 {
    (v * 1000.0).round() / 1000.0
}

pub fn j_int(v: usize) -> Option<serde_json::Value> {
    Some(serde_json::Value::from(v))
}

pub fn j_f64(v: f64) -> Option<serde_json::Value> {
    serde_json::Number::from_f64(v).map(serde_json::Value::Number)
}
