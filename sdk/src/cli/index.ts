#!/usr/bin/env node
/**
 * Zero-SDK standalone Iris CLI (`iris-cli` / `iris`) for exporting
 * `iris-facts.schema.json` (1.0.0) and publishing architecture snapshots
 * to All In Eye (AINE).
 * Strictly factual: no scores, no pass/fail thresholds (D-021).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  AineClient,
  analyzeService,
  buildAineDeepLinks,
  createMcpServer,
  defaultAnalyzerCacheDir,
  flattenSarif,
  LiveWorkspaceManager,
  loadAineConfig,
  mapIrisToAineFacts,
  resolveServiceTargets,
  validateAineFacts,
  type AineFacts,
  type AnalysisCompleteness,
  type FreshnessInfo,
  type GitRevisionInfo,
  type IrisAineConfig,
  type IrisFacts,
  type McpProfile,
  type RefreshPolicy,
  type RichFinding,
  type WorkspaceMcpRun,
  type WorkspaceMcpSnapshot,
} from "../index.ts";

const USAGE = `Iris (by All In Eye) — Static Architecture CLI
Usage: iris <command> [options]   (alias: iris-cli)

Commands:
  scan [dir]   Analyze a service in zero-SDK mode, write facts.json and/or --upload to All In Eye (AINE)
  export [dir] Analyze a service and write iris-facts.schema.json (1.0.0)
  publish      Analyze (or load --facts) and publish snapshot(s) to All In Eye (AINE)
  snapshot     Record a release-level topology snapshot in All In Eye (AINE) (POST /api/snapshots)
  validate     Validate a facts.json file against iris-facts.schema.json (1.0.0)
  mcp          Start a standalone zero-dependency MCP server over stdio (no VS Code required)

Common options:
  --root <dir>              Service root directory (default: . or positional [dir])
  --config <file>           Path to iris.aine.json
  --workspace-config <file> Path to iris.json (optional)
  --language <lang>         Primary language override (go, csharp, typescript, java, python, ...)
  --analyzers-dir <dir>     Local directory with analyzers.json, unpacked packs, or .vsix files
  --download-packs          Download missing language packs from GitHub Releases
  --release <tag>           GitHub release tag for --download-packs (default: latest)
  --cache-dir <dir>         Cache directory for downloaded packs
  --no-types                Omit types and typeEdges from exported facts.json
  --no-bindings             Disable static resourceBindings source scanner
  --allow-partial           Exit 0 when completeness is partial or incomplete (no failures)
  --json                    Print machine-readable JSON summary (includes completeness)

Exit codes (operational completeness only — findings never change exit code, D-021/D-082):
  0  complete analysis (or partial/incomplete with --allow-partial and no failures)
  1  analyzer execution failure or invalid output
  2  invalid CLI arguments
  3  missing input file or root directory
  4  incomplete or partial analysis (skipped/partial analyzers)

Scan / Export options:
  --out <file>              Output path for facts.json (default for export/scan without --upload: facts.json, or '-' for stdout)
  --upload                  (scan) Upload analyzed snapshot(s) to All In Eye (AINE)

Publish / Upload options:
  --aine-url <url>          All In Eye (AINE) base URL (or AINE_URL)
  --service <id>            Target service ID (or IRIS_SERVICE_ID)
  --version <ver>           Service version / git SHA (default: latest)
  --workspace <ws>          Enterprise workspace ID (or AINE_WORKSPACE)
  --token <token>           Bearer / API token (or AINE_TOKEN)
  --facts <file>            Publish a pre-generated facts.json instead of running analyzers
  --snapshot-release        Also call POST /api/snapshots with { "label": "<version>" }
  --dry-run                 Analyze and validate without sending HTTP requests

Snapshot options:
  --aine-url <url>          All In Eye (AINE) base URL (or AINE_URL)
  --label <version>         Release snapshot label (required)
  --workspace <ws>          Enterprise workspace ID (or AINE_WORKSPACE)
  --token <token>           Bearer / API token (or AINE_TOKEN)

MCP options:
  --facts <file>            Serve a single pre-generated facts.json (1.0.0)
  --snapshot <dir>          Serve all *.facts.json files from a snapshot directory (e.g. .iris)
  --profile <mode>          MCP access profile: facts-readonly | workspace-live
                            (defaults to facts-readonly with --facts/--snapshot, else workspace-live)
  --refresh-policy <mode>   Live refresh policy: lazy | eager | manual
                            (defaults to lazy in workspace-live; disabled in facts-readonly)
  --debounce-ms <ms>        File watcher debounce interval in milliseconds (default: 400)
`;

interface ParsedArgs {
  command?: string;
  positional: string[];
  values: Record<string, string>;
  flags: Set<string>;
}

const VALUE_FLAGS = new Set([
  "root", "out", "config", "workspace-config", "language", "analyzers-dir",
  "release", "cache-dir", "aine-url", "atlas-url", "service", "version", "workspace",
  "token", "facts", "label", "snapshot", "profile", "refresh-policy", "debounce-ms",
]);

const BOOL_FLAGS = new Set([
  "download-packs", "no-types", "no-bindings", "snapshot-release", "dry-run", "json", "help", "upload", "allow-partial",
]);

function parseArgs(argv: string[]): ParsedArgs | undefined {
  const parsed: ParsedArgs = { positional: [], values: {}, flags: new Set() };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      parsed.flags.add("help");
      continue;
    }
    if (!arg.startsWith("--")) {
      if (!parsed.command) parsed.command = arg;
      else parsed.positional.push(arg);
      continue;
    }
    const name = arg.slice(2);
    if (BOOL_FLAGS.has(name)) {
      parsed.flags.add(name);
      continue;
    }
    if (VALUE_FLAGS.has(name)) {
      const value = argv[++i];
      if (value === undefined) return undefined;
      parsed.values[name] = value;
      continue;
    }
    return undefined;
  }
  return parsed;
}

class DeprecationReporter {
  private readonly warned = new Set<string>();

  warnOnce(key: string, message: string): void {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    console.error(`warning: ${message}`);
  }
}

interface AineConnection {
  aineUrl?: string;
  workspace?: string;
  token?: string;
}

function resolveAineConnection(
  args: ParsedArgs,
  config: IrisAineConfig,
  deprecations: DeprecationReporter,
): AineConnection {
  const aineUrl = args.values["aine-url"] ?? process.env.AINE_URL ?? config.aineUrl;
  const workspace = args.values.workspace ?? process.env.AINE_WORKSPACE ?? config.workspace;
  const token = args.values.token ?? process.env.AINE_TOKEN ?? config.token;

  return { aineUrl, workspace, token };
}

function loadConfigWithWarning(configPath: string | undefined, _deprecations: DeprecationReporter) {
  return loadAineConfig(configPath);
}

function writeFactsOutput(outPath: string, facts: AineFacts, language: string, silent: boolean): void {
  const json = JSON.stringify(facts, null, 2) + "\n";
  if (outPath === "-") {
    process.stdout.write(json);
    return;
  }
  const resolvedOut = path.resolve(outPath);
  fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
  fs.writeFileSync(resolvedOut, json, "utf8");
  if (!silent) {
    console.log(
      `exported ${outPath} (${language}: ${facts.modules.length} modules, ` +
      `${facts.edges?.length ?? 0} edges, ${facts.types?.length ?? 0} types, ` +
      `${facts.resourceBindings?.length ?? 0} bindings)`,
    );
  }
}

/** Emits completeness warnings/errors to stderr and returns the operational exit code (D-082). */
function reportCompleteness(completeness: AnalysisCompleteness, allowPartial: boolean): number {
  if (completeness.partialLanguages.length > 0) {
    console.error(`warning: partial analysis for ${completeness.partialLanguages.join(", ")} (some files could not be parsed)`);
  }
  for (const s of completeness.skipped) {
    console.error(`warning: skipped ${s.language}: ${s.reason}`);
  }
  for (const f of completeness.failures) {
    console.error(`error: ${f.language}: ${f.message}`);
  }
  if (completeness.failures.length > 0) return 1;
  if (!allowPartial && completeness.status !== "complete") return 4;
  return 0;
}

