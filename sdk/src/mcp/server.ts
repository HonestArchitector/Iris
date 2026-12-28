import { createInterface } from "node:readline";
import type { AineFacts } from "../domain/aineFacts.ts";
import type { AnalysisCompleteness } from "../index.ts";
import type { GitRevisionInfo } from "./git.ts";
import { computeModuleDependencies, findModuleCycles, summarizeOverview } from "./graph.ts";
import type { FreshnessInfo, RefreshPolicy } from "./watcher.ts";

export type { FreshnessInfo, GitRevisionInfo, RefreshPolicy };

export const MCP_PROTOCOL_VERSION = "2025-06-18";

export type McpProfile = "facts-readonly" | "workspace-live";

export interface McpToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: McpToolAnnotations;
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

export interface WorkspaceMcpRun {
  language: string;
  facts: AineFacts;
  partial?: boolean;
}

export interface WorkspaceMcpSnapshot {
  runs: WorkspaceMcpRun[];
  completeness?: AnalysisCompleteness;
  freshness?: FreshnessInfo;
}

export type FactsLoader = () => Promise<AineFacts>;
export type WorkspaceFactsLoader = () => Promise<WorkspaceMcpSnapshot>;

export interface McpServerOptions {
  version?: string;
  profile?: McpProfile;
  refreshPolicy?: RefreshPolicy;
  watcherEnabled?: boolean;
  /** Returns true when a backing snapshot file/folder changed on disk (facts-readonly auto-reload). */
  hasChanged?: () => boolean;
  /** Returns live freshness metadata (e.g. from LiveWorkspaceManager). */
  getFreshness?: () => FreshnessInfo | undefined;
  /** Optional managed refresh handler (e.g. LiveWorkspaceManager.getSnapshot). */
  refresh?: (forceFull: boolean) => Promise<WorkspaceMcpSnapshot>;
  /** Called after serveStdio() drains and shuts down. */
  onClose?: () => void;
}

export class McpToolInputError extends Error {}

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

const READ_ANNOTATIONS: McpToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const REFRESH_ANNOTATIONS: McpToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

const languageProperty = {
  type: "string",
  description: "Optional language filter (e.g. go, typescript, python, rust).",
};

const limitProperty = {
  type: "integer",
  minimum: 1,
  maximum: MAX_LIMIT,
  description: `Maximum number of items to return (default ${DEFAULT_LIMIT}, max ${MAX_LIMIT}).`,
};

const offsetProperty = {
  type: "integer",
  minimum: 0,
  description: "Zero-based item offset for pagination (default 0).",
};

