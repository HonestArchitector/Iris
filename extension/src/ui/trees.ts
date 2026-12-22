import * as vscode from "vscode";
import type { CatalogRule, Translate } from "../core/l10n";
import type { AnalysisRun, Finding } from "../core/model";

export interface ModuleRef { language: string; root: string; module: string }

/** What UI components need to speak the interface language (D-052). */
export interface TreeTexts {
  t: Translate;
  rules: Map<string, CatalogRule>;
  /** Titles of the practices of a rule that the folder of the run does not choose. */
  unchosen(run: AnalysisRun, ruleId: string): string[];
}

export function locationOf(finding: Finding): { range: vscode.Range } {
  return { range: new vscode.Range(finding.startLine - 1, finding.startColumn - 1, finding.endLine - 1, finding.endColumn - 1) };
}
