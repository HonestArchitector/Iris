import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import {
  computeModuleDependencies,
  createMcpServer,
  findModuleCycles,
  flattenSarif,
  formatTimeEstimate,
  isHotspotFunction,
  LiveWorkspaceManager,
  mapIrisToAineFacts,
  MCP_PROTOCOL_VERSION,
  parseGitStatusV2,
  readGitRevision,
  summarizeOverview,
  type AineFacts,
  type IrisFacts,
  type RichFinding,
  type WorkspaceMcpSnapshot,
} from "./index.ts";
import { main as cliMain } from "./cli/index.ts";

function sampleAineFacts(): AineFacts {
  return {
    schemaVersion: "1.0.0",
    language: "go",
    modules: [
      { id: "internal/api", layer: "api", files: 3, loc: 300 },
      { id: "internal/orders", layer: "domain", files: 5, loc: 500 },
      { id: "internal/billing", layer: "domain", files: 2, loc: 200 },
      { id: "internal/kafka", layer: "infrastructure", files: 2, loc: 150 },
    ],
    edges: [
      { from: "internal/api", to: "internal/orders", kind: "import" },
      { from: "internal/orders", to: "internal/billing", kind: "import" },
      { from: "internal/billing", to: "internal/orders", kind: "import" }, // cycle!
      { from: "internal/orders", to: "internal/kafka", kind: "call" },
    ],
    types: [
      { id: "internal/orders.Order", name: "Order", kind: "struct", moduleId: "internal/orders" },
      { id: "internal/kafka.Producer", name: "Producer", kind: "struct", moduleId: "internal/kafka" },
    ],
    typeEdges: [
      { from: "internal/orders.Order", to: "internal/kafka.Producer", kind: "type-ref" },
    ],
    resourceBindings: [
      {
        resourceName: "orders.created",
        moduleId: "internal/kafka",
        filePath: "internal/kafka/producer.go:42",
        symbol: "PublishOrderCreated",
        operation: "publish",
      },
    ],
  };
}

describe("mcp/graph", () => {
  it("finds module cycles via Tarjan SCC and computes transitive blast radius", () => {
    const facts = sampleAineFacts();
    assert.deepEqual(findModuleCycles(facts), [["internal/billing", "internal/orders"]]);

    const kafkaDeps = computeModuleDependencies(facts, "internal/kafka");
    assert.ok(kafkaDeps);
    assert.equal(kafkaDeps.incoming.length, 1);
    assert.equal(kafkaDeps.outgoing.length, 0);
    // api -> orders <-> billing -> kafka => all 3 depend transitively on kafka!
    assert.deepEqual(kafkaDeps.blastRadiusModules, [
      "internal/api",
      "internal/billing",
      "internal/orders",
    ]);
    assert.equal(kafkaDeps.blastRadiusCount, 3);

    const overview = summarizeOverview(facts);
    assert.equal(overview.counts.modules, 4);
    assert.equal(overview.counts.cycles, 1);
    assert.deepEqual(overview.layers, { api: 1, domain: 2, infrastructure: 1 });
  });
});

