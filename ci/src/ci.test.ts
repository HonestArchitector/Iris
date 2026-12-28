import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Finding } from "./baseline.ts";
import { compare, findingsOf, toBaseline } from "./baseline.ts";
import { downloadPacks, parseSha256Sums, verifySha256 } from "./discover.ts";
import { resolvePrNumber, upsertPrComment } from "./github-pr.ts";
import { PrCommentMarker, renderPrComment } from "./pr.ts";
import { renderHtml, renderMarkdown } from "./report.ts";
import type { Run } from "./run.ts";
import { runAnalyzers } from "./run.ts";
import { summarizeArchitecture } from "./score.ts";

const here = path.dirname(fileURLToPath(import.meta.url));

function result(fingerprint: string, message: string, severity = "minor") {
  return {
    ruleId: "CC001", ruleIndex: 0, level: "warning", message: { text: message },
    locations: [{ physicalLocation: { artifactLocation: { uri: "a.toy" }, region: { startLine: 3 } } }],
    partialFingerprints: { "iris/v1": fingerprint },
    properties: { severity, confidence: "high", explanation: "because", module: "m" },
  };
}

function sarif(results: unknown[]) {
  return { version: "2.1.0", runs: [{ tool: { driver: { name: "toy", version: "1", rules: [{ id: "CC001", properties: { category: "CleanCode" } }] } }, results }] };
}

const facts = {
  schemaVersion: "1.2.0", analyzer: { name: "toy", version: "1", language: "toy" }, files: [{ path: "a.toy", lines: 1, loc: 1 }],
  modules: [{ id: "m", name: "m", files: ["a.toy"], loc: 1, metrics: { ca: 0, ce: 0, instability: null, abstractness: null, distance: null }, paradigmEvidence: [], activeParadigms: [] }],
  types: [], functions: [], dependencies: [], skippedRules: [{ ruleId: "PAT001", reason: "not-supported", message: "m" }], diagnostics: [],
  health: { score: 42, categories: [], explanation: ["why"] },
};

const run = (results: unknown[]): Run => ({ language: "toy", facts, sarif: sarif(results), partial: false });

test("the comparison finds new, gone and repeated findings by fingerprint", () => {
  const before = toBaseline(findingsOf(run([result("a", "kept"), result("b", "twice"), result("b", "twice"), result("c", "gone")])));
  const after = findingsOf(run([result("a", "kept, on another line"), result("b", "twice"), result("d", "new")]));
  const comparison = compare(after, before);
  assert.deepEqual(comparison.added.map((f: Finding) => f.fingerprint), ["d"]);
  assert.deepEqual(comparison.removed.map((f) => f.fingerprint).sort(), ["b", "c"]);
  assert.equal(comparison.unchanged, 2);
});

test("a fingerprint of another language is another finding", () => {
  const before = toBaseline(findingsOf(run([result("a", "x")])));
  before.findings[0].language = "other";
  assert.equal(compare(findingsOf(run([result("a", "x")])), before).added.length, 1);
});

test("reports show the numbers, carry no verdict and are deterministic", () => {
  const findings = run([result("a", "x | y"), result("b", "bad <b>", "critical")]);
  const markdown = renderMarkdown([findings], []);
  assert.match(markdown, /x \\\| y/);
  assert.ok(markdown.indexOf("bad <b>") < markdown.indexOf("x \\| y"), "more severe findings go first");
  assert.match(markdown, /not a verdict/);
  assert.doesNotMatch(markdown.toLowerCase(), /\bpassed\b|\bfailed\b|grade/);
  assert.equal(markdown, renderMarkdown([findings], []));
  const html = renderHtml([findings], [{ language: "broken", message: "exit code 1: <boom>" }]);
  assert.match(html, /bad &lt;b&gt;/);
  assert.match(html, /&lt;boom&gt;/);
  assert.doesNotMatch(html, /<b>/);
});

function workspace(script: string): { dir: string; run: (...args: string[]) => ReturnType<typeof spawnSync> } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "iris-ci-"));
  fs.writeFileSync(path.join(dir, "toy.mjs"), script);
  fs.writeFileSync(path.join(dir, "iris.json"), JSON.stringify({ schemaVersion: "1.0.0", analyzers: [{ language: "toy", command: ["node", "toy.mjs"] }] }));
  const cli = path.join(here, "cli.ts");
  return { dir, run: (...args) => spawnSync("node", [cli, ...args], { cwd: dir, encoding: "utf8" }) };
}

