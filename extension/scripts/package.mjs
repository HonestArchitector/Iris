// Builds the core .vsix and a .vsix per language pack into dist/ (D-046, D-056, D-062).
//   node scripts/package.mjs [--target win32-x64] [--only aine-iris,iris-go] [--bundle-only]   (target: this machine)
// This is build tooling, not shipped code: it may name languages. The shipped core reads only the registry entries
// of the packs and packs.json, both written here from each analyzer's own manifest.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const extension = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repository = path.resolve(extension, "..");
const bundle = path.join(extension, "bundle");

// VS Code targets and the matching Go platform.
const goPlatforms = {
  "win32-x64": ["windows", "amd64"], "win32-arm64": ["windows", "arm64"],
  "linux-x64": ["linux", "amd64"], "linux-arm64": ["linux", "arm64"], "alpine-x64": ["linux", "amd64"],
  "darwin-x64": ["darwin", "amd64"], "darwin-arm64": ["darwin", "arm64"],
};

const argumentIndex = process.argv.indexOf("--target");
const target = argumentIndex > 0 ? process.argv[argumentIndex + 1] : `${process.platform}-${process.arch}`;
if (!goPlatforms[target]) {
  console.error(`unknown target "${target}"; known: ${Object.keys(goPlatforms).join(", ")}`);
  process.exit(2);
}

const bundleOnly = process.argv.includes("--bundle-only");
const onlyIndex = process.argv.indexOf("--only");
const only = !bundleOnly && onlyIndex > 0 ? process.argv[onlyIndex + 1].split(",") : undefined;
const need = (packName) => !only || only.includes(packName);

function run(command, args, options = {}) {
  console.log(`> ${command} ${args.join(" ")}`);
  return execFileSync(command, args, { stdio: ["ignore", "pipe", "inherit"], encoding: "utf8", ...options });
}

function manifest(command, args, options) {
  const parsed = JSON.parse(run(command, [...args, "manifest"], options));
  if (!parsed.files?.length) throw new Error(`${parsed.name}: the manifest has no "files" (contract manifest 1.2.0)`);
  return parsed;
}

fs.rmSync(bundle, { recursive: true, force: true });
fs.mkdirSync(bundle, { recursive: true });
const analyzers = [];

// C#: a framework-dependent build runs on every platform; the runtime comes from the .NET Install Tool extension.
if (need("iris-csharp")) {
  const out = path.join(bundle, "csharp");
  run("dotnet", ["publish", "src/Iris.Analyzer.CSharp", "-c", "Release", "--self-contained", "false",
    "-p:UseAppHost=false", "-p:SatelliteResourceLanguages=en", "-p:GenerateDocumentationFile=false", "-o", out, "-v", "q", "--nologo"],
  { cwd: path.join(repository, "analyzers", "csharp"), stdio: ["ignore", "inherit", "inherit"] });
  for (const file of fs.readdirSync(out).filter((f) => f.endsWith(".pdb") || f.endsWith(".xml"))) fs.rmSync(path.join(out, file));
  const config = JSON.parse(fs.readFileSync(path.join(out, "iris-csharp.runtimeconfig.json"), "utf8"));
  const framework = config.runtimeOptions.framework ?? config.runtimeOptions.frameworks[0];
  const version = framework.version.split(".").slice(0, 2).join(".");
  const { language, files } = manifest("dotnet", [path.join(out, "iris-csharp.dll")]);
  analyzers.push({
    language, files,
    command: ["${runtime}", "${bundle}/csharp/iris-csharp.dll"],
    runtime: {
      name: `the .NET ${version} runtime`,
      extension: "ms-dotnettools.vscode-dotnet-runtime",
      command: "dotnet.acquire",
      argument: { version, mode: "runtime" },
      resultField: "dotnetPath",
    },
  });
}

// Go: a static binary for the target platform.
if (need("iris-go")) {
  const [goos, goarch] = goPlatforms[target];
  const name = goos === "windows" ? "iris-go.exe" : "iris-go";
  const cwd = path.join(repository, "analyzers", "go");
  run("go", ["build", "-trimpath", "-ldflags", "-s -w", "-o", path.join(bundle, "go", name), "./cmd/iris-go"],
    { cwd, env: { ...process.env, GOOS: goos, GOARCH: goarch, CGO_ENABLED: "0" } });
  // The manifest comes from a build for this machine: the target binary may not run here.
  const { language, files } = manifest("go", ["run", "./cmd/iris-go"], { cwd });
  analyzers.push({ language, files, command: [`\${bundle}/go/${name}`] });
}

