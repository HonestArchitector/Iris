#!/usr/bin/env node
// Reproducible large-repository benchmark for Iris Stage 41 (polyglot Go + TS + Python + Rust).
// Measures: cold analysis time, 1-file incremental refresh latency (p50/p95 & per-language),
// .gitignore exclusion correctness, memory usage, and default paginated MCP response sizes.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { IrisMcpServer, LiveWorkspaceManager, NativeIrisAdapter } from "../dist/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

const TARGET_INCREMENTAL_MS = 2_000;
const TARGET_MAX_MCP_BYTES = 65_536;

function parseArgs(argv) {
  const opts = { files: 5_000, analyzersDir: "", languages: "", keep: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--files" && argv[i + 1]) {
      opts.files = Math.max(40, Number.parseInt(argv[++i], 10));
    } else if (a === "--analyzers-dir" && argv[i + 1]) {
      opts.analyzersDir = path.resolve(argv[++i]);
    } else if (a === "--languages" && argv[i + 1]) {
      opts.languages = argv[++i];
    } else if (a === "--keep") {
      opts.keep = true;
    } else if (a === "--help" || a === "-h") {
      console.log("Usage: node sdk/scripts/bench-large-repo.mjs [--files N] [--languages go,typescript,python,rust] [--analyzers-dir <dir>] [--keep]");
      process.exit(0);
    }
  }
  return opts;
}

function hasUsablePython() {
  const candidates = [process.env.IRIS_PYTHON, "python3", "python", "py"].filter(Boolean);
  return candidates.some((bin) => {
    const res = spawnSync(bin, ["-I", "-c", "import sys; sys.exit(sys.version_info < (3, 10))"], { stdio: "ignore" });
    return res.status === 0;
  });
}

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function resolveLocalAnalyzersDir(tempBase, explicitDir, languages) {
  if (explicitDir) return explicitDir;

  const goBin = path.join(repoRoot, "analyzers", "go", "bin", process.platform === "win32" ? "iris-go.exe" : "iris-go");
  const rustBin = path.join(repoRoot, "analyzers", "rust", "target", "release", process.platform === "win32" ? "iris-rust.exe" : "iris-rust");
  const tsMain = path.join(repoRoot, "analyzers", "typescript", "src", "main.ts");
  const pyRun = path.join(repoRoot, "analyzers", "python", "run.mjs");

  const defs = {
    go: { language: "go", command: [goBin], files: ["**/*.go"], check: goBin },
    typescript: { language: "typescript", command: ["${node}", tsMain], files: ["**/*.ts", "**/*.tsx", "**/*.mts", "**/*.cts"], check: tsMain },
    python: { language: "python", command: ["${node}", pyRun], files: ["**/*.py"], check: pyRun },
    rust: { language: "rust", command: [rustBin], files: ["**/*.rs"], check: rustBin },
  };

  const selected = [];
  const missing = [];
  for (const lang of languages) {
    const def = defs[lang];
    if (!def) continue;
    if (!fs.existsSync(def.check)) missing.push(def.check);
    else selected.push({ language: def.language, command: def.command, files: def.files });
  }
  if (missing.length > 0) {
    throw new Error(`Missing local analyzer binaries/scripts:\n  ${missing.join("\n  ")}`);
  }

  const regDir = path.join(tempBase, "analyzers");
  fs.mkdirSync(regDir, { recursive: true });
  fs.writeFileSync(path.join(regDir, "analyzers.json"), JSON.stringify({ analyzers: selected }, null, 2), "utf8");
  return regDir;
}

function writeFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
}