const analyzer = (results: unknown[], code: number) => `
import fs from "node:fs";
const args = process.argv.slice(2);
fs.mkdirSync(".iris", { recursive: true });
fs.writeFileSync(args[args.indexOf("--sarif") + 1], ${JSON.stringify(JSON.stringify(sarif(results)))});
console.log(${JSON.stringify(JSON.stringify(facts))});
process.exitCode = ${code};`;

test("many findings and a low score do not change the exit code", () => {
  const { dir, run: ci } = workspace(analyzer(Array.from({ length: 50 }, (_, i) => result(String(i), "x", "critical")), 0));
  const outcome = ci();
  assert.equal(outcome.status, 0, String(outcome.stderr));
  for (const file of ["toy.facts.json", "toy.sarif", "report.md", "report.html", "summary.json"]) assert.ok(fs.existsSync(path.join(dir, ".iris", file)), file);
  const summary = JSON.parse(fs.readFileSync(path.join(dir, ".iris", "summary.json"), "utf8"));
  assert.equal(summary.completeness.status, "complete");
  assert.deepEqual(summary.completeness.analyzedLanguages, ["toy"]);
  assert.equal(typeof summary.freshness.analyzedAt, "string");
  assert.equal(summary.freshness.stale, false);
  assert.deepEqual(summary.freshness.staleLanguages, []);
  assert.equal(summary.freshness.incremental, false);
  assert.ok(summary.freshness.git === null || typeof summary.freshness.git?.commitSha === "string");
});

test("partial analyzer result returns operational exit code 4, or 0 with --allow-partial, and records completeness", () => {
  const { dir, run: ci } = workspace(analyzer([result("a", "x")], 4));
  const outcome = ci();
  assert.equal(outcome.status, 4, String(outcome.stderr));
  assert.match(String(outcome.stderr), /incomplete analysis/);
  for (const file of ["toy.facts.json", "toy.sarif", "report.md", "report.html", "summary.json"]) assert.ok(fs.existsSync(path.join(dir, ".iris", file)), file);
  const summary = JSON.parse(fs.readFileSync(path.join(dir, ".iris", "summary.json"), "utf8"));
  assert.equal(summary.completeness.status, "partial");
  assert.deepEqual(summary.completeness.partialLanguages, ["toy"]);

  const allowed = ci("--allow-partial");
  assert.equal(allowed.status, 0, String(allowed.stderr));
  assert.match(String(allowed.stderr), /incomplete analysis/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, ".iris", "summary.json"), "utf8")).completeness.status, "partial");
});

test("skipped analyzers with zero runs return exit code 4 and appear in summary and reports", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "iris-ci-skip-"));
  const projDir = path.join(dir, "project");
  const outDir = path.join(dir, "out");
  fs.mkdirSync(projDir, { recursive: true });
  fs.writeFileSync(path.join(projDir, "main.py"), "x = 1\n");
  const cli = path.join(here, "cli.ts");
  const emptyAnalyzers = path.join(dir, "empty-analyzers");
  fs.mkdirSync(emptyAnalyzers, { recursive: true });
  const res = spawnSync("node", [cli, "--root", projDir, "--analyzers-dir", emptyAnalyzers, "--out", outDir], { encoding: "utf8" });
  assert.equal(res.status, 4, String(res.stderr));
  const summary = JSON.parse(fs.readFileSync(path.join(outDir, "summary.json"), "utf8"));
  assert.equal(summary.completeness.status, "incomplete");
  assert.ok(summary.skipped.some((s: { language: string }) => s.language === "python"));
  assert.match(fs.readFileSync(path.join(outDir, "report.md"), "utf8"), /Skipped analyzers/);
  assert.match(fs.readFileSync(path.join(outDir, "report.html"), "utf8"), /Skipped analyzers/);
});

test("a baseline written by one run is read by the next", () => {
  const { dir, run: ci } = workspace(analyzer([result("a", "x")], 0));
  assert.equal(ci("--write-baseline", "base.json").status, 0);
  const outcome = ci("--baseline", "base.json");
  assert.equal(outcome.status, 0);
  assert.match(String(outcome.stdout), /0 new, 0 gone, 1 unchanged/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, ".iris", "diff.json"), "utf8")).unchanged, 1);
});

