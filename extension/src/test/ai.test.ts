import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildRequest } from "../ai/core/agents";
import { GitError, changes, parseUnifiedDiff } from "../ai/core/git";
import type { Facts, Finding, Snapshot } from "../ai/core/model";
import { changedFunctions, performanceCandidates, allFunctions, timeEstimate } from "../ai/core/select";
import { flattenSarif, readSnapshot, writeSnapshot } from "../ai/core/snapshot";
import { handle, parseArgs } from "../ai/mcp/server";

function temp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "iris-agents-"));
}

const metrics = (m: Record<string, number>) => ({ cyclomatic: 1, lines: 3, timeDegree: 0, timeLogFactor: 0, timeExponential: 0, spaceDegree: 0, allocationDepth: 0, ...m });

function facts(): Facts {
  return {
    schemaVersion: "1.3.0",
    analyzer: { name: "fake", version: "0", language: "fake" },
    files: [{ path: "src/a.x", loc: 12, lines: 12, module: "src/a" }],
    modules: [{ id: "src/a", name: "a", files: ["src/a.x"], loc: 12, metrics: {}, paradigmEvidence: [{ paradigm: "functional", kind: "fp.pure-functions", count: 1 }], activeParadigms: ["functional"] }],
    types: [],
    functions: [
      { id: "src/a.first", name: "first", module: "src/a", kind: "function", location: { file: "src/a.x", startLine: 1, endLine: 3 }, metrics: metrics({}) },
      { id: "src/a.second", name: "second", module: "src/a", kind: "function", location: { file: "src/a.x", startLine: 5 }, metrics: metrics({ lines: 4, timeDegree: 2, cyclomatic: 3 }) },
      { id: "src/a.third", name: "third", module: "src/a", kind: "function", location: { file: "src/a.x", startLine: 10, endLine: 12 }, metrics: metrics({ timeExponential: 1 }) },
    ],
    skippedRules: [{ ruleId: "OOP001", module: "src/a", reason: "paradigm-not-detected", message: "no classes" }],
    health: { score: 90 },
  };
}

const finding: Finding = { ruleId: "ALG001", ruleTitle: "Time complexity estimate", category: "Algorithms", level: "note", confidence: "low", message: "second is likely O(n^2)", explanation: "nested loops", file: "src/a.x", startLine: 5, endLine: 5, module: "src/a", entity: "src/a.second" };

const source = ["fun first() {", "  return 1", "}", "", "fun second(xs) {", "  for x in xs", "    for y in xs", "}", "", "fun third(n) {", "  third(n-1) + third(n-2)", "}"].join("\n") + "\n";

function snapshot(root: string): Snapshot {
  return { root, runs: [{ language: "fake", facts: facts(), findings: [finding] }], rules: [{ id: "ALG001", title: "Time complexity estimate", description: "Estimates growth." }], practices: [] };
}

test("a unified diff gives new-side ranges, and a removal marks the line it happened at", () => {
  const diff = [
    "diff --git a/src/a.x b/src/a.x", "--- a/src/a.x", "+++ b/src/a.x",
    "@@ -5,0 +6,2 @@", "+a", "+b", "@@ -9 +11 @@", "-x", "+y", "@@ -20,3 +22,0 @@",
    "diff --git a/gone b/gone", "--- a/gone", "+++ /dev/null", "@@ -1 +0,0 @@",
  ].join("\n");
  assert.deepEqual([...parseUnifiedDiff(diff)], [["src/a.x", [{ start: 6, end: 7 }, { start: 11, end: 11 }, { start: 22, end: 22 }]]]);
});

test("changed functions are those that overlap a changed range; the end comes from lines when endLine is absent", () => {
  const s = snapshot("/r");
  assert.deepEqual(changedFunctions(s, [{ file: "src/a.x", ranges: [{ start: 8, end: 8 }] }]).map((x) => x.fn.name), ["second"]);
  assert.deepEqual(changedFunctions(s, [{ file: "src/a.x" }]).map((x) => x.fn.name), ["first", "second", "third"]);
  assert.deepEqual(changedFunctions(s, [{ file: "other" }]), []);
});

