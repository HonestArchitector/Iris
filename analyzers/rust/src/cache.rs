use crate::discover::FileSuppressions;
use crate::model::ANALYZER_VERSION;
use crate::parser::CachedFileData;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

pub const CACHE_FORMAT_VERSION: u32 = 2;
pub const CACHE_FILE_NAME: &str = "iris-rust-cache.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RustCacheFile {
    pub format_version: u32,
    pub analyzer_version: String,
    pub crate_name: Option<String>,
    pub has_src_dir: bool,
    pub min_clone_tokens: usize,
    pub files: BTreeMap<String, CachedFileEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CachedFileEntry {
    pub content_hash: String,
    pub module_id: String,
    pub size: u64,
    pub mtime_ns: u128,
    pub lines: usize,
    pub loc: usize,
    pub suppressions: FileSuppressions,
    pub todo_comments: Vec<(usize, String)>,
    pub clone_tokens: Vec<(u32, usize)>,
    pub data: CachedFileData,
}

impl RustCacheFile {
    pub fn empty(crate_name: Option<String>, has_src_dir: bool, min_clone_tokens: usize) -> Self {
        Self {
            format_version: CACHE_FORMAT_VERSION,
            analyzer_version: ANALYZER_VERSION.to_string(),
            crate_name,
            has_src_dir,
            min_clone_tokens,
            files: BTreeMap::new(),
        }
    }
}

pub fn file_stat(abs_path: &Path) -> Option<(u64, u128)> {
    let meta = fs::metadata(abs_path).ok()?;
    let modified = meta.modified().ok()?;
    let mtime_ns = modified.duration_since(UNIX_EPOCH).ok()?.as_nanos();
    Some((meta.len(), mtime_ns))
}

pub fn cache_file_path(cache_dir: &Path) -> PathBuf {
    cache_dir.join(CACHE_FILE_NAME)
}

pub fn read_project_cache_meta(root: &Path) -> (Option<String>, bool) {
    let crate_name = read_crate_name_from_cargo_toml(root);
    let has_src_dir = root.join("src").is_dir();
    (crate_name, has_src_dir)
}

fn read_crate_name_from_cargo_toml(root: &Path) -> Option<String> {
    let cargo_toml = root.join("Cargo.toml");
    let text = fs::read_to_string(cargo_toml).ok()?;
    let mut in_package = false;
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') {
            in_package = trimmed == "[package]";
            continue;
        }
        if in_package && trimmed.starts_with("name") {
            if let Some((_, rhs)) = trimmed.split_once('=') {
                let name = rhs.trim().trim_matches('"').trim_matches('\'').trim();
                if !name.is_empty() {
                    return Some(name.replace('-', "_"));
                }
            }
        }
    }
    None
}

pub fn load_cache(
    cache_dir: &Path,
    expected_crate_name: Option<&str>,
    expected_has_src_dir: bool,
    expected_min_clone_tokens: usize,
) -> RustCacheFile {
    let empty = || {
        RustCacheFile::empty(
            expected_crate_name.map(|s| s.to_string()),
            expected_has_src_dir,
            expected_min_clone_tokens,
        )
    };
    let path = cache_file_path(cache_dir);
    let Ok(raw) = fs::read_to_string(&path) else {
        return empty();
    };
    let Ok(parsed) = serde_json::from_str::<RustCacheFile>(&raw) else {
        return empty();
    };
    if parsed.format_version != CACHE_FORMAT_VERSION
        || parsed.analyzer_version != ANALYZER_VERSION
        || parsed.crate_name.as_deref() != expected_crate_name
        || parsed.has_src_dir != expected_has_src_dir
        || parsed.min_clone_tokens != expected_min_clone_tokens
    {
        return empty();
    }
    parsed
}

pub fn save_cache(cache_dir: &Path, cache: &RustCacheFile) {
    if fs::create_dir_all(cache_dir).is_err() {
        return;
    }
    let Ok(bytes) = serde_json::to_vec(cache) else {
        return;
    };
    let target = cache_file_path(cache_dir);
    let tmp = cache_dir.join(format!("{}.tmp.{}", CACHE_FILE_NAME, std::process::id()));
    if fs::write(&tmp, &bytes).is_ok() {
        if fs::rename(&tmp, &target).is_ok() {
            return;
        }
        let _ = fs::remove_file(&tmp);
    }
    let _ = fs::write(&target, &bytes);
}

