import type { IrisFunctionFact } from "../domain/irisFacts.ts";

/** Flattened finding from SARIF 2.1.0 (`contracts/sarif-profile.md`) or `<lang>.findings.json`. */
export interface RichFinding {
  ruleId: string;
  ruleTitle: string;
  category: string;
  level: string;
  severity?: string;
  confidence: string;
  message: string;
  explanation: string;
  file: string;
  startLine: number;
  endLine: number;
  module: string;
  entity?: string;
  measured?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Flattens a SARIF 2.1.0 log (`contracts/sarif-profile.md`) into findings. */
export function flattenSarif(log: unknown): RichFinding[] {
  if (!isRecord(log) || !Array.isArray(log.runs)) return [];
  const findings: RichFinding[] = [];

  for (const run of log.runs) {
    if (!isRecord(run)) continue;
    const tool = isRecord(run.tool) ? run.tool : undefined;
    const driver = tool && isRecord(tool.driver) ? tool.driver : undefined;
    const rules = new Map<string, Record<string, unknown>>();
    if (driver && Array.isArray(driver.rules)) {
      for (const r of driver.rules) {
        if (isRecord(r) && typeof r.id === "string") {
          rules.set(r.id, r);
        }
      }
    }

    if (!Array.isArray(run.results)) continue;
    for (const result of run.results) {
      if (!isRecord(result) || typeof result.ruleId !== "string") continue;
      const ruleId = result.ruleId;
      const rule = rules.get(ruleId);
      const ruleProps = rule && isRecord(rule.properties) ? rule.properties : undefined;

      const locations = Array.isArray(result.locations) ? result.locations : undefined;
      const firstLoc = locations && isRecord(locations[0]) ? locations[0] : undefined;
      const physical = firstLoc && isRecord(firstLoc.physicalLocation) ? firstLoc.physicalLocation : undefined;
      const artifact = physical && isRecord(physical.artifactLocation) ? physical.artifactLocation : undefined;
      const region = physical && isRecord(physical.region) ? physical.region : undefined;
      const properties = isRecord(result.properties) ? result.properties : undefined;
      const messageObj = isRecord(result.message) ? result.message : undefined;

      const startLine = typeof region?.startLine === "number" ? region.startLine : 1;
      const endLine = typeof region?.endLine === "number" ? region.endLine : startLine;

      const finding: RichFinding = {
        ruleId,
        ruleTitle: typeof rule?.name === "string" ? rule.name : ruleId,
        category: typeof ruleProps?.category === "string" ? ruleProps.category : "Other",
        level: typeof result.level === "string" ? result.level : "warning",
        confidence: typeof properties?.confidence === "string" ? properties.confidence : "low",
        message: typeof messageObj?.text === "string" ? messageObj.text : "",
        explanation: typeof properties?.explanation === "string" ? properties.explanation : "",
        file: typeof artifact?.uri === "string" ? artifact.uri : "",
        startLine,
        endLine,
        module: typeof properties?.module === "string" ? properties.module : "",
      };

      if (typeof properties?.severity === "string") {
        finding.severity = properties.severity;
      }
      if (typeof properties?.entity === "string") {
        finding.entity = properties.entity;
      }
      if (properties && "measured" in properties && properties.measured !== undefined) {
        finding.measured = properties.measured;
      }

      findings.push(finding);
    }
  }

  return findings;
}

function metricValue(metrics: Record<string, number | null | undefined> | undefined, name: string): number {
  const v = metrics?.[name];
  return typeof v === "number" ? v : 0;
}

/**
 * Formats a function's static complexity estimate as text matching
 * `extension/src/ai/core/select.ts` (`spec/metrics.md`).
 */
export function formatTimeEstimate(metrics: Record<string, number | null | undefined> | undefined): string {
  if (!metrics) return "unknown";

  const extras: string[] = [];
  const spaceDegree = metrics.spaceDegree;
  if (typeof spaceDegree === "number" && spaceDegree >= 1) {
    extras.push(spaceDegree === 1 ? "space O(n)" : `space O(n^${spaceDegree})`);
  }
  const allocationDepth = metrics.allocationDepth;
  if (typeof allocationDepth === "number" && allocationDepth >= 1) {
    extras.push(`alloc depth ${allocationDepth}`);
  }

  let base: string | undefined;
  const timeExponential = metrics.timeExponential;
  if (typeof timeExponential === "number" && timeExponential >= 1) {
    base = "exponential";
  } else {
    const degree = metrics.timeDegree;
    const log = metrics.timeLogFactor;
    if (typeof degree === "number") {
      const parts = [
        degree === 0 ? "" : degree === 1 ? "n" : `n^${degree}`,
        !log ? "" : log === 1 ? "log n" : `log^${log} n`,
      ].filter(Boolean);
      base = `O(${parts.join(" ") || "1"})`;
    }
  }

  if (base && extras.length > 0) return `${base}, ${extras.join(", ")}`;
  if (base) return base;
  if (extras.length > 0) return extras.join(", ");
  return "unknown";
}

/**
 * True when static estimates suggest non-trivial cost or the function carries an `ALG*` finding.
 */
export function isHotspotFunction(fn: IrisFunctionFact, findingsForFn: readonly RichFinding[]): boolean {
  const m = fn.metrics;
  if (
    metricValue(m, "timeExponential") >= 1 ||
    metricValue(m, "timeDegree") >= 2 ||
    metricValue(m, "spaceDegree") >= 1 ||
    metricValue(m, "allocationDepth") >= 1
  ) {
    return true;
  }
  return findingsForFn.some((f) => f.ruleId.startsWith("ALG"));
}

/** Last line of a function: `endLine` when present, else derived from `metrics.lines`, else `startLine`. */
export function lastLineOfFunction(fn: IrisFunctionFact): number {
  return fn.location.endLine ?? (
    typeof fn.metrics?.lines === "number"
      ? fn.location.startLine + Math.max(1, Math.round(fn.metrics.lines)) - 1
      : fn.location.startLine
  );
}
