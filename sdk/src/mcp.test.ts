import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { factsFileVersion, projectSourceVersion } from "./mcp/sourceVersion.ts";
import { describe, it } from "node:test";
import {
  computeModuleDependencies,
  createMcpServer,
  findModuleCycles,
  MCP_PROTOCOL_VERSION,
  summarizeOverview,
  type AineFacts,
} from "./index.ts";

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
});

describe("mcp/source freshness", () => {
  it("reuses unchanged snapshots and refreshes changed inputs without an explicit tool call", async () => {
    let source = "one";
    let loads = 0;
    const server = createMcpServer(async () => {
      loads += 1;
      return { ...sampleAineFacts(), modules: sampleAineFacts().modules.slice(0, source === "one" ? 1 : 2) };
    }, undefined, { sourceVersion: () => ({ fingerprint: source, gitRevision: "test-revision" }) });
    const overview = async () => {
      const result = await server.handleRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "iris_overview", arguments: {} } });
      assert.ok(result && !result.error);
      return JSON.parse((result.result as any).content[0].text);
    };
    assert.equal((await overview()).counts.modules, 1);
    assert.deepEqual((await overview()).snapshot, { fingerprint: "one", gitRevision: "test-revision" });
    assert.equal(loads, 1);
    source = "two";
    const updated = await overview();
    assert.equal(updated.counts.modules, 2);
    assert.equal(updated.snapshot.fingerprint, "two");
    assert.equal(loads, 2);
  });

  it("does not return a stale snapshot after a failed or racing refresh", async () => {
    let source = "one";
    let mode: "ok" | "failure" | "race" = "ok";
    const server = createMcpServer(async () => {
      if (mode === "failure") throw new Error("failed analysis");
      if (mode === "race") source = "three";
      return sampleAineFacts();
    }, undefined, { sourceVersion: () => ({ fingerprint: source }) });
    const read = () => server.handleRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "iris_overview" } });
    assert.ok(!(await read())?.error);
    source = "two"; mode = "failure";
    assert.match((await read())?.error?.message ?? "", /failed analysis/);
    mode = "race";
    assert.match((await read())?.error?.message ?? "", /changed during analysis/);
    mode = "ok";
    assert.ok(!(await read())?.error);
  });
});

describe("mcp/CLI source version", () => {
  it("detects dirty changes, additions, deletion, config changes and Git revision; ignores excluded files", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "iris-source-version-"));
    try {
      const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "ignore" });
      git("init", "-q");
      const source = path.join(dir, "a.py");
      fs.writeFileSync(source, "x = 1\n");
      git("add", "a.py");
      git("-c", "user.name=Iris Test", "-c", "user.email=test@example.com", "commit", "-qm", "base");
      const initial = projectSourceVersion(dir, ["ignored.py"]);
      assert.match(initial.gitRevision ?? "", /^[a-f0-9]{40}$/);
      assert.deepEqual(projectSourceVersion(dir, ["ignored.py"]), initial);
      fs.writeFileSync(path.join(dir, "ignored.py"), "ignored");
      assert.deepEqual(projectSourceVersion(dir, ["ignored.py"]), initial);
      fs.writeFileSync(source, "x = 2\n");
      const dirty = projectSourceVersion(dir, ["ignored.py"]);
      assert.notEqual(dirty.fingerprint, initial.fingerprint);
      assert.equal(dirty.gitRevision, initial.gitRevision);
      fs.writeFileSync(path.join(dir, "b.py"), "x = 3\n");
      assert.notEqual(projectSourceVersion(dir, ["ignored.py"]).fingerprint, dirty.fingerprint);
      fs.unlinkSync(path.join(dir, "b.py"));
      assert.deepEqual(projectSourceVersion(dir, ["ignored.py"]), dirty);
      git("add", "a.py");
      git("-c", "user.name=Iris Test", "-c", "user.email=test@example.com", "commit", "-qm", "change");
      assert.notEqual(projectSourceVersion(dir, ["ignored.py"]).gitRevision, initial.gitRevision);
      const config = path.join(dir, "iris.json");
      fs.writeFileSync(config, "{}");
      const configBefore = factsFileVersion(config);
      fs.writeFileSync(config, '{"changed":true}');
      assert.notEqual(factsFileVersion(config).fingerprint, configBefore.fingerprint);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it("re-reads changed facts files through the actual stdio CLI and fails closed on invalid files", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "iris-mcp-stdio-"));
    const factsFile = path.join(dir, "facts.json");
    fs.writeFileSync(factsFile, JSON.stringify(sampleAineFacts()));
    const cli = fileURLToPath(new URL("./cli/index.ts", import.meta.url));
    const child = spawn(process.execPath, [cli, "mcp", "--facts", factsFile, "--auto-refresh"], {
      cwd: dir, stdio: ["pipe", "pipe", "inherit"],
    });
    const output = createInterface({ input: child.stdout });
    const call = async () => {
      const next = once(output, "line");
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "iris_overview" } }) + "\n");
      const [line] = await next;
      return JSON.parse(line as string);
    };
    try {
      const first = await call();
      const p1 = JSON.parse(first.result.content[0].text);
      assert.equal(p1.counts.modules, 4);
      const changed = sampleAineFacts();
      changed.modules.push({ id: "new", files: 1, loc: 1 });
      fs.writeFileSync(factsFile, JSON.stringify(changed));
      const second = await call();
      const p2 = JSON.parse(second.result.content[0].text);
      assert.equal(p2.counts.modules, 5);
      assert.notEqual(p2.snapshot.fingerprint, p1.snapshot.fingerprint);
      fs.writeFileSync(factsFile, "invalid");
      assert.ok((await call()).error);
    } finally {
      child.stdin.end();
      await once(child, "exit");
      output.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