function mergeExitCode(current: number, next: number): number {
  if (current === 1 || next === 1) return 1;
  if (current === 4 || next === 4) return 4;
  return 0;
}

async function runExport(args: ParsedArgs, deprecations: DeprecationReporter): Promise<number> {
  const { config, baseDir } = loadConfigWithWarning(args.values.config, deprecations);
  const rootOverride = args.values.root ?? args.positional[0];
  const targets = resolveServiceTargets(config, baseDir, {
    root: rootOverride,
    serviceId: args.values.service,
    language: args.values.language,
    includeTypes: args.flags.has("no-types") ? false : undefined,
    scanBindings: args.flags.has("no-bindings") ? false : undefined,
    workspaceConfig: args.values["workspace-config"],
  });

  const analyzersDir = args.values["analyzers-dir"] ?? config.analyzersDir;
  const downloadPacks = args.flags.has("download-packs") || config.downloadPacks === true;
  const release = args.values.release ?? config.release;
  const cacheDir = args.values["cache-dir"] ?? config.cacheDir;
  const asJson = args.flags.has("json");
  const allowPartial = args.flags.has("allow-partial");

  const target = targets[0];
  const result = await analyzeService({
    root: target.root,
    language: target.language,
    workspaceConfig: target.workspaceConfig,
    exclude: target.exclude,
    analyzersDirs: analyzersDir ? [analyzersDir] : [],
    downloadPacks,
    release,
    cacheDir,
    includeTypes: target.includeTypes,
    scanBindings: target.scanBindings,
    layerRules: target.layerRules,
    explicitBindings: target.resourceBindings,
  });

  const outPath = args.values.out ?? "facts.json";
  writeFactsOutput(outPath, result.facts, result.language, asJson);
  if (asJson && outPath !== "-") {
    console.log(JSON.stringify({
      out: outPath,
      language: result.language,
      modules: result.facts.modules.length,
      edges: result.facts.edges?.length ?? 0,
      types: result.facts.types?.length ?? 0,
      bindings: result.facts.resourceBindings?.length ?? 0,
      completeness: result.completeness,
    }, null, 2));
  }
  return reportCompleteness(result.completeness, allowPartial);
}

