import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  BUILT_IN_IGNORED_DIRS,
  createProjectIgnoreMatcher,
  filterIrisFactsByIgnore,
  globToRegExp,
  safeAnalyzerExcludeGlobs,
  type GitignoreRule,
} from "./ignore.ts";
import type { IrisFacts } from "../domain/irisFacts.ts";
import type {
  AdapterFailure,
  AdapterOptions,
  AdapterResult,
  AdapterRun,
  LanguageAdapter,
  SkippedLanguage,
} from "./types.ts";

export { globToRegExp };

export interface KnownPack {
  name: string;
  analyzers: { language: string; files: string[] }[];
}

export interface RuntimeRequirement {
  name: string;
  environment?: string[];
  home?: string;
  path?: string[];
  check?: string[];
}

export interface BundledAnalyzer {
  language: string;
  command: string[];
  files: string[];
  folder: string;
  runtime?: RuntimeRequirement;
  cwd?: string;
  env?: Record<string, string>;
  timeoutSeconds?: number;
}

export const DEFAULT_IGNORED_DIRS: ReadonlySet<string> = BUILT_IN_IGNORED_DIRS;

const CHECKSUM_MANIFEST_NAMES: ReadonlySet<string> = new Set([
  "sha256sums",
  "sha256sums.txt",
  "checksums.txt",
  "checksums.sha256",
]);

const DEFAULT_REPO = "HonestArchitector/Iris";
const DEFAULT_MAX_CONCURRENCY = 4;
const MANIFEST_TIMEOUT_MS = 15_000;

export interface AnalyzerManifestInfo {
  incremental: boolean;
  files?: string[];
}

