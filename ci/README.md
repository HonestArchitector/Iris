# `iris-ci` (`iris-ci`) & GitHub Action — Headless CI Runner

**English** · [Русский](README.ru.md)

`ci/` is the headless CI runner for **Iris** *(by All In Eye, formerly Nomos; D-074)* and the engine behind the composite GitHub Action [`action.yml`](../action.yml). It runs the exact same native language analyzers outside VS Code, generates facts, SARIF 2.1.0, Markdown/HTML reports, baselines, and architectural delta PR comments — **without an IDE and without blocking builds on verdicts** (D-021).

> **Facts, not gates:** Exit codes never depend on finding counts, cycles, or structural metrics. Code `0` means the reports are complete; non-zero codes signal only an analyzer crash, invalid CLI usage, or a missing explicit workspace file.

---

## Quick Start

### 1. GitHub Actions (Zero-Config PR Delta Comment)

Add `.github/workflows/iris.yml` to your repository. Without a `iris.json`, Iris auto-discovers workspace languages, downloads the required native language packs from GitHub Releases, compares the PR branch against `base-ref`, and creates or updates a single PR comment with the architectural delta (new/resolved cycles, blast-radius hubs, structural indicators, and new high-confidence findings):

```yaml
name: Iris Architectural Inspection
on:
  pull_request:

jobs:
  iris:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: write
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: HonestArchitector/Iris@v0.1.0
        with:
          locale: en # or "ru"
```

### 2. Local / Generic CI CLI (`iris-ci` / `iris-ci`)

Both `iris-ci` and `iris-ci` point to the same binary (`dist/cli.js`):

```bash
# Auto-discover languages and download packs if needed
iris-ci --root . --out .nomos --download-packs

# With local unpacked packs or .vsix files (Air-Gapped / offline)
iris-ci --root . --analyzers-dir /opt/iris/packs --out .nomos

# With an explicit iris.json workspace config
iris-ci --workspace iris.json --out .nomos --locale en
```

### 3. Baseline & Diff Comparison

```bash
# Save a baseline snapshot (e.g. on main)
iris-ci --root . --out .nomos --write-baseline baseline.json --download-packs

# Compare current branch against baseline and render PR comment Markdown
iris-ci --root . --out .nomos --baseline baseline.json --pr-comment .iris/pr-comment.md --download-packs
```

Findings are matched stably by `partialFingerprints["nomos/v1"]`.

---

## CLI Options (`iris-ci` / `iris-ci`)

| Option | Default | Description |
|---|---|---|
| `--root <dir>` | `.` | Project root directory to inspect (used when auto-discovering languages or resolving default `iris.json`). |
| `--workspace <file>` | `<root>/iris.json` (if present) | Explicit path to `iris.json` (`contracts/nomos.schema.json`). If passed explicitly and missing, exits with code `3`. |
| `--out <dir>` | `.iris` | Output directory for facts, SARIF, HTML/Markdown reports, summary, and diff. |
| `--baseline <file>` | — | Path to a previous baseline JSON file to compute `diff.json` and delta sections. |
| `--write-baseline <file>` | — | Write a baseline snapshot JSON file from the current run. |
| `--pr-comment <file>` | — | Write a compact Markdown PR comment with architectural deltas. |
| `--analyzers-dir <dir>` | — | Local directory containing `analyzers.json`, unpacked language packs, or `.vsix` files (skips GitHub Releases download). |
| `--download-packs` | `false` | Download missing language packs from GitHub Releases automatically. |
| `--release <tag>` | `latest` | GitHub release tag to use with `--download-packs` (e.g. `v0.1.0`). |
| `--cache-dir <dir>` | OS cache dir | Directory to cache downloaded language packs between CI runs. |
| `--locale <en\|ru>` | `en` | Language for human-readable reports and PR comments (`facts.json` and SARIF stay deterministic and locale-independent, D-052). |
| `-h`, `--help` | — | Print usage and exit with code `0`. |

---

## GitHub Action Reference (`action.yml`)

### Inputs

| Input | Default | Description |
|---|---|---|
| `path` | `.` | Root directory of the project to inspect. |
| `workspace` | `""` | Optional path to `iris.json` (if omitted, languages are auto-discovered). |
| `out` | `.iris` | Output directory for facts, SARIF, reports, and PR comment. |
| `locale` | `en` | Report and PR comment locale (`en` or `ru`). |
| `base-ref` | PR base SHA / `base_ref` | Base git ref or SHA for PR architectural delta. |
| `post-comment` | `true` | Create or update a PR comment (`true` or `false`). |
| `analyzers-dir` | `""` | Local directory with `analyzers.json`, unpacked packs, or `.vsix` files. |
| `release` | `latest` | GitHub release tag to download packs from (e.g. `v0.1.0` or `latest`). |
| `token` | `${{ github.token }}` | GitHub token for downloading packs and posting PR comments. |

### Outputs

| Output | Description |
|---|---|
| `report-dir` | Directory containing facts, SARIF, HTML/Markdown reports, and `summary.json`. |
| `comment-path` | Path to the generated `pr-comment.md` file. |

---

## Output Artifacts (`.iris/`)

| File | Description |
|---|---|
| `<language>.facts.json` | Full deterministic facts per detected language (`contracts/facts.schema.json`). |
| `<language>.sarif` | SARIF 2.1.0 findings (ready for GitHub Code Scanning upload). |
| `report.md` | Human-readable Markdown inspection report. |
| `report.html` | Self-contained HTML report for CI build artifacts. |
| `summary.json` | Aggregated architectural summary (modules, cycles, blast radius, structural indicators). |
| `diff.json` | Finding & structural delta against `--baseline` (when provided). |
| `pr-comment.md` | Compact PR comment rendered for GitHub / GitLab (when `--pr-comment` is set). |

> **Tip:** You can point an external MCP client to `out/mcp/server.js --snapshot .nomos` to query CI results from any AI coding agent.

---

## Exit Codes

| Code | Meaning |
|---|---|
| `0` | Reports generated completely (including when an analyzer returned partial parse results, exit code `4`). |
| `1` | One or more analyzers failed unexpectedly (details are recorded in the report). |
| `2` | CLI usage error (unknown flag or unsupported `--locale`). |
| `3` | Explicit `--workspace` file was not found. |

---

## Air-Gapped / Offline Environments

1. Download the required language pack `.vsix` files once and store them in an internal runner volume (e.g. `/opt/iris/packs`).
2. Run `iris-ci --root . --analyzers-dir /opt/iris/packs --out .nomos` **without** `--download-packs`.
3. In GitHub Actions, set `analyzers-dir: /opt/iris/packs`.

## Related Docs

- [Zero-SDK CLI & AINE Publisher (`sdk/`)](../sdk/README.md)
- [Architecture](../docs/ARCHITECTURE.md) · [User & Deploy Guide (RU)](../docs/USER_AND_DEPLOY_GUIDE.md) · [Test Scenarios (RU)](../docs/TEST_SCENARIOS.md)