async function runScan(args: ParsedArgs, deprecations: DeprecationReporter): Promise<number> {
  if (!args.flags.has("upload")) {
    return runExport(args, deprecations);
  }

  const { config, baseDir } = loadConfigWithWarning(args.values.config, deprecations);
  const { aineUrl, workspace, token } = resolveAineConnection(args, config, deprecations);
  const version = args.values.version ?? process.env.IRIS_VERSION ?? "latest";
  const dryRun = args.flags.has("dry-run");
  const asJson = args.flags.has("json");
  const allowPartial = args.flags.has("allow-partial");
  const outPath = args.values.out;

  if (!aineUrl) {
    console.error("error: --aine-url (or AINE_URL / aineUrl in iris.aine.json) is required with --upload");
    return 2;
  }

  const rootOverride = args.values.root ?? args.positional[0];
  const targets = resolveServiceTargets(config, baseDir, {
    root: rootOverride,
    serviceId: args.values.service,
    language: args.values.language,
    includeTypes: args.flags.has("no-types") ? false : undefined,
    scanBindings: args.flags.has("no-bindings") ? false : undefined,
    workspaceConfig: args.values["workspace-config"],
  });

  const analyzersDir = args.values["analyzers-dir"] ?? config.analyzersDir;
  const downloadPacks = args.flags.has("download-packs") || config.downloadPacks === true;
  const release = args.values.release ?? config.release;
  const cacheDir = args.values["cache-dir"] ?? config.cacheDir;

  const client = new AineClient({ baseUrl: aineUrl, workspace, token });
  const published: {
    serviceId: string;
    version: string;
    language?: string;
    modules: number;
    bindings: number;
    out?: string;
    architectureUrl: string;
    focusUrl: string;
    dryRun: boolean;
    completeness: AnalysisCompleteness;
  }[] = [];
  let exitCode = 0;

  for (let i = 0; i < targets.length; i++) {
    const target = targets[i];
    const result = await analyzeService({
      root: target.root,
      language: target.language,
      workspaceConfig: target.workspaceConfig,
      exclude: target.exclude,
      analyzersDirs: analyzersDir ? [analyzersDir] : [],
      downloadPacks,
      release,
      cacheDir,
      includeTypes: target.includeTypes,
      scanBindings: target.scanBindings,
      layerRules: target.layerRules,
      explicitBindings: target.resourceBindings,
    });
    exitCode = mergeExitCode(exitCode, reportCompleteness(result.completeness, allowPartial));

    let writtenOut: string | undefined;
    if (outPath && outPath !== "-") {
      writtenOut = targets.length === 1
        ? outPath
        : path.join(path.dirname(outPath), `${target.id.replace(/[^a-zA-Z0-9._-]+/g, "_")}-${path.basename(outPath)}`);
      writeFactsOutput(writtenOut, result.facts, result.language, asJson);
    }

    if (!dryRun) {
      await client.publishServiceSnapshot(target.id, {
        version,
        language: result.language,
        facts: result.facts,
      });
    }

    const links = buildAineDeepLinks(aineUrl, target.id, workspace);
    published.push({
      serviceId: target.id,
      version,
      language: result.language,
      modules: result.facts.modules.length,
      bindings: result.facts.resourceBindings?.length ?? 0,
      ...(writtenOut ? { out: writtenOut } : {}),
      architectureUrl: links.architectureUrl,
      focusUrl: links.focusUrl,
      dryRun,
      completeness: result.completeness,
    });
  }

  let releaseSnapshot: unknown;
  if (args.flags.has("snapshot-release") && !dryRun) {
    releaseSnapshot = await client.createReleaseSnapshot(version);
  }

  if (asJson) {
    console.log(JSON.stringify({ published, ...(releaseSnapshot ? { releaseSnapshot } : {}) }, null, 2));
  } else {
    for (const item of published) {
      const prefix = item.dryRun ? "[dry-run] " : "";
      console.log(
        `${prefix}published ${item.serviceId} (${item.language ?? "unknown"}, ${item.version}): ` +
        `${item.modules} modules, ${item.bindings} bindings`,
      );
      console.log(`  architecture: ${item.architectureUrl}`);
      console.log(`  focus:        ${item.focusUrl}`);
    }
    if (releaseSnapshot) {
      console.log(`recorded release topology snapshot: ${version}`);
    }
  }
  return exitCode;
}