test("performance candidates go exponential first and skip constant functions", () => {
  assert.deepEqual(performanceCandidates(allFunctions(snapshot("/r"))).map((x) => x.fn.name), ["third", "second"]);
  assert.equal(timeEstimate(facts().functions[1]), "O(n^2)");
  assert.equal(timeEstimate(facts().functions[0]), "O(1)");
  assert.equal(timeEstimate(facts().functions[2]), "exponential");
});

test("SARIF is flattened with confidence and explanation", () => {
  const log = { version: "2.1.0", runs: [{ tool: { driver: { rules: [{ id: "R1", name: "Rule", properties: { category: "Design" } }] } }, results: [{ ruleId: "R1", level: "note", message: { text: "m" }, locations: [{ physicalLocation: { artifactLocation: { uri: "f" }, region: { startLine: 4 } } }], properties: { confidence: "high", explanation: "e", module: "mod" } }] }] };
  assert.deepEqual(flattenSarif(log), [{ ruleId: "R1", ruleTitle: "Rule", category: "Design", level: "note", confidence: "high", message: "m", explanation: "e", file: "f", startLine: 4, endLine: 4, module: "mod", entity: undefined, measured: undefined }]);
});

test("a snapshot written by the extension reads back, and iris-ci output reads too", () => {
  const dir = temp();
  writeSnapshot(dir, snapshot("/some/root"));
  const back = readSnapshot(dir);
  assert.equal(back.root, path.resolve("/some/root"));
  assert.equal(back.runs[0].findings[0].ruleId, "ALG001");
  assert.equal(back.rules[0].id, "ALG001");

  const ci = path.join(temp(), ".iris");
  fs.mkdirSync(ci);
  fs.writeFileSync(path.join(ci, "fake.facts.json"), "﻿" + JSON.stringify(facts()));
  fs.writeFileSync(path.join(ci, "fake.sarif"), JSON.stringify({ version: "2.1.0", runs: [] }));
  const read = readSnapshot(ci);
  assert.equal(read.root, path.dirname(ci));
  assert.deepEqual(read.runs[0].findings, []);
});

test("the review context shows paradigms, findings, rules and numbered code, and names what did not fit", () => {
  const root = temp();
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src/a.x"), source);
  const full = buildRequest("review", snapshot(root), { scope: "all", maxCharacters: 100_000, locale: "ru" });
  assert.match(full.system, /Answer in Russian/);
  assert.match(full.system, /never verdicts/);
  assert.match(full.user, /src\/a \(fake\): active functional; evidence fp\.pure-functions×1/);
  assert.match(full.user, /OOP001 skipped \(paradigm-not-detected\)/);
  assert.match(full.user, /ALG001 — Time complexity estimate/);
  assert.match(full.user, /^6 \|   for x in xs$/m);
  assert.deepEqual(full.summary.omitted, []);
  assert.equal(full.summary.included, 3);

  const small = buildRequest("review", snapshot(root), { scope: "all", maxCharacters: full.user.length - 100, locale: "en" });
  assert.ok(small.summary.omitted.length > 0);
  assert.match(small.user, /did not fit into the context/);
});

test("the changes scope compares with git, marks changed lines and counts untracked files whole", () => {
  const root = temp();
  const run = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  run("init", "-q", "-b", "main");
  run("config", "user.email", "test@example.com");
  run("config", "user.name", "test");
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src/a.x"), source);
  run("add", ".");
  run("commit", "-q", "-m", "one");
  fs.writeFileSync(path.join(root, "src/a.x"), source.replace("  for y in xs", "  for y in ys"));
  fs.writeFileSync(path.join(root, "src/new.x"), "new\n");

  const found = changes(root);
  assert.equal(found.baseDescription, "HEAD (uncommitted changes)");
  assert.deepEqual(found.files, [{ file: "src/a.x", ranges: [{ start: 7, end: 7 }] }, { file: "src/new.x" }]);

  const request = buildRequest("performance", snapshot(root), { scope: "changes", maxCharacters: 100_000, locale: "en" });
  assert.equal(request.summary.functions, 1);
  assert.match(request.user, /^7\*\|     for y in ys$/m);
  assert.match(request.user, /^6 \|   for x in xs$/m);
  assert.match(request.system, /Only the changed code/);
});

