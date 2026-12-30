# Roadmap: Iris — Браузерный анализатор `@all-in-eye/iris-web` и спецификация Sandbox Runner для Feynaro

> **Назначение документа:** автономный roadmap **исключительно для агента/разработки внутри `C:\Projects\Iris`**.  
> Все решения зафиксированы по итогам планирования и архитектурного разбора экосистемы (`All-In-Eye-OSS` × `Iris` × `Feynaro`).

---

## Границы проекта и инварианты

- **Зона ответственности:** только репозиторий `C:\Projects\Iris`.
- **Единый источник истины:** 100% правил статического анализа (`spec/rules/*.yaml`), формул метрик, эвристик и генерации `facts.json` (`schemaVersion: "1.0.0"`) живут **внутри `Iris`**. `Feynaro` не дублирует правила вручную, а подключает готовый пакет `@all-in-eye/iris-web` (и позже — изолированный worker для C#/Go).
- **Честные эвристики (принцип Iris):** каждая находка содержит `ruleId`, `confidence` и понятное объяснение *«почему сработало»* (`ru`/`en`), без скрытых вердиктов и «чёрных ящиков».
- **Лицензирование:** ориентир — текущая лицензия `sdk/package.json` (**MIT**) или приватный пакет GitHub Packages (на усмотрение автора при публикации), с сохранением чистоты зависимостей.

---

## Обзор фаз

```mermaid
flowchart LR
    P1["Фаза 1<br/>@all-in-eye/iris-web<br/>(TS/JS в браузере / Worker)"] --> P2["Фаза 2<br/>Мультифайловые правила<br/>слоёв Clean Architecture"]
    P2 --> P3["Фаза 3<br/>Спецификация изолированного<br/>iris-sandbox-worker (C# / Go)"]
```

---

## Фаза 1 — Браузерный TS/JS-анализатор (`@all-in-eye/iris-web` для Web Worker)

**Цель:** дать `Feynaro` 100% локальный, офлайн/PWA-совместимый анализатор TypeScript и JavaScript без Node-зависимостей и без нагрузки на `server.ts`.

### 1.1. Создание пакета `packages/iris-web/` (или `web/`)
- Браузерный ESM-бандл (TypeScript → ESM + `.d.ts`), рассчитанный на запуск внутри **Web Worker** (и пригодный для unit-тестов в Node).
- **Жёсткое ограничение рантайма:** **0 импортов** Node-модулей (`fs`, `path`, `child_process`, `os`, `worker_threads`, `crypto` Node API).
- **Виртуальная файловая система в памяти:** входной проект передаётся как `files: Record<string, string>` (поддерживаются и 1-файловые сниппеты, и мультифайловые мини-проекты).

### 1.2. Переиспользование реальных правил `spec/rules/*.yaml`
- На этапе сборки пакета (build script) компилировать актуальный каталог правил из `spec/rules/` в JSON-модуль:
  - `clean-code.yaml`
  - `design.yaml`
  - `maintainability.yaml`
  - `patterns.yaml`
  - `principles.yaml`
  - `algorithms.yaml`
  - `security.yaml`
- Реализовать проверки поверх **TypeScript Compiler API (`typescript`)** с in-memory `CompilerHost` (переиспользуя максимально возможную часть логики и нормализации из `analyzers/typescript` и `sdk/src/transform/`):
  - **Метрики:** цикломатическая сложность, LOC, глубина вложенности, длина функций/классов, число параметров, fan-in / fan-out, coupling.
  - **Находки:** точная привязка к `filePath`, `line`, `column`, `endLine`, `ruleId`, `severity`, `confidence`, локализованные сообщения и объяснения (`ru` / `en`).
  - **Структурные факты (`AineFacts` v1.0.0):** `modules`, `edges`, `types`, `typeEdges` (совместимые с `contracts/iris-facts.schema.json` и визуализатором `ServiceDrilldown` в `@all-in-eye/lab-kit`).

### 1.3. Экспортируемый API и Web Worker entry
- Основная функция:
  ```ts
  export function analyzeVirtualProject(
    files: Record<string, string>,
    options?: IrisWebAnalyzeOptions
  ): IrisWebAnalysisResult;
  ```
- Готовый helper-модуль для запуска в Web Worker (чистый протокол `requestId` → `result` / `error`).
- Вспомогательная чистая функция детерминированной оценки задания для `Feynaro`:
  ```ts
  export function evaluateCleanCodeChallenge(
    result: IrisWebAnalysisResult,
    challenge: CleanCodeChallenge
  ): CleanCodeEvaluationResult;
  ```
- **Доставка в Feynaro:**
  - локально при разработке: `file:../Iris/packages/iris-web`;
  - в CI/Docker Feynaro: GitHub Packages (или npm, если пакет публикуется под MIT как `iris-sdk`).

### Критерии готовности Фазы 1
- [ ] Пакет собирается в чистый браузерный ESM + `.d.ts` без единого Node builtin в runtime-бандле (проверяется автоматическим скриптом/тестом).
- [ ] Правила компилируются автоматически из `spec/rules/*.yaml` (ноль ручного копирования в Feynaro).
- [ ] `analyzeVirtualProject` корректно отрабатывает и на 1 файле, и на проекте из 3–10 файлов, возвращая валидные `findings`, `metrics` и `facts` (`schemaVersion: "1.0.0"`).
- [ ] Есть unit-тесты и проверка соответствия `AineFacts` схеме `iris-facts.schema.json` (через `ajv`, как в `sdk/`).
- [ ] Зафиксирован и задокументирован размер бандла (gzip/raw) для контроля веса PWA в Feynaro.

---

## Фаза 2 — Мультифайловые правила слоёв Clean Architecture для учебных лабораторий

**Цель:** превратить `@all-in-eye/iris-web` в сильный тренажёр архитектурной чистоты на маленьких проектах (3–10 файлов), визуализируемых через `ServiceDrilldown`.

### 2.1. Детектирование слоёв и нарушений направлений
- Автоматическая классификация модулей (переиспользование логики `sdk/src/transform/layers.ts`): `domain`, `application`, `infrastructure`, `api`/`presentation`, `shared`.
- Поддержка опциональной явной карты слоёв в `options.layerRules` (чтобы авторы заданий или будущий ИИ-роадмап могли задавать границы явно).
- Точное выявление в `iris-web`:
  - **`ARCH001` (нарушение направления зависимостей):** например, `domain` импортирует `infrastructure` или `api`;
  - **циклические импорты модулей** (с точным путём цикла `A → B → C → A`);
  - **нарушения границ типов/модулей** для отображения в `ServiceDrilldown`.

### 2.2. Обогащение `facts.json` для визуализации
- Заполнять поля `layer`, `files`, `loc` у каждого модуля и корректные `kind` у `edges`/`types`/`typeEdges`.
- Проверить совместимость выходного `facts.json` с `ServiceDrilldown` (в частности, подсветка входящих/исходящих зависимостей и циклов).

### Критерии готовности Фазы 2
- [ ] На тестовых 3–10 файловых проектах (Clean Architecture / Hexagonal) `iris-web` стабильно находит `ARCH001` и циклические импорты, а после исправления импорта находка исчезает.
- [ ] Сгенерированный `facts.json` валидируется против `contracts/iris-facts.schema.json` и корректно распределяется по цветным слоям.

---

## Фаза 3 — Спецификация изолированного `iris-sandbox-worker` для C# и Go (Волна 2)

**Цель:** подготовить безопасный фундамент для подключения `C#` и `Go` в `Feynaro`, **не раздувая** основной контейнер `Feynaro` (`node:22-alpine`) инструментами `.NET 10 SDK` и Go toolchain.

### 3.1. Стабилизация headless CLI-контрактов `analyzers/csharp` и `analyzers/go`
- Проверить и зафиксировать чистый machine-readable контракт для запуска на временной директории:
  - вход: путь `--root <dir>` (без необходимости `iris.json` и доступа к сети);
  - выход: валидный JSON `facts` (`stdout`) + SARIF-файл находок (или опциональный JSON-режим находок).
- Гарантировать детерминированную обработку ошибок и отсутствие зависаний на синтаксически битом коде (важно для учебных редакторов).

### 3.2. Спецификация отдельного контейнера/сервиса `iris-sandbox-worker`
Оформить документ/прототип (например, `docs/SANDBOX_WORKER_SPEC.md` + минимальный `Dockerfile`/контракт API):
- Изолированный HTTP/gRPC-сервис (отдельно от `server.ts` Feynaro):
  - `POST /analyze` (`{ language: "csharp" | "go" | "typescript", files: Record<string, string>, locale?: "ru" | "en" }`);
  - строгие лимиты: max размер payload, max количество файлов, max размер одного файла, жёсткий CPU/RAM limit на процесс и контейнер, жёсткий timeout (например, `5–10s`), `read_only` FS + ограниченный `tmpfs`, `cap_drop: [ALL]`, non-root, без доступа к сети и секретам Feynaro.
- Формат ответа **идентичен** `IrisWebAnalysisResult` из Фазы 1 (`findings`, `metrics`, `facts`).

### Критерии готовности Фазы 3
- [ ] Проверены и задокументированы headless CLI-вызовы `analyzers/csharp` и `analyzers/go` на синтаксически валидных и битых мини-проектах.
- [ ] Готова спецификация `iris-sandbox-worker` с единым форматом ответа `IrisWebAnalysisResult` и жёсткими security-ограничениями.

---

## Общий межпроектный контракт (с `Feynaro`)

```ts
export interface IrisWebFinding {
  ruleId: string;
  category:
    | "clean-code"
    | "design"
    | "maintainability"
    | "patterns"
    | "principles"
    | "algorithms"
    | "concurrency"
    | "security"
    | "architecture";
  severity: "info" | "warning" | "error";
  confidence: number; // 0..1
  filePath: string;
  line: number;
  column?: number;
  endLine?: number;
  message: string;
  explanation: string;
}

export interface IrisWebMetrics {
  totalFiles: number;
  totalLoc: number;
  maxCyclomaticComplexity: number;
  maxNestingDepth: number;
  cycleCount: number;
  moduleCount: number;
  couplingScore?: number;
}

export interface IrisWebAnalysisResult {
  language: "ts" | "js" | "csharp" | "go";
  findings: IrisWebFinding[];
  metrics: IrisWebMetrics;
  facts: AineFacts; // contracts/iris-facts.schema.json (schemaVersion: "1.0.0")
}

export interface CleanCodeChallenge {
  id: string;
  title: string;
  description: string;
  language: "ts" | "js" | "csharp" | "go";
  format: "single-file" | "multi-file";
  initialFiles: Record<string, string>;
  acceptanceCriteria: {
    forbiddenRuleIds?: string[];
    maxFindingsBySeverity?: { error?: number; warning?: number };
    maxCycles?: number;
    maxCyclomaticComplexity?: number;
    maxNestingDepth?: number;
  };
  hints: string[];
}

export interface CleanCodeEvaluationResult {
  passed: boolean;
  checks: Array<{
    id: string;
    label: string;
    passed: boolean;
    actual: string | number;
    expected: string | number;
  }>;
  remainingFindings: IrisWebFinding[];
}
```

---

## Команды проверки (Verification)

- Сборка и тесты `iris-web`: `cd packages/iris-web && npm test && npm run build`
- Проверка отсутствия Node-встроенных модулей в браузерном бандле (в CI/test-скрипте)
- Конформанс и синхронизация правил: `cd sdk && npm test` / `cd conformance/runner && npm run all` (для Фаз 2–3)
