import { createInterface } from "node:readline";
import type { AineFacts } from "../domain/aineFacts.ts";
import { computeModuleDependencies, findModuleCycles, summarizeOverview } from "./graph.ts";

export const MCP_PROTOCOL_VERSION = "2025-06-18";

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

export type FactsLoader = () => Promise<AineFacts>;

export interface McpSourceVersion {
  fingerprint: string;
  gitRevision?: string;
}

export interface McpServerOptions {
  /** Optional snapshot version probe. Without it, refresh remains explicit. */
  sourceVersion?: () => McpSourceVersion | Promise<McpSourceVersion>;
}

interface CachedSnapshot {
  facts: AineFacts;
  version?: McpSourceVersion;
}

function sameVersion(a: McpSourceVersion | undefined, b: McpSourceVersion | undefined): boolean {
  return a?.fingerprint === b?.fingerprint && a?.gitRevision === b?.gitRevision;
}

const TOOLS: readonly McpToolDefinition[] = [
  {
    name: "iris_overview",
    description: "Returns a factual architectural summary of the service: language, layer distribution, module/edge/type/binding counts, and cycle count (no scores or verdicts).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "iris_modules",
    description: "Lists architectural modules with layer, file count, LOC, and incoming/outgoing edge counts. Optionally filter by layer or substring query.",
    inputSchema: {
      type: "object",
      properties: {
        layer: { type: "string", description: "Filter by layer name (e.g. api, application, domain, infrastructure)." },
        query: { type: "string", description: "Case-insensitive substring filter on module id." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "iris_dependencies",
    description: "Returns direct incoming/outgoing module dependencies and transitive blast radius (all modules that depend on the target) for a given moduleId.",
    inputSchema: {
      type: "object",
      required: ["moduleId"],
      properties: {
        moduleId: { type: "string", description: "Exact module id from iris_modules." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "iris_cycles",
    description: "Lists all module dependency cycles (strongly connected components with more than one module).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "iris_types",
    description: "Lists types/classes/interfaces/structs and their inter-type edges. Optionally filter by moduleId or name query.",
    inputSchema: {
      type: "object",
      properties: {
        moduleId: { type: "string", description: "Exact module id to inspect." },
        query: { type: "string", description: "Case-insensitive substring filter on type name or id." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "iris_resource_bindings",
    description: "Lists links between infrastructure resources (Kafka topics, RabbitMQ queues, SQL tables, Redis key prefixes) and code modules/files/symbols.",
    inputSchema: {
      type: "object",
      properties: {
        moduleId: { type: "string", description: "Filter bindings by module id." },
        resourceName: { type: "string", description: "Case-insensitive substring filter on resource name." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "iris_refresh",
    description: "Re-runs the static analysis (or reloads facts.json) after code changes and returns the updated architectural overview.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
];

/**
 * Zero-dependency MCP server exposing strictly factual architectural data
 * from `iris-facts.schema.json` (1.0.0) over stdio JSON-RPC 2.0.
 */
export class IrisMcpServer {
  private readonly loadFacts: FactsLoader;
  private cached: CachedSnapshot | undefined;
  private readonly options: McpServerOptions;
  private readonly serverInfo: { name: string; version: string };

  constructor(loadFacts: FactsLoader, version: string = "0.1.0", options: McpServerOptions = {}) {
    this.loadFacts = loadFacts;
    this.options = options;
    this.serverInfo = { name: "iris-sdk", version };
  }

  private async getSnapshot(forceRefresh: boolean = false): Promise<CachedSnapshot> {
    const version = await this.options.sourceVersion?.();
    if (this.cached && !forceRefresh && sameVersion(this.cached.version, version)) {
      return this.cached;
    }

    const facts = await this.loadFacts();
    const after = await this.options.sourceVersion?.();
    if (!sameVersion(version, after)) {
      throw new Error("source changed during analysis; retry the request");
    }
    const snapshot: CachedSnapshot = { facts, version: after };
    this.cached = snapshot;
    return snapshot;
  }

  /** Handles a single JSON-RPC 2.0 request. Returns `undefined` for notifications without `id`. */
  async handleRequest(req: JsonRpcRequest): Promise<JsonRpcResponse | undefined> {
    const id = req.id;
    const isNotification = id === undefined;

    try {
      switch (req.method) {
        case "initialize":
          if (isNotification) return undefined;
          return {
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion: MCP_PROTOCOL_VERSION,
              capabilities: { tools: {} },
              serverInfo: this.serverInfo,
            },
          };

        case "notifications/initialized":
        case "initialized":
          return undefined;

        case "ping":
          if (isNotification) return undefined;
          return { jsonrpc: "2.0", id, result: {} };

        case "tools/list":
          if (isNotification) return undefined;
          return { jsonrpc: "2.0", id, result: { tools: TOOLS } };

        case "tools/call": {
          if (isNotification) return undefined;
          const params = req.params ?? {};
          const name = typeof params.name === "string" ? params.name : "";
          const args = (params.arguments && typeof params.arguments === "object"
            ? params.arguments
            : {}) as Record<string, unknown>;
          const payload = await this.callTool(name, args);
          return {
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
            },
          };
        }

        default:
          if (isNotification) return undefined;
          return {
            jsonrpc: "2.0",
            id,
            error: { code: -32601, message: `Method not found: ${req.method}` },
          };
      }
    } catch (err) {
      if (isNotification) return undefined;
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32000,
          message: err instanceof Error ? err.message : String(err),
        },
      };
    }
  }

  private async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    const { facts, version } = await this.getSnapshot(name === "iris_refresh");
    const result = name === "iris_refresh"
      ? { refreshed: true, overview: summarizeOverview(facts) }
      : this.queryFacts(name, args, facts);
    return version ? { ...result, snapshot: version } : result;
  }

  private queryFacts(name: string, args: Record<string, unknown>, facts: AineFacts): object {
    switch (name) {
      case "iris_overview":
        return summarizeOverview(facts);

      case "iris_modules": {
        const layer = typeof args.layer === "string" ? args.layer.trim().toLowerCase() : "";
        const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
        const inCounts = new Map<string, number>();
        const outCounts = new Map<string, number>();
        for (const e of facts.edges ?? []) {
          outCounts.set(e.from, (outCounts.get(e.from) ?? 0) + 1);
          inCounts.set(e.to, (inCounts.get(e.to) ?? 0) + 1);
        }
        const modules = facts.modules
          .filter((m) => (!layer || (m.layer ?? "unassigned").toLowerCase() === layer))
          .filter((m) => (!query || m.id.toLowerCase().includes(query)))
          .map((m) => ({
            ...m,
            incomingEdges: inCounts.get(m.id) ?? 0,
            outgoingEdges: outCounts.get(m.id) ?? 0,
          }));
        return { count: modules.length, modules };
      }

      case "iris_dependencies": {
        const moduleId = typeof args.moduleId === "string" ? args.moduleId.trim() : "";
        if (!moduleId) throw new Error("moduleId is required");
        const report = computeModuleDependencies(facts, moduleId);
        if (!report) throw new Error(`module not found: ${moduleId}`);
        return report;
      }

      case "iris_cycles": {
        const cycles = findModuleCycles(facts);
        return { count: cycles.length, cycles };
      }

      case "iris_types": {
        const moduleId = typeof args.moduleId === "string" ? args.moduleId.trim() : "";
        const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
        const types = (facts.types ?? [])
          .filter((t) => (!moduleId || t.moduleId === moduleId))
          .filter((t) => (!query || t.name.toLowerCase().includes(query) || t.id.toLowerCase().includes(query)));
        const matchedIds = new Set(types.map((t) => t.id));
        const typeEdges = (facts.typeEdges ?? []).filter(
          (e) => matchedIds.has(e.from) || matchedIds.has(e.to),
        );
        return { count: types.length, types, typeEdges };
      }

      case "iris_resource_bindings": {
        const moduleId = typeof args.moduleId === "string" ? args.moduleId.trim() : "";
        const resourceName = typeof args.resourceName === "string" ? args.resourceName.trim().toLowerCase() : "";
        const bindings = (facts.resourceBindings ?? [])
          .filter((b) => (!moduleId || b.moduleId === moduleId))
          .filter((b) => (!resourceName || b.resourceName.toLowerCase().includes(resourceName)));
        return { count: bindings.length, resourceBindings: bindings };
      }

      default:
        throw new Error(`unknown tool: ${name}`);
    }
  }

  /** Serves newline-delimited JSON-RPC 2.0 over stdin/stdout (standard MCP stdio transport). */
  async serveStdio(): Promise<void> {
    const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
    for await (const rawLine of rl) {
      const line = rawLine.trim();
      if (!line) continue;
      let req: JsonRpcRequest;
      try {
        req = JSON.parse(line) as JsonRpcRequest;
      } catch (err) {
        const errResp: JsonRpcResponse = {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: `Parse error: ${err instanceof Error ? err.message : String(err)}` },
        };
        process.stdout.write(JSON.stringify(errResp) + "\n");
        continue;
      }
      const resp = await this.handleRequest(req);
      if (resp) {
        process.stdout.write(JSON.stringify(resp) + "\n");
      }
    }
  }
}

export function createMcpServer(loadFacts: FactsLoader, version?: string, options?: McpServerOptions): IrisMcpServer {
  return new IrisMcpServer(loadFacts, version, options);
}
