use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::time::{Duration, Instant};

fn bin_path() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_iris-rust"))
}

fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("iris_rust_stress_{}_{}", tag, std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("create temp stress dir");
    dir
}

#[test]
fn stress_large_workspace_speed_and_determinism() {
    let root = temp_dir("large");
    let src = root.join("src");
    fs::create_dir_all(&src).unwrap();
    fs::write(root.join("Cargo.toml"), "[package]\nname = \"mega_app\"\nversion = \"0.1.0\"\n").unwrap();

    // Generate 120 modules, 360 types (structs/traits/enums), 720+ functions, cross-module deps & cycles
    let module_count = 120usize;
    for m in 0..module_count {
        let mut code = String::with_capacity(4096);
        if m > 0 {
            code.push_str(&format!("use crate::mod_{}::{{Entity{}, Service{}}};\n", m - 1, m - 1, m - 1));
        }
        if m % 15 == 0 && m + 14 < module_count {
            // Create a controlled 15-module cycle (m -> m+14 -> m+13 -> ... -> m)
            code.push_str(&format!("use crate::mod_{}::Entity{};\n", m + 14, m + 14));
        }
        code.push_str(&format!(
            "pub trait Repo{m} {{\n    fn fetch(&self, id: i32) -> i32;\n}}\n\n"
        ));
        code.push_str(&format!(
            "pub enum Kind{m} {{ Fast, Slow, Mixed }}\n\n"
        ));
        code.push_str(&format!(
            "pub struct Entity{m} {{\n    pub id: i32,\n    pub score: i32,\n    pub kind: Kind{m},\n}}\n\n"
        ));
        let prev_field = if m > 0 {
            format!("    pub prev: Entity{},\n", m - 1)
        } else {
            String::new()
        };
        code.push_str(&format!(
            "pub struct Service{m} {{\n    pub items: Vec<Entity{m}>,\n{prev_field}}}\n\n"
        ));
        code.push_str(&format!(
            "impl Repo{m} for Service{m} {{\n    fn fetch(&self, id: i32) -> i32 {{\n        if id > 0 && id < 100 {{\n            self.items.len() as i32 + id\n        }} else {{\n            0\n        }}\n    }}\n}}\n\n"
        ));
        code.push_str(&format!(
            "impl Service{m} {{\n    pub fn compute(&self, n: i32) -> i32 {{\n        let mut s = 0;\n        for i in 0..n {{\n            if i % 2 == 0 {{ s += i; }}\n        }}\n        s\n    }}\n}}\n\n"
        ));
        code.push_str(&format!(
            "pub fn helper_{m}(a: i32, b: i32) -> i32 {{\n    match a {{\n        0 => b,\n        1 => a + b,\n        _ => a * b,\n    }}\n}}\n"
        ));
        if m % 10 == 0 {
            code.push_str(&format!(
                "pub async fn async_job_{m}(xs: Vec<i32>) {{\n    for x in xs {{ let _ = helper_{m}(x, 1); }}\n}}\n"
            ));
        }
        fs::write(src.join(format!("mod_{m}.rs")), code).unwrap();
    }

    // Add excluded noise directories that must be ignored completely
    let target_noise = root.join("target").join("debug");
    fs::create_dir_all(&target_noise).unwrap();
    for i in 0..50 {
        fs::write(target_noise.join(format!("generated_{i}.rs")), "pub fn noise() { syntax error {{{ }\n").unwrap();
    }

    let sarif = root.join("out.sarif.json");

    let t0 = Instant::now();
    let out1 = Command::new(bin_path())
        .args(["analyze", "--root", root.to_str().unwrap(), "--sarif", sarif.to_str().unwrap()])
        .output()
        .expect("run iris-rust #1");
    let elapsed = t0.elapsed();

    assert_eq!(out1.status.code(), Some(0), "stderr: {}", String::from_utf8_lossy(&out1.stderr));
    assert!(
        elapsed < Duration::from_secs(10),
        "large workspace analysis took too long: {:?}",
        elapsed
    );
    let sarif_bytes_1 = fs::read(&sarif).unwrap();

    let out2 = Command::new(bin_path())
        .args(["analyze", "--root", root.to_str().unwrap(), "--sarif", sarif.to_str().unwrap()])
        .output()
        .expect("run iris-rust #2");
    assert_eq!(out2.status.code(), Some(0));
    let sarif_bytes_2 = fs::read(&sarif).unwrap();

    // Byte-for-byte determinism check on both facts and SARIF
    assert_eq!(out1.stdout, out2.stdout, "facts output must be byte-identical across runs");
    assert_eq!(
        sarif_bytes_1,
        sarif_bytes_2,
        "SARIF output must be byte-identical across runs"
    );

    let facts: serde_json::Value = serde_json::from_slice(&out1.stdout).unwrap();
    assert_eq!(facts["files"].as_array().unwrap().len(), module_count);
    assert_eq!(facts["modules"].as_array().unwrap().len(), module_count);
    assert_eq!(facts["types"].as_array().unwrap().len(), module_count * 4);
    assert!(facts["functions"].as_array().unwrap().len() >= module_count * 4);
    assert!(facts["cycles"].as_array().unwrap().len() >= 1);

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn stress_deep_chain_and_large_scc_no_stack_overflow() {
    let root = temp_dir("graph_stress");
    let mut chain = String::new();
    let chain_len = 250usize;
    chain.push_str("pub struct C0 { pub v: i32 }\n");
    for i in 1..chain_len {
        chain.push_str(&format!("pub struct C{i} {{ pub prev: C{} }}\n", i - 1));
    }
    fs::write(root.join("chain.rs"), chain).unwrap();

    // 80-node strongly connected ring
    let mut ring = String::new();
    let ring_len = 80usize;
    for i in 0..ring_len {
        let next = (i + 1) % ring_len;
        ring.push_str(&format!("pub struct R{i} {{ pub next: Option<Box<R{next}>> }}\n"));
    }
    fs::write(root.join("ring.rs"), ring).unwrap();

    let out = Command::new(bin_path())
        .args(["analyze", "--root", root.to_str().unwrap()])
        .output()
        .expect("run graph stress");
    assert_eq!(out.status.code(), Some(0));

    let facts: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
    let types = facts["types"].as_array().unwrap();
    let c0 = types.iter().find(|t| t["id"] == "chain::C0").unwrap();
    assert_eq!(c0["metrics"]["blastRadius"].as_u64(), Some((chain_len - 1) as u64));

    let cycles = facts["cycles"].as_array().unwrap();
    let ring_cycle = cycles.iter().find(|c| c["level"] == "type").unwrap();
    assert_eq!(ring_cycle["members"].as_array().unwrap().len(), ring_len);

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn stress_hostile_and_edge_case_inputs() {
    let root = temp_dir("hostile");

    // 1. Empty file
    fs::write(root.join("empty.rs"), "").unwrap();

    // 2. Deeply nested control flow (20 levels) + nested block comments + raw strings + Unicode
    let mut deep = String::from("/* outer /* nested /* inner */ */ */\npub fn deep_fn(x: i32) -> i32 {\n");
    deep.push_str("    let _s = r###\"Привет мир \" // not a comment /* not a comment */\"###;\n");
    for i in 0..20 {
        deep.push_str(&format!("    if x > {i} {{\n"));
    }
    deep.push_str("    return x;\n");
    for _ in 0..20 {
        deep.push_str("    }\n");
    }
    deep.push_str("    0\n}\n");
    fs::write(root.join("deep.rs"), deep).unwrap();

    // 3. Broken syntax file (must trigger exit code 4, not panic)
    fs::write(root.join("broken.rs"), "pub struct Broken { fn ((( @@@").unwrap();

    // 4. Mass suppressions
    let mut supp = String::from("// iris-disable CC004 MNT001\npub fn noisy(x: i32) -> i32 {\n");
    for i in 0..12 {
        supp.push_str(&format!("    if x == {i} {{ return {i}; }}\n"));
    }
    supp.push_str("    0\n}\n");
    fs::write(root.join("suppressed.rs"), supp).unwrap();

    let sarif = root.join("hostile.sarif.json");
    let out = Command::new(bin_path())
        .args(["analyze", "--root", root.to_str().unwrap(), "--sarif", sarif.to_str().unwrap()])
        .output()
        .expect("run hostile stress");

    // Partial failure exit code 4 because broken.rs failed to parse
    assert_eq!(out.status.code(), Some(4));

    let facts: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
    let deep_fn = facts["functions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["id"] == "deep::deep_fn")
        .unwrap();
    assert_eq!(deep_fn["metrics"]["maxNesting"].as_u64(), Some(20));

    let diags = facts["diagnostics"].as_array().unwrap();
    assert!(diags.iter().any(|d| d["code"] == "parse-error" && d["file"] == "broken.rs"));
    assert!(diags.iter().any(|d| d["code"] == "suppressed"));

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn stress_empty_workspace() {
    let root = temp_dir("empty_ws");
    let out = Command::new(bin_path())
        .args(["analyze", "--root", root.to_str().unwrap()])
        .output()
        .expect("run empty workspace");
    assert_eq!(out.status.code(), Some(0));
    let facts: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(facts["files"].as_array().unwrap().len(), 0);
    assert_eq!(facts["modules"].as_array().unwrap().len(), 0);
    let _ = fs::remove_dir_all(&root);
}
