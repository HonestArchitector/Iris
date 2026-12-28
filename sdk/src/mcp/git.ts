import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface GitRevisionInfo {
  commitSha: string;
  branch: string | null;
  dirty: boolean;
}

const SAFE_GIT_ARGS = ["-c", "core.fsmonitor=false", "-c", "core.quotepath=off"];

/**
 * Parses `git status --porcelain=v2 --branch` output into commit SHA, branch name, and dirty flag.
 */
export function parseGitStatusV2(output: string): GitRevisionInfo | null {
  let commitSha: string | undefined;
  let branch: string | null = null;
  let dirty = false;

  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line) continue;
    if (line.startsWith("# branch.oid ")) {
      const value = line.slice("# branch.oid ".length).trim();
      commitSha = value === "(initial)" ? "" : value;
    } else if (line.startsWith("# branch.head ")) {
      const value = line.slice("# branch.head ".length).trim();
      branch = value === "(detached)" ? null : value;
    } else if (!line.startsWith("# ")) {
      dirty = true;
    }
  }

  if (commitSha === undefined) return null;
  return { commitSha, branch, dirty };
}

/**
 * Reads current Git revision metadata asynchronously without running repository hooks/fsmonitor (D-069, D-084).
 * Returns `null` outside a git repository or on any error.
 */
export async function readGitRevision(root: string): Promise<GitRevisionInfo | null> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      [...SAFE_GIT_ARGS, "status", "--porcelain=v2", "--branch"],
      {
        cwd: root,
        encoding: "utf8",
        windowsHide: true,
        timeout: 5_000,
        maxBuffer: 4 * 1024 * 1024,
      },
    );
    return parseGitStatusV2(stdout);
  } catch {
    return null;
  }
}
