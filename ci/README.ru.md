# `iris-ci` (`iris-ci`) и GitHub Action — Headless CI-раннер

[English](README.md) · **Русский**

`ci/` — автономный headless CI-раннер для **Iris** *(экосистема All In Eye, ранее Nomos; D-074)* и движок композитного GitHub Action [`action.yml`](../action.yml). Он запускает те же нативные анализаторы языков без VS Code и формирует `facts`, `SARIF 2.1.0`, отчёты Markdown/HTML, базовые снимки (`baseline`) и комментарии в Pull Request с архитектурной дельтой — **без IDE и без блокирующих вердиктов** (D-021).

> **Факты, а не ворота качества:** код возврата никогда не зависит от числа находок, циклов или структурных показателей. Код `0` означает, что отчёты полностью собраны; ненулевой код возникает только при сбое анализатора, ошибке аргументов CLI или отсутствии явно указанного файла конфигурации.

---

## Быстрый старт

### 1. GitHub Actions (PR-комментарий без `iris.json`)

Добавьте `.github/workflows/iris.yml` в репозиторий. Без `iris.json` Iris сам определит языки проекта, скачает нужные нативные языковые пакеты из GitHub Releases, сравнит ветку PR с `base-ref` и создаст (или обновит) один комментарий с архитектурной дельтой (новые и устранённые циклы, узлы blast radius, структурные показатели и новые находки с высокой уверенностью):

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
          locale: ru # или "en"
```

### 2. Локальный запуск и любой CI (`iris-ci` / `iris-ci`)

Команды `iris-ci` и `iris-ci` указывают на один и тот же исполняемый файл (`dist/cli.js`):

```bash
# Автоопределение языков и автоматическая загрузка пакетов
iris-ci --root . --out .nomos --download-packs --locale ru

# С локальными распакованными пакетами или .vsix (закрытый контур / offline)
iris-ci --root . --analyzers-dir /opt/iris/packs --out .nomos --locale ru

# С явным файлом рабочей области iris.json
iris-ci --workspace iris.json --out .nomos --locale ru
```

### 3. Снимки (`baseline`) и сравнение «до / после»

```bash
# Сохранить базовый снимок (например, на ветке main)
iris-ci --root . --out .nomos --write-baseline baseline.json --download-packs