async function runPublish(args: ParsedArgs, deprecations: DeprecationReporter): Promise<number> {
  const { config, baseDir } = loadConfigWithWarning(args.values.config, deprecations);
  const { aineUrl, workspace, token } = resolveAineConnection(args, config, deprecations);
  const version = args.values.version ?? process.env.IRIS_VERSION ?? "latest";
  const dryRun = args.flags.has("dry-run");
  const asJson = args.flags.has("json");
  const allowPartial = args.flags.has("allow-partial");

  if (!aineUrl) {
    console.error("error: --aine-url (or AINE_URL / aineUrl in iris.aine.json) is required");
    return 2;
  }

  const client = new AineClient({ baseUrl: aineUrl, workspace, token });
  const published: {
    serviceId: string;
    version: string;
    language?: string;
    modules: number;
    bindings: number;
    architectureUrl: string;
    focusUrl: string;
    dryRun: boolean;
    completeness?: AnalysisCompleteness;
  }[] = [];
  let exitCode = 0;

  if (args.values.facts) {
    const factsPath = path.resolve(args.values.facts);
    if (!fs.existsSync(factsPath)) {
      console.error(`error: facts file not found: ${args.values.facts}`);
      return 3;
    }
    const facts = JSON.parse(fs.readFileSync(factsPath, "utf8")) as AineFacts;
    const invalid = validateAineFacts(facts);
    if (invalid) {
      console.error(`error: ${invalid}`);
      return 3;
    }
    const targets = resolveServiceTargets(config, baseDir, { serviceId: args.values.service });
    const serviceId = targets[0].id;
    if (!dryRun) {
      await client.publishServiceSnapshot(serviceId, {
        version,
        language: args.values.language ?? facts.language,
        facts,
      });
    }
    const links = buildAineDeepLinks(aineUrl, serviceId, workspace);
    published.push({
      serviceId,
      version,
      language: args.values.language ?? facts.language,
      modules: facts.modules.length,
      bindings: facts.resourceBindings?.length ?? 0,
      architectureUrl: links.architectureUrl,
      focusUrl: links.focusUrl,
      dryRun,
    });
  } else {
    const targets = resolveServiceTargets(config, baseDir, {
      root: args.values.root ?? args.positional[0],
      serviceId: args.values.service,
      language: args.values.language,
      includeTypes: args.flags.has("no-types") ? false : undefined,
      scanBindings: args.flags.has("no-bindings") ? false : undefined,
      workspaceConfig: args.values["workspace-config"],
    });

    const analyzersDir = args.values["analyzers-dir"] ?? config.analyzersDir;
    const downloadPacks = args.flags.has("download-packs") || config.downloadPacks === true;
    const release = args.values.release ?? config.release;
    const cacheDir = args.values["cache-dir"] ?? config.cacheDir;

    for (const target of targets) {
      const result = await analyzeService({
        root: target.root,
        language: target.language,
        workspaceConfig: target.workspaceConfig,
        exclude: target.exclude,
        analyzersDirs: analyzersDir ? [analyzersDir] : [],
        downloadPacks,
        release,
        cacheDir,
        includeTypes: target.includeTypes,
        scanBindings: target.scanBindings,
        layerRules: target.layerRules,
        explicitBindings: target.resourceBindings,
      });
      exitCode = mergeExitCode(exitCode, reportCompleteness(result.completeness, allowPartial));

      if (!dryRun) {
        await client.publishServiceSnapshot(target.id, {
          version,
          language: result.language,
          facts: result.facts,
        });
      }

      const links = buildAineDeepLinks(aineUrl, target.id, workspace);
      published.push({
        serviceId: target.id,
        version,
        language: result.language,
        modules: result.facts.modules.length,
        bindings: result.facts.resourceBindings?.length ?? 0,
        architectureUrl: links.architectureUrl,
        focusUrl: links.focusUrl,
        dryRun,
        completeness: result.completeness,
      });
    }
  }

  let releaseSnapshot: unknown;
  if (args.flags.has("snapshot-release") && !dryRun) {
    releaseSnapshot = await client.createReleaseSnapshot(version);
  }

  if (asJson) {
    console.log(JSON.stringify({ published, ...(releaseSnapshot ? { releaseSnapshot } : {}) }, null, 2));
  } else {
    for (const item of published) {
      const prefix = item.dryRun ? "[dry-run] " : "";
      console.log(
        `${prefix}published ${item.serviceId} (${item.language ?? "unknown"}, ${item.version}): ` +
        `${item.modules} modules, ${item.bindings} bindings`,
      );
      console.log(`  architecture: ${item.architectureUrl}`);
      console.log(`  focus:        ${item.focusUrl}`);
    }
    if (releaseSnapshot) {
      console.log(`recorded release topology snapshot: ${version}`);
    }
  }
  return exitCode;
}

