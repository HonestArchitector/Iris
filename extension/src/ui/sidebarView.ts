import { randomBytes } from "node:crypto";
import path from "node:path";
import * as vscode from "vscode";
import type { RunDelta } from "../core/cache";
import type { DetectedPack } from "../core/bundle";
import type { Locale, Translate } from "../core/l10n";
import { paradigmName } from "../core/l10n";
import type { AnalysisRun, Finding } from "../core/model";
import { confidenceText, fileContext, formatMetrics } from "../core/views";
import { changes as gitChanges } from "../ai/core/git";
import { aiButtonVisibility } from "./aiAvailability";

const ordinal = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export interface SidebarFindingItem {
  root: string;
  language: string;
  file: string;
  shortFile: string;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
  ruleId: string;
  ruleTitle: string;
  category: string;
  level: Finding["level"];
  severity: string;
  confidence: Finding["confidence"];
  confidenceLabel: string;
  message: string;
  explanation: string;
  module: string;
  inGitChanges: boolean;
}

export interface SidebarFileInfo {
  file: string;
  name: string;
  language: string;
  root: string;
  module?: string;
  moduleName?: string;
  moduleMetrics?: string;
  loc: number;
  types: number;
  functions: number;
  inCycle: boolean;
  findings: SidebarFindingItem[];
}

export interface SidebarOnboarding {
  packs: DetectedPack[];
}

export interface SidebarPayload {
  analyzed: boolean;
  stale: boolean;
  hasScore: boolean;
  gitAvailable: boolean;
  paradigms?: string[];
  onboarding?: SidebarOnboarding;
  delta?: { added: number; resolved: number };
  currentFile?: SidebarFileInfo;
  findings: SidebarFindingItem[];
  strings: Record<string, string>;
}

export interface SidebarCallbacks {
  onAnalyze(): void;
  onAnalyzeChanged(): void;
  onShowGraph(): void;
  onShowTutorial(): void;
  onRevealInGraph(target: { language: string; root: string; module: string }): void;
  onOpenScore(target: { language: string; root: string; module: string }): void;
  onCopyAiFinding(item: SidebarFindingItem): void;
  onAskAiFinding(item: SidebarFindingItem): void;
  onInstallPack(packId: string): void;
}

function shortPath(file: string): string {
  const parts = file.split("/");
  return parts.length > 2 ? `…/${parts.slice(-2).join("/")}` : file;
}

function toItem(run: AnalysisRun, f: Finding, t: Translate, changedFiles?: Set<string>): SidebarFindingItem {
  return {
    root: run.root,
    language: run.language,
    file: f.file,
    shortFile: shortPath(f.file),
    startLine: f.startLine,
    startColumn: f.startColumn,
    endLine: f.endLine,
    endColumn: f.endColumn,
    ruleId: f.ruleId,
    ruleTitle: f.ruleTitle,
    category: f.category,
    level: f.level,
    severity: f.severity,
    confidence: f.confidence,
    confidenceLabel: confidenceText(f.confidence, t),
    message: f.message,
    explanation: f.explanation,
    module: f.module,
    inGitChanges: changedFiles?.has(f.file) ?? false,
  };
}

function collectGitChangedFiles(runs: AnalysisRun[]): { available: boolean; byRoot: Map<string, Set<string>> } {
  const byRoot = new Map<string, Set<string>>();
  let available = false;
  const base = vscode.workspace.getConfiguration("iris").get<string>("ai.base", "").trim() || undefined;
  const seen = new Set<string>();
  for (const run of runs) {
    if (seen.has(run.root)) continue;
    seen.add(run.root);
    try {
      const diff = gitChanges(run.root, base);
      available = true;
      byRoot.set(run.root, new Set(diff.files.map((f) => f.file)));
    } catch {
      // Not a git repository or git is unavailable: hide the Git filter gracefully.
    }
  }
  return { available, byRoot };
}

