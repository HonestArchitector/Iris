// Extracts release notes for a given tag/version (e.g. v0.1.0 or 0.1.0) from extension/CHANGELOG.md
// and wraps them into a formatted GitHub Release description.
// Usage: node extension/scripts/release-notes.mjs v0.1.0 [--out release-notes.md]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const extensionDir = path.resolve(scriptDir, "..");
const changelogPath = path.join(extensionDir, "CHANGELOG.md");

const rawTag = process.argv[2];
if (!rawTag) {
  console.error("Usage: node release-notes.mjs <tag-or-version> [--out <file>]");
  process.exit(2);
}
const version = rawTag.replace(/^v/, "");
const tag = `v${version}`;

const outIdx = process.argv.indexOf("--out");
const outFile = outIdx > 0 ? process.argv[outIdx + 1] : undefined;

const changelog = fs.readFileSync(changelogPath, "utf8").replace(/\r\n/g, "\n");
const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const headingRe = new RegExp(`^##[ \\t]+${escaped}(?:[ \\t]+.*)?$`, "m");
const match = headingRe.exec(changelog);
if (!match) {
  console.error(`ERROR: Section "## ${version}" not found in ${changelogPath}. Update extension/CHANGELOG.md before releasing.`);
  process.exit(1);
}

const afterHeading = changelog.slice(match.index + match[0].length);
const nextHeading = /^##\s+/m.exec(afterHeading);
const section = (nextHeading ? afterHeading.slice(0, nextHeading.index) : afterHeading).trim();

if (!section) {
  console.error(`ERROR: Section "## ${version}" in ${changelogPath} is empty.`);
  process.exit(1);
}

const body = [
  `# Iris ${tag}`,
  "",
  "![Architecture View in Iris](https://raw.githubusercontent.com/HonestArchitector/Iris/main/docs/images/architecture-view.png)",
  "",
  section,
  "",
  "## Packages Included",
  "",
  "- **Core extension:** `aine-iris-" + version + ".vsix` (UI, Architecture View, Dependency Graph, DSM, UML, Structural Metrics, AI chat participants, embedded MCP server)",
  "- **Cross-platform language packs:** `iris-csharp`, `iris-java`, `iris-kotlin`, `iris-python`, `iris-ruby`, `iris-typescript` (TypeScript & JavaScript)",
  "- **Native platform packs (`iris-go` & `iris-rust`):** `win32-x64`, `win32-arm64`, `linux-x64`, `linux-arm64`, `alpine-x64`, `darwin-x64`, `darwin-arm64`",
  "",
  "## Installation",
  "",
  "- **VS Code Marketplace / Open VSX:** install `honestarchitector.aine-iris` and the language packs for your stack.",
  "- **Manual `.vsix` install:** download `aine-iris-" + version + ".vsix` plus the language pack(s) for your OS/architecture and run:",
  "  ```bash",
  `  code --install-extension aine-iris-${version}.vsix`,
  "  ```",
  "- **GitHub Action (CI PR delta):** `HonestArchitector/Iris@" + tag + "`",
  "",
  `Full changelog: [extension/CHANGELOG.md](https://github.com/HonestArchitector/Iris/blob/${tag}/extension/CHANGELOG.md)`,
  "",
].join("\n");

if (outFile) {
  fs.writeFileSync(outFile, body, "utf8");
  console.log(`Wrote release notes for ${tag} to ${outFile}`);
} else {
  process.stdout.write(body);
}
