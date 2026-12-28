import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  BUILT_IN_IGNORED_DIRS,
  filterIrisFactsByIgnore,
  isGitignoredPath,
  parseGitignore,
  parseGitmodules,
  safeAnalyzerExcludeGlobs,
} from "./adapters/ignore.ts";
import {
  NativeIrisAdapter,
  currentTarget,
  downloadPack,
  parseSha256Sums,
  verifySha256,
  walkProjectFiles,
} from "./adapters/nativeAdapter.ts";
import type { IrisFacts } from "./domain/irisFacts.ts";
import type { LanguageAdapter } from "./adapters/types.ts";
import { LiveWorkspaceManager } from "./mcp/watcher.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
}

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Builds a valid uncompressed (STORE) ZIP buffer containing the given files. */
function buildZip(entries: Record<string, string>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const [name, content] of Object.entries(entries)) {
    const nameBuf = Buffer.from(name, "utf8");
    const dataBuf = Buffer.from(content, "utf8");
    const crc = crc32(dataBuf);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, dataBuf);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(dataBuf.length, 20);
    central.writeUInt32LE(dataBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);

    offset += local.length + nameBuf.length + dataBuf.length;
  }

  const centralSize = centralParts.reduce((acc, b) => acc + b.length, 0);
  const count = Object.keys(entries).length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(count, 8);
  eocd.writeUInt16LE(count, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function sha256(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

function createFakePackVsix(language: string): Buffer {
  const pkg = {
    name: `iris-${language}`,
    version: "0.1.0",
    iris: {
      analyzers: [
        {
          language,
          command: ["node", "./analyzer.js"],
          files: [`**/*.${language}`],
        },
      ],
    },
  };
  return buildZip({
    "extension/package.json": JSON.stringify(pkg),
    "extension/bundle/analyzer.js": "// stub\n",
  });
}

describe("stage41 ignore rules", () => {
  it("includes union of built-in and default exclude directories", () => {
    for (const dir of [
      ".git",
      ".iris",
      "node_modules",
      "vendor",
      "third_party",
      "third-party",
      "externals",
      "submodules",
      "bower_components",
      ".venv",
      "venv",
      "__pycache__",
      "Pods",
      "packages",
    ]) {
      assert.equal(BUILT_IN_IGNORED_DIRS.has(dir), true, `missing ${dir}`);
    }
  });

  it("parses .gitignore comments, anchors, directoryOnly, and negations", () => {
    const rules = parseGitignore(
      [
        "# comment",
        "",
        "\\#literal.txt",
        "/root-only.log",
        "cache/",
        "*.ts",
        "!important.ts",
        "generated/",
        "!generated/keep.ts",
      ].join("\n"),
    );

    assert.equal(isGitignoredPath("#literal.txt", rules, false), true);
    assert.equal(isGitignoredPath("root-only.log", rules, false), true);
    assert.equal(isGitignoredPath("sub/root-only.log", rules, false), false);
    assert.equal(isGitignoredPath("cache", rules, false), false);
    assert.equal(isGitignoredPath("cache", rules, true), true);
    assert.equal(isGitignoredPath("cache/file.txt", rules, false), true);
    assert.equal(isGitignoredPath("src/app.ts", rules, false), true);
    assert.equal(isGitignoredPath("src/important.ts", rules, false), false);
    assert.equal(isGitignoredPath("generated/drop.js", rules, false), true);
    assert.equal(isGitignoredPath("generated/keep.ts", rules, false), false);
  });

  it("parses .gitmodules paths into sorted globs", () => {
    const globs = parseGitmodules(
      [
        '[submodule "ext/b"]',
        "  path = ext/b/",
        '[submodule "ext/a"]',
        '  path = "./ext/a"',
      ].join("\n"),
    );
    assert.deepEqual(globs, ["ext/a/**", "ext/b/**"]);
  });

  it("walkProjectFiles respects .gitignore, built-ins, .gitmodules, nested .gitignore, and !negations", () => {
    const root = makeTempDir("iris-stage41-walk-");
    try {
      writeFiles(root, {
        ".gitignore": [
          "# ignore logs, ts, and generated",
          "*.log",
          "*.ts",
          "!important.ts",
          "generated/",
          "!generated/keep.ts",
          "!generated/sub/deep.ts",
        ].join("\n"),
        ".gitmodules": ['[submodule "deps/foo"]', "  path = deps/foo"].join("\n"),
        "app.js": "export const x = 1;\n",
        "debug.log": "log\n",
        "ignored.ts": "export const a = 1;\n",
        "important.ts": "export const b = 2;\n",
        "third_party/lib.js": "export const tp = 1;\n",
        "Pods/pod.js": "export const p = 1;\n",
        "deps/foo/index.js": "export const sub = 1;\n",
        "generated/drop.js": "export const d = 1;\n",
        "generated/keep.ts": "export const k = 1;\n",
        "generated/sub/other.js": "export const o = 1;\n",
        "generated/sub/deep.ts": "export const dp = 1;\n",
        "src/.gitignore": "*.gen.js\n!keep.gen.js\n",
        "src/ok.js": "export const ok = 1;\n",
        "src/ignored.gen.js": "export const g = 1;\n",
        "src/keep.gen.js": "export const kg = 1;\n",
        "src/important.ts": "export const si = 1;\n",
        "src/drop.ts": "export const sd = 1;\n",
      });

      const found = walkProjectFiles(root).sort();

      assert.ok(found.includes("app.js"));
      assert.ok(found.includes("important.ts"));
      assert.ok(found.includes("generated/keep.ts"));
      assert.ok(found.includes("generated/sub/deep.ts"));
      assert.ok(found.includes("src/ok.js"));
      assert.ok(found.includes("src/keep.gen.js"));
      assert.ok(found.includes("src/important.ts"));

      assert.ok(!found.includes("debug.log"));
      assert.ok(!found.includes("ignored.ts"));
      assert.ok(!found.includes("third_party/lib.js"));
      assert.ok(!found.includes("Pods/pod.js"));
      assert.ok(!found.includes("deps/foo/index.js"));
      assert.ok(!found.includes("generated/drop.js"));
      assert.ok(!found.includes("generated/sub/other.js"));
      assert.ok(!found.includes("src/ignored.gen.js"));
      assert.ok(!found.includes("src/drop.ts"));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("stage41 watcher ignore", () => {
  it("ignores .gitignore entries and reloads matcher on .gitignore / .gitmodules edits", () => {
    const root = makeTempDir("iris-stage41-watcher-");
    const noopAdapter: LanguageAdapter = {
      name: "noop",
      async analyze() {
        return { runs: [], skipped: [], failures: [] };
      },
    };
    const manager = new LiveWorkspaceManager({
      root,
      watch: false,
      refreshPolicy: "manual",
      adapter: noopAdapter,
    });

    try {
      writeFiles(root, {
        ".gitignore": "ignored_dir/\n",
        "ignored_dir/a.ts": "export const a = 1;\n",
        "src/b.ts": "export const b = 2;\n",
        "nested/.gitignore": "secret.ts\n",
        "nested/secret.ts": "export const s = 1;\n",
        "nested/public.ts": "export const p = 1;\n",
      });

      // Recreate manager after files exist so initial root .gitignore is loaded.
      manager.close();
      const mgr = new LiveWorkspaceManager({
        root,
        watch: false,
        refreshPolicy: "manual",
        adapter: noopAdapter,
      });

      try {
        assert.equal(mgr.notifyFileChange("ignored_dir/a.ts"), false);
        assert.equal(mgr.notifyFileChange("nested/secret.ts"), false);
        assert.equal(mgr.notifyFileChange("third_party/lib.ts"), false);
        assert.equal(mgr.isStale(), false);

        assert.equal(mgr.notifyFileChange("nested/public.ts"), true);
        assert.equal(mgr.isStale(), true);

        // Update .gitignore to stop ignoring ignored_dir/a.ts and start ignoring src/b.ts.
        fs.writeFileSync(path.join(root, ".gitignore"), "src/b.ts\n", "utf8");
        assert.equal(mgr.notifyFileChange(".gitignore"), false);
        assert.equal(mgr.notifyFileChange("src/b.ts"), false);
        assert.equal(mgr.notifyFileChange("ignored_dir/a.ts"), true);

        // Update .gitmodules and verify matcher rebuilds without triggering refresh.
        fs.writeFileSync(
          path.join(root, ".gitmodules"),
          '[submodule "ext/mod"]\n\tpath = ext/mod\n',
          "utf8",
        );
        assert.equal(mgr.notifyFileChange(".gitmodules"), false);
        assert.equal(mgr.notifyFileChange("ext/mod/index.ts"), false);
      } finally {
        mgr.close();
      }
    } finally {
      manager.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("stage41 sha256 verification and downloadPack", () => {
  it("parses SHA256SUMS entries with binary marker, ./ prefix, comments, and uppercase hex", () => {
    const hex1 = "A".repeat(64);
    const hex2 = "b".repeat(64);
    const sums = parseSha256Sums(
      [
        "# checksum manifest",
        "",
        `${hex1}  ./dist/iris-go-linux-x64-0.1.0.vsix`,
        `${hex2} *iris-ts-0.1.0.vsix`,
      ].join("\n"),
    );

    assert.equal(sums.get("dist/iris-go-linux-x64-0.1.0.vsix"), hex1.toLowerCase());
    assert.equal(sums.get("iris-go-linux-x64-0.1.0.vsix"), hex1.toLowerCase());
    assert.equal(sums.get("iris-ts-0.1.0.vsix"), hex2);
  });

  it("verifySha256 passes on match and throws explicit mismatch error on divergence", () => {
    const payload = Buffer.from("iris-pack-bytes");
    const good = sha256(payload);
    assert.doesNotThrow(() => verifySha256(payload, good.toUpperCase(), "pack.vsix"));
    assert.throws(
      () => verifySha256(payload, "0".repeat(64), "pack.vsix"),
      /SHA-256 mismatch/,
    );
  });

  it("downloadPack succeeds and unpacks when SHA256SUMS matches", async () => {
    const cacheDir = makeTempDir("iris-stage41-dl-ok-");
    try {
      const target = currentTarget();
      const assetName = `iris-go-${target}-0.1.0.vsix`;
      const vsix = createFakePackVsix("go");
      const sumsText = `${sha256(vsix)}  ${assetName}\n`;

      const mockFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url.includes("/releases/")) {
          return new Response(
            JSON.stringify({
              tag_name: "v0.1.0",
              assets: [
                { name: assetName, browser_download_url: `https://example.test/${assetName}` },
                { name: "SHA256SUMS", browser_download_url: "https://example.test/SHA256SUMS" },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.endsWith("/SHA256SUMS")) return new Response(sumsText, { status: 200 });
        if (url.endsWith(`/${assetName}`)) return new Response(new Uint8Array(vsix), { status: 200 });
        return new Response("not found", { status: 404 });
      };

      const analyzers = await downloadPack("iris-go", cacheDir, "v0.1.0", mockFetch);
      assert.equal(analyzers.length, 1);
      assert.equal(analyzers[0].language, "go");
      const unpackedPkg = path.join(cacheDir, "v0.1.0", path.basename(assetName, ".vsix"), "extension", "package.json");
      assert.equal(fs.existsSync(unpackedPkg), true);
    } finally {
      fs.rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it("downloadPack supports single-asset bare .sha256 file", async () => {
    const cacheDir = makeTempDir("iris-stage41-dl-bare-");
    try {
      const target = currentTarget();
      const assetName = `iris-go-${target}-0.1.0.vsix`;
      const vsix = createFakePackVsix("go");

      const mockFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url.includes("/releases/")) {
          return new Response(
            JSON.stringify({
              tag_name: "v0.1.0",
              assets: [
                { name: assetName, browser_download_url: `https://example.test/${assetName}` },
                { name: `${assetName}.sha256`, browser_download_url: `https://example.test/${assetName}.sha256` },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.endsWith(".sha256")) return new Response(`${sha256(vsix)}\n`, { status: 200 });
        if (url.endsWith(`/${assetName}`)) return new Response(new Uint8Array(vsix), { status: 200 });
        return new Response("not found", { status: 404 });
      };

      const analyzers = await downloadPack("iris-go", cacheDir, "v0.1.0", mockFetch);
      assert.equal(analyzers.length, 1);
      assert.equal(analyzers[0].language, "go");
    } finally {
      fs.rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it("downloadPack rejects mismatched SHA-256 and leaves no unpacked files or .vsix", async () => {
    const cacheDir = makeTempDir("iris-stage41-dl-bad-");
    try {
      const target = currentTarget();
      const assetName = `iris-go-${target}-0.1.0.vsix`;
      const vsix = createFakePackVsix("go");
      const sumsText = `${"f".repeat(64)}  ${assetName}\n`;

      const mockFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url.includes("/releases/")) {
          return new Response(
            JSON.stringify({
              tag_name: "v0.1.0",
              assets: [
                { name: assetName, browser_download_url: `https://example.test/${assetName}` },
                { name: "SHA256SUMS", browser_download_url: "https://example.test/SHA256SUMS" },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.endsWith("/SHA256SUMS")) return new Response(sumsText, { status: 200 });
        if (url.endsWith(`/${assetName}`)) return new Response(new Uint8Array(vsix), { status: 200 });
        return new Response("not found", { status: 404 });
      };

      await assert.rejects(
        () => downloadPack("iris-go", cacheDir, "v0.1.0", mockFetch),
        /mismatch/i,
      );
      assert.deepEqual(fs.readdirSync(cacheDir), []);
    } finally {
      fs.rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it("downloadPack succeeds without SHA256SUMS for backward compatibility", async () => {
    const cacheDir = makeTempDir("iris-stage41-dl-nochecks-");
    try {
      const target = currentTarget();
      const assetName = `iris-go-${target}-0.1.0.vsix`;
      const vsix = createFakePackVsix("go");

      const mockFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url.includes("/releases/")) {
          return new Response(
            JSON.stringify({
              tag_name: "v0.1.0",
              assets: [
                { name: assetName, browser_download_url: `https://example.test/${assetName}` },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.endsWith(`/${assetName}`)) return new Response(new Uint8Array(vsix), { status: 200 });
        return new Response("not found", { status: 404 });
      };

      const analyzers = await downloadPack("iris-go", cacheDir, "v0.1.0", mockFetch);
      assert.equal(analyzers.length, 1);
      assert.equal(analyzers[0].language, "go");
    } finally {
      fs.rmSync(cacheDir, { recursive: true, force: true });
    }
  });
});

describe("stage41 safeAnalyzerExcludeGlobs and filterIrisFactsByIgnore", () => {
  it("exports sorted deduplicated globs from extraExclude, .gitmodules, and .gitignore without negations", () => {
    const root = makeTempDir("iris-stage41-safe-globs-");
    try {
      writeFiles(root, {
        ".gitmodules": '[submodule "vendor/sub"]\n  path = vendor/sub\n',
        ".gitignore": [
          "# build artifacts",
          "generated/",
          "/root.log",
          "*.tmp",
          "generated/",
        ].join("\n"),
      });

      const globs = safeAnalyzerExcludeGlobs(root, ["plain-module-name", "custom/**", "vendor/sub/**"]);
      assert.deepEqual(globs, [
        "**/*.tmp",
        "**/*.tmp/**",
        "**/generated/**",
        "custom/**",
        "root.log",
        "root.log/**",
        "vendor/sub/**",
      ]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("exports only positive .gitignore rules after the last ! negation", () => {
    const root = makeTempDir("iris-stage41-safe-globs-neg-");
    try {
      writeFiles(root, {
        ".gitmodules": '[submodule "deps/ext"]\n  path = deps/ext\n',
        ".gitignore": [
          "generated/",
          "*.log",
          "!generated/keep.ts",
          "cache/",
          "/tmp.out",
        ].join("\n"),
      });

      const globs = safeAnalyzerExcludeGlobs(root, ["extra/*"]);
      assert.deepEqual(globs, [
        "**/cache/**",
        "deps/ext/**",
        "extra/*",
        "tmp.out",
        "tmp.out/**",
      ]);
      assert.equal(globs.some((g) => g.includes("generated")), false);
      assert.equal(globs.some((g) => g.includes("*.log")), false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("filters ignored files, modules, types, functions, dependencies, and cycles including nested .gitignore", () => {
    const root = makeTempDir("iris-stage41-filter-facts-");
    try {
      writeFiles(root, {
        ".gitignore": "generated/\n*.ts\n!src/app.ts\n!src/other.ts\n!src/nested/keep.ts\n",
        "src/nested/.gitignore": "secret.ts\n",
      });

      const facts: IrisFacts & { cycles: { level: "type" | "module"; members: string[] }[] } = {
        schemaVersion: "1.3.0",
        analyzer: { name: "stub", version: "1.0.0", language: "typescript" },
        files: [
          { path: "src/app.ts", loc: 10, lines: 12, module: "mod:app" },
          { path: "src/other.ts", loc: 8, lines: 10, module: "mod:other" },
          { path: "generated/auto.ts", loc: 50, lines: 60, module: "mod:gen" },
          { path: "generated/helper.ts", loc: 20, lines: 25, module: "mod:app" },
          { path: "src/nested/secret.ts", loc: 15, lines: 18, module: "mod:app" },
          { path: "src/nested/keep.ts", loc: 5, lines: 6, module: "mod:app" },
        ],
        modules: [
          {
            id: "mod:app",
            name: "app",
            files: ["src/app.ts", "generated/helper.ts", "src/nested/secret.ts", "src/nested/keep.ts"],
            loc: 50,
          },
          { id: "mod:other", name: "other", files: ["src/other.ts"], loc: 8 },
          { id: "mod:gen", name: "gen", files: ["generated/auto.ts"], loc: 50 },
        ],
        types: [
          {
            id: "t:app",
            name: "App",
            module: "mod:app",
            kind: "class",
            isAbstract: false,
            location: { file: "src/app.ts", startLine: 1 },
          },
          {
            id: "t:other",
            name: "Other",
            module: "mod:other",
            kind: "class",
            isAbstract: false,
            location: { file: "src/other.ts", startLine: 1 },
          },
          {
            id: "t:gen",
            name: "GenType",
            module: "mod:gen",
            kind: "class",
            isAbstract: false,
            location: { file: "generated/auto.ts", startLine: 1 },
          },
          {
            id: "t:helper",
            name: "GenHelper",
            module: "mod:app",
            kind: "class",
            isAbstract: false,
            location: { file: "generated/helper.ts", startLine: 1 },
          },
          {
            id: "t:secret",
            name: "Secret",
            module: "mod:app",
            kind: "class",
            isAbstract: false,
            location: { file: "src/nested/secret.ts", startLine: 1 },
          },
        ],
        functions: [
          {
            id: "fn:app",
            name: "run",
            module: "mod:app",
            location: { file: "src/app.ts", startLine: 5 },
          },
          {
            id: "fn:helper",
            name: "genRun",
            module: "mod:app",
            location: { file: "generated/helper.ts", startLine: 3 },
          },
        ],
        dependencies: [
          { from: "t:app", to: "t:other", kind: "import", phase: "runtime" },
          { from: "t:app", to: "t:gen", kind: "import", phase: "runtime" },
          { from: "t:helper", to: "t:app", kind: "call", phase: "runtime" },
          { from: "mod:app", to: "mod:gen", kind: "import", phase: "runtime" },
          { from: "t:app", to: "t:secret", kind: "import", phase: "runtime" },
        ],
        cycles: [
          { level: "module", members: ["mod:app", "mod:other"] },
          { level: "module", members: ["mod:app", "mod:gen"] },
          { level: "type", members: ["t:app", "t:helper"] },
          { level: "type", members: ["t:app", "t:other"] },
        ],
      };

      const filtered = filterIrisFactsByIgnore(facts, root) as typeof facts;

      assert.deepEqual(filtered.files.map((f) => f.path), [
        "src/app.ts",
        "src/other.ts",
        "src/nested/keep.ts",
      ]);
      assert.deepEqual(filtered.modules.map((m) => m.id), ["mod:app", "mod:other"]);
      assert.deepEqual(filtered.modules[0].files, ["src/app.ts", "src/nested/keep.ts"]);
      assert.deepEqual(filtered.types.map((t) => t.id), ["t:app", "t:other"]);
      assert.deepEqual(filtered.functions.map((fn) => fn.id), ["fn:app"]);
      assert.deepEqual(filtered.dependencies, [
        { from: "t:app", to: "t:other", kind: "import", phase: "runtime" },
      ]);
      assert.deepEqual(filtered.cycles, [
        { level: "module", members: ["mod:app", "mod:other"] },
        { level: "type", members: ["t:app", "t:other"] },
      ]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("returns the exact same facts reference when nothing is excluded and tolerates missing optional fields", () => {
    const root = makeTempDir("iris-stage41-filter-noop-");
    try {
      const facts: IrisFacts = {
        schemaVersion: "1.3.0",
        analyzer: { name: "stub", version: "1.0.0", language: "typescript" },
        files: [{ path: "src/app.ts", loc: 5, lines: 5, module: "mod:app" }],
        modules: [{ id: "mod:app", name: "app", files: ["src/app.ts"], loc: 5 }],
        types: [],
        functions: [],
        dependencies: [],
      };
      const filtered = filterIrisFactsByIgnore(facts, root);
      assert.equal(filtered, facts);

      const minimal = {
        schemaVersion: "1.3.0",
        analyzer: { name: "stub", version: "1.0.0", language: "typescript" },
        files: [{ path: "vendor/lib.ts", loc: 5, lines: 5 }],
      } as unknown as IrisFacts;
      const filteredMinimal = filterIrisFactsByIgnore(minimal, root);
      assert.deepEqual(filteredMinimal.files, []);
      assert.equal("cycles" in filteredMinimal, false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("stage41 NativeIrisAdapter resolve cache and gitignore config forwarding", () => {
  it("caches resolveAnalyzers for subset language requests, forwards merged --config, and filters output facts", async () => {
    const root = makeTempDir("iris-stage41-adapter-root-");
    const analyzersDir = makeTempDir("iris-stage41-adapter-bin-");
    const cacheDir = makeTempDir("iris-stage41-adapter-cache-");
    try {
      writeFiles(root, {
        ".gitignore": "generated/\n",
        "src/app.ts": "export const app = 1;\n",
      });

      const recordedConfigFile = path.join(cacheDir, "recorded-config.txt");
      const stubScript = `
        import fs from "node:fs";
        const args = process.argv.slice(2);
        if (args[0] === "manifest") {
          process.stdout.write(JSON.stringify({ capabilities: { incremental: false } }));
          process.exit(0);
        }
        const cfgIdx = args.indexOf("--config");
        if (cfgIdx !== -1 && args[cfgIdx + 1]) {
          fs.writeFileSync(${JSON.stringify(recordedConfigFile)}, args[cfgIdx + 1], "utf8");
        }
        process.stdout.write(JSON.stringify({
          schemaVersion: "1.3.0",
          analyzer: { name: "stub-ts", version: "1.0.0", language: "typescript" },
          files: [
            { path: "src/app.ts", loc: 1, lines: 1, module: "mod:app" },
            { path: "generated/leak.ts", loc: 99, lines: 99, module: "mod:gen" }
          ],
          modules: [
            { id: "mod:app", name: "app", files: ["src/app.ts"], loc: 1 },
            { id: "mod:gen", name: "gen", files: ["generated/leak.ts"], loc: 99 }
          ],
          types: [],
          functions: [],
          dependencies: [
            { from: "mod:app", to: "mod:gen", kind: "import", phase: "runtime" }
          ]
        }));
      `;
      const stubPath = path.join(analyzersDir, "stub.mjs");
      fs.writeFileSync(stubPath, stubScript, "utf8");
      fs.writeFileSync(
        path.join(analyzersDir, "analyzers.json"),
        JSON.stringify([
          {
            language: "typescript",
            command: ["node", stubPath],
            files: ["**/*.ts"],
          },
        ]),
        "utf8",
      );

      const adapter = new NativeIrisAdapter();

      // 1. Full run populates resolve cache, generates merged --config outside root, and filters facts.
      const first = await adapter.analyze({
        root,
        analyzersDirs: [analyzersDir],
        incrementalCacheDir: cacheDir,
      });
      assert.equal(first.failures.length, 0);
      assert.equal(first.runs.length, 1);
      assert.deepEqual(first.runs[0].facts.files.map((f) => f.path), ["src/app.ts"]);
      assert.deepEqual(first.runs[0].facts.modules.map((m) => m.id), ["mod:app"]);
      assert.deepEqual(first.runs[0].facts.dependencies, []);

      const configPath = fs.readFileSync(recordedConfigFile, "utf8").trim();
      assert.ok(configPath.startsWith(path.resolve(cacheDir)), "config must live in incrementalCacheDir");
      assert.equal(configPath.startsWith(path.resolve(root)), false, "config must not live inside repo root");
      const mergedConfig = JSON.parse(fs.readFileSync(configPath, "utf8")) as {
        schemaVersion: string;
        analyzers: { language: string; exclude?: string[] }[];
      };
      assert.equal(mergedConfig.schemaVersion, "1.0.0");
      assert.deepEqual(mergedConfig.analyzers[0].exclude, ["**/generated/**"]);
      const firstMtime = fs.statSync(configPath).mtimeMs;

      // 2. Remove source files and analyzers.json; subset call must hit cache and keep config mtime stable.
      fs.rmSync(path.join(root, "src/app.ts"));
      fs.rmSync(path.join(analyzersDir, "analyzers.json"));

      const second = await adapter.analyze({
        root,
        analyzersDirs: [analyzersDir],
        incrementalCacheDir: cacheDir,
        languages: ["typescript"],
      });
      assert.equal(second.failures.length, 0);
      assert.equal(second.runs.length, 1);
      assert.equal(fs.statSync(configPath).mtimeMs, firstMtime);

      // 3. Clearing cache forces re-resolution, which now finds no files / analyzers.
      adapter.clearManifestCache();
      const third = await adapter.analyze({
        root,
        analyzersDirs: [analyzersDir],
        incrementalCacheDir: cacheDir,
        languages: ["typescript"],
      });
      assert.equal(third.runs.length, 0);
      assert.equal(third.failures.length, 0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(analyzersDir, { recursive: true, force: true });
      fs.rmSync(cacheDir, { recursive: true, force: true });
    }
  });
});
