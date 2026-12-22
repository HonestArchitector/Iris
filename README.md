# <img src="docs/brand/iris-logo.svg" width="28" height="28" alt="Iris logo" valign="middle"> Iris *(by All In Eye)*

> *Formerly **Nomos** — soft-rebranded into the **[All In Eye (AINE)](https://github.com/HonestArchitector/All-In-Eye)** ecosystem (D-079). All existing VS Code package IDs (`honestarchitector.iris`), settings (`nomos.*`), and CLI aliases (`iris-cli`, `iris-ci`) remain 100% compatible.*

**English** · [Русский](README.ru.md)

**Architectural X-ray & structural context for developers and AI agents — 100% local, statistics and observations without verdicts.**

Dependencies, metrics, algorithmic complexity, paradigms, concurrency (`CON001–CON006`), patterns, clean code and basic security for **C#, Go, TypeScript, JavaScript, Python, Java, Kotlin, Ruby and Rust**.

Every result is a heuristic. Each finding states how confident it is and why it was raised. Iris gives statistics for a developer (or an AI coding agent via MCP / copied context) to read: there are no acceptance thresholds, no pass/fail grades and no exit codes that depend on the number of findings.

![Iris interactive demo](docs/animation.gif)

## VS Code extensions

| Extension | What it does |
|---|---|
| [**Iris (All In Eye)**](https://marketplace.visualstudio.com/items?itemName=honestarchitector.iris) | The unified core: interactive Inspector with smart onboarding and Git/confidence filters, Quick Fixes (`iris-disable-next-line`), smart clickable CodeLens, **Architecture View** by default (6 patterns + `ARCH001` violation detection + one-click toolbar switcher) in the unified AINE/Iris Design System (Blueprint Dark & Daylight Light, 5-layer palette), colored **Type Architecture** zones (by role or by file, `← Modules` navigation), clean directed dependency graph & **DSM matrix** without multi-edges, automatic third-party exclusions (`.gitignore`, `.gitmodules`, `iris.exclude`, **Manage Exclusions**), UML class diagrams, built-in **Structural Metrics** dashboard, optional first-run **Quick Tour**, auto-hiding AI buttons (`iris.ai.uiButtons`), built-in chat participants (`@iris-review`, `@iris-perf`, `@iris-arch`) and embedded MCP server; works 100% offline without AI; English and Russian UI |
| **Iris: C#**, **Go**, **TypeScript and JavaScript**, **Python**, **Java**, **Kotlin**, **Ruby**, **Rust** | Language packs, one native analyzer per language with built-in third-party folder skips, incremental caching, and concurrency heuristics (`CON001–CON006`). The Inspector detects your workspace languages and offers missing packs in one click |

<table>
<tr>
<td width="50%"><img src="docs/images/architecture-view.png" alt="Architecture View (Onion / Clean) in Nomos"><br><sub>Architecture View: Onion / Clean layers and direction deviations</sub></td>
<td width="50%"><img src="docs/images/type-architecture.png" alt="Type Architecture View with colored zones in Nomos"><br><sub>Type Architecture: colored role zones with zero multi-edge spaghetti</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/images/dsm-matrix.png" alt="Dependency Structure Matrix (DSM) in Nomos"><br><sub>Dependency Structure Matrix (DSM) for large projects</sub></td>
<td width="50%"><img src="docs/images/score-system.png" alt="The system dashboard of Nomos Score"><br><sub>Nomos Score Overview: scores, key problems and jumps to code</sub></td>
</tr>
</table>

## Parts

Iris ships in three parts (D-056, D-062):

- **The core**, the VS Code extension in `extension/`: the Inspector, dependency graph, UML class diagram, Structural Metrics dashboards (D-072), built-in AI assistants and MCP server (D-073), findings, settings, localization. It knows no language.
- **The rule catalog**, `rules.json` and `practices.json`, built from `spec/`. It ships inside the core.
- **Language analyzers**, `analyzers/<language>/`, each built on the language's own tools. They ship as separate packs: `iris-csharp`, `iris-go`, `iris-typescript` (TypeScript and JavaScript), `iris-python`, `iris-java`, `iris-kotlin`, `iris-ruby`, `iris-rust`.

The shared `contracts/` (data formats), `spec/` (formulas, rules, paradigms) and `conformance/` (reference cases every analyzer passes) are one law for all languages.

Next to them are `ci/` (`iris-ci` for pipelines) and `sdk/` (standalone Zero-SDK `iris` / `iris-cli` CLI and optional `@aine/iris-sdk` library for exporting `facts.json` (`1.0.0`) and publishing to All In Eye (AINE)).

### Documentation

Each of these documents has a Russian copy next to it (`.ru.md`). The working documents (the specifications in `spec/`, the decisions and the roadmap) are in Russian only.

| | |
|---|---|
| [User & deployment guide (RU)](docs/USER_AND_DEPLOY_GUIDE.md) | quick start in IDE, Zero-SDK `iris-cli`, CI/CD, All In Eye (AINE) integration, and Air-Gapped setup |
| [QA test scenarios (RU)](docs/TEST_SCENARIOS.md) | reproducible acceptance test cases and release checklist |
| [Architecture](docs/ARCHITECTURE.md) | how the core, the analyzers and the contracts fit together |
| [Adding a language](docs/EXTENDING.md) | a new analyzer from the manifest to the pack |
| [Rule catalog](docs/ANALYZERS.md) | every rule and practice, generated from `spec/` |
| [Conformance](conformance/README.md) | the reference cases every analyzer passes |
| [Translating](docs/TRANSLATING.md) | how to add an interface language |
| [Decision log](docs/DECISIONS.md) | the list of decisions; the decisions themselves are in [docs/decisions](docs/decisions/) |
| [Roadmap](docs/ROADMAP.md) | stages; what is done is in [roadmap-done](docs/roadmap-done.md) |

## Build and check

The extension and the packs are built from `extension/`:

```powershell
cd extension
npm install
npm test                                # the core without VS Code
npm run check-boundary                  # no language-specific code in the core
npm run package -- --target win32-x64   # dist/: the core and the language packs
```

The C# analyzer (needs the .NET 10 SDK):

```powershell
cd analyzers/csharp
dotnet build Nomos.slnx
dotnet test Nomos.slnx
dotnet run --project src/Nomos.Analyzer.CSharp -- manifest
dotnet run --project src/Nomos.Analyzer.CSharp -- analyze --root tests/fixtures/golden/sample-project --sarif nomos.sarif > facts.json
```

Facts go to stdout, findings to the SARIF file.

Conformance runs every analyzer on the same cases:

```powershell
cd conformance/runner
npm install
npm run all
```

More on the harness and its commands is in [conformance/README.md](conformance/README.md).

## Embedded MCP Server

Nomos includes a zero-dependency **MCP server** (stdio, JSON-RPC 2.0, MCP `2025-06-18`) that feeds structured metrics, dependency graphs, cycles, Score losses, and findings from the last analysis to any MCP-compatible AI agent.

### Inside VS Code (automatic)

1. Open a **trusted** workspace and run **Nomos: Analyze Workspace**.
2. Nomos automatically registers itself through VS Code's `mcpServerDefinitionProviders` (`nomos.mcp`).
3. Verify in **Command Palette → `MCP: List Servers`**, then enable `nomos_*` tools in **VS Code Chat (Agent mode)** — or use `@nomos-review`, `@nomos-perf`, `@nomos-arch` directly.

### External MCP clients (Claude Code, Cursor, Windsurf, Claude Desktop, Codex)

Run the bundled `out/mcp/server.js` from the installed extension directory (`~/.vscode/extensions/honestarchitector.iris-<version>/out/mcp/server.js`) against a snapshot directory (`.iris`, created by `iris-ci`, or an extension snapshot folder):

```json
{
  "mcpServers": {
    "nomos": {
      "command": "node",
      "args": [
        "/path/to/honestarchitector.iris-<version>/out/mcp/server.js",
        "--snapshot", ".nomos",
        "--root", ".",
        "--locale", "en"
      ]
    }
  }
}
```

CLI options: `--snapshot <folder>` (default `.iris`), `--root <folder>` (default: parent of `--snapshot`), `--locale en|ru`.

- **12 tools:** `iris_overview`, `iris_score`, `iris_findings`, `iris_functions`, `iris_types`, `iris_dependencies`, `iris_cycles`, `iris_hotspots`, `iris_paradigms`, `iris_changes`, `iris_diff`, `iris_source`
- **3 prompts:** `review`, `performance`, `architecture`
- **5 resources:** `nomos://overview`, `nomos://score`, `nomos://findings`, `nomos://cycles`, `nomos://diff`

## GitHub Action & CI (`iris-ci` / `iris-ci`)

Add architectural delta comments to pull requests (structural indicators delta, new/gone module cycles, new blast-radius hubs, new high-confidence findings — no blocking verdicts). Full CLI & Action reference: [ci/README.md](ci/README.md).

```yaml
- uses: HonestArchitector/Iris@v0.1.0
  with:
    locale: en # or ru
```

Or run the CLI locally without `iris.json`:

```powershell
cd ci
npm install
npm run build
node dist/cli.js --root <project-dir> --download-packs --out .nomos --locale en
```

## Zero-SDK CLI & All In Eye (AINE) SDK (`iris` / `@aine/iris-sdk`)

Export strictly factual `facts.json` (`nomos-facts.schema.json`, `1.0.0`, zero Score) and publish service snapshots to **[All In Eye (AINE)](https://github.com/HonestArchitector/All-In-Eye)** without adding any dependency to your service runtime code — plus a standalone `iris mcp` server and optional TypeScript API. Full documentation: [sdk/README.md](sdk/README.md).

```bash
npx -y @aine/iris-sdk scan ./src --out facts.json --download-packs
npx -y @aine/iris-sdk scan ./src --upload --aine-url https://aine.internal --service svc:orders --version v1.0.0 --token "$AINE_TOKEN" --download-packs
```

## Analyzer protocol

```
nomos-<language> manifest
nomos-<language> analyze --root <path> [--sarif <file>] [--config <iris.json>] [--rules <id,id>]
```

| Exit code | Meaning |
|---|---|
| 0 | success |
| 1 | unexpected error |
| 2 | usage error |
| 3 | the input is not usable |
| 4 | partial result |

The number of findings and the scores do not affect the exit code.

## License

[MIT](LICENSE). The Marketplace publisher is `honestarchitector`.