// TypeScript and JavaScript: one program on the Node of VS Code (D-055).
if (need("iris-typescript")) {
  const source = path.join(repository, "analyzers", "typescript");
  const out = path.join(bundle, "typescript");
  const compiler = path.join(source, "node_modules", "typescript");
  fs.rmSync(path.join(source, "dist"), { recursive: true, force: true });
  run(process.execPath, [path.join(compiler, "bin", "tsc"), "-p", "tsconfig.build.json"], { cwd: source, stdio: ["ignore", "inherit", "inherit"] });
  fs.mkdirSync(path.join(out, "lib"), { recursive: true });
  for (const file of fs.readdirSync(path.join(source, "dist"))) {
    const text = fs.readFileSync(path.join(source, "dist", file), "utf8").replaceAll('from "typescript"', 'from "./lib/typescript.js"');
    fs.writeFileSync(path.join(out, file), text);
  }
  for (const file of ["rules.json", "practices.json"]) fs.copyFileSync(path.join(source, "src", file), path.join(out, file));
  fs.writeFileSync(path.join(out, "package.json"), JSON.stringify({ type: "module", private: true }) + "\n");
  fs.writeFileSync(path.join(out, "lib", "package.json"), JSON.stringify({ type: "commonjs", private: true }) + "\n");
  for (const file of fs.readdirSync(path.join(compiler, "lib")).filter((f) => f === "typescript.js" || /^lib\..*\.d\.ts$/.test(f))) {
    fs.copyFileSync(path.join(compiler, "lib", file), path.join(out, "lib", file));
  }
  fs.copyFileSync(path.join(compiler, "LICENSE.txt"), path.join(out, "lib", "LICENSE.txt"));
  for (const extra of [[], ["--language", "javascript"]]) {
    const { language, files } = manifest(process.execPath, [path.join(out, "main.js"), ...extra]);
    analyzers.push({ language, files, command: ["${node}", "${bundle}/typescript/main.js", ...extra] });
  }
}

// Python: the sources run on the person's interpreter in isolated mode (-I) (D-057).
if (need("iris-python")) {
  const source = path.join(repository, "analyzers", "python");
  const out = path.join(bundle, "python");
  fs.mkdirSync(path.join(out, "iris_python"), { recursive: true });
  fs.copyFileSync(path.join(source, "main.py"), path.join(out, "main.py"));
  for (const file of fs.readdirSync(path.join(source, "iris_python")).filter((f) => f.endsWith(".py") || f.endsWith(".json"))) {
    fs.copyFileSync(path.join(source, "iris_python", file), path.join(out, "iris_python", file));
  }
  const { language, files } = manifest(process.execPath, [path.join(source, "run.mjs")]);
  analyzers.push({
    language, files,
    command: ["${runtime}", "-I", "${bundle}/python/main.py"],
    runtime: {
      name: "Python 3.10 or newer",
      extension: "ms-python.python",
      command: "python.interpreterPath",
      argument: { workspaceFolder: "${folder}" },
      path: ["python3", "python", "py"],
      check: ["-I", "-c", "import sys; sys.exit(sys.version_info < (3, 10))"],
      installUrl: "https://www.python.org/downloads/",
    },
  });
}

// Java: one jar for every platform (class files of release 17) (D-058).
if (need("iris-java")) {
  const out = path.join(bundle, "java");
  fs.mkdirSync(out, { recursive: true });
  const runner = path.join(repository, "analyzers", "java", "run.mjs");
  run(process.execPath, [runner, "--jar", path.join(out, "iris-java.jar")], { stdio: ["ignore", "inherit", "inherit"] });
  const { language, files } = manifest(process.execPath, [runner]);
  analyzers.push({
    language, files,
    command: ["${runtime}", "-jar", "${bundle}/java/iris-java.jar"],
    runtime: {
      name: "a JDK 17 or newer",
      settings: ["java.jdt.ls.java.home", "java.home"],
      environment: ["JAVA_HOME"],
      home: "bin/java",
      path: ["java"],
      check: ["--add-modules", "jdk.compiler", "-jar", "${bundle}/java/iris-java.jar", "manifest"],
      installUrl: "https://adoptium.net/",
    },
  });
}

