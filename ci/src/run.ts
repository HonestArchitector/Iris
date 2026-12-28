// Runs every analyzer of a workspace (with or without iris.json, D-046, D-074) without an IDE. Findings never change
// the outcome (D-021): only a run that could not produce a result is an error.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const contracts = fs.existsSync(path.join(packageRoot, "contracts"))
  ? path.join(packageRoot, "contracts")
  : path.resolve(packageRoot, "../contracts");

export interface AnalyzerEntry {
  language: string;
  command: string[];
  cwd?: string;
  env?: Record<string, string>;
  timeoutSeconds?: number;
}

export interface Run {
  language: string;
  facts: any;
  sarif: any;
  /** Files with syntax errors make the result partial; it is reported, not failed. */
  partial: boolean;
}

export interface RunFailure { language: string; message: string }

function validator(name: string): (document: unknown) => string | undefined {
  const ajv = new Ajv2020({ allErrors: false, strict: false });
  const schema = JSON.parse(fs.readFileSync(path.join(contracts, `${name}.schema.json`), "utf8"));
  const validate = ajv.compile(schema);
  return (document) => (validate(document) ? undefined : `${name}: ${ajv.errorsText(validate.errors)}`);
}

export function readWorkspaceConfig(workspaceFile: string): { root: string; exclude: string[]; analyzers: AnalyzerEntry[]; folder: string; path: string } {
  const workspacePath = path.resolve(workspaceFile);
  const folder = path.dirname(workspacePath);
  const workspace = JSON.parse(fs.readFileSync(workspacePath, "utf8"));
  const problem = validator("iris")(workspace);
  if (problem) throw new Error(`${workspaceFile}: ${problem}`);
  return {
    root: path.resolve(folder, workspace.root ?? "."),
    exclude: Array.isArray(workspace.exclude) ? workspace.exclude : [],
    analyzers: Array.isArray(workspace.analyzers) ? (workspace.analyzers as AnalyzerEntry[]) : [],
    folder,
    path: workspacePath,
  };
}

const DefaultMaxConcurrency = 4;

interface SpawnResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

function compareOrdinal(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function runProcess(
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number },
): Promise<SpawnResult> {
  return new Promise((resolve) => {
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;
    let spawnError: Error | undefined;
    let killTimer: NodeJS.Timeout | undefined;

    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    const timer = setTimeout(() => {
      spawnError = new Error(`timed out after ${options.timeoutMs}ms`);
      child.kill("SIGTERM");
      killTimer = setTimeout(() => {
        child.kill("SIGKILL");
      }, 2000);
      killTimer.unref?.();
    }, options.timeoutMs);

    const finish = (status: number | null, error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      resolve({
        status,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        error,
      });
    };

    child.stdout?.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderrChunks.push(chunk));
    child.on("error", (err) => {
      if (!spawnError) spawnError = err;
      finish(null, spawnError);
    });
    child.on("close", (code) => {
      finish(code, spawnError);
    });
  });
}

/** Runs the given analyzers over `root` in parallel and writes <language>.facts.json and <language>.sarif to `outDir`. */
export async function runAnalyzers(
  root: string,
  analyzers: AnalyzerEntry[],
  outDir: string,
  options: { configFile?: string; baseFolder?: string; maxConcurrency?: number } = {},
): Promise<{ runs: Run[]; failures: RunFailure[] }> {
  const checkFacts = validator("facts");
  const resolvedRoot = path.resolve(root);
  const resolvedOut = path.resolve(outDir);
  const baseFolder = options.baseFolder ? path.resolve(options.baseFolder) : resolvedRoot;
  fs.mkdirSync(resolvedOut, { recursive: true });

  const rawConcurrency = options.maxConcurrency ?? DefaultMaxConcurrency;
  const maxConcurrency = Number.isFinite(rawConcurrency) && rawConcurrency >= 1 ? Math.floor(rawConcurrency) : DefaultMaxConcurrency;

  const runs: Run[] = [];
  const failures: RunFailure[] = [];

  const execute = async (analyzer: AnalyzerEntry): Promise<void> => {
    const cwd = analyzer.cwd ? path.resolve(baseFolder, analyzer.cwd) : resolvedRoot;
    const sarifFile = path.resolve(resolvedOut, `${analyzer.language}.sarif`);
    // Relative, because the path is echoed in facts and facts carry no absolute paths.
    const sarifArgument = path.relative(cwd, sarifFile).replaceAll("\\", "/");
    const args = [
      ...analyzer.command.slice(1),
      "analyze",
      "--root",
      resolvedRoot,
      ...(options.configFile && fs.existsSync(options.configFile) ? ["--config", path.resolve(options.configFile)] : []),
      "--sarif",
      sarifArgument,
    ];
    const result = await runProcess(analyzer.command[0], args, {
      cwd,
      env: { ...process.env, ...analyzer.env },
      timeoutMs: (analyzer.timeoutSeconds ?? 300) * 1000,
    });
    if (result.error || (result.status !== 0 && result.status !== 4)) {
      failures.push({ language: analyzer.language, message: result.error?.message ?? `exit code ${result.status}: ${(result.stderr ?? "").trim().split("\n")[0]}` });
      return;
    }
    let facts: any;
    try {
      facts = JSON.parse(result.stdout);
    } catch (e) {
      failures.push({ language: analyzer.language, message: `invalid facts JSON: ${e instanceof Error ? e.message : String(e)}` });
      return;
    }
    const invalid = checkFacts(facts);
    if (invalid) {
      failures.push({ language: analyzer.language, message: invalid });
      return;
    }
    fs.writeFileSync(path.join(resolvedOut, `${analyzer.language}.facts.json`), result.stdout, "utf8");
    runs.push({ language: analyzer.language, facts, sarif: JSON.parse(fs.readFileSync(sarifFile, "utf8")), partial: result.status === 4 });
  };

  let nextIndex = 0;
  const workerCount = Math.min(maxConcurrency, analyzers.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (nextIndex < analyzers.length) {
      const index = nextIndex++;
      await execute(analyzers[index]);
    }
  });
  await Promise.all(workers);

  // Deterministic Ordinal ordering regardless of analyzer completion order (D-014).
  runs.sort((a, b) => compareOrdinal(a.language, b.language));
  failures.sort((a, b) => compareOrdinal(a.language, b.language));
  return { runs, failures };
}

/** Runs the analyzers of the workspace file and writes <language>.facts.json and <language>.sarif to the output folder. */
export async function runWorkspace(workspaceFile: string, outDir: string): Promise<{ runs: Run[]; failures: RunFailure[] }> {
  const ws = readWorkspaceConfig(workspaceFile);
  return runAnalyzers(ws.root, ws.analyzers, outDir, { configFile: ws.path, baseFolder: ws.folder });
}
