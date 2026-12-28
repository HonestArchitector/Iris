// Auto-discovery of project languages, local analyzer bundles/packs and optional download of language packs from
// GitHub Releases (D-062, D-074). Knows no language names: all language metadata comes from packs.json and pack manifests.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AnalyzerEntry } from "./run.ts";

export interface RuntimeRequirement {
  name: string;
  environment?: string[];
  home?: string;
  path?: string[];
  check?: string[];
  installUrl?: string;
}

export interface BundledAnalyzer {
  language: string;
  command: string[];
  files: string[];
  runtime?: RuntimeRequirement;
  folder: string;
}

export interface KnownPack {
  name: string;
  analyzers: { language: string; files: string[] }[];
}

export interface SkippedAnalyzer {
  language: string;
  reason: string;
}

const packageRoot = path.resolve(import.meta.dirname, "..");
const DefaultIgnoredDirs = new Set([
  ".git", ".hg", ".svn", ".iris", "node_modules", "dist", "out", "build", "target",
  "bin", "obj", "vendor", ".venv", "venv", "__pycache__", ".idea", ".vscode",
]);
const DefaultRepo = "HonestArchitector/Iris";

export function knownPacks(): KnownPack[] {
  const file = path.join(packageRoot, "packs.json");
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as KnownPack[]) : [];
}

/** Platform target string matching VS Code / Iris package release assets. */
export function currentTarget(platform: string = process.platform, arch: string = process.arch): string {
  if (platform === "linux" && arch === "x64" && fs.existsSync("/etc/alpine-release")) return "alpine-x64";
  return `${platform}-${arch}`;
}

/** Converts a simple glob (like `**\/*.ext`) into a RegExp over `/`-separated relative paths. */
export function globToRegExp(pattern: string): RegExp {
  const norm = pattern.replaceAll("\\", "/");
  let re = "^";
  for (let i = 0; i < norm.length; i++) {
    const ch = norm[i];
    if (ch === "*" && norm[i + 1] === "*") {
      if (norm[i + 2] === "/") {
        re += "(?:.*/)?";
        i += 2;
      } else {
        re += ".*";
        i += 1;
      }
    } else if (ch === "*") {
      re += "[^/]*";
    } else if (ch === "?") {
      re += "[^/]";
    } else if (".+^${}()|[]\\".includes(ch)) {
      re += "\\" + ch;
    } else {
      re += ch;
    }
  }
  return new RegExp(re + "$");
}

/** Lists relative `/`-separated file paths under root, skipping common build/VCS folders and extra excludes. */
export function walkProjectFiles(root: string, extraExclude: string[] = []): string[] {
  const excludeRes = extraExclude.map(globToRegExp);
  const files: string[] = [];
  const visit = (dir: string, rel: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (DefaultIgnoredDirs.has(entry.name)) continue;
        const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
        if (excludeRes.some((r) => r.test(nextRel) || r.test(`${nextRel}/`))) continue;
        visit(path.join(dir, entry.name), nextRel);
      } else if (entry.isFile()) {
        const fileRel = rel ? `${rel}/${entry.name}` : entry.name;
        if (excludeRes.some((r) => r.test(fileRel))) continue;
        files.push(fileRel);
      }
    }
  };
  visit(root, "");
  return files;
}

export function hasMatchingFiles(files: readonly string[], patterns: readonly string[]): boolean {
  const regexes = patterns.map(globToRegExp);
  return files.some((f) => regexes.some((r) => r.test(f)));
}

/** Extracts a .vsix (zip) archive into targetDir using built-in OS tools (zero npm dependencies). */
export function extractZip(archivePath: string, targetDir: string): void {
  fs.mkdirSync(targetDir, { recursive: true });
  const commands: [string, string[]][] = process.platform === "win32"
    ? [
        ["tar", ["-xf", archivePath, "-C", targetDir]],
        ["powershell", ["-NoProfile", "-Command", `Expand-Archive -LiteralPath '${archivePath.replaceAll("'", "''")}' -DestinationPath '${targetDir.replaceAll("'", "''")}' -Force`]],
      ]
    : [
        ["unzip", ["-oq", archivePath, "-d", targetDir]],
        ["tar", ["-xf", archivePath, "-C", targetDir]],
      ];
  let lastError = "no extractor succeeded";
  for (const [cmd, args] of commands) {
    const res = spawnSync(cmd, args, { encoding: "utf8" });
    if (!res.error && res.status === 0) return;
    lastError = res.error?.message ?? (res.stderr || `exit code ${res.status}`);
  }
  throw new Error(`failed to extract ${archivePath}: ${lastError}`);
}

