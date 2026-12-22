import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";

export const AINE_FACTS_SCHEMA_VERSION = "1.0.0" as const;

export type AineTypeKind = "struct" | "interface" | "class" | "record" | "func" | "type";

export interface AineModule {
  id: string;
  layer?: string;
  files?: number;
  loc?: number;
}

export interface AineEdge {
  from: string;
  to: string;
  kind?: string;
}

export interface AineType {
  id: string;
  name: string;
  kind?: AineTypeKind;
  moduleId: string;
}

export interface AineTypeEdge {
  from: string;
  to: string;
  kind?: string;
}

export interface AineResourceBinding {
  resourceId?: string;
  resourceName: string;
  moduleId: string;
  filePath?: string;
  symbol?: string;
  operation?: string;
}

/** Platform-independent architecture facts contract (`iris-facts.schema.json` 1.0.0). */
export interface AineFacts {
  schemaVersion: typeof AINE_FACTS_SCHEMA_VERSION;
  language?: string;
  modules: AineModule[];
  edges?: AineEdge[];
  types?: AineType[];
  typeEdges?: AineTypeEdge[];
  resourceBindings?: AineResourceBinding[];
}

/** Request payload for `POST /api/services/{serviceId}/snapshot`. */
export interface AineSnapshotEnvelope {
  version: string;
  language?: string;
  facts: AineFacts;
}

type ValidatorFn = (document: unknown) => string | undefined;

let cachedValidator: ValidatorFn | undefined;

function resolveSchemaPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "../../contracts/iris-facts.schema.json"),
    path.resolve(here, "../../../contracts/iris-facts.schema.json"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error(`iris-facts.schema.json not found in: ${candidates.join(", ")}`);
}

/** Validates any JSON value against `contracts/iris-facts.schema.json` (1.0.0). */
export function validateAineFacts(document: unknown): string | undefined {
  if (!cachedValidator) {
    const ajv = new Ajv2020({ allErrors: false, strict: false });
    const schema = JSON.parse(fs.readFileSync(resolveSchemaPath(), "utf8"));
    const validate = ajv.compile(schema);
    cachedValidator = (doc: unknown) =>
      validate(doc) ? undefined : `iris-facts: ${ajv.errorsText(validate.errors)}`;
  }
  return cachedValidator(document);
}