test("an analyzer that did not finish is an error, and the report says so", () => {
  const { dir, run: ci } = workspace(`console.error("broken"); process.exitCode = 1;`);
  assert.equal(ci().status, 1);
  assert.match(fs.readFileSync(path.join(dir, ".iris", "report.md"), "utf8"), /toy: exit code 1: broken/);
});

test("wrong usage and a missing workspace have their own codes", () => {
  const { run: ci } = workspace("");
  assert.equal(ci("--nonsense", "x").status, 2);
  assert.equal(ci("--workspace", "absent.json").status, 3);
});

test("--locale ru translates the report from the templates of spec, and only the report", async () => {
  const { translator } = await import("./l10n.ts");
  const templated = { ...result("a", "Run spans 52 lines"), message: { text: "Run spans 52 lines", id: "lines", arguments: ["Run", "52"] } };
  const russian = renderMarkdown([run([templated])], [], undefined, translator("ru"));
  assert.match(russian, /^# Отчёт Iris/);
  assert.match(russian, /Run занимает 52 строки/);
  assert.match(russian, /незначительная | высокая/);
  assert.doesNotMatch(renderMarkdown([run([templated])], []), /занимает/);
  // The baseline keeps the English text whatever the locale.
  assert.equal(toBaseline(findingsOf(run([templated]))).findings[0].message, "Run spans 52 lines");
});

test("summarizeArchitecture computes scores, module cycles and blast-radius hubs, and compares baseline v2", () => {
  const baseFacts = {
    schemaVersion: "1.2.0",
    analyzer: { name: "toy", version: "1", language: "toy" },
    files: [{ path: "a.toy", lines: 10, loc: 10, module: "m1" }, { path: "b.toy", lines: 10, loc: 10, module: "m2" }],
    modules: [
      { id: "m1", name: "m1", files: ["a.toy"], loc: 50, metrics: { ca: 1, ce: 0, instability: 0, abstractness: 0.5, distance: 0.5 }, activeParadigms: ["oop"] },
      { id: "m2", name: "m2", files: ["b.toy"], loc: 50, metrics: { ca: 0, ce: 1, instability: 1, abstractness: 0, distance: 0 }, activeParadigms: ["oop"] },
    ],
    types: [
      { id: "T1", name: "Core", module: "m1", location: { file: "a.toy", startLine: 1 }, metrics: { cbo: 0, lcom4: 1, wmc: 5, dit: 0 } },
      { id: "T2", name: "App", module: "m2", location: { file: "b.toy", startLine: 1 }, metrics: { cbo: 1, lcom4: 1, wmc: 5, dit: 0 } },
      { id: "T3", name: "Svc", module: "m2", location: { file: "b.toy", startLine: 10 }, metrics: { cbo: 1, lcom4: 1, wmc: 5, dit: 0 } },
    ],
    functions: [],
    dependencies: [{ from: "T2", to: "T1", kind: "call" }],
    cycles: [],
    skippedRules: [],
    diagnostics: [],
    health: { score: 90, categories: [{ category: "CleanCode", score: 90, weight: 1, findingCount: 0, penalty: 0 }], explanation: [] },
  };
  const headFacts = {
    ...baseFacts,
    dependencies: [{ from: "T2", to: "T1", kind: "call" }, { from: "T3", to: "T1", kind: "call" }],
    cycles: [{ level: "module", members: ["m2", "m1"] }],
  };

  const baseRun: Run = { language: "toy", facts: baseFacts, sarif: sarif([]), partial: false };
  const headRun: Run = { language: "toy", facts: headFacts, sarif: sarif([result("new1", "high issue", "major"), { ...result("info1", "pattern", "info"), properties: { severity: "info", confidence: "high", explanation: "ok", module: "m1" } }]), partial: false };

  const baseArch = [summarizeArchitecture(baseRun)];
  const headArch = [summarizeArchitecture(headRun)];
  assert.equal(baseArch[0].cycles.length, 0);
  assert.equal(headArch[0].cycles.length, 1);
  assert.equal(headArch[0].cycles[0].key, "m1 <-> m2");
  assert.equal(headArch[0].hubs[0].name, "Core");
  assert.equal(headArch[0].hubs[0].blastShare, 1);

  const baselineV2 = toBaseline(findingsOf(baseRun), baseArch);
  assert.equal(baselineV2.baselineVersion, 2);
  const diff = compare(findingsOf(headRun), baselineV2, headArch);
  assert.equal(diff.architecture?.length, 1);
  assert.equal(diff.architecture?.[0].addedCycles.length, 1);
  assert.ok((diff.architecture?.[0].scoreDelta.stability ?? 0) < 0, "adding a module cycle lowers stability");

  const commentEn = renderPrComment({ runs: [headRun], architecture: headArch, failures: [], comparison: diff });
  assert.ok(commentEn.startsWith(PrCommentMarker));
  assert.match(commentEn, /Module cycles delta/);
  assert.match(commentEn, /m1 <-> m2/);
  assert.match(commentEn, /high issue/);
  assert.doesNotMatch(commentEn, /pattern/, "info findings are omitted from high-confidence PR table");
  assert.match(commentEn, /not verdicts/);
  assert.equal(commentEn, renderPrComment({ runs: [headRun], architecture: headArch, failures: [], comparison: diff }));
});

test("renderPrComment supports Russian locale", async () => {
  const { translator } = await import("./l10n.ts");
  const r = run([result("a", "issue", "major")]);
  const arch = [summarizeArchitecture(r)];
  const ru = renderPrComment({ runs: [r], architecture: arch, failures: [] }, translator("ru"));
  assert.match(ru, /Iris — Архитектурная сводка/);
  assert.match(ru, /не вердикты/);
});

test("iris-ci auto-discovers analyzers from --analyzers-dir without iris.json", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "iris-ci-auto-"));
  const regDir = path.join(dir, "bundle");
  const projDir = path.join(dir, "project");
  fs.mkdirSync(regDir, { recursive: true });
  fs.mkdirSync(projDir, { recursive: true });
  fs.writeFileSync(path.join(projDir, "a.toy"), "hello\n");
  fs.writeFileSync(path.join(regDir, "toy.mjs"), analyzer([result("a", "found")], 0));
  fs.writeFileSync(
    path.join(regDir, "analyzers.json"),
    JSON.stringify({ analyzers: [{ language: "toy", command: ["${node}", "${bundle}/toy.mjs"], files: ["**/*.toy"] }] }),
  );
  const cli = path.join(here, "cli.ts");
  const outDir = path.join(dir, "out");
  const res = spawnSync("node", [cli, "--root", projDir, "--analyzers-dir", regDir, "--out", outDir], { encoding: "utf8" });
  assert.equal(res.status, 0, String(res.stderr));
  for (const file of ["toy.facts.json", "toy.sarif", "report.md", "report.html", "pr-comment.md", "summary.json"]) {
    assert.ok(fs.existsSync(path.join(outDir, file)), file);
  }
  const comment = fs.readFileSync(path.join(outDir, "pr-comment.md"), "utf8");
  assert.ok(comment.startsWith(PrCommentMarker));
  assert.match(comment, /toy/);
});

