# <img src="docs/brand/iris-logo.svg" width="28" height="28" alt="Логотип Iris" valign="middle"> Iris *(by All In Eye)*

> *Часть экосистемы **[All In Eye (AINE)](https://github.com/HonestArchitector/All-In-Eye)** — нативное расширение VS Code (`honestarchitector.aine-iris`, `iris.*`), автономный CI-раннер (`iris-ci`) и Zero-SDK CLI (`iris` / `iris-cli`).*

[English](README.md) · **Русский**

**Архитектурный рентген и структурный контекст для разработчиков и ИИ-агентов — 100% локально, статистика и наблюдения без вердиктов.**

Зависимости, метрики, сложность алгоритмов, парадигмы, конкурентность (`CON001–CON006`), паттерны, чистота кода и базовая безопасность — для **C#, Go, TypeScript, JavaScript, Python, Java, Kotlin, Ruby и Rust**.

Все выводы — эвристики. У каждой находки есть уровень уверенности и объяснение, почему она появилась. Iris показывает статистику для анализа разработчиком (или ИИ-агентом через MCP и кнопку «Контекст для ИИ»): порогов приёмки, оценок и кодов возврата от числа находок нет.

![Интерактивное демо Iris](docs/animation.gif)

## Расширения VS Code

| Расширение | Что делает |
|---|---|
| [**Iris (All In Eye)**](https://marketplace.visualstudio.com/items?itemName=honestarchitector.aine-iris) | Единое ядро: интерактивный Инспектор с умным онбордингом и фильтрами Git/уверенности, Quick Fix (`iris-disable-next-line`), умный кликабельный CodeLens, **Вид архитектуры** по умолчанию (6 паттернов, поиск нарушений `ARCH001` и выпадашка переключения вида) в нативном стиле VS Code **Swiss Telemetry + Graphite CAD** (Dark Modern, Light Modern, High Contrast), цветные зоны **Архитектуры типов** (по ролям или по файлам, навигация `← Модули`), чистый направленный граф зависимостей и **матрица DSM** без мультисвязей, умное исключение сторонних библиотек (`.gitignore`, `.gitmodules`, `iris.exclude`, **Управление исключениями**), UML-диаграммы классов, встроенная панель **Структурные метрики**, опциональное обучение **Quick Tour**, автоскрытие кнопок ИИ (`iris.ai.uiButtons`), встроенные чат-участники (`@iris-review`, `@iris-perf`, `@iris-arch`) и MCP-сервер; работает 100% локально без ИИ; русский и английский интерфейс |
| **Iris: C#**, **Go**, **TypeScript and JavaScript**, **Python**, **Java**, **Kotlin**, **Ruby**, **Rust** | Языковые пакеты: по родному анализатору на язык со встроенным отсечением сторонних папок, инкрементальным кэшем и эвристиками конкурентности (`CON001–CON006`). Инспектор сам находит языки проекта и предлагает недостающие пакеты в один клик |

<table>
<tr>
<td width="50%"><img src="docs/images/architecture-view.png" alt="Вид архитектуры (MVC / MVVM) в Iris"><br><sub>Вид архитектуры: слои MVC / MVVM и отклонения направлений</sub></td>
<td width="50%"><img src="docs/images/type-architecture.png" alt="Архитектура типов с цветными зонами в Iris"><br><sub>Архитектура типов: цветные зоны по ролям без мультисвязей и спагетти</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/images/dsm-matrix.png" alt="Матрица зависимостей DSM в Iris"><br><sub>Матрица зависимостей (DSM) для больших проектов</sub></td>
<td width="50%"><img src="docs/images/score-system.png" alt="Панель Structural Metrics в Iris"><br><sub>Обзор Structural Metrics: показатели, ключевые проблемы и переход в код</sub></td>
</tr>
</table>

## Состав

Поставка тремя частями (D-056, D-062):

- **Ядро** — расширение VS Code в `extension/`: Инспектор, граф зависимостей, диаграмма классов, панели Structural Metrics (D-072), встроенные ИИ-помощники и MCP-сервер (D-073), находки, настройки, русский интерфейс. Языков не знает.
- **Каталог правил** — `rules.json` и `practices.json`, собираются из `spec/`. Едут в составе ядра.
- **Языковые анализаторы** — `analyzers/<язык>/`, каждый на родных инструментах языка. Поставляются отдельными пакетами: `iris-csharp`, `iris-go`, `iris-typescript` (TypeScript и JavaScript), `iris-python`, `iris-java`, `iris-kotlin`, `iris-ruby`, `iris-rust`.

Общие `contracts/` (форматы данных), `spec/` (формулы, правила, парадигмы) и `conformance/` (эталонные случаи, которые проходит каждый анализатор) — один закон для всех языков.

Рядом — `ci/` (`iris-ci` для конвейеров) и `sdk/` (автономный Zero-SDK CLI `iris` / `iris-cli` и опциональная библиотека `@all-in-eye/iris-sdk` для экспорта `facts.json` (`1.0.0`) и публикации в All In Eye (AINE)).

### Документация

| | |
|---|---|
| [Руководство и развёртывание](docs/USER_AND_DEPLOY_GUIDE.md) | быстрый старт в IDE, Zero-SDK `iris-cli`, CI/CD, интеграция с All In Eye (AINE) и Air-Gapped |
| [Сценарии испытаний (QA)](docs/TEST_SCENARIOS.md) | воспроизводимые тест-кейсы и чек-лист приёмки всех компонентов |
| [Архитектура](docs/ARCHITECTURE.ru.md) | как устроены ядро, анализаторы и контракты |
| [Как добавить язык](docs/EXTENDING.ru.md) | новый анализатор от манифеста до пакета |
| [Каталог правил](docs/ANALYZERS.ru.md) | все правила и практики, генерируется из `spec/` |
| [Conformance](conformance/README.ru.md) | эталонные случаи, которые проходит каждый анализатор |
| [Перевод](docs/TRANSLATING.md) | как добавить язык интерфейса |
| [Журнал решений](docs/DECISIONS.md) | список решений, сами решения — в [docs/decisions](docs/decisions/) |
| [Порядок работ](docs/ROADMAP.md) | этапы, сделанное — в [roadmap-done](docs/roadmap-done.md) |

## Сборка и проверка

Расширение и пакеты собираются из `extension/`:

```powershell
cd extension
npm install
npm test                                # ядро без VS Code
npm run check-boundary                  # в ядре нет языко-специфичного кода
npm run package -- --target win32-x64   # dist/: ядро и языковые пакеты
```

Анализатор C# (нужен .NET SDK 10):

```powershell
cd analyzers/csharp
dotnet build Iris.slnx
dotnet test Iris.slnx
dotnet run --project src/Iris.Analyzer.CSharp -- manifest
dotnet run --project src/Iris.Analyzer.CSharp -- analyze --root tests/fixtures/golden/sample-project --sarif iris.sarif > facts.json
```

Facts печатаются в stdout, находки пишутся в файл SARIF.

Conformance — все анализаторы на одних и тех же случаях:

```powershell
cd conformance/runner
npm install
npm run all
```

Подробнее о harness и его командах — [conformance/README.ru.md](conformance/README.ru.md).

## Встроенный MCP-сервер

В Iris встроен **MCP-сервер** без внешних зависимостей (stdio, JSON-RPC 2.0, MCP `2025-06-18`), который отдаёт метрики, граф зависимостей, циклы, факторы Structural Metrics и находки последнего анализа любому MCP-совместимому ИИ-агенту.

### Внутри VS Code (автоматически)

1. Откройте **доверенную** рабочую область и выполните **Iris: Анализ рабочей области**.
2. Iris сам регистрирует MCP-сервер через `mcpServerDefinitionProviders` (`iris.mcp`).
3. Проверьте в **Палитре команд → `MCP: List Servers`** и включите инструменты `iris_*` в **VS Code Chat (Agent mode)** — либо обращайтесь напрямую к `@iris-review`, `@iris-perf`, `@iris-arch`.

### Внешние MCP-клиенты (Claude Code, Cursor, Windsurf, Claude Desktop, Codex)

Укажите бандл `out/mcp/server.js` из папки установленного расширения (`~/.vscode/extensions/honestarchitector.aine-iris-<version>/out/mcp/server.js`) и папку снапшота (`.iris`, которую создаёт `iris-ci`):

```json
{
  "mcpServers": {
    "iris": {
      "command": "node",
      "args": [
        "/path/to/honestarchitector.aine-iris-<version>/out/mcp/server.js",
        "--snapshot", ".iris",
        "--root", ".",
        "--locale", "ru"
      ]
    }
  }
}
```

Аргументы CLI: `--snapshot <папка>` (по умолчанию `.iris`), `--root <папка>` (по умолчанию родитель `--snapshot`), `--locale en|ru`.

- **12 инструментов:** `iris_overview`, `iris_score`, `iris_findings`, `iris_functions`, `iris_types`, `iris_dependencies`, `iris_cycles`, `iris_hotspots`, `iris_paradigms`, `iris_changes`, `iris_diff`, `iris_source`
- **3 промпта:** `review`, `performance`, `architecture`
- **5 ресурсов:** `iris://overview`, `iris://score`, `iris://findings`, `iris://cycles`, `iris://diff`

## GitHub Action и CI (`iris-ci`)

Комментарий с архитектурной дельтой в pull request (дельта структурных показателей, новые/исчезнувшие циклы модулей, новые узлы с высоким охватом правок и новые находки высокой уверенности — без блокирующих вердиктов). Полная документация CLI и GitHub Action: [ci/README.ru.md](ci/README.ru.md).

```yaml
- uses: HonestArchitector/Iris@v0.1.0
  with:
    locale: ru # или en
```

Или запуск CLI локально без `iris.json`:

```powershell
cd ci
npm install
npm run build
node dist/cli.js --root <папка-проекта> --download-packs --out .iris --locale ru
```

## Zero-SDK CLI и SDK для All In Eye (`iris` / `@all-in-eye/iris-sdk`)

Экспорт строго фактического `facts.json` (`iris-facts.schema.json`, `1.0.0`, без Score) и публикация снапшотов сервисов в **[All In Eye (AINE)](https://github.com/HonestArchitector/All-In-Eye)** без единой зависимости в runtime-коде сервиса — плюс автономный `iris mcp` сервер и опциональный TypeScript API. Полная документация: [sdk/README.ru.md](sdk/README.ru.md).

```bash
npx -y @all-in-eye/iris-sdk scan ./src --out facts.json --download-packs
npx -y @all-in-eye/iris-sdk scan ./src --upload --aine-url https://aine.internal --service svc:orders --version v1.0.0 --token "$AINE_TOKEN" --download-packs
```

## Протокол анализатора

```
iris-<язык> manifest
iris-<язык> analyze --root <путь> [--sarif <файл>] [--config <iris.json>] [--rules <id,id>]
```

| Код выхода | Значение |
|---|---|
| 0 | успех |
| 1 | непредвиденная ошибка |
| 2 | ошибка использования |
| 3 | входные данные не годятся |
| 4 | частичный результат |

Число находок и балл на код выхода не влияют.

## Лицензия

[MIT](LICENSE). Издатель в Marketplace — `honestarchitector`.
