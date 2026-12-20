import type { AtlasEdge, AtlasFacts, AtlasModule } from "../domain/atlasFacts.ts";

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Finds all module dependency cycles (Strongly Connected Components with >1 member)
 * using Tarjan's algorithm. Deterministic Ordinal ordering.
 */
export function findModuleCycles(facts: AtlasFacts): string[][] {
  const adj = new Map<string, string[]>();
  for (const m of facts.modules) adj.set(m.id, []);
  for (const e of facts.edges ?? []) {
    if (e.from === e.to) continue;
    const list = adj.get(e.from);
    if (list && adj.has(e.to)) list.push(e.to);
  }
  for (const list of adj.values()) list.sort(compareStrings);

  let index = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const cycles: string[][] = [];

  const strongConnect = (v: string) => {
    indices.set(v, index);
    lowlink.set(v, index);
    index += 1;
    stack.push(v);
    onStack.add(v);

    for (const w of adj.get(v) ?? []) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const scc: string[] = [];
      while (true) {
        const w = stack.pop()!;
        onStack.delete(w);
        scc.push(w);
        if (w === v) break;
      }
      if (scc.length > 1) {
        scc.sort(compareStrings);
        cycles.push(scc);
      }
    }
  };

  for (const id of [...adj.keys()].sort(compareStrings)) {
    if (!indices.has(id)) strongConnect(id);
  }

  cycles.sort((a, b) => compareStrings(a[0], b[0]));
  return cycles;
}

export interface ModuleDependencyReport {
  module: AtlasModule;
  outgoing: AtlasEdge[];
  incoming: AtlasEdge[];
  blastRadiusCount: number;
  blastRadiusModules: string[];
}

/**
 * Computes direct incoming/outgoing edges and transitive reverse-dependency blast radius
 * for a single module in `AtlasFacts`.
 */
export function computeModuleDependencies(
  facts: AtlasFacts,
  moduleId: string,
): ModuleDependencyReport | undefined {
  const mod = facts.modules.find((m) => m.id === moduleId);
  if (!mod) return undefined;

  const edges = facts.edges ?? [];
  const outgoing = edges.filter((e) => e.from === moduleId);
  const incoming = edges.filter((e) => e.to === moduleId);

  const reverseAdj = new Map<string, string[]>();
  for (const e of edges) {
    if (e.from === e.to) continue;
    const list = reverseAdj.get(e.to) ?? [];
    list.push(e.from);
    reverseAdj.set(e.to, list);
  }

  const visited = new Set<string>([moduleId]);
  const queue: string[] = [moduleId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const dependent of reverseAdj.get(current) ?? []) {
      if (!visited.has(dependent)) {
        visited.add(dependent);
        queue.push(dependent);
      }
    }
  }
  visited.delete(moduleId);
  const blastRadiusModules = [...visited].sort(compareStrings);

  return {
    module: mod,
    outgoing,
    incoming,
    blastRadiusCount: blastRadiusModules.length,
    blastRadiusModules,
  };
}

export interface OverviewSummary {
  schemaVersion: string;
  language: string | null;
  counts: {
    modules: number;
    edges: number;
    types: number;
    typeEdges: number;
    resourceBindings: number;
    cycles: number;
  };
  layers: Record<string, number>;
}

/** Builds a compact, strictly factual overview of the service architecture. */
export function summarizeOverview(facts: AtlasFacts): OverviewSummary {
  const layers: Record<string, number> = {};
  for (const m of facts.modules) {
    const key = m.layer ?? "unassigned";
    layers[key] = (layers[key] ?? 0) + 1;
  }
  const sortedLayers: Record<string, number> = {};
  for (const key of Object.keys(layers).sort(compareStrings)) {
    sortedLayers[key] = layers[key];
  }

  return {
    schemaVersion: facts.schemaVersion,
    language: facts.language ?? null,
    counts: {
      modules: facts.modules.length,
      edges: facts.edges?.length ?? 0,
      types: facts.types?.length ?? 0,
      typeEdges: facts.typeEdges?.length ?? 0,
      resourceBindings: facts.resourceBindings?.length ?? 0,
      cycles: findModuleCycles(facts).length,
    },
    layers: sortedLayers,
  };
}
