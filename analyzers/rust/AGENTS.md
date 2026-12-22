# analyzers/rust — нативный анализатор Rust (D-080)

Анализатор написан на Rust (`edition = "2021"`) поверх `syn` (`2`, `full`/`visit`) и `proc-macro2` (`span-locations`), без запуска `rustc`/`cargo check` (`capabilities.semantic: false`).

## Команды

- Тесты: `cargo test`
- Сборка release-бинарника: `cargo build --release`
- Conformance: `npm run rust` в `conformance/runner/` (запускает `node analyzers/rust/run.mjs`)
- Обновление `src/rules.json` и `src/practices.json` после правки `spec/`: `npm run spec-json` в `conformance/runner/`

## Структура

- `src/main.rs` — CLI (`manifest`, `analyze`), сборка `Facts` (`1.3.0`), код возврата 4 при `parsed: false`
- `src/model.rs` — модели контрактов `manifest`, `facts`, `config`, `rules`
- `src/catalog.rs` — встроенные `rules.json`/`practices.json` (`include_str!`), `SUPPORTED_RULES` (35 правил), шаблоны сообщений
- `src/discover.rs` — обход `.rs`, чтение `Cargo.toml`, расчёт `module_id`, `lines`/`loc`, подавления `iris-disable*`/`nomos-disable*`
- `src/parser.rs` — разбор AST через `syn`, типы, члены, `impl`, функции, метрики, Halstead/MI, конкурентность `conc.*`
- `src/graph.rs` — разрешение имён, зависимости, метрики Мартина, ООП (`LCOM4`, `TCC`, `WMC`, `ATFD`, `CBO`, `DIT`), циклы (Тарьян), `blastRadius`, клоны (`MNT003`), покрытие (`MNT004`), парадигмы
- `src/rules.rs` — 35 правил (включая `CON001–CON004`), `skippedRules`, `SARIF 2.1.0`, `health`