function generatePolyglotRepo(root, totalFiles, languages) {
  const perLang = Math.floor(totalFiles / languages.length);
  let remainder = totalFiles - perLang * languages.length;
  const counts = {};
  for (const lang of languages) {
    counts[lang] = perLang + (remainder > 0 ? 1 : 0);
    if (remainder > 0) remainder--;
  }

  writeFile(path.join(root, ".gitignore"), "generated/\n*.gen.ts\n");
  if (counts.go) writeFile(path.join(root, "go.mod"), "module example.com/bench\n\ngo 1.22\n");
  if (counts.typescript) {
    writeFile(
      path.join(root, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", strict: true } }, null, 2),
    );
  }
  if (counts.rust) {
    writeFile(path.join(root, "Cargo.toml"), "[package]\nname = \"bench\"\nversion = \"0.1.0\"\nedition = \"2021\"\n");
  }

  const editTargets = {};
  for (const lang of languages) editTargets[lang] = [];

  // Go files grouped in independent 5-package clusters (with one cycle in cluster 0);
  // edit targets are leaf packages (inCluster === 4) so incremental refresh stays local.
  if (counts.go) {
    const goPkgSize = 10;
    const goPkgs = Math.max(2, Math.ceil(counts.go / goPkgSize));
    let goWritten = 0;
    for (let p = 0; p < goPkgs && goWritten < counts.go; p++) {
      const pkgName = `pkg${String(p).padStart(3, "0")}`;
      const pkgDir = path.join(root, "services", "go", pkgName);
      const cluster = Math.floor(p / 5);
      const inCluster = p % 5;
      const targetPkg = cluster === 0 && p === 0
        ? 1
        : inCluster > 0
          ? p - 1
          : -1;
      const nextName = targetPkg >= 0 ? `pkg${String(targetPkg).padStart(3, "0")}` : "";
      for (let f = 0; f < goPkgSize && goWritten < counts.go; f++) {
        const needsImport = f === 0 && targetPkg >= 0 && targetPkg < goPkgs;
        const lines = [
          `package ${pkgName}`,
          "",
          ...(needsImport ? [`import "example.com/bench/services/go/${nextName}"`, ""] : []),
          `type Service${p}_${f} struct { Value int }`,
          "",
          `func (s *Service${p}_${f}) Compute(x int) int {`,
          ...(needsImport ? [`\tvar other ${nextName}.Service${targetPkg}_0`, `\tif x > 0 { return other.Value + x + s.Value }`] : [`\tif x > 0 { return x + s.Value + ${f} }`]),
          `\treturn s.Value`,
          `}`,
          "",
        ];
        const filePath = path.join(pkgDir, `mod_${f}.go`);
        writeFile(filePath, lines.join("\n"));
        if (f === 1 && inCluster === 4 && (cluster === 2 || cluster === 10) && editTargets.go.length < 2) {
          editTargets.go.push(path.relative(root, filePath).replaceAll("\\", "/"));
        }
        goWritten++;
      }
    }
    if (editTargets.go.length < 2) {
      for (let p = goPkgs - 1; p >= 0 && editTargets.go.length < 2; p--) {
        const rel = `services/go/pkg${String(p).padStart(3, "0")}/mod_1.go`;
        if (fs.existsSync(path.join(root, rel)) && !editTargets.go.includes(rel)) editTargets.go.push(rel);
      }
    }
  }

  // TypeScript files grouped in independent 25-file buckets (with one cycle in bucket 0);
  // edit targets are leaf files (inBucket === 24) to measure realistic local refreshes.
  if (counts.typescript) {
    for (let i = 0; i < counts.typescript; i++) {
      const bucket = Math.floor(i / 25);
      const inBucket = i % 25;
      const targetIdx = bucket === 0 && i === 0
        ? 1
        : inBucket > 0
          ? i - 1
          : -1;
      const needsImport = targetIdx >= 0 && targetIdx < counts.typescript;
      const relImport = `./ts_${targetIdx}.js`;
      const lines = [
        ...(needsImport ? [`import { compute${targetIdx} } from "${relImport}";`] : []),
        `export interface Model${i} { id: number; name: string; }`,
        `export function compute${i}(input: number): number {`,
        ...(needsImport ? [`  return input > 0 ? compute${targetIdx}(input - 1) + ${i} : ${i};`] : [`  return input + ${i};`]),
        `}`,
        "",
      ];
      const filePath = path.join(root, "apps", "ts", `b${String(bucket).padStart(2, "0")}`, `ts_${i}.ts`);
      writeFile(filePath, lines.join("\n"));
      if (inBucket === 24 && (bucket === 2 || bucket === 10) && editTargets.typescript.length < 2) {
        editTargets.typescript.push(path.relative(root, filePath).replaceAll("\\", "/"));
      }
    }
    if (editTargets.typescript.length < 2) {
      for (let i = counts.typescript - 1; i >= 0 && editTargets.typescript.length < 2; i--) {
        const b = Math.floor(i / 25);
        const rel = `apps/ts/b${String(b).padStart(2, "0")}/ts_${i}.ts`;
        if (fs.existsSync(path.join(root, rel)) && !editTargets.typescript.includes(rel)) editTargets.typescript.push(rel);
      }
    }
  }

  // Python files grouped in independent 25-file buckets (with one cycle in bucket 0);
  // edit targets are leaf files (inBucket === 24).
  if (counts.python) {
    const pyPkgSize = 25;
    for (let i = 0; i < counts.python; i++) {
      const bucket = Math.floor(i / pyPkgSize);
      const inBucket = i % pyPkgSize;
      const targetIdx = bucket === 0 && i === 0
        ? 1
        : inBucket > 0
          ? i - 1
          : -1;
      const pkgDir = path.join(root, "ml", "py", `p${String(bucket).padStart(2, "0")}`);
      if (inBucket === 0) writeFile(path.join(pkgDir, "__init__.py"), "");
      const lines = [
        ...(targetIdx >= 0 && targetIdx < counts.python ? [`from ml.py.p${String(bucket).padStart(2, "0")} import m_${targetIdx}`] : []),
        `class Worker${i}:`,
        `    def run(self, x: int) -> int:`,
        `        if x > 0:`,
        `            return x + ${i}`,
        `        return ${i}`,
        "",
      ];
      const filePath = path.join(pkgDir, `m_${i}.py`);
      writeFile(filePath, lines.join("\n"));
      if (inBucket === 24 && (bucket === 2 || bucket === 10) && editTargets.python.length < 2) {
        editTargets.python.push(path.relative(root, filePath).replaceAll("\\", "/"));
      }
    }
    if (editTargets.python.length < 2) {
      for (let i = counts.python - 1; i >= 0 && editTargets.python.length < 2; i--) {
        const b = Math.floor(i / pyPkgSize);
        const rel = `ml/py/p${String(b).padStart(2, "0")}/m_${i}.py`;
        if (fs.existsSync(path.join(root, rel)) && !editTargets.python.includes(rel)) editTargets.python.push(rel);
      }
    }
  }

  // Rust files grouped in modules
  if (counts.rust) {
    const rustLines = [];
    for (let i = 0; i < counts.rust; i++) {
      const bucket = Math.floor(i / 25);
      if (i % 25 === 0) rustLines.push(`pub mod r${String(bucket).padStart(2, "0")};`);
      const filePath = path.join(root, "src", `r${String(bucket).padStart(2, "0")}`, `item_${i}.rs`);
      const modDir = path.join(root, "src", `r${String(bucket).padStart(2, "0")}`);
      if (i % 25 === 0) writeFile(path.join(modDir, "mod.rs"), "");
      const lines = [
        `pub struct Item${i} { pub value: i32 }`,
        `impl Item${i} {`,
        `    pub fn eval(&self, x: i32) -> i32 {`,
        `        if x > 0 { self.value + x + ${i} } else { self.value }`,
        `    }`,
        `}`,
        "",
      ];
      writeFile(filePath, lines.join("\n"));
      if (i > 5 && i % 200 === 9 && editTargets.rust.length < 3) {
        editTargets.rust.push(path.relative(root, filePath).replaceAll("\\", "/"));
      }
    }
    writeFile(path.join(root, "src", "lib.rs"), rustLines.join("\n") + "\n");
  }

  // Add ~500 gitignored files to confirm .gitignore filtering at scale
  const ignoredCount = 500;
  for (let i = 0; i < ignoredCount; i++) {
    writeFile(path.join(root, "generated", `gen_${i}.ts`), `export const g${i} = ${i};\n`);
  }

  return { counts, ignoredCount, editTargets };
}

async function callMcpTool(server, name, args = {}) {
  const res = await server.handleRequest({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  });
  const text = res.result?.content?.[0]?.text ?? "";
  return { bytes: Buffer.byteLength(text, "utf8"), isError: Boolean(res.result?.isError), json: text ? JSON.parse(text) : null };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const defaultLangs = hasUsablePython() ? ["go", "typescript", "python", "rust"] : ["go", "typescript", "rust"];
  const languages = opts.languages
    ? opts.languages.split(",").map((s) => s.trim()).filter(Boolean)
    : defaultLangs;
  const skippedEnvLangs = !opts.languages && !languages.includes("python") ? ["python (no Python 3.10+ in PATH)"] : [];

  const tempBase = fs.mkdtempSync(path.join(os.tmpdir(), "iris-bench-"));
  const repoDir = path.join(tempBase, "repo");
  const cacheDir = path.join(tempBase, "cache");
  fs.mkdirSync(repoDir, { recursive: true });

  let exitCode = 0;
  try {
    const analyzersDir = resolveLocalAnalyzersDir(tempBase, opts.analyzersDir, languages);
    const { counts, ignoredCount, editTargets } = generatePolyglotRepo(repoDir, opts.files, languages);
    const totalGenerated = Object.values(counts).reduce((a, b) => a + b, 0);

    const adapter = new NativeIrisAdapter();
    const manager = new LiveWorkspaceManager({
      root: repoDir,
      refreshPolicy: "lazy",
      watch: false,
      incrementalCacheDir: cacheDir,
      adapter,
      analyzeOptions: { analyzersDirs: [analyzersDir], includeTypes: true, scanBindings: false },
    });

    // 1. Cold full analysis
    const coldStart = performance.now();
    const coldSnap = await manager.getSnapshot(true);
    const coldMs = Math.round(performance.now() - coldStart);
    const memAfterCold = process.memoryUsage();

    const filesByLanguage = {};
    let totalAnalyzedFiles = 0;
    for (const r of coldSnap.runs) {
      const fCount = r.facts.modules?.reduce((mSum, m) => mSum + (m.files ?? 0), 0) ?? 0;
      filesByLanguage[r.language] = fCount;
      totalAnalyzedFiles += fCount;
    }
    const totalModules = coldSnap.runs.reduce((sum, r) => sum + (r.facts.modules?.length ?? 0), 0);
    const totalTypes = coldSnap.runs.reduce((sum, r) => sum + (r.facts.types?.length ?? 0), 0);

    // 2. Per-language 1-file incremental refreshes (2 edits per language)
    const incSamples = [];
    const incByLang = {};
    for (const lang of languages) {
      const targets = (editTargets[lang] ?? []).slice(0, 2);
      incByLang[lang] = [];
      for (let i = 0; i < targets.length; i++) {
        const rel = targets[i];
        const abs = path.join(repoDir, rel);
        fs.appendFileSync(abs, lang === "python" ? `\n# edit ${i}\n` : `\n// edit ${i}\n`, "utf8");
        const matched = manager.notifyFileChange(rel);
        const t0 = performance.now();
        const snap = await manager.getSnapshot(false);
        const elapsedMs = Math.round(performance.now() - t0);
        incSamples.push(elapsedMs);
        incByLang[lang].push({ file: rel, ms: elapsedMs, matched, incremental: snap.freshness?.incremental ?? false });
      }
    }

    const memPeak = process.memoryUsage();
    const incP50 = percentile(incSamples, 50);
    const incP95 = percentile(incSamples, 95);
    const incMax = incSamples.length > 0 ? Math.max(...incSamples) : 0;

    // 3. Default paginated MCP response sizes
    const server = new IrisMcpServer(async () => manager.getSnapshot(false), {
      profile: "workspace-live",
      refreshPolicy: "lazy",
      watcherEnabled: false,
    });
    const firstMod = coldSnap.runs[0]?.facts.modules?.[0]?.id;
    const mcpChecks = [
      { tool: "iris_overview", res: await callMcpTool(server, "iris_overview") },
      { tool: "iris_modules", res: await callMcpTool(server, "iris_modules") },
      ...(firstMod ? [{ tool: "iris_dependencies", res: await callMcpTool(server, "iris_dependencies", { moduleId: firstMod }) }] : []),
      { tool: "iris_cycles", res: await callMcpTool(server, "iris_cycles") },
      { tool: "iris_types", res: await callMcpTool(server, "iris_types") },
      { tool: "iris_resource_bindings", res: await callMcpTool(server, "iris_resource_bindings") },
    ];
    const maxMcpBytes = Math.max(...mcpChecks.map((c) => c.res.bytes));

    const summary = {
      filesGenerated: { ...counts, total: totalGenerated, gitignoredNoise: ignoredCount },
      skippedEnvLangs,
      completeness: coldSnap.completeness?.status ?? "unknown",
      analyzedLanguages: coldSnap.completeness?.analyzedLanguages ?? [],
      skipped: coldSnap.completeness?.skipped ?? [],
      failures: coldSnap.completeness?.failures ?? [],
      coldAnalysis: { ms: coldMs, totalAnalyzedFiles, filesByLanguage, totalModules, totalTypes },
      incrementalRefresh: {
        samplesMs: incSamples,
        p50Ms: incP50,
        p95Ms: incP95,
        maxMs: incMax,
        byLanguage: incByLang,
        targetMs: TARGET_INCREMENTAL_MS,
      },
      memoryMb: {
        rssAfterCold: Math.round((memAfterCold.rss / (1024 * 1024)) * 10) / 10,
        heapUsedAfterCold: Math.round((memAfterCold.heapUsed / (1024 * 1024)) * 10) / 10,
        rssEnd: Math.round((memPeak.rss / (1024 * 1024)) * 10) / 10,
        heapUsedEnd: Math.round((memPeak.heapUsed / (1024 * 1024)) * 10) / 10,
      },
      mcpResponseBytes: Object.fromEntries(mcpChecks.map((c) => [c.tool, c.res.bytes])),
      maxMcpResponseBytes: maxMcpBytes,
      targetMaxMcpBytes: TARGET_MAX_MCP_BYTES,
    };

    console.log("=== Iris Stage 41 Large-Repo Benchmark ===");
    console.log(`Files: ${totalGenerated} (${languages.map((l) => `${l} ${counts[l]}`).join(", ")}) + ${ignoredCount} gitignored`);
    if (skippedEnvLangs.length > 0) console.log(`Note: skipped in current env: ${skippedEnvLangs.join(", ")}`);
    console.log(`Completeness: ${summary.completeness} (${summary.analyzedLanguages.join(", ")})`);
    console.log(`Cold full analysis: ${coldMs} ms (${totalModules} modules, ${totalTypes} types, ${totalAnalyzedFiles} files in facts: ${JSON.stringify(filesByLanguage)})`);
    console.log(`Incremental 1-file refresh: p50=${incP50} ms, p95=${incP95} ms, max=${incMax} ms (target < ${TARGET_INCREMENTAL_MS} ms)`);
    for (const [lang, items] of Object.entries(incByLang)) {
      console.log(`  - ${lang}: ${items.map((x) => `${x.ms}ms(inc=${x.incremental},matched=${x.matched})`).join(", ")}`);
    }
    console.log(`Memory (Node host): RSS=${summary.memoryMb.rssEnd} MB, heapUsed=${summary.memoryMb.heapUsedEnd} MB`);
    console.log(`MCP default response max: ${maxMcpBytes} bytes (target <= ${TARGET_MAX_MCP_BYTES} bytes)`);
    for (const c of mcpChecks) {
      console.log(`  - ${c.tool}: ${c.res.bytes} bytes${c.res.isError ? " (ERROR)" : ""}`);
    }
    console.log("\nJSON_SUMMARY=" + JSON.stringify(summary));

    const checks = [
      { ok: summary.completeness === "complete", msg: `completeness is ${summary.completeness}, expected complete` },
      { ok: totalAnalyzedFiles >= totalGenerated, msg: `analyzed files ${totalAnalyzedFiles} < generated ${totalGenerated}` },
      { ok: totalAnalyzedFiles <= totalGenerated + 200, msg: `gitignored files leaked into analysis: ${totalAnalyzedFiles} > ${totalGenerated + 200}` },
      { ok: incSamples.every((ms, idx) => Object.values(incByLang).flat()[idx]?.incremental === true), msg: "one or more refreshes were not incremental" },
      { ok: incP50 < TARGET_INCREMENTAL_MS, msg: `incremental p50 ${incP50}ms >= ${TARGET_INCREMENTAL_MS}ms` },
      { ok: maxMcpBytes <= TARGET_MAX_MCP_BYTES, msg: `max MCP response ${maxMcpBytes} bytes > ${TARGET_MAX_MCP_BYTES}` },
      { ok: mcpChecks.every((c) => !c.res.isError), msg: "one or more MCP tool calls returned isError=true" },
    ];
    for (const c of checks) {
      if (!c.ok) {
        console.error(`FAIL: ${c.msg}`);
        exitCode = 1;
      }
    }
    manager.close();
  } finally {
    if (!opts.keep) {
      fs.rmSync(tempBase, { recursive: true, force: true });
    } else {
      console.log(`Kept benchmark workspace: ${tempBase}`);
    }
  }
  process.exit(exitCode);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
