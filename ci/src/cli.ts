#!/usr/bin/env node
// iris-ci: runs Iris analyzers without an IDE (with or without iris.json, D-074) and writes facts, SARIF,
// Markdown/HTML reports, architectural summary and PR comment.
// The exit code never depends on findings or on the score (D-021): it reflects only operational completeness (D-082).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Baseline } from "./baseline.ts";
import { compare, findingsOf, toBaseline } from "./baseline.ts";
import type { SkippedAnalyzer } from "./discover.ts";
import { discoverAnalyzers } from "./discover.ts";
import { isLocale, translator } from "./l10n.ts";
import { renderPrComment } from "./pr.ts";
import { renderHtml, renderMarkdown } from "./report.ts";
import type { Run, RunFailure } from "./run.ts";
import { readWorkspaceConfig, runAnalyzers } from "./run.ts";
import { summarizeArchitecture } from "./score.ts";

const usage =
  "Usage: iris-ci [--workspace iris.json] [--root <dir>] [--out .iris] [--baseline <file>] " +
  "[--write-baseline <file>] [--pr-comment <file>] [--analyzers-dir <dir>] [--download-packs] " +
  "[--release <tag>] [--cache-dir <dir>] [--locale en|ru] [--allow-partial]";

const ValueFlags = new Set([
  "workspace", "root", "out", "baseline", "write-baseline", "pr-comment",
  "analyzers-dir", "release", "cache-dir", "locale",
]);
const BoolFlags = new Set(["download-packs", "allow-partial", "help"]);

interface CliOptions {
  workspace?: string;
  root: string;
  out: string;
  baseline?: string;
  writeBaseline?: string;
  prComment?: string;
  analyzersDir?: string;
  downloadPacks: boolean;
  allowPartial: boolean;
  release?: string;
  cacheDir?: string;
  locale: string;
  help: boolean;
}

export interface GitRevisionInfo {
  commitSha: string;
  branch: string | null;
  dirty: boolean;
}

export interface FreshnessInfo {
  analyzedAt: string;
  stale: boolean;
  staleLanguages: string[];
  incremental: boolean;
  git: GitRevisionInfo | null;
}

function readGitRevision(root: string): GitRevisionInfo | null {
  try {
    const out = execFileSync(
      "git",
      ["-c", "core.fsmonitor=false", "-c", "core.quotepath=off", "status", "--porcelain=v2", "--branch"],
      { cwd: root, encoding: "utf8", windowsHide: true, timeout: 5_000, stdio: ["ignore", "pipe", "pipe"] },
    );
    let commitSha: string | undefined;
    let branch: string | null = null;
    let dirty = false;
    for (const rawLine of out.split(/\r?\n/)) {
      const line = rawLine.trimEnd();
      if (!line) continue;
      if (line.startsWith("# branch.oid ")) {
        const value = line.slice("# branch.oid ".length).trim();
        commitSha = value === "(initial)" ? "" : value;
      } else if (line.startsWith("# branch.head ")) {
        const value = line.slice("# branch.head ".length).trim();
        branch = value === "(detached)" ? null : value;
      } else if (!line.startsWith("# ")) {
        dirty = true;
      }
    }
    return commitSha === undefined ? null : { commitSha, branch, dirty };
  } catch {
    return null;
  }
}

export type CompletenessStatus = "complete" | "partial" | "incomplete";

export interface AnalysisCompleteness {
  status: CompletenessStatus;
  detectedLanguages: string[];
  analyzedLanguages: string[];
  partialLanguages: string[];
  skipped: SkippedAnalyzer[];
  failures: RunFailure[];
}