describe("mcp/server", () => {
  it("handles initialize, tools/list, and all 11 factual tools including refresh", async () => {
    let loads = 0;
    const server = createMcpServer(async () => {
      loads += 1;
      return sampleAineFacts();
    });

    const init = await server.handleRequest({ jsonrpc: "2.0", id: 1, method: "initialize" });
    assert.equal((init?.result as any)?.protocolVersion, MCP_PROTOCOL_VERSION);

    const list = await server.handleRequest({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const tools = (list?.result as any)?.tools as { name: string }[];
    assert.equal(tools.length, 11);
    const toolNames = tools.map((t) => t.name);
    assert.ok(toolNames.includes("iris_findings"));
    assert.ok(toolNames.includes("iris_functions"));
    assert.ok(toolNames.includes("iris_hotspots"));
    assert.ok(toolNames.includes("iris_paradigms"));
    assert.ok(!toolNames.includes("iris_source"));
    assert.ok(!toolNames.some((n) => n.toLowerCase().includes("score")));

    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const resp = await server.handleRequest({
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: { name, arguments: args },
      });
      assert.ok(resp && !resp.error, `unexpected error for ${name}: ${resp?.error?.message}`);
      const text = (resp.result as any).content[0].text as string;
      return JSON.parse(text);
    };

    const overview = await call("iris_overview");
    assert.equal(overview.language, "go");
    assert.equal(overview.counts.cycles, 1);

    const domainMods = await call("iris_modules", { layer: "domain" });
    assert.equal(domainMods.count, 2);

    const deps = await call("iris_dependencies", { moduleId: "internal/kafka" });
    assert.equal(deps.blastRadiusCount, 3);

    const cycles = await call("iris_cycles");
    assert.equal(cycles.count, 1);

    const types = await call("iris_types", { moduleId: "internal/orders" });
    assert.equal(types.count, 1);
    assert.equal(types.typeEdges.length, 1);

    const bindings = await call("iris_resource_bindings", { resourceName: "orders" });
    assert.equal(bindings.count, 1);
    assert.equal(bindings.resourceBindings[0].symbol, "PublishOrderCreated");

    // Cached across all 6 read calls
    assert.equal(loads, 1);

    // iris_refresh forces reload
    const refreshed = await call("iris_refresh");
    assert.equal(refreshed.refreshed, true);
    assert.equal(loads, 2);
  });

  it("serves multi-language workspaces simultaneously with filtering, pagination, and collision checks", async () => {
    const tsFacts: AineFacts = {
      schemaVersion: "1.0.0",
      language: "typescript",
      modules: [
        { id: "src/shared", layer: "domain", files: 2, loc: 120 },
        { id: "src/ui", layer: "api", files: 3, loc: 240 },
        { id: "src/store", layer: "application", files: 1, loc: 80 },
      ],
      edges: [
        { from: "src/ui", to: "src/store", kind: "import" },
        { from: "src/store", to: "src/ui", kind: "import" },
      ],
      types: [
        { id: "src/ui.App", name: "App", kind: "class", moduleId: "src/ui" },
        { id: "src/store.State", name: "State", kind: "interface", moduleId: "src/store" },
      ],
      typeEdges: [{ from: "src/ui.App", to: "src/store.State", kind: "type-ref" }],
    };
    const pyFacts: AineFacts = {
      schemaVersion: "1.0.0",
      language: "python",
      modules: [
        { id: "src/shared", layer: "domain", files: 1, loc: 50 }, // collides with TS module id
        { id: "assistant/core", layer: "application", files: 2, loc: 150 },
      ],
      edges: [],
    };
    const workspace: WorkspaceMcpSnapshot = {
      runs: [
        { language: "go", facts: sampleAineFacts() },
        { language: "typescript", facts: tsFacts },
        { language: "python", facts: pyFacts },
      ],
      completeness: {
        status: "complete",
        detectedLanguages: ["go", "python", "typescript"],
        analyzedLanguages: ["go", "python", "typescript"],
        partialLanguages: [],
        skipped: [],
        failures: [],
      },
    };

    const server = createMcpServer(async () => workspace);
    const callRaw = async (name: string, args: Record<string, unknown> = {}) => {
      const resp = await server.handleRequest({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      });
      return resp?.result as { isError?: boolean; content: { text: string }[] };
    };

    const overview = JSON.parse((await callRaw("iris_overview")).content[0].text);
    assert.equal(overview.language, null);
    assert.equal(overview.languages.length, 3);
    assert.equal(overview.counts.modules, 9);
    assert.equal(overview.counts.cycles, 2);
    assert.equal(overview.completeness.status, "complete");

    const cycles = JSON.parse((await callRaw("iris_cycles")).content[0].text);
    assert.equal(cycles.total, 2);
    assert.deepEqual(cycles.cycles.map((c: { language: string }) => c.language).sort(), ["go", "typescript"]);

    const page1 = JSON.parse((await callRaw("iris_modules", { limit: 3, offset: 0 })).content[0].text);
    assert.equal(page1.total, 9);
    assert.equal(page1.count, 3);
    assert.equal(page1.hasMore, true);

    const page3 = JSON.parse((await callRaw("iris_modules", { limit: 3, offset: 6 })).content[0].text);
    assert.equal(page3.count, 3);
    assert.equal(page3.hasMore, false);

    const pyOnly = JSON.parse((await callRaw("iris_modules", { language: "python" })).content[0].text);
    assert.equal(pyOnly.total, 2);
    assert.ok(pyOnly.modules.every((m: { language: string }) => m.language === "python"));

    const typesTs = JSON.parse((await callRaw("iris_types", { language: "typescript", limit: 1 })).content[0].text);
    assert.equal(typesTs.total, 2);
    assert.equal(typesTs.count, 1);
    assert.equal(typesTs.hasMore, true);

    // Ambiguous moduleId across TS and Python returns isError: true
    const collision = await callRaw("iris_dependencies", { moduleId: "src/shared" });
    assert.equal(collision.isError, true);
    assert.match(collision.content[0].text, /multiple languages/);

    const resolved = await callRaw("iris_dependencies", { moduleId: "src/shared", language: "python" });
    assert.equal(resolved.isError, undefined);
    assert.equal(JSON.parse(resolved.content[0].text).language, "python");
  });

  it("enforces facts-readonly profile, declares annotations, and auto-reloads on hasChanged", async () => {
    let loads = 0;
    let dirty = false;
    const server = createMcpServer(
      async () => {
        loads += 1;
        return sampleAineFacts();
      },
      { profile: "facts-readonly", hasChanged: () => dirty },
    );

    const init = (await server.handleRequest({ jsonrpc: "2.0", id: 1, method: "initialize" }))?.result as any;
    assert.deepEqual(init.capabilities.experimental.irisProfile, {
      profile: "facts-readonly",
      sourceAccess: false,
      subprocessExecution: false,
    });
    assert.match(init.instructions, /facts-readonly/);

    const tools = ((await server.handleRequest({ jsonrpc: "2.0", id: 2, method: "tools/list" }))?.result as any).tools;
    assert.equal(tools.length, 10);
    assert.ok(!tools.some((t: { name: string }) => t.name === "iris_refresh"));
    assert.ok(!tools.some((t: { name: string }) => t.name === "iris_source"));
    assert.ok(tools.every((t: { annotations: { readOnlyHint: boolean } }) => t.annotations.readOnlyHint === true));

    const blocked = ((await server.handleRequest({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "iris_refresh", arguments: {} },
    }))?.result) as { isError?: boolean; content: { text: string }[] };
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /facts-readonly/);

    await server.handleRequest({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "iris_overview", arguments: {} } });
    assert.equal(loads, 1);

    await server.handleRequest({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "iris_overview", arguments: {} } });
    assert.equal(loads, 1);

    dirty = true;
    await server.handleRequest({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "iris_overview", arguments: {} } });
    assert.equal(loads, 2);

    // CLI rejects facts-readonly without --facts or --snapshot
    assert.equal(await cliMain(["mcp", "--profile", "facts-readonly", "--root", "."]), 2);
  });
});

