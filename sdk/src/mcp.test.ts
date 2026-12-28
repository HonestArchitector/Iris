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
  LiveWorkspaceManager,
  MCP_PROTOCOL_VERSION,
  parseGitStatusV2,
  readGitRevision,
  summarizeOverview,
  type AineFacts,
  type IrisFacts,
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
  it("handles initialize, tools/list, and all 7 factual tools including refresh", async () => {
    let loads = 0;
    const server = createMcpServer(async () => {
      loads += 1;
      return sampleAineFacts();
    });

    const init = await server.handleRequest({ jsonrpc: "2.0", id: 1, method: "initialize" });
    assert.equal((init?.result as any)?.protocolVersion, MCP_PROTOCOL_VERSION);

    const list = await server.handleRequest({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const tools = (list?.result as any)?.tools as { name: string }[];
    assert.equal(tools.length, 7);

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
    assert.ok(!tools.some((t: { name: string }) => t.name === "iris_refresh"));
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
