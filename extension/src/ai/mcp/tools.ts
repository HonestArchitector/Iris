// Tools and prompts of the Iris MCP server. Every tool reads the snapshot afresh, so it shows the last analysis.
// Results are deterministic JSON or text; tools never change files.
import fs from "node:fs";
import path from "node:path";
import type { AgentKind } from "../core/agents";
import { DefaultMaxCharacters, buildRequest } from "../core/agents";
import { changes } from "../core/git";
import type { FunctionEntity, Scope, Snapshot, TypeEntity } from "../core/model";
import type { Locale } from "../core/prompts";
import { allFunctions, changedFunctions, lastLine, ordinal, performanceCandidates, timeEstimate } from "../core/select";
import { diffSnapshot } from "../core/snapshot";
import type { AnalysisRun as ScoreRun } from "../../score/core/model";
import { analyse as analyseScore, hubs as scoreHubs } from "../../score/core/score";

export type McpProfile = "full" | "facts-readonly";
export interface ToolAnnotations { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean }
export interface ToolDefinition { name: string; description: string; inputSchema: Record<string, unknown>; annotations: ToolAnnotations }
export interface PromptDefinition { name: string; description: string; arguments: { name: string; description: string; required?: boolean }[] }
export interface ResourceDefinition { uri: string; name: string; description: string; mimeType: string }

const ReadAnnotations: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

/** Tools that read source files directly or invoke git; excluded in facts-readonly (D-083). */
export const SourceAccessTools = new Set(["iris_source", "iris_changes"]);

type Args = Record<string, unknown>;

const scopeProperty = { type: "string", enum: ["changes", "all"], description: "\"changes\": what differs from the base commit (git); \"all\": the whole analyzed root" };
const baseProperty = { type: "string", description: "Commit or branch to compare with; by default the merge base with the default branch" };
const fileProperty = { type: "string", description: "Path relative to the analyzed root, forward slashes" };
const limitProperty = { type: "integer", minimum: 1, description: "Largest number of items to return" };
const offsetProperty = { type: "integer", minimum: 0, description: "Zero-based item offset for pagination (default 0)." };
const languageProperty = { type: "string", description: "Filter by language; all when absent" };