function writeMockAnalyzerScript(
  dir: string,
  language: string,
  incremental: boolean,
  logFile: string,
  delayMs: number = 0,
): string {
  const facts: IrisFacts = {
    schemaVersion: "1.3.0",
    analyzer: { name: `mock-${language}`, version: "1.0.0", language },
    files: [{ path: language === "go" ? "cmd/main.go" : language === "typescript" ? "src/app.ts" : "app.py", loc: 10, lines: 12, module: `mod-${language}` }],
    modules: [{ id: `mod-${language}`, name: `mod-${language}`, files: [], loc: 10 }],
    types: [],
    functions: [],
    dependencies: [],
  };
  const scriptPath = path.join(dir, `mock-${language}.mjs`);
  fs.writeFileSync(
    scriptPath,
    [
      'import fs from "node:fs";',
      "const args = process.argv.slice(2);",
      `const logFile = ${JSON.stringify(logFile)};`,
      'if (args[0] === "manifest") {',
      `  console.log(JSON.stringify({ name: "mock-${language}", language: ${JSON.stringify(language)}, version: "1.0.0", capabilities: { sarif: false, incremental: ${incremental} } }));`,
      "} else {",
      `  fs.appendFileSync(logFile, JSON.stringify({ language: ${JSON.stringify(language)}, args }) + "\\n");`,
      delayMs > 0
        ? `  setTimeout(() => console.log(${JSON.stringify(JSON.stringify(facts))}), ${delayMs});`
        : `  console.log(${JSON.stringify(JSON.stringify(facts))});`,
      "}",
    ].join("\n"),
    "utf8",
  );
  return scriptPath;
}

function readLog(logFile: string): { language: string; args: string[] }[] {
  if (!fs.existsSync(logFile)) return [];
  return fs.readFileSync(logFile, "utf8").trim().split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
}

