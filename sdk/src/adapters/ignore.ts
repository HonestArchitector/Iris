import fs from "node:fs";
import path from "node:path";
import type { IrisFacts } from "../domain/irisFacts.ts";

/**
 * Union of core ignored directories and default third-party exclude globs
 * from `extension/src/core/scope.ts`.
 */
export const BUILT_IN_IGNORED_DIRS: ReadonlySet<string> = new Set([
  ".git",
  ".hg",
  ".svn",
  ".iris",
  "node_modules",
  "dist",
  "out",
  "build",
  "target",
  "bin",
  "obj",
  "vendor",
  "third_party",
  "third-party",
  "externals",
  "submodules",
  "bower_components",
  ".venv",
  "venv",
  "__pycache__",
  "Pods",
  ".idea",
  ".vscode",
  "packages",
]);

export interface GitignoreRule {
  pattern: string;
  negated: boolean;
  directoryOnly: boolean;
  anchored: boolean;
  baseDir: string;
}

export interface ProjectIgnoreMatcher {
  isIgnored(relPath: string, isDir?: boolean): boolean;
  loadDirGitignore(dirAbs: string, dirRel: string): GitignoreRule[];
  canRecurseDir(dirRel: string, activeRules?: readonly GitignoreRule[]): boolean;
}