export const tools: ToolDefinition[] = [
  {
    name: "iris_overview",
    description: "Languages, sizes, health scores (statistics, not verdicts) and finding counts per rule of the last Iris analysis.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: ReadAnnotations,
  },
  {
    name: "iris_findings",
    description: "Heuristic findings of Iris with confidence, message and explanation; filter by language, file, module/moduleId, ruleId, category, level or confidence.",
    inputSchema: {
      type: "object",
      properties: {
        language: languageProperty,
        file: fileProperty,
        module: { type: "string", description: "Module id" },
        moduleId: { type: "string", description: "Module id (alias for module)" },
        ruleId: { type: "string" },
        category: { type: "string", description: "Rule category (e.g. CleanCode, Design, Security)" },
        level: { type: "string", enum: ["error", "warning", "note"] },
        confidence: { type: "string", enum: ["high", "medium", "low"] },
        limit: limitProperty,
        offset: offsetProperty,
      },
      additionalProperties: false,
    },
    annotations: ReadAnnotations,
  },
  {
    name: "iris_functions",
    description: "Functions with their metrics (cyclomatic, maxNesting, lines, static time and memory estimates, and others), largest value of a metric first.",
    inputSchema: {
      type: "object",
      properties: {
        language: languageProperty,
        file: fileProperty,
        module: { type: "string", description: "Module id" },
        moduleId: { type: "string", description: "Module id (alias for module)" },
        sortBy: { type: "string", description: "Metric to sort by, cyclomatic by default" },
        limit: limitProperty,
        offset: offsetProperty,
      },
      additionalProperties: false,
    },
    annotations: ReadAnnotations,
  },
  {
    name: "iris_types",
    description: "Types (classes, interfaces, structs, etc.) with their metrics (cbo, lcom4, dit, wmc, fields, methods) and hierarchy, largest value of sortBy first.",
    inputSchema: {
      type: "object",
      properties: {
        language: languageProperty,
        file: fileProperty,
        module: { type: "string", description: "Module id" },
        moduleId: { type: "string", description: "Module id (alias for module)" },
        sortBy: { type: "string", description: "Metric to sort by, cbo by default" },
        limit: limitProperty,
        offset: offsetProperty,
      },
      additionalProperties: false,
    },
    annotations: ReadAnnotations,
  },
  {
    name: "iris_dependencies",
    description: "Incoming and outgoing dependencies of a module or type, plus transitive blast radius (all modules/types that directly or indirectly depend on the target).",
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string", description: "Module id or type id to inspect" },
        moduleId: { type: "string", description: "Module id or type id to inspect (alias for target)" },
        language: languageProperty,
        level: { type: "string", enum: ["module", "type"], description: "Graph granularity: module (default) or type" },
        includeExternal: { type: "boolean", description: "Include external dependencies (false by default)" },
        limit: limitProperty,
        offset: offsetProperty,
      },
      additionalProperties: false,
    },
    annotations: ReadAnnotations,
  },
  {
    name: "iris_cycles",
    description: "Dependency cycles at module or type level, with participating nodes.",
    inputSchema: {
      type: "object",
      properties: {
        level: { type: "string", enum: ["module", "type"], description: "Filter by cycle level; both when absent" },
        language: languageProperty,
        limit: limitProperty,
        offset: offsetProperty,
      },
      additionalProperties: false,
    },
    annotations: ReadAnnotations,
  },
  {
    name: "iris_diff",
    description: "Delta between the current and previous Iris analysis: added and resolved findings, health and cycle changes.",
    inputSchema: {
      type: "object",
      properties: {
        language: languageProperty,
        limit: limitProperty,
      },
      additionalProperties: false,
    },
    annotations: ReadAnnotations,
  },
  {
    name: "iris_paradigms",
    description: "Paradigms active in each module with the evidence found, and the rules skipped because their paradigm is absent.",
    inputSchema: {
      type: "object",
      properties: {
        language: languageProperty,
        module: { type: "string", description: "Module id; all modules when absent" },
        moduleId: { type: "string", description: "Module id (alias for module); all modules when absent" },
        limit: limitProperty,
        offset: offsetProperty,
      },
      additionalProperties: false,
    },
    annotations: ReadAnnotations,
  },
  {
    name: "iris_changes",
    description: "Files and line ranges changed against the base commit, and the analyzed functions they touch.",
    inputSchema: { type: "object", properties: { base: baseProperty }, additionalProperties: false },
    annotations: ReadAnnotations,
  },
  {
    name: "iris_hotspots",
    description: "Functions whose static estimates point at a cost: superlinear or exponential time, growing memory, allocation in loops. Estimates from code shape, not measurements.",
    inputSchema: {
      type: "object",
      properties: {
        scope: scopeProperty,
        base: baseProperty,
        language: languageProperty,
        module: { type: "string", description: "Module id" },
        moduleId: { type: "string", description: "Module id (alias for module)" },
        limit: limitProperty,
        offset: offsetProperty,
      },
      additionalProperties: false,
    },
    annotations: ReadAnnotations,
  },
  {
    name: "iris_score",
    description: "Architectural scores (stability, extensibility, conformance, maintainability, scalability), top score losses with module/component breakdown, and blast-radius hubs (spec/score.md; statistics, not verdicts).",
    inputSchema: {
      type: "object",
      properties: {
        language: languageProperty,
        module: { type: "string", description: "Module id for detailed component breakdown; system summary when absent" },
        limit: limitProperty,
      },
      additionalProperties: false,
    },
    annotations: ReadAnnotations,
  },
  {
    name: "iris_source",
    description: "Lines of a source file under the analyzed root, numbered.",
    inputSchema: { type: "object", properties: { file: fileProperty, startLine: { type: "integer", minimum: 1 }, endLine: { type: "integer", minimum: 1 } }, required: ["file"], additionalProperties: false },
    annotations: ReadAnnotations,
  },
];