test("git runs no program named by the repository's config, and a base cannot be an option", () => {
  const root = temp();
  const marker = path.join(temp(), "ran").replaceAll("\\", "/");
  const run = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  run("init", "-q", "-b", "main");
  run("config", "user.email", "test@example.com");
  run("config", "user.name", "test");
  fs.writeFileSync(path.join(root, "a.x"), "one\n");
  run("add", ".");
  run("commit", "-q", "-m", "one");
  run("config", "core.fsmonitor", `echo > "${marker}"`);
  // The check means something only if plain git runs the monitor here.
  run("status", "--porcelain");
  assert.ok(fs.existsSync(marker), "plain git status runs core.fsmonitor");
  fs.rmSync(marker);

  fs.writeFileSync(path.join(root, "a.x"), "two\n");
  assert.deepEqual(changes(root).files, [{ file: "a.x", ranges: [{ start: 1, end: 1 }] }]);
  assert.ok(!fs.existsSync(marker));
  assert.throws(() => changes(root, "--output=x"), GitError);
});

test("iris_source does not follow a link out of the analyzed root", () => {
  const root = temp();
  const outside = temp();
  fs.writeFileSync(path.join(outside, "secret"), "secret\n");
  try {
    fs.symlinkSync(outside, path.join(root, "link"), "junction");
  } catch {
    return; // No right to make links here.
  }
  writeSnapshot(path.join(root, ".snap"), snapshot(root));
  const answer = handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "iris_source", arguments: { file: "link/secret" } } },
    { snapshot: path.join(root, ".snap"), root, locale: "en" }) as any;
  assert.equal(answer.result.isError, true);
  assert.match(answer.result.content[0].text, /under the analyzed root/);
});

test("the MCP server answers initialize, lists tools and prompts, and reports a missing analysis as a tool error", () => {
  const options = { snapshot: path.join(temp(), "none"), locale: "en" as const };
  const init = handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }, options) as any;
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.equal(handle({ jsonrpc: "2.0", method: "notifications/initialized" }, options), undefined);
  const list = handle({ jsonrpc: "2.0", id: 2, method: "tools/list" }, options) as any;
  assert.ok(list.result.tools.some((tool: any) => tool.name === "iris_hotspots"));
  assert.ok(list.result.tools.some((tool: any) => tool.name === "iris_score"));
  const prompts = handle({ jsonrpc: "2.0", id: 3, method: "prompts/list" }, options) as any;
  assert.deepEqual(prompts.result.prompts.map((p: any) => p.name), ["review", "performance", "architecture"]);
  const resources = handle({ jsonrpc: "2.0", id: 6, method: "resources/list" }, options) as any;
  assert.deepEqual(resources.result.resources.map((r: any) => r.uri), ["iris://overview", "iris://findings", "iris://cycles", "iris://diff", "iris://score"]);
  const pkgVersion = (JSON.parse(fs.readFileSync(path.resolve(__dirname, "..", "..", "package.json"), "utf8")) as { version: string }).version;
  assert.equal(init.result.serverInfo.version, pkgVersion);
  const call = handle({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "iris_overview", arguments: {} } }, options) as any;
  assert.equal(call.result.isError, true);
  assert.match(call.result.content[0].text, /run the Iris analysis first/);
  const unknown = handle({ jsonrpc: "2.0", id: 5, method: "nope" }, options) as any;
  assert.equal(unknown.error.code, -32601);
});

