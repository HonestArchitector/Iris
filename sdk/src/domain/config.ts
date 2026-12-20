import fs from "node:fs";
import path from "node:path";
import type { AtlasResourceBinding } from "./atlasFacts.ts";

export type LayerRules = Record<string, string>;

export interface ServiceConfig {
  /** Target service ID in All In Eye (AINE) (e.g. `svc:orders`). */
  id: string;
  /** Relative or absolute path to the service root directory. */
  root: string;
  /** Primary language override (e.g. `go`, `csharp`, `typescript`). */
  language?: string;
  /** Include types and typeEdges for Modules + Types drill-down (default: true). */
  includeTypes?: boolean;
  /** Glob/prefix rules mapping module paths to architectural layers. */
  layerRules?: LayerRules;
  /** Explicit resource bindings (merged with static scanner results). */
  resourceBindings?: AtlasResourceBinding[];
  /** Optional path to a Nomos workspace config (`iris.json`). */
  workspaceConfig?: string;
  /** Extra glob patterns to exclude from scanning. */
  exclude?: string[];
}

export interface NomosAineConfig {
  aineUrl?: string;
  /** @deprecated Use `aineUrl` instead. */
  atlasUrl?: string;
  workspace?: string;
  token?: string;
  serviceId?: string;
  root?: string;
  language?: string;
  includeTypes?: boolean;
  scanBindings?: boolean;
  layerRules?: LayerRules;
  resourceBindings?: AtlasResourceBinding[];
  workspaceConfig?: string;
  exclude?: string[];
  analyzersDir?: string;
  downloadPacks?: boolean;
  release?: string;
  cacheDir?: string;
  /** Multi-service monorepo manifest: each entry is analyzed and published independently. */
  services?: ServiceConfig[];
}

/** @deprecated Use `NomosAineConfig` instead. */
export type NomosAtlasConfig = NomosAineConfig;

export interface ResolvedServiceTarget {
  id: string;
  root: string;
  language?: string;
  includeTypes: boolean;
  scanBindings: boolean;
  layerRules: LayerRules;
  resourceBindings: AtlasResourceBinding[];
  workspaceConfig?: string;
  exclude: string[];
}

/**
 * Reads `nomos.aine.json` (falling back to legacy `nomos.atlas.json` if present)
 * and resolves relative paths against its directory.
 */
export function loadAineConfig(configPath?: string, cwd: string = process.cwd()): {
  config: NomosAineConfig;
  baseDir: string;
  filePath?: string;
  usedLegacyConfig?: boolean;
} {
  if (configPath) {
    const candidate = path.resolve(cwd, configPath);
    if (!fs.existsSync(candidate)) {
      throw new Error(`config file not found: ${configPath}`);
    }
    const raw = JSON.parse(fs.readFileSync(candidate, "utf8")) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error(`invalid config in ${candidate}: expected a JSON object`);
    }
    return {
      config: raw as NomosAineConfig,
      baseDir: path.dirname(candidate),
      filePath: candidate,
      usedLegacyConfig: false,
    };
  }

  const candidatePath = path.resolve(cwd, "iris.aine.json");
  const candidate = fs.existsSync(candidatePath) ? candidatePath : undefined;
  if (!candidate) {
    return { config: {}, baseDir: path.resolve(cwd) };
  }

  const raw = JSON.parse(fs.readFileSync(candidate, "utf8")) as unknown;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`invalid config in ${candidate}: expected a JSON object`);
  }

  return {
    config: raw as NomosAineConfig,
    baseDir: path.dirname(candidate),
    filePath: candidate,
    usedLegacyConfig: false,
  };
}

/** @deprecated Use `loadAineConfig` instead. */
export const loadAtlasConfig = loadAineConfig;

/**
 * Expands a single-service or monorepo config into concrete service targets.
 * CLI overrides take precedence over config file and environment variables.
 */
export function resolveServiceTargets(
  config: NomosAtlasConfig,
  baseDir: string,
  overrides: {
    root?: string;
    serviceId?: string;
    language?: string;
    includeTypes?: boolean;
    scanBindings?: boolean;
    workspaceConfig?: string;
  } = {},
  env: NodeJS.ProcessEnv = process.env,
): ResolvedServiceTarget[] {
  const defaultIncludeTypes = overrides.includeTypes ?? config.includeTypes ?? true;
  const defaultScanBindings = overrides.scanBindings ?? config.scanBindings ?? true;

  if (Array.isArray(config.services) && config.services.length > 0 && !overrides.root && !overrides.serviceId) {
    return config.services.map((svc) => ({
      id: svc.id,
      root: path.resolve(baseDir, svc.root),
      language: overrides.language ?? svc.language ?? config.language,
      includeTypes: svc.includeTypes ?? defaultIncludeTypes,
      scanBindings: defaultScanBindings,
      layerRules: { ...(config.layerRules ?? {}), ...(svc.layerRules ?? {}) },
      resourceBindings: [...(config.resourceBindings ?? []), ...(svc.resourceBindings ?? [])],
      workspaceConfig: svc.workspaceConfig
        ? path.resolve(baseDir, svc.workspaceConfig)
        : config.workspaceConfig
          ? path.resolve(baseDir, config.workspaceConfig)
          : undefined,
      exclude: [...(config.exclude ?? []), ...(svc.exclude ?? [])],
    }));
  }

  const resolvedRoot = path.resolve(
    overrides.root ? process.cwd() : baseDir,
    overrides.root ?? config.root ?? ".",
  );
  const serviceId =
    overrides.serviceId ??
    env.IRIS_SERVICE_ID ??
    env.IRIS_SERVICE_ID ??
    config.serviceId ??
    defaultServiceIdFromPath(resolvedRoot);

  return [
    {
      id: serviceId,
      root: resolvedRoot,
      language: overrides.language ?? config.language,
      includeTypes: defaultIncludeTypes,
      scanBindings: defaultScanBindings,
      layerRules: { ...(config.layerRules ?? {}) },
      resourceBindings: [...(config.resourceBindings ?? [])],
      workspaceConfig: overrides.workspaceConfig
        ? path.resolve(process.cwd(), overrides.workspaceConfig)
        : config.workspaceConfig
          ? path.resolve(baseDir, config.workspaceConfig)
          : undefined,
      exclude: [...(config.exclude ?? [])],
    },
  ];
}

function defaultServiceIdFromPath(rootDir: string): string {
  const base = path.basename(rootDir).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return `svc:${base || "service"}`;
}