async function runSnapshot(args: ParsedArgs, deprecations: DeprecationReporter): Promise<number> {
  const { config } = loadConfigWithWarning(args.values.config, deprecations);
  const { aineUrl, workspace, token } = resolveAineConnection(args, config, deprecations);
  const label = args.values.label ?? args.values.version;

  if (!aineUrl || !label) {
    console.error("error: --aine-url and --label are required");
    return 2;
  }

  const client = new AineClient({ baseUrl: aineUrl, workspace, token });
  const result = await client.createReleaseSnapshot(label);
  if (args.flags.has("json")) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`recorded release topology snapshot: ${label}`);
  }
  return 0;
}

function runValidate(args: ParsedArgs): number {
  const file = args.positional[0] ?? args.values.facts;
  if (!file) {
    console.error("error: validate requires a path to facts.json");
    return 2;
  }
  const resolved = path.resolve(file);
  if (!fs.existsSync(resolved)) {
    console.error(`error: file not found: ${file}`);
    return 3;
  }
  const doc = JSON.parse(fs.readFileSync(resolved, "utf8")) as unknown;
  const invalid = validateAineFacts(doc);
  if (invalid) {
    console.error(`invalid: ${invalid}`);
    return 1;
  }
  console.log(`valid: ${file} matches iris-facts.schema.json (1.0.0)`);
  return 0;
}