/** Returns tools permitted under the requested MCP access profile (D-083). */
export function toolsForProfile(profile: McpProfile): ToolDefinition[] {
  return profile === "facts-readonly" ? tools.filter((t) => !SourceAccessTools.has(t.name)) : tools;
}

const agentArguments = [
  { name: "scope", description: "\"changes\" (default for review) or \"all\" (default for performance)" },
  { name: "base", description: "Commit or branch to compare with; the merge base with the default branch by default" },
  { name: "question", description: "What else to look at or ask" },
];

export const prompts: PromptDefinition[] = [
  { name: "review", description: "Iris Review: agreement of the code with its paradigms and with practices and approaches.", arguments: agentArguments },
  { name: "performance", description: "Iris Performance: speed of functions and ways to optimize them.", arguments: agentArguments },
  { name: "architecture", description: "Iris Architecture: dependency cycles, module stability, blast radius and decomposition.", arguments: agentArguments },
];

export const resources: ResourceDefinition[] = [
  { uri: "iris://overview", name: "Iris Overview", description: "Languages, sizes, cycles, health statistics and finding counts of the last analysis.", mimeType: "application/json" },
  { uri: "iris://findings", name: "Iris Findings", description: "Heuristic findings of the last analysis with confidence and explanations.", mimeType: "application/json" },
  { uri: "iris://cycles", name: "Iris Cycles", description: "Module and type dependency cycles of the last analysis.", mimeType: "application/json" },
  { uri: "iris://diff", name: "Iris Diff", description: "Delta between the current and previous Iris analysis.", mimeType: "application/json" },
  { uri: "iris://score", name: "Iris Score", description: "Architectural scores, scalability, top score losses and blast-radius hubs.", mimeType: "application/json" },
];

export class ToolInputError extends Error {}

function text(value: Args, name: string): string | undefined {
  const v = value[name];
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string") throw new ToolInputError(`${name} must be a string`);
  return v;
}

function count(value: Args, name: string, fallback: number): number {
  const v = value[name] ?? fallback;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1) throw new ToolInputError(`${name} must be a positive integer`);
  return v;
}

function parseOffset(args: Args): number {
  const v = args.offset;
  if (v === undefined || v === null) return 0;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) throw new ToolInputError("offset must be a non-negative integer");
  return v;
}