test("the MCP server over stdio serves tools and the performance prompt from a snapshot", async () => {
  const root = temp();
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src/a.x"), source);
  const dir = path.join(root, ".iris");
  writeSnapshot(dir, snapshot(root));
  const server = spawn(process.execPath, [path.join(__dirname, "..", "ai", "mcp", "server.js"), "--snapshot", dir], { stdio: ["pipe", "pipe", "inherit"] });
  const answers: any[] = [];
  let buffer = "";
  const done = new Promise<void>((resolve) => server.stdout.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    const lines = buffer.split("\n");
    buffer = lines.pop()!;
    answers.push(...lines.filter(Boolean).map((l) => JSON.parse(l)));
    if (answers.length === 4) resolve();
  }));
  const send = (message: object) => server.stdin.write(JSON.stringify(message) + "\n");
  send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "0" } } });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "iris_hotspots", arguments: { limit: 1 } } });
  send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "iris_source", arguments: { file: "../outside" } } });
  send({ jsonrpc: "2.0", id: 4, method: "prompts/get", params: { name: "performance", arguments: {} } });
  await done;
  server.kill();
  assert.equal(answers[0].result.protocolVersion, "2024-11-05");
  const hotspots = JSON.parse(answers[1].result.content[0].text);
  assert.equal(hotspots.total, 2);
  assert.equal(hotspots.functions[0].name, "third");
  assert.equal(answers[2].result.isError, true);
  assert.match(answers[3].result.messages[0].content.text, /Iris Performance/);
  assert.match(answers[3].result.messages[0].content.text, /src\/a\.third/);
});

test("MCP architecture tools, diff, resources and architecture prompt work deterministically", () => {
  const root = temp();
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src/a.x"), source);
  const base = snapshot(root);
  const prev = snapshot(root);
  prev.runs[0].findings = [
    ...prev.runs[0].findings,
    {
      ruleId: "OLD001", ruleTitle: "Old", category: "Design", level: "warning", confidence: "high",
      message: "resolved issue", explanation: "was fixed", file: "src/a.x", startLine: 1, endLine: 1, module: "src/a",
    },
  ];
  base.runs[0].facts.modules.push({ id: "src/b", name: "b", files: ["src/b.x"], loc: 10, metrics: { instability: 0.8, afferentCoupling: 1, efferentCoupling: 4 }, paradigmEvidence: [] });
  base.runs[0].facts.modules.push({ id: "src/c", name: "c", files: ["src/c.x"], loc: 10, metrics: { instability: 0.2 }, paradigmEvidence: [] });
  base.runs[0].facts.types.push({ id: "src/a.Hub", name: "Hub", module: "src/a", kind: "class", location: { file: "src/a.x", startLine: 1 }, metrics: { cbo: 9, lcom4: 3 } });
  base.runs[0].facts.dependencies = [
    { from: "src/b", to: "src/a", kind: "import", count: 2 },
    { from: "src/c", to: "src/b", kind: "import", count: 1 },
    { from: "src/a", to: "src/b", kind: "call", count: 1 },
    { from: "src/a", to: "ext/pkg", kind: "import", external: true },
  ];
  base.runs[0].facts.cycles = [{ level: "module", nodes: ["src/a", "src/b"] }];
  base.previousRuns = prev.runs;
  base.analyzedAt = "2026-12-06T18:00:00.000Z";
  base.stale = false;

  const dir = path.join(root, ".snap");
  writeSnapshot(dir, base);
  const options = { snapshot: dir, root, locale: "en" as const };

  const deps = JSON.parse((handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "iris_dependencies", arguments: { target: "src/a" } } }, options) as any).result.content[0].text);
  assert.equal(deps.incomingTotal, 1);
  assert.equal(deps.outgoingTotal, 1);
  assert.deepEqual(deps.blastRadius, ["src/b", "src/c"]);

  const cycles = JSON.parse((handle({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "iris_cycles", arguments: { level: "module" } } }, options) as any).result.content[0].text);
  assert.equal(cycles.total, 1);
  assert.deepEqual(cycles.cycles[0].nodes, ["src/a", "src/b"]);

  const types = JSON.parse((handle({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "iris_types", arguments: { sortBy: "cbo" } } }, options) as any).result.content[0].text);
  assert.equal(types.types[0].id, "src/a.Hub");

  const diff = JSON.parse((handle({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "iris_diff", arguments: {} } }, options) as any).result.content[0].text);
  assert.equal(diff.hasPrevious, true);
  assert.equal(diff.languages[0].resolvedTotal, 1);
  assert.equal(diff.languages[0].resolved[0].ruleId, "OLD001");

  const filtered = JSON.parse((handle({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "iris_findings", arguments: { module: "src/a", category: "Algorithms", confidence: "low" } } }, options) as any).result.content[0].text);
  assert.equal(filtered.total, 1);

  const res = handle({ jsonrpc: "2.0", id: 6, method: "resources/read", params: { uri: "iris://cycles" } }, options) as any;
  assert.equal(res.result.contents[0].uri, "iris://cycles");
  assert.equal(JSON.parse(res.result.contents[0].text).total, 1);

  const prompt = handle({ jsonrpc: "2.0", id: 7, method: "prompts/get", params: { name: "architecture", arguments: { scope: "all" } } }, options) as any;
  const text: string = prompt.result.messages[0].content.text;
  assert.match(text, /Iris Architecture/);
  assert.match(text, /src\/a -> src\/b/);
  assert.match(text, /src\/a\.Hub/);

  const score = JSON.parse((handle({ jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "iris_score", arguments: {} } }, options) as any).result.content[0].text);
  assert.equal(score.languages.length, 1);
  assert.equal(score.languages[0].language, "fake");
  assert.equal(typeof score.languages[0].system.overall, "number");
  assert.ok(Array.isArray(score.languages[0].topLosses));
  assert.ok(Array.isArray(score.languages[0].hubs));

  const scoreMod = JSON.parse((handle({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "iris_score", arguments: { module: "src/a" } } }, options) as any).result.content[0].text);
  assert.equal(scoreMod.languages[0].modules.length, 1);
  assert.equal(scoreMod.languages[0].modules[0].id, "src/a");
  assert.ok(Array.isArray(scoreMod.languages[0].modules[0].scores));

  const scoreRes = handle({ jsonrpc: "2.0", id: 10, method: "resources/read", params: { uri: "iris://score" } }, options) as any;
  assert.equal(scoreRes.result.contents[0].uri, "iris://score");
  assert.equal(JSON.parse(scoreRes.result.contents[0].text).languages[0].language, "fake");
});

