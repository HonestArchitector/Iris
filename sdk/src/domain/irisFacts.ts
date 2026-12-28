/**
 * Minimal typed view of Iris analyzer output (`contracts/facts.schema.json` 1.3.0).
 * Keeps the SDK decoupled from IDE/Score fields while preserving all structural facts.
 */

export interface IrisLocation {
  file: string;
  startLine: number;
  startColumn?: number;
  endLine?: number;
  endColumn?: number;
}

export interface IrisFileFact {
  path: string;
  loc: number;
  lines: number;
  module?: string;
  parsed?: boolean;
}

export interface IrisParadigmEvidence {
  paradigm: string;
  kind: string;
  count: number;
  description: string;
  examples?: string[];
}

export interface IrisSkippedRule {
  ruleId: string;
  module?: string;
  reason: string;
  message: string;
}

export interface IrisModuleFact {
  id: string;
  name: string;
  files: string[];
  loc: number;
  activeParadigms?: string[];
  paradigmEvidence?: IrisParadigmEvidence[];
  metrics?: {
    ca?: number | null;
    ce?: number | null;
    instability?: number | null;
    abstractness?: number | null;
    [key: string]: number | null | undefined;
  };
}

export interface IrisTypeFact {
  id: string;
  name: string;
  module: string;
  kind: string;
  isAbstract: boolean;
  location: IrisLocation;
  metrics?: Record<string, number | null | undefined>;
}

export interface IrisFunctionFact {
  id: string;
  name: string;
  module: string;
  type?: string;
  kind?: string;
  location: IrisLocation;
  metrics?: Record<string, number | null | undefined>;
}

export interface IrisDependencyFact {
  from: string;
  to: string;
  kind: "import" | "inheritance" | "call" | "type-ref" | string;
  phase: "runtime" | "type-only" | string;
  external?: boolean;
  stdlib?: boolean;
  count?: number;
  location?: IrisLocation;
}

export interface IrisFacts {
  schemaVersion: string;
  analyzer: {
    name: string;
    version: string;
    language: string;
    semantic?: boolean;
  };
  files: IrisFileFact[];
  modules: IrisModuleFact[];
  types: IrisTypeFact[];
  functions: IrisFunctionFact[];
  dependencies: IrisDependencyFact[];
  skippedRules?: IrisSkippedRule[];
  cycles?: { level: string; members?: string[]; nodes?: string[] }[];
}