function readPackManifest(packRoot: string): BundledAnalyzer[] {
  const pkgPath = path.join(packRoot, "package.json");
  if (!fs.existsSync(pkgPath)) return [];
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { iris?: { analyzers?: Omit<BundledAnalyzer, "folder">[] } };
    const entries = pkg.iris?.analyzers;
    if (!Array.isArray(entries)) return [];
    const folder = path.join(packRoot, "bundle");
    return entries.map((a) => ({ ...a, folder }));
  } catch {
    return [];
  }
}

/** Loads analyzer registry entries from a directory containing analyzers.json, unpacked packs, or .vsix files. */
export function loadAnalyzersFromDir(dir: string): BundledAnalyzer[] {
  if (!dir || !fs.existsSync(dir)) return [];
  const result: BundledAnalyzer[] = [];
  const seen = new Set<string>();
  const add = (entry: BundledAnalyzer) => {
    if (seen.has(entry.language)) return;
    seen.add(entry.language);
    result.push(entry);
  };

  // 1. Direct analyzers.json (e.g. extension/bundle/analyzers.json)
  const direct = path.join(dir, "analyzers.json");
  if (fs.existsSync(direct)) {
    try {
      const reg = JSON.parse(fs.readFileSync(direct, "utf8")) as { analyzers?: Omit<BundledAnalyzer, "folder">[] };
      for (const a of reg.analyzers ?? []) add({ ...a, folder: dir });
    } catch {
      // ignore invalid registry
    }
  }

  // 2. Direct package.json with iris.analyzers
  for (const a of readPackManifest(dir)) add(a);

  // 3. Subdirectories (unpacked VSIX packs: <subpack>/extension/package.json or <subpack>/package.json)
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  } catch {
    return result;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === ".extracted") continue;
      for (const a of readPackManifest(path.join(full, "extension"))) add(a);
      for (const a of readPackManifest(full)) add(a);
    } else if (entry.isFile() && entry.name.endsWith(".vsix")) {
      const target = path.join(dir, ".extracted", entry.name.replace(/\.vsix$/i, ""));
      if (!fs.existsSync(path.join(target, "extension", "package.json"))) {
        try {
          extractZip(full, target);
        } catch {
          continue;
        }
      }
      for (const a of readPackManifest(path.join(target, "extension"))) add(a);
    }
  }
  return result;
}

function programIn(folder: string, home: string, platform: string = process.platform): string {
  const separator = platform === "win32" ? "\\" : "/";
  const base = folder.replace(/[\\/]+$/, "");
  return base + separator + home.split("/").join(separator) + (platform === "win32" ? ".exe" : "");
}

function usable(program: string, args: string[]): boolean {
  const res = spawnSync(program, args, { encoding: "utf8", timeout: 15_000 });
  return !res.error && res.status === 0;
}

/** Resolves an analyzer's runtime requirement from environment variables and PATH (without VS Code). */
export function resolveRuntime(requirement: RuntimeRequirement, bundleDir: string): string | undefined {
  const check = (requirement.check ?? []).map((part) => part.replaceAll("${bundle}", bundleDir));
  if (requirement.home) {
    for (const envName of requirement.environment ?? []) {
      const home = process.env[envName];
      if (!home?.trim()) continue;
      const candidate = programIn(home.trim(), requirement.home);
      if (usable(candidate, check)) return candidate;
    }
  }
  for (const program of requirement.path ?? []) {
    if (usable(program, check)) return program;
  }
  return undefined;
}

export function materializeCommand(analyzer: BundledAnalyzer, runtimePath?: string): string[] {
  return analyzer.command.map((part) => {
    let value = part.replaceAll("${bundle}", analyzer.folder).replaceAll("${node}", process.execPath);
    if (runtimePath) value = value.replaceAll("${runtime}", runtimePath);
    return value;
  });
}

export interface DownloadOptions {
  repo?: string;
  release?: string;
  cacheDir?: string;
  token?: string;
  fetchImpl?: typeof fetch;
}

const ManifestNames = new Set([
  "sha256sums",
  "sha256sums.txt",
  "checksums.txt",
  "checksums.sha256",
]);

/** Parses a SHA256SUMS-style manifest (`<64-hex>  <filename>` or `<64-hex> *<filename>`). */
export function parseSha256Sums(text: string): Map<string, string> {
  const sums = new Map<string, string>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line);
    if (!match) continue;
    const hash = match[1].toLowerCase();
    const rawName = match[2].trim().replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
    if (!rawName) continue;
    sums.set(rawName, hash);
    const base = path.posix.basename(rawName);
    if (base && !sums.has(base)) sums.set(base, hash);
  }
  return sums;
}

