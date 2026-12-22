// The extension ships the schemas and design tokens it validates/renders against;
// the sources of truth stay in contracts/ and docs/.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const source = path.join(repo, "contracts");
const target = path.resolve(here, "../contracts");

fs.mkdirSync(target, { recursive: true });
for (const file of fs.readdirSync(source).filter((f) => f.endsWith(".schema.json"))) {
  fs.copyFileSync(path.join(source, file), path.join(target, file));
}

// Sync VS Code design tokens and brand icons from docs/ into media/ so Webviews and Activity Bar stay aligned.
const tokensSrc = path.join(repo, "docs", "iris-vscode-tokens.css");
const mediaDir = path.resolve(here, "../media");
if (fs.existsSync(tokensSrc)) {
  fs.mkdirSync(mediaDir, { recursive: true });
  fs.copyFileSync(tokensSrc, path.join(mediaDir, "iris-vscode-tokens.css"));
}

const brandSrc = path.join(repo, "docs", "brand");
const brandDst = path.join(mediaDir, "brand");
if (fs.existsSync(brandSrc)) {
  fs.mkdirSync(path.join(brandDst, "icons"), { recursive: true });
  for (const file of fs.readdirSync(brandSrc).filter((f) => f.endsWith(".svg"))) {
    fs.copyFileSync(path.join(brandSrc, file), path.join(brandDst, file));
  }
  const iconsSrc = path.join(brandSrc, "icons");
  if (fs.existsSync(iconsSrc)) {
    for (const file of fs.readdirSync(iconsSrc).filter((f) => f.endsWith(".svg"))) {
      fs.copyFileSync(path.join(iconsSrc, file), path.join(brandDst, "icons", file));
    }
  }
}
