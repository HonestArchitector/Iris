# Iris (All In Eye) — Руководство пользователя и план развертывания

Этот документ описывает, как начать работу с **Iris** *(ранее Nomos, часть экосистемы All In Eye / AINE)* за 3 минуты на машине разработчика и как поэтапно развернуть экосистему (**VS Code → Zero-SDK `iris` / `iris-cli` → CI/CD → All In Eye (AINE) → Air-Gapped**) в команде и компании.

> **100% локально:** Iris не отправляет исходный код в облако и не собирает телеметрию. Все анализаторы работают локально или внутри вашего CI-контура.

---

## 1. Быстрый старт в IDE (VS Code, Cursor, Windsurf) — 3 минуты

### Шаг 1. Установка
1. Установите основное расширение **Iris (All In Eye)** (`honestarchitector.iris`) из **VS Code Marketplace** или **Open VSX**.
2. Откройте проект (в доверенной рабочей области) и откройте боковую панель **Iris (Инспектор)**.
3. Инспектор автоматически определит языки проекта и предложит в один клик установить нужные языковые пакеты:
   - `Iris: C#` (`iris-csharp`)
   - `Iris: Go` (`iris-go`)
   - `Iris: TypeScript and JavaScript` (`iris-typescript`)
   - `Iris: Python` (`iris-python`, Python 3.10+)
   - `Iris: Java` (`iris-java`, Java 17+)
   - `Iris: Kotlin` (`iris-kotlin`, Java 17+)
   - `Iris: Ruby` (`iris-ruby`, Ruby 3.3+)

### Шаг 2. Первый анализ и навигация
1. Нажмите **«Анализ рабочей области»** в Инспекторе (или `Ctrl+Shift+P` → `Iris: Анализ рабочей области`).
2. Откройте **Вид архитектуры** (`Iris: Показать граф зависимостей`) — он откроется по умолчанию в стиле **All In Eye** (Technical Blueprint Dark / Crisp Daylight Light):
   - Переключайте стиль архитектуры в выпадающем списке (`Auto`, `Layered`, `Onion`, `Hexagonal`, `MVC`, `Microkernel`, `Pipeline`).
   - Кликайте по модулю, чтобы провалиться в цветные зоны **Архитектуры типов**; возврат наверх — кнопка `← Модули`.
   - На больших проектах переключите вид на **Матрицу DSM** через меню `Отображение ▾`.
   - Из любого открытого файла нажмите `Iris: Показать в графе` (`iris.revealInGraph`), чтобы сразу подсветить этот модуль.
3. Если нужно убрать лишние папки (сгенерированный код, вендорные ассеты) или вернуть исключённые — используйте `Iris: Управление исключениями` (`iris.manageExcludes`). По умолчанию `.gitignore`, `.gitmodules`, `node_modules`, `vendor`, `packages`, `bin`, `obj` уже исключены.
4. Для быстрого знакомства с интерфейсом запустите `Iris: Обучение (Quick Tour)` (`iris.showTutorial`).

### Шаг 3. Подключение встроенного MCP-сервера к ИИ-агентам
- **Внутри VS Code:** после первого анализа сервер `nomos.mcp` (отображается как **Iris**) регистрируется автоматически. Включите инструменты `nomos_*` в VS Code Chat (Agent mode) или используйте `@iris-review`, `@iris-perf`, `@iris-arch`.
- **Во внешних ИИ-клиентах (Claude Code, Cursor, Windsurf, Claude Desktop):**
  Добавьте в конфиг MCP путь к встроенному бандлу `out/mcp/server.js` (из папки расширения) и папке `.iris`:
  ```json
  {
    "mcpServers": {
      "iris": {
        "command": "node",
        "args": [
          "/path/to/honestarchitector.iris-<version>/out/mcp/server.js",
          "--snapshot", ".nomos",
          "--root", ".",
          "--locale", "ru"
        ]
      }
    }
  }
  ```

---

## 2. Работа с Zero-SDK CLI (`iris` / `iris-cli`) и опциональным `@aine/iris-sdk`

Пакет `sdk/` работает **без IDE**, **без Score** и **без единой зависимости в runtime-коде сервиса** — он экспортирует строго объективные архитектурные факты по контракту `nomos-facts.schema.json` (`1.0.0`) и публикует их в **All In Eye (AINE)** (`HonestArchitector/All-In-Eye`, бинарники `aine`, `aine-pr`, `aine-mcp`). Прежние команды `iris-cli` и `nomos` работают как полные алиасы `iris` / `iris-cli`.

> Программный API `@aine/iris-sdk` остаётся опциональным режимом для команд, которые хотят писать архитектурные тесты прямо в коде.

### Локальное сканирование и проверка `facts.json`
```bash
# С использованием локальных анализаторов или автозагрузки паков
npx -y @aine/iris-sdk scan ./src --out facts.json --download-packs

# Проверка по JSON Schema (1.0.0)
npx -y @aine/iris-sdk validate facts.json
```

### Конфигурация `iris.aine.json` (fallback: `iris.aine.json` → `nomos.atlas.json`)

#### Одиночный сервис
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

#### Монорепозиторий (несколько сервисов за один запуск)
```json
{
  "aineUrl": "https://aine.internal",
  "workspace": "production",
  "services": [
    { "id": "svc:orders", "root": "services/orders", "language": "go" },
    { "id": "svc:billing", "root": "services/billing", "language": "csharp" },
    { "id": "svc:gateway", "root": "services/gateway", "language": "typescript" }
  ]
}
```

