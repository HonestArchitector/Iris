import fs from "node:fs";
import path from "node:path";
import {
  BUILT_IN_IGNORED_DIRS,
  createProjectIgnoreMatcher,
  globToRegExp,
  type ProjectIgnoreMatcher,
} from "../adapters/ignore.ts";
import {
  defaultAnalyzerCacheDir,
  loadKnownPacks,
  NativeIrisAdapter,
} from "../adapters/nativeAdapter.ts";
import type { AdapterFailure, AdapterRun, LanguageAdapter, SkippedLanguage } from "../adapters/types.ts";
import {
  analyzeWorkspace,
  buildCompleteness,
  type AnalyzeServiceOptions,
  type WorkspaceLanguageRun,
} from "../index.ts";
import { readGitRevision, type GitRevisionInfo } from "./git.ts";
import type { WorkspaceMcpSnapshot } from "./server.ts";

export type RefreshPolicy = "lazy" | "eager" | "manual";

export interface FreshnessInfo {
  analyzedAt: string;
  stale: boolean;
  staleLanguages: string[];
  incremental: boolean;
  git: GitRevisionInfo | null;
}

export interface LiveWorkspaceOptions {
  root: string;
  analyzeOptions?: Omit<AnalyzeServiceOptions, "root" | "languages" | "changedFiles" | "changedFilesByLanguage">;
  refreshPolicy?: RefreshPolicy;
  debounceMs?: number;
  incrementalCacheDir?: string;
  watch?: boolean;
  adapter?: LanguageAdapter;
  readGit?: (root: string) => Promise<GitRevisionInfo | null>;
  onSnapshotUpdated?: (snapshot: WorkspaceMcpSnapshot) => void;
  onWarning?: (message: string) => void;
}

const CONFIG_TRIGGER_FILES = new Set(["iris.json", "iris.aine.json"]);

