# Iris (All In Eye)

**Architectural X-ray & structural context for VS Code and AI agents — formerly Nomos.**
Architecture View by default (6 patterns), colored Type Architecture zones, clean dependency graphs & DSM matrix without multi-edges, UML class diagrams, concurrency analysis, built-in Structural Metrics dashboards, Quick Tour, and an embedded MCP server — 100% local, without verdicts.

Iris analyzes your workspace with native tools for each language and gives you a clear map of your codebase in the **All In Eye (AINE)** visual language (**Technical Blueprint Dark** and **Crisp Daylight Light**): an interactive **Inspector** side panel, **Architecture View** by default (Layered, Onion/Clean, Hexagonal, MVC/MVVM, Microkernel, Pipes & Filters with violation detection and a one-click toolbar switcher to Dependency Graph or DSM matrix), **Type Architecture** (colored zones by role or by file, with `← Modules` breadcrumb navigation and zero multi-edges), UML class diagrams, built-in **Structural Metrics** dashboards (Overview + Graph analytics with direct jump to problem code), active paradigms per module (including **concurrency**), an optional first-run **Quick Tour**, and heuristic findings (`CON001–CON006`, `ARCH001`, design, algorithms, clean code, security) with confidence, explanations, and Quick Fixes. Everything runs 100% locally — no AI or API keys required (AI buttons stay hidden automatically when no AI agent is connected), and when you do use an AI coding agent, Iris feeds it compact architectural context via one-click **AI context**, VS Code Chat (`@iris-review`, `@iris-perf`, `@iris-arch`), or the embedded **MCP server**.