const TOOLS: readonly McpToolDefinition[] = [
  {
    name: "iris_overview",
    description: "Returns a factual architectural summary across all analyzed languages (or one filtered language): layer distribution, module/edge/type/binding/cycle counts, and operational completeness (no scores or verdicts).",
    inputSchema: {
      type: "object",
      properties: {
        language: languageProperty,
      },
      additionalProperties: false,
    },
    annotations: READ_ANNOTATIONS,
  },
  {
    name: "iris_modules",
    description: "Lists architectural modules with language, layer, file count, LOC, and incoming/outgoing edge counts. Supports filtering by language, layer, substring query, and pagination.",
    inputSchema: {
      type: "object",
      properties: {
        language: languageProperty,
        layer: { type: "string", description: "Filter by layer name (e.g. api, application, domain, infrastructure)." },
        query: { type: "string", description: "Case-insensitive substring filter on module id." },
        limit: limitProperty,
        offset: offsetProperty,
      },
      additionalProperties: false,
    },
    annotations: READ_ANNOTATIONS,
  },
  {
    name: "iris_dependencies",
    description: "Returns direct incoming/outgoing module dependencies and paginated transitive blast radius (all modules that depend on the target) for a given moduleId.",
    inputSchema: {
      type: "object",
      required: ["moduleId"],
      properties: {
        moduleId: { type: "string", description: "Exact module id from iris_modules." },
        language: languageProperty,
        limit: limitProperty,
        offset: offsetProperty,
      },
      additionalProperties: false,
    },
    annotations: READ_ANNOTATIONS,
  },
  {
    name: "iris_cycles",
    description: "Lists all module dependency cycles (strongly connected components with more than one module) across all analyzed languages. Supports language filter and pagination.",
    inputSchema: {
      type: "object",
      properties: {
        language: languageProperty,
        limit: limitProperty,
        offset: offsetProperty,
      },
      additionalProperties: false,
    },
    annotations: READ_ANNOTATIONS,
  },
  {
    name: "iris_types",
    description: "Lists types/classes/interfaces/structs and their inter-type edges across analyzed languages. Supports filtering by language, moduleId, name query, and pagination.",
    inputSchema: {
      type: "object",
      properties: {
        language: languageProperty,
        moduleId: { type: "string", description: "Exact module id to inspect." },
        query: { type: "string", description: "Case-insensitive substring filter on type name or id." },
        limit: limitProperty,
        offset: offsetProperty,
      },
      additionalProperties: false,
    },
    annotations: READ_ANNOTATIONS,
  },
  {
    name: "iris_resource_bindings",
    description: "Lists links between infrastructure resources (Kafka topics, RabbitMQ queues, SQL tables, Redis key prefixes) and code modules/files/symbols. Supports filtering and pagination.",
    inputSchema: {
      type: "object",
      properties: {
        language: languageProperty,
        moduleId: { type: "string", description: "Filter bindings by module id." },
        resourceName: { type: "string", description: "Case-insensitive substring filter on resource name." },
        limit: limitProperty,
        offset: offsetProperty,
      },
      additionalProperties: false,
    },
    annotations: READ_ANNOTATIONS,
  },
  {
    name: "iris_refresh",
    description: "Re-runs the static analysis after code changes and returns the updated multi-language overview (workspace-live profile only).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: REFRESH_ANNOTATIONS,
  },
];

