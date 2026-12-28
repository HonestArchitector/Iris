import type { IrisFacts } from "../domain/irisFacts.ts";

export interface AdapterOptions {
  root: string;
  /** Optional filter to run only a specific language (e.g. "go", "csharp"). */
  language?: string;
  /** Optional subset of languages to run (used for per-language incremental refresh). */
  languages?: string[];
  /** Optional path to a Iris workspace config (`iris.json`). */
  workspaceConfig?: string;
  /** Additional glob patterns to exclude from language detection. */
  exclude?: string[];
  /** Local directories containing `analyzers.json`, unpacked packs, or `.vsix` files. */
  analyzersDirs?: string[];
  /** Download missing language packs from GitHub Releases into cacheDir. */
  downloadPacks?: boolean;
  /** GitHub release tag (e.g. "v0.4.1" or "latest"). */
  release?: string;
  /** Cache directory for downloaded language packs. */
  cacheDir?: string;
  /** Base cache directory for analyzer incremental cache (`--cache`, D-071). */
  incrementalCacheDir?: string;
  /** Changed paths relative to `root` (POSIX `/`) passed via `--changed` when supported. */
  changedFiles?: readonly string[];
  /** Per-language changed paths relative to `root` (POSIX `/`) for incremental refresh. */
  changedFilesByLanguage?: Readonly<Record<string, readonly string[]>>;
  /** Maximum number of analyzers to run concurrently (default: 4). */
  maxConcurrency?: number;
  /** Per-analyzer timeout in seconds (default: 300). */
  timeoutSeconds?: number;
}

export interface AdapterRun {
  language: string;
  facts: IrisFacts;
  partial: boolean;
  /** True when `--cache` was passed to an analyzer declaring `capabilities.incremental: true`. */
  incremental?: boolean;
}

export interface SkippedLanguage {
  language: string;
  reason: string;
}

export interface AdapterFailure {
  language: string;
  message: string;
}

export interface AdapterResult {
  runs: AdapterRun[];
  skipped: SkippedLanguage[];
  failures: AdapterFailure[];
}

/**
 * Extension point for plugging in language analyzers (native Iris analyzers,
 * future Rust adapter, or custom static analyzers).
 */
export interface LanguageAdapter {
  readonly name: string;
  analyze(options: AdapterOptions): Promise<AdapterResult>;
}
