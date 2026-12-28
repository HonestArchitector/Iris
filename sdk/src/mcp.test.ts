import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeModuleDependencies,
  createMcpServer,
  findModuleCycles,
  MCP_PROTOCOL_VERSION,
  summarizeOverview,
  type AineFacts,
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
