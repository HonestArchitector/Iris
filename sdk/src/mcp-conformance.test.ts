import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../..");
const sdkCli = path.join(repoRoot, "sdk", "dist", "cli", "index.js");
const extensionMcp = path.join(repoRoot, "extension", "out", "mcp", "server.js");

interface RpcResponse {
  jsonrpc: string;
  id: number | string | null;
  result?: any;
  error?: { code: number; message: string };
}

class StdioMcpClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, (msg: RpcResponse) => void>();
  private nextId = 1;

  constructor(command: string, args: readonly string[]) {
    this.child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const rl = readline.createInterface({ input: this.child.stdout, crlfDelay: Infinity });
    rl.on("line", (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line) as RpcResponse;
      if (typeof msg.id === "number") {
        const resolve = this.pending.get(msg.id);
        if (resolve) {
          this.pending.delete(msg.id);
          resolve(msg);
        }
      }
    });
  }

  request(method: string, params: Record<string, unknown> = {}): Promise<RpcResponse> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP request timed out: ${method}`));
      }, 10_000);
      this.pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }

  async callTool(name: string, args: Record<string, unknown> = {}): Promise<{ isError: boolean; text: string; data: any }> {
    const res = await this.request("tools/call", { name, arguments: args });
    assert.equal(res.error, undefined, `unexpected protocol error for ${name}: ${res.error?.message}`);
    const text: string = res.result?.content?.[0]?.text ?? "";
    const isError = res.result?.isError === true;
    let data: any;
    if (!isError && text) {
      data = JSON.parse(text);
    }
    return { isError, text, data };
  }

  async close(): Promise<void> {
    this.child.stdin.end();
    await new Promise<void>((resolve) => {
      if (this.child.exitCode !== null) return resolve();
      this.child.once("close", () => resolve());
      setTimeout(() => {
        try {
          this.child.kill();
        } catch {
          // ignore
        }
        resolve();
      }, 2_000).unref();
    });
  }
}

function writeRichSnapshot(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });

  const goFacts = {
    schemaVersion: "1.3.0",
    analyzer: { name: "iris-go", version: "0.1.0", language: "go", semantic: true },
    files: [
      { path: "internal/api/handler.go", lines: 40, loc: 30, module: "api", parsed: true },
      { path: "internal/core/engine.go", lines: 80, loc: 65, module: "core", parsed: true },
    ],
    modules: [
      {
        id: "api",
        name: "api",
        files: ["internal/api/handler.go"],
        loc: 30,
        metrics: { ca: 0, ce: 1, instability: 1, abstractness: 0 },
        activeParadigms: ["oop"],
        paradigmEvidence: [{ paradigm: "oop", kind: "methods", count: 2, description: "struct methods" }],
      },
      {
        id: "core",
        name: "core",
        files: ["internal/core/engine.go"],
        loc: 65,
        metrics: { ca: 1, ce: 0, instability: 0, abstractness: 0.5 },
        activeParadigms: ["oop", "concurrency"],
        paradigmEvidence: [{ paradigm: "concurrency", kind: "conc.channels", count: 1, description: "channel usage" }],
      },
    ],
    types: [
      {
        id: "api.Handler",
        name: "Handler",
        module: "api",
        kind: "struct",
        isAbstract: false,
        location: { file: "internal/api/handler.go", startLine: 5 },
        metrics: { cbo: 2, lcom4: 1, dit: 0, wmc: 4 },
      },
      {
        id: "core.Engine",
        name: "Engine",
        module: "core",
        kind: "struct",
        isAbstract: false,
        location: { file: "internal/core/engine.go", startLine: 5 },
        metrics: { cbo: 1, lcom4: 1, dit: 0, wmc: 8 },
      },
    ],
    functions: [
      {
        id: "api.Handle",
        name: "Handle",
        module: "api",
        kind: "function",
        location: { file: "internal/api/handler.go", startLine: 15, endLine: 30 },
        metrics: { cyclomatic: 3, maxNesting: 1, lines: 16, timeDegree: 1, spaceDegree: 0, allocationDepth: 0 },
      },
      {
        id: "core.RunLoop",
        name: "RunLoop",
        module: "core",
        kind: "function",
        location: { file: "internal/core/engine.go", startLine: 20, endLine: 60 },
        metrics: { cyclomatic: 11, maxNesting: 3, lines: 41, timeDegree: 2, spaceDegree: 1, allocationDepth: 1 },
      },
    ],
    dependencies: [
      { from: "api", to: "core", kind: "import", phase: "runtime", count: 1 },
      { from: "core", to: "api", kind: "import", phase: "runtime", count: 1 },
    ],
    cycles: [{ level: "module", members: ["api", "core"] }],
    health: { score: 82, categories: [], explanation: ["demo"] },
    skippedRules: [{ ruleId: "FUN001", module: "api", reason: "paradigm-not-detected", message: "no functional evidence" }],
    diagnostics: [],
  };

  const goSarif = {
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "iris-go",
            version: "0.1.0",
            rules: [
              { id: "ALG001", name: "Quadratic loop", properties: { category: "Performance" } },
              { id: "CC001", name: "High complexity", properties: { category: "CleanCode" } },
            ],
          },
        },
        results: [
          {
            ruleId: "ALG001",
            level: "warning",
            message: { text: "Nested loop over slice" },
            locations: [{ physicalLocation: { artifactLocation: { uri: "internal/core/engine.go" }, region: { startLine: 25, endLine: 35 } } }],
            properties: { severity: "major", confidence: "high", explanation: "O(n^2) shape", module: "core", entity: "core.RunLoop" },
          },
          {
            ruleId: "CC001",
            level: "warning",
            message: { text: "Cyclomatic complexity 11" },
            locations: [{ physicalLocation: { artifactLocation: { uri: "internal/core/engine.go" }, region: { startLine: 20, endLine: 60 } } }],
            properties: { severity: "minor", confidence: "high", explanation: "exceeds sensitivity threshold", module: "core", entity: "core.RunLoop" },
          },
          {
            ruleId: "CC001",
            level: "note",
            message: { text: "Mild nesting" },
            locations: [{ physicalLocation: { artifactLocation: { uri: "internal/api/handler.go" }, region: { startLine: 15, endLine: 20 } } }],
            properties: { severity: "info", confidence: "low", explanation: "heuristic note", module: "api", entity: "api.Handle" },
          },
        ],
      },
    ],
  };

  const pyFacts = {
    schemaVersion: "1.3.0",
    analyzer: { name: "iris-python", version: "0.1.0", language: "python", semantic: false },
    files: [{ path: "assistant/bot.py", lines: 30, loc: 22, module: "assistant.bot", parsed: true }],
    modules: [
      {
        id: "assistant.bot",
        name: "bot",
        files: ["assistant/bot.py"],
        loc: 22,
        metrics: { ca: 0, ce: 0, instability: null, abstractness: 0 },
        activeParadigms: ["oop"],
        paradigmEvidence: [],
      },
    ],
    types: [
      {
        id: "assistant.bot.Bot",
        name: "Bot",
        module: "assistant.bot",
        kind: "class",
        isAbstract: false,
        location: { file: "assistant/bot.py", startLine: 1 },
        metrics: { cbo: 0, lcom4: 1, dit: 0, wmc: 2 },
      },
    ],
    functions: [
      {
        id: "assistant.bot.reply",
        name: "reply",
        module: "assistant.bot",
        kind: "function",
        location: { file: "assistant/bot.py", startLine: 10, endLine: 20 },
        metrics: { cyclomatic: 2, maxNesting: 1, lines: 11, timeDegree: 1, spaceDegree: 0, allocationDepth: 0 },
      },
    ],
    dependencies: [],
    cycles: [],
    health: { score: 96, categories: [], explanation: [] },
    skippedRules: [],
    diagnostics: [],
  };

  const pySarif = {
    version: "2.1.0",
    runs: [
      {
        tool: { driver: { name: "iris-python", version: "0.1.0", rules: [{ id: "CC001", name: "Complexity", properties: { category: "CleanCode" } }] } },
        results: [
          {
            ruleId: "CC001",
            level: "note",
            message: { text: "Sample python note" },
            locations: [{ physicalLocation: { artifactLocation: { uri: "assistant/bot.py" }, region: { startLine: 10, endLine: 12 } } }],
            properties: { severity: "info", confidence: "medium", explanation: "demo", module: "assistant.bot", entity: "assistant.bot.reply" },
          },
        ],
      },
    ],
  };

  const summary = {
    completeness: {
      status: "complete",
      detectedLanguages: ["go", "python"],
      analyzedLanguages: ["go", "python"],
      partialLanguages: [],
      skipped: [],
      failures: [],
    },
    freshness: {
      analyzedAt: "2026-12-28T12:00:00.000Z",
      stale: false,
      staleLanguages: [],
      incremental: false,
      git: { commitSha: "abcdef0123456789abcdef0123456789abcdef01", branch: "main", dirty: false },
    },
  };

  fs.writeFileSync(path.join(dir, "go.facts.json"), JSON.stringify(goFacts), "utf8");
  fs.writeFileSync(path.join(dir, "go.sarif"), JSON.stringify(goSarif), "utf8");
  fs.writeFileSync(path.join(dir, "python.facts.json"), JSON.stringify(pyFacts), "utf8");
  fs.writeFileSync(path.join(dir, "python.sarif"), JSON.stringify(pySarif), "utf8");
  fs.writeFileSync(path.join(dir, "summary.json"), JSON.stringify(summary), "utf8");
}

const targets = [
  { name: "sdk", entry: sdkCli, args: (dir: string) => [sdkCli, "mcp", "--snapshot", dir, "--profile", "facts-readonly"] },
  { name: "extension", entry: extensionMcp, args: (dir: string) => [extensionMcp, "--snapshot", dir, "--profile", "facts-readonly"] },
];

describe("shared MCP protocol conformance (D-085, facts-readonly)", () => {
  for (const target of targets) {
    it(`${target.name} MCP server satisfies shared facts-readonly protocol contract`, async (t) => {
      if (target.name === "extension" && !fs.existsSync(target.entry) && process.env.IRIS_REQUIRE_EXTENSION_MCP !== "1") {
        t.skip("extension/out/mcp/server.js not built (standalone SDK test)");
        return;
      }
      assert.ok(fs.existsSync(target.entry), `built server not found: ${target.entry}`);
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `iris-mcp-conf-${target.name}-`));
      writeRichSnapshot(tmp);

      const client = new StdioMcpClient(process.execPath, target.args(tmp));
      try {
        const init = await client.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "conformance", version: "1.0.0" } });
        assert.equal(init.result.protocolVersion, "2025-06-18");
        assert.equal(init.result.capabilities.experimental.irisProfile.profile, "facts-readonly");
        assert.equal(init.result.capabilities.experimental.irisProfile.sourceAccess, false);
        assert.equal(init.result.capabilities.experimental.irisProfile.subprocessExecution, false);

        const ping = await client.request("ping");
        assert.deepEqual(ping.result, {});

        const list = await client.request("tools/list");
        const tools = list.result.tools as { name: string; annotations?: Record<string, boolean> }[];
        const names = new Set(tools.map((t) => t.name));

        for (const forbidden of ["iris_source", "iris_changes", "iris_refresh"]) {
          assert.equal(names.has(forbidden), false, `${target.name} must hide ${forbidden} in facts-readonly`);
        }
        for (const required of [
          "iris_overview",
          "iris_findings",
          "iris_functions",
          "iris_hotspots",
          "iris_paradigms",
          "iris_types",
          "iris_dependencies",
          "iris_cycles",
        ]) {
          assert.equal(names.has(required), true, `${target.name} missing required tool ${required}`);
        }
        for (const tool of tools) {
          assert.ok(tool.annotations, `${target.name} tool ${tool.name} missing annotations`);
          assert.equal(typeof tool.annotations.readOnlyHint, "boolean");
          assert.equal(typeof tool.annotations.destructiveHint, "boolean");
          assert.equal(typeof tool.annotations.idempotentHint, "boolean");
          assert.equal(typeof tool.annotations.openWorldHint, "boolean");
        }

        const overview = await client.callTool("iris_overview");
        assert.equal(overview.isError, false);
        assert.equal(overview.data.freshness.git.commitSha, "abcdef0123456789abcdef0123456789abcdef01");

        const findings = await client.callTool("iris_findings", { confidence: "high", language: "go", limit: 1, offset: 0 });
        assert.equal(findings.isError, false);
        assert.equal(findings.data.total, 2);
        assert.equal(findings.data.count, 1);
        assert.equal(findings.data.hasMore, true);
        assert.equal(findings.data.findings[0].confidence, "high");

        const funcs = await client.callTool("iris_functions", { language: "go", limit: 1, offset: 1 });
        assert.equal(funcs.isError, false);
        assert.equal(funcs.data.total, 2);
        assert.equal(funcs.data.count, 1);
        assert.equal(funcs.data.hasMore, false);

        const hotspots = await client.callTool("iris_hotspots", { language: "go", limit: 10, offset: 0 });
        assert.equal(hotspots.isError, false);
        assert.equal(hotspots.data.total, 1);
        assert.equal(hotspots.data.functions[0].id, "core.RunLoop");

        const paradigms = await client.callTool("iris_paradigms", { language: "go", moduleId: "core", limit: 10, offset: 0 });
        assert.equal(paradigms.isError, false);
        if (target.name === "sdk") {
          assert.equal(paradigms.data.total, 1);
          assert.equal(paradigms.data.modules[0].id, "core");
        } else {
          assert.equal(Array.isArray(paradigms.data), true);
          assert.equal(paradigms.data[0].total, 1);
          assert.equal(paradigms.data[0].modules[0].id, "core");
        }

        const types = await client.callTool("iris_types", { language: "go", moduleId: "core", limit: 1, offset: 0 });
        assert.equal(types.isError, false);
        assert.equal(types.data.total, 1);
        assert.equal(types.data.types[0].id, "core.Engine");

        const cycles = await client.callTool("iris_cycles", { language: "go", limit: 1, offset: 0 });
        assert.equal(cycles.isError, false);
        assert.equal(cycles.data.total, 1);
        assert.equal(cycles.data.count, 1);
        assert.equal(cycles.data.hasMore, false);

        const deps = await client.callTool("iris_dependencies", { moduleId: "core", language: "go", limit: 1, offset: 0 });
        assert.equal(deps.isError, false);
        assert.equal(deps.data.blastRadiusCount, 1);
        assert.equal(deps.data.hasMore, false);

        // Forbidden tool and invalid input must return isError: true rather than protocol crash.
        const forbiddenCall = await client.callTool("iris_source", { file: "internal/core/engine.go" });
        assert.equal(forbiddenCall.isError, true);

        const invalidOffset = await client.callTool("iris_findings", { offset: -1 });
        assert.equal(invalidOffset.isError, true);

        if (target.name === "extension") {
          const gitHotspots = await client.callTool("iris_hotspots", { scope: "changes" });
          assert.equal(gitHotspots.isError, true);
        }
      } finally {
        await client.close();
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    });
  }
});