describe("stage 40: incremental MCP refresh, freshness, git metadata", () => {
  it("refreshes only the changed language with --cache/--changed, coalesces debounce, and ignores docs", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "iris-mcp-inc-"));
    const cacheDir = path.join(tmpDir, ".cache");
    const logFile = path.join(tmpDir, "invocations.jsonl");
    const goScript = writeMockAnalyzerScript(tmpDir, "go", true, logFile);
    const tsScript = writeMockAnalyzerScript(tmpDir, "typescript", false, logFile);
    const pyScript = writeMockAnalyzerScript(tmpDir, "python", false, logFile);

    fs.writeFileSync(
      path.join(tmpDir, "iris.json"),
      JSON.stringify({
        schemaVersion: "1.0.0",
        analyzers: [
          { language: "go", command: [process.execPath, goScript] },
          { language: "typescript", command: [process.execPath, tsScript] },
          { language: "python", command: [process.execPath, pyScript] },
        ],
      }),
    );

    const manager = new LiveWorkspaceManager({
      root: tmpDir,
      refreshPolicy: "lazy",
      debounceMs: 40,
      incrementalCacheDir: cacheDir,
      watch: false,
      readGit: async () => ({ commitSha: "abc123", branch: "main", dirty: true }),
    });

    try {
      // Cold initial analysis runs all 3 languages
      const initial = await manager.getSnapshot(false);
      assert.equal(initial.runs.length, 3);
      assert.equal(initial.freshness?.incremental, false);
      assert.equal(initial.freshness?.stale, false);
      assert.deepEqual(initial.freshness?.git, { commitSha: "abc123", branch: "main", dirty: true });
      const initialLog = readLog(logFile);
      assert.equal(initialLog.length, 3);

      // Non-code file edit is ignored
      assert.equal(manager.notifyFileChange("README.md"), false);
      assert.equal(manager.getFreshness()?.stale, false);

      // Editing a Go file marks only Go stale
      assert.equal(manager.notifyFileChange("cmd/main.go"), true);
      assert.equal(manager.notifyFileChange("cmd/helper.go"), true);
      assert.equal(manager.getFreshness()?.stale, true);
      assert.deepEqual(manager.getFreshness()?.staleLanguages, ["go"]);

      // Two concurrent lazy calls coalesce via single-flight lock into ONE Go-only incremental run
      const [snapA, snapB] = await Promise.all([manager.getSnapshot(false), manager.getSnapshot(false)]);
      assert.equal(snapA.runs.length, 3);
      assert.equal(snapB.runs.length, 3);
      assert.equal(snapA.freshness?.incremental, true);
      assert.equal(snapA.freshness?.stale, false);
      assert.deepEqual(snapA.freshness?.staleLanguages, []);

      const afterLog = readLog(logFile);
      assert.equal(afterLog.length, 4);
      const goRetry = afterLog[3];
      assert.equal(goRetry.language, "go");
      assert.ok(goRetry.args.includes("--cache"), `expected --cache in ${goRetry.args.join(" ")}`);
      const changedIdx = goRetry.args.indexOf("--changed");
      assert.ok(changedIdx >= 0, `expected --changed in ${goRetry.args.join(" ")}`);
      assert.equal(goRetry.args[changedIdx + 1], "cmd/helper.go,cmd/main.go");
    } finally {
      manager.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("coalesces rapid edits into one background run under eager policy", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "iris-mcp-eager-"));
    const cacheDir = path.join(tmpDir, ".cache");
    const logFile = path.join(tmpDir, "invocations.jsonl");
    const goScript = writeMockAnalyzerScript(tmpDir, "go", true, logFile);
    fs.writeFileSync(
      path.join(tmpDir, "iris.json"),
      JSON.stringify({
        schemaVersion: "1.0.0",
        analyzers: [{ language: "go", command: [process.execPath, goScript] }],
      }),
    );

    const updates: WorkspaceMcpSnapshot[] = [];
    const manager = new LiveWorkspaceManager({
      root: tmpDir,
      refreshPolicy: "eager",
      debounceMs: 60,
      incrementalCacheDir: cacheDir,
      watch: false,
      readGit: async () => null,
      onSnapshotUpdated: (snap) => updates.push(snap),
    });

    try {
      await manager.getSnapshot(false);
      assert.equal(readLog(logFile).length, 1);

      for (let i = 0; i < 5; i++) {
        manager.notifyFileChange(`pkg/file${i}.go`);
      }

      // Wait for debounce + analyzer completion
      await new Promise<void>((resolve) => setTimeout(resolve, 350));

      const log = readLog(logFile);
      assert.equal(log.length, 2, `expected exactly 1 coalesced incremental run, got ${log.length}`);
      const changedIdx = log[1].args.indexOf("--changed");
      assert.ok(changedIdx >= 0);
      assert.equal(log[1].args[changedIdx + 1], "pkg/file0.go,pkg/file1.go,pkg/file2.go,pkg/file3.go,pkg/file4.go");
      assert.equal(updates.length, 2);
      assert.equal(updates[1].freshness?.incremental, true);
    } finally {
      manager.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("answers ping in <50ms while an analyzer run is in progress over stdio", async () => {
    const server = createMcpServer(
      async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 300));
        return sampleAineFacts();
      },
      { profile: "workspace-live", refreshPolicy: "lazy", watcherEnabled: false },
    );

    const input = new PassThrough();
    const output = new PassThrough();
    const responses: { id: number; at: number; body: Record<string, unknown> }[] = [];
    let buffer = "";
    output.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split("\n");
      buffer = lines.pop()!;
      for (const line of lines) {
        if (!line.trim()) continue;
        const parsed = JSON.parse(line) as { id: number } & Record<string, unknown>;
        responses.push({ id: parsed.id, at: Date.now(), body: parsed });
      }
    });

    const serving = server.serveStdio(input, output);
    const start = Date.now();
    input.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "iris_overview", arguments: {} } }) + "\n");
    input.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }) + "\n");
    input.end();

    await serving;

    assert.equal(responses.length, 2);
    assert.equal(responses[0].id, 2, "ping should reply before slow iris_overview finishes");
    assert.equal(responses[1].id, 1);
    const pingElapsedMs = responses[0].at - start;
    assert.ok(pingElapsedMs < 50, `expected ping <50ms, got ${pingElapsedMs}ms`);
  });

  it("reads git revision metadata and returns null outside git repos", async () => {
    assert.deepEqual(
      parseGitStatusV2("# branch.oid 0123456789abcdef0123456789abcdef01234567\n# branch.head main\n"),
      { commitSha: "0123456789abcdef0123456789abcdef01234567", branch: "main", dirty: false },
    );
    assert.deepEqual(
      parseGitStatusV2("# branch.oid (initial)\n# branch.head (detached)\n? untracked.go\n"),
      { commitSha: "", branch: null, dirty: true },
    );

    const nonGit = fs.mkdtempSync(path.join(os.tmpdir(), "iris-nogit-"));
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "iris-git-"));
    try {
      assert.equal(await readGitRevision(nonGit), null);

      const run = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe" });
      run("init", "-q", "-b", "main");
      run("config", "user.email", "test@example.com");
      run("config", "user.name", "test");
      fs.writeFileSync(path.join(repo, "main.go"), "package main\n");
      run("add", ".");
      run("commit", "-q", "-m", "init");

      const clean = await readGitRevision(repo);
      assert.ok(clean);
      assert.match(clean.commitSha, /^[0-9a-f]{40}$/);
      assert.equal(clean.branch, "main");
      assert.equal(clean.dirty, false);

      fs.writeFileSync(path.join(repo, "main.go"), "package main\n// dirty\n");
      const dirty = await readGitRevision(repo);
      assert.equal(dirty?.dirty, true);
    } finally {
      fs.rmSync(nonGit, { recursive: true, force: true });
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  it("disables watcher, refresh policies, and git subprocesses in facts-readonly", async () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "iris-ro-git-"));
    try {
      const run = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe" });
      run("init", "-q", "-b", "main");
      run("config", "user.email", "test@example.com");
      run("config", "user.name", "test");
      const snapDir = path.join(repo, ".iris");
      fs.mkdirSync(snapDir, { recursive: true });
      fs.writeFileSync(path.join(snapDir, "go.facts.json"), JSON.stringify(sampleAineFacts()));
      run("add", ".");
      run("commit", "-q", "-m", "snapshot");

      // CLI rejects eager/lazy policies in facts-readonly
      assert.equal(await cliMain(["mcp", "--snapshot", snapDir, "--profile", "facts-readonly", "--refresh-policy", "eager"]), 2);
      assert.equal(await cliMain(["mcp", "--snapshot", snapDir, "--profile", "facts-readonly", "--refresh-policy", "lazy"]), 2);

      // facts-readonly declares manual policy and watcher: false
      const server = createMcpServer(async () => ({ runs: [{ language: "go", facts: sampleAineFacts() }] }), {
        profile: "facts-readonly",
        refreshPolicy: "eager",
        watcherEnabled: true,
      });
      const init = (await server.handleRequest({ jsonrpc: "2.0", id: 1, method: "initialize" }))?.result as any;
      assert.deepEqual(init.capabilities.experimental.irisRefresh, { policy: "manual", watcher: false });

      // Without pre-recorded git metadata in summary.json, facts-readonly reports git: null (never calls git)
      const origStdin = process.stdin;
      const origStdout = process.stdout;
      const lines: string[] = [];
      const inStream = new PassThrough();
      const outStream = new PassThrough();
      outStream.on("data", (chunk: Buffer) => lines.push(chunk.toString("utf8")));
      Object.defineProperty(process, "stdin", { value: inStream, configurable: true });
      Object.defineProperty(process, "stdout", { value: outStream, configurable: true });
      try {
        inStream.write(JSON.stringify({ jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "iris_overview", arguments: {} } }) + "\n");
        inStream.end();
        const code = await cliMain(["mcp", "--snapshot", snapDir, "--profile", "facts-readonly"]);
        assert.equal(code, 0);
      } finally {
        Object.defineProperty(process, "stdin", { value: origStdin, configurable: true });
        Object.defineProperty(process, "stdout", { value: origStdout, configurable: true });
      }
      const overview = JSON.parse(JSON.parse(lines.join("").trim()).result.content[0].text);
      assert.equal(overview.freshness.git, null);
      assert.equal(overview.freshness.stale, false);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});

