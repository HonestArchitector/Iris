import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const bin = path.join(dir, "target", "release", process.platform === "win32" ? "iris-rust.exe" : "iris-rust");

if (!fs.existsSync(bin)) {
  const args = ["build", "--release"];
  execFileSync("cargo", args, { cwd: dir, stdio: ["ignore", "inherit", "inherit"] });
}

const result = spawnSync(bin, process.argv.slice(2), { stdio: "inherit" });
process.exit(result.status ?? 1);
