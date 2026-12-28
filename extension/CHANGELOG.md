# Changelog

All notable changes to **Iris (All In Eye)** are documented in this file.

## 0.2.0

Multi-language MCP consolidation, incremental live refresh, Rust analyzer caching, completeness guarantees, and npm publishing readiness for `@all-in-eye/iris-sdk`.

### Highlights
- **Explicit Completeness & Partial Exit Code (`D-082`):** Added structured `completeness` reporting (`complete` / `partial` / `failed`), `--allow-partial`, and operational exit code `4` for skipped or partially analyzed languages in `sdk/` and `ci/` (findings, severity, and scores still never affect exit codes per D-021).
- **Multi-Language Standalone MCP & Read-Only Profile (`D-083`):** Simultaneous multi-language workspace analysis in `@all-in-eye/iris-sdk` MCP server, cursor-style pagination (`limit`/`offset`/`hasMore`), `isError: true` error semantics, tool annotations, and constrained `facts-readonly` / `workspace-live` profiles without unrestricted source-file access.
- **Automatic Incremental MCP Refresh (`D-084`):** Added async bounded-concurrency analyzer execution, `--cache`/`--changed`, `LiveWorkspaceManager` file watching with debounce and `lazy`/`eager`/`manual` refresh policies, plus `freshness` and safe Git revision metadata.
- **Rust Native Analyzer Incremental Cache & Filtering:** Added pure-Rust SHA-256 incremental caching (`capabilities.incremental: true`, format v2 with `(size, mtime_ns)` fast-path and atomic writes), eliminated O(N²) bottlenecks in graph/rule computations, and added `iris.json` `include`/`exclude` glob filtering.
- **Ignore Filtering, Pack Integrity & Parallel CI:** Propagated `.gitignore` (nested files & `!` negations) and `.gitmodules` filtering in `sdk/`, added SHA-256 verification of downloaded analyzer packs (`SHA256SUMS` published in GitHub Releases), and switched `ci/` runner to async bounded concurrency.
- **Consolidated Read-Only MCP Toolset (`D-085`):** Unified `iris_findings`, `iris_functions`, `iris_hotspots`, and `iris_paradigms` across `sdk/` and `extension/` (`iris-mcp`) with argument aliases, graceful handling of minimal `1.0.0` facts, `facts-readonly` Git guard, and shared stdio conformance tests.
- **npm Release Workflow:** Added `.github/workflows/npm.yml` for publishing `@all-in-eye/iris-sdk` (`iris` / `iris-cli`) with provenance on `v*` tags (with `dry_run` support and tarball smoke test).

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
