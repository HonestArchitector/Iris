import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const cli = fileURLToPath(new URL("./index.ts", import.meta.url));

function assertEntrypoint(entry: string): void {
  const help = spawnSync(process.execPath, [entry, "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /Usage: iris <command> \[options\]/);
  const invalid = spawnSync(process.execPath, [entry, "not-a-command"], { encoding: "utf8" });
  assert.equal(invalid.status, 2, invalid.stderr);
  assert.match(invalid.stderr, /unknown command/);
}

test("direct CLI entrypoint executes main", () => {
  assertEntrypoint(cli);
});

test("npm-style bin symlinks execute both CLI aliases", (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "iris-bin-"));
  try {
    const bin = path.join(temp, "node_modules", ".bin");
    fs.mkdirSync(bin, { recursive: true });
    for (const name of ["iris", "iris-cli"]) {
      const entry = path.join(bin, name);
      try {
        fs.symlinkSync(cli, entry, "file");
      } catch (error) {
        // Unix npm uses these symlinks; Windows npm uses native shim scripts.
        if (process.platform === "win32" && (error as NodeJS.ErrnoException).code === "EPERM") {
          t.skip("Windows symlink privilege unavailable; packed npm smoke uses actual shims");
          return;
        }
        throw error;
      }
      assertEntrypoint(entry);
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("importing CLI with a non-file argv[1] does not execute main", () => {
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(pathToFileURL(cli).href)})`, "no-such-cli-entrypoint"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
});