function sampleRichGoFacts(): IrisFacts {
  return {
    schemaVersion: "1.3.0",
    analyzer: { name: "iris-go", version: "0.1.0", language: "go", semantic: true },
    files: [
      { path: "internal/orders/service.go", loc: 80, lines: 100, module: "internal/orders" },
      { path: "internal/billing/calc.go", loc: 50, lines: 60, module: "internal/billing" },
    ],
    modules: [
      {
        id: "internal/orders",
        name: "orders",
        files: ["internal/orders/service.go"],
        loc: 80,
        activeParadigms: ["oop", "procedural"],
        paradigmEvidence: [
          {
            paradigm: "oop",
            kind: "oop.mutable-state-classes",
            count: 2,
            description: "structs with methods",
            examples: ["internal/orders.Service"],
          },
        ],
      },
      {
        id: "internal/billing",
        name: "billing",
        files: ["internal/billing/calc.go"],
        loc: 50,
        activeParadigms: ["functional"],
        paradigmEvidence: [
          {
            paradigm: "functional",
            kind: "fp.higher-order-functions",
            count: 3,
            description: "functions taking callbacks",
          },
        ],
      },
    ],
    types: [
      {
        id: "internal/orders.Service",
        name: "Service",
        module: "internal/orders",
        kind: "struct",
        isAbstract: false,
        location: { file: "internal/orders/service.go", startLine: 5, endLine: 20 },
      },
    ],
    functions: [
      {
        id: "internal/orders.MatchItems",
        name: "MatchItems",
        module: "internal/orders",
        kind: "function",
        location: { file: "internal/orders/service.go", startLine: 25, endLine: 60 },
        metrics: { cyclomatic: 8, maxNesting: 3, parameterCount: 2, lines: 36, timeDegree: 2, timeLogFactor: 0, spaceDegree: 0, allocationDepth: 1 },
      },
      {
        id: "internal/orders.Simple",
        name: "Simple",
        module: "internal/orders",
        kind: "function",
        location: { file: "internal/orders/service.go", startLine: 65 },
        metrics: { cyclomatic: 2, maxNesting: 1, parameterCount: 1, lines: 5, timeDegree: 1, timeLogFactor: 0 },
      },
      {
        id: "internal/billing.Search",
        name: "Search",
        module: "internal/billing",
        kind: "function",
        location: { file: "internal/billing/calc.go", startLine: 10, endLine: 40 },
        metrics: { cyclomatic: 12, maxNesting: 4, parameterCount: 3, lines: 31, timeDegree: 1, timeLogFactor: 1 },
      },
      {
        id: "internal/billing.Backtrack",
        name: "Backtrack",
        module: "internal/billing",
        kind: "function",
        location: { file: "internal/billing/calc.go", startLine: 42, endLine: 58 },
        metrics: { cyclomatic: 5, maxNesting: 2, parameterCount: 1, lines: 17, timeExponential: 1 },
      },
    ],
    dependencies: [
      { from: "internal/orders", to: "internal/billing", kind: "import", phase: "runtime" },
    ],
    skippedRules: [
      {
        ruleId: "OOP001",
        module: "internal/billing",
        reason: "paradigm-not-detected",
        message: "Module has no OOP evidence",
      },
      {
        ruleId: "FP001",
        module: "internal/orders",
        reason: "paradigm-not-detected",
        message: "Module has no FP evidence",
      },
    ],
    cycles: [],
  };
}