// Kotlin: the analyzer jar and the jars of the Kotlin compiler (D-059).
if (need("iris-kotlin")) {
  const out = path.join(bundle, "kotlin");
  const runner = path.join(repository, "analyzers", "kotlin", "run.mjs");
  run(process.execPath, [runner, "--bundle", out], { stdio: ["ignore", "inherit", "inherit"] });
  const { language, files } = manifest(process.execPath, [runner]);
  analyzers.push({
    language, files,
    command: ["${runtime}", "-jar", "${bundle}/kotlin/iris-kotlin.jar"],
    runtime: {
      name: "Java 17 or newer",
      settings: ["java.jdt.ls.java.home", "java.home"],
      environment: ["JAVA_HOME"],
      home: "bin/java",
      path: ["java"],
      check: ["-jar", "${bundle}/kotlin/iris-kotlin.jar", "manifest"],
      installUrl: "https://adoptium.net/",
    },
  });
}

// Ruby: the sources run on Ruby 3.3+ from PATH without gems (D-061).
if (need("iris-ruby")) {
  const source = path.join(repository, "analyzers", "ruby");
  const out = path.join(bundle, "ruby");
  fs.mkdirSync(path.join(out, "lib", "iris_ruby"), { recursive: true });
  fs.copyFileSync(path.join(source, "main.rb"), path.join(out, "main.rb"));
  for (const file of fs.readdirSync(path.join(source, "lib", "iris_ruby")).filter((f) => f.endsWith(".rb") || f.endsWith(".json"))) {
    fs.copyFileSync(path.join(source, "lib", "iris_ruby", file), path.join(out, "lib", "iris_ruby", file));
  }
  const { language, files } = manifest(process.execPath, [path.join(source, "run.mjs")]);
  analyzers.push({
    language, files,
    command: ["${runtime}", "--disable-gems", "${bundle}/ruby/main.rb"],
    runtime: {
      name: "Ruby 3.3 or newer",
      path: ["ruby"],
      check: ["--disable-gems", "${bundle}/ruby/main.rb", "manifest"],
      installUrl: "https://www.ruby-lang.org/en/documentation/installation/",
    },
  });
}

// Rust: a native binary compiled with cargo (D-080). No runtime needed on the user's machine.
if (need("iris-rust")) {
  const rustTargets = {
    "win32-x64": "x86_64-pc-windows-msvc", "win32-arm64": "aarch64-pc-windows-msvc",
    "linux-x64": "x86_64-unknown-linux-gnu", "linux-arm64": "aarch64-unknown-linux-gnu",
    "alpine-x64": "x86_64-unknown-linux-musl",
    "darwin-x64": "x86_64-apple-darwin", "darwin-arm64": "aarch64-apple-darwin",
  };
  const cwd = path.join(repository, "analyzers", "rust");
  const isWin = target.startsWith("win32-");
  const binName = isWin ? "iris-rust.exe" : "iris-rust";
  const hostTarget = `${process.platform}-${process.arch}`;
  const explicitTriple = process.env.IRIS_RUST_TARGET;
  const cargoArgs = ["build", "--release"];
  let builtBin;
  if (explicitTriple) {
    cargoArgs.push("--target", explicitTriple);
    builtBin = path.join(cwd, "target", explicitTriple, "release", binName);
  } else if (target !== hostTarget) {
    const triple = rustTargets[target];
    cargoArgs.push("--target", triple);
    builtBin = path.join(cwd, "target", triple, "release", binName);
  } else {
    builtBin = path.join(cwd, "target", "release", binName);
  }
  run("cargo", cargoArgs, { cwd, stdio: ["ignore", "inherit", "inherit"] });
  const out = path.join(bundle, "rust");
  fs.mkdirSync(out, { recursive: true });
  const packedBin = path.join(out, binName);
  fs.copyFileSync(builtBin, packedBin);
  const canRunBuilt = target === hostTarget || (target === "alpine-x64" && hostTarget === "linux-x64");
  const { language, files } = canRunBuilt
    ? manifest(packedBin, [])
    : manifest("cargo", ["run", "--quiet", "--"], { cwd });
  analyzers.push({ language, files, command: [`\${bundle}/rust/${binName}`] });
}