### Сканирование и публикация в All In Eye (AINE) одной командой
```bash
npx -y @aine/iris-sdk scan ./src \
  --upload \
  --aine-url https://aine.internal \
  --version v1.4.2 \
  --workspace production \
  --token "$AINE_TOKEN" \
  --download-packs \
  --snapshot-release
```
В консоли и JSON-выводе (`--json`) появятся готовые deep-link URL для вставки в PR-отчёт:
- `https://aine.internal/?workspace=production&service=svc%3Aorders&view=architecture`
- `https://aine.internal/?workspace=production&focus=svc%3Aorders`

---

## 3. Поэтапный план развертывания в команде и компании

Чтобы внедрение прошло без сопротивления команды и лишних рисков, разворачивайте Iris в 4 коротких шага:

### Этап 0. Личный пилот (1 день, 1–2 разработчика)
- **Цель:** проверить скорость анализа и точность графа на 1 реальном сервисе.
- **Действия:**
  1. Установить расширение VS Code (`Iris (All In Eye)`) и нужный языковой пакет.
  2. Прогнать анализ, при необходимости настроить исключения (`iris.exclude`).
  3. Проверить Вид архитектуры и подключить встроенный MCP-сервер к вашему ИИ-ассистенту.
- **Критерий успеха:** граф читаемый, сторонние библиотеки не шумят, время анализа комфортное.

### Этап 1. Подключение в CI/CD (1 неделя, 1 репозиторий)
- **Цель:** автоматическая архитектурная дельта в Pull Request без блокировки сборок.
- **Вариант A — GitHub Actions (`iris-ci` / `iris-ci`, PR-комментарий с дельтой):**
  ```yaml
  name: Iris Architecture Check
  on: [pull_request]
  jobs:
    iris:
      runs-on: ubuntu-latest
      permissions:
        pull-requests: write
        contents: read
      steps:
        - uses: actions/checkout@v4
        - uses: HonestArchitector/Iris@v0.1.0
          with:
            locale: ru
  ```
- **Вариант B — Любой CI (GitLab CI, Jenkins, Azure DevOps) через Docker (`sdk/Dockerfile`):**
  ```yaml
  iris-scan:
    image: ghcr.io/honestarchitector/iris-sdk:latest
    script:
      - iris scan . --out facts.json --download-packs
      - iris validate facts.json
    artifacts:
      paths: [facts.json]
  ```

### Этап 2. Интеграция с All In Eye (AINE) (1–2 недели, вся платформа)
- **Цель:** сквозная карта всех микросервисов + drill-down в код каждого сервиса + отслеживание дрейфа между релизами.
- **Действия:**
  1. Поднять `All In Eye (AINE)` (Docker Compose или Helm/Kubernetes, см. `HonestArchitector/All-In-Eye`, бинарники `aine`, `aine-pr`, `aine-mcp`).
  2. Добавить `iris.aine.json` (или `iris.aine.json`) в репозитории сервисов (указать `serviceId`, при желании `layerRules` и явные `resourceBindings`) — при этом в сам код сервиса никакие SDK не добавляются.
  3. В CD-пайплайне при деплое/теге запускать:
     ```bash
     iris scan . --upload --version "$CI_COMMIT_TAG" --snapshot-release
     ```
  4. Передать секреты `AINE_URL`, `AINE_TOKEN` (роль `editor`) и `AINE_WORKSPACE` через переменные окружения CI (старые `ATLAS_*` / `NOMOS_ATLAS_*` продолжают работать как deprecated-алиасы).

### Этап 3. Закрытый контур / Air-Gapped (Enterprise)
- **Цель:** работа полностью без доступа к интернету и GitHub Releases.
- **Действия:**
  1. Скачать нужные языковые пакеты (`.vsix`) один раз и положить во внутреннее хранилище / volume CI-раннера (например, `/opt/nomos/packs`).
  2. Собрать образ из `sdk/Dockerfile` и загрузить во внутренний Docker Registry.
  3. Запускать CLI с флагом `--analyzers-dir /opt/nomos/packs` (без `--download-packs`).
  4. В VS Code устанавливать ядро и языковые `.vsix` через `Extensions: Install from VSIX...` или внутренний Open VSX.

---

## 4. Диагностика частых проблем (Troubleshooting)

| Проблема | Причина | Решение |
|---|---|---|
| **Windows PowerShell: `выполнение сценариев отключено` при запуске `npm`/`npx`** | Политика `ExecutionPolicy` блокирует `.ps1`-обёртки | Используйте `npm.cmd` / `npx.cmd` вместо `npm` / `npx` либо запускайте через `node`. |
| **`Python 3.10 or newer не найден`** | Python не в `PATH` или версия ниже 3.10 | Установите Python 3.10+ и убедитесь, что `python3`/`python` доступен в `PATH` (или выберите интерпретатор в `ms-python.python`). |
| **`iris-typescript` завершился с кодом `134` (OOM)** | Крупный JS/TS проект или попавшие в анализ минифицированные бандлы | Добавьте папки ассетов в `iris.exclude` / `.gitignore` и при необходимости задайте `NODE_OPTIONS=--max-old-space-size=4096`. |
| **`analyzer pack not found locally` в `iris-cli scan` / `export`** | Не указан путь к локальным анализаторам и не включено скачивание | Передайте `--analyzers-dir <папка>` (где лежит `analyzers.json` или `.vsix`) либо флаг `--download-packs`. |
| **HTTP `401` / `403` при `iris-cli scan --upload` / `publish`** | Не задан токен или у токена роль `viewer` вместо `editor` | Проверьте `AINE_TOKEN` / `--token` и права токена в All In Eye (AINE). |
