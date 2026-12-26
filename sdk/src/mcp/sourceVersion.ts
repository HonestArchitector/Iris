import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { walkProjectFiles } from "../adapters/nativeAdapter.ts";
import type { McpSourceVersion } from "./server.ts";

/** Metadata-based invalidation avoids reading the contents of unrelated project files.
 * This is a local freshness signal, not a content hash or a completeness claim. */
function fileVersion(file: string): string {
  const stat = fs.lstatSync(file, { bigint: true });
  return [stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
}

export function factsFileVersion(file: string): McpSourceVersion {
  const resolved = path.resolve(file);
  const target = fs.realpathSync(resolved);
  return {
    fingerprint: createHash("sha256").update(JSON.stringify([resolved, target, fileVersion(target)])).digest("hex"),
  };
}

export function projectSourceVersion(root: string, exclude: string[] = [], extraFiles: string[] = []): McpSourceVersion {
  const resolved = fs.realpathSync(root);
  if (!fs.statSync(resolved).isDirectory()) throw new Error("analysis root is not a directory");
  const hash = createHash("sha256");
  hash.update(JSON.stringify([resolved, exclude]));
  for (const relative of walkProjectFiles(resolved, exclude).sort()) {
    hash.update(JSON.stringify([relative, fileVersion(path.join(resolved, relative))]));
  }
  for (const file of [...new Set(extraFiles)].sort()) {
    const absolute = path.resolve(file);
    hash.update(JSON.stringify([absolute, fs.existsSync(absolute) ? factsFileVersion(absolute).fingerprint : null]));
  }
  const revision = spawnSync("git", ["rev-parse", "--verify", "HEAD"], {
    cwd: resolved, encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"],
  });
  const sha = revision.status === 0 ? revision.stdout.trim() : "";
  const gitRevision = /^[a-f0-9]{40}$|^[a-f0-9]{64}$/.test(sha) ? sha : undefined;
  hash.update(gitRevision ?? "");
  return { fingerprint: hash.digest("hex"), ...(gitRevision ? { gitRevision } : {}) };
}