function ordinal(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeRelative(filePath: string): string {
  return filePath.replaceAll("\\", "/").replace(/^\.\//, "");
}

/**
 * Manages a live multi-language workspace for standalone `iris mcp` (D-084):
 * - watches source changes with debounce coalescing
 * - maps edited files to affected languages without hardcoding language logic
 * - performs single-flight per-language incremental refreshes using `--cache` / `--changed`
 * - tracks explicit `freshness` and Git revision metadata
 */
export class LiveWorkspaceManager {
  private readonly root: string;
  private readonly analyzeOptions: Omit<AnalyzeServiceOptions, "root" | "languages" | "changedFiles" | "changedFilesByLanguage">;
  private readonly refreshPolicy: RefreshPolicy;
  private readonly debounceMs: number;
  private readonly incrementalCacheDir: string;
  private readonly watchEnabled: boolean;
  private readonly adapters: LanguageAdapter[];
  private readonly nativeAdapter?: NativeIrisAdapter;
  private readonly readGit: (root: string) => Promise<GitRevisionInfo | null>;
  private readonly onSnapshotUpdated?: (snapshot: WorkspaceMcpSnapshot) => void;
  private readonly onWarning: (message: string) => void;
  private ignoreMatcher: ProjectIgnoreMatcher;
  private readonly packGlobsByLanguage: Map<string, RegExp[]>;

  private watcher: fs.FSWatcher | undefined;
  private debounceTimer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;

  private currentSnapshot: WorkspaceMcpSnapshot | undefined;
  private currentRuns: WorkspaceLanguageRun[] = [];
  private currentSkipped: SkippedLanguage[] = [];
  private currentFailures: AdapterFailure[] = [];
  private currentFreshness: FreshnessInfo | undefined;

  private dirtyAll = false;
  private readonly dirtyByLanguage = new Map<string, Set<string>>();
  private inFlight: Promise<WorkspaceMcpSnapshot> | undefined;
  private inFlightIsFull = false;

  constructor(options: LiveWorkspaceOptions) {
    this.root = path.resolve(options.root);
    this.analyzeOptions = options.analyzeOptions ?? {};
    this.refreshPolicy = options.refreshPolicy ?? "lazy";
    this.debounceMs = Math.max(0, options.debounceMs ?? 400);
    this.incrementalCacheDir = options.incrementalCacheDir
      ?? this.analyzeOptions.incrementalCacheDir
      ?? defaultAnalyzerCacheDir(this.root, this.analyzeOptions.cacheDir);
    this.watchEnabled = options.watch ?? (this.refreshPolicy !== "manual");
    this.readGit = options.readGit ?? readGitRevision;
    this.onSnapshotUpdated = options.onSnapshotUpdated;
    this.onWarning = options.onWarning ?? ((msg) => console.error(`warning: ${msg}`));
    this.ignoreMatcher = createProjectIgnoreMatcher(this.root, this.analyzeOptions.exclude ?? []);

    if (options.adapter) {
      this.adapters = [options.adapter];
      if (options.adapter instanceof NativeIrisAdapter) this.nativeAdapter = options.adapter;
    } else if (this.analyzeOptions.adapters && this.analyzeOptions.adapters.length > 0) {
      this.adapters = [...this.analyzeOptions.adapters];
      const native = this.adapters.find((a) => a instanceof NativeIrisAdapter);
      if (native instanceof NativeIrisAdapter) this.nativeAdapter = native;
    } else {
      const native = new NativeIrisAdapter();
      this.nativeAdapter = native;
      this.adapters = [native];
    }

    this.packGlobsByLanguage = new Map();
    for (const pack of loadKnownPacks()) {
      for (const a of pack.analyzers) {
        const list = this.packGlobsByLanguage.get(a.language) ?? [];
        for (const pattern of a.files) list.push(globToRegExp(pattern));
        this.packGlobsByLanguage.set(a.language, list);
      }
    }
  }

  get policy(): RefreshPolicy {
    return this.refreshPolicy;
  }

  get isWatching(): boolean {
    return this.watchEnabled;
  }

  get cacheDir(): string {
    return this.incrementalCacheDir;
  }

  start(): void {
    if (this.closed || !this.watchEnabled || this.watcher) return;
    if (!fs.existsSync(this.root)) return;
    try {
      this.watcher = fs.watch(this.root, { recursive: true }, (_eventType, filename) => {
        if (!filename) return;
        this.notifyFileChange(String(filename));
      });
      this.watcher.on("error", (err) => {
        this.onWarning(`file watcher error: ${err instanceof Error ? err.message : String(err)}`);
      });
    } catch (err) {
      this.onWarning(`file watcher unavailable (${err instanceof Error ? err.message : String(err)}); falling back to manual/on-demand refresh`);
    }
  }

  close(): void {
    this.closed = true;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = undefined;
    }
    if (this.watcher) {
      try {
        this.watcher.close();
      } catch {
        // ignore close errors
      }
      this.watcher = undefined;
    }
  }

  private knownLanguages(): string[] {
    const langs = new Set<string>();
    for (const r of this.currentRuns) langs.add(r.language);
    for (const s of this.currentSkipped) langs.add(s.language);
    for (const f of this.currentFailures) if (f.language !== "*") langs.add(f.language);
    if (this.analyzeOptions.language) langs.add(this.analyzeOptions.language);
    return [...langs].sort(ordinal);
  }

  private matchLanguagesForFile(relPath: string): string[] {
    const matched = new Set<string>();
    const wantedLang = this.analyzeOptions.language;

    // 1. Exact path match against previously analyzed rawFacts.files
    for (const run of this.currentRuns) {
      if (wantedLang && run.language !== wantedLang) continue;
      if (run.rawFacts.files?.some((f) => normalizeRelative(f.path) === relPath)) {
        matched.add(run.language);
      }
    }

    // 2. Match against cached manifest.files globs (for analyzers with custom globs)
    if (this.nativeAdapter) {
      for (const lang of this.knownLanguages()) {
        if (wantedLang && lang !== wantedLang) continue;
        const manifestGlobs = this.nativeAdapter.getCachedManifestFiles(lang);
        if (manifestGlobs?.some((g) => globToRegExp(g).test(relPath))) {
          matched.add(lang);
        }
      }
    }

    // 3. Match against known language pack globs (picks up newly created files too)
    for (const [lang, regexes] of this.packGlobsByLanguage) {
      if (wantedLang && lang !== wantedLang) continue;
      if (regexes.some((r) => r.test(relPath))) {
        matched.add(lang);
      }
    }

    return [...matched].sort(ordinal);
  }

  /** Records a workspace file change, updates live staleness, and debounces eager refreshes. */
  notifyFileChange(filePath: string): boolean {
    if (this.closed) return false;
    const rel = path.isAbsolute(filePath)
      ? normalizeRelative(path.relative(this.root, filePath))
      : normalizeRelative(filePath);
    if (!rel || rel === ".." || rel.startsWith("../") || path.isAbsolute(rel)) return false;

    const parts = rel.split("/");
    const baseName = parts[parts.length - 1];
    if (baseName === ".gitignore" || baseName === ".gitmodules") {
      if (parts.slice(0, -1).some((seg) => BUILT_IN_IGNORED_DIRS.has(seg))) return false;
      this.ignoreMatcher = createProjectIgnoreMatcher(this.root, this.analyzeOptions.exclude ?? []);
      return false;
    }

    for (let i = 0; i < parts.length - 1; i++) {
      if (BUILT_IN_IGNORED_DIRS.has(parts[i])) return false;
      const dirRel = parts.slice(0, i + 1).join("/");
      this.ignoreMatcher.loadDirGitignore(path.join(this.root, dirRel), dirRel);
    }
    if (this.ignoreMatcher.isIgnored(rel, false)) return false;

    const isConfig = CONFIG_TRIGGER_FILES.has(rel);
    if (isConfig) {
      this.dirtyAll = true;
      this.nativeAdapter?.clearManifestCache();
    } else {
      const langs = this.matchLanguagesForFile(rel);
      if (langs.length === 0) return false;
      for (const lang of langs) {
        let set = this.dirtyByLanguage.get(lang);
        if (!set) {
          set = new Set<string>();
          this.dirtyByLanguage.set(lang, set);
        }
        set.add(rel);
      }
    }

    this.scheduleDebounce();
    return true;
  }

  private scheduleDebounce(): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = undefined;
      if (this.closed) return;
      if (this.refreshPolicy === "eager" && this.isStale()) {
        void this.getSnapshot(false).catch((err) => {
          this.onWarning(`background refresh failed: ${err instanceof Error ? err.message : String(err)}`);
        });
      }
    }, this.debounceMs);
  }

  isStale(): boolean {
    return this.dirtyAll || this.dirtyByLanguage.size > 0;
  }

  private currentStaleLanguages(): string[] {
    if (this.dirtyAll) {
      const known = this.knownLanguages();
      return known.length > 0 ? known : [...this.dirtyByLanguage.keys()].sort(ordinal);
    }
    return [...this.dirtyByLanguage.keys()].sort(ordinal);
  }

  getCurrentSnapshot(): WorkspaceMcpSnapshot | undefined {
    return this.currentSnapshot;
  }

  getFreshness(): FreshnessInfo | undefined {
    if (!this.currentFreshness) return undefined;
    const staleLanguages = this.currentStaleLanguages();
    return {
      ...this.currentFreshness,
      stale: this.dirtyAll || staleLanguages.length > 0,
      staleLanguages,
    };
  }

  /**
   * Returns a workspace snapshot respecting single-flight locking, refresh policy,
   * and per-language incremental refresh (D-084).
   */
  async getSnapshot(forceFull: boolean = false): Promise<WorkspaceMcpSnapshot> {
    while (true) {
      if (this.inFlight) {
        const wasFull = this.inFlightIsFull;
        const snap = await this.inFlight;
        if (forceFull && !wasFull) continue;
        if (this.refreshPolicy === "lazy" && this.isStale() && !this.closed) continue;
        return snap;
      }

      if (!forceFull && this.currentSnapshot) {
        if (this.refreshPolicy === "manual" || !this.isStale()) {
          return {
            ...this.currentSnapshot,
            freshness: this.getFreshness() ?? this.currentSnapshot.freshness,
          };
        }
      }

      const promise = this.executeRefresh(forceFull);
      this.inFlight = promise;
      this.inFlightIsFull = forceFull || !this.currentSnapshot || this.dirtyAll;
      try {
        return await promise;
      } finally {
        if (this.inFlight === promise) {
          this.inFlight = undefined;
          this.inFlightIsFull = false;
        }
        if (!this.closed && this.refreshPolicy === "eager" && this.isStale() && !this.debounceTimer) {
          this.scheduleDebounce();
        }
      }
    }
  }

  private async executeRefresh(forceFull: boolean): Promise<WorkspaceMcpSnapshot> {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = undefined;
    }

    const hadSnapshot = this.currentSnapshot !== undefined;
    const snapDirtyAll = this.dirtyAll;
    const snapDirtyMap = new Map<string, string[]>();
    for (const [lang, files] of this.dirtyByLanguage) {
      snapDirtyMap.set(lang, [...files].sort(ordinal));
    }

    // Clear queued dirty state before awaiting so edits made during the run remain queued for the next cycle.
    this.dirtyAll = false;
    this.dirtyByLanguage.clear();

    const isIncremental = hadSnapshot && !forceFull && !snapDirtyAll && snapDirtyMap.size > 0;
    const affectedLanguages = isIncremental ? [...snapDirtyMap.keys()].sort(ordinal) : undefined;
    const changedFilesByLanguage: Record<string, string[]> | undefined = isIncremental
      ? Object.fromEntries(snapDirtyMap)
      : undefined;

    const result = await analyzeWorkspace({
      ...this.analyzeOptions,
      root: this.root,
      adapters: this.adapters,
      incrementalCacheDir: this.incrementalCacheDir,
      ...(affectedLanguages ? { languages: affectedLanguages } : {}),
      ...(changedFilesByLanguage ? { changedFilesByLanguage } : {}),
    });

    if (isIncremental && affectedLanguages) {
      const affectedSet = new Set(affectedLanguages);
      this.currentRuns = [
        ...this.currentRuns.filter((r) => !affectedSet.has(r.language)),
        ...result.runs,
      ].sort((a, b) => ordinal(a.language, b.language));
      this.currentSkipped = [
        ...this.currentSkipped.filter((s) => !affectedSet.has(s.language)),
        ...result.skipped,
      ].sort((a, b) => ordinal(a.language, b.language));
      this.currentFailures = [
        ...this.currentFailures.filter((f) => !affectedSet.has(f.language)),
        ...result.failures,
      ].sort((a, b) => ordinal(a.language, b.language));
    } else {
      this.currentRuns = [...result.runs].sort((a, b) => ordinal(a.language, b.language));
      this.currentSkipped = [...result.skipped].sort((a, b) => ordinal(a.language, b.language));
      this.currentFailures = [...result.failures].sort((a, b) => ordinal(a.language, b.language));
    }

    const mergedRawRuns: AdapterRun[] = this.currentRuns.map((r) => ({
      language: r.language,
      facts: r.rawFacts,
      partial: r.partial,
      ...(r.incremental ? { incremental: true } : {}),
    }));
    const completeness = buildCompleteness(mergedRawRuns, this.currentSkipped, this.currentFailures);
    const git = await this.readGit(this.root);
    const remainingStale = this.currentStaleLanguages();

    this.currentFreshness = {
      analyzedAt: new Date().toISOString(),
      stale: this.dirtyAll || remainingStale.length > 0,
      staleLanguages: remainingStale,
      incremental: isIncremental,
      git,
    };

    const snapshot: WorkspaceMcpSnapshot = {
      runs: this.currentRuns.map((r) => ({
        language: r.language,
        facts: r.facts,
        rawFacts: r.rawFacts,
        partial: r.partial,
      })),
      completeness,
      freshness: this.currentFreshness,
    };
    this.currentSnapshot = snapshot;
    this.onSnapshotUpdated?.(snapshot);
    return snapshot;
  }
}
