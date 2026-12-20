#!/usr/bin/env node
/**
 * Verifies that `packs.json` stays byte-for-byte identical (parsed JSON)
 * across `extension/`, `ci/`, and `sdk/`.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const files = [
  "extension/packs.json",
  "ci/packs.json",
  "sdk/packs.json",
];

function canonical(relPath) {
  const full = path.join(repoRoot, relPath);
  if (!fs.existsSync(full)) {
    throw new Error(`missing ${relPath}`);
  }
  return JSON.stringify(JSON.parse(fs.readFileSync(full, "utf8")));
}

const baseline = canonical(files[0]);
const mismatches = [];
for (const file of files.slice(1)) {
  if (canonical(file) !== baseline) {
    mismatches.push(file);
  }
}

if (mismatches.length > 0) {
  console.error(`packs.json drift detected against ${files[0]}: ${mismatches.join(", ")}`);
  process.exit(1);
}

console.log(`packs.json in sync across ${files.join(", ")}`);