function paginateSlice<T>(items: T[], limit: number, offset: number): {
  total: number;
  count: number;
  offset: number;
  limit: number;
  hasMore: boolean;
  items: T[];
} {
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

function matchesLanguage(actual: string, wanted: string | undefined): boolean {
  return !wanted || actual.toLowerCase() === wanted.toLowerCase();
}

function scopeOf(value: Args, fallback: Scope): Scope {
  const v = text(value, "scope") ?? fallback;
  if (v !== "changes" && v !== "all") throw new ToolInputError("scope must be \"changes\" or \"all\"");
  return v;
}

const json = (value: unknown) => JSON.stringify(value, null, 2);

const round1 = (value: number | null | undefined): number | null => (typeof value === "number" && Number.isFinite(value) ? Math.round(value * 10) / 10 : null);

function toScoreRun(root: string, run: Snapshot["runs"][number]): ScoreRun {
  return {
    language: run.language,
    root,
    facts: {
      analyzer: run.facts.analyzer,
      files: run.facts.files,
      modules: run.facts.modules,
      types: run.facts.types,
      functions: run.facts.functions,
      dependencies: run.facts.dependencies ?? [],
      cycles: (run.facts.cycles ?? []).map((c) => ({ level: c.level === "module" ? "module" : "type", members: c.members ?? c.nodes ?? [] })),
      health: run.facts.health,
    },
    findings: run.findings.map((f) => ({
      ruleId: f.ruleId,
      category: f.category,
      severity: f.severity ?? (f.level === "error" ? "critical" : f.level === "warning" ? "major" : "minor"),
      confidence: f.confidence,
      message: f.message,
      file: f.file,
      startLine: f.startLine,
      endLine: f.endLine,
      module: f.module,
      entity: f.entity,
    })),
  };
}

function functionSummary(language: string, fn: FunctionEntity) {
  return { language, id: fn.id, name: fn.name, kind: fn.kind ?? "function", file: fn.location.file, startLine: fn.location.startLine, endLine: lastLine(fn.location, fn.metrics.lines), timeEstimate: timeEstimate(fn), metrics: fn.metrics };
}

function typeSummary(language: string, t: TypeEntity) {
  return {
    language,
    id: t.id,
    name: t.name,
    kind: t.kind ?? "type",
    module: t.module,
    ...(t.location ? { file: t.location.file, startLine: t.location.startLine } : {}),
    ...(t.extends?.length ? { extends: t.extends } : {}),
    ...(t.implements?.length ? { implements: t.implements } : {}),
    metrics: t.metrics,
  };
}

function flag(value: Args, name: string, fallback: boolean): boolean {
  const v = value[name];
  if (v === undefined || v === null) return fallback;
  if (typeof v !== "boolean") throw new ToolInputError(`${name} must be a boolean`);
  return v;
}

/** Resolves a dependency endpoint (function, type or module id) to a module or type node id. */
function buildLevelEdges(snapshot: Snapshot, level: "module" | "type", includeExternal: boolean, language?: string) {
  const edges: { language: string; from: string; to: string; kind: string; count: number; external: boolean }[] = [];
  for (const run of snapshot.runs) {
    if (!matchesLanguage(run.language, language)) continue;
    const moduleIds = new Set(run.facts.modules.map((m) => m.id));
    const typeModule = new Map(run.facts.types.map((t) => [t.id, t.module]));
    const typeIds = new Set(run.facts.types.map((t) => t.id));
    const fnModule = new Map(run.facts.functions.map((f) => [f.id, f.module]));
    const fnType = new Map(run.facts.functions.filter((f) => f.type).map((f) => [f.id, f.type!]));
    const resolve = (id: string): string | undefined => {
      if (level === "module") return moduleIds.has(id) ? id : typeModule.get(id) ?? fnModule.get(id);
      return typeIds.has(id) ? id : fnType.get(id);
    };
    const folded = new Map<string, { language: string; from: string; to: string; kind: string; count: number; external: boolean }>();
    for (const d of run.facts.dependencies ?? []) {
      const ext = Boolean(d.external);
      if (ext && !includeExternal) continue;
      const from = resolve(d.from);
      const to = ext ? d.to : resolve(d.to);
      if (!from || !to || from === to) continue;
      const key = `${from}\0${to}\0${d.kind}\0${ext ? 1 : 0}`;
      const existing = folded.get(key);
      if (existing) existing.count += d.count ?? 1;
      else folded.set(key, { language: run.language, from, to, kind: d.kind, count: d.count ?? 1, external: ext });
    }
    edges.push(...folded.values());
  }
  return edges.sort((a, b) => ordinal(a.from, b.from) || ordinal(a.to, b.to) || ordinal(a.kind, b.kind));
}

function computeBlastRadius(edges: { from: string; to: string; external: boolean }[], target: string): string[] {
  const reverse = new Map<string, Set<string>>();
  for (const e of edges) {
    if (e.external) continue;
    let set = reverse.get(e.to);
    if (!set) reverse.set(e.to, (set = new Set()));
    set.add(e.from);
  }
  const visited = new Set<string>();
  const queue = [target];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const dep of reverse.get(cur) ?? []) {
      if (dep === target || visited.has(dep)) continue;
      visited.add(dep);
      queue.push(dep);
    }
  }
  return [...visited].sort(ordinal);
}

