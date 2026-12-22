// Interactive step-by-step tutorial page for Iris (pure HTML/CSS/JS without VS Code API).
import type { Locale, Translate } from "../core/l10n";

export interface TutorialStep {
  id: string;
  badge: string;
  title: string;
  lead: string;
  bullets: string[];
  tip: string;
  actionCommand?: string;
  actionLabel?: string;
  illustration: string;
}

export interface TutorialStrings {
  pageTitle: string;
  subtitle: string;
  stepOf: string;
  prev: string;
  next: string;
  finish: string;
  skip: string;
  steps: TutorialStep[];
}

function escape(text: string): string {
  return text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

const ILLUS_ANALYZE = `<svg viewBox="0 0 360 140" class="illus" aria-hidden="true">
  <rect x="16" y="20" width="110" height="100" rx="8" class="i-card"/>
  <text x="26" y="38" class="i-mono-lbl">workspace/</text>
  <text x="26" y="58" class="i-mono-sub">src/api</text>
  <text x="26" y="74" class="i-mono-sub">src/domain</text>
  <text x="26" y="90" class="i-mono-sub">src/infra</text>
  <rect x="26" y="100" width="56" height="12" rx="4" class="i-teal"/>
  <text x="54" y="109" text-anchor="middle" class="i-tiny">facts.json</text>
  <path d="M132 70 H164" class="i-arrow"/>
  <polygon points="170,70 162,65 162,75" class="i-arrow-head"/>
  <rect x="176" y="20" width="168" height="100" rx="8" class="i-card"/>
  <text x="188" y="38" class="i-mono-lbl">Iris Analysis</text>
  <rect x="188" y="48" width="144" height="18" rx="4" class="i-tile"/>
  <text x="196" y="60" class="i-mono-sub">modules · edges · cycles</text>
  <rect x="188" y="72" width="144" height="18" rx="4" class="i-tile"/>
  <text x="196" y="84" class="i-mono-sub">WMC · CBO · LCOM4 · MI</text>
  <rect x="188" y="96" width="144" height="16" rx="4" class="i-tile"/>
  <text x="196" y="107" class="i-mono-sub">heuristics + explanation</text>
</svg>`;

const ILLUS_ARCH = `<svg viewBox="0 0 360 140" class="illus" aria-hidden="true">
  <rect x="18" y="10" width="324" height="34" rx="8" class="i-zone-pres"/>
  <text x="28" y="22" class="i-zone-lbl i-pres-txt">Presentation</text>
  <rect x="116" y="17" width="66" height="18" rx="4" class="i-tile"/>
  <text x="149" y="29" text-anchor="middle" class="i-tiny">…/http</text>
  <rect x="190" y="17" width="66" height="18" rx="4" class="i-tile"/>
  <text x="223" y="29" text-anchor="middle" class="i-tiny">…/cli</text>
  <rect x="18" y="53" width="324" height="34" rx="8" class="i-zone-app"/>
  <text x="28" y="65" class="i-zone-lbl i-app-txt">Application</text>
  <rect x="116" y="60" width="76" height="18" rx="4" class="i-tile"/>
  <text x="154" y="72" text-anchor="middle" class="i-tiny">…/orders</text>
  <rect x="18" y="96" width="324" height="34" rx="8" class="i-zone-dom"/>
  <text x="28" y="108" class="i-zone-lbl i-dom-txt">Domain</text>
  <rect x="116" y="103" width="76" height="18" rx="4" class="i-tile"/>
  <text x="154" y="115" text-anchor="middle" class="i-tiny">…/model</text>
  <rect x="200" y="103" width="76" height="18" rx="4" class="i-tile"/>
  <text x="238" y="115" text-anchor="middle" class="i-tiny">…/rules</text>
  <path d="M276 112 H308 V26 H258" class="i-violation"/>
</svg>`;

const ILLUS_TYPES = `<svg viewBox="0 0 360 140" class="illus" aria-hidden="true">
  <rect x="16" y="12" width="156" height="52" rx="8" class="i-zone-pres"/>
  <text x="26" y="25" class="i-zone-lbl i-pres-txt">Entrypoints</text>
  <rect x="26" y="34" width="64" height="20" rx="4" class="i-tile"/>
  <text x="58" y="47" text-anchor="middle" class="i-tiny">Router</text>
  <rect x="98" y="34" width="64" height="20" rx="4" class="i-tile"/>
  <text x="130" y="47" text-anchor="middle" class="i-tiny">Handler</text>
  <rect x="188" y="12" width="156" height="52" rx="8" class="i-zone-app"/>
  <text x="198" y="25" class="i-zone-lbl i-app-txt">Contracts</text>
  <rect x="198" y="34" width="136" height="20" rx="4" class="i-tile"/>
  <text x="266" y="47" text-anchor="middle" class="i-tiny">OrderRepository</text>
  <rect x="16" y="76" width="156" height="52" rx="8" class="i-zone-dom"/>
  <text x="26" y="89" class="i-zone-lbl i-dom-txt">Core Logic</text>
  <rect x="26" y="98" width="136" height="20" rx="4" class="i-tile"/>
  <text x="94" y="111" text-anchor="middle" class="i-tiny">OrderService</text>
  <rect x="188" y="76" width="156" height="52" rx="8" class="i-zone-infra"/>
  <text x="198" y="89" class="i-zone-lbl i-infra-txt">Data &amp; Infra</text>
  <rect x="198" y="98" width="136" height="20" rx="4" class="i-tile"/>
  <text x="266" y="111" text-anchor="middle" class="i-tiny">OrderRecord</text>
  <path d="M162 44 H198" class="i-link"/>
  <path d="M162 108 H198" class="i-link"/>
</svg>`;

const ILLUS_SCORE = `<svg viewBox="0 0 360 140" class="illus" aria-hidden="true">
  <rect x="16" y="16" width="328" height="44" rx="8" class="i-card"/>
  <text x="28" y="34" class="i-mono-lbl">OrderService.checkout()</text>
  <text x="28" y="50" class="i-mono-sub">WMC 12 · CBO 4 · LCOM4 2 · CC 6</text>
  <rect x="16" y="70" width="102" height="54" rx="8" class="i-card"/>
  <text x="26" y="88" class="i-tiny">BLAST RADIUS</text>
  <text x="26" y="110" class="i-kpi">14%</text>
  <rect x="129" y="70" width="102" height="54" rx="8" class="i-card"/>
  <text x="139" y="88" class="i-tiny">CYCLES</text>
  <text x="139" y="110" class="i-kpi">0</text>
  <rect x="242" y="70" width="102" height="54" rx="8" class="i-card"/>
  <text x="252" y="88" class="i-tiny">DELTA</text>
  <text x="252" y="110" class="i-kpi-delta">−2</text>
</svg>`;

const ILLUS_SETTINGS = `<svg viewBox="0 0 360 140" class="illus" aria-hidden="true">
  <rect x="20" y="16" width="320" height="108" rx="8" class="i-card"/>
  <text x="34" y="38" class="i-mono-lbl">Iris: Settings</text>
  <line x1="20" y1="48" x2="340" y2="48" class="i-sep"/>
  <text x="34" y="68" class="i-mono-sub">CodeLens</text>
  <text x="326" y="68" text-anchor="end" class="i-mono-val">notable</text>
  <line x1="34" y1="78" x2="326" y2="78" class="i-sep"/>
  <text x="34" y="94" class="i-mono-sub">Diagnostics</text>
  <text x="326" y="94" text-anchor="end" class="i-mono-val">hint</text>
  <line x1="34" y1="104" x2="326" y2="104" class="i-sep"/>
  <text x="34" y="118" class="i-mono-sub">Architecture pattern</text>
  <text x="326" y="118" text-anchor="end" class="i-mono-val">auto</text>
</svg>`;

/** Builds localized tutorial content from the active translator. */
export function tutorialStrings(t: Translate): TutorialStrings {
  return {
    pageTitle: t("Iris: Quick Tour"),
    subtitle: t("Static architecture inspection by All In Eye: layers, dependencies, and explainable heuristics without verdicts."),
    stepOf: t("Step {0} of {1}"),
    prev: t("Back"),
    next: t("Next"),
    finish: t("Finish tour"),
    skip: t("Close"),
    steps: [
      {
        id: "analyze",
        badge: t("1 · Start"),
        title: t("Facts and heuristics, not verdicts"),
        lead: t("Iris inspects your project using native language analyzers and reports raw metrics alongside explainable heuristics — no pass/fail gates."),
        bullets: [
          t("Open the Iris sidebar to see detected languages and install any missing language packs in one click."),
          t("Run 'Analyze Workspace' once — results are cached and restored automatically on the next startup."),
          t("Use 'Analyze Changed Files' for fast incremental updates while editing."),
        ],
        tip: t("Tip: you do not need a config file — Iris discovers supported files automatically."),
        actionCommand: "iris.analyze",
        actionLabel: t("Analyze Workspace"),
        illustration: ILLUS_ANALYZE,
      },
      {
        id: "architecture",
        badge: t("2 · Modules"),
        title: t("Architecture View & Dependency Graph"),
        lead: t("By default, Iris opens the Architecture View — modules are grouped into colored layers with pattern deviations highlighted right away."),
        bullets: [
          t("Switch the architectural lens (Layered, Onion, Hexagonal, MVC, Microkernel, Pipeline) directly in the top bar."),
          t("Use the view dropdown to switch in one click between Architecture, Dependency Graph, and DSM Matrix."),
          t("In the Dependency Graph, layout direction and decluttering filters live neatly inside the Display menu."),
        ],
        tip: t("Tip: point at any module to reveal its links without cluttering the canvas."),
        actionCommand: "iris.showGraph",
        actionLabel: t("Open Architecture View"),
        illustration: ILLUS_ARCH,
      },
      {
        id: "types",
        badge: t("3 · Types"),
        title: t("Type Architecture & Navigation"),
        lead: t("Click into any module (or a link between two modules) to inspect its types organized into colored zones — with zero multi-edge spaghetti."),
        bullets: [
          t("Types are grouped by role (Entrypoints, Contracts, Core Logic, Data, Utilities, Neighboring Modules) or by file."),
          t("Switch the dropdown between Type Architecture, Type Graph, and UML Classes at any time."),
          t("Click '← Modules' in the top-left corner (or press Alt+←) to return to the module overview."),
        ],
        tip: t("Tip: use 'Show on Dependency Graph' from any editor file to highlight its module and types."),
        actionCommand: "iris.revealInGraph",
        actionLabel: t("Show current file on graph"),
        illustration: ILLUS_TYPES,
      },
      {
        id: "score",
        badge: t("4 · Metrics"),
        title: t("Structural Metrics & Editor CodeLens"),
        lead: t("Double-click any module or type to open its Structural Metrics breakdown: cohesion, coupling, complexity, cycles, and scalability."),
        bullets: [
          t("CodeLens above notable functions and types shows WMC, CBO, LCOM4, and cyclomatic complexity right in the editor."),
          t("Findings include confidence and an explanation; suppress intentional cases via the Quick Fix 'iris-disable-next-line'."),
          t("Compare before/after deltas directly in the Structural Metrics panel after refactoring."),
        ],
        tip: t("Tip: by default CodeLens highlights only notable symbols so trivial getters stay quiet."),
        actionCommand: "iris.showScore",
        actionLabel: t("Open Structural Metrics"),
        illustration: ILLUS_SCORE,
      },
      {
        id: "settings",
        badge: t("5 · Customize"),
        title: t("Tailor Iris to your workflow"),
        lead: t("Everything in Iris is adjustable from one compact Settings menu — practices, editor noise level, graph view, and AI integration."),
        bullets: [
          t("Third-party libraries and vendored folders (.gitignore, .gitmodules, vendor/third_party) are excluded automatically; use 'Exclude' on any module or 'Manage Exclusions' to hide or restore folders in one click."),
          t("Choose Practices to focus only on the rule groups that matter to your team."),
          t("Switch editor diagnostics between faint hints, underlined Problems, or sidebar-only."),
          t("AI buttons ('AI context' and 'Ask AI') appear automatically only when a connected AI agent is detected."),
        ],
        tip: t("You can reopen this tour anytime via Command Palette → 'Iris: Quick Tour'."),
        actionCommand: "iris.settings",
        actionLabel: t("Open Iris Settings"),
        illustration: ILLUS_SETTINGS,
      },
    ],
  };
}

/** Renders the self-contained interactive tutorial HTML page. */
export function tutorialPage(
  nonce: string,
  strings: TutorialStrings,
  locale: Locale,
  tokensCss?: string,
  cspSource?: string,
): string {
  const payload = JSON.stringify({
    stepOf: strings.stepOf,
    prev: strings.prev,
    next: strings.next,
    finish: strings.finish,
    steps: strings.steps,
  }).replace(/</g, "\\u003c");
  const styleSrc = cspSource ? `${cspSource} 'nonce-${nonce}'` : `'nonce-${nonce}'`;
  const tokensLink = tokensCss ? `<link rel="stylesheet" href="${tokensCss}">\n` : "";

  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${styleSrc}; script-src 'nonce-${nonce}'">
<title>${escape(strings.pageTitle)}</title>
${tokensLink}<style nonce="${nonce}">
  :root {
    --bg: var(--iris-bg, var(--vscode-editor-background, #1f1f1f));
    --surface: var(--iris-surface, var(--vscode-sideBar-background, #181818));
    --surface-alt: var(--iris-surface-alt, var(--vscode-list-hoverBackground, #252526));
    --border: var(--iris-border, var(--vscode-panel-border, #2e2e2e));
    --text: var(--iris-text, var(--vscode-foreground, #d4d4d4));
    --muted: var(--iris-muted, var(--vscode-descriptionForeground, #969696));
    --accent: var(--iris-accent, #3fb395);
    --focus: var(--iris-focus, var(--vscode-focusBorder, var(--accent)));
    --danger: var(--iris-danger, var(--vscode-errorForeground, #d96b6b));
    --btn-bg: var(--iris-btn-bg, var(--vscode-button-background, #1d7a63));
    --btn-fg: var(--iris-btn-fg, var(--vscode-button-foreground, #ffffff));
    --btn-hover: var(--iris-btn-hover, var(--vscode-button-hoverBackground, #238f74));
    --font-sans: var(--iris-font-sans, var(--vscode-font-family, sans-serif));
    --font-mono: var(--iris-font-mono, var(--vscode-editor-font-family, monospace));
    --r-xs: var(--iris-radius-xs, 3px);
    --r-sm: var(--iris-radius-sm, 4px);
    --r-md: var(--iris-radius-md, 6px);
    --r-lg: var(--iris-radius-lg, 8px);
    --dot: var(--iris-dot-grid, rgba(255, 255, 255, 0.065));
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    min-height: 100%;
    color: var(--text);
    background: var(--bg);
    font-family: var(--font-sans);
    font-size: var(--vscode-font-size, 13px);
    line-height: 1.55;
    -webkit-font-smoothing: antialiased;
  }
  body {
    display: flex;
    justify-content: center;
    padding: 24px 20px 40px;
    background-image: radial-gradient(var(--dot) 1px, transparent 1px);
    background-size: 24px 24px;
  }
  .ui-icon { width: 13px; height: 13px; flex-shrink: 0; display: inline-block; vertical-align: -2px; }
  .shell { width: 100%; max-width: 760px; display: flex; flex-direction: column; gap: 16px; }
  .top { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
  .top-brand { display: flex; align-items: center; gap: 10px; }
  .top-brand svg { width: 24px; height: 24px; flex-shrink: 0; }
  h1 { margin: 0; font-size: 18px; font-weight: 700; letter-spacing: -0.02em; color: var(--text); }
  .sub { margin: 4px 0 0; color: var(--muted); font-size: 12.5px; }
  .steps-nav { display: flex; gap: 6px; flex-wrap: wrap; }
  .step-pill {
    border: 1px solid var(--border);
    background: var(--surface);
    color: var(--muted);
    border-radius: var(--r-sm);
    height: 26px;
    padding: 0 10px;
    font-family: var(--font-sans);
    font-size: 11.5px;
    font-weight: 500;
    cursor: pointer;
    transition: border-color 0.14s ease, background-color 0.14s ease, color 0.14s ease;
  }
  .step-pill:hover { color: var(--text); border-color: var(--focus); }
  .step-pill.active { color: var(--btn-fg); background: var(--btn-bg); border-color: var(--btn-bg); font-weight: 600; }
  .card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    padding: 18px 20px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .counter { font-family: var(--font-mono); font-variant-numeric: tabular-nums; font-size: 11.5px; font-weight: 500; color: var(--muted); }
  h2 { margin: 0; font-size: 16px; font-weight: 700; letter-spacing: -0.01em; color: var(--text); }
  .lead { margin: 0; font-size: 13px; color: var(--text); }
  .illus-wrap { border-radius: var(--r-md); padding: 10px; background: var(--bg); border: 1px solid var(--border); }
  .illus { width: 100%; max-height: 150px; display: block; }
  .i-card { fill: var(--surface); stroke: var(--border); stroke-width: 1.2; }
  .i-teal { fill: var(--iris-layer-application-bg, rgba(14, 165, 233, 0.14)); stroke: var(--iris-layer-application-stroke, #38bdf8); stroke-width: 1.1; }
  .i-arrow { stroke: var(--muted); stroke-width: 1.8; }
  .i-arrow-head { fill: var(--muted); }
  .i-sep { stroke: var(--border); stroke-width: 1; }
  .i-zone-pres { fill: var(--iris-layer-presentation-bg, rgba(99, 102, 241, 0.14)); stroke: var(--iris-layer-presentation-stroke, #818cf8); stroke-width: 1.3; }
  .i-zone-app { fill: var(--iris-layer-application-bg, rgba(14, 165, 233, 0.14)); stroke: var(--iris-layer-application-stroke, #38bdf8); stroke-width: 1.3; }
  .i-zone-dom { fill: var(--iris-layer-domain-bg, rgba(16, 185, 129, 0.15)); stroke: var(--iris-layer-domain-stroke, #34d399); stroke-width: 1.3; }
  .i-zone-infra { fill: var(--iris-layer-infra-bg, rgba(245, 158, 11, 0.14)); stroke: var(--iris-layer-infra-stroke, #fbbf24); stroke-width: 1.3; }
  .i-pres-txt { fill: var(--iris-layer-presentation-title, #c7d2fe); }
  .i-app-txt { fill: var(--iris-layer-application-title, #bae6fd); }
  .i-dom-txt { fill: var(--iris-layer-domain-title, #a7f3d0); }
  .i-infra-txt { fill: var(--iris-layer-infra-title, #fde68a); }
  .i-zone-lbl { font-family: var(--font-sans); font-size: 9.5px; font-weight: 700; }
  .i-mono-lbl { fill: var(--text); font-family: var(--font-mono); font-size: 11px; font-weight: 600; }
  .i-mono-sub { fill: var(--muted); font-family: var(--font-mono); font-size: 10px; }
  .i-mono-val { fill: var(--accent); font-family: var(--font-mono); font-size: 10px; font-weight: 600; }
  .i-tiny { fill: var(--text); font-family: var(--font-mono); font-size: 9px; font-weight: 600; }
  .i-kpi { fill: var(--text); font-family: var(--font-mono); font-size: 18px; font-weight: 700; }
  .i-kpi-delta { fill: var(--iris-layer-domain-stroke, #34d399); font-family: var(--font-mono); font-size: 18px; font-weight: 700; }
  .i-tile { fill: var(--surface); stroke: var(--border); stroke-width: 1; }
  .i-violation { fill: none; stroke: var(--danger); stroke-width: 1.8; stroke-dasharray: 5 3; }
  .i-link { fill: none; stroke: var(--accent); stroke-width: 1.6; }
  ul { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 6px; }
  li { color: var(--text); }
  .tip { padding: 8px 11px; border-radius: var(--r-md); font-size: 12px; color: var(--muted); background: var(--surface-alt); border: 1px solid var(--border); }
  .action-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  button {
    font-family: var(--font-sans);
    font-size: 12px;
    font-weight: 500;
    border-radius: var(--r-sm);
    height: 28px;
    padding: 0 12px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    border: 1px solid transparent;
    transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
  }
  button:disabled { opacity: 0.45; cursor: not-allowed; }
  .btn-primary { color: var(--btn-fg); background: var(--btn-bg); border-color: var(--btn-bg); font-weight: 600; }
  .btn-primary:hover:not(:disabled) { background: var(--btn-hover); }
  .btn-secondary { color: var(--vscode-button-secondaryForeground, var(--text)); background: var(--vscode-button-secondaryBackground, var(--surface-alt)); border-color: var(--border); }
  .btn-secondary:hover:not(:disabled) { border-color: var(--focus); }
  .btn-ghost { color: var(--muted); background: transparent; border-color: var(--border); }
  .btn-ghost:hover { color: var(--text); border-color: var(--focus); }
  .footer { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .footer-nav { display: flex; gap: 8px; }
</style>
</head>
<body>
<main class="shell">
  <header class="top">
    <div class="top-brand">
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5.2 15.8A8 8 0 0 1 15.8 5.2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M18.8 8.2A8 8 0 0 1 8.2 18.8" stroke="var(--accent)" stroke-width="1.8" stroke-linecap="round"/><circle cx="12" cy="12" r="3.2" stroke="var(--accent)" stroke-width="1.7"/></svg>
      <div>
        <h1>${escape(strings.pageTitle)}</h1>
        <p class="sub">${escape(strings.subtitle)}</p>
      </div>
    </div>
    <button type="button" class="btn-ghost" id="closeBtn">${escape(strings.skip)}</button>
  </header>

  <nav class="steps-nav" id="stepsNav"></nav>

  <section class="card" id="card">
    <div class="card-head">
      <h2 id="title"></h2>
      <span class="counter" id="counter"></span>
    </div>
    <p class="lead" id="lead"></p>
    <div class="illus-wrap" id="illusWrap"></div>
    <ul id="bullets"></ul>
    <div class="tip" id="tip"></div>
    <div class="action-row" id="actionRow"></div>
  </section>

  <footer class="footer">
    <button type="button" class="btn-secondary" id="prevBtn"><svg class="ui-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M12.5 5L7.5 10L12.5 15" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg><span id="prevLbl">${escape(strings.prev)}</span></button>
    <div class="footer-nav">
      <button type="button" class="btn-primary" id="nextBtn"><span id="nextLbl">${escape(strings.next)}</span><svg class="ui-icon" id="nextIcon" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M7.5 5L12.5 10L7.5 15" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
    </div>
  </footer>
</main>
<script nonce="${nonce}">
(function () {
  const vscode = acquireVsCodeApi();
  const data = ${payload};
  let index = 0;

  const stepsNav = document.getElementById("stepsNav");
  const counter = document.getElementById("counter");
  const title = document.getElementById("title");
  const lead = document.getElementById("lead");
  const illusWrap = document.getElementById("illusWrap");
  const bullets = document.getElementById("bullets");
  const tip = document.getElementById("tip");
  const actionRow = document.getElementById("actionRow");
  const prevBtn = document.getElementById("prevBtn");
  const nextBtn = document.getElementById("nextBtn");
  const nextLbl = document.getElementById("nextLbl");
  const nextIcon = document.getElementById("nextIcon");
  const closeBtn = document.getElementById("closeBtn");

  function fmt(template, a, b) {
    return template.replace("{0}", String(a)).replace("{1}", String(b));
  }

  function render() {
    const step = data.steps[index];
    const total = data.steps.length;
    counter.textContent = fmt(data.stepOf, index + 1, total);
    title.textContent = step.title;
    lead.textContent = step.lead;
    illusWrap.innerHTML = step.illustration;

    bullets.replaceChildren();
    for (const line of step.bullets) {
      const li = document.createElement("li");
      li.textContent = line;
      bullets.appendChild(li);
    }

    tip.textContent = step.tip;

    actionRow.replaceChildren();
    if (step.actionCommand && step.actionLabel) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn-primary";
      btn.textContent = step.actionLabel;
      btn.addEventListener("click", () => vscode.postMessage({ type: "run", command: step.actionCommand }));
      actionRow.appendChild(btn);
    }

    stepsNav.replaceChildren();
    data.steps.forEach((s, i) => {
      const pill = document.createElement("button");
      pill.type = "button";
      pill.className = "step-pill" + (i === index ? " active" : "");
      pill.textContent = s.badge;
      pill.addEventListener("click", () => { index = i; render(); });
      stepsNav.appendChild(pill);
    });

    prevBtn.disabled = index === 0;
    const isLast = index === total - 1;
    nextLbl.textContent = isLast ? data.finish : data.next;
    nextIcon.style.display = isLast ? "none" : "";
  }

  prevBtn.addEventListener("click", () => { if (index > 0) { index--; render(); } });
  nextBtn.addEventListener("click", () => {
    if (index < data.steps.length - 1) { index++; render(); }
    else vscode.postMessage({ type: "close" });
  });
  closeBtn.addEventListener("click", () => vscode.postMessage({ type: "close" }));
  window.addEventListener("keydown", (e) => {
    if (e.key === "ArrowRight" && index < data.steps.length - 1) { index++; render(); }
    else if (e.key === "ArrowLeft" && index > 0) { index--; render(); }
  });

  render();
})();
</script>
</body>
</html>`;
}
