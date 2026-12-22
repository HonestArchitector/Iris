import {
  AINE_FACTS_SCHEMA_VERSION,
  type AineEdge,
  type AineFacts,
  type AineModule,
  type AineResourceBinding,
  type AineType,
  type AineTypeEdge,
  type AineTypeKind,
} from "../domain/aineFacts.ts";
import type { LayerRules } from "../domain/config.ts";
import type { IrisFacts } from "../domain/irisFacts.ts";
import { classifyModuleLayer } from "./layers.ts";
import { extractResourceBindings } from "./resourceBindings.ts";

export interface MapFactsOptions {
  /** Root directory on disk (used for static resourceBindings scanning when `scanBindings` is enabled). */
  root?: string;
  /** Include `types` and `typeEdges` for Modules + Types drill-down (default: true). */
  includeTypes?: boolean;
  /** Scan source files for Kafka/RabbitMQ/SQL/Redis bindings (default: true when `root` is set). */
  scanBindings?: boolean;
  /** Explicit module-to-layer mapping rules. */
  layerRules?: LayerRules;
  /** Explicit resource bindings to merge into `resourceBindings`. */
  explicitBindings?: readonly AineResourceBinding[];
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Normalizes open-set Iris type kinds into the closed enum of `iris-facts.schema.json` (1.0.0). */
export function normalizeAineTypeKind(rawKind: string): AineTypeKind {
  switch (rawKind.toLowerCase()) {
    case "struct":
      return "struct";
    case "interface":
    case "protocol":
    case "trait":
      return "interface";
    case "class":
      return "class";
    case "record":
      return "record";
    case "func":
    case "function":
      return "func";
    default:
      return "type";
  }
}

/**
 * Pure, deterministic transformation from Iris analyzer output (`facts.schema.json` 1.3.0)
 * to the platform-independent All In Eye (AINE) contract (`iris-facts.schema.json` 1.0.0).
 */
export function mapIrisToAineFacts(
  rawFacts: IrisFacts,
  options: MapFactsOptions = {},
): AineFacts {
  const includeTypes = options.includeTypes ?? true;
  const layerRules = options.layerRules ?? {};

  const moduleIds = new Set<string>();
  const modules: AineModule[] = rawFacts.modules
    .map((m) => {
      moduleIds.add(m.id);
      const layer = classifyModuleLayer(m, layerRules);
      return {
        id: m.id,
        ...(layer ? { layer } : {}),
        files: m.files.length,
        loc: m.loc,
      };
    })
    .sort((a, b) => compareStrings(a.id, b.id));

  const typeIds = new Set<string>();
  const types: AineType[] = includeTypes
    ? rawFacts.types
        .filter((t) => moduleIds.has(t.module))
        .map((t) => {
          typeIds.add(t.id);
          return {
            id: t.id,
            name: t.name,
            kind: normalizeAineTypeKind(t.kind),
            moduleId: t.module,
          };
        })
        .sort((a, b) => compareStrings(a.id, b.id))
    : [];

  const edgeKeys = new Set<string>();
  const edges: AineEdge[] = [];
  const typeEdgeKeys = new Set<string>();
  const typeEdges: AineTypeEdge[] = [];

  for (const dep of rawFacts.dependencies) {
    if (dep.external || dep.stdlib) continue;
    if (dep.from === dep.to) continue;

    if (moduleIds.has(dep.from) && moduleIds.has(dep.to)) {
      const key = `${dep.from}|${dep.to}|${dep.kind}`;
      if (!edgeKeys.has(key)) {
        edgeKeys.add(key);
        edges.push({ from: dep.from, to: dep.to, ...(dep.kind ? { kind: dep.kind } : {}) });
      }
    } else if (includeTypes && typeIds.has(dep.from) && typeIds.has(dep.to)) {
      const key = `${dep.from}|${dep.to}|${dep.kind}`;
      if (!typeEdgeKeys.has(key)) {
        typeEdgeKeys.add(key);
        typeEdges.push({ from: dep.from, to: dep.to, ...(dep.kind ? { kind: dep.kind } : {}) });
      }
    }
  }

  edges.sort(
    (a, b) =>
      compareStrings(a.from, b.from) ||
      compareStrings(a.to, b.to) ||
      compareStrings(a.kind ?? "", b.kind ?? ""),
  );

  typeEdges.sort(
    (a, b) =>
      compareStrings(a.from, b.from) ||
      compareStrings(a.to, b.to) ||
      compareStrings(a.kind ?? "", b.kind ?? ""),
  );

  const resourceBindings = extractResourceBindings(rawFacts, {
    root: options.root,
    explicitBindings: options.explicitBindings,
    scanSourceFiles: options.scanBindings,
  });

  return {
    schemaVersion: AINE_FACTS_SCHEMA_VERSION,
    ...(rawFacts.analyzer?.language ? { language: rawFacts.analyzer.language } : {}),
    modules,
    ...(edges.length > 0 ? { edges } : {}),
    ...(includeTypes && types.length > 0 ? { types } : {}),
    ...(includeTypes && typeEdges.length > 0 ? { typeEdges } : {}),
    ...(resourceBindings.length > 0 ? { resourceBindings } : {}),
  };
}