# Сравнить текущую ветку с базовым снимком и сформировать PR-комментарий
iris-ci --root . --out .nomos --baseline baseline.json --pr-comment .iris/pr-comment.md --download-packs --locale ru
```

Находки сопоставляются стабильно по `partialFingerprints["nomos/v1"]`.

---

## Параметры CLI (`iris-ci` / `iris-ci`)

| Флаг | По умолчанию | Описание |
|---|---|---|
| `--root <папка>` | `.` | Корень анализируемого проекта (для автоопределения языков или поиска `iris.json`). |
| `--workspace <файл>` | `<root>/iris.json` (если есть) | Явный путь к `iris.json` (`contracts/nomos.schema.json`). Если указан явно и не найден — выход с кодом `3`. |
| `--out <папка>` | `.iris` | Выходная папка для `facts`, `SARIF`, отчётов HTML/Markdown, сводки и `diff`. |
| `--baseline <файл>` | — | Путь к предыдущему `baseline.json` для расчёта `diff.json` и разделов дельты. |
| `--write-baseline <файл>` | — | Записать базовый снимок JSON из текущего прогона. |
| `--pr-comment <файл>` | — | Записать компактный Markdown-комментарий для PR с архитектурной дельтой. |
| `--analyzers-dir <папка>` | — | Локальная папка с `analyzers.json`, распакованными пакетами или `.vsix` (отключает скачивание с GitHub Releases). |
| `--download-packs` | `false` | Автоматически скачивать недостающие языковые пакеты из GitHub Releases. |
| `--release <тег>` | `latest` | Тег релиза GitHub для `--download-packs` (например, `v0.1.0`). |
| `--cache-dir <папка>` | системный кэш | Папка кэша скачанных языковых пакетов между прогонами CI. |
| `--locale <en\|ru>` | `en` | Язык отчётов и PR-комментария (`facts.json` и SARIF остаются детерминированными и не зависят от локали, D-052). |
| `-h`, `--help` | — | Показать справку и выйти с кодом `0`. |

---

## Справочник GitHub Action (`action.yml`)

### Входные параметры (`inputs`)

| Параметр | По умолчанию | Описание |
|---|---|---|
| `path` | `.` | Корневая папка проекта для анализа. |
| `workspace` | `""` | Необязательный путь к `iris.json` (без него языки определяются автоматически). |
| `out` | `.iris` | Папка для `facts`, `SARIF`, отчётов и PR-комментария. |
| `locale` | `en` | Язык отчётов и PR-комментария (`en` или `ru`). |
| `base-ref` | SHA / `base_ref` PR | Базовая ветка или коммит для расчёта архитектурной дельты PR. |
| `post-comment` | `true` | Создавать или обновлять PR-комментарий (`true` или `false`). |
| `analyzers-dir` | `""` | Локальная папка с `analyzers.json`, распакованными пакетами или `.vsix`. |
| `release` | `latest` | Тег релиза GitHub для загрузки языковых пакетов (например, `v0.1.0` или `latest`). |
| `token` | `${{ github.token }}` | Токен GitHub для скачивания пакетов и публикации PR-комментариев. |

### Выходные параметры (`outputs`)

| Параметр | Описание |
|---|---|
| `report-dir` | Папка с `facts`, `SARIF`, HTML/Markdown-отчётами и `summary.json`. |
| `comment-path` | Путь к сгенерированному файлу `pr-comment.md`. |

---

## Выходные артефакты (`.iris/`)

| Файл | Описание |
|---|---|
| `<язык>.facts.json` | Полные детерминированные факты по каждому найденному языку (`contracts/facts.schema.json`). |
| `<язык>.sarif` | Находки в формате SARIF 2.1.0 (подходит для загрузки в GitHub Code Scanning). |
| `report.md` | Читаемый отчёт в Markdown. |
| `report.html` | Автономный HTML-отчёт для артефактов сборки CI. |
| `summary.json` | Сводка по архитектуре (модули, циклы, blast radius, структурные показатели). |
| `diff.json` | Дельта находок и структуры относительно `--baseline` (если передан). |
| `pr-comment.md` | Компактный PR-комментарий для GitHub / GitLab (если задан `--pr-comment`). |

> **Совет:** вы можете подключить внешний MCP-клиент к `out/mcp/server.js --snapshot .nomos`, чтобы запрашивать результаты CI из любого ИИ-агента.

---

## Коды возврата

| Код | Значение |
|---|---|
| `0` | Отчёты полностью собраны (включая частичный разбор файлов анализатором с кодом `4`). |
| `1` | Один или несколько анализаторов завершились с ошибкой (подробности записаны в отчёт). |
| `2` | Ошибка аргументов CLI (неизвестный флаг или неподдерживаемая `--locale`). |
| `3` | Явно указанный файл `--workspace` не найден. |

---

## Работа в закрытом контуре (Air-Gapped)

1. Один раз скачайте нужные `.vsix` языковых пакетов и разместите их на томе CI-раннера (например, `/opt/iris/packs`).
2. Запускайте `iris-ci --root . --analyzers-dir /opt/iris/packs --out .nomos` **без** `--download-packs`.
3. В GitHub Actions укажите `analyzers-dir: /opt/iris/packs`.

## Связанные документы

- [Zero-SDK CLI и публикатор в All In Eye (`sdk/`)](../sdk/README.ru.md)
- [Архитектура](../docs/ARCHITECTURE.ru.md) · [Руководство пользователя и план развёртывания](../docs/USER_AND_DEPLOY_GUIDE.md) · [Сценарий испытаний](../docs/TEST_SCENARIOS.md)