test("upsertPrComment creates and updates comments by marker, and resolvePrNumber reads event JSON", async () => {
  const calls: { url: string; method: string; body?: string }[] = [];
  const mockFetch = (existing: { id: number; body: string }[]) => (async (url: string | URL | Request, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url: String(url), method, body: typeof init?.body === "string" ? init.body : undefined });
    if (method === "GET") return new Response(JSON.stringify(existing), { status: 200 });
    return new Response(JSON.stringify({ id: 99 }), { status: 200 });
  }) as typeof fetch;

  const created = await upsertPrComment({
    repository: "org/repo",
    prNumber: 7,
    body: `${PrCommentMarker}\nhello`,
    token: "tok",
    fetchImpl: mockFetch([]),
  });
  assert.equal(created, "created");
  assert.equal(calls[1].method, "POST");
  assert.match(calls[1].url, /issues\/7\/comments$/);

  calls.length = 0;
  const updated = await upsertPrComment({
    repository: "org/repo",
    prNumber: 7,
    body: `${PrCommentMarker}\nupdated`,
    token: "tok",
    fetchImpl: mockFetch([{ id: 42, body: `old\n${PrCommentMarker}` }]),
  });
  assert.equal(updated, "updated");
  assert.equal(calls[1].method, "PATCH");
  assert.match(calls[1].url, /issues\/comments\/42$/);

  const tmpEvent = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "iris-ev-")), "event.json");
  fs.writeFileSync(tmpEvent, JSON.stringify({ pull_request: { number: 123 } }));
  assert.equal(resolvePrNumber(tmpEvent), 123);
  assert.equal(resolvePrNumber(undefined), undefined);
});

