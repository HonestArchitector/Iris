use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

const EXCLUDED_DIRS: &[&str] = &["target", "vendor", "node_modules", ".git", ".hg", ".svn"];

#[derive(Debug, Clone)]
pub struct SourceFile {
    pub rel_path: String,
    #[allow(dead_code)]
    pub abs_path: PathBuf,
    pub content: String,
    pub module_id: String,
    pub lines: usize,
    pub loc: usize,
    pub suppressions: FileSuppressions,
    pub todo_comments: Vec<(usize, String)>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct FileSuppressions {
    /// None = suppress all rules in file; Some(set) = suppress listed rules (lowercased).
    pub file_all: bool,
    pub file_rules: BTreeSet<String>,
    /// Line -> (suppress_all, rule_ids_lowercased)
    pub lines: BTreeMap<usize, (bool, BTreeSet<String>)>,
}

impl FileSuppressions {
    pub fn is_suppressed(&self, line: usize, rule_id: &str) -> bool {
        let lower = rule_id.to_ascii_lowercase();
        if self.file_all || self.file_rules.contains(&lower) {
            return true;
        }
        if let Some((all, set)) = self.lines.get(&line) {
            if *all || set.contains(&lower) {
                return true;
            }
        }
        false
    }
}

pub fn discover_file_paths(
    root: &Path,
    explicit_files: Option<&[String]>,
    include: &[String],
    exclude: &[String],
) -> Vec<(String, PathBuf, String)> {
    let mut raw_paths: Vec<(String, PathBuf)> = Vec::new();
    if let Some(list) = explicit_files {
        for f in list {
            let norm = f.replace('\\', "/");
            let abs = if Path::new(f).is_absolute() {
                PathBuf::from(f)
            } else {
                root.join(f)
            };
            if abs.is_file() && norm.ends_with(".rs") {
                let rel = abs
                    .strip_prefix(root)
                    .map(to_forward_slash)
                    .unwrap_or(norm);
                raw_paths.push((rel, abs));
            }
        }
    } else {
        walk_dir(root, root, exclude, &mut raw_paths);
        raw_paths.retain(|(rel, _)| matches_scope(rel, include, exclude));
    }

    raw_paths.sort_by(|a, b| a.0.cmp(&b.0));

    let crate_name = read_crate_name(root);
    let has_src_dir = root.join("src").is_dir();

    // Precompute module ids with collision disambiguation.
    let mut seen_mod: BTreeSet<String> = BTreeSet::new();
    let mut result = Vec::with_capacity(raw_paths.len());

    for (rel_path, abs_path) in raw_paths {
        let mut module_id = compute_module_id(&rel_path, crate_name.as_deref(), has_src_dir);
        if rel_path.ends_with("/mod.rs") && seen_mod.contains(&module_id) {
            module_id = format!("{}::mod", module_id);
        }
        seen_mod.insert(module_id.clone());
        result.push((rel_path, abs_path, module_id));
    }

    result
}

pub fn discover_files(
    root: &Path,
    explicit_files: Option<&[String]>,
    include: &[String],
    exclude: &[String],
) -> Vec<SourceFile> {
    let paths = discover_file_paths(root, explicit_files, include, exclude);
    let mut result = Vec::with_capacity(paths.len());

    for (rel_path, abs_path, module_id) in paths {
        let content = fs::read_to_string(&abs_path).unwrap_or_default();
        let (lines, loc, suppressions, todo_comments) = scan_lines_and_comments(&content);
        result.push(SourceFile {
            rel_path,
            abs_path,
            content,
            module_id,
            lines,
            loc,
            suppressions,
            todo_comments,
        });
    }

    result
}

fn walk_dir(root: &Path, dir: &Path, exclude: &[String], out: &mut Vec<(String, PathBuf)>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut items: Vec<PathBuf> = entries.filter_map(|e| e.ok().map(|x| x.path())).collect();
    items.sort();
    for path in items {
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if path.is_dir() {
            if name.starts_with('.') || EXCLUDED_DIRS.contains(&name) {
                continue;
            }
            if let Ok(rel) = path.strip_prefix(root) {
                if is_dir_excluded(&to_forward_slash(rel), name, exclude) {
                    continue;
                }
            }
            walk_dir(root, &path, exclude, out);
        } else if path.is_file() && name.ends_with(".rs") {
            if let Ok(rel) = path.strip_prefix(root) {
                out.push((to_forward_slash(rel), path));
            }
        }
    }
}

fn normalize_glob(p: &str) -> String {
    let s = p.replace('\\', "/");
    s.strip_prefix("./").unwrap_or(&s).to_string()
}

fn is_dir_excluded(rel_dir: &str, name: &str, exclude: &[String]) -> bool {
    let dir_norm = normalize_glob(rel_dir);
    let probe = format!("{dir_norm}/__iris_probe__");
    for pat in exclude {
        let norm = normalize_glob(pat);
        if let Some(prefix) = norm.strip_suffix("/**") {
            if let Some(seg) = prefix.strip_prefix("**/") {
                if !seg.contains('/') && !seg.contains('*') && !seg.contains('?') && seg == name {
                    return true;
                }
            } else if !prefix.contains('*') && !prefix.contains('?') && prefix == dir_norm {
                return true;
            }
            if glob_match(&norm, &probe) {
                return true;
            }
        }
    }
    false
}

fn matches_scope(rel_path: &str, include: &[String], exclude: &[String]) -> bool {
    let norm = normalize_glob(rel_path);
    if exclude.iter().any(|pat| glob_match(&normalize_glob(pat), &norm)) {
        return false;
    }
    if include.is_empty() {
        return true;
    }
    include.iter().any(|pat| glob_match(&normalize_glob(pat), &norm))
}

/// Pure glob matcher supporting `**` (0+ path segments), `*` (within segment), and `?` (single non-`/` char).
pub fn glob_match(pattern: &str, path: &str) -> bool {
    let pat = pattern.as_bytes();
    let txt = path.as_bytes();
    let (plen, tlen) = (pat.len(), txt.len());
    let mut memo = vec![u8::MAX; (plen + 1) * (tlen + 1)];

    fn dp(pat: &[u8], txt: &[u8], pi: usize, ti: usize, memo: &mut [u8], stride: usize) -> bool {
        let idx = pi * stride + ti;
        if memo[idx] != u8::MAX {
            return memo[idx] == 1;
        }
        let ans = if pi == pat.len() {
            ti == txt.len()
        } else if pat[pi] == b'*' && pi + 1 < pat.len() && pat[pi + 1] == b'*' {
            let mut next_pi = pi + 2;
            while next_pi < pat.len() && pat[next_pi] == b'/' {
                // Match `**/` against 0 segments (skip `/`) OR match `**` against 1+ chars.
                if dp(pat, txt, next_pi + 1, ti, memo, stride) {
                    memo[idx] = 1;
                    return true;
                }
                next_pi += 1;
            }
            // Match trailing `**` with empty string or consume one char (including `/`).
            let empty_match = next_pi == pat.len() && ti == txt.len();
            let direct_after = if next_pi < pat.len() {
                dp(pat, txt, next_pi, ti, memo, stride)
            } else {
                empty_match
            };
            direct_after || (ti < txt.len() && dp(pat, txt, pi, ti + 1, memo, stride))
        } else if pat[pi] == b'*' {
            // `*` matches 0+ non-`/` characters.
            dp(pat, txt, pi + 1, ti, memo, stride)
                || (ti < txt.len() && txt[ti] != b'/' && dp(pat, txt, pi, ti + 1, memo, stride))
        } else if pat[pi] == b'?' {
            ti < txt.len() && txt[ti] != b'/' && dp(pat, txt, pi + 1, ti + 1, memo, stride)
        } else {
            ti < txt.len() && pat[pi] == txt[ti] && dp(pat, txt, pi + 1, ti + 1, memo, stride)
        };
        memo[idx] = u8::from(ans);
        ans
    }

    dp(pat, txt, 0, 0, &mut memo, tlen + 1)
}

fn to_forward_slash(p: &Path) -> String {
    p.components()
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect::<Vec<_>>()
        .join("/")
}

fn read_crate_name(root: &Path) -> Option<String> {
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

fn compute_module_id(rel_path: &str, crate_name: Option<&str>, has_src_dir: bool) -> String {
    let stripped = if has_src_dir {
        rel_path.strip_prefix("src/").unwrap_or(rel_path)
    } else {
        rel_path
    };
    let no_ext = stripped.strip_suffix(".rs").unwrap_or(stripped);
    let root_name = crate_name.unwrap_or("crate");

    if no_ext == "lib" || no_ext == "main" {
        return root_name.to_string();
    }
    if let Some(dir) = no_ext.strip_suffix("/mod") {
        let mod_path = dir.replace('/', "::");
        return mod_path;
    }
    if no_ext == "mod" {
        return root_name.to_string();
    }
    no_ext.replace('/', "::")
}

/// Scans physical lines, source lines (LOC), suppression directives, and TODO/FIXME comments.
pub fn scan_lines_and_comments(
    content: &str,
) -> (usize, usize, FileSuppressions, Vec<(usize, String)>) {
    let bytes = content.as_bytes();
    let len = bytes.len();
    let mut line: usize = 1;
    let mut i: usize = 0;
    let mut line_has_code = false;
    let mut loc: usize = 0;
    let mut suppressions = FileSuppressions::default();
    let mut todos: Vec<(usize, String)> = Vec::new();

    if content.is_empty() {
        return (0, 0, suppressions, todos);
    }

    while i < len {
        let b = bytes[i];
        if b == b'\n' {
            if line_has_code {
                loc += 1;
                line_has_code = false;
            }
            line += 1;
            i += 1;
            continue;
        }
        if b.is_ascii_whitespace() {
            i += 1;
            continue;
        }

        // Line comment
        if b == b'/' && i + 1 < len && bytes[i + 1] == b'/' {
            let start = i + 2;
            i += 2;
            while i < len && bytes[i] != b'\n' {
                i += 1;
            }
            let comment = String::from_utf8_lossy(&bytes[start..i]);
            parse_comment(&comment, line, line, &mut suppressions, &mut todos);
            continue;
        }

        // Block comment (Rust supports nested /* /* */ */)
        if b == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
            let start_line = line;
            let start = i + 2;
            i += 2;
            let mut depth = 1usize;
            while i < len && depth > 0 {
                if bytes[i] == b'\n' {
                    if line_has_code {
                        loc += 1;
                        line_has_code = false;
                    }
                    line += 1;
                    i += 1;
                } else if bytes[i] == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
                    depth += 1;
                    i += 2;
                } else if bytes[i] == b'*' && i + 1 < len && bytes[i + 1] == b'/' {
                    depth -= 1;
                    i += 2;
                } else {
                    i += 1;
                }
            }
            let end = if depth == 0 { i - 2 } else { i };
            let comment = String::from_utf8_lossy(&bytes[start..end]);
            parse_comment(&comment, start_line, line, &mut suppressions, &mut todos);
            continue;
        }

        // Raw string literal r#"..."#
        if (b == b'r' || b == b'b') && i + 1 < len {
            if let Some(next_i) = skip_raw_string(bytes, i, &mut line, &mut loc, &mut line_has_code)
            {
                line_has_code = true;
                i = next_i;
                continue;
            }
        }

        // Normal string literal
        if b == b'"' {
            line_has_code = true;
            i += 1;
            while i < len {
                if bytes[i] == b'\\' {
                    i += 2;
                    continue;
                }
                if bytes[i] == b'\n' {
                    loc += 1;
                    line += 1;
                    line_has_code = true;
                    i += 1;
                    continue;
                }
                if bytes[i] == b'"' {
                    i += 1;
                    break;
                }
                i += 1;
            }
            continue;
        }

        // Character literal or lifetime
        if b == b'\'' {
            line_has_code = true;
            if i + 2 < len && bytes[i + 1] == b'\\' {
                // Escaped char literal like '\n' or '\''
                i += 2;
                while i < len && bytes[i] != b'\'' && bytes[i] != b'\n' {
                    i += 1;
                }
                if i < len && bytes[i] == b'\'' {
                    i += 1;
                }
                continue;
            } else if i + 2 < len && bytes[i + 2] == b'\'' {
                i += 3;
                continue;
            } else {
                i += 1;
                continue;
            }
        }

        line_has_code = true;
        i += 1;
    }