function sidebarHtml(nonce: string, scriptUri: string, tokensUri: string, cspSource: string, locale: Locale): string {
  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<link rel="stylesheet" href="${tokensUri}">
<style nonce="${nonce}">
  :root {
    --iris-warn: var(--iris-layer-infra-stroke);
    --iris-info: var(--iris-layer-application-stroke);
    --iris-ok: var(--iris-layer-domain-stroke);
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    color: var(--iris-text);
    background: transparent;
    font-family: var(--iris-font-sans);
    font-size: var(--vscode-font-size, 13px);
    line-height: 1.45;
    -webkit-font-smoothing: antialiased;
  }
  #app { padding: 8px 10px 24px; display: flex; flex-direction: column; gap: 8px; }
  .ui-icon { width: 13px; height: 13px; flex-shrink: 0; display: inline-block; vertical-align: -2px; }
  .empty-card { padding: 6px 2px 10px; border-bottom: 1px solid var(--iris-border); display: flex; flex-direction: column; gap: 10px; }
  .empty-card p { margin: 0; color: var(--iris-muted); font-size: 12px; }
  .empty-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
  .pack-section { display: flex; flex-direction: column; gap: 6px; padding-top: 8px; border-top: 1px solid var(--iris-border); }
  .pack-title { font-size: 11px; font-weight: 600; color: var(--iris-text); }
  .pack-list { display: flex; flex-direction: column; gap: 4px; }
  .pack-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 24px; padding: 3px 0; border-bottom: 1px solid var(--iris-border); }
  .pack-row:last-child { border-bottom: 0; }
  .pack-langs { font-weight: 500; font-size: 11.5px; word-break: break-word; }
  .pack-ready { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; font-weight: 600; color: var(--iris-ok); flex-shrink: 0; }
  .btn-xs { height: 22px; padding: 0 7px; font-size: 11px; border-radius: var(--iris-radius-xs); flex-shrink: 0; }
  .btn {
    border: 1px solid transparent;
    border-radius: var(--iris-radius-sm);
    height: 26px;
    padding: 0 10px;
    font-family: var(--iris-font-sans);
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
  }
  .btn-primary { color: var(--iris-btn-fg); background: var(--iris-btn-bg); border-color: var(--iris-btn-bg); }
  .btn-primary:hover { background: var(--iris-btn-hover); }
  .btn-secondary { color: var(--iris-btn-sec-fg); background: var(--iris-btn-sec-bg); border-color: var(--iris-border); height: 24px; padding: 0 8px; font-size: 11.5px; }
  .btn-secondary:hover { border-color: var(--iris-focus); background: var(--iris-surface-alt); }
  /* Flat docked current-file section (no nested boxes-in-boxes). */
  .file-card { padding: 2px 0 10px; border-bottom: 1px solid var(--iris-border); display: flex; flex-direction: column; gap: 7px; }
  .file-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 6px; }
  .file-name { font-weight: 600; font-size: 12.5px; word-break: break-word; font-family: var(--iris-font-mono); }
  .file-sub { font-size: 11px; color: var(--iris-muted); word-break: break-word; margin-top: 1px; }
  .lang-badge {
    flex-shrink: 0;
    font-size: 10px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    padding: 1px 6px;
    border-radius: var(--iris-radius-xs);
    background: var(--iris-surface-alt);
    border: 1px solid var(--iris-border);
    color: var(--iris-text);
  }
  .paradigm-bar { font-size: 11px; color: var(--iris-muted); padding: 0 1px; }
  .cycle-banner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 4px 8px;
    border-radius: var(--iris-radius-sm);
    font-size: 11.5px;
    font-weight: 500;
    background: var(--iris-surface-alt);
    color: var(--iris-danger);
    border: 1px solid var(--iris-danger);
    cursor: pointer;
    transition: background-color 0.14s ease;
  }
  .cycle-banner:hover { background: var(--iris-bg); }
  .cycle-banner-left { display: inline-flex; align-items: center; gap: 5px; }
  .stats { display: grid; grid-template-columns: repeat(3, 1fr); border-top: 1px solid var(--iris-border); border-bottom: 1px solid var(--iris-border); }
  .stat { padding: 4px 4px; text-align: center; border-right: 1px solid var(--iris-border); }
  .stat:last-child { border-right: 0; }
  .stat-val { font-size: 13px; font-weight: 700; font-variant-numeric: tabular-nums; line-height: 1.2; font-family: var(--iris-font-mono); }
  .stat-lbl { font-size: 10px; color: var(--iris-muted); }
  .actions { display: flex; flex-wrap: wrap; gap: 6px; }
  .stale-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 6px 8px;
    padding: 6px 8px;
    border-radius: var(--iris-radius-sm);
    font-size: 11.5px;
    background: var(--iris-surface-alt);
    border: 1px solid var(--iris-warn);
  }
  .tabs { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; padding: 0; border: 0; border-bottom: 1px solid var(--iris-border); background: transparent; }
  .tab {
    border: 0;
    border-bottom: 2px solid transparent;
    border-radius: 0;
    height: 26px;
    padding: 0 4px;
    font-family: var(--iris-font-sans);
    font-size: 11.5px;
    font-weight: 500;
    cursor: pointer;
    background: transparent;
    color: var(--iris-muted);
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    margin-bottom: -1px;
    transition: border-color 0.14s ease, color 0.14s ease;
  }
  .tab:hover { color: var(--iris-text); background: transparent; }
  .tab.active { background: transparent; color: var(--iris-text-strong, var(--iris-text)); border-bottom-color: var(--iris-accent); font-weight: 600; }
  .tab-count { font-size: 10px; font-family: var(--iris-font-mono); font-variant-numeric: tabular-nums; padding: 0 5px; border-radius: 999px; background: color-mix(in srgb, currentColor 16%, transparent); }
  .delta-bar { display: flex; align-items: center; gap: 8px; font-size: 11px; font-variant-numeric: tabular-nums; color: var(--iris-muted); padding: 0 2px; font-family: var(--iris-font-mono); }
  .delta-add { color: var(--iris-danger); font-weight: 600; }
  .delta-fix { color: var(--iris-ok); font-weight: 600; }
  .controls { display: flex; flex-direction: column; gap: 6px; }
  .search-row { display: flex; align-items: center; gap: 5px; }
  .search {
    flex: 1 1 auto;
    min-width: 0;
    height: 26px;
    padding: 0 8px;
    border-radius: var(--iris-radius-sm);
    font-family: var(--iris-font-sans);
    font-size: 12px;
    color: var(--iris-input-fg);
    background: var(--iris-input-bg);
    border: 1px solid var(--iris-input-border);
    transition: border-color 0.14s ease;
  }
  .search:focus { border-color: var(--iris-focus); }
  .filter-toggle { flex-shrink: 0; height: 26px; padding: 0 8px; font-size: 11.5px; }
  .filter-toggle.has-active { border-color: var(--iris-focus); color: var(--iris-text); }
  .filter-panel {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 7px 8px;
    border-radius: var(--iris-radius-sm);
    background: var(--iris-bg);
    border: 1px solid var(--iris-border);
  }
  .filter-row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
  .pill {
    border: 1px solid var(--iris-border);
    border-radius: var(--iris-radius-xs);
    height: 22px;
    padding: 0 7px;
    font-family: var(--iris-font-sans);
    font-size: 11px;
    background: transparent;
    color: var(--iris-muted);
    cursor: pointer;
    transition: border-color 0.14s ease, background-color 0.14s ease, color 0.14s ease;
  }
  .pill:hover { color: var(--iris-text); background: var(--iris-surface-alt); }
  .pill.active { background: var(--iris-surface-alt); border-color: var(--iris-focus); color: var(--iris-text); font-weight: 600; }
  .group-select {
    height: 22px;
    font-family: var(--iris-font-sans);
    font-size: 11px;
    padding: 0 6px;
    border-radius: var(--iris-radius-xs);
    color: var(--iris-dropdown-fg);
    background: var(--iris-dropdown-bg);
    border: 1px solid var(--iris-dropdown-border);
  }
  .list { display: flex; flex-direction: column; }
  .group-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    min-height: 24px;
    padding: 3px 2px;
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--iris-muted);
    cursor: pointer;
    user-select: none;
    border-bottom: 1px solid var(--iris-border);
  }
  .group-head:hover { color: var(--iris-text); }
  .group-head-left { display: inline-flex; align-items: center; gap: 4px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .group-items { display: flex; flex-direction: column; }
  /* Flat finding row separated by 1px hairline divider (native VS Code list feel). */
  .finding {
    position: relative;
    background: transparent;
    border-bottom: 1px solid var(--iris-border);
    padding: 7px 4px;
    cursor: pointer;
    display: flex;
    flex-direction: column;
    gap: 4px;
    transition: background-color 0.12s ease;
  }
  .finding:hover { background: var(--iris-surface-alt); }
  .dot-error { background: var(--iris-danger); }
  .dot-warning { background: var(--iris-warn); }
  .dot-note { background: var(--iris-info); }
  .finding-top { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
  .rule-id { font-family: var(--iris-font-mono); font-size: 10px; font-weight: 600; padding: 1px 5px; border-radius: var(--iris-radius-xs); background: var(--iris-surface-alt); border: 1px solid var(--iris-border); }
  .rule-title { font-size: 11px; color: var(--iris-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; min-width: 0; }
  .conf { font-size: 10px; color: var(--iris-muted); }
  .finding-msg { font-size: 12px; color: var(--iris-text); word-break: break-word; }
  .finding-exp { font-size: 11px; color: var(--iris-muted); border-top: 1px solid var(--iris-border); padding-top: 4px; margin-top: 2px; word-break: break-word; }
  .finding-foot { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 11px; color: var(--iris-muted); }
  .finding-loc { font-family: var(--iris-font-mono); font-size: 10.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .foot-actions { display: inline-flex; align-items: center; gap: 8px; flex-shrink: 0; }
  .why-btn { border: 0; background: transparent; color: var(--iris-muted); font: inherit; font-size: 11px; padding: 0; cursor: pointer; flex-shrink: 0; }
  .why-btn:hover { color: var(--iris-accent); text-decoration: underline; }
  .why-btn:hover { text-decoration: underline; }
  .show-more { width: 100%; margin-top: 6px; }
  .muted { color: var(--iris-muted); font-size: 12px; text-align: center; padding: 14px 8px; }
</style>
</head>
<body>
<div id="app"></div>
<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}

export class SidebarViewProvider implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined;
  private payload: SidebarPayload | undefined;
  private gitByRoot = new Map<string, Set<string>>();

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly locale: Locale,
    private readonly callbacks: SidebarCallbacks,
  ) {}

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    const media = vscode.Uri.joinPath(this.extensionUri, "media");
    webviewView.webview.options = { enableScripts: true, localResourceRoots: [media] };
    const scriptUri = webviewView.webview.asWebviewUri(vscode.Uri.joinPath(media, "sidebar.js")).toString();
    const tokensUri = webviewView.webview.asWebviewUri(vscode.Uri.joinPath(media, "iris-vscode-tokens.css")).toString();
    webviewView.webview.html = sidebarHtml(randomBytes(16).toString("hex"), scriptUri, tokensUri, webviewView.webview.cspSource, this.locale);
    webviewView.webview.onDidReceiveMessage(async (msg: {
      type: string;
      root?: string;
      file?: string;
      startLine?: number;
      startColumn?: number;
      endLine?: number;
      endColumn?: number;
      language?: string;
      module?: string;
      finding?: SidebarFindingItem;
      packId?: string;
    }) => {
      if (msg.type === "ready") {
        this.push();
      } else if (msg.type === "analyze") {
        this.callbacks.onAnalyze();
      } else if (msg.type === "analyzeChanged") {
        this.callbacks.onAnalyzeChanged();
      } else if (msg.type === "showGraph") {
        this.callbacks.onShowGraph();
      } else if (msg.type === "showTutorial") {
        this.callbacks.onShowTutorial();
      } else if (msg.type === "revealInGraph" && msg.language && msg.root && msg.module) {
        this.callbacks.onRevealInGraph({ language: msg.language, root: msg.root, module: msg.module });
      } else if (msg.type === "openScore" && msg.language && msg.root && msg.module) {
        this.callbacks.onOpenScore({ language: msg.language, root: msg.root, module: msg.module });
      } else if (msg.type === "copyAi" && msg.finding) {
        this.callbacks.onCopyAiFinding(msg.finding);
      } else if (msg.type === "askAi" && msg.finding) {
        this.callbacks.onAskAiFinding(msg.finding);
      } else if (msg.type === "installPack" && msg.packId) {
        this.callbacks.onInstallPack(msg.packId);
      } else if (msg.type === "open" && msg.root && msg.file) {
        const uri = vscode.Uri.file(path.join(msg.root, msg.file));
        const doc = await vscode.workspace.openTextDocument(uri);
        const sLine = Math.min(Math.max((msg.startLine ?? 1) - 1, 0), Math.max(doc.lineCount - 1, 0));
        const eLine = Math.min(Math.max((msg.endLine ?? msg.startLine ?? 1) - 1, sLine), Math.max(doc.lineCount - 1, 0));
        const range = new vscode.Range(sLine, Math.max((msg.startColumn ?? 1) - 1, 0), eLine, doc.lineAt(eLine).text.length);
        const editor = await vscode.window.showTextDocument(doc, { selection: range, preview: true });
        editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
      }
    });
    webviewView.onDidDispose(() => (this.view = undefined));
    this.push();
  }

  private buildCurrentFile(runs: AnalysisRun[], activeFile: string | undefined, t: Translate): SidebarFileInfo | undefined {
    const ctx = activeFile && runs.length ? fileContext(runs, (root) => path.relative(root, activeFile)) : undefined;
    if (!ctx) return undefined;
    return {
      file: ctx.file,
      name: path.basename(ctx.file),
      language: ctx.run.language,
      root: ctx.run.root,
      module: ctx.module?.id,
      moduleName: ctx.module?.name,
      moduleMetrics: ctx.module ? formatMetrics(ctx.module.metrics, undefined, t) : undefined,
      loc: ctx.loc ?? 0,
      types: ctx.types,
      functions: ctx.functions,
      inCycle: ctx.inCycle,
      findings: ctx.findings.map((f) => toItem(ctx.run, f, t, this.gitByRoot.get(ctx.run.root))),
    };
  }

  /** Lightweight update on active editor switch: sends only currentFile without re-running git or resending all findings. */
  updateCurrentFile(runs: AnalysisRun[], activeFile: string | undefined, t: Translate): void {
    if (!this.payload) return;
    const currentFile = this.buildCurrentFile(runs, activeFile, t);
    this.payload = { ...this.payload, currentFile };
    if (this.view) {
      void this.view.webview.postMessage({ type: "sidebar:file", currentFile });
    }
  }

  update(
    runs: AnalysisRun[],
    activeFile: string | undefined,
    deltas: RunDelta[],
    stale: boolean,
    hasScore: boolean,
    t: Translate,
    onboarding?: SidebarOnboarding,
  ): void {
    const git = runs.length ? collectGitChangedFiles(runs) : { available: false, byRoot: new Map<string, Set<string>>() };
    this.gitByRoot = git.byRoot;
    const currentFile = this.buildCurrentFile(runs, activeFile, t);

    const allFindings = runs
      .flatMap((run) => run.findings.map((f) => toItem(run, f, t, git.byRoot.get(run.root))))
      .sort((a, b) => ordinal(a.file, b.file) || a.startLine - b.startLine || ordinal(a.ruleId, b.ruleId));

    const findingsDelta = deltas.reduce((sum, d) => sum + d.findingsDelta, 0);
    const added = findingsDelta > 0 ? findingsDelta : 0;
    const resolved = findingsDelta < 0 ? -findingsDelta : 0;

    const paradigmSet = new Set<string>();
    for (const run of runs) {
      for (const mod of run.facts.modules) {
        for (const p of mod.activeParadigms ?? []) paradigmSet.add(p);
      }
    }
    const paradigms = [...paradigmSet].sort(ordinal).map((p) => paradigmName(p, t));

    this.payload = {
      analyzed: runs.length > 0,
      stale,
      hasScore,
      gitAvailable: git.available,
      paradigms: paradigms.length ? paradigms : undefined,
      onboarding,
      delta: deltas.length ? { added, resolved } : undefined,
      currentFile,
      findings: allFindings,
      strings: {
        welcome: t("Iris runs nothing until you ask. Analyze the workspace to see metrics, findings and the dependency graph."),
        detectedLanguages: t("Detected in this workspace:"),
        packReady: t("Ready"),
        install: t("Install"),
        installPacksHint: t("Install a language pack above to analyze its files."),
        analyze: t("Analyze Workspace"),
        updateChanged: t("Update changed"),
        staleNotice: t("Files changed since last analysis"),
        openFileHint: t("Open a file from the analyzed workspace to see its metrics and findings."),
        inCycle: t("In a module cycle"),
        showOnGraph: t("Show on graph"),
        openScore: t("Structural Metrics"),
        graph: t("Graph"),
        loc: t("LOC"),
        types: t("Types"),
        functions: t("Functions"),
        tabFile: t("This file"),
        tabAll: t("All findings"),
        searchPlaceholder: t("Search findings, files, rules…"),
        filters: t("Filters"),
        filtersCount: t("Filters ({0})"),
        quickTour: t("Quick Tour"),
        all: t("All"),
        errors: t("Errors"),
        warnings: t("Warnings"),
        notes: t("Notes"),
        highMedConfidence: t("High + medium"),
        gitChangesOnly: t("Git changes"),
        showInfoPatterns: t("Info ({0})"),
        groupFile: t("By file"),
        groupModule: t("By module"),
        groupRule: t("By rule"),
        groupCategory: t("By category"),
        noFileFindings: t("No findings in this file."),
        noFindings: t("No findings match the filter."),
        why: t("Why?"),
        hideWhy: t("Hide"),
        copyAi: aiButtonVisibility().copyAi ? t("AI context") : "",
        askAi: aiButtonVisibility().askAi ? t("Ask AI") : "",
        copyAiTip: t("Copy compact structured context for any AI agent"),
        askAiTip: t("Open VS Code Chat with Iris AI assistant"),
        added: t("+{0} new"),
        resolved: t("−{0} resolved"),
        showMore: t("Show more ({0} remaining)"),
      },
    };
    this.push();
  }

  private push(): void {
    if (!this.view || !this.payload) return;
    void this.view.webview.postMessage({ type: "sidebar:data", data: this.payload });
  }
}