fs.writeFileSync(path.join(bundle, "analyzers.json"), JSON.stringify({ analyzers }, null, 2) + "\n");
console.log(`bundle/analyzers.json: ${analyzers.map((a) => a.language).join(", ")}`);

// Language packs (D-056, D-062): one extension per analyzer folder of the bundle, without code, that depends on the
// core and holds its registry entries under "iris" in package.json. Only a pack with a native program is per target.
const packInfo = {
  csharp: { title: "C#", needs: "the .NET runtime; the .NET Install Tool extension installs it for you", keywords: ["csharp", "c#", "dotnet", "roslyn"] },
  go: { title: "Go", native: true, needs: "nothing: the pack carries a binary for your platform", keywords: ["go", "golang"] },
  typescript: { title: "TypeScript and JavaScript", needs: "nothing beyond VS Code", keywords: ["typescript", "javascript", "node"] },
  python: { title: "Python", needs: "Python 3.10 or newer, the interpreter the Python extension selected or one from PATH", keywords: ["python"] },
  java: { title: "Java", needs: "a JDK 17 or newer", keywords: ["java", "jdk"] },
  kotlin: { title: "Kotlin", needs: "Java 17 or newer", keywords: ["kotlin", "jvm"] },
  ruby: { title: "Ruby", needs: "Ruby 3.3 or newer in PATH", keywords: ["ruby", "prism"] },
  rust: { title: "Rust", native: true, needs: "nothing: the pack carries a binary for your platform", keywords: ["rust", "cargo", "syn"] },
};
const folderOf = (analyzer) => analyzer.command.find((part) => part.startsWith("${bundle}/")).split("/")[1];
for (const analyzer of analyzers) if (!packInfo[folderOf(analyzer)]) throw new Error(`${analyzer.language}: no language pack for bundle/${folderOf(analyzer)}`);
const packs = Object.keys(packInfo)
  .map((folder) => ({ folder, name: `iris-${folder}`, ...packInfo[folder], analyzers: analyzers.filter((a) => folderOf(a) === folder) }))
  .filter((p) => p.analyzers.length > 0);

// The core knows the packs it can offer by name and files (D-062); only write packs.json on a full build.
if (!only) {
  const known = packs.map((pack) => ({ name: pack.name, analyzers: pack.analyzers.map(({ language, files }) => ({ language, files })) }));
  fs.writeFileSync(path.join(extension, "packs.json"), JSON.stringify(known, null, 2) + "\n");
  console.log(`packs.json: ${packs.map((p) => p.name).join(", ")}`);
}