function ordinal(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizePath(value: string): string {
  return value.replaceAll("\\", "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

function normalizeDirPrefix(value: string): string {
  const norm = normalizePath(value).replace(/\/+$/, "");
  return norm === "." ? "" : norm;
}

export function globToRegExp(pattern: string): RegExp {
  const norm = pattern.replaceAll("\\", "/");
  let re = "^";
  for (let i = 0; i < norm.length; i++) {
    const ch = norm[i];
    if (ch === "*" && norm[i + 1] === "*") {
      if (norm[i + 2] === "/") {
        re += "(?:.*/)?";
        i += 2;
      } else {
        re += ".*";
        i += 1;
      }
    } else if (ch === "*") {
      re += "[^/]*";
    } else if (ch === "?") {
      re += "[^/]";
    } else if (".+^${}()|[]\\".includes(ch)) {
      re += "\\" + ch;
    } else {
      re += ch;
    }
  }
  return new RegExp(re + "$");
}

/** Parses `.gitmodules` and returns `path/**` globs for every declared git submodule. */
export function parseGitmodules(content: string): string[] {
  const globs: string[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    const match = /^path\s*=\s*(.+)$/i.exec(line);
    if (!match) continue;
    const p = normalizeDirPrefix(match[1].trim().replace(/^["']|["']$/g, ""));
    if (p) globs.push(`${p}/**`);
  }
  return [...new Set(globs)].sort(ordinal);
}

/** Parses `.gitignore` preserving rule order, `!` negations, anchors, and nested `baseDir`. */
export function parseGitignore(content: string, baseDir: string = ""): GitignoreRule[] {
  const normalizedBase = normalizeDirPrefix(baseDir);
  const rules: GitignoreRule[] = [];

  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith("#")) continue;

    let negated = false;
    let body = trimmed;
    if (body.startsWith("\\#") || body.startsWith("\\!")) {
      body = body.slice(1);
    } else if (body.startsWith("!")) {
      negated = true;
      body = body.slice(1).trim();
    }
    if (!body) continue;

    const directoryOnly = body.endsWith("/");
    if (directoryOnly) body = body.slice(0, -1);

    const anchored = body.startsWith("/");
    if (anchored) body = body.slice(1);

    body = body.replaceAll("\\", "/");
    if (!body) continue;

    rules.push({
      pattern: body,
      negated,
      directoryOnly,
      anchored,
      baseDir: normalizedBase,
    });
  }

  return rules;
}

function ruleToGlobs(rule: GitignoreRule, isDir: boolean): string[] {
  const hasSlash = rule.pattern.includes("/");
  const base = rule.anchored || hasSlash ? rule.pattern : `**/${rule.pattern}`;
  if (rule.directoryOnly) {
    return isDir ? [base, `${base}/**`] : [`${base}/**`];
  }
  return [base, `${base}/**`];
}

function localPathForRule(normPath: string, ruleBaseDir: string): string | undefined {
  if (!ruleBaseDir) return normPath;
  if (normPath === ruleBaseDir) return undefined;
  const prefix = `${ruleBaseDir}/`;
  if (!normPath.startsWith(prefix)) return undefined;
  return normPath.slice(prefix.length);
}

function matchesGitignoreRule(
  normPath: string,
  rule: GitignoreRule,
  isDir: boolean,
  getRegExp: (glob: string) => RegExp,
): boolean {
  const localPath = localPathForRule(normPath, rule.baseDir);
  if (localPath === undefined) return false;
  for (const glob of ruleToGlobs(rule, isDir)) {
    if (getRegExp(glob).test(localPath)) return true;
  }
  return false;
}

function createRegExpLookup(): (glob: string) => RegExp {
  const cache = new Map<string, RegExp>();
  return (glob: string) => {
    let re = cache.get(glob);
    if (!re) {
      re = globToRegExp(glob);
      cache.set(glob, re);
    }
    return re;
  };
}

/** Evaluates `.gitignore` rules in order (later `!` negations un-ignore earlier matches). */
export function isGitignoredPath(
  relPath: string,
  rules: readonly GitignoreRule[],
  isDir?: boolean,
): boolean {
  if (rules.length === 0) return false;
  const rawNorm = normalizePath(relPath);
  const inferredDir = isDir ?? rawNorm.endsWith("/");
  const norm = rawNorm.replace(/\/+$/, "");
  if (!norm) return false;

  const getRegExp = createRegExpLookup();
  let ignored = false;
  for (const rule of rules) {
    if (matchesGitignoreRule(norm, rule, inferredDir, getRegExp)) {
      ignored = !rule.negated;
    }
  }
  return ignored;
}

function hasBuiltInIgnoredSegment(normPath: string): boolean {
  const parts = normPath.split("/");
  for (const part of parts) {
    if (BUILT_IN_IGNORED_DIRS.has(part)) return true;
  }
  return false;
}

function canNegatedRuleMatchInsideDir(
  dirRel: string,
  rule: GitignoreRule,
  getRegExp: (glob: string) => RegExp,
): boolean {
  let localDir = dirRel;
  if (rule.baseDir) {
    if (rule.baseDir === dirRel || rule.baseDir.startsWith(`${dirRel}/`)) {
      return true;
    }
    if (!dirRel.startsWith(`${rule.baseDir}/`)) {
      return false;
    }
    localDir = dirRel.slice(rule.baseDir.length + 1);
  }

  // Unanchored patterns (e.g. `!important.ts`, `!keep/`) can match at any depth.
  if (!rule.anchored && !rule.pattern.includes("/")) {
    return true;
  }

  const dirParts = localDir.split("/").filter(Boolean);
  const patParts = rule.pattern.split("/").filter(Boolean);

  for (let i = 0; i < Math.min(dirParts.length, patParts.length); i++) {
    const patSeg = patParts[i];
    if (patSeg === "**") return true;
    if (!getRegExp(patSeg).test(dirParts[i])) return false;
  }

  return patParts.length >= dirParts.length;
}

function safeReadText(filePath: string): string | undefined {
  try {
    return fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Creates a project-wide ignore matcher backed by `BUILT_IN_IGNORED_DIRS`,
 * root `.gitmodules`, root and lazily-loaded nested `.gitignore` files, and
 * optional extra exclude globs.
 */
export function createProjectIgnoreMatcher(
  root: string,
  extraExclude: readonly string[] = [],
): ProjectIgnoreMatcher {
  const resolvedRoot = path.resolve(root);
  const getRegExp = createRegExpLookup();

  const gitmodulesText = safeReadText(path.join(resolvedRoot, ".gitmodules"));
  const submoduleRegexes = gitmodulesText ? parseGitmodules(gitmodulesText).map(globToRegExp) : [];
  const extraExcludeRegexes = extraExclude.map((g) => globToRegExp(normalizePath(g)));

  const rootGitignoreText = safeReadText(path.join(resolvedRoot, ".gitignore"));
  const rootRules = rootGitignoreText ? parseGitignore(rootGitignoreText, "") : [];
  const dirRules = new Map<string, GitignoreRule[]>([["", rootRules]]);

  const matchesStaticExclude = (norm: string, isDir: boolean): boolean => {
    for (const re of submoduleRegexes) {
      if (re.test(norm) || (isDir && re.test(`${norm}/`))) return true;
    }
    for (const re of extraExcludeRegexes) {
      if (re.test(norm) || (isDir && re.test(`${norm}/`))) return true;
    }
    return false;
  };

  const effectiveRulesFor = (norm: string): GitignoreRule[] => {
    const result: GitignoreRule[] = [...rootRules];
    if (dirRules.size <= 1) return result;
    const parts = norm.split("/");
    for (let i = 0; i < parts.length - 1; i++) {
      const prefix = parts.slice(0, i + 1).join("/");
      const nested = dirRules.get(prefix);
      if (nested && nested.length > 0) result.push(...nested);
    }
    return result;
  };

  const loadDirGitignore = (dirAbs: string, dirRel: string): GitignoreRule[] => {
    const normDir = normalizeDirPrefix(dirRel);
    const cached = dirRules.get(normDir);
    if (cached !== undefined) return cached;
    const text = safeReadText(path.join(dirAbs, ".gitignore"));
    const rules = text ? parseGitignore(text, normDir) : [];
    dirRules.set(normDir, rules);
    return rules;
  };

  const isIgnored = (relPath: string, isDir?: boolean): boolean => {
    const rawNorm = normalizePath(relPath);
    const inferredDir = isDir ?? rawNorm.endsWith("/");
    const norm = rawNorm.replace(/\/+$/, "");
    if (!norm) return false;
    if (hasBuiltInIgnoredSegment(norm)) return true;
    if (matchesStaticExclude(norm, inferredDir)) return true;

    const rules = effectiveRulesFor(norm);
    let ignored = false;
    for (const rule of rules) {
      if (matchesGitignoreRule(norm, rule, inferredDir, getRegExp)) {
        ignored = !rule.negated;
      }
    }
    return ignored;
  };

  const canRecurseDir = (dirRel: string, activeRules?: readonly GitignoreRule[]): boolean => {
    const norm = normalizeDirPrefix(dirRel);
    if (!norm) return true;
    if (hasBuiltInIgnoredSegment(norm)) return false;
    if (matchesStaticExclude(norm, true)) return false;

    const rules = activeRules ?? effectiveRulesFor(norm);
    let ignored = false;
    let lastIgnoreIdx = -1;
    for (let i = 0; i < rules.length; i++) {
      const rule = rules[i];
      if (matchesGitignoreRule(norm, rule, true, getRegExp)) {
        ignored = !rule.negated;
        if (ignored) lastIgnoreIdx = i;
      }
    }

    if (!ignored) return true;

    for (let i = lastIgnoreIdx + 1; i < rules.length; i++) {
      const rule = rules[i];
      if (rule.negated && canNegatedRuleMatchInsideDir(norm, rule, getRegExp)) {
        return true;
      }
    }
    return false;
  };

  return {
    isIgnored,
    loadDirGitignore,
    canRecurseDir,
  };
}

/**
 * Exports safe positive glob patterns for passing to analyzers via `analyzers[].exclude`.
 * Includes path-like `extraExclude` globs, `.gitmodules` entries, and safe positive rules
 * from the root `.gitignore` (when `!` negations are present, only positive rules appearing
 * after the last negation are exported).
 */
export function safeAnalyzerExcludeGlobs(
  root: string,
  extraExclude: readonly string[] = [],
): string[] {
  const resolvedRoot = path.resolve(root);
  const out = new Set<string>();

  for (const raw of extraExclude) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim().replaceAll("\\", "/");
    if (trimmed && (trimmed.includes("/") || trimmed.includes("*"))) {
      out.add(trimmed);
    }
  }

  const gitmodulesText = safeReadText(path.join(resolvedRoot, ".gitmodules"));
  if (gitmodulesText) {
    for (const g of parseGitmodules(gitmodulesText)) out.add(g);
  }

  const rootGitignoreText = safeReadText(path.join(resolvedRoot, ".gitignore"));
  if (rootGitignoreText) {
    const rules = parseGitignore(rootGitignoreText, "");
    const hasNegations = rules.some((r) => r.negated);
    if (!hasNegations) {
      for (const r of rules) {
        for (const g of ruleToGlobs(r, false)) out.add(g);
      }
    } else {
      let lastNegIdx = -1;
      for (let i = 0; i < rules.length; i++) {
        if (rules[i].negated) lastNegIdx = i;
      }
      for (let i = lastNegIdx + 1; i < rules.length; i++) {
        const r = rules[i];
        if (r.negated) continue;
        for (const g of ruleToGlobs(r, false)) out.add(g);
      }
    }
  }

  return [...out].sort(ordinal);
}

type RawCycle = { level?: string; members?: string[] };

/**
 * Filters `IrisFacts` against built-in ignored directories, `.gitmodules`, root and lazily-loaded
 * nested `.gitignore` rules (with full `!` negation semantics), and optional `extraExclude` globs.
 * Returns the original `facts` reference when no files or modules are excluded.
 */
export function filterIrisFactsByIgnore(
  facts: IrisFacts,
  root: string,
  extraExclude: readonly string[] = [],
): IrisFacts {
  const resolvedRoot = path.resolve(root);
  const matcher = createProjectIgnoreMatcher(resolvedRoot, extraExclude);
  const loadedDirs = new Set<string>();
  const ignoreCache = new Map<string, boolean>();

  const isFileIgnored = (relPath: string): boolean => {
    const norm = normalizePath(relPath).replace(/\/+$/, "");
    if (!norm) return false;
    const cached = ignoreCache.get(norm);
    if (cached !== undefined) return cached;

    const parts = norm.split("/");
    for (let i = 0; i < parts.length - 1; i++) {
      const prefix = parts.slice(0, i + 1).join("/");
      if (!loadedDirs.has(prefix)) {
        loadedDirs.add(prefix);
        matcher.loadDirGitignore(path.join(resolvedRoot, prefix), prefix);
      }
    }

    const ignored = matcher.isIgnored(norm, false);
    ignoreCache.set(norm, ignored);
    return ignored;
  };

  const rawFiles = Array.isArray(facts.files) ? facts.files : [];
  const rawModules = Array.isArray(facts.modules) ? facts.modules : [];
  const rawTypes = Array.isArray(facts.types) ? facts.types : [];
  const rawFunctions = Array.isArray(facts.functions) ? facts.functions : [];
  const rawDependencies = Array.isArray(facts.dependencies) ? facts.dependencies : [];

  const excludedFilesNorm = new Set<string>();
  for (const f of rawFiles) {
    if (f?.path && isFileIgnored(f.path)) {
      excludedFilesNorm.add(normalizePath(f.path).replace(/\/+$/, ""));
    }
  }
  for (const m of rawModules) {
    const modFiles = Array.isArray(m?.files) ? m.files : [];
    for (const fp of modFiles) {
      if (isFileIgnored(fp)) {
        excludedFilesNorm.add(normalizePath(fp).replace(/\/+$/, ""));
      }
    }
  }

  const isExcludedFile = (relPath: string): boolean =>
    excludedFilesNorm.has(normalizePath(relPath).replace(/\/+$/, ""));

  const excludedModuleIds = new Set<string>();
  const keptModules = [];
  for (const m of rawModules) {
    const origFiles = Array.isArray(m.files) ? m.files : [];
    const files = origFiles.filter((fp) => !isExcludedFile(fp));
    if (origFiles.length > 0 && files.length === 0) {
      excludedModuleIds.add(m.id);
      continue;
    }
    keptModules.push(files.length === origFiles.length ? m : { ...m, files });
  }

  if (excludedFilesNorm.size === 0 && excludedModuleIds.size === 0) {
    return facts;
  }

  const keptFiles = rawFiles.filter(
    (f) => !isExcludedFile(f.path) && !(f.module && excludedModuleIds.has(f.module)),
  );

  const excludedEntityIds = new Set<string>();
  const keptTypes = rawTypes.filter((t) => {
    const excluded =
      excludedModuleIds.has(t.module) ||
      (t.location?.file !== undefined && isExcludedFile(t.location.file));
    if (excluded) excludedEntityIds.add(t.id);
    return !excluded;
  });

  const keptFunctions = rawFunctions.filter((fn) => {
    const excluded =
      excludedModuleIds.has(fn.module) ||
      (fn.location?.file !== undefined && isExcludedFile(fn.location.file));
    if (excluded) excludedEntityIds.add(fn.id);
    return !excluded;
  });

  const isExcludedId = (id: string): boolean =>
    excludedModuleIds.has(id) || excludedEntityIds.has(id);

  const keptDependencies = rawDependencies.filter((dep) => {
    if (isExcludedId(dep.from) || isExcludedId(dep.to)) return false;
    if (dep.location?.file !== undefined && isExcludedFile(dep.location.file)) return false;
    return true;
  });

  const factsWithCycles = facts as IrisFacts & { cycles?: RawCycle[] };
  const rawCycles = Array.isArray(factsWithCycles.cycles) ? factsWithCycles.cycles : undefined;
  const keptCycles = rawCycles?.filter((c) => {
    const members = Array.isArray(c?.members) ? c.members : [];
    if (c?.level === "module") return members.every((id) => !excludedModuleIds.has(id));
    return members.every((id) => !isExcludedId(id));
  });

  const result: IrisFacts & { cycles?: RawCycle[] } = {
    ...facts,
    ...(Array.isArray(facts.files) ? { files: keptFiles } : {}),
    ...(Array.isArray(facts.modules) ? { modules: keptModules } : {}),
    ...(Array.isArray(facts.types) ? { types: keptTypes } : {}),
    ...(Array.isArray(facts.functions) ? { functions: keptFunctions } : {}),
    ...(Array.isArray(facts.dependencies) ? { dependencies: keptDependencies } : {}),
    ...(keptCycles !== undefined ? { cycles: keptCycles } : {}),
  };

  return result;
}