![Iris interactive demo](https://raw.githubusercontent.com/HonestArchitector/Iris/main/docs/animation.gif)

## Quick start

1. Install **Iris (All In Eye)** (`honestarchitector.iris`) — the empty Inspector automatically detects languages in your workspace and offers a one-click **Install** button for any missing language pack.
2. Open the **Iris** icon in the Activity Bar.
3. Press **Analyze Workspace**. Nothing runs until you ask.

No configuration is needed: without a `iris.json`, every installed analyzer runs on the folder with its defaults.

## What you get

| | |
|---|---|
| 🔎 **Interactive Inspector** | Live card for the active file, cycle banner, `This file` / `All findings` tabs, debounced instant search, **Git changes** and **High + medium** confidence filters, info-pattern toggle, before/after deltas, and pagination for large repositories. |
| 📊 **Built-in Structural Metrics** | Split into **Overview** (structural indicators, key problems with direct links to code lines, propagation hubs, module table) and **Graph analytics** (Martin's main sequence, Ca×Ce, core & periphery, percolation, blast radius). Double-click any graph node to inspect its module. |
| ⚡ **Quick Fixes (`Ctrl+.`)** | Suppress any finding with `iris-disable-next-line <ruleId>`, jump to its module on the graph or in Structural Metrics, copy compact AI context, or ask VS Code Chat. |
| 📏 **Smart CodeLens** | Clickable metrics above non-trivial functions and types (`notable` by default, or `all` / `off`) that open the entity directly in Structural Metrics. |
| 🏛️ **Architecture View (Default, 6 Patterns)** | Opens by default with a one-click toolbar switcher (**Architecture** / **Dependency graph** / **DSM matrix**). Groups modules into colored architectural zones (**Layered**, **Onion / Clean**, **Hexagonal**, **MVC / MVVM**, **Microkernel**, **Pipes & Filters**) using the unified 5-layer palette (`Presentation`, `Application`, `Domain`, `Infrastructure`, `Other`), detects direction violations with exact `file:line` jumps, and duplicates them in **Problems** (`ARCH001`) and **Structural Metrics**. |
| 🧩 **Type Architecture & UML** | Double-click any module to inspect its types in colored zones (**Entrypoints**, **Contracts**, **Core Logic**, **Data & Models**, **Utilities**, **Neighboring Modules**) or **By file**, switch in one click to **Type graph** or **UML classes** (exportable to PlantUML and Mermaid), and return via **`← Modules`** (`Alt+←`). |
| 🕸️ **Clean Graph & DSM Matrix** | Zero multi-edges (at most one weight-scaled curve per pair), a clean **Display** menu for direction, transitive reduction, utility-hub filtering, and folder folding, **Focus** ego-graph selector (`1`/`2` hops, `Blast Radius`), file spotlight on `Show on graph`, and an opt-in **DSM matrix**. |
| 🔀 **Concurrency Analysis** | Detects `async`, threads, channels, locks, and reactive streams across all 9 languages and flags common concurrency pitfalls (`CON001–CON006`: blocking in async, fire-and-forget tasks, `await` in loops/locks, shared mutable state, unmanaged subscriptions, missing cancellation). |
| 🛡️ **Smart Scope & Third-Party Exclusions** | Automatically skips third-party and vendored code across all 9 languages (`.gitignore` with `!` negations, `.gitmodules`, `vendor`/`third_party`/`externals`/`submodules`, `target/`, plus NuGet `packages/` in C#). Never shows third-party problems; lists your module's **External packages** cleanly in its card, with one-click **Exclude** and **Manage Exclusions** (`iris.manageExcludes`) to hide or restore folders anytime. |
| 🎓 **Optional Quick Tour** | Gently offers a 5-step interactive tour on first launch in a new workspace (never opens without consent; always available via **Iris: Quick Tour**). |
| 🤖 **Optional AI & MCP Bridge** | One-click **AI context** (Markdown for any external agent), VS Code Chat participants (`@iris-review`, `@iris-perf`, `@iris-arch` via `vscode.lm`), and an embedded zero-dependency **MCP server** (`iris_overview`, `iris_score`, `iris_findings`, `iris_dependencies`, `iris_cycles`, `iris_hotspots`, `iris_diff`, `iris_source`). |

<table>
<tr>
<td width="50%"><img src="https://raw.githubusercontent.com/HonestArchitector/Iris/main/docs/images/architecture-view.png" alt="Architecture View (Onion / Clean) in Iris"><br><sub>Architecture View: Onion / Clean layers and direction deviations</sub></td>
<td width="50%"><img src="https://raw.githubusercontent.com/HonestArchitector/Iris/main/docs/images/type-architecture.png" alt="Type Architecture View with colored zones in Iris"><br><sub>Type Architecture: colored role zones with zero multi-edge spaghetti</sub></td>
</tr>
<tr>
<td width="50%"><img src="https://raw.githubusercontent.com/HonestArchitector/Iris/main/docs/images/dsm-matrix.png" alt="Dependency Structure Matrix (DSM) in Iris"><br><sub>Dependency Structure Matrix (DSM) for large projects</sub></td>
<td width="50%"><img src="https://raw.githubusercontent.com/HonestArchitector/Iris/main/docs/images/score-system.png" alt="Iris Structural Metrics Overview dashboard"><br><sub>Structural Metrics Overview: indicators, key problems and jumps to code</sub></td>
</tr>
</table>

## Languages

Each analyzer comes in its own language pack, so you install only what your project uses. The Inspector detects workspace languages automatically and offers to install missing packs.

| Pack | Languages | Needs on your machine |
|---|---|---|
| **Iris: C#** (`iris-csharp`) | C# | .NET runtime (installed for you by the .NET Install Tool) |
| **Iris: Go** (`iris-go`) | Go | nothing: a binary for your platform |
| **Iris: TypeScript and JavaScript** (`iris-typescript`) | TypeScript, JavaScript | nothing beyond VS Code |
| **Iris: Python** (`iris-python`) | Python | Python 3.10 or newer |
| **Iris: Java** (`iris-java`) | Java | JDK 17 or newer |
| **Iris: Kotlin** (`iris-kotlin`) | Kotlin | Java 17 or newer |
| **Iris: Ruby** (`iris-ruby`) | Ruby | Ruby 3.3 or newer |
| **Iris: Rust** (`iris-rust`) | Rust | nothing: a binary for your platform |

## Embedded MCP Server

Iris ships a zero-dependency **MCP server** (stdio, JSON-RPC 2.0, MCP `2025-06-18`) that exposes your last analysis to AI coding agents without sending source code anywhere on its own.

### Option 1 — Inside VS Code (automatic, zero config)

1. Open a **trusted** workspace and run **Iris: Analyze Workspace**.
2. Iris automatically registers its MCP server via VS Code's `mcpServerDefinitionProviders` (`nomos.mcp`, displayed as **Iris**).
3. Open **VS Code Chat** in **Agent** mode (or run **Command Palette → `MCP: List Servers`** to verify `Iris` is listed) and enable the `nomos_*` tools — or mention `@iris-review`, `@iris-perf`, `@iris-arch` directly in chat.

### Option 2 — External MCP clients (Claude Code, Cursor, Windsurf, Claude Desktop, Codex)

Point your client to the bundled `out/mcp/server.js` inside the installed extension folder (`~/.vscode/extensions/honestarchitector.iris-<version>/out/mcp/server.js`) and a snapshot folder (default `.iris`, produced by `iris-ci`):

```json
{
  "mcpServers": {
    "iris": {
      "command": "node",
      "args": [
        "/path/to/honestarchitector.iris-<version>/out/mcp/server.js",
        "--snapshot", ".iris",
        "--root", ".",
        "--locale", "en"
      ]
    }
  }
}
```

**Available capabilities:**
- **12 tools:** `iris_overview`, `iris_score`, `iris_findings`, `iris_functions`, `iris_types`, `iris_dependencies`, `iris_cycles`, `iris_hotspots`, `iris_paradigms`, `iris_changes`, `iris_diff`, `iris_source`
- **3 prompts:** `review`, `performance`, `architecture`
- **5 resources:** `nomos://overview`, `nomos://score`, `nomos://findings`, `nomos://cycles`, `nomos://diff`

## Settings

The gear on the side bar (**Iris: Settings**) controls `iris.codeLens` (`notable` / `all` / `off`), how findings look in the editor (`iris.diagnostics`, `iris.diagnostics.includeInfo`), `iris.graph.viewMode` (`architecture` by default, or `graph` / `dsm` / `auto`), `iris.architecture.pattern` & `iris.architecture.layerRules`, `iris.exclude` / `iris.respectGitignore` / `iris.excludeGitSubmodules`, `iris.ai.uiButtons` (`auto` / `always` / `never`), `iris.analyzeOnSave`, workspace practices, **Manage Exclusions**, and reopening the **Quick Tour**.

- **Analysis runs when you ask.** Cached snapshots restore immediately on reopen; `iris.analyzeChanged` refreshes only modified languages with incremental caching.
- **`iris.json`** in the folder root replaces the defaults: which analyzers run and how, rule overrides, layers, paradigms.
- **Backward compatibility:** Extension ID (`honestarchitector.iris`), command/setting IDs (`nomos.*`), suppression directives (`iris-disable-next-line`), and `.iris/` cache remain unchanged after the soft rebrand from Nomos to Iris (D-079).

## Good to know

- **Works 100% without AI.** Static analysis, graphs, UML, Structural Metrics, Quick Fixes, and the Inspector never require Copilot, chat models, or API keys.
- **No verdicts.** Findings are heuristics with confidence and explanations; there are no pass/fail gates.
- **100% local.** All analysis runs on your machine. Iris sends nothing anywhere.
- **Bilingual UI:** English and Russian, following your VS Code language.

## Links

[Source code](https://github.com/HonestArchitector/Iris) · [All In Eye (AINE)](https://github.com/HonestArchitector/All-In-Eye) · [Changelog](https://github.com/HonestArchitector/Iris/blob/main/extension/CHANGELOG.md) · [Issues](https://github.com/HonestArchitector/Iris/issues) · MIT License
