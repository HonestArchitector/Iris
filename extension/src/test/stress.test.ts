import assert from "node:assert/strict";
import test from "node:test";
import { performance } from "node:perf_hooks";
import { analyzeArchitecture } from "../core/architecture";
import {
  buildDsm,
  detectUtilityHubs,
  extractEgoGraph,
  filterUtilityHubs,
  isLargeGraph,
  reduceTransitiveEdges,
} from "../core/graphOps";
import type { AnalysisRun, Dependency, Facts, Finding, Module } from "../core/model";
import { buildTypeArchitecture } from "../core/typeArchitecture";
import { buildGraph } from "../core/views";
import { moduleView, systemView } from "../score/core/dashboard";
import { analyse as analyseScore } from "../score/core/score";

function generateLargeRun(moduleCount: number, typesPerModule: number): AnalysisRun {
  const layers = ["ui", "api", "app", "domain", "infra", "shared"];
  const files: Facts["files"] = [];
  const modules: Module[] = [];
  const types: Facts["types"] = [];
  const functions: Facts["functions"] = [];
  const dependencies: Dependency[] = [];
  const findings: Finding[] = [];
  const cycles: NonNullable<Facts["cycles"]> = [];

  for (let m = 0; m < moduleCount; m++) {
    const layer = layers[m % layers.length];
    const group = Math.floor(m / 10);
    const modId = `src/${layer}/g${group}/m${m}`;
    const filePath = `${modId}/index.toy`;
    files.push({ path: filePath, loc: 80 + (m % 40), lines: 100 + (m % 50), module: modId });

    const ca = m < moduleCount - 1 ? 1 + (m % 5) : 0;
    const ce = m > 0 ? 1 + (m % 4) : 0;
    const inst = ca + ce > 0 ? ce / (ca + ce) : null;
    const abs = m % 3 === 0 ? 0.5 : 0;
    const dist = inst !== null ? Math.abs(abs + inst - 1) : null;

    modules.push({
      id: modId,
      name: `m${m}`,
      files: [filePath],
      loc: 80 + (m % 40),
      metrics: { ca, ce, instability: inst, abstractness: abs, distance: dist },
      paradigmEvidence: [
        { paradigm: "oop", kind: "oop.classes", count: typesPerModule, description: "classes" },
        { paradigm: "structural", kind: "str.control-flow", count: typesPerModule, description: "control flow" },
      ],
      activeParadigms: ["oop", "structural"],
    });

    for (let t = 0; t < typesPerModule; t++) {
      const tid = `${modId}.Type${t}`;
      const isAbstract = t === 0 && m % 3 === 0;
      types.push({
        id: tid,
        name: `Type${t}`,
        module: modId,
        kind: isAbstract ? "interface" : t === 1 ? "record" : "class",
        isAbstract,
        location: { file: filePath, startLine: 1 + t * 20 },
        metrics: {
          lines: 18,
          memberCount: 4,
          methodCount: 2,
          wmc: 4 + (m % 12),
          cbo: 2 + (m % 6),
          lcom4: 1 + (t % 2),
          dit: t % 2,
          atfd: m % 4,
          tcc: 0.6,
          blastRadius: m % 15,
        },
      });
      functions.push({
        id: `${tid}.run`,
        name: "run",
        module: modId,
        type: tid,
        kind: "method",
        visibility: "public",
        location: { file: filePath, startLine: 5 + t * 20 },
        metrics: {
          cyclomatic: 2 + (m % 8),
          maxNesting: 1 + (m % 3),
          parameterCount: 2,
          lines: 14,
          maintainabilityIndex: 65 - (m % 25),
        },
      });
    }

    if (m > 0) {
      const prevLayer = layers[(m - 1) % layers.length];
      const prevGroup = Math.floor((m - 1) / 10);
      const prevMod = `src/${prevLayer}/g${prevGroup}/m${m - 1}`;
      dependencies.push({
        from: `${modId}.Type0`,
        to: `${prevMod}.Type0`,
        kind: "call",
        phase: "runtime",
        location: { file: filePath, startLine: 6 },
      });
      dependencies.push({
        from: modId,
        to: prevMod,
        kind: "import",
        phase: "runtime",
        location: { file: filePath, startLine: 1 },
      });
    }
    if (m > 5) {
      dependencies.push({
        from: `${modId}.Type0`,
        to: `src/ui/g0/m0.Type0`,
        kind: "type-ref",
        phase: "runtime",
        location: { file: filePath, startLine: 8 },
      });
    }
    if (m > 0 && m % 30 === 0 && m + 1 < moduleCount) {
      const nextLayer = layers[(m + 1) % layers.length];
      const nextGroup = Math.floor((m + 1) / 10);
      const nextMod = `src/${nextLayer}/g${nextGroup}/m${m + 1}`;
      dependencies.push({
        from: `${modId}.Type0`,
        to: `${nextMod}.Type0`,
        kind: "call",
        phase: "runtime",
        location: { file: filePath, startLine: 10 },
      });
      cycles.push({ level: "module", members: [modId, nextMod] });
    }

    findings.push({
      ruleId: m % 2 === 0 ? "MNT001" : "CC001",
      ruleTitle: m % 2 === 0 ? "Cyclomatic complexity" : "Function length",
      category: m % 2 === 0 ? "Maintainability" : "CleanCode",
      severity: m % 5 === 0 ? "major" : "minor",
      level: "warning",
      confidence: "high",
      message: `Synthetic finding on ${modId}`,
      explanation: "Synthetic stress explanation",
      file: filePath,
      startLine: 5,
      startColumn: 1,
      endLine: 5,
      endColumn: 20,
      module: modId,
      entity: `${modId}.Type0.run`,
    });
  }

  const facts: Facts = {
    schemaVersion: "1.3.0",
    analyzer: { name: "stress-synthetic", version: "0.1.0", language: "toy" },
    files,
    modules,
    types,
    functions,
    dependencies,
    cycles,
    skippedRules: [],
    diagnostics: [],
    health: {
      score: 82.5,
      explanation: ["Synthetic health"],
    },
  };

  return { language: "toy", root: ".", facts, findings, partial: false };
}