function ordinal(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isWorkspaceSnapshot(value: AineFacts | WorkspaceMcpSnapshot): value is WorkspaceMcpSnapshot {
  return "runs" in value && Array.isArray(value.runs);
}

function defaultFreshness(): FreshnessInfo {
  return {
    analyzedAt: new Date().toISOString(),
    stale: false,
    staleLanguages: [],
    incremental: false,
    git: null,
  };
}

function normalizeSnapshot(value: AineFacts | WorkspaceMcpSnapshot): WorkspaceMcpSnapshot {
  if (isWorkspaceSnapshot(value)) {
    const sortedRuns = [...value.runs].sort((a, b) => ordinal(a.language, b.language));
    return {
      runs: sortedRuns,
      ...(value.completeness ? { completeness: value.completeness } : {}),
      freshness: value.freshness ?? defaultFreshness(),
    };
  }
  const language = value.language ?? "unknown";
  return {
    runs: [{ language, facts: value, partial: false }],
    freshness: defaultFreshness(),
  };
}

function deriveCompleteness(snapshot: WorkspaceMcpSnapshot): AnalysisCompleteness {
  if (snapshot.completeness) return snapshot.completeness;
  const analyzedLanguages = [...new Set(snapshot.runs.map((r) => r.language))].sort(ordinal);
  const partialLanguages = [...new Set(snapshot.runs.filter((r) => r.partial).map((r) => r.language))].sort(ordinal);
  const status = analyzedLanguages.length === 0
    ? "incomplete"
    : partialLanguages.length === 0
      ? "complete"
      : "partial";
  return {
    status,
    detectedLanguages: analyzedLanguages,
    analyzedLanguages,
    partialLanguages,
    skipped: [],
    failures: [],
  };
}

function parseOptionalString(args: Record<string, unknown>, key: string): string | undefined {
  const raw = args[key];
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (typeof raw !== "string") throw new McpToolInputError(`${key} must be a string`);
  return raw.trim();
}

function parsePagination(args: Record<string, unknown>): { limit: number; offset: number } {
  const rawLimit = args.limit;
  const rawOffset = args.offset;
  let limit = DEFAULT_LIMIT;
  let offset = 0;

  if (rawLimit !== undefined && rawLimit !== null) {
    if (typeof rawLimit !== "number" || !Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > MAX_LIMIT) {
      throw new McpToolInputError(`limit must be an integer between 1 and ${MAX_LIMIT}`);
    }
    limit = rawLimit;
  }
  if (rawOffset !== undefined && rawOffset !== null) {
    if (typeof rawOffset !== "number" || !Number.isInteger(rawOffset) || rawOffset < 0) {
      throw new McpToolInputError("offset must be a non-negative integer");
    }
    offset = rawOffset;
  }
  return { limit, offset };
}

function paginate<T>(items: readonly T[], args: Record<string, unknown>): {
  total: number;
  count: number;
  offset: number;
  limit: number;
  hasMore: boolean;
  items: T[];
} {
  const { limit, offset } = parsePagination(args);
  const slice = items.slice(offset, offset + limit);
  return {
    total: items.length,
    count: slice.length,
    offset,
    limit,
    hasMore: offset + slice.length < items.length,
    items: slice,
  };
}

function filterRuns(snapshot: WorkspaceMcpSnapshot, language: string | undefined): WorkspaceMcpRun[] {
  if (!language) return snapshot.runs;
  const wanted = language.toLowerCase();
  return snapshot.runs.filter((r) => r.language.toLowerCase() === wanted);
}

function buildOverview(snapshot: WorkspaceMcpSnapshot, freshness: FreshnessInfo, language?: string) {
  const selected = filterRuns(snapshot, language);
  const languages = selected.map((run) => ({
    ...summarizeOverview(run.facts),
    language: run.language,
    ...(run.partial ? { partial: true } : {}),
  }));

  const counts = {
    modules: 0,
    edges: 0,
    types: 0,
    typeEdges: 0,
    resourceBindings: 0,
    cycles: 0,
  };
  const layerMap = new Map<string, number>();

  for (const item of languages) {
    counts.modules += item.counts.modules;
    counts.edges += item.counts.edges;
    counts.types += item.counts.types;
    counts.typeEdges += item.counts.typeEdges;
    counts.resourceBindings += item.counts.resourceBindings;
    counts.cycles += item.counts.cycles;
    for (const [k, v] of Object.entries(item.layers)) {
      layerMap.set(k, (layerMap.get(k) ?? 0) + v);
    }
  }

  const layers: Record<string, number> = {};
  for (const key of [...layerMap.keys()].sort(ordinal)) {
    layers[key] = layerMap.get(key)!;
  }

  return {
    schemaVersion: selected[0]?.facts.schemaVersion ?? "1.0.0",
    language: selected.length === 1 ? selected[0].language : null,
    languages,
    counts,
    layers,
    completeness: deriveCompleteness(snapshot),
    freshness,
  };
}

function toolsForProfile(profile: McpProfile): McpToolDefinition[] {
  if (profile === "facts-readonly") {
    return TOOLS.filter((tool) => tool.name !== "iris_refresh");
  }
  return [...TOOLS];
}

/**
 * Zero-dependency MCP server exposing strictly factual architectural data
 * from `iris-facts.schema.json` (1.0.0) across one or more languages over stdio JSON-RPC 2.0.
 */
export class IrisMcpServer {
  private readonly loadFacts: FactsLoader | WorkspaceFactsLoader;
  private cached: WorkspaceMcpSnapshot | undefined;
  private inflight: Promise<WorkspaceMcpSnapshot> | undefined;
  private readonly serverInfo: { name: string; version: string };
  private readonly profile: McpProfile;
  private readonly refreshPolicy: RefreshPolicy;
  private readonly watcherEnabled: boolean;
  private readonly hasChanged?: () => boolean;
  private readonly getFreshnessFn?: () => FreshnessInfo | undefined;
  private readonly refreshHandler?: (forceFull: boolean) => Promise<WorkspaceMcpSnapshot>;
  private readonly onClose?: () => void;

  constructor(loadFacts: FactsLoader | WorkspaceFactsLoader, optionsOrVersion: string | McpServerOptions = "0.1.0") {
    const opts: McpServerOptions = typeof optionsOrVersion === "string"
      ? { version: optionsOrVersion }
      : optionsOrVersion;
    this.loadFacts = loadFacts;
    this.serverInfo = { name: "iris-sdk", version: opts.version ?? "0.1.0" };
    this.profile = opts.profile ?? "workspace-live";
    this.refreshPolicy = this.profile === "facts-readonly"
      ? "manual"
      : (opts.refreshPolicy ?? "lazy");
    this.watcherEnabled = this.profile === "facts-readonly"
      ? false
      : (opts.watcherEnabled ?? false);
    this.hasChanged = opts.hasChanged;
    this.getFreshnessFn = opts.getFreshness;
    this.refreshHandler = opts.refresh;
    this.onClose = opts.onClose;
  }

  /** Replaces the cached snapshot (used by eager background watcher refreshes). */
  updateSnapshot(snapshot: WorkspaceMcpSnapshot): void {
    this.cached = normalizeSnapshot(snapshot);
  }

  private resolveFreshness(snapshot: WorkspaceMcpSnapshot): FreshnessInfo {
    return this.getFreshnessFn?.() ?? snapshot.freshness ?? defaultFreshness();
  }

  private async getSnapshot(forceRefresh: boolean = false): Promise<WorkspaceMcpSnapshot> {
    if (this.refreshHandler) {
      if (forceRefresh) {
        const refreshed = normalizeSnapshot(await this.refreshHandler(true));
        this.cached = refreshed;
        return refreshed;
      }
      if (!this.cached) {
        const loaded = normalizeSnapshot(await this.refreshHandler(false));
        this.cached = loaded;
        return loaded;
      }
      const isStale = Boolean(this.getFreshnessFn?.()?.stale || this.hasChanged?.());
      if (this.refreshPolicy === "lazy" && isStale) {
        const refreshed = normalizeSnapshot(await this.refreshHandler(false));
        this.cached = refreshed;
        return refreshed;
      }
      return this.cached;
    }

    const changed = !forceRefresh && this.cached !== undefined && Boolean(this.hasChanged?.());
    if (!this.cached || forceRefresh || changed) {
      if (this.inflight) return this.inflight;
      const promise = (async () => {
        const loaded = await this.loadFacts();
        const normalized = normalizeSnapshot(loaded);
        this.cached = normalized;
        return normalized;
      })();
      this.inflight = promise;
      try {
        return await promise;
      } finally {
        if (this.inflight === promise) this.inflight = undefined;
      }
    }
    return this.cached;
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
              capabilities: {
                tools: {},
                experimental: {
                  irisProfile: {
                    profile: this.profile,
                    sourceAccess: false,
                    subprocessExecution: this.profile === "workspace-live",
                  },
                  irisRefresh: {
                    policy: this.refreshPolicy,
                    watcher: this.watcherEnabled,
                  },
                },
              },
              serverInfo: this.serverInfo,
              instructions: this.profile === "facts-readonly"
                ? "Iris MCP server (profile: facts-readonly). Exposes strictly factual multi-language architecture data from pre-generated snapshots with zero source-file access and zero subprocess execution."
                : "Iris MCP server (profile: workspace-live). Exposes strictly factual multi-language architecture data with analyzer refresh and zero unrestricted source-file access.",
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
          return { jsonrpc: "2.0", id, result: { tools: toolsForProfile(this.profile) } };

        case "tools/call": {
          if (isNotification) return undefined;
          const params = req.params ?? {};
          const name = typeof params.name === "string" ? params.name : "";
          const args = (params.arguments && typeof params.arguments === "object"
            ? params.arguments
            : {}) as Record<string, unknown>;
          try {
            const payload = await this.callTool(name, args);
            return {
              jsonrpc: "2.0",
              id,
              result: {
                content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
              },
            };
          } catch (err) {
            if (err instanceof McpToolInputError) {
              return {
                jsonrpc: "2.0",
                id,
                result: {
                  content: [{ type: "text", text: err.message }],
                  isError: true,
                },
              };
            }
            throw err;
          }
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
    if (name === "iris_refresh") {
      if (this.profile === "facts-readonly") {
        throw new McpToolInputError("Tool iris_refresh is disabled in MCP profile facts-readonly");
      }
      const refreshed = await this.getSnapshot(true);
      const freshness = this.resolveFreshness(refreshed);
      return { refreshed: true, overview: buildOverview(refreshed, freshness), freshness };
    }

    const snapshot = await this.getSnapshot(false);
    const freshness = this.resolveFreshness(snapshot);
    const language = parseOptionalString(args, "language");
    const runs = filterRuns(snapshot, language);

    switch (name) {
      case "iris_overview":
        return buildOverview(snapshot, freshness, language);

      case "iris_modules": {
        const layer = parseOptionalString(args, "layer")?.toLowerCase() ?? "";
        const query = parseOptionalString(args, "query")?.toLowerCase() ?? "";
        const allModules: Record<string, unknown>[] = [];

        for (const run of runs) {
          const inCounts = new Map<string, number>();
          const outCounts = new Map<string, number>();
          for (const e of run.facts.edges ?? []) {
            outCounts.set(e.from, (outCounts.get(e.from) ?? 0) + 1);
            inCounts.set(e.to, (inCounts.get(e.to) ?? 0) + 1);
          }
          for (const m of run.facts.modules) {
            if (layer && (m.layer ?? "unassigned").toLowerCase() !== layer) continue;
            if (query && !m.id.toLowerCase().includes(query)) continue;
            allModules.push({
              language: run.language,
              ...m,
              incomingEdges: inCounts.get(m.id) ?? 0,
              outgoingEdges: outCounts.get(m.id) ?? 0,
            });
          }
        }

        allModules.sort((a, b) => ordinal(String(a.language), String(b.language)) || ordinal(String(a.id), String(b.id)));
        const page = paginate(allModules, args);
        return {
          total: page.total,
          count: page.count,
          offset: page.offset,
          limit: page.limit,
          hasMore: page.hasMore,
          freshness,
          modules: page.items,
        };
      }

      case "iris_dependencies": {
        const moduleId = parseOptionalString(args, "moduleId");
        if (!moduleId) throw new McpToolInputError("moduleId is required");

        const matches = runs
          .map((run) => ({ language: run.language, report: computeModuleDependencies(run.facts, moduleId) }))
          .filter((m): m is { language: string; report: NonNullable<ReturnType<typeof computeModuleDependencies>> } => Boolean(m.report));

        if (matches.length === 0) {
          throw new McpToolInputError(
            language ? `module not found in language ${language}: ${moduleId}` : `module not found: ${moduleId}`,
          );
        }
        if (matches.length > 1) {
          const langs = matches.map((m) => m.language).join(", ");
          throw new McpToolInputError(`module ${moduleId} exists in multiple languages (${langs}); specify the language argument`);
        }

        const { language: matchedLanguage, report } = matches[0];
        const blastPage = paginate(report.blastRadiusModules, args);
        return {
          language: matchedLanguage,
          module: report.module,
          outgoing: report.outgoing,
          incoming: report.incoming,
          blastRadiusCount: report.blastRadiusCount,
          blastRadiusTotal: blastPage.total,
          offset: blastPage.offset,
          limit: blastPage.limit,
          hasMore: blastPage.hasMore,
          freshness,
          blastRadiusModules: blastPage.items,
        };
      }

      case "iris_cycles": {
        const allCycles: { language: string; size: number; modules: string[] }[] = [];
        for (const run of runs) {
          for (const cycle of findModuleCycles(run.facts)) {
            allCycles.push({ language: run.language, size: cycle.length, modules: cycle });
          }
        }
        allCycles.sort(
          (a, b) => (b.size - a.size) || ordinal(a.language, b.language) || ordinal(a.modules[0] ?? "", b.modules[0] ?? ""),
        );
        const page = paginate(allCycles, args);
        return {
          total: page.total,
          count: page.count,
          offset: page.offset,
          limit: page.limit,
          hasMore: page.hasMore,
          freshness,
          cycles: page.items,
        };
      }

      case "iris_types": {
        const moduleId = parseOptionalString(args, "moduleId") ?? "";
        const query = parseOptionalString(args, "query")?.toLowerCase() ?? "";
        const allTypes: { language: string; id: string; name: string; kind?: string; moduleId: string }[] = [];

        for (const run of runs) {
          for (const t of run.facts.types ?? []) {
            if (moduleId && t.moduleId !== moduleId) continue;
            if (query && !t.name.toLowerCase().includes(query) && !t.id.toLowerCase().includes(query)) continue;
            allTypes.push({ language: run.language, ...t });
          }
        }

        allTypes.sort((a, b) => ordinal(a.language, b.language) || ordinal(a.id, b.id));
        const page = paginate(allTypes, args);
        const pageKeys = new Set(page.items.map((t) => `${t.language}\0${t.id}`));
        const typeEdges: { language: string; from: string; to: string; kind?: string }[] = [];
        for (const run of runs) {
          for (const e of run.facts.typeEdges ?? []) {
            if (pageKeys.has(`${run.language}\0${e.from}`) || pageKeys.has(`${run.language}\0${e.to}`)) {
              typeEdges.push({ language: run.language, ...e });
            }
          }
        }
        typeEdges.sort(
          (a, b) => ordinal(a.language, b.language) || ordinal(a.from, b.from) || ordinal(a.to, b.to),
        );

        return {
          total: page.total,
          count: page.count,
          offset: page.offset,
          limit: page.limit,
          hasMore: page.hasMore,
          freshness,
          types: page.items,
          typeEdges,
        };
      }

      case "iris_resource_bindings": {
        const moduleId = parseOptionalString(args, "moduleId") ?? "";
        const resourceName = parseOptionalString(args, "resourceName")?.toLowerCase() ?? "";
        const allBindings: Record<string, unknown>[] = [];

        for (const run of runs) {
          for (const b of run.facts.resourceBindings ?? []) {
            if (moduleId && b.moduleId !== moduleId) continue;
            if (resourceName && !b.resourceName.toLowerCase().includes(resourceName)) continue;
            allBindings.push({ language: run.language, ...b });
          }
        }

        allBindings.sort(
          (a, b) =>
            ordinal(String(a.language), String(b.language)) ||
            ordinal(String(a.resourceName), String(b.resourceName)) ||
            ordinal(String(a.moduleId), String(b.moduleId)) ||
            ordinal(String(a.filePath ?? ""), String(b.filePath ?? "")),
        );
        const page = paginate(allBindings, args);
        return {
          total: page.total,
          count: page.count,
          offset: page.offset,
          limit: page.limit,
          hasMore: page.hasMore,
          freshness,
          resourceBindings: page.items,
        };
      }

      default:
        throw new McpToolInputError(`unknown tool: ${name}`);
    }
  }

  /**
   * Serves newline-delimited JSON-RPC 2.0 over streams (standard MCP stdio transport).
   * Requests are dispatched concurrently so `ping`, `initialize`, and `tools/list` never
   * block behind an active analyzer run (D-084).
   */
  async serveStdio(
    input: NodeJS.ReadableStream = process.stdin,
    output: NodeJS.WritableStream = process.stdout,
  ): Promise<void> {
    const rl = createInterface({ input, crlfDelay: Infinity });
    const pending = new Set<Promise<void>>();
    const write = (payload: JsonRpcResponse) => {
      output.write(JSON.stringify(payload) + "\n");
    };

    try {
      await new Promise<void>((resolve) => {
        rl.on("line", (rawLine) => {
          const line = rawLine.trim();
          if (!line) return;
          let req: JsonRpcRequest;
          try {
            req = JSON.parse(line) as JsonRpcRequest;
          } catch (err) {
            write({
              jsonrpc: "2.0",
              id: null,
              error: { code: -32700, message: `Parse error: ${err instanceof Error ? err.message : String(err)}` },
            });
            return;
          }
          const task = this.handleRequest(req)
            .then((resp) => {
              if (resp) write(resp);
            })
            .catch((err) => {
              if (req.id !== undefined) {
                write({
                  jsonrpc: "2.0",
                  id: req.id,
                  error: { code: -32000, message: err instanceof Error ? err.message : String(err) },
                });
              }
            })
            .finally(() => {
              pending.delete(task);
            });
          pending.add(task);
        });
        rl.on("close", () => {
          void Promise.allSettled([...pending]).then(() => resolve());
        });
      });
    } finally {
      this.onClose?.();
    }
  }
}

export function createMcpServer(
  loadFacts: FactsLoader | WorkspaceFactsLoader,
  optionsOrVersion?: string | McpServerOptions,
): IrisMcpServer {
  return new IrisMcpServer(loadFacts, optionsOrVersion);
}