/** Verifies that `buffer` matches the expected SHA-256 hex digest for `assetName`. */
export function verifySha256(buffer: Buffer, expectedHex: string, assetName: string): void {
  const expected = expectedHex.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(expected)) {
    throw new Error(`Invalid SHA-256 checksum for ${assetName}: ${expectedHex}`);
  }
  const actual = createHash("sha256").update(buffer).digest("hex");
  if (actual !== expected) {
    throw new Error(`SHA-256 mismatch for ${assetName}: expected ${expected}, got ${actual}`);
  }
}

/** Downloads and extracts missing language packs (.vsix) from GitHub Releases into cacheDir. */
export async function downloadPacks(packNames: string[], options: DownloadOptions = {}): Promise<string> {
  const repo = options.repo || process.env.IRIS_RELEASES_REPO || process.env.IRIS_RELEASE_REPO || DefaultRepo;
  const release = options.release || "latest";
  const cacheDir = options.cacheDir || process.env.IRIS_CACHE_DIR || path.join(os.homedir(), ".iris", "packs", release);
  const fetchFn = options.fetchImpl ?? fetch;
  fs.mkdirSync(cacheDir, { recursive: true });

  const missing = packNames.filter((name) => !fs.existsSync(path.join(cacheDir, name, "extension", "package.json")));
  if (!missing.length) return cacheDir;

  const endpoint = release === "latest"
    ? `https://api.github.com/repos/${repo}/releases/latest`
    : `https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(release)}`;
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "iris-ci",
  };
  const token = options.token || process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (token) headers.Authorization = `Bearer ${token}`;

  const response = await fetchFn(endpoint, { headers });
  if (!response.ok) {
    throw new Error(`GitHub release lookup failed (${response.status} ${response.statusText}) at ${endpoint}`);
  }
  const data = (await response.json()) as { assets?: { name: string; browser_download_url: string }[] };
  const assets = data.assets ?? [];
  const target = currentTarget();
  const downloadHeaders: Record<string, string> = token
    ? { Authorization: `Bearer ${token}`, "User-Agent": "iris-ci" }
    : { "User-Agent": "iris-ci" };
  const manifestAsset = assets.find((a) => ManifestNames.has(a.name.toLowerCase()));
  let manifestSums: Map<string, string> | undefined;

  for (const packName of missing) {
    const asset =
      assets.find((a) => a.name.startsWith(`${packName}-${target}-`) && a.name.endsWith(".vsix")) ??
      assets.find((a) => {
        if (!a.name.startsWith(`${packName}-`) || !a.name.endsWith(".vsix")) return false;
        const suffix = a.name.slice(`${packName}-`.length);
        return !/^(win32|linux|darwin|alpine)-/.test(suffix);
      });
    if (!asset) continue;

    if (!manifestSums && manifestAsset) {
      const manifestRes = await fetchFn(manifestAsset.browser_download_url, { headers: downloadHeaders });
      if (!manifestRes.ok) throw new Error(`Failed to download ${manifestAsset.name} (${manifestRes.status})`);
      manifestSums = parseSha256Sums(await manifestRes.text());
    }

    let expectedSha = manifestSums?.get(asset.name) ?? manifestSums?.get(path.posix.basename(asset.name));
    if (!expectedSha) {
      const sidecar = assets.find((a) => a.name.toLowerCase() === `${asset.name.toLowerCase()}.sha256`);
      if (sidecar) {
        const sidecarRes = await fetchFn(sidecar.browser_download_url, { headers: downloadHeaders });
        if (!sidecarRes.ok) throw new Error(`Failed to download ${sidecar.name} (${sidecarRes.status})`);
        const sidecarText = await sidecarRes.text();
        const sidecarSums = parseSha256Sums(sidecarText);
        expectedSha = sidecarSums.get(asset.name) ?? sidecarSums.get(path.posix.basename(asset.name));
        if (!expectedSha) {
          const bare = /^([0-9a-fA-F]{64})$/.exec(sidecarText.trim());
          if (bare) expectedSha = bare[1].toLowerCase();
        }
      }
    }

    const vsixPath = path.join(cacheDir, asset.name);
    const dl = await fetchFn(asset.browser_download_url, { headers: downloadHeaders });
    if (!dl.ok) throw new Error(`Failed to download ${asset.name} (${dl.status})`);
    const buffer = Buffer.from(await dl.arrayBuffer());
    if (expectedSha) verifySha256(buffer, expectedSha, asset.name);
    fs.writeFileSync(vsixPath, buffer);
    const extractTo = path.join(cacheDir, packName);
    extractZip(vsixPath, extractTo);
    fs.rmSync(vsixPath, { force: true });
  }
  return cacheDir;
}