function snapshotSignature(factsFile: string | undefined, snapshotDir: string | undefined): string {
  try {
    if (factsFile) {
      const stat = fs.statSync(path.resolve(factsFile));
      return `f:${stat.mtimeMs}:${stat.size}`;
    }
    if (snapshotDir) {
      const dir = path.resolve(snapshotDir);
      const files = fs.readdirSync(dir)
        .filter((f) =>
          f.endsWith(".facts.json") ||
          f.endsWith(".sarif") ||
          f.endsWith(".findings.json") ||
          f === "summary.json" ||
          f === "snapshot.json",
        )
        .sort();
      return files.map((f) => {
        const stat = fs.statSync(path.join(dir, f));
        return `${f}:${stat.mtimeMs}:${stat.size}`;
      }).join("|");
    }
  } catch {
    return "missing";
  }
  return "";
}

function normalizeGitInfo(raw: unknown): GitRevisionInfo | null {
  if (!raw || typeof raw !== "object") return null;
  const g = raw as Record<string, unknown>;
  if (typeof g.commitSha !== "string") return null;
  return {
    commitSha: g.commitSha,
    branch: typeof g.branch === "string" ? g.branch : null,
    dirty: g.dirty === true,
  };
}

function normalizeFreshness(raw: unknown, fallbackAnalyzedAt: string): FreshnessInfo | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const f = raw as Record<string, unknown>;
  const staleLanguages = Array.isArray(f.staleLanguages)
    ? f.staleLanguages.filter((x): x is string => typeof x === "string")
    : [];
  return {
    analyzedAt: typeof f.analyzedAt === "string" ? f.analyzedAt : fallbackAnalyzedAt,
    stale: f.stale === true,
    staleLanguages,
    incremental: f.incremental === true,
    git: normalizeGitInfo(f.git),
  };
}

function loadFactsDocumentAsRun(filePath: string, fallbackLanguage: string): WorkspaceMcpRun {
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "")) as Record<string, unknown>;
  if (raw.schemaVersion === "1.0.0" && Array.isArray(raw.modules) && !("analyzer" in raw)) {
    const invalid = validateAineFacts(raw);
    if (invalid) throw new Error(`${filePath}: ${invalid}`);
    const facts = raw as unknown as AineFacts;
    return { language: facts.language ?? fallbackLanguage, facts, partial: false };
  }
  const irisFacts = raw as unknown as IrisFacts;
  const language = irisFacts.analyzer?.language ?? fallbackLanguage;
  const mapped = mapIrisToAineFacts(irisFacts, { scanBindings: false });
  const invalid = validateAineFacts(mapped);
  if (invalid) throw new Error(`${filePath}: ${invalid}`);
  return { language, facts: mapped, rawFacts: irisFacts, partial: false };
}

function readJsonNoBom(filePath: string): unknown {
  return JSON.parse(fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, ""));
}

function loadFindingsForLanguage(dir: string, langPrefix: string): { findings?: RichFinding[]; mtimeMs: number } {
  const findingsPath = path.join(dir, `${langPrefix}.findings.json`);
  if (fs.existsSync(findingsPath)) {
    let mtimeMs = 0;
    try {
      mtimeMs = fs.statSync(findingsPath).mtimeMs;
    } catch {
      // ignore stat errors
    }
    const parsed = readJsonNoBom(findingsPath);
    if (Array.isArray(parsed)) {
      return { findings: parsed as RichFinding[], mtimeMs };
    }
  }
  const sarifPath = path.join(dir, `${langPrefix}.sarif`);
  if (fs.existsSync(sarifPath)) {
    let mtimeMs = 0;
    try {
      mtimeMs = fs.statSync(sarifPath).mtimeMs;
    } catch {
      // ignore stat errors
    }
    return { findings: flattenSarif(readJsonNoBom(sarifPath)), mtimeMs };
  }
  return { findings: undefined, mtimeMs: 0 };
}

