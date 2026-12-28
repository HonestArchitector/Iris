# `iris` / `iris-cli` & `@all-in-eye/iris-sdk` — Zero-SDK Static Architecture CLI & SDK

**English** · [Русский](README.ru.md)

Platform-independent static architecture CLI and optional SDK for **Iris** *(by All In Eye, formerly Iris; D-078, D-079)* — binaries `iris`, `iris-cli` for exporting [`iris-facts.schema.json`](contracts/iris-facts.schema.json) (`1.0.0`) and publishing service snapshots to **[All In Eye (AINE)](https://github.com/HonestArchitector/All-In-Eye)** from any repository or CI/CD pipeline (GitHub Actions, GitLab CI, Jenkins, Azure DevOps) — **with zero dependencies in your service runtime code**, without an IDE, and strictly without subjective scores or pass/fail verdicts (D-021).

> **Zero-SDK first:** In CI/CD, run standalone `iris` / `iris-cli` (via `npx` or Docker) — your service never imports any library. The programmatic `@all-in-eye/iris-sdk` API below is strictly optional for teams that want to write architecture tests directly in TypeScript/Node.

Supported languages out of the box (via Iris native analyzers): **Go, C#, TypeScript, JavaScript, Python, Java, Kotlin, Ruby, Rust**, plus a clean `LanguageAdapter` extension point for additional languages.

---

## Quick Start (Zero-SDK CLI)

### 1. Scan a service and write `facts.json`
```bash
npx -y @all-in-eye/iris-sdk scan ./src --out facts.json --download-packs
```
(Or with global/Docker binary: `iris scan ./src --out facts.json --download-packs`.)

### 2. Validate `facts.json` against `iris-facts.schema.json` (`1.0.0`)
```bash
npx -y @all-in-eye/iris-sdk validate facts.json
```

### 3. Scan & Upload to All In Eye (AINE) in one CI command
```bash
npx -y @all-in-eye/iris-sdk scan ./src \
  --upload \
  --aine-url https://aine.internal \
  --service svc:orders \
  --version v1.4.2 \
  --workspace production \
  --token "$AINE_TOKEN" \
  --download-packs \
  --snapshot-release
```

Add `--out facts.json` if you also want to save the JSON artifact locally alongside uploading. Without `--out`, `--upload` does not leave temporary files on disk.

Output includes canonical deep-link URLs for PR comments and CI logs:
- `https://aine.internal/?workspace=production&service=svc%3Aorders&view=architecture`
- `https://aine.internal/?workspace=production&focus=svc%3Aorders`

> **Backward compatibility:** Legacy flags, config filenames, and environment variables (`--atlas-url`, `ATLAS_URL`, `ATLAS_TOKEN`, `ATLAS_WORKSPACE`, `IRIS_ATLAS_*`, `iris.aine.json`) remain supported as aliases (`ATLAS_*` emit a one-time warning on `stderr`, keeping `stdout` clean for `--json`).

---

## CLI Commands & Options

### Commands

| Command | Description |
|---|---|
| `iris scan [dir]` | Analyze a service in Zero-SDK mode, write `facts.json` (`--out`) and/or `--upload` to All In Eye (AINE). |
| `iris export [dir]` | Analyze a service and write `iris-facts.schema.json` (`1.0.0`) to `--out` (default `facts.json`, or `-` for stdout). |
| `iris publish` | Analyze (or load `--facts`) and publish snapshot(s) to All In Eye (AINE). |
| `iris snapshot` | Record a release-level topology snapshot in All In Eye (AINE) (`POST /api/snapshots` with `--label`). |
| `iris validate <file>` | Validate a `facts.json` file against `iris-facts.schema.json` (`1.0.0`). |
| `iris mcp` | Start a standalone zero-dependency MCP server over stdio (no VS Code required). |

### Key Options & Environment Variables

| Option | Env variable | Description |
|---|---|---|
| `--root <dir>` | — | Service root directory (default: `.` or positional `[dir]`). |
| `--config <file>` | — | Path to `iris.aine.json`. |
| `--workspace-config <file>` | — | Optional path to `iris.json`. |
| `--language <lang>` | — | Override primary language (`go`, `csharp`, `typescript`, `java`, `python`, `kotlin`, `ruby`, `javascript`, `rust`). |
| `--analyzers-dir <dir>` | — | Local directory with `analyzers.json`, unpacked packs, or `.vsix` files (offline / Air-Gapped). |
| `--download-packs` | — | Download missing language packs from GitHub Releases (verifies SHA-256 when `SHA256SUMS` or `.sha256` is present in the release). |
| `--release <tag>` | — | GitHub release tag for `--download-packs` (default: `latest`). |
| `--cache-dir <dir>` | — | Cache directory for downloaded packs. |
| `--no-types` | — | Omit `types` and `typeEdges` from exported `facts.json`. |
| `--no-bindings` | — | Disable static `resourceBindings` source scanner. |
| `--aine-url <url>` | `AINE_URL` | All In Eye (AINE) base URL (deprecated: `--atlas-url`, `ATLAS_URL`, `IRIS_ATLAS_URL`). |
| `--service <id>` | `IRIS_SERVICE_ID` | Target service ID. |
| `--version <ver>` | — | Service version / git SHA (default: `latest`). |
| `--workspace <ws>` | `AINE_WORKSPACE` | Enterprise multi-tenant workspace ID (`X-Atlas-Workspace`). |
| `--token <token>` | `AINE_TOKEN` | Bearer / API token (`Authorization: Bearer ...` + `X-Atlas-Token`). |
| `--snapshot-release` | — | Also call `POST /api/snapshots` with `{ "label": "<version>" }`. |
| `--dry-run` | — | Analyze and validate without sending HTTP requests. |
| `--allow-partial` | — | Exit `0` when analysis completeness is `partial` or `incomplete` (still reports warnings on `stderr` and `completeness` in JSON). |
| `--json` | — | Print machine-readable JSON summary (including `completeness`) to `stdout`. |

### Operational Exit Codes & Completeness (D-021, D-082)

Findings, severity, and scores **never** change the exit code (D-021). Exit codes reflect only operational execution completeness:

- `0` — analysis completed (`completeness.status: "complete"`), or `--allow-partial` was passed with no analyzer failures.
- `4` — incomplete or partial analysis (`partial` or `incomplete`: skipped language analyzers, zero analyzed languages, or parser-level partial result). Warnings are printed to `stderr`.
- `1` — analyzer execution failure (`failures.length > 0`) or invalid output.
- `2` — invalid CLI arguments.
- `3` — missing input file or root directory.

With `--json`, `export`, `scan --upload`, and `publish` include a `completeness` object: `{ status, detectedLanguages, analyzedLanguages, partialLanguages, skipped, failures }`. All warnings go to `stderr` so `stdout` stays valid JSON (and clean JSON-RPC for `iris mcp`).

Package releases published via `.github/workflows/npm.yml` include npm provenance (`--provenance`). When `--download-packs` is used, `iris` and `iris-ci` automatically verify downloaded `.vsix` archives against `SHA256SUMS` / `.sha256` release assets before extraction (and abort with an error on mismatch). File discovery and the `iris mcp` watcher automatically honor `.gitignore` (including nested files and `!` negations), `.gitmodules`, and built-in vendored/build excludes (`node_modules`, `third_party`, `Pods`, `vendor`, `target`, `dist`, etc.). For offline / air-gapped environments, pre-download `.vsix` packs, verify their SHA-256 checksums, and pass `--analyzers-dir <dir>` without `--download-packs`.

---

## Configuration (`iris.aine.json`)

Default lookup order: `iris.aine.json`.

### Single-Service Repository
```json
{
  "aineUrl": "https://aine.internal",
  "workspace": "production",
  "serviceId": "svc:orders",
  "includeTypes": true,
  "layerRules": {
    "internal/grpc*": "api",
    "pkg/postgres*": "infrastructure"
  },
  "resourceBindings": [
    {
      "resourceName": "orders.created",
      "moduleId": "internal/kafka",
      "filePath": "internal/kafka/producer.go:42",
      "symbol": "PublishOrderCreated",
      "operation": "publish"
    }
  ]
}
```

### Multi-Service Monorepo
```json
{
  "aineUrl": "https://aine.internal",
  "workspace": "production",
  "services": [
    { "id": "svc:orders", "root": "services/orders", "language": "go" },
    { "id": "svc:billing", "root": "services/billing", "language": "csharp" }
  ]
}
```
Running `iris scan --upload --version v2.0.0 --snapshot-release` (or `iris publish --version v2.0.0 --snapshot-release`) analyzes and publishes every service in `services[]` and records a single release topology snapshot (`POST /api/snapshots`).

---

## Standalone MCP Server (No VS Code Required)

Run `iris mcp` in **Claude Code, Cursor, Windsurf, Zed, or Neovim** to give any AI assistant deterministic architectural context (0 Score, 0 external dependencies). Pairs cleanly with `aine-mcp` from All In Eye (AINE):

```json
{
  "mcpServers": {
    "iris": {
      "command": "npx",
      "args": ["-y", "@all-in-eye/iris-sdk", "mcp", "--root", ".", "--download-packs"]
    }
  }
}
```

Or against a pre-generated multi-language snapshot directory (e.g. `.iris/`) or a single `facts.json` (defaults to `--profile facts-readonly` — zero source-file access, zero subprocess execution):
```json
{
  "mcpServers": {
    "iris": {
      "command": "npx",
      "args": ["-y", "@all-in-eye/iris-sdk", "mcp", "--snapshot", ".iris", "--profile", "facts-readonly"]
    }
  }
}
```

Profiles (D-083):
- `facts-readonly` (default with `--facts` / `--snapshot`) — serves precomputed architecture facts only, hides `iris_refresh`, disables analyzer execution, file watching, git invocations, and source scanning, and auto-reloads when snapshot files change on disk.
- `workspace-live` (default with `--root` / directory) — multi-language live analysis with `iris_refresh`, parallel async analyzer execution, per-language incremental refresh (`--cache` / `--changed` per D-071), file watcher, and zero unrestricted source-file access.

Live refresh & freshness metadata (D-084):
- `--refresh-policy lazy|eager|manual` (`lazy` default in `workspace-live`; only `manual` is allowed in `facts-readonly`):
  - `lazy` — marks affected languages `stale` on file edits and runs an incremental refresh on the next tool call.
  - `eager` — debounces rapid edits (`--debounce-ms <ms>`, default `400`) and refreshes only the affected languages in the background.
  - `manual` — disables the file watcher; refreshes happen only on explicit `iris_refresh`.
- `serveStdio()` dispatches requests concurrently so `ping`, `initialize`, and `tools/list` never block behind active analyzer runs.
- Every tool response includes a `freshness` object: `{ analyzedAt, stale, staleLanguages, incremental, git: { commitSha, branch, dirty } | null }` (outside a git repo or in `facts-readonly` without pre-recorded metadata in `snapshot.json`/`summary.json`, `git` is `null`).

Available tools (strictly factual, no verdicts; all list tools support `language` and `limit` (default `100`, max `500`) / `offset` pagination with `total`, `count`, `hasMore`; aliases `target`/`moduleId` and `module`/`moduleId` are accepted for compatibility with the extension MCP server):
- `iris_overview` — multi-language summary, layer counts, module/edge/type/binding/cycle counts, `completeness`, and `freshness`.
- `iris_modules` — modules filtered by `language`, `layer`, or `query` with incoming/outgoing counts.
- `iris_dependencies` — incoming/outgoing edges and paginated transitive `blastRadius` for a module (`moduleId` or `target`, plus optional `language` when ids collide across languages).
- `iris_cycles` — all module dependency cycles (Tarjan SCC) across all analyzed languages.
- `iris_types` — types and `typeEdges` filtered by `language`, `moduleId`/`module`, or `query`.
- `iris_resource_bindings` — Kafka/RabbitMQ/SQL/Redis links to modules/files/symbols.
- `iris_findings` — heuristic findings with `confidence`, `severity`, `explanation`, and location (loaded from `*.sarif` / `*.findings.json` in `--snapshot .iris` snapshots, strictly read-only without `iris_source`).
- `iris_functions` — analyzed functions and metrics sorted by `sortBy` (default `cyclomatic`).
- `iris_hotspots` — functions whose static code-shape estimates point to superlinear/exponential time, growing memory, loop allocations, or `ALG*` findings (estimates, not runtime benchmarks).
- `iris_paradigms` — active paradigms with evidence per module and `skippedRules`.
- `iris_refresh` — re-analyze the codebase after edits (`workspace-live` only).

When pointing `--snapshot <dir>` at a full `.iris/` snapshot containing `<lang>.facts.json` alongside `<lang>.sarif` or `<lang>.findings.json`, `iris mcp` automatically exposes all 10 read-only tools in `facts-readonly` (with zero source-file access and auto-reload on file changes). On minimal `iris-facts.schema.json` (`1.0.0`) snapshots without `rawFacts`/SARIF, the 4 rich tools return `total: 0` with an explanatory `note`.

---

## CI/CD & Air-Gapped Docker Examples

### GitHub Actions
```yaml
- name: Scan & publish architecture facts to All In Eye (AINE)
  env:
    AINE_URL: ${{ secrets.AINE_URL }}
    AINE_TOKEN: ${{ secrets.AINE_TOKEN }}
  run: |
    npx -y @all-in-eye/iris-sdk scan . \
      --upload \
      --service svc:orders \
      --version "${{ github.sha }}" \
      --workspace production \
      --download-packs
```

### GitLab CI (Docker)
```yaml
aine-publish:
  image: ghcr.io/honestarchitector/iris-sdk:latest
  script:
    - iris scan . --upload --aine-url "$AINE_URL" --token "$AINE_TOKEN" --service svc:orders --version "$CI_COMMIT_SHORT_SHA" --download-packs
```

### Air-Gapped / Offline Runners
Mount a local directory with pre-downloaded language pack `.vsix` files and pass `--analyzers-dir /opt/iris/packs` (without `--download-packs`).

---

## Optional Programmatic SDK API (For Architecture Tests)

If you want to run architecture assertions inside your own TypeScript/Node test suite:

```ts
import {
  analyzeService,
  AineClient,
  buildAineDeepLinks,
} from "@all-in-eye/iris-sdk";

const { facts, language } = await analyzeService({
  root: "./services/orders",
  downloadPacks: true,
  layerRules: { "internal/api*": "api" },
});

const aine = new AineClient({
  baseUrl: process.env.AINE_URL!,
  workspace: "production",
  token: process.env.AINE_TOKEN,
});

await aine.publishServiceSnapshot("svc:orders", {
  version: "v1.4.2",
  language,
  facts,
});

const links = buildAineDeepLinks(process.env.AINE_URL!, "svc:orders", "production");
console.log(links.architectureUrl);
```

## Related Docs

- [Headless CI Runner & GitHub Action (`ci/`)](../ci/README.md)
- [Architecture](../docs/ARCHITECTURE.md) · [User & Deploy Guide (RU)](../docs/USER_AND_DEPLOY_GUIDE.md) · [Test Scenarios (RU)](../docs/TEST_SCENARIOS.md)
