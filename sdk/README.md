# `iris` / `iris-cli` & `@aine/iris-sdk` — Zero-SDK Static Architecture CLI & SDK

**English** · [Русский](README.ru.md)

Platform-independent static architecture CLI and optional SDK for **Iris** *(by All In Eye, formerly Iris; D-078, D-079)* — binaries `iris`, `iris-cli` for exporting [`iris-facts.schema.json`](contracts/iris-facts.schema.json) (`1.0.0`) and publishing service snapshots to **[All In Eye (AINE)](https://github.com/HonestArchitector/All-In-Eye)** from any repository or CI/CD pipeline (GitHub Actions, GitLab CI, Jenkins, Azure DevOps) — **with zero dependencies in your service runtime code**, without an IDE, and strictly without subjective scores or pass/fail verdicts (D-021).

> **Zero-SDK first:** In CI/CD, run standalone `iris` / `iris-cli` (via `npx` or Docker) — your service never imports any library. The programmatic `@aine/iris-sdk` API below is strictly optional for teams that want to write architecture tests directly in TypeScript/Node.

Supported languages out of the box (via Iris native analyzers): **Go, C#, TypeScript, JavaScript, Python, Java, Kotlin, Ruby**, plus a clean `LanguageAdapter` extension point for additional languages (such as Rust).

---

## Quick Start (Zero-SDK CLI)

### 1. Scan a service and write `facts.json`
```bash
npx -y @aine/iris-sdk scan ./src --out facts.json --download-packs
```
(Or with global/Docker binary: `iris scan ./src --out facts.json --download-packs`.)

### 2. Validate `facts.json` against `iris-facts.schema.json` (`1.0.0`)
```bash
npx -y @aine/iris-sdk validate facts.json
```

### 3. Scan & Upload to All In Eye (AINE) in one CI command
```bash
npx -y @aine/iris-sdk scan ./src \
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

> **Backward compatibility:** Legacy flags, config filenames, and environment variables (`--atlas-url`, `ATLAS_URL`, `ATLAS_TOKEN`, `ATLAS_WORKSPACE`, `IRIS_ATLAS_*`, `iris.aine.json`, `iris.aine.json`) remain supported as aliases (`ATLAS_*` emit a one-time warning on `stderr`, keeping `stdout` clean for `--json`).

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
| `--language <lang>` | — | Override primary language (`go`, `csharp`, `typescript`, `java`, `python`, `kotlin`, `ruby`, `javascript`). |
| `--analyzers-dir <dir>` | — | Local directory with `analyzers.json`, unpacked packs, or `.vsix` files (offline / Air-Gapped). |
| `--download-packs` | — | Download missing language packs from GitHub Releases. |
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
| `--json` | — | Print machine-readable JSON summary to `stdout`. |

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
      "args": ["-y", "@aine/iris-sdk", "mcp", "--root", ".", "--download-packs"]
    }
  }
}
```

Or against a pre-generated `facts.json`:
```json
{
  "mcpServers": {
    "iris": {
      "command": "npx",
      "args": ["-y", "@aine/iris-sdk", "mcp", "--facts", "facts.json"]
    }
  }
}
```

Available tools (strictly factual, no verdicts):
- `iris_overview` — language, layer counts, module/edge/type/binding counts, cycle count.
- `iris_modules` — modules filtered by `layer` or `query` with incoming/outgoing counts.
- `iris_dependencies` — incoming/outgoing edges and transitive `blastRadius` for a module.
- `iris_cycles` — all module dependency cycles (Tarjan SCC).
- `iris_types` — types and `typeEdges` filtered by `moduleId` or `query`.
- `iris_resource_bindings` — Kafka/RabbitMQ/SQL/Redis links to modules/files/symbols.
- `iris_refresh` — re-analyze the codebase or reload `facts.json` after edits.

For trusted local worktrees, add `--auto-refresh` to the MCP arguments to check input metadata before each tool call. Unchanged inputs reuse the cached snapshot; changes, including uncommitted file edits/additions/deletions and Git HEAD changes, cause a new analysis. If analysis fails or the source changes while it runs, the request returns an error rather than serving an older snapshot as current. Each tool response includes a `snapshot` object with a metadata fingerprint and, when available, the Git revision. The fingerprint is not a content hash or a guarantee of analysis completeness. With `--facts` only the facts file is monitored; it does not re-analyze source code. Explicit `iris_refresh` remains available, and without the option behavior is unchanged.

This checks the same project-file discovery scope as the SDK, ignores its built-in and configured excluded paths, and re-runs the existing configured analyzer(s) when needed. It does not introduce a watcher, incremental analyzer, new execution tools, or an upload. Use only trusted analyzer configuration. Select an individual language with `--language`; the SDK still maps one primary language into the current facts schema.


---

## CI/CD & Air-Gapped Docker Examples

### GitHub Actions
```yaml
- name: Scan & publish architecture facts to All In Eye (AINE)
  env:
    AINE_URL: ${{ secrets.AINE_URL }}
    AINE_TOKEN: ${{ secrets.AINE_TOKEN }}
  run: |
    npx -y @aine/iris-sdk scan . \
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
} from "@aine/iris-sdk";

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
