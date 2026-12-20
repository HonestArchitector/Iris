import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeModuleDependencies,
  createMcpServer,
  findModuleCycles,
  MCP_PROTOCOL_VERSION,
  summarizeOverview,
  type AtlasFacts,
} from "./index.ts";

function sampleAtlasFacts(): AtlasFacts {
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
    const facts = sampleAtlasFacts();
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
      return sampleAtlasFacts();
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