function loadSnapshotDir(dirPath: string): WorkspaceMcpSnapshot {
  const resolved = path.resolve(dirPath);
  if (!fs.existsSync(resolved)) throw new Error(`snapshot directory not found: ${dirPath}`);
  const entries = fs.readdirSync(resolved)
    .filter((name) => name.endsWith(".facts.json"))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (entries.length === 0) throw new Error(`no *.facts.json files found in snapshot directory: ${dirPath}`);

  let latestMtimeMs = 0;
  const runs = entries.map((name) => {
    const full = path.join(resolved, name);
    try {
      const m = fs.statSync(full).mtimeMs;
      if (m > latestMtimeMs) latestMtimeMs = m;
    } catch {
      // ignore stat errors
    }
    const fallbackLanguage = name.slice(0, -".facts.json".length);
    const run = loadFactsDocumentAsRun(full, fallbackLanguage);
    const sidecar = loadFindingsForLanguage(resolved, fallbackLanguage);
    if (sidecar.mtimeMs > latestMtimeMs) latestMtimeMs = sidecar.mtimeMs;
    if (sidecar.findings !== undefined) {
      run.findings = sidecar.findings;
    }
    return run;
  });
  const fallbackAnalyzedAt = latestMtimeMs > 0 ? new Date(latestMtimeMs).toISOString() : new Date().toISOString();

  let completeness: AnalysisCompleteness | undefined;
  let freshness: FreshnessInfo | undefined;

  const snapshotMetaPath = path.join(resolved, "snapshot.json");
  if (fs.existsSync(snapshotMetaPath)) {
    try {
      const info = JSON.parse(fs.readFileSync(snapshotMetaPath, "utf8")) as Record<string, unknown>;
      freshness = normalizeFreshness(info.freshness ?? info, fallbackAnalyzedAt);
    } catch {
      // ignore malformed optional metadata
    }
  }

  const summaryPath = path.join(resolved, "summary.json");
  if (fs.existsSync(summaryPath)) {
    try {
      const summary = JSON.parse(fs.readFileSync(summaryPath, "utf8")) as {
        completeness?: AnalysisCompleteness;
        freshness?: unknown;
      };
      if (summary.completeness && typeof summary.completeness.status === "string") {
        completeness = summary.completeness;
      }
      if (!freshness && summary.freshness) {
        freshness = normalizeFreshness(summary.freshness, fallbackAnalyzedAt);
      }
    } catch {
      // ignore malformed optional summary metadata
    }
  }

  if (!freshness) {
    freshness = {
      analyzedAt: fallbackAnalyzedAt,
      stale: false,
      staleLanguages: [],
      incremental: false,
      git: null,
    };
  }

  return { runs, ...(completeness ? { completeness } : {}), freshness };
}