/** Runs a tool; a wrong argument throws ToolInputError, a missing snapshot SnapshotError, a git problem GitError. */
export function callTool(name: string, args: Args, snapshot: () => Snapshot, profile: McpProfile = "full"): string {
  switch (name) {
    case "iris_overview": {
      const s = snapshot();
      const diffs = new Map(diffSnapshot(s).map((d) => [d.language, d]));
      return json({
        root: path.basename(s.root),
        ...(s.analyzedAt ? { analyzedAt: s.analyzedAt } : {}),
        ...(s.stale !== undefined ? { stale: s.stale } : {}),
        freshness: {
          analyzedAt: s.analyzedAt ?? null,
          stale: s.stale ?? false,
          staleLanguages: s.staleLanguages ?? [],
          incremental: s.incremental ?? false,
          git: s.git ?? null,
        },
        note: "Statistics and heuristic observations, not verdicts.",
        languages: s.runs.map((run) => {
          const byRule: Record<string, number> = {};
          for (const f of run.findings) byRule[f.ruleId] = (byRule[f.ruleId] ?? 0) + 1;
          const d = diffs.get(run.language);
          return {
            language: run.language,
            files: run.facts.files.length,
            modules: run.facts.modules.length,
            types: run.facts.types.length,
            functions: run.facts.functions.length,
            cycles: run.facts.cycles?.length ?? 0,
            health: run.facts.health,
            findingsByRule: Object.fromEntries(Object.keys(byRule).sort(ordinal).map((k) => [k, byRule[k]])),
            ...(d ? { diff: { added: d.added.length, resolved: d.resolved.length } } : {}),
          };
        }),
      });
    }
    case "iris_findings": {
      const language = text(args, "language");
      const file = text(args, "file");
      const moduleArg = text(args, "module");
      const moduleIdArg = text(args, "moduleId");
      const module = moduleArg ?? moduleIdArg;
      const ruleId = text(args, "ruleId");
      const category = text(args, "category");
      const level = text(args, "level");
      const confidence = text(args, "confidence");
      const limit = count(args, "limit", 200);
      const offset = parseOffset(args);
      const found = snapshot().runs
        .filter((run) => matchesLanguage(run.language, language))
        .flatMap((run) => run.findings.map((f) => ({ language: run.language, ...f })))
        .filter((f) => (!file || f.file === file) && (!module || f.module === module) && (!ruleId || f.ruleId === ruleId)
          && (!category || f.category === category) && (!level || f.level === level) && (!confidence || f.confidence === confidence))
        .sort((a, b) => ordinal(a.file, b.file) || a.startLine - b.startLine || ordinal(a.ruleId, b.ruleId));
      const page = paginateSlice(found, limit, offset);
      return json({ total: page.total, count: page.count, offset: page.offset, limit: page.limit, hasMore: page.hasMore, findings: page.items });
    }
    case "iris_functions": {
      const language = text(args, "language");
      const file = text(args, "file");
      const moduleArg = text(args, "module");
      const moduleIdArg = text(args, "moduleId");
      const module = moduleArg ?? moduleIdArg;
      const sortBy = text(args, "sortBy") ?? "cyclomatic";
      const limit = count(args, "limit", 50);
      const offset = parseOffset(args);
      const found = allFunctions(snapshot())
        .filter((s) => matchesLanguage(s.language, language) && (!file || s.fn.location.file === file) && (!module || s.fn.module === module))
        .sort((a, b) => (b.fn.metrics[sortBy] ?? -Infinity) - (a.fn.metrics[sortBy] ?? -Infinity) || ordinal(a.fn.id, b.fn.id));
      const page = paginateSlice(found, limit, offset);
      return json({ total: page.total, count: page.count, offset: page.offset, limit: page.limit, hasMore: page.hasMore, sortBy, functions: page.items.map((s) => functionSummary(s.language, s.fn)) });
    }
    case "iris_types": {
      const language = text(args, "language");
      const file = text(args, "file");
      const moduleArg = text(args, "module");
      const moduleIdArg = text(args, "moduleId");
      const module = moduleArg ?? moduleIdArg;
      const sortBy = text(args, "sortBy") ?? "cbo";
      const limit = count(args, "limit", 50);
      const offset = parseOffset(args);
      const found = snapshot().runs
        .filter((run) => matchesLanguage(run.language, language))
        .flatMap((run) => run.facts.types.map((t) => ({ language: run.language, t })))
        .filter((x) => (!file || x.t.location?.file === file) && (!module || x.t.module === module))
        .sort((a, b) => (b.t.metrics[sortBy] ?? -Infinity) - (a.t.metrics[sortBy] ?? -Infinity) || ordinal(a.t.id, b.t.id));
      const page = paginateSlice(found, limit, offset);
      return json({ total: page.total, count: page.count, offset: page.offset, limit: page.limit, hasMore: page.hasMore, sortBy, types: page.items.map((x) => typeSummary(x.language, x.t)) });
    }
    case "iris_dependencies": {
      const targetArg = text(args, "target");
      const moduleIdArg = text(args, "moduleId");
      const target = targetArg ?? moduleIdArg;
      if (!target) throw new ToolInputError("target or moduleId is required");
      const language = text(args, "language");
      const levelRaw = text(args, "level") ?? "module";
      if (levelRaw !== "module" && levelRaw !== "type") throw new ToolInputError("level must be \"module\" or \"type\"");
      const includeExternal = flag(args, "includeExternal", false);
      const limit = count(args, "limit", 100);
      const offset = parseOffset(args);
      const edges = buildLevelEdges(snapshot(), levelRaw, includeExternal, language);
      const outgoing = edges.filter((e) => e.from === target);
      const incoming = edges.filter((e) => e.to === target);
      const blastRadius = computeBlastRadius(edges, target);
      const blastPage = paginateSlice(blastRadius, limit, offset);
      return json({
        target,
        level: levelRaw,
        outgoingTotal: outgoing.length,
        incomingTotal: incoming.length,
        outgoing: outgoing.slice(0, limit),
        incoming: incoming.slice(0, limit),
        blastRadiusCount: blastRadius.length,
        offset: blastPage.offset,
        limit: blastPage.limit,
        hasMore: blastPage.hasMore,
        blastRadius: blastPage.items,
      });
    }
    case "iris_cycles": {
      const level = text(args, "level");
      if (level && level !== "module" && level !== "type") throw new ToolInputError("level must be \"module\" or \"type\"");
      const language = text(args, "language");
      const limit = count(args, "limit", 100);
      const offset = parseOffset(args);
      const cycles = snapshot().runs
        .filter((run) => matchesLanguage(run.language, language))
        .flatMap((run) => (run.facts.cycles ?? [])
          .filter((c) => !level || c.level === level)
          .map((c) => {
            const nodes = c.members ?? c.nodes ?? [];
            return { language: run.language, level: c.level, size: nodes.length, nodes };
          }))
        .sort((a, b) => b.size - a.size || ordinal(a.language, b.language) || ordinal(a.nodes[0] ?? "", b.nodes[0] ?? ""));
      const page = paginateSlice(cycles, limit, offset);
      return json({ total: page.total, count: page.count, offset: page.offset, limit: page.limit, hasMore: page.hasMore, cycles: page.items });
    }
    case "iris_diff": {
      const language = text(args, "language");
      const limit = count(args, "limit", 100);
      const s = snapshot();
      const diffs = diffSnapshot(s).filter((d) => matchesLanguage(d.language, language));
      if (!diffs.length) {
        return json({ hasPrevious: false, note: "No previous analysis snapshot available to compare against.", languages: [] });
      }
      return json({
        hasPrevious: true,
        languages: diffs.map((d) => ({
          language: d.language,
          addedTotal: d.added.length,
          resolvedTotal: d.resolved.length,
          unchangedCount: d.unchangedCount,
          healthBefore: d.healthBefore,
          healthAfter: d.healthAfter,
          cyclesBefore: d.cyclesBefore,
          cyclesAfter: d.cyclesAfter,
          added: d.added.slice(0, limit),
          resolved: d.resolved.slice(0, limit),
        })),
      });
    }
    case "iris_paradigms": {
      const language = text(args, "language");
      const moduleArg = text(args, "module");
      const moduleIdArg = text(args, "moduleId");
      const module = moduleArg ?? moduleIdArg;
      const limit = count(args, "limit", 100);
      const offset = parseOffset(args);
      const s = snapshot();
      return json(
        s.runs
          .filter((run) => matchesLanguage(run.language, language))
          .map((run) => {
            const modules = run.facts.modules
              .filter((m) => !module || m.id === module)
              .map((m) => ({ id: m.id, activeParadigms: m.activeParadigms ?? [], evidence: m.paradigmEvidence }));
            const page = paginateSlice(modules, limit, offset);
            return {
              language: run.language,
              total: page.total,
              count: page.count,
              offset: page.offset,
              limit: page.limit,
              hasMore: page.hasMore,
              modules: page.items,
              skippedRules: run.facts.skippedRules.filter((r) => !module || !r.module || r.module === module),
            };
          }),
      );
    }
    case "iris_changes": {
      const s = snapshot();
      const found = changes(s.root, text(args, "base"));
      return json({
        base: found.baseDescription,
        files: found.files,
        functions: changedFunctions(s, found.files).map((sel) => functionSummary(sel.language, sel.fn)),
      });
    }
    case "iris_hotspots": {
      const scope = scopeOf(args, "all");
      if (profile === "facts-readonly" && scope === "changes") {
        throw new ToolInputError('scope "changes" uses git and is disabled in MCP profile facts-readonly');
      }
      const language = text(args, "language");
      const moduleArg = text(args, "module");
      const moduleIdArg = text(args, "moduleId");
      const module = moduleArg ?? moduleIdArg;
      const limit = count(args, "limit", 20);
      const offset = parseOffset(args);
      const s = snapshot();
      const pool = (scope === "changes" ? changedFunctions(s, changes(s.root, text(args, "base")).files) : allFunctions(s))
        .filter((sel) => matchesLanguage(sel.language, language) && (!module || sel.fn.module === module));
      const found = performanceCandidates(pool);
      const page = paginateSlice(found, limit, offset);
      return json({
        note: "Static estimates from the shape of the code (spec/metrics.md); nothing was run.",
        total: page.total,
        count: page.count,
        offset: page.offset,
        limit: page.limit,
        hasMore: page.hasMore,
        functions: page.items.map((sel) => ({ ...functionSummary(sel.language, sel.fn), findings: sel.findings.map((f) => `${f.ruleId}: ${f.message}`) })),
      });
    }
    case "iris_score": {
      const language = text(args, "language");
      const moduleId = text(args, "module");
      const limit = count(args, "limit", 15);
      const s = snapshot();
      const languages = s.runs
        .filter((run) => matchesLanguage(run.language, language))
        .map((run) => {
          const analysis = analyseScore(toScoreRun(s.root, run));
          const n = analysis.graph.ids.length;
          const hubList = scoreHubs(analysis).slice(0, limit).map((u) => ({
            id: analysis.graph.ids[u.index],
            name: analysis.graph.names[u.index] ?? analysis.graph.ids[u.index],
            module: analysis.graph.modules[u.index] ?? "",
            kind: analysis.graph.isType[u.index] ? "type" : "function",
            ...(analysis.graph.files[u.index] ? { file: analysis.graph.files[u.index], line: analysis.graph.lines[u.index] } : {}),
            blastRadius: u.blastRadius,
            share: n > 1 ? Math.round((u.blastRadius / (n - 1)) * 1000) / 1000 : 0,
            fanOut: u.fanOut,
            inCycle: u.inCycle,
          }));
          const losses = analysis.losses
            .filter((l) => !moduleId || l.module === moduleId)
            .slice(0, limit)
            .map((l) => ({ module: l.module, score: l.score, component: l.component, value: round1(l.value), lost: round1(l.lost), inputs: l.inputs }));
          const modules = moduleId
            ? analysis.modules.filter((m) => m.id === moduleId).map((m) => ({
              id: m.id, loc: m.loc, overall: round1(m.overall), zone: m.zone, inModuleCycle: m.inModuleCycle,
              ca: m.ca, ce: m.ce, instability: round1(m.instability), abstractness: round1(m.abstractness), distance: round1(m.distance),
              scores: m.scores.map((sc) => ({ key: sc.key, value: round1(sc.value), components: sc.components.map((c) => ({ key: c.key, value: round1(c.value), inputs: c.inputs })) })),
            }))
            : [...analysis.modules]
              .sort((a, b) => (a.overall ?? Infinity) - (b.overall ?? Infinity) || ordinal(a.id, b.id))
              .slice(0, limit)
              .map((m) => ({
                id: m.id, loc: m.loc, overall: round1(m.overall), zone: m.zone, inModuleCycle: m.inModuleCycle,
                scores: Object.fromEntries(m.scores.map((sc) => [sc.key, round1(sc.value)])),
              }));
          return {
            language: run.language,
            system: {
              overall: round1(analysis.system.overall),
              loc: analysis.system.loc,
              scores: Object.fromEntries(analysis.system.scores.map((sc) => [sc.key, round1(sc.value)])),
            },
            scalability: {
              value: round1(analysis.scalability.value),
              propagation: round1(analysis.scalability.propagation),
              core: round1(analysis.scalability.core),
              decomposability: round1(analysis.scalability.decomposability),
              propagationCost: analysis.scalability.propagationCost === null ? null : Math.round(analysis.scalability.propagationCost * 1000) / 1000,
              largestCycle: analysis.scalability.largestCycle,
              criticalShare: analysis.scalability.criticalShare === null ? null : Math.round(analysis.scalability.criticalShare * 1000) / 1000,
            },
            topLosses: losses,
            hubs: hubList,
            modules,
          };
        });
      return json({
        note: "Scores and decompositions from spec/score.md — statistics for navigation, not verdicts (D-021).",
        languages,
      });
    }
    case "iris_source": {
      const file = text(args, "file");
      if (!file) throw new ToolInputError("file is required");
      const root = snapshot().root;
      const full = path.resolve(root, file);
      const outside = (from: string, to: string) => path.relative(from, to).startsWith("..") || path.isAbsolute(path.relative(from, to));
      if (outside(root, full)) throw new ToolInputError("file must be under the analyzed root");
      if (!fs.existsSync(full)) throw new ToolInputError(`no file ${file}`);
      // A link inside the root may point outside it (D-069).
      if (outside(fs.realpathSync(root), fs.realpathSync(full))) throw new ToolInputError("file must be under the analyzed root");
      const lines = fs.readFileSync(full, "utf8").split(/\r?\n/);
      const start = count(args, "startLine", 1);
      const end = Math.min(count(args, "endLine", lines.length), lines.length, start + 1999);
      return lines.slice(start - 1, end).map((line, i) => `${start + i}| ${line}`).join("\n");
    }
    default:
      throw new ToolInputError(`unknown tool ${name}`);
  }
}

/** Reads a Iris MCP resource by URI. */
export function readResource(uri: string, snapshot: () => Snapshot): { uri: string; mimeType: string; text: string } {
  const map: Record<string, string> = {
    "iris://overview": "iris_overview",
    "iris://findings": "iris_findings",
    "iris://cycles": "iris_cycles",
    "iris://diff": "iris_diff",
    "iris://score": "iris_score",
  };
  const tool = map[uri];
  if (!tool) throw new ToolInputError(`unknown resource ${uri}`);
  return { uri, mimeType: "application/json", text: callTool(tool, {}, snapshot) };
}

/** The text of a prompt: the agent's instructions followed by its context, as one user message. */
export function getPrompt(name: string, args: Args, snapshot: () => Snapshot, locale: Locale): string {
  if (name !== "review" && name !== "performance" && name !== "architecture") throw new ToolInputError(`unknown prompt ${name}`);
  const kind: AgentKind = name;
  const request = buildRequest(kind, snapshot(), {
    scope: scopeOf(args, kind === "review" ? "changes" : "all"),
    base: text(args, "base"),
    question: text(args, "question"),
    maxCharacters: DefaultMaxCharacters,
    locale,
  });
  return `${request.system}\n\n---\n\n${request.user}`;
}