interface SpawnAsyncResult {
  code: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

function ordinal(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeRelative(filePath: string): string {
  return filePath.replaceAll("\\", "/").replace(/^\.\//, "");
}

function spawnAsync(
  command: string,
  args: readonly string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv; timeoutMs: number },
): Promise<SpawnAsyncResult> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: SpawnAsyncResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const mergedEnv: NodeJS.ProcessEnv = { ...process.env, ...options.env };
    if (process.env.NODE_OPTIONS && options.env?.NODE_OPTIONS) {
      mergedEnv.NODE_OPTIONS = process.env.NODE_OPTIONS.includes("--max-old-space-size")
        ? process.env.NODE_OPTIONS
        : `${process.env.NODE_OPTIONS} ${options.env.NODE_OPTIONS}`;
    }

    let child;
    try {
      child = spawn(command, args, {
        cwd: options.cwd,
        env: mergedEnv,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      finish({ code: null, stdout: "", stderr: "", error: err instanceof Error ? err : new Error(String(err)) });
      return;
    }

    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // ignore kill errors
      }
      finish({ code: null, stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8"), error: new Error(`timed out after ${options.timeoutMs}ms`) });
    }, options.timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", (err) => {
      finish({ code: null, stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8"), error: err });
    });
    child.on("close", (code) => {
      finish({ code, stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8") });
    });
  });
}

/**
 * Deterministic analyzer cache directory kept outside the analyzed repository (D-071, D-084).
 */
export function defaultAnalyzerCacheDir(root: string, baseCacheDir?: string): string {
  const hash = createHash("sha256").update(path.resolve(root)).digest("hex").slice(0, 16);
  if (baseCacheDir) {
    const resolvedBase = path.resolve(baseCacheDir);
    const parent = path.basename(resolvedBase) === "packs" ? path.dirname(resolvedBase) : resolvedBase;
    return path.join(parent, "analyzer-cache", hash);
  }
  const packsDir = defaultCacheDir();
  return path.join(path.dirname(packsDir), "analyzer-cache", hash);
}

/**
 * Formats `--changed` as an inline comma-separated list when short, or `@<file>` inside cacheDir.
 */
export function changedArgument(cacheDir: string, language: string, files: readonly string[]): string {
  const sorted = [...new Set(files.map(normalizeRelative))].filter(Boolean).sort(ordinal);
  const inline = sorted.join(",");
  if (sorted.length <= 20 && inline.length <= 1024 && !sorted.some((f) => f.includes(",") || f.startsWith("@"))) {
    return inline;
  }
  const dir = path.join(cacheDir, "changed");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${language.replace(/[^a-zA-Z0-9._-]+/g, "_")}.txt`);
  fs.writeFileSync(file, sorted.join("\n") + "\n", "utf8");
  return `@${file}`;
}

function resolvePackageRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [path.resolve(here, "../.."), path.resolve(here, "../../..")];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "packs.json"))) return dir;
  }
  return path.resolve(here, "../..");
}

export function loadKnownPacks(): KnownPack[] {
  const file = path.join(resolvePackageRoot(), "packs.json");
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as KnownPack[]) : [];
}

export function defaultCacheDir(): string {
  if (process.platform === "win32") {
    const base = process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local");
    return path.join(base, "iris", "packs");
  }
  const base = process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), ".cache");
  return path.join(base, "iris", "packs");
}

export function currentTarget(platform: string = process.platform, arch: string = process.arch): string {
  if (platform === "linux" && arch === "x64" && fs.existsSync("/etc/alpine-release")) return "alpine-x64";
  return `${platform}-${arch}`;
}

export function walkProjectFiles(root: string, extraExclude: string[] = []): string[] {
  const matcher = createProjectIgnoreMatcher(root, extraExclude);
  const files: string[] = [];
  const visit = (dir: string, rel: string, activeRules: readonly GitignoreRule[]) => {
    const localRules = rel ? matcher.loadDirGitignore(dir, rel) : [];
    const nextRules = localRules.length > 0 ? [...activeRules, ...localRules] : activeRules;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (BUILT_IN_IGNORED_DIRS.has(entry.name)) continue;
        const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
        if (!matcher.canRecurseDir(nextRel, nextRules)) continue;
        visit(path.join(dir, entry.name), nextRel, nextRules);
      } else if (entry.isFile()) {
        const fileRel = rel ? `${rel}/${entry.name}` : entry.name;
        if (matcher.isIgnored(fileRel, false)) continue;
        files.push(fileRel);
      }
    }
  };
  const rootRules = matcher.loadDirGitignore(root, "");
  visit(root, "", rootRules);
  return files;
}

export function hasMatchingFiles(files: readonly string[], patterns: readonly string[]): boolean {
  const regexes = patterns.map(globToRegExp);
  return files.some((f) => regexes.some((r) => r.test(f)));
}

function extractZip(archivePath: string, targetDir: string): void {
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
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
      iris?: { analyzers?: Omit<BundledAnalyzer, "folder">[] };
    };
    const entries = pkg.iris?.analyzers;
    if (!Array.isArray(entries)) return [];
    const folder = path.join(packRoot, "bundle");
    return entries.map((a) => ({ ...a, folder }));
  } catch {
    return [];
  }
}

function readAnalyzersJson(filePath: string, folder: string): BundledAnalyzer[] {
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as
      | Omit<BundledAnalyzer, "folder">[]
      | { analyzers?: Omit<BundledAnalyzer, "folder">[] };
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.analyzers) ? raw.analyzers : [];
    return list.map((a) => ({ ...a, folder }));
  } catch {
    return [];
  }
}

export function loadAnalyzersFromDir(dir: string): BundledAnalyzer[] {
  if (!dir || !fs.existsSync(dir)) return [];
  const result: BundledAnalyzer[] = [];
  const seen = new Set<string>();
  const add = (entry: BundledAnalyzer) => {
    if (seen.has(entry.language)) return;
    seen.add(entry.language);
    result.push(entry);
  };

  for (const a of readAnalyzersJson(path.join(dir, "analyzers.json"), dir)) add(a);

  for (const a of readPackManifest(dir)) add(a);
  for (const a of readPackManifest(path.join(dir, "extension"))) add(a);

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return result;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      for (const a of readPackManifest(full)) add(a);
      for (const a of readPackManifest(path.join(full, "extension"))) add(a);
      for (const a of readAnalyzersJson(path.join(full, "analyzers.json"), full)) add(a);
    } else if (entry.isFile() && entry.name.endsWith(".vsix")) {
      const unpacked = path.join(defaultCacheDir(), "unpacked", path.basename(entry.name, ".vsix"));
      if (!fs.existsSync(path.join(unpacked, "extension", "package.json"))) {
        try {
          extractZip(full, unpacked);
        } catch {
          continue;
        }
      }
      for (const a of readPackManifest(path.join(unpacked, "extension"))) add(a);
    }
  }
  return result;
}

/**
 * Parses a `sha256sum`-compatible manifest (`<64-hex>  <filename>` or `<64-hex> *<filename>`).
 * Keys are normalized with forward slashes and no leading `./`; basenames are added if absent.
 */
export function parseSha256Sums(text: string): Map<string, string> {
  const sums = new Map<string, string>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^([a-fA-F0-9]{64})\s+\*?(.+)$/.exec(line);
    if (!match) continue;
    const hex = match[1].toLowerCase();
    const name = normalizeRelative(match[2].trim());
    if (!name) continue;
    sums.set(name, hex);
    const base = path.posix.basename(name);
    if (base && !sums.has(base)) sums.set(base, hex);
  }
  return sums;
}

/** Verifies the SHA-256 digest of a downloaded asset buffer against an expected hex digest. */
export function verifySha256(buffer: Buffer, expectedHex: string, assetName: string): void {
  const expected = expectedHex.trim().toLowerCase();
  const actual = createHash("sha256").update(buffer).digest("hex");
  if (actual !== expected) {
    throw new Error(`SHA-256 mismatch for ${assetName}: expected ${expected}, got ${actual}`);
  }
}

export async function downloadPack(
  packName: string,
  cacheDir: string,
  release: string = "latest",
  fetchImpl: typeof fetch = fetch,
): Promise<BundledAnalyzer[]> {
  const target = currentTarget();
  const repo = process.env.IRIS_RELEASES_REPO ?? DEFAULT_REPO;
  const apiUrl = release === "latest"
    ? `https://api.github.com/repos/${repo}/releases/latest`
    : `https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(release)}`;

  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "iris-sdk",
  };
  const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetchImpl(apiUrl, { headers });
  if (!res.ok) throw new Error(`GitHub release lookup failed (${res.status}) for ${packName}`);
  const data = (await res.json()) as { tag_name?: string; assets?: { name: string; browser_download_url: string }[] };
  const assets = data.assets ?? [];
  const asset =
    assets.find((a) => a.name.startsWith(`${packName}-${target}-`) && a.name.endsWith(".vsix")) ??
    assets.find((a) => a.name.startsWith(`${packName}-`) && a.name.endsWith(".vsix") && !a.name.includes("win32") && !a.name.includes("linux") && !a.name.includes("darwin") && !a.name.includes("alpine"));

  if (!asset) throw new Error(`no release asset found for ${packName} (${target})`);

  const tag = data.tag_name ?? release;
  const unpackDir = path.join(cacheDir, tag, path.basename(asset.name, ".vsix"));
  const extDir = path.join(unpackDir, "extension");
  if (!fs.existsSync(path.join(extDir, "package.json"))) {
    const assetShaName = `${asset.name.toLowerCase()}.sha256`;
    const checksumAsset =
      assets.find((a) => a.name.toLowerCase() === assetShaName) ??
      assets.find((a) => CHECKSUM_MANIFEST_NAMES.has(a.name.toLowerCase()));

    let expectedSha256: string | undefined;
    if (checksumAsset) {
      const csRes = await fetchImpl(checksumAsset.browser_download_url, { headers });
      if (!csRes.ok) throw new Error(`checksum download failed (${csRes.status}) for ${checksumAsset.name}`);
      const csText = await csRes.text();
      const sums = parseSha256Sums(csText);
      const normAsset = normalizeRelative(asset.name);
      expectedSha256 = sums.get(normAsset) ?? sums.get(path.posix.basename(normAsset));
      if (!expectedSha256 && checksumAsset.name.toLowerCase() === assetShaName) {
        const bareMatch = /^([a-fA-F0-9]{64})$/.exec(csText.trim());
        if (bareMatch) expectedSha256 = bareMatch[1].toLowerCase();
      }
    }

    const dl = await fetchImpl(asset.browser_download_url, { headers });
    if (!dl.ok) throw new Error(`download failed (${dl.status}) for ${asset.name}`);
    const buffer = Buffer.from(await dl.arrayBuffer());
    if (expectedSha256) {
      verifySha256(buffer, expectedSha256, asset.name);
    }

    fs.mkdirSync(unpackDir, { recursive: true });
    const vsixPath = path.join(unpackDir, asset.name);
    fs.writeFileSync(vsixPath, buffer);
    try {
      extractZip(vsixPath, unpackDir);
    } finally {
      fs.rmSync(vsixPath, { force: true });
    }
  }
  return readPackManifest(extDir);
}

async function resolveRuntimeAsync(req?: RuntimeRequirement, folder?: string): Promise<string> {
  if (!req) return "dotnet";
  for (const envName of req.environment ?? []) {
    const base = process.env[envName];
    if (base && req.home) {
      const candidate = path.join(base, req.home);
      if (fs.existsSync(candidate) || fs.existsSync(`${candidate}.exe`)) return candidate;
    }
  }
  const candidates = req.path?.length ? req.path : req.name.toLowerCase().includes(".net") ? ["dotnet"] : [];
  for (const bin of candidates) {
    const checkArgs = (req.check ?? ["--version"]).map((p) => (folder ? p.replaceAll("${bundle}", folder) : p));
    const probe = await spawnAsync(bin, checkArgs, { cwd: folder ?? process.cwd(), timeoutMs: 10_000 });
    if (!probe.error && probe.code === 0) return bin;
  }
  return candidates[0] ?? "dotnet";
}

async function resolveCommandAsync(entry: BundledAnalyzer): Promise<string[]> {
  const runtimeBin = entry.command.some((p) => p.includes("${runtime}"))
    ? await resolveRuntimeAsync(entry.runtime, entry.folder)
    : "";
  return entry.command.map((part, idx) => {
    let resolved = part
      .replaceAll("${bundle}", entry.folder)
      .replaceAll("${node}", process.execPath)
      .replaceAll("${runtime}", runtimeBin);
    if (idx === 0 && (resolved.startsWith("./") || resolved.startsWith("../"))) {
      const candidate = path.resolve(entry.folder, resolved);
      if (fs.existsSync(candidate)) resolved = candidate;
    }
    return resolved;
  });
}

function readWorkspaceAnalyzers(configPath: string): BundledAnalyzer[] {
  if (!fs.existsSync(configPath)) return [];
  const raw = JSON.parse(fs.readFileSync(configPath, "utf8")) as {
    analyzers?: { language: string; command: string[]; cwd?: string; env?: Record<string, string>; timeoutSeconds?: number }[];
  };
  if (!Array.isArray(raw.analyzers)) return [];
  const folder = path.dirname(path.resolve(configPath));
  return raw.analyzers.map((a) => ({
    language: a.language,
    command: a.command,
    files: [],
    folder,
    cwd: a.cwd,
    env: a.env,
    timeoutSeconds: a.timeoutSeconds,
  }));
}

function writeMergedExcludeConfig(
  resolvedRoot: string,
  safeGlobs: readonly string[],
  options: AdapterOptions,
  entry: BundledAnalyzer,
): string {
  const wsConfigPath = options.workspaceConfig ? path.resolve(options.workspaceConfig) : undefined;
  const hasWsConfig = Boolean(wsConfigPath && fs.existsSync(wsConfigPath));
  let baseObj: Record<string, unknown> = {};
  if (hasWsConfig && wsConfigPath) {
    const parsed: unknown = JSON.parse(fs.readFileSync(wsConfigPath, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      baseObj = parsed as Record<string, unknown>;
    }
  }

  const existingAnalyzers = Array.isArray(baseObj.analyzers)
    ? (baseObj.analyzers as Record<string, unknown>[])
    : [];

  let matched = false;
  const mergedAnalyzers = existingAnalyzers.map((item) => {
    if (item && typeof item === "object" && item.language === entry.language) {
      matched = true;
      const prevExclude = Array.isArray(item.exclude)
        ? item.exclude.filter((x): x is string => typeof x === "string")
        : [];
      const exclude = [...new Set([...prevExclude, ...safeGlobs])].sort(ordinal);
      return { ...item, exclude };
    }
    return item;
  });

  if (!matched) {
    mergedAnalyzers.push({
      language: entry.language,
      command: [...entry.command],
      exclude: [...safeGlobs],
    });
  }

  const mergedConfig: Record<string, unknown> = {
    ...baseObj,
    schemaVersion: typeof baseObj.schemaVersion === "string" ? baseObj.schemaVersion : "1.0.0",
    analyzers: mergedAnalyzers,
  };

  const hash = createHash("sha256")
    .update(resolvedRoot + JSON.stringify(safeGlobs) + (options.workspaceConfig ?? ""))
    .digest("hex")
    .slice(0, 16);
  const safeLang = entry.language.replace(/[^a-zA-Z0-9._-]+/g, "_");
  const configDir = options.incrementalCacheDir
    ? path.join(path.resolve(options.incrementalCacheDir), "configs")
    : path.join(os.tmpdir(), "iris-sdk-configs");
  const configPath = path.join(configDir, `iris-${hash}-${safeLang}.json`);
  const serialized = JSON.stringify(mergedConfig, null, 2) + "\n";

  let shouldWrite = true;
  try {
    if (fs.existsSync(configPath) && fs.readFileSync(configPath, "utf8") === serialized) {
      shouldWrite = false;
    }
  } catch {
    shouldWrite = true;
  }

  if (shouldWrite) {
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(configPath, serialized, "utf8");
  }

  return configPath;
}

/**
 * Runs Iris native language analyzers asynchronously with bounded parallelism
 * and optional D-071 incremental caching (`--cache` / `--changed`).
 */
export class NativeIrisAdapter implements LanguageAdapter {
  readonly name = "iris-native";
  private readonly manifestCache = new Map<string, AnalyzerManifestInfo>();
  private readonly manifestFilesByLanguage = new Map<string, string[]>();
  private readonly resolvedAnalyzersCache = new Map<
    string,
    { entries: BundledAnalyzer[]; skipped: SkippedLanguage[] }
  >();

  clearManifestCache(): void {
    this.manifestCache.clear();
    this.manifestFilesByLanguage.clear();
    this.resolvedAnalyzersCache.clear();
  }

  getCachedManifestFiles(language: string): string[] | undefined {
    return this.manifestFilesByLanguage.get(language);
  }

  private async probeManifest(
    entry: BundledAnalyzer,
    command: readonly string[],
    cwd: string,
  ): Promise<AnalyzerManifestInfo> {
    const key = JSON.stringify([entry.language, command, cwd]);
    const cached = this.manifestCache.get(key);
    if (cached) return cached;

    const res = await spawnAsync(command[0], [...command.slice(1), "manifest"], {
      cwd,
      env: entry.env,
      timeoutMs: MANIFEST_TIMEOUT_MS,
    });

    let info: AnalyzerManifestInfo = { incremental: false };
    if (!res.error && res.code === 0 && res.stdout.trim()) {
      try {
        const parsed = JSON.parse(res.stdout) as {
          capabilities?: { incremental?: unknown };
          files?: unknown;
        };
        const files = Array.isArray(parsed.files)
          ? parsed.files.filter((f): f is string => typeof f === "string")
          : undefined;
        info = {
          incremental: parsed.capabilities?.incremental === true,
          ...(files && files.length > 0 ? { files } : {}),
        };
        if (info.files) {
          this.manifestFilesByLanguage.set(entry.language, info.files);
        }
      } catch {
        info = { incremental: false };
      }
    }

    this.manifestCache.set(key, info);
    return info;
  }

  async analyze(options: AdapterOptions): Promise<AdapterResult> {
    const resolvedRoot = path.resolve(options.root);
    const runs: AdapterRun[] = [];
    const skipped: SkippedLanguage[] = [];
    const failures: AdapterFailure[] = [];

    if (!fs.existsSync(resolvedRoot)) {
      return { runs, skipped, failures: [{ language: options.language ?? "*", message: `root folder not found: ${options.root}` }] };
    }

    const allowedLanguages = options.languages && options.languages.length > 0
      ? new Set(options.languages)
      : undefined;
    const isWanted = (lang: string): boolean => {
      if (options.language && lang !== options.language) return false;
      if (allowedLanguages && !allowedLanguages.has(lang)) return false;
      return true;
    };

    const resolveCacheKey = JSON.stringify([
      resolvedRoot,
      options.workspaceConfig ?? "",
      options.analyzersDirs ?? [],
      options.exclude ?? [],
      options.cacheDir ?? "",
      options.downloadPacks ?? false,
      options.release ?? "",
    ]);
    const isSubsetRequest = Boolean(options.languages && options.languages.length > 0);
    const cachedResolved = this.resolvedAnalyzersCache.get(resolveCacheKey);

    let resolvedEntries: BundledAnalyzer[];
    if (cachedResolved && isSubsetRequest) {
      resolvedEntries = cachedResolved.entries;
      for (const s of cachedResolved.skipped) {
        if (isWanted(s.language)) skipped.push(s);
      }
    } else {
      resolvedEntries = await this.resolveAnalyzers(resolvedRoot, options, skipped, isWanted);
      if (!isSubsetRequest && !options.language) {
        this.resolvedAnalyzersCache.set(resolveCacheKey, {
          entries: resolvedEntries,
          skipped: [...skipped],
        });
      }
    }

    const candidates = resolvedEntries.filter((entry) => isWanted(entry.language));

    if (candidates.length === 0) {
      skipped.sort((a, b) => ordinal(a.language, b.language));
      return { runs, skipped, failures };
    }

    const safeExcludeGlobs = safeAnalyzerExcludeGlobs(resolvedRoot, options.exclude);
    const concurrency = Math.max(1, Math.min(options.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY, candidates.length));
    let nextIndex = 0;

    const runOne = async (entry: BundledAnalyzer): Promise<void> => {
      const command = await resolveCommandAsync(entry);
      const cwd = entry.cwd ? path.resolve(entry.folder, entry.cwd) : resolvedRoot;
      const configPath = safeExcludeGlobs.length > 0
        ? writeMergedExcludeConfig(resolvedRoot, safeExcludeGlobs, options, entry)
        : options.workspaceConfig && fs.existsSync(options.workspaceConfig)
          ? path.resolve(options.workspaceConfig)
          : undefined;
      const args = [
        ...command.slice(1),
        "analyze",
        "--root",
        resolvedRoot,
        ...(configPath ? ["--config", configPath] : []),
      ];

      let usedIncremental = false;
      if (options.incrementalCacheDir) {
        const manifest = await this.probeManifest(entry, command, cwd);
        if (manifest.incremental) {
          const langCacheDir = path.join(options.incrementalCacheDir, entry.language);
          fs.mkdirSync(langCacheDir, { recursive: true });
          args.push("--cache", langCacheDir);
          usedIncremental = true;

          const changed = options.changedFilesByLanguage?.[entry.language] ?? options.changedFiles;
          if (changed && changed.length > 0) {
            args.push("--changed", changedArgument(options.incrementalCacheDir, entry.language, changed));
          }
        }
      }

      const result = await spawnAsync(command[0], args, {
        cwd,
        env: entry.env,
        timeoutMs: (entry.timeoutSeconds ?? options.timeoutSeconds ?? 300) * 1000,
      });

      if (result.error || (result.code !== 0 && result.code !== 4)) {
        const firstErr = result.stderr.trim().split("\n")[0];
        failures.push({
          language: entry.language,
          message: result.error?.message ?? `exit code ${result.code}${firstErr ? `: ${firstErr}` : ""}`,
        });
        return;
      }

      try {
        const rawFacts = JSON.parse(result.stdout) as IrisFacts;
        const facts = filterIrisFactsByIgnore(rawFacts, resolvedRoot, options.exclude);
        runs.push({
          language: entry.language,
          facts,
          partial: result.code === 4,
          ...(usedIncremental ? { incremental: true } : {}),
        });
      } catch (err) {
        failures.push({
          language: entry.language,
          message: `invalid facts JSON: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    };

    const workers = Array.from({ length: concurrency }, async () => {
      while (true) {
        const idx = nextIndex++;
        if (idx >= candidates.length) break;
        await runOne(candidates[idx]);
      }
    });
    await Promise.all(workers);

    runs.sort((a, b) => ordinal(a.language, b.language));
    skipped.sort((a, b) => ordinal(a.language, b.language));
    failures.sort((a, b) => ordinal(a.language, b.language));

    return { runs, skipped, failures };
  }

  private async resolveAnalyzers(
    resolvedRoot: string,
    options: AdapterOptions,
    skipped: SkippedLanguage[],
    isWanted: (language: string) => boolean,
  ): Promise<BundledAnalyzer[]> {
    // 1. Explicit analyzers[] inside iris.json
    const wsConfig = options.workspaceConfig ?? path.join(resolvedRoot, "iris.json");
    if (fs.existsSync(wsConfig)) {
      const explicit = readWorkspaceAnalyzers(wsConfig);
      if (explicit.length > 0) return explicit;
    }

    // 2. Auto-discover files and match against known packs
    const projectFiles = walkProjectFiles(resolvedRoot, options.exclude ?? []);
    const packs = loadKnownPacks();
    const matchedPacks = packs.filter((pack) =>
      pack.analyzers.some(
        (a) =>
          isWanted(a.language) &&
          hasMatchingFiles(projectFiles, a.files),
      ),
    );

    if (matchedPacks.length === 0) return [];

    // 3. Search local directories for installed packs/bundles
    const pkgRoot = resolvePackageRoot();
    const cacheDir = options.cacheDir ?? defaultCacheDir();
    const searchDirs = [
      ...(options.analyzersDirs ?? []),
      path.resolve(pkgRoot, "../extension/bundle"),
      path.resolve(pkgRoot, "../extension/dist"),
      cacheDir,
    ];

    const available = new Map<string, BundledAnalyzer>();
    for (const dir of searchDirs) {
      for (const a of loadAnalyzersFromDir(dir)) {
        if (!available.has(a.language)) available.set(a.language, a);
      }
    }

    const selected: BundledAnalyzer[] = [];
    for (const pack of matchedPacks) {
      const neededLanguages = pack.analyzers
        .filter((a) => isWanted(a.language) && hasMatchingFiles(projectFiles, a.files))
        .map((a) => a.language);

      const missing = neededLanguages.filter((lang) => !available.has(lang));
      if (missing.length > 0 && options.downloadPacks) {
        try {
          const downloaded = await downloadPack(pack.name, cacheDir, options.release);
          for (const a of downloaded) available.set(a.language, a);
        } catch (err) {
          for (const lang of missing) {
            skipped.push({
              language: lang,
              reason: `pack download failed: ${err instanceof Error ? err.message : String(err)}`,
            });
          }
        }
      }

      for (const lang of neededLanguages) {
        const entry = available.get(lang);
        if (entry) {
          selected.push(entry);
        } else if (!skipped.some((s) => s.language === lang)) {
          skipped.push({
            language: lang,
            reason: `analyzer pack "${pack.name}" not found locally (pass --analyzers-dir or --download-packs)`,
          });
        }
      }
    }

    return selected;
  }
}