    if line_has_code {
        loc += 1;
    }

    let total_lines = if content.ends_with('\n') {
        line - 1
    } else {
        line
    };

    (total_lines, loc, suppressions, todos)
}

fn skip_raw_string(
    bytes: &[u8],
    start: usize,
    line: &mut usize,
    loc: &mut usize,
    line_has_code: &mut bool,
) -> Option<usize> {
    let mut i = start;
    if bytes[i] == b'b' {
        i += 1;
        if i >= bytes.len() || bytes[i] != b'r' {
            return None;
        }
    }
    if bytes[i] != b'r' {
        return None;
    }
    i += 1;
    let mut hashes = 0usize;
    while i < bytes.len() && bytes[i] == b'#' {
        hashes += 1;
        i += 1;
    }
    if i >= bytes.len() || bytes[i] != b'"' {
        return None;
    }
    i += 1;
    *line_has_code = true;
    while i < bytes.len() {
        if bytes[i] == b'\n' {
            *loc += 1;
            *line += 1;
            *line_has_code = true;
            i += 1;
            continue;
        }
        if bytes[i] == b'"' {
            let mut h = 0usize;
            while h < hashes && i + 1 + h < bytes.len() && bytes[i + 1 + h] == b'#' {
                h += 1;
            }
            if h == hashes {
                return Some(i + 1 + hashes);
            }
        }
        i += 1;
    }
    Some(bytes.len())
}