if (!bundleOnly) {
  const core = JSON.parse(fs.readFileSync(path.join(extension, "package.json"), "utf8"));
  const vsce = path.join(extension, "node_modules", "@vscode", "vsce", "vsce");
  const out = path.join(extension, "dist");
  fs.mkdirSync(out, { recursive: true });

  // The license of the repository goes into the core as a copy that git ignores; each pack gets its own below.
  fs.copyFileSync(path.join(repository, "LICENSE"), path.join(extension, "LICENSE"));
  // The core is the same on every platform: it carries no analyzer and ships esbuild bundles (D-073).
  if (!only || only.includes(core.name)) {
    run(process.execPath, [vsce, "package", "--no-dependencies", "-o", path.join(out, `${core.name}-${core.version}.vsix`)], { cwd: extension, stdio: ["ignore", "inherit", "inherit"] });
  }
  for (const pack of packs.filter((p) => !only || only.includes(p.name))) {
    const folder = path.join(extension, "packs", pack.name);
    fs.rmSync(folder, { recursive: true, force: true });
    fs.mkdirSync(folder, { recursive: true });
    fs.cpSync(path.join(bundle, pack.folder), path.join(folder, "bundle", pack.folder), { recursive: true });
    const manifestObj = {
      name: pack.name,
      displayName: `Iris: ${pack.title}`,
      description: `Adds native ${pack.title} analysis to Iris (All In Eye): Architecture View (6 patterns), Type Architecture zones, clean graphs & DSM without multi-edges, automatic third-party exclusions, concurrency heuristics, Structural Metrics, and AI/MCP context — 100% local, no verdicts.`,
      version: core.version,
      publisher: core.publisher,
      ...(core.license ? { license: core.license } : {}),
      ...(core.repository ? { repository: core.repository } : {}),
      ...(core.homepage ? { homepage: core.homepage } : {}),
      ...(core.bugs ? { bugs: core.bugs } : {}),
      ...(core.private ? { private: true } : {}),
      engines: core.engines,
      ...(core.icon ? { icon: path.posix.basename(core.icon) } : {}),
      categories: ["Linters"],
      keywords: [...pack.keywords, "static analysis", "code metrics", "architecture", "dependency graph", "concurrency", "dsm", "mcp", "iris", "aine", "all-in-eye"],
      extensionDependencies: [`${core.publisher}.${core.name}`],
      files: ["bundle/**", "README.md", "CHANGELOG.md", "LICENSE", ...(core.icon ? [path.posix.basename(core.icon)] : [])],
      iris: { analyzers: pack.analyzers },
      ...(core.galleryBanner ? { galleryBanner: core.galleryBanner } : {}),
    };
    fs.writeFileSync(path.join(folder, "package.json"), JSON.stringify(manifestObj, null, 2) + "\n");
    const coreUrl = `https://marketplace.visualstudio.com/items?itemName=${core.publisher}.${core.name}`;
    const openVsxUrl = `https://open-vsx.org/extension/${core.publisher}/${core.name}`;
    fs.writeFileSync(path.join(folder, "README.md"), [
      `# Iris: ${pack.title}`,
      "",
      `**Adds native ${pack.title} analysis to [Iris](${coreUrl}): Architecture View (6 patterns), colored Type Architecture zones, clean dependency graphs & DSM matrix without multi-edges, automatic third-party exclusions, UML diagrams, concurrency analysis, Structural Metrics, and structural context for AI agents — 100% local, without verdicts.**`,
      "",
      `This language pack ships the native ${pack.title} analyzer with incremental caching, built-in third-party folder exclusions, and concurrency heuristics (\`CON001–CON006\`). [Iris](${coreUrl}) (installed automatically alongside it) runs the analyzer and shows the Architecture View by default, colored Type Architecture zones, notable CodeLens metrics, findings with Quick Fixes in the Inspector, clean dependency graphs and DSM matrices, UML class diagrams, built-in Structural Metrics, and an embedded MCP server.`,
      "",
      "![Architecture View in Iris](https://raw.githubusercontent.com/HonestArchitector/Iris/main/docs/images/architecture-view.png)",
      "",
      "## Quick Start",
      "",
      `1. Open a folder with ${pack.title} source files.`,
      "2. Click the **Iris** icon in the Activity Bar and press **Analyze Workspace**.",
      "",
      `**Runtime requirement:** ${pack.needs}.`,
      "",
      "## Links",
      "",
      `[VS Code Marketplace](${coreUrl}) · [Open VSX](${openVsxUrl}) · [Changelog](https://github.com/HonestArchitector/Iris/blob/main/extension/CHANGELOG.md) · [Releases](https://github.com/HonestArchitector/Iris/releases) · [Source code](https://github.com/HonestArchitector/Iris) · [Issues](https://github.com/HonestArchitector/Iris/issues) · MIT License`,
      "",
    ].join("\n"));
    fs.copyFileSync(path.join(extension, "CHANGELOG.md"), path.join(folder, "CHANGELOG.md"));
    fs.copyFileSync(path.join(extension, "..", "LICENSE"), path.join(folder, "LICENSE"));
    if (core.icon) fs.copyFileSync(path.join(extension, core.icon), path.join(folder, path.posix.basename(core.icon)));
    const file = `${pack.name}-${pack.native ? target + "-" : ""}${core.version}.vsix`;
    run(process.execPath, [vsce, "package", ...(pack.native ? ["--target", target] : []), "--no-dependencies", "-o", path.join(out, file)],
      { cwd: folder, stdio: ["ignore", "inherit", "inherit"] });
  }
}