fn normalize_rel_path(raw: &str) -> String {
    let mut s = raw.trim().replace('\\', "/");
    while let Some(rest) = s.strip_prefix("./") {
        s = rest.to_string();
    }
    s
}

pub fn parse_changed_arg(arg: &str) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    if let Some(file_path) = arg.strip_prefix('@') {
        if let Ok(content) = fs::read_to_string(file_path) {
            for line in content.lines() {
                let norm = normalize_rel_path(line);
                if !norm.is_empty() {
                    out.insert(norm);
                }
            }
        }
    } else {
        for part in arg.split(',') {
            let norm = normalize_rel_path(part);
            if !norm.is_empty() {
                out.insert(norm);
            }
        }
    }
    out
}

// --- Pure-Rust SHA-256 (FIPS 180-4) ---

const SHA256_K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

pub fn sha256_hex(data: &[u8]) -> String {
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut msg = Vec::with_capacity(data.len() + 72);
    msg.extend_from_slice(data);
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0x00);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    let mut w = [0u32; 64];
    for chunk in msg.chunks_exact(64) {
        for i in 0..16 {
            let j = i * 4;
            w[i] = u32::from_be_bytes([chunk[j], chunk[j + 1], chunk[j + 2], chunk[j + 3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let mut a = h[0];
        let mut b = h[1];
        let mut c = h[2];
        let mut d = h[3];
        let mut e = h[4];
        let mut f = h[5];
        let mut g = h[6];
        let mut hh = h[7];

        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(SHA256_K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    let mut hex = String::with_capacity(64);
    for word in h {
        hex.push_str(&format!("{:08x}", word));
    }
    hex
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "iris_rust_cache_test_{}_{}_{}",
            label,
            std::process::id(),
            nanos
        ));
        let _ = fs::create_dir_all(&dir);
        dir
    }

    #[test]
    fn sha256_known_vectors() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
        );
    }

    #[test]
    fn parse_changed_arg_inline_and_file() {
        let inline = parse_changed_arg("./src\\a.rs, src/b.rs , , ././src/c.rs");
        assert_eq!(
            inline,
            ["src/a.rs", "src/b.rs", "src/c.rs"]
                .iter()
                .map(|s| s.to_string())
                .collect()
        );

        let dir = make_temp_dir("changed_file");
        let list_path = dir.join("changed.txt");
        fs::write(&list_path, "./src\\one.rs\r\n\r\nsrc/two.rs\n  ./src/three.rs  \n").unwrap();
        let arg = format!("@{}", list_path.display());
        let from_file = parse_changed_arg(&arg);
        assert_eq!(
            from_file,
            ["src/one.rs", "src/two.rs", "src/three.rs"]
                .iter()
                .map(|s| s.to_string())
                .collect()
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn load_cache_falls_back_on_corrupt_or_mismatched_meta() {
        let dir = make_temp_dir("corrupt_meta");
        // Missing cache
        let empty = load_cache(&dir, Some("demo"), true, 100);
        assert!(empty.files.is_empty());
        assert_eq!(empty.format_version, CACHE_FORMAT_VERSION);
        assert_eq!(CACHE_FORMAT_VERSION, 2);

        // Corrupt JSON
        fs::write(cache_file_path(&dir), "{ not valid json").unwrap();
        assert!(load_cache(&dir, Some("demo"), true, 100).files.is_empty());

        // Legacy v1 cache JSON falls back transparently
        fs::write(
            cache_file_path(&dir),
            r#"{"format_version":1,"analyzer_version":"0.1.0","crate_name":"demo","has_src_dir":true,"files":{}}"#,
        )
        .unwrap();
        assert_eq!(
            load_cache(&dir, Some("demo"), true, 100).format_version,
            CACHE_FORMAT_VERSION
        );

        // Save valid cache then check metadata mismatches
        let valid = RustCacheFile::empty(Some("demo".to_string()), true, 100);
        save_cache(&dir, &valid);
        assert_eq!(
            load_cache(&dir, Some("demo"), true, 100).crate_name.as_deref(),
            Some("demo")
        );
        assert!(load_cache(&dir, Some("other"), true, 100).files.is_empty());
        assert_eq!(
            load_cache(&dir, Some("other"), true, 100).crate_name.as_deref(),
            Some("other")
        );
        assert_eq!(load_cache(&dir, Some("demo"), false, 100).has_src_dir, false);
        assert_eq!(
            load_cache(&dir, Some("demo"), true, 50).min_clone_tokens,
            50
        );

        let _ = fs::remove_dir_all(&dir);
    }
}