fn parse_comment(
    comment: &str,
    start_line: usize,
    end_line: usize,
    suppressions: &mut FileSuppressions,
    todos: &mut Vec<(usize, String)>,
) {
    let trimmed = comment.trim_start_matches('/').trim_start_matches('!').trim();
    // Check TODO / FIXME / HACK / XXX markers for CC006
    for marker in ["TODO", "FIXME", "HACK", "XXX"] {
        if let Some(pos) = trimmed.find(marker) {
            let before_ok = pos == 0
                || !trimmed.as_bytes()[pos - 1].is_ascii_alphanumeric();
            let after_pos = pos + marker.len();
            let after_ok = after_pos >= trimmed.len()
                || !trimmed.as_bytes()[after_pos].is_ascii_alphanumeric();
            if before_ok && after_ok {
                todos.push((start_line, marker.to_string()));
                break;
            }
        }
    }

    // Parse iris-disable* directives (spec/suppressions.md)
    let lower = comment.to_ascii_lowercase();
    for prefix in ["iris-disable"] {
        if let Some(idx) = lower.find(prefix) {
            let rest = &comment[idx + prefix.len()..];
            let (kind, after) = if let Some(r) = rest.strip_prefix("-next-line") {
                ("next-line", r)
            } else if let Some(r) = rest.strip_prefix("-line") {
                ("line", r)
            } else if rest.is_empty()
                || rest.starts_with(char::is_whitespace)
                || rest.starts_with(':')
                || rest.starts_with('-')
            {
                ("file", rest)
            } else {
                continue;
            };

            let (all, ids) = parse_directive_ids(after);
            match kind {
                "file" => {
                    if all {
                        suppressions.file_all = true;
                    } else {
                        suppressions.file_rules.extend(ids);
                    }
                }
                "line" => {
                    let entry = suppressions.lines.entry(start_line).or_default();
                    if all {
                        entry.0 = true;
                    } else {
                        entry.1.extend(ids);
                    }
                }
                "next-line" => {
                    let entry = suppressions.lines.entry(end_line + 1).or_default();
                    if all {
                        entry.0 = true;
                    } else {
                        entry.1.extend(ids);
                    }
                }
                _ => {}
            }
            break;
        }
    }
}

