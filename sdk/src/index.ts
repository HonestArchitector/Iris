import { AdapterRegistry, selectPrimaryRun } from "./adapters/registry.ts";
import type {
  AdapterFailure,
  AdapterOptions,
  AdapterRun,
  LanguageAdapter,
  SkippedLanguage,
} from "./adapters/types.ts";
import { validateAineFacts, type AineFacts, type AineResourceBinding } from "./domain/aineFacts.ts";
import type { LayerRules } from "./domain/config.ts";
import type { IrisFacts } from "./domain/irisFacts.ts";
import { mapIrisToAineFacts } from "./transform/mapper.ts";

export { AdapterRegistry, selectPrimaryRun } from "./adapters/registry.ts";
export { NativeIrisAdapter } from "./adapters/nativeAdapter.ts";
export type {
  AdapterFailure,
  AdapterOptions,
  AdapterResult,
  AdapterRun,
  LanguageAdapter,
  SkippedLanguage,
} from "./adapters/types.ts";

export {
  AINE_FACTS_SCHEMA_VERSION,
  validateAineFacts,
  type AineEdge,
  type AineFacts,
  type AineModule,
  type AineResourceBinding,
  type AineSnapshotEnvelope,
  type AineType,
  type AineTypeEdge,
  type AineTypeKind,
} from "./domain/aineFacts.ts";

export {
  loadAineConfig,
  resolveServiceTargets,
  type LayerRules,
  type IrisAineConfig,
  type ResolvedServiceTarget,
  type ServiceConfig,
} from "./domain/config.ts";

export type {
  IrisDependencyFact,
  IrisFacts,
  IrisFileFact,
  IrisFunctionFact,
  IrisLocation,
  IrisModuleFact,
  IrisTypeFact,
} from "./domain/irisFacts.ts";

export { classifyModuleLayer, type StandardLayer } from "./transform/layers.ts";
export { mapIrisToAineFacts, normalizeAineTypeKind, type MapFactsOptions } from "./transform/mapper.ts";
export {
  extractResourceBindings,
  normalizeRedisKeyPrefix,
  type ExtractBindingsOptions,
} from "./transform/resourceBindings.ts";

export {
  AineClient,
  AineHttpError,
  AtlasClient,
  AtlasHttpError,
  type AineClientOptions,
  type AtlasClientOptions,
  type CreateReleaseSnapshotResponse,
  type PublishSnapshotResponse,
} from "./aine/client.ts";

export {
  buildAineDeepLinks,
  buildAtlasDeepLinks,
  buildFocusUrl,
  buildServiceArchitectureUrl,
  type AineDeepLinks,
  type AtlasDeepLinks,
  type FocusLinkOptions,
  type ServiceArchitectureLinkOptions,
} from "./aine/deeplinks.ts";

export {
  computeModuleDependencies,
  findModuleCycles,
  summarizeOverview,
  type ModuleDependencyReport,
  type OverviewSummary,
} from "./mcp/graph.ts";

export {
  createMcpServer,
  MCP_PROTOCOL_VERSION,
  IrisMcpServer,
  type FactsLoader,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type McpToolDefinition,
} from "./mcp/server.ts";

export interface AnalyzeServiceOptions extends AdapterOptions {
  includeTypes?: boolean;
  scanBindings?: boolean;
  layerRules?: LayerRules;
  explicitBindings?: readonly AineResourceBinding[];
  adapters?: LanguageAdapter[];
}

export type CompletenessStatus = "complete" | "partial" | "incomplete";

export interface AnalysisCompleteness {
  status: CompletenessStatus;
  detectedLanguages: string[];
  analyzedLanguages: string[];
  partialLanguages: string[];
  skipped: SkippedLanguage[];
  failures: AdapterFailure[];
}

function uniqueSorted(values: Iterable<string>): string[] {
  return [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Builds a deterministic operational completeness report (D-082, independent of findings/scores per D-021). */
export function buildCompleteness(
  runs: readonly AdapterRun[],
  skipped: readonly SkippedLanguage[],
  failures: readonly AdapterFailure[],
): AnalysisCompleteness {
  const analyzedLanguages = uniqueSorted(runs.map((r) => r.language));
  const partialLanguages = uniqueSorted(runs.filter((r) => r.partial).map((r) => r.language));
  const detectedLanguages = uniqueSorted([
    ...analyzedLanguages,
    ...skipped.map((s) => s.language),
    ...failures.map((f) => f.language),
  ].filter((lang) => lang !== "*"));

  const status: CompletenessStatus = analyzedLanguages.length === 0
    ? "incomplete"
    : partialLanguages.length === 0 && skipped.length === 0 && failures.length === 0
      ? "complete"
      : "partial";

  return {
    status,
    detectedLanguages,
    analyzedLanguages,
    partialLanguages,
    skipped: [...skipped],
    failures: [...failures],
  };
}

export interface AnalyzeServiceResult {
  facts: AineFacts;
  rawFacts: IrisFacts;
  language: string;
  partial: boolean;
  skipped: SkippedLanguage[];
  failures: AdapterFailure[];
  completeness: AnalysisCompleteness;
}

/**
 * High-level SDK entry point: discovers and runs language analyzers on `root`,
 * maps the primary language output to `iris-facts.schema.json` (1.0.0),
 * extracts layers and `resourceBindings`, and validates the result.
 */
export async function analyzeService(options: AnalyzeServiceOptions): Promise<AnalyzeServiceResult> {
  const registry = new AdapterRegistry(options.adapters);
  const { runs, skipped, failures } = await registry.analyze(options);
  const completeness = buildCompleteness(runs, skipped, failures);

  const primary = selectPrimaryRun(runs, options.language);
  if (!primary) {
    const details = [
      ...failures.map((f) => `${f.language}: ${f.message}`),
      ...skipped.map((s) => `${s.language}: ${s.reason}`),
    ];
    throw new Error(
      details.length > 0
        ? `no analyzer produced facts for ${options.root} (${details.join("; ")})`
        : `no supported source files found in ${options.root}`,
    );
  }

  const facts = mapIrisToAineFacts(primary.facts, {
    root: options.root,
    includeTypes: options.includeTypes,
    scanBindings: options.scanBindings,
    layerRules: options.layerRules,
    explicitBindings: options.explicitBindings,
  });

  const invalid = validateAineFacts(facts);
  if (invalid) {
    throw new Error(`generated facts failed schema validation: ${invalid}`);
  }

  return {
    facts,
    rawFacts: primary.facts,
    language: primary.language,
    partial: primary.partial,
    skipped,
    failures,
    completeness,
  };
}