async function runMcp(args: ParsedArgs, deprecations: DeprecationReporter): Promise<number> {
  const factsFile = args.values.facts;
  const snapshotDir = args.values.snapshot;
  const hasStaticSource = Boolean(factsFile || snapshotDir);

  const requestedProfile = args.values.profile;
  if (requestedProfile && requestedProfile !== "facts-readonly" && requestedProfile !== "workspace-live") {
    console.error(`error: invalid --profile "${requestedProfile}" (expected facts-readonly or workspace-live)`);
    return 2;
  }
  const profile: McpProfile = (requestedProfile as McpProfile | undefined)
    ?? (hasStaticSource ? "facts-readonly" : "workspace-live");

  const requestedPolicy = args.values["refresh-policy"];
  if (requestedPolicy && requestedPolicy !== "lazy" && requestedPolicy !== "eager" && requestedPolicy !== "manual") {
    console.error(`error: invalid --refresh-policy "${requestedPolicy}" (expected lazy, eager, or manual)`);
    return 2;
  }

  let debounceMs = 400;
  if (args.values["debounce-ms"] !== undefined) {
    const parsed = Number(args.values["debounce-ms"]);
    if (!Number.isInteger(parsed) || parsed < 0) {
      console.error(`error: invalid --debounce-ms "${args.values["debounce-ms"]}" (expected non-negative integer)`);
      return 2;
    }
    debounceMs = parsed;
  }

  if (profile === "facts-readonly") {
    if (!hasStaticSource) {
      console.error("error: --profile facts-readonly requires --facts <file> or --snapshot <dir> (analyzer execution is disabled)");
      return 2;
    }
    if (requestedPolicy && requestedPolicy !== "manual") {
      console.error(`error: --refresh-policy ${requestedPolicy} is not allowed in MCP profile facts-readonly`);
      return 2;
    }

    let lastSignature = snapshotSignature(factsFile, snapshotDir);
    const loadStatic = async (): Promise<WorkspaceMcpSnapshot> => {
      if (factsFile) {
        const resolved = path.resolve(factsFile);
        if (!fs.existsSync(resolved)) {
          throw new Error(`facts file not found: ${factsFile}`);
        }
        lastSignature = snapshotSignature(factsFile, undefined);
        const stat = fs.statSync(resolved);
        const run = loadFactsDocumentAsRun(resolved, path.basename(resolved, ".json"));
        return {
          runs: [run],
          freshness: {
            analyzedAt: stat.mtime.toISOString(),
            stale: false,
            staleLanguages: [],
            incremental: false,
            git: null,
          },
        };
      }
      lastSignature = snapshotSignature(undefined, snapshotDir);
      return loadSnapshotDir(snapshotDir!);
    };

    const server = createMcpServer(loadStatic, {
      profile: "facts-readonly",
      refreshPolicy: "manual",
      watcherEnabled: false,
      hasChanged: () => snapshotSignature(factsFile, snapshotDir) !== lastSignature,
    });
    await server.serveStdio();
    return 0;
  }

  const refreshPolicy: RefreshPolicy = (requestedPolicy as RefreshPolicy | undefined) ?? "lazy";
  const { config, baseDir } = loadConfigWithWarning(args.values.config, deprecations);
  const target = resolveServiceTargets(config, baseDir, {
    root: args.values.root ?? args.positional[0],
    serviceId: args.values.service,
    language: args.values.language,
    includeTypes: args.flags.has("no-types") ? false : undefined,
    scanBindings: args.flags.has("no-bindings") ? false : undefined,
    workspaceConfig: args.values["workspace-config"],
  })[0];

  const analyzersDir = args.values["analyzers-dir"] ?? config.analyzersDir;
  const downloadPacks = args.flags.has("download-packs") || config.downloadPacks === true;
  const release = args.values.release ?? config.release;
  const cacheDir = args.values["cache-dir"] ?? config.cacheDir;

  let serverRef: ReturnType<typeof createMcpServer> | undefined;
  const manager = new LiveWorkspaceManager({
    root: target.root,
    refreshPolicy,
    debounceMs,
    incrementalCacheDir: defaultAnalyzerCacheDir(target.root, cacheDir),
    watch: refreshPolicy !== "manual",
    analyzeOptions: {
      language: target.language,
      workspaceConfig: target.workspaceConfig,
      exclude: target.exclude,
      analyzersDirs: analyzersDir ? [analyzersDir] : [],
      downloadPacks,
      release,
      cacheDir,
      includeTypes: target.includeTypes,
      scanBindings: target.scanBindings,
      layerRules: target.layerRules,
      explicitBindings: target.resourceBindings,
    },
    onSnapshotUpdated: (snapshot) => {
      if (snapshot.completeness) reportCompleteness(snapshot.completeness, true);
      serverRef?.updateSnapshot(snapshot);
    },
  });

  const server = createMcpServer(() => manager.getSnapshot(false), {
    profile: "workspace-live",
    refreshPolicy,
    watcherEnabled: refreshPolicy !== "manual",
    getFreshness: () => manager.getFreshness(),
    refresh: (forceFull) => manager.getSnapshot(forceFull),
    onClose: () => manager.close(),
  });
  serverRef = server;

  manager.start();
  try {
    await server.serveStdio();
  } finally {
    manager.close();
  }
  return 0;
}

export async function main(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv);
  if (!parsed || parsed.flags.has("help") || !parsed.command) {
    console.log(USAGE);
    return parsed?.flags.has("help") ? 0 : 2;
  }

  const deprecations = new DeprecationReporter();

  try {
    switch (parsed.command) {
      case "scan":
        return await runScan(parsed, deprecations);
      case "export":
        return await runExport(parsed, deprecations);
      case "publish":
        return await runPublish(parsed, deprecations);
      case "snapshot":
        return await runSnapshot(parsed, deprecations);
      case "validate":
        return runValidate(parsed);
      case "mcp":
        return await runMcp(parsed, deprecations);
      default:
        console.error(`error: unknown command "${parsed.command}"\n\n${USAGE}`);
        return 2;
    }
  } catch (err) {
    console.error(`error: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

// npm's Unix bin entries are symlinks. Node resolves the ESM module URL to
// the actual file, while argv[1] can retain the bin symlink path.
function invokedAsMain(entry: string | undefined): boolean {
  if (!entry) return false;
  try {
    return fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    // Importing the CLI as a module must stay inert even if argv[1] is not a file.
    return false;
  }
}

if (invokedAsMain(process.argv[1])) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