test("facts-readonly MCP profile hides and blocks source/git tools and prompts and exposes annotations (D-083)", () => {
  const root = temp();
  const dir = path.join(root, ".snap");
  writeSnapshot(dir, snapshot(root));
  const parsed = parseArgs(["--snapshot", dir, "--profile", "facts-readonly"]);
  assert.equal(parsed.profile, "facts-readonly");

  const init = handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }, parsed) as any;
  assert.deepEqual(init.result.capabilities.experimental.irisProfile, {
    profile: "facts-readonly",
    sourceAccess: false,
    subprocessExecution: false,
  });
  assert.equal(init.result.capabilities.prompts, undefined);

  const list = handle({ jsonrpc: "2.0", id: 2, method: "tools/list" }, parsed) as any;
  assert.ok(!list.result.tools.some((t: any) => t.name === "iris_source" || t.name === "iris_changes"));
  assert.ok(list.result.tools.every((t: any) => t.annotations?.readOnlyHint === true && t.annotations?.openWorldHint === false));

  for (const blockedName of ["iris_source", "iris_changes"]) {
    const res = handle({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: blockedName, arguments: {} } }, parsed) as any;
    assert.equal(res.result.isError, true);
    assert.match(res.result.content[0].text, /facts-readonly/);
  }

  const prompts = handle({ jsonrpc: "2.0", id: 4, method: "prompts/list" }, parsed) as any;
  assert.deepEqual(prompts.result.prompts, []);

  const promptGet = handle({ jsonrpc: "2.0", id: 5, method: "prompts/get", params: { name: "review" } }, parsed) as any;
  assert.equal(promptGet.error.code, -32602);
  assert.match(promptGet.error.message, /facts-readonly/);
});