fn parse_directive_ids(s: &str) -> (bool, Vec<String>) {
    let s = s.trim_start();
    if s.is_empty() || s.starts_with("--") {
        return (true, Vec::new());
    }
    let mut ids = Vec::new();
    let mut cur = String::new();
    let chars: Vec<char> = s.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c == '*' && cur.is_empty() {
            return (true, Vec::new());
        }
        if c == '-' && i + 1 < chars.len() && chars[i + 1] == '-' {
            break;
        }
        if c.is_ascii_alphanumeric() || c == '.' || c == '_' {
            cur.push(c.to_ascii_lowercase());
        } else if c == ',' || c.is_ascii_whitespace() {
            if !cur.is_empty() {
                ids.push(std::mem::take(&mut cur));
            }
        } else {
            break;
        }
        i += 1;
    }
    if !cur.is_empty() {
        ids.push(cur);
    }
    if ids.is_empty() {
        (true, Vec::new())
    } else {
        (false, ids)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn glob_match_supports_wildcards_and_doublestar() {
        assert!(glob_match("conformance/**", "conformance/cases/a.rs"));
        assert!(glob_match("conformance/**", "conformance/a.rs"));
        assert!(!glob_match("conformance/**", "src/conformance/a.rs"));

        assert!(glob_match("**/target/**", "target/debug/a.rs"));
        assert!(glob_match("**/target/**", "crate/target/debug/a.rs"));
        assert!(!glob_match("**/target/**", "crate/src/target.rs"));

        assert!(glob_match("**/node_modules/**", "node_modules/pkg/a.rs"));
        assert!(glob_match("**/node_modules/**", "web/node_modules/pkg/a.rs"));

        assert!(glob_match("src/*.rs", "src/lib.rs"));
        assert!(!glob_match("src/*.rs", "src/sub/lib.rs"));
        assert!(glob_match("src/?.rs", "src/a.rs"));
        assert!(!glob_match("src/?.rs", "src/ab.rs"));

        assert!(glob_match("a/**/b.rs", "a/b.rs"));
        assert!(glob_match("a/**/b.rs", "a/x/b.rs"));
        assert!(glob_match("a/**/b.rs", "a/x/y/b.rs"));
        assert!(!glob_match("a/**/b.rs", "c/x/b.rs"));

        assert!(glob_match("extension/bundle/**", "extension/bundle/rust/a.rs"));
        assert!(glob_match("**/*.generated.rs", "foo.generated.rs"));
        assert!(glob_match("**/*.generated.rs", "a/b/foo.generated.rs"));
    }

    #[test]
    fn discover_file_paths_filters_include_and_exclude() {
        let base = std::env::temp_dir().join(format!("iris-rust-discover-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        for rel in [
            "src/lib.rs",
            "src/api/mod.rs",
            "conformance/cases/broken.rs",
            "extra/generated.rs",
            "extension/bundle/x.rs",
        ] {
            let p = base.join(rel);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, "pub fn f() {}\n").unwrap();
        }

        let exclude = vec![
            "conformance/**".to_string(),
            "extension/bundle/**".to_string(),
        ];
        let found: Vec<String> = discover_file_paths(&base, None, &[], &exclude)
            .into_iter()
            .map(|(r, _, _)| r)
            .collect();
        assert_eq!(found, vec!["extra/generated.rs", "src/api/mod.rs", "src/lib.rs"]);

        let include = vec!["src/**".to_string()];
        let found_inc: Vec<String> = discover_file_paths(&base, None, &include, &exclude)
            .into_iter()
            .map(|(r, _, _)| r)
            .collect();
        assert_eq!(found_inc, vec!["src/api/mod.rs", "src/lib.rs"]);

        let _ = fs::remove_dir_all(&base);
    }
}