function sampleRichSarif() {
  return {
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "iris-go",
            version: "0.1.0",
            rules: [
              { id: "ALG001", name: "Nested loop search", properties: { category: "Algorithms" } },
              { id: "CON001", name: "Goroutine leak", properties: { category: "Concurrency" } },
              { id: "MOD001", name: "Wide module", properties: { category: "Architecture" } },
            ],
          },
        },
        results: [
          {
            ruleId: "ALG001",
            level: "warning",
            message: { text: "Quadratic loop over orders" },
            locations: [{ physicalLocation: { artifactLocation: { uri: "internal/orders/service.go" }, region: { startLine: 30, endLine: 45 } } }],
            properties: {
              severity: "major",
              confidence: "high",
              explanation: "Nested loop scans slice inside slice",
              module: "internal/orders",
              entity: "internal/orders.MatchItems",
              measured: { value: 2, threshold: 2, metric: "timeDegree" },
            },
          },
          {
            ruleId: "ALG002",
            level: "note",
            message: { text: "Linear scan inside billing" },
            locations: [{ physicalLocation: { artifactLocation: { uri: "internal/billing/calc.go" }, region: { startLine: 15, endLine: 20 } } }],
            properties: {
              severity: "info",
              confidence: "medium",
              explanation: "Repeated scan may be indexed",
              module: "internal/billing",
              entity: "internal/billing.Search",
            },
          },
          {
            ruleId: "CON001",
            level: "error",
            message: { text: "Unbounded goroutine" },
            locations: [{ physicalLocation: { artifactLocation: { uri: "internal/orders/service.go" }, region: { startLine: 66, endLine: 68 } } }],
            properties: {
              severity: "critical",
              confidence: "low",
              explanation: "No context cancellation detected",
              module: "internal/orders",
              entity: "internal/orders.Simple",
            },
          },
        ],
      },
    ],
  };
}