test("snapshot freshness and git metadata round-trip and fall back to iris-ci summary.json (D-084)", () => {
  const root = temp();
  const dir = path.join(root, ".snap");
  const snap = snapshot(root);
  snap.analyzedAt = "2026-12-28T12:00:00.000Z";
  snap.stale = true;
  snap.staleLanguages = ["fake"];
  snap.incremental = true;
  snap.git = { commitSha: "0123456789abcdef0123456789abcdef01234567", branch: "main", dirty: true };
  writeSnapshot(dir, snap);

  const loaded = readSnapshot(dir);
  assert.equal(loaded.analyzedAt, "2026-12-28T12:00:00.000Z");
  assert.equal(loaded.stale, true);
  assert.deepEqual(loaded.staleLanguages, ["fake"]);
  assert.equal(loaded.incremental, true);
  assert.deepEqual(loaded.git, { commitSha: "0123456789abcdef0123456789abcdef01234567", branch: "main", dirty: true });

  const overview = JSON.parse(
    (handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "iris_overview", arguments: {} } }, { snapshot: dir, locale: "en", profile: "facts-readonly" }) as any)
      .result.content[0].text,
  );
  assert.deepEqual(overview.freshness, {
    analyzedAt: "2026-12-28T12:00:00.000Z",
    stale: true,
    staleLanguages: ["fake"],
    incremental: true,
    git: { commitSha: "0123456789abcdef0123456789abcdef01234567", branch: "main", dirty: true },
  });

  // Without snapshot.json, read freshness from iris-ci's summary.json
  const ciDir = path.join(root, ".iris-ci");
  fs.mkdirSync(ciDir, { recursive: true });
  fs.writeFileSync(path.join(ciDir, "fake.facts.json"), JSON.stringify(facts()));
  fs.writeFileSync(
    path.join(ciDir, "summary.json"),
    JSON.stringify({
      freshness: {
        analyzedAt: "2026-12-28T12:05:00.000Z",
        stale: false,
        staleLanguages: [],
        incremental: false,
        git: { commitSha: "abcdef", branch: "release", dirty: false },
      },
    }),
  );
  const fromCi = readSnapshot(ciDir);
  assert.equal(fromCi.analyzedAt, "2026-12-28T12:05:00.000Z");
  assert.equal(fromCi.stale, false);
  assert.deepEqual(fromCi.git, { commitSha: "abcdef", branch: "release", dirty: false });
});

