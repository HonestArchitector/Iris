# `iris` / `iris-cli` и `@all-in-eye/iris-sdk` — Zero-SDK CLI и опциональный SDK

[English](README.md) · **Русский**

Платформонезависимый CLI и опциональный SDK для **Iris** *(экосистема All In Eye, ранее Iris; D-078, D-079)* — команды `iris`, `iris-cli` для экспорта [`iris-facts.schema.json`](contracts/iris-facts.schema.json) (`1.0.0`) и публикации архитектурных снапшотов сервисов в **[All In Eye (AINE)](https://github.com/HonestArchitector/All-In-Eye)** из любого репозитория или CI/CD-пайплайна (GitHub Actions, GitLab CI, Jenkins, Azure DevOps) — **без единой зависимости в runtime-коде сервиса**, без IDE и строго без субъективных оценок и вердиктов (D-021).

> **Сначала Zero-SDK:** в CI/CD запускайте автономный `iris` / `iris-cli` (через `npx` или Docker) — ваш сервис не импортирует ни одной библиотеки. Программный API `@all-in-eye/iris-sdk` ниже полностью опционален и нужен только командам, которые хотят писать архитектурные тесты прямо на TypeScript/Node.

Поддерживаемые языки из коробки (через нативные анализаторы Iris): **Go, C#, TypeScript, JavaScript, Python, Java, Kotlin, Ruby, Rust**, а также точка расширения `LanguageAdapter` для дополнительных языков.

---

## Быстрый старт (Zero-SDK CLI)

### 1. Просканировать сервис и записать `facts.json`
```bash
npx -y @all-in-eye/iris-sdk scan ./src --out facts.json --download-packs
```
(Либо через глобальный бинарник / Docker: `iris scan ./src --out facts.json --download-packs`.)

### 2. Проверить `facts.json` по JSON Schema `iris-facts.schema.json` (`1.0.0`)
```bash
npx -y @all-in-eye/iris-sdk validate facts.json
```

### 3. Просканировать и опубликовать в All In Eye (AINE) одной командой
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

Добавьте `--out facts.json`, если хотите также сохранить JSON-артефакт на диск рядом с загрузкой. Без `--out` флаг `--upload` не оставляет временных файлов.

В выводе печатаются готовые deep-link URL для PR-комментариев и логов CI:
- `https://aine.internal/?workspace=production&service=svc%3Aorders&view=architecture`
- `https://aine.internal/?workspace=production&focus=svc%3Aorders`

> **Обратная совместимость:** прежние флаги, имена конфигов и переменные окружения (`--atlas-url`, `ATLAS_URL`, `ATLAS_TOKEN`, `ATLAS_WORKSPACE`, `IRIS_ATLAS_*`, `iris.aine.json`) продолжают работать как алиасы (`ATLAS_*` выводят однократное предупреждение в `stderr`, оставляя `stdout` чистым для `--json`).

---

## Команды и параметры CLI

### Команды

| Команда | Описание |
|---|---|
| `iris scan [dir]` | Проанализировать сервис в Zero-SDK режиме, записать `facts.json` (`--out`) и/или отправить `--upload` в All In Eye (AINE). |
| `iris export [dir]` | Проанализировать сервис и записать `iris-facts.schema.json` (`1.0.0`) в `--out` (по умолчанию `facts.json`, либо `-` для stdout). |
| `iris publish` | Проанализировать (или загрузить `--facts`) и опубликовать снапшот(ы) в All In Eye (AINE). |
| `iris snapshot` | Зафиксировать релизный снапшот топологии в All In Eye (AINE) (`POST /api/snapshots` с `--label`). |
| `iris validate <file>` | Проверить файл `facts.json` по схеме `iris-facts.schema.json` (`1.0.0`). |
| `iris mcp` | Запустить автономный zero-dependency MCP-сервер поверх stdio (без VS Code). |

### Основные флаги и переменные окружения

| Флаг | Переменная окружения | Описание |
|---|---|---|
| `--root <папка>` | — | Корень сервиса (по умолчанию `.` или позиционный `[dir]`). |
| `--config <файл>` | — | Путь к `iris.aine.json`. |
| `--workspace-config <файл>` | — | Необязательный путь к `iris.json`. |
| `--language <язык>` | — | Явно указать основной язык (`go`, `csharp`, `typescript`, `java`, `python`, `kotlin`, `ruby`, `javascript`, `rust`). |
| `--analyzers-dir <папка>` | — | Локальная папка с `analyzers.json`, распакованными пакетами или `.vsix` (offline / Air-Gapped). |
| `--download-packs` | — | Скачивать недостающие языковые пакеты из GitHub Releases (при наличии `SHA256SUMS` или `.sha256` в релизе выполняется проверка SHA-256). |
| `--release <тег>` | — | Тег релиза GitHub для `--download-packs` (по умолчанию `latest`). |
| `--cache-dir <папка>` | — | Папка кэша для скачанных языковых пакетов. |
| `--no-types` | — | Не включать `types` и `typeEdges` в экспортируемый `facts.json`. |
| `--no-bindings` | — | Отключить статический сканер `resourceBindings`. |
| `--aine-url <url>` | `AINE_URL` | Базовый URL All In Eye (AINE) (deprecated: `--atlas-url`, `ATLAS_URL`, `IRIS_ATLAS_URL`). |
| `--service <id>` | `IRIS_SERVICE_ID` | Идентификатор целевого сервиса. |
| `--version <ver>` | — | Версия сервиса / git SHA (по умолчанию `latest`). |
| `--workspace <ws>` | `AINE_WORKSPACE` | Multi-tenant workspace ID для Enterprise (`X-Atlas-Workspace`). |
| `--token <token>` | `AINE_TOKEN` | Bearer / API-токен (`Authorization: Bearer ...` + `X-Atlas-Token`). |
| `--snapshot-release` | — | Дополнительно вызвать `POST /api/snapshots` с `{ "label": "<version>" }`. |
| `--dry-run` | — | Проанализировать и провалидировать без отправки HTTP-запросов. |
| `--allow-partial` | — | Возвращать `0` при неполном анализе (`partial` или `incomplete`), сохраняя предупреждения в `stderr` и поле `completeness` в JSON. |
| `--json` | — | Вывести машиночитаемую сводку (включая `completeness`) в формате JSON в `stdout`. |

### Операционные коды выхода и `completeness` (D-021, D-082)

Находки, серьёзность и баллы **никогда** не влияют на код возврата (D-021). Коды отражают только операционную полноту выполнения:

- `0` — анализ завершён полностью (`completeness.status: "complete"`), либо передан `--allow-partial` и нет упавших анализаторов.
- `4` — неполный или частичный анализ (`partial` или `incomplete`: пропущены языковые анализаторы, нет проанализированных языков или частичный разбор файлов). Предупреждения выводятся в `stderr`.
- `1` — сбой выполнения анализатора (`failures.length > 0`) или невалидный вывод.
- `2` — ошибка аргументов CLI.
- `3` — не найден входной файл или папка корня.

С флагом `--json` команды `export`, `scan --upload` и `publish` возвращают объект `completeness`: `{ status, detectedLanguages, analyzedLanguages, partialLanguages, skipped, failures }`. Все предупреждения выводятся в `stderr`, не нарушая валидность JSON на `stdout` (и JSON-RPC в `iris mcp`).

Релизные публикации через `.github/workflows/npm.yml` подписываются npm provenance (`--provenance`). При использовании `--download-packs` утилиты `iris` и `iris-ci` автоматически проверяют SHA-256 скачанных `.vsix`-архивов по `SHA256SUMS` / `.sha256` релиза до распаковки (при несовпадении работа прерывается с ошибкой). Обход файлов и watcher в `iris mcp` автоматически учитывают `.gitignore` (включая вложенные файлы и `!`-отрицания), `.gitmodules` и встроенные исключения (`node_modules`, `third_party`, `Pods`, `vendor`, `target`, `dist` и др.). Для закрытых (air-gapped) контуров заранее скачайте `.vsix`-пакеты, проверьте их SHA-256 и передайте `--analyzers-dir <dir>` без `--download-packs`.

---

## Конфигурация (`iris.aine.json`)

Порядок поиска по умолчанию: `iris.aine.json`.

### Репозиторий одного сервиса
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

### Монорепозиторий (несколько сервисов)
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
Команда `iris scan --upload --version v2.0.0 --snapshot-release` (или `iris publish --version v2.0.0 --snapshot-release`) проанализирует и опубликует каждый сервис из `services[]` и создаст единый релизный снапшот топологии (`POST /api/snapshots`).

---

## Автономный MCP-сервер (без VS Code)

Запустите `iris mcp` в **Claude Code, Cursor, Windsurf, Zed или Neovim**, чтобы дать любому ИИ-ассистенту детерминированный архитектурный контекст (0 Score, 0 внешних зависимостей). Хорошо сочетается с `aine-mcp` из All In Eye (AINE):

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

Либо поверх папки мультиязычных снимков (например, `.iris/`) или одного `facts.json` (по умолчанию `--profile facts-readonly` — без доступа к исходникам и без запуска анализаторов):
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

Профили (D-083):
- `facts-readonly` (по умолчанию с `--facts` / `--snapshot`) — отдаёт только готовые архитектурные факты, скрывает `iris_refresh`, отключает запуск анализаторов, watcher, вызовы `git` и скан исходников и автоматически перечитывает изменившиеся файлы снимков.
- `workspace-live` (по умолчанию с `--root` / папкой) — мультиязычный живой анализ с `iris_refresh`, параллельным асинхронным запуском анализаторов, по-языковым инкрементальным обновлением (`--cache` / `--changed` по D-071), watcher и без произвольного доступа к исходным файлам.

Живое обновление и метаданные свежести (D-084):
- `--refresh-policy lazy|eager|manual` (`lazy` по умолчанию в `workspace-live`; в `facts-readonly` допускается только `manual`):
  - `lazy` — помечает затронутые языки как `stale` при правках файлов и выполняет инкрементальный пересчёт при следующем вызове инструмента.
  - `eager` — схлопывает серию быстрых сохранений (`--debounce-ms <ms>`, по умолчанию `400`) и обновляет только затронутые языки в фоне.
  - `manual` — отключает watcher; обновление выполняется только по явному `iris_refresh`.
- `serveStdio()` обрабатывает запросы конкурентно, поэтому `ping`, `initialize` и `tools/list` не блокируются во время работы анализаторов.
- Каждый ответ инструмента содержит объект `freshness`: `{ analyzedAt, stale, staleLanguages, incremental, git: { commitSha, branch, dirty } | null }` (вне git-репозитория и в `facts-readonly` без предзаписанных метаданных в `snapshot.json`/`summary.json` поле `git` равно `null`).

Доступные инструменты (строго факты, без вердиктов; списочные инструменты поддерживают фильтр `language` и пагинацию `limit` (по умолчанию `100`, макс. `500`) / `offset` с полями `total`, `count`, `hasMore`; для совместимости с MCP расширения принимаются алиасы `target`/`moduleId` и `module`/`moduleId`):
- `iris_overview` — мультиязычная сводка, слои, счётчики модулей/связей/типов/привязок/циклов, `completeness` и `freshness`.
- `iris_modules` — модули с фильтрацией по `language`, `layer` или `query` и счётчиками входящих/исходящих связей.
- `iris_dependencies` — входящие/исходящие связи и пагинированный транзитивный `blastRadius` модуля (`moduleId` или `target`, плюс `language` при совпадении `moduleId` между языками).
- `iris_cycles` — все циклы зависимостей модулей (SCC Тарьяна) по всем проанализированным языкам.
- `iris_types` — типы и `typeEdges` с фильтрацией по `language`, `moduleId`/`module` или `query`.
- `iris_resource_bindings` — привязки Kafka/RabbitMQ/SQL/Redis к модулям, файлам и символам.
- `iris_findings` — эвристические находки с `confidence`, `severity`, `explanation` и позицией в коде (читаются из `*.sarif` / `*.findings.json` в снимках `--snapshot .iris`, без `iris_source`).
- `iris_functions` — проанализированные функции и их метрики с сортировкой по `sortBy` (по умолчанию `cyclomatic`).
- `iris_hotspots` — функции со статическими признаками нелинейного/экспоненциального времени, растущей памяти, аллокаций в циклах или находками `ALG*` (оценки по форме кода, не замеры).
- `iris_paradigms` — активные парадигмы с признаками по модулям и список `skippedRules`.
- `iris_refresh` — перезапустить анализ после правок (только в `workspace-live`).

Если указать `--snapshot <dir>` на полную папку `.iris/` с `<lang>.facts.json` и `<lang>.sarif` / `<lang>.findings.json`, `iris mcp` автоматически открывает все 10 read-only инструментов в режиме `facts-readonly` (без доступа к исходникам и с автоперезагрузкой при обновлении файлов). На минимальных снимках `iris-facts.schema.json` (`1.0.0`) без `rawFacts`/SARIF 4 расширенных инструмента возвращают `total: 0` с пояснительным `note`.

---

## Примеры CI/CD и закрытого контура (Docker)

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

### Закрытый контур (Air-Gapped)
Примонтируйте локальную папку с заранее скачанными `.vsix` языковых пакетов и передайте `--analyzers-dir /opt/iris/packs` (без `--download-packs`).

---

## Опциональный программный API `@all-in-eye/iris-sdk` (для архитектурных тестов)

Если вы хотите запускать проверки архитектуры внутри собственного TypeScript/Node-набора тестов:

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

## Связанные документы

- [Headless CI-раннер и GitHub Action (`ci/`)](../ci/README.ru.md)
- [Архитектура](../docs/ARCHITECTURE.ru.md) · [Руководство пользователя и план развёртывания](../docs/USER_AND_DEPLOY_GUIDE.md) · [Сценарий испытаний](../docs/TEST_SCENARIOS.md)