test("runAnalyzers executes analyzers concurrently and returns results in Ordinal language order", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "iris-ci-parallel-"));
  const outDir = path.join(dir, "out");
  try {
    const delayMs = 200;
    const mockScript = path.join(dir, "mock-analyzer.mjs");
    fs.writeFileSync(
      mockScript,
      `
import fs from "node:fs";
import path from "node:path";
const lang = process.env.MOCK_LANG;
const timingDir = process.env.TIMING_DIR;
const start = Date.now();
await new Promise((resolve) => setTimeout(resolve, ${delayMs}));
const end = Date.now();
fs.writeFileSync(path.join(timingDir, lang + ".json"), JSON.stringify({ lang, start, end }));
const args = process.argv.slice(2);
const sarifOut = args[args.indexOf("--sarif") + 1];
fs.mkdirSync(path.dirname(sarifOut), { recursive: true });
fs.writeFileSync(sarifOut, JSON.stringify(${JSON.stringify(sarif([]))}));
const payload = { ...${JSON.stringify(facts)}, analyzer: { name: "toy", version: "1", language: lang } };
console.log(JSON.stringify(payload));
`,
    );

    const order = ["zeta", "alpha", "mid"];
    const analyzers = order.map((language) => ({
      language,
      command: [process.execPath, mockScript],
      env: { MOCK_LANG: language, TIMING_DIR: dir },
    }));

    const { runs, failures } = await runAnalyzers(dir, analyzers, outDir, { baseFolder: dir });
    assert.deepEqual(failures, []);
    assert.deepEqual(runs.map((r) => r.language), ["alpha", "mid", "zeta"]);

    const timings = order.map((lang) =>
      JSON.parse(fs.readFileSync(path.join(dir, `${lang}.json`), "utf8")) as { lang: string; start: number; end: number },
    );
    let overlappingPairs = 0;
    for (let i = 0; i < timings.length; i++) {
      for (let j = i + 1; j < timings.length; j++) {
        if (timings[i].start < timings[j].end && timings[j].start < timings[i].end) {
          overlappingPairs++;
        }
      }
    }
    assert.ok(overlappingPairs > 0, `expected overlapping analyzer intervals, got ${JSON.stringify(timings)}`);
    for (const lang of order) {
      assert.ok(fs.existsSync(path.join(outDir, `${lang}.facts.json`)), `${lang}.facts.json`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("parseSha256Sums parses manifests and downloadPacks rejects mismatched SHA-256 without extracting", async () => {
  const hashA = "A".repeat(64);
  const hashB = "b".repeat(64);
  const sums = parseSha256Sums([
    "# comment line",
    "",
    `${hashA}  iris-alpha-0.1.0.vsix`,
    `${hashB} *./nested/iris-beta-0.1.0.vsix`,
    "not-a-valid-line",
  ].join("\r\n"));
  assert.equal(sums.get("iris-alpha-0.1.0.vsix"), hashA.toLowerCase());
  assert.equal(sums.get("nested/iris-beta-0.1.0.vsix"), hashB);
  assert.equal(sums.get("iris-beta-0.1.0.vsix"), hashB);
  assert.equal(sums.size, 3);

  const sample = Buffer.from("sample-payload");
  const goodDigest = createHash("sha256").update(sample).digest("hex");
  verifySha256(sample, goodDigest.toUpperCase(), "sample.vsix");
  assert.throws(() => verifySha256(sample, "0".repeat(64), "sample.vsix"), /SHA-256 mismatch/);

  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "iris-ci-sha-"));
  try {
    const assetName = "iris-toy-0.1.0.vsix";
    const badSha = "f".repeat(64);
    const mockFetch = (async (url: string | URL | Request) => {
      const target = String(url);
      if (target.includes("api.github.com")) {
        return new Response(JSON.stringify({
          assets: [
            { name: assetName, browser_download_url: `https://example.test/${assetName}` },
            { name: "SHA256SUMS.txt", browser_download_url: "https://example.test/SHA256SUMS.txt" },
          ],
        }), { status: 200 });
      }
      if (target.endsWith("/SHA256SUMS.txt")) {
        return new Response(`${badSha}  ./${assetName}\n`, { status: 200 });
      }
      if (target.endsWith(`/${assetName}`)) {
        return new Response(Buffer.from("tampered-vsix-bytes"), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    await assert.rejects(
      () => downloadPacks(["iris-toy"], { cacheDir, fetchImpl: mockFetch }),
      /SHA-256 mismatch/i,
    );
    assert.deepEqual(fs.readdirSync(cacheDir), [], "nothing should be written or extracted on mismatch");
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});