test("Stage 42 MCP contract alignment: pagination, language filter, aliases, and facts-readonly hotspots guard", () => {
  const root = temp();
  const dir = path.join(root, ".snap");
  const snap = snapshot(root);
  snap.runs[0].facts.modules.push(
    { id: "src/b", name: "b", files: ["src/b.x"], loc: 10, metrics: {}, paradigmEvidence: [] },
    { id: "src/c", name: "c", files: ["src/c.x"], loc: 10, metrics: {}, paradigmEvidence: [] },
    { id: "src/d", name: "d", files: ["src/d.x"], loc: 10, metrics: {}, paradigmEvidence: [] },
  );
  snap.runs[0].facts.types.push(
    { id: "src/a.T1", name: "T1", module: "src/a", kind: "class", location: { file: "src/a.x", startLine: 1 }, metrics: { cbo: 5 } },
    { id: "src/b.T2", name: "T2", module: "src/b", kind: "class", location: { file: "src/b.x", startLine: 1 }, metrics: { cbo: 4 } },
    { id: "src/a.T3", name: "T3", module: "src/a", kind: "class", location: { file: "src/a.x", startLine: 2 }, metrics: { cbo: 3 } },
  );
  snap.runs[0].facts.functions.push(
    { id: "src/b.fourth", name: "fourth", module: "src/b", kind: "function", location: { file: "src/b.x", startLine: 1, endLine: 5 }, metrics: metrics({ timeDegree: 3, cyclomatic: 4 }) },
  );
  snap.runs[0].facts.dependencies = [
    { from: "src/b", to: "src/a", kind: "import", count: 1 },
    { from: "src/c", to: "src/b", kind: "import", count: 1 },
    { from: "src/d", to: "src/a", kind: "import", count: 1 },
  ];
  snap.runs[0].facts.cycles = [
    { level: "module", nodes: ["src/a", "src/b"] },
    { level: "module", nodes: ["src/b", "src/c"] },
    { level: "type", nodes: ["src/a.T1", "src/a.T3"] },
  ];
  snap.runs[0].findings.push(
    { ...finding, ruleId: "R002", startLine: 6, endLine: 6, module: "src/a" },
    { ...finding, ruleId: "R003", startLine: 7, endLine: 7, module: "src/b" },
  );
  snap.runs.push({
    language: "other",
    facts: {
      schemaVersion: "1.3.0",
      analyzer: { name: "other", version: "0", language: "other" },
      files: [{ path: "lib/o.y", loc: 5, lines: 5, module: "lib/o" }],
      modules: [{ id: "lib/o", name: "o", files: ["lib/o.y"], loc: 5, metrics: {}, paradigmEvidence: [], activeParadigms: ["imperative"] }],
      types: [{ id: "lib/o.OT", name: "OT", module: "lib/o", kind: "struct", location: { file: "lib/o.y", startLine: 1 }, metrics: { cbo: 9 } }],
      functions: [{ id: "lib/o.fn", name: "fn", module: "lib/o", kind: "function", location: { file: "lib/o.y", startLine: 1, endLine: 5 }, metrics: metrics({ timeDegree: 2, cyclomatic: 9 }) }],
      cycles: [{ level: "module", nodes: ["lib/o", "lib/o2"] }],
      skippedRules: [],
      health: { score: 85 },
    },
    findings: [{ ...finding, ruleId: "OTH001", file: "lib/o.y", module: "lib/o" }],
  });
  writeSnapshot(dir, snap);

  const options = { snapshot: dir, root, locale: "en" as const };
  const call = (name: string, args: Record<string, unknown>, opts = options) =>
    handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, opts) as any;
  const parse = (name: string, args: Record<string, unknown>, opts = options) => {
    const resp = call(name, args, opts);
    assert.equal(resp.result.isError, undefined, `unexpected tool error for ${name}: ${resp.result.content[0].text}`);
    return JSON.parse(resp.result.content[0].text);
  };

  // iris_dependencies schema has no hard required: ["target"]
  const list = handle({ jsonrpc: "2.0", id: 2, method: "tools/list" }, options) as any;
  const depsSchema = list.result.tools.find((t: any) => t.name === "iris_dependencies").inputSchema;
  assert.equal(depsSchema.required, undefined);

  // iris_findings pagination + language + moduleId alias
  const f1 = parse("iris_findings", { language: "fake", limit: 2, offset: 0 });
  assert.equal(f1.total, 3);
  assert.equal(f1.count, 2);
  assert.equal(f1.offset, 0);
  assert.equal(f1.limit, 2);
  assert.equal(f1.hasMore, true);
  const f2 = parse("iris_findings", { language: "FAKE", limit: 2, offset: 2 });
  assert.equal(f2.total, 3);
  assert.equal(f2.count, 1);
  assert.equal(f2.hasMore, false);
  const fMod = parse("iris_findings", { moduleId: "src/b" });
  assert.equal(fMod.total, 1);
  assert.equal(fMod.findings[0].ruleId, "R003");

  // iris_functions pagination + language + module/moduleId
  const fnPage = parse("iris_functions", { language: "fake", limit: 2, offset: 1 });
  assert.equal(fnPage.total, 4);
  assert.equal(fnPage.count, 2);
  assert.equal(fnPage.offset, 1);
  assert.equal(fnPage.hasMore, true);
  const fnMod = parse("iris_functions", { moduleId: "src/b" });
  assert.equal(fnMod.total, 1);
  assert.equal(fnMod.functions[0].id, "src/b.fourth");
  const fnMod2 = parse("iris_functions", { module: "lib/o" });
  assert.equal(fnMod2.total, 1);
  assert.equal(fnMod2.functions[0].language, "other");

  // iris_types pagination + language + moduleId alias
  const tPage = parse("iris_types", { language: "fake", limit: 1, offset: 1 });
  assert.equal(tPage.total, 3);
  assert.equal(tPage.count, 1);
  assert.equal(tPage.offset, 1);
  assert.equal(tPage.hasMore, true);
  assert.equal(tPage.types[0].id, "src/b.T2");
  const tMod = parse("iris_types", { moduleId: "src/a" });
  assert.equal(tMod.total, 2);
  const tLang = parse("iris_types", { language: "other" });
  assert.equal(tLang.total, 1);
  assert.equal(tLang.types[0].id, "lib/o.OT");

  // iris_dependencies moduleId alias, language filter, blastRadius pagination, missing target/moduleId error
  const depErr = call("iris_dependencies", {});
  assert.equal(depErr.result.isError, true);
  assert.match(depErr.result.content[0].text, /target or moduleId is required/);
  const d1 = parse("iris_dependencies", { moduleId: "src/a", language: "fake", limit: 2, offset: 0 });
  assert.equal(d1.target, "src/a");
  assert.equal(d1.blastRadiusCount, 3);
  assert.equal(d1.offset, 0);
  assert.equal(d1.limit, 2);
  assert.equal(d1.hasMore, true);
  assert.deepEqual(d1.blastRadius, ["src/b", "src/c"]);
  const d2 = parse("iris_dependencies", { moduleId: "src/a", language: "fake", limit: 2, offset: 2 });
  assert.equal(d2.hasMore, false);
  assert.deepEqual(d2.blastRadius, ["src/d"]);

  // iris_cycles pagination + language
  const c1 = parse("iris_cycles", { language: "fake", limit: 2, offset: 0 });
  assert.equal(c1.total, 3);
  assert.equal(c1.count, 2);
  assert.equal(c1.hasMore, true);
  const c2 = parse("iris_cycles", { language: "fake", limit: 2, offset: 2 });
  assert.equal(c2.count, 1);
  assert.equal(c2.hasMore, false);
  const cLang = parse("iris_cycles", { language: "other" });
  assert.equal(cLang.total, 1);

  // iris_paradigms keeps array shape with language, moduleId alias, limit, offset
  const p = parse("iris_paradigms", { language: "fake", limit: 2, offset: 1 });
  assert.ok(Array.isArray(p));
  assert.equal(p.length, 1);
  assert.equal(p[0].language, "fake");
  assert.equal(p[0].total, 4);
  assert.equal(p[0].count, 2);
  assert.equal(p[0].offset, 1);
  assert.equal(p[0].hasMore, true);
  assert.equal(p[0].modules.length, 2);
  const pMod = parse("iris_paradigms", { moduleId: "lib/o" });
  assert.equal(pMod[1].language, "other");
  assert.equal(pMod[1].modules.length, 1);

  // iris_hotspots pagination + language + module/moduleId
  const h1 = parse("iris_hotspots", { language: "fake", limit: 2, offset: 0 });
  assert.equal(h1.total, 3);
  assert.equal(h1.count, 2);
  assert.equal(h1.offset, 0);
  assert.equal(h1.hasMore, true);
  const h2 = parse("iris_hotspots", { language: "fake", limit: 2, offset: 2 });
  assert.equal(h2.count, 1);
  assert.equal(h2.hasMore, false);
  const hMod = parse("iris_hotspots", { moduleId: "src/b" });
  assert.equal(hMod.total, 1);
  assert.equal(hMod.functions[0].id, "src/b.fourth");

  // invalid offset error
  const badOffset = call("iris_findings", { offset: -1 });
  assert.equal(badOffset.result.isError, true);
  assert.match(badOffset.result.content[0].text, /offset must be a non-negative integer/);

  // facts-readonly blocks iris_hotspots with scope="changes" without invoking git
  const roOptions = { snapshot: dir, root, locale: "en" as const, profile: "facts-readonly" as const };
  const blocked = call("iris_hotspots", { scope: "changes" }, roOptions);
  assert.equal(blocked.result.isError, true);
  assert.match(blocked.result.content[0].text, /scope "changes" uses git and is disabled in MCP profile facts-readonly/);
  // scope="all" remains allowed in facts-readonly
  const allowed = parse("iris_hotspots", { scope: "all", limit: 1 }, roOptions);
  assert.equal(allowed.count, 1);
});