describe("stage 42: rich snapshots and 4 new read-only MCP tools", () => {
  it("flattens SARIF, formats time estimates, and detects hotspot functions", () => {
    const findings = flattenSarif(sampleRichSarif());
    assert.equal(findings.length, 3);
    assert.deepEqual(findings[0], {
      ruleId: "ALG001",
      ruleTitle: "Nested loop search",
      category: "Algorithms",
      level: "warning",
      severity: "major",
      confidence: "high",
      message: "Quadratic loop over orders",
      explanation: "Nested loop scans slice inside slice",
      file: "internal/orders/service.go",
      startLine: 30,
      endLine: 45,
      module: "internal/orders",
      entity: "internal/orders.MatchItems",
      measured: { value: 2, threshold: 2, metric: "timeDegree" },
    });
    assert.equal(findings[1].ruleTitle, "ALG002");
    assert.equal(findings[1].category, "Other");

    assert.equal(formatTimeEstimate(undefined), "unknown");
    assert.equal(formatTimeEstimate({ timeDegree: 0 }), "O(1)");
    assert.equal(formatTimeEstimate({ timeDegree: 1 }), "O(n)");
    assert.equal(formatTimeEstimate({ timeDegree: 2, timeLogFactor: 1 }), "O(n^2 log n)");
    assert.equal(formatTimeEstimate({ timeDegree: 1, timeLogFactor: 2 }), "O(n log^2 n)");
    assert.equal(formatTimeEstimate({ timeExponential: 1 }), "exponential");
    assert.equal(formatTimeEstimate({ timeDegree: 1, spaceDegree: 2, allocationDepth: 1 }), "O(n), space O(n^2), alloc depth 1");

    const goFacts = sampleRichGoFacts();
    assert.equal(isHotspotFunction(goFacts.functions[0], []), true); // timeDegree 2 + allocationDepth 1
    assert.equal(isHotspotFunction(goFacts.functions[1], []), false); // simple O(n)
    assert.equal(isHotspotFunction(goFacts.functions[2], [findings[1]]), true); // ALG002 finding
    assert.equal(isHotspotFunction(goFacts.functions[2], []), false); // O(n log n) without ALG finding
    assert.equal(isHotspotFunction(goFacts.functions[3], []), true); // timeExponential 1
  });

  it("serves iris_findings, iris_functions, iris_hotspots, iris_paradigms, and argument aliases", async () => {
    const goRaw = sampleRichGoFacts();
    const goFindings = flattenSarif(sampleRichSarif());
    const pyRaw: IrisFacts = {
      schemaVersion: "1.3.0",
      analyzer: { name: "iris-python", version: "0.1.0", language: "python" },
      files: [{ path: "app.py", loc: 20, lines: 25, module: "app" }],
      modules: [{ id: "app", name: "app", files: ["app.py"], loc: 20, activeParadigms: ["procedural"], paradigmEvidence: [] }],
      types: [],
      functions: [
        {
          id: "app.run",
          name: "run",
          module: "app",
          kind: "function",
          location: { file: "app.py", startLine: 1, endLine: 10 },
          metrics: { cyclomatic: 3, lines: 10, timeDegree: 1 },
        },
      ],
      dependencies: [],
      skippedRules: [],
    };
    const pyFindings: RichFinding[] = [
      {
        ruleId: "ALG001",
        ruleTitle: "Nested loop",
        category: "Algorithms",
        level: "warning",
        confidence: "high",
        message: "Quadratic loop in python",
        explanation: "Loop inside loop",
        file: "app.py",
        startLine: 2,
        endLine: 8,
        module: "app",
        entity: "app.run",
      },
    ];

    const workspace: WorkspaceMcpSnapshot = {
      runs: [
        { language: "go", facts: mapIrisToAineFacts(goRaw, { scanBindings: false }), rawFacts: goRaw, findings: goFindings },
        { language: "python", facts: mapIrisToAineFacts(pyRaw, { scanBindings: false }), rawFacts: pyRaw, findings: pyFindings },
      ],
    };

    const server = createMcpServer(async () => workspace, { profile: "facts-readonly" });
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const resp = await server.handleRequest({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      });
      const res = resp?.result as { isError?: boolean; content: { text: string }[] };
      return { isError: res.isError === true, data: res.isError ? res.content[0].text : JSON.parse(res.content[0].text) };
    };

    // iris_findings filtering + pagination
    const allFindings = await call("iris_findings");
    assert.equal(allFindings.data.total, 4);
    assert.equal(allFindings.data.note, undefined);
    // sorted by file, startLine, ruleId, language
    assert.equal(allFindings.data.findings[0].file, "app.py");

    const highFindings = await call("iris_findings", { confidence: "high" });
    assert.equal(highFindings.data.total, 2);
    const goAlg = await call("iris_findings", { language: "go", ruleId: "ALG001", moduleId: "internal/orders" });
    assert.equal(goAlg.data.total, 1);
    assert.equal(goAlg.data.findings[0].entity, "internal/orders.MatchItems");

    const modAlias = await call("iris_findings", { module: "internal/billing" });
    assert.equal(modAlias.data.total, 1);
    assert.equal(modAlias.data.findings[0].ruleId, "ALG002");

    const pagedFindings = await call("iris_findings", { limit: 2, offset: 1 });
    assert.equal(pagedFindings.data.total, 4);
    assert.equal(pagedFindings.data.count, 2);
    assert.equal(pagedFindings.data.hasMore, true);

    const badLevel = await call("iris_findings", { level: "critical" });
    assert.equal(badLevel.isError, true);

    // iris_functions sorting + moduleId + pagination
    const funcsByCyc = await call("iris_functions", { sortBy: "cyclomatic" });
    assert.equal(funcsByCyc.data.total, 5);
    assert.equal(funcsByCyc.data.sortBy, "cyclomatic");
    assert.equal(funcsByCyc.data.functions[0].id, "internal/billing.Search");
    assert.equal(funcsByCyc.data.functions[0].metrics.cyclomatic, 12);

    const simpleFn = funcsByCyc.data.functions.find((f: { id: string }) => f.id === "internal/orders.Simple");
    assert.equal(simpleFn.endLine, 69); // 65 + lines(5) - 1
    assert.equal(simpleFn.timeEstimate, "O(n)");

    const funcsPage = await call("iris_functions", { moduleId: "internal/orders", limit: 1, offset: 0 });
    assert.equal(funcsPage.data.total, 2);
    assert.equal(funcsPage.data.count, 1);
    assert.equal(funcsPage.data.hasMore, true);
    assert.equal(funcsPage.data.functions[0].id, "internal/orders.MatchItems");

    // iris_hotspots: Backtrack (exp), MatchItems (n^2 + alloc), Search (ALG002), app.run (ALG001); Simple excluded
    const hotspots = await call("iris_hotspots");
    assert.match(hotspots.data.note, /Static estimates from the shape of the code/);
    assert.equal(hotspots.data.total, 4);
    assert.equal(hotspots.data.functions[0].id, "internal/billing.Backtrack");
    assert.equal(hotspots.data.functions[0].timeEstimate, "exponential");
    assert.equal(hotspots.data.functions[1].id, "internal/orders.MatchItems");
    assert.equal(hotspots.data.functions[1].findings.length, 1);
    assert.ok(!hotspots.data.functions.some((f: { id: string }) => f.id === "internal/orders.Simple"));

    // iris_paradigms: pagination + skippedRules filtering
    const paradigmsAll = await call("iris_paradigms", { limit: 2, offset: 0 });
    assert.equal(paradigmsAll.data.total, 3);
    assert.equal(paradigmsAll.data.count, 2);
    assert.equal(paradigmsAll.data.hasMore, true);
    assert.equal(paradigmsAll.data.skippedRules.length, 2);

    const paradigmsBilling = await call("iris_paradigms", { language: "go", module: "internal/billing" });
    assert.equal(paradigmsBilling.data.total, 1);
    assert.deepEqual(paradigmsBilling.data.modules[0].activeParadigms, ["functional"]);
    assert.equal(paradigmsBilling.data.modules[0].evidence[0].kind, "fp.higher-order-functions");
    assert.equal(paradigmsBilling.data.skippedRules.length, 1);
    assert.equal(paradigmsBilling.data.skippedRules[0].ruleId, "OOP001");

    // Backwards-compatible aliases
    const depsAlias = await call("iris_dependencies", { language: "go", target: "internal/billing" });
    assert.equal(depsAlias.isError, false);
    assert.equal(depsAlias.data.module.id, "internal/billing");
    assert.equal(depsAlias.data.incoming.length, 1);

    const depsMissing = await call("iris_dependencies", { language: "go" });
    assert.equal(depsMissing.isError, true);

    const typesAlias = await call("iris_types", { language: "go", module: "internal/orders" });
    assert.equal(typesAlias.isError, false);
    assert.equal(typesAlias.data.count, 1);
    assert.equal(typesAlias.data.types[0].name, "Service");
  });

  it("degrades gracefully with total: 0 and note on minimal iris-facts 1.0.0", async () => {
    const server = createMcpServer(async () => sampleAineFacts(), { profile: "facts-readonly" });
    const call = async (name: string) => {
      const resp = await server.handleRequest({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: {} },
      });
      const res = resp?.result as { isError?: boolean; content: { text: string }[] };
      assert.equal(res.isError, undefined);
      return JSON.parse(res.content[0].text);
    };

    const findings = await call("iris_findings");
    assert.equal(findings.total, 0);
    assert.deepEqual(findings.findings, []);
    assert.ok(typeof findings.note === "string" && findings.note.length > 0);

    const functions = await call("iris_functions");
    assert.equal(functions.total, 0);
    assert.deepEqual(functions.functions, []);
    assert.ok(typeof functions.note === "string" && functions.note.length > 0);

    const hotspots = await call("iris_hotspots");
    assert.equal(hotspots.total, 0);
    assert.deepEqual(hotspots.functions, []);
    assert.match(hotspots.note, /Static estimates/);
    assert.match(hotspots.note, /1\.0\.0/);

    const paradigms = await call("iris_paradigms");
    assert.equal(paradigms.total, 0);
    assert.deepEqual(paradigms.modules, []);
    assert.deepEqual(paradigms.skippedRules, []);
    assert.ok(typeof paradigms.note === "string" && paradigms.note.length > 0);
  });

  it("loads <lang>.facts.json with BOM-prefixed <lang>.sarif and <lang>.findings.json in CLI --snapshot", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "iris-rich-snap-"));
    try {
      const goFacts = sampleRichGoFacts();
      const pyFacts: IrisFacts = {
        schemaVersion: "1.3.0",
        analyzer: { name: "iris-python", version: "0.1.0", language: "python" },
        files: [{ path: "app.py", loc: 10, lines: 12, module: "app" }],
        modules: [{ id: "app", name: "app", files: ["app.py"], loc: 10, activeParadigms: ["procedural"], paradigmEvidence: [] }],
        types: [],
        functions: [],
        dependencies: [],
        skippedRules: [],
      };
      const pyFindings: RichFinding[] = [
        {
          ruleId: "STY001",
          ruleTitle: "Long function",
          category: "Complexity",
          level: "note",
          confidence: "medium",
          message: "Function is long",
          explanation: "Exceeds threshold",
          file: "app.py",
          startLine: 1,
          endLine: 12,
          module: "app",
        },
      ];
      fs.writeFileSync(path.join(tmpDir, "go.facts.json"), "\uFEFF" + JSON.stringify(goFacts), "utf8");
      fs.writeFileSync(path.join(tmpDir, "go.sarif"), "\uFEFF" + JSON.stringify(sampleRichSarif()), "utf8");
      fs.writeFileSync(path.join(tmpDir, "python.facts.json"), JSON.stringify(pyFacts), "utf8");
      fs.writeFileSync(path.join(tmpDir, "python.findings.json"), "\uFEFF" + JSON.stringify(pyFindings), "utf8");

      const origStdin = process.stdin;
      const origStdout = process.stdout;
      const lines: string[] = [];
      const inStream = new PassThrough();
      const outStream = new PassThrough();
      outStream.on("data", (chunk: Buffer) => lines.push(chunk.toString("utf8")));
      Object.defineProperty(process, "stdin", { value: inStream, configurable: true });
      Object.defineProperty(process, "stdout", { value: outStream, configurable: true });
      try {
        inStream.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "iris_findings", arguments: {} } }) + "\n");
        inStream.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "iris_functions", arguments: { language: "go" } } }) + "\n");
        inStream.write(JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "iris_paradigms", arguments: { language: "go" } } }) + "\n");
        inStream.end();
        const code = await cliMain(["mcp", "--snapshot", tmpDir, "--profile", "facts-readonly"]);
        assert.equal(code, 0);
      } finally {
        Object.defineProperty(process, "stdin", { value: origStdin, configurable: true });
        Object.defineProperty(process, "stdout", { value: origStdout, configurable: true });
      }

      const byId = new Map<number, Record<string, any>>();
      for (const raw of lines.join("").trim().split(/\r?\n/)) {
        const msg = JSON.parse(raw);
        byId.set(msg.id, JSON.parse(msg.result.content[0].text));
      }
      assert.equal(byId.get(1)?.total, 4); // 3 from go.sarif + 1 from python.findings.json
      assert.equal(byId.get(2)?.total, 4);
      assert.equal(byId.get(3)?.total, 2);
      assert.equal(byId.get(3)?.skippedRules.length, 2);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