export interface DiscoverOptions {
  root: string;
  exclude?: string[];
  analyzersDirs?: string[];
  download?: boolean;
  release?: string;
  cacheDir?: string;
  token?: string;
}

export interface DiscoverResult {
  analyzers: AnalyzerEntry[];
  skipped: SkippedAnalyzer[];
  detectedLanguages: string[];
}

/**
 * Discovers which languages exist in `root`, resolves their bundled/pack analyzers (downloading missing packs if
 * requested), checks required runtimes, and returns ready-to-run AnalyzerEntry definitions.
 */
export async function discoverAnalyzers(options: DiscoverOptions): Promise<DiscoverResult> {
  const root = path.resolve(options.root);
  const projectFiles = walkProjectFiles(root, options.exclude);
  const packs = knownPacks();

  const searchDirs: string[] = [];
  for (const d of options.analyzersDirs ?? []) if (d && fs.existsSync(d)) searchDirs.push(path.resolve(d));
  if (process.env.IRIS_ANALYZERS_DIR && fs.existsSync(process.env.IRIS_ANALYZERS_DIR)) {
    searchDirs.push(path.resolve(process.env.IRIS_ANALYZERS_DIR));
  }
  // Dev fallback: sibling extension/bundle or extension/dist when running from the Iris repo itself.
  for (const sibling of [path.resolve(packageRoot, "../extension/bundle"), path.resolve(packageRoot, "../extension/packs")]) {
    if (fs.existsSync(sibling)) searchDirs.push(sibling);
  }
  const defaultCache = options.cacheDir || process.env.IRIS_CACHE_DIR || path.join(os.homedir(), ".iris", "packs", options.release || "latest");
  if (fs.existsSync(defaultCache)) searchDirs.push(defaultCache);

  const loadAll = (dirs: string[]): Map<string, BundledAnalyzer> => {
    const map = new Map<string, BundledAnalyzer>();
    for (const dir of dirs) {
      for (const a of loadAnalyzersFromDir(dir)) {
        if (!map.has(a.language)) map.set(a.language, a);
      }
    }
    return map;
  };

  let registry = loadAll(searchDirs);

  // Determine which known packs match files in this project.
  const matchedPacks = packs.filter((p) => p.analyzers.some((a) => hasMatchingFiles(projectFiles, a.files)));
  const neededPackNames = matchedPacks
    .filter((p) => p.analyzers.some((a) => hasMatchingFiles(projectFiles, a.files) && !registry.has(a.language)))
    .map((p) => p.name);

  if (options.download && neededPackNames.length) {
    const downloadedDir = await downloadPacks(neededPackNames, {
      release: options.release,
      cacheDir: options.cacheDir,
      token: options.token,
    });
    if (!searchDirs.includes(downloadedDir)) searchDirs.push(downloadedDir);
    registry = loadAll(searchDirs);
  }

  const detectedLanguages: string[] = [];
  const analyzers: AnalyzerEntry[] = [];
  const skipped: SkippedAnalyzer[] = [];

  // Match against every analyzer available in registry (including custom analyzers in analyzers.json not listed in packs.json).
  const candidateLanguages = new Map<string, string[]>();
  for (const p of packs) {
    for (const a of p.analyzers) candidateLanguages.set(a.language, a.files);
  }
  for (const [lang, a] of registry) {
    if (!candidateLanguages.has(lang)) candidateLanguages.set(lang, a.files);
  }

  for (const [language, patterns] of [...candidateLanguages.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (!hasMatchingFiles(projectFiles, patterns)) continue;
    detectedLanguages.push(language);
    const bundled = registry.get(language);
    if (!bundled) {
      skipped.push({ language, reason: "analyzer pack not installed (pass --download-packs or --analyzers-dir)" });
      continue;
    }
    let runtimePath: string | undefined;
    if (bundled.runtime) {
      runtimePath = resolveRuntime(bundled.runtime, bundled.folder);
      if (!runtimePath) {
        skipped.push({ language, reason: `runtime not found: ${bundled.runtime.name}` });
        continue;
      }
    }
    analyzers.push({
      language,
      command: materializeCommand(bundled, runtimePath),
      cwd: root,
    });
  }

  return { analyzers, skipped, detectedLanguages };
}
