# Changelog

All notable changes to **Iris (All In Eye)** are documented in this file.

## 0.1.0

Initial clean-slate release of **Iris (All In Eye)** — local static architecture inspector for VS Code, part of the [All In Eye (AINE)](https://github.com/HonestArchitector/All-In-Eye) ecosystem.

### Highlights
- **Architecture View & Type Architecture zones:** 6 architectural pattern detectors (Layered, Onion/Clean, Hexagonal, MVC/MVVM, Microkernel, Pipes & Filters), layer violation detection (`ARCH001`), colored type zones, clean dependency graphs & DSM matrix without multi-edges.
- **Native VS Code Design System (`DESIGN_SYSTEM.md` §11):** Swiss Telemetry + Graphite CAD visual language adapting natively to VS Code Dark Modern, Light Modern, and High Contrast themes with the Iris Sage accent, Iris Ring branding, and 8 monochrome UI icons.
- **Structural Metrics & Inspector:** Module/file/type/function metrics, instability vs. abstractness (Main Sequence), concurrency heuristics (`CON001–CON006`), Quick Fix (`iris-disable-next-line`), smart CodeLens, incremental caching, and Git diff comparisons.
- **Smart Scope & Exclusions:** Built-in third-party exclusions, `.gitignore` / `.gitmodules` support, `iris.exclude`, and automatic skipping of minified JS/TS assets.
- **Built-in AI & Zero-Dependency MCP Server:** VS Code chat participants (`@iris-review`, `@iris-perf`, `@iris-arch`) via `vscode.lm` and standalone `iris-mcp` server with `iris_*` tools.
- **8 Native Language Packs (`0.1.0`, 9 languages):** `iris-csharp`, `iris-go`, `iris-typescript` (TS/JS), `iris-python`, `iris-java`, `iris-kotlin`, `iris-ruby`, `iris-rust`.
- **Companion CLI/SDK & CI:** Zero-SDK CLI (`iris` / `iris-cli`) exporting `facts.json` (`1.0.0`) to All In Eye (AINE) and headless CI runner (`iris-ci`, `HonestArchitector/Iris@v0.1.0`).