test("stress: Graph, DSM, transitive reduction, hubs and ego-graph on 300-module workspace", () => {
  const run = generateLargeRun(300, 3);
  const t0 = performance.now();

  const graph = buildGraph([run], undefined);
  assert.ok(graph.nodes.length > 0);
  assert.ok(isLargeGraph(graph.nodes.length, graph.edges.length, 40));

  const reduced = reduceTransitiveEdges(graph.edges);
  assert.ok(reduced.hiddenCount >= 0);

  const hubs = detectUtilityHubs(graph);
  assert.ok(hubs.size >= 1, "shared hub m0 should be detected");

  const filtered = filterUtilityHubs(graph);
  assert.ok(filtered.graph.nodes.length <= graph.nodes.length);

  const ego = extractEgoGraph(graph, graph.nodes[0].id, "2");
  assert.ok(ego.nodes.length >= 1);

  const dsm = buildDsm([run]);
  assert.equal(dsm.nodes.length, 300);

  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 4000, `Graph/DSM stress pipeline too slow: ${elapsed.toFixed(1)}ms`);
});

test("stress: Architecture analysis across all 6 patterns + auto on 300 modules", () => {
  const run = generateLargeRun(300, 3);
  const patterns = ["auto", "layered", "onion", "hexagonal", "mvc", "microkernel", "pipeline"] as const;
  const t0 = performance.now();

  for (const pattern of patterns) {
    const res = analyzeArchitecture([run], pattern, {});
    assert.ok(res.zones.length >= 2, `pattern ${pattern} produced zones`);
    assert.ok(res.fitScore >= 0 && res.fitScore <= 100);
  }

  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 3000, `Architecture stress across 7 modes too slow: ${elapsed.toFixed(1)}ms`);
});

test("stress: Type Architecture zones on a dense 120-type module", () => {
  const run = generateLargeRun(1, 120);
  const t0 = performance.now();
  const ta = buildTypeArchitecture([run], run.facts.modules[0].id, undefined, "role");
  const elapsed = performance.now() - t0;

  assert.ok(ta !== undefined);
  assert.ok(ta.zones.length >= 1);
  assert.equal(ta.totalTypes, 120);
  assert.ok(elapsed < 1000, `Type architecture stress too slow: ${elapsed.toFixed(1)}ms`);
});

test("stress: Structural Metrics (Score) systemView and moduleView on 200 modules / 600 types", () => {
  const run = generateLargeRun(200, 3);
  const t0 = performance.now();

  const score = analyseScore(run as never);
  const sys = systemView(score);
  const mod = moduleView(score, run.facts.modules[0].id);

  const elapsed = performance.now() - t0;
  assert.ok(sys.scores.length >= 4);
  assert.ok(mod !== undefined);
  assert.ok(elapsed < 5000, `Score stress analysis too slow: ${elapsed.toFixed(1)}ms`);
});