function uniqueSorted(values: Iterable<string>): string[] {
  return [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function buildCompleteness(
  runs: readonly Run[],
  skipped: readonly SkippedAnalyzer[],
  failures: readonly RunFailure[],
): AnalysisCompleteness {
  const analyzedLanguages = uniqueSorted(runs.map((r) => r.language));
  const partialLanguages = uniqueSorted(runs.filter((r) => r.partial).map((r) => r.language));
  const detectedLanguages = uniqueSorted([
    ...analyzedLanguages,
    ...skipped.map((s) => s.language),
    ...failures.map((f) => f.language),
  ].filter((lang) => lang !== "*"));

  const status: CompletenessStatus = analyzedLanguages.length === 0
    ? "incomplete"
    : partialLanguages.length === 0 && skipped.length === 0 && failures.length === 0
      ? "complete"
      : "partial";

  return {
    status,
    detectedLanguages,
    analyzedLanguages,
    partialLanguages,
    skipped: [...skipped],
    failures: [...failures],
  };
}

function parse(args: string[]): CliOptions | undefined {
  const options: CliOptions = { root: ".", out: ".iris", locale: "en", downloadPacks: false, allowPartial: false, help: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "-h" || arg === "--help") {
      options.help = true;
      continue;
    }
    if (!arg.startsWith("--")) return undefined;
    const name = arg.slice(2);
    if (BoolFlags.has(name)) {
      if (name === "download-packs") options.downloadPacks = true;
      if (name === "allow-partial") options.allowPartial = true;
      continue;
    }
    if (!ValueFlags.has(name) || args[i + 1] === undefined) return undefined;
    const value = args[++i];
    switch (name) {
      case "workspace": options.workspace = value; break;
      case "root": options.root = value; break;
      case "out": options.out = value; break;
      case "baseline": options.baseline = value; break;
      case "write-baseline": options.writeBaseline = value; break;
      case "pr-comment": options.prComment = value; break;
      case "analyzers-dir": options.analyzersDir = value; break;
      case "release": options.release = value; break;
      case "cache-dir": options.cacheDir = value; break;
      case "locale": options.locale = value; break;
    }
  }
  return options;
}

export async function main(args: string[]): Promise<number> {
  const options = parse(args);
  if (options?.help) {
    console.log(usage);
    return 0;
  }
  if (!options || !isLocale(options.locale)) {
    console.error(usage);
    return 2;
  }
  // Only the reports change with the locale; facts, SARIF, the baseline and the exit code do not (D-052).
  const t = translator(options.locale);

  let runs: Run[] = [];
  let failures: RunFailure[] = [];
  let skipped: SkippedAnalyzer[] = [];

  const explicitWorkspace = options.workspace;
  if (explicitWorkspace && !fs.existsSync(explicitWorkspace)) {
    console.error(`error: workspace file not found: ${explicitWorkspace}`);
    return 3;
  }

  const candidateWorkspace = explicitWorkspace ?? path.join(path.resolve(options.root), "iris.json");
  const hasWorkspace = fs.existsSync(candidateWorkspace);

  let analyzedRoot = path.resolve(options.root);
  if (hasWorkspace) {
    const ws = readWorkspaceConfig(candidateWorkspace);
    analyzedRoot = ws.root;
    if (ws.analyzers.length > 0) {
      ({ runs, failures } = await runAnalyzers(ws.root, ws.analyzers, options.out, { configFile: ws.path, baseFolder: ws.folder }));
    } else {
      const discovered = await discoverAnalyzers({
        root: ws.root,
        exclude: ws.exclude,
        analyzersDirs: options.analyzersDir ? [options.analyzersDir] : [],
        download: options.downloadPacks,
        release: options.release,
        cacheDir: options.cacheDir,
      });
      skipped = discovered.skipped;
      ({ runs, failures } = await runAnalyzers(ws.root, discovered.analyzers, options.out, { configFile: ws.path, baseFolder: ws.root }));
    }
  } else {
    const resolvedRoot = path.resolve(options.root);
    if (!fs.existsSync(resolvedRoot)) {
      console.error(`error: root folder not found: ${options.root}`);
      return 3;
    }
    const discovered = await discoverAnalyzers({
      root: resolvedRoot,
      analyzersDirs: options.analyzersDir ? [options.analyzersDir] : [],
      download: options.downloadPacks,
      release: options.release,
      cacheDir: options.cacheDir,
    });
    skipped = discovered.skipped;
    ({ runs, failures } = await runAnalyzers(resolvedRoot, discovered.analyzers, options.out, { baseFolder: resolvedRoot }));
  }

  fs.mkdirSync(options.out, { recursive: true });
  const findings = runs.flatMap(findingsOf);
  const architecture = runs.map(summarizeArchitecture);
  const comparison = options.baseline && fs.existsSync(options.baseline)
    ? compare(findings, JSON.parse(fs.readFileSync(options.baseline, "utf8")) as Baseline, architecture)
    : undefined;
  if (options.baseline && !comparison) console.error(`note: no baseline at ${options.baseline}, nothing to compare with`);

  const completeness = buildCompleteness(runs, skipped, failures);
  const freshness: FreshnessInfo = {
    analyzedAt: new Date().toISOString(),
    stale: false,
    staleLanguages: [],
    incremental: false,
    git: readGitRevision(analyzedRoot),
  };

  fs.writeFileSync(path.join(options.out, "report.md"), renderMarkdown(runs, failures, comparison, t, skipped));
  fs.writeFileSync(path.join(options.out, "report.html"), renderHtml(runs, failures, comparison, t, skipped));
  const prComment = renderPrComment({ runs, architecture, failures, skipped, comparison }, t);
  fs.writeFileSync(path.join(options.out, "pr-comment.md"), prComment);
  if (options.prComment) {
    fs.mkdirSync(path.dirname(path.resolve(options.prComment)), { recursive: true });
    fs.writeFileSync(options.prComment, prComment);
  }
  fs.writeFileSync(
    path.join(options.out, "summary.json"),
    JSON.stringify({ completeness, freshness, architecture, skipped, failures, ...(comparison ? { comparison } : {}) }, null, 2) + "\n",
  );
  if (comparison) fs.writeFileSync(path.join(options.out, "diff.json"), JSON.stringify(comparison, null, 2) + "\n");
  if (options.writeBaseline) {
    fs.mkdirSync(path.dirname(path.resolve(options.writeBaseline)), { recursive: true });
    fs.writeFileSync(options.writeBaseline, JSON.stringify(toBaseline(findings, architecture), null, 2) + "\n");
  }

  for (const run of runs) {
    const arch = architecture.find((a) => a.language === run.language);
    console.log(
      `${run.language}: health ${run.facts.health?.score ?? "-"}, score ${arch?.scores.overall ?? "-"}, ${findingsOf(run).length} findings${run.partial ? " (partial)" : ""}`,
    );
  }
  for (const s of skipped) console.log(`skipped: ${s.language}: ${s.reason}`);
  if (comparison) console.log(`baseline: ${comparison.added.length} new, ${comparison.removed.length} gone, ${comparison.unchanged} unchanged`);
  for (const failure of failures) console.error(`error: ${failure.language}: ${failure.message}`);
  if (completeness.status !== "complete") {
    const parts = [`status: ${completeness.status}`];
    if (completeness.partialLanguages.length) parts.push(`partial: ${completeness.partialLanguages.join(", ")}`);
    if (completeness.skipped.length) parts.push(`skipped: ${completeness.skipped.map((s) => s.language).join(", ")}`);
    if (completeness.failures.length) parts.push(`failed: ${completeness.failures.map((f) => f.language).join(", ")}`);
    console.error(`warning: incomplete analysis (${parts.join("; ")})`);
  }
  if (failures.length > 0) return 1;
  if (!options.allowPartial && completeness.status !== "complete") return 4;
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
