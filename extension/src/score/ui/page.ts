// The score page without the VS Code API, so that it can also be rendered outside the editor for screenshots.
import type { Locale } from "../core/l10n";

/** The HTML of the score page; `script` is the URI of media/score.js as the page may load it. */
export function scorePage(
  nonce: string,
  script: string,
  locale: Locale,
  tokensCss?: string,
  cspSource?: string,
): string {
  const styleSrc = cspSource ? `${cspSource} 'nonce-${nonce}'` : `'nonce-${nonce}'`;
  const tokensLink = tokensCss ? `<link rel="stylesheet" href="${tokensCss}">\n` : "";
  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${styleSrc}; script-src 'nonce-${nonce}'">
<title>Iris — Structural Metrics</title>
${tokensLink}<style nonce="${nonce}">
  /* Unified VS Code native tokens (--iris-*) from docs/iris-vscode-tokens.css (DESIGN_SYSTEM.md §10–11). */
  body {
    --series-1: var(--iris-layer-application-stroke);
    --series-2: var(--iris-layer-infra-stroke);
    --series-3: var(--iris-layer-domain-stroke);
    --zone: color-mix(in srgb, var(--iris-danger) 10%, transparent);
    --zone-2: color-mix(in srgb, var(--iris-muted) 10%, transparent);
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    color: var(--iris-text);
    background: var(--iris-bg);
    font-family: var(--iris-font-sans);
    font-size: var(--vscode-font-size, 13px);
    -webkit-font-smoothing: antialiased;
  }
  #app { padding: 14px 18px 40px; max-width: 1500px; margin: 0 auto; }
  .ui-icon { width: 13px; height: 13px; flex-shrink: 0; display: inline-block; vertical-align: -2px; }
  header { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; padding-bottom: 10px; margin-bottom: 10px; border-bottom: 1px solid var(--iris-border); }
  h1 { font-size: 16px; font-weight: 700; margin: 0; letter-spacing: -0.02em; }
  h2 { font-size: 13px; font-weight: 600; margin: 0 0 2px; }
  .about, .note { color: var(--iris-muted); font-size: 12px; margin: 0 0 8px; }
  .note { margin: 0 0 12px; }
  .empty-state { display: flex; flex-direction: column; align-items: flex-start; gap: 10px; padding: 16px 0; }
  button {
    color: var(--iris-btn-sec-fg);
    background: var(--iris-btn-sec-bg);
    border: 1px solid var(--iris-border);
    border-radius: var(--iris-radius-sm);
    height: 26px;
    padding: 0 10px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-family: var(--iris-font-sans);
    font-size: 12px;
    font-weight: 500;
    transition: border-color 0.14s ease, background-color 0.14s ease;
  }
  button:hover { border-color: var(--iris-focus); background: var(--iris-surface-alt); }
  button.btn-primary { color: var(--iris-btn-fg); background: var(--iris-btn-bg); border-color: var(--iris-btn-bg); }
  button.btn-primary:hover { background: var(--iris-btn-hover); border-color: var(--iris-btn-hover); }
  .stale-chip {
    margin-left: auto;
    height: 24px;
    padding: 0 8px;
    font-size: 11px;
    border-color: var(--iris-layer-infra-stroke);
    background: var(--iris-surface-alt);
    color: var(--iris-text);
  }
  .dot-medium { background: var(--iris-layer-infra-stroke); }
  select {
    color: var(--iris-dropdown-fg);
    background: var(--iris-dropdown-bg);
    border: 1px solid var(--iris-dropdown-border);
    border-radius: var(--iris-radius-sm);
    height: 26px;
    padding: 0 8px;
    font-family: var(--iris-font-sans);
    font-size: 12px;
    font-weight: 500;
  }
  .tiles {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 185px), 1fr));
    gap: 0;
    margin-bottom: 12px;
    align-items: stretch;
    border: 1px solid var(--iris-border);
    border-radius: var(--iris-radius-md);
    overflow: hidden;
    background: var(--iris-surface);
  }
  .tile {
    background: var(--iris-surface);
    border: 0;
    border-right: 1px solid var(--iris-border);
    border-bottom: 1px solid var(--iris-border);
    border-radius: 0;
    padding: 11px 13px;
    display: flex;
    flex-direction: column;
  }
  .tile:last-child { border-right: 0; }
  .scalability-strip {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr));
    gap: 0;
    margin: -4px 0 14px;
    border: 1px solid var(--iris-border);
    border-radius: var(--iris-radius-md);
    overflow: hidden;
    background: var(--iris-surface);
  }
  .scalability-strip .part {
    padding: 8px 13px;
    border-right: 1px solid var(--iris-border);
  }
  .scalability-strip .part:last-child { border-right: 0; }
  .tile .label { color: var(--iris-muted); font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
  .tile .value { font-family: var(--iris-font-mono); font-variant-numeric: tabular-nums; font-size: 22px; font-weight: 700; line-height: 1.2; margin-top: 2px; color: var(--iris-text-strong); }
  .tile .value small { font-size: 11.5px; font-weight: 400; color: var(--iris-muted); }
  .tile .delta { font-size: 12px; font-weight: 600; margin-left: 6px; font-variant-numeric: tabular-nums; color: var(--iris-muted); }
  .tile .delta.up { color: var(--iris-accent); }
  .tile .delta.down { color: var(--iris-danger); }
  .tile .about { margin: 4px 0 0; }
  .meter { height: 3px; background: var(--iris-border); border-radius: var(--iris-radius-xs); margin-top: 7px; overflow: hidden; }
  .meter > div { height: 100%; border-radius: var(--iris-radius-xs); }
  .parts { margin-top: 10px; display: grid; gap: 7px; }
  .part { font-size: 12px; }
  .part .row { display: flex; justify-content: space-between; gap: 8px; color: var(--iris-text); }
  .part .row span:last-child { font-family: var(--iris-font-mono); font-variant-numeric: tabular-nums; font-weight: 600; color: var(--iris-text-strong); }
  .part .detail { color: var(--iris-muted); font-size: 11px; margin-top: 2px; }
  .tabs { display: flex; flex-wrap: wrap; gap: 16px; margin: 0 0 12px; padding: 0; border: 0; border-bottom: 1px solid var(--iris-border); background: transparent; }
  .tab { background: transparent; color: var(--iris-muted); border: 0; border-bottom: 2px solid transparent; border-radius: 0; height: 30px; padding: 0 2px; font-weight: 500; cursor: pointer; margin-bottom: -1px; }
  .tab:hover { color: var(--iris-text-strong); background: transparent; border-color: transparent; }
  .tab.active { color: var(--iris-text-strong); background: transparent; border-bottom-color: var(--iris-accent); font-weight: 600; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 440px), 1fr)); gap: 10px; align-items: stretch; }
  .card { background: var(--iris-surface); border: 1px solid var(--iris-border); border-radius: var(--iris-radius-md); padding: 13px 15px; min-width: 0; }
  .card.wide { grid-column: 1 / -1; }
  svg.chart { width: 100%; max-width: 640px; height: auto; display: block; margin: 0 auto; overflow: visible; }
  svg text { fill: var(--iris-muted); font-size: 11px; }
  svg .tick { stroke: var(--iris-border); stroke-width: 1; }
  svg .axis { stroke: var(--iris-muted); stroke-width: 1; }
  svg .sequence { stroke: var(--iris-muted); stroke-width: 1.5; stroke-dasharray: 5 4; }
  svg .zone { fill: var(--zone); }
  svg .zone-2 { fill: var(--zone-2); }
  svg .dot { stroke: var(--iris-bg); stroke-width: 1.5; cursor: pointer; }
  svg .dot.faded { opacity: 0.35; }
  svg .dot.selected { stroke: var(--iris-text); stroke-width: 2.5; }
  svg .curve { fill: none; stroke-width: 2; stroke-linejoin: round; }
  svg .bar { fill: var(--series-1); }
  svg .bar:hover, svg .dot:hover { opacity: 0.85; }
  svg .critical { stroke: var(--iris-muted); stroke-width: 1; stroke-dasharray: 3 3; }
  svg .cross { stroke: var(--iris-muted); stroke-width: 1; }
  svg .label-ink { fill: var(--iris-text); }
  .legend { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: 12px; color: var(--iris-muted); margin-top: 6px; }
  .legend span::before { content: ""; display: inline-block; width: 6px; height: 6px; border-radius: 999px; margin-right: 5px; vertical-align: 1px; background: var(--swatch); }
  table { width: 100%; border-collapse: collapse; font-family: var(--iris-font-mono); font-size: 12px; font-variant-numeric: tabular-nums; }
  th, td { text-align: right; padding: 5px 7px; border-bottom: 1px solid var(--iris-border); white-space: nowrap; }
  th:first-child, td:first-child { text-align: left; white-space: normal; word-break: break-word; position: sticky; left: 0; background: var(--iris-surface); z-index: 1; }
  th { color: var(--iris-muted); font-family: var(--iris-font-sans); font-weight: 600; cursor: pointer; user-select: none; position: sticky; top: 0; background: var(--iris-surface); z-index: 2; }
  th:first-child { z-index: 3; }
  th .sort-icon { width: 11px; height: 11px; margin-left: 3px; vertical-align: -1px; display: inline-block; }
  tr.link { cursor: pointer; }
  tr.link:hover td { background: var(--iris-surface-alt); }
  tr.selected td { background: var(--iris-surface-alt); color: var(--iris-text); font-weight: 600; }
  .scroll { max-height: 420px; overflow: auto; }
  .problems { max-height: 540px; overflow: auto; }
  .chip { display: inline-block; width: 34px; height: 4px; border-radius: var(--iris-radius-xs); background: var(--iris-border); vertical-align: middle; margin-left: 6px; overflow: hidden; }
  .chip > i { display: block; height: 100%; }
  .problem { display: grid; grid-template-columns: 72px 1fr; gap: 4px 12px; padding: 10px 0; border-bottom: 1px solid var(--iris-border); }
  .problem:last-child { border-bottom: 0; }
  .problem .lost { font-family: var(--iris-font-mono); font-size: 13px; font-weight: 600; font-variant-numeric: tabular-nums; text-align: right; color: var(--iris-muted); }
  .problem .lost .meter { margin-top: 4px; }
  .problem-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 10px; margin-bottom: 2px; }
  .problem-title { font-weight: 600; font-size: 13px; }
  .problem-actions { display: inline-flex; flex-wrap: wrap; gap: 10px; align-items: center; }
  .action-link {
    border: 0;
    background: transparent;
    color: var(--iris-accent);
    height: auto;
    padding: 0;
    font-size: 11.5px;
    font-weight: 500;
    border-radius: var(--iris-radius-xs);
  }
  .action-link:hover { text-decoration: underline; background: transparent; border-color: transparent; }
  .problem .what a { color: var(--iris-text-strong); cursor: pointer; text-decoration: none; }
  .problem .what a:hover { color: var(--iris-accent); text-decoration: underline; }
  a.module { color: var(--iris-accent); cursor: pointer; text-decoration: none; }
  a.module:hover { text-decoration: underline; }
  .problem .detail, .problem .hint { color: var(--iris-muted); font-size: 12px; }
  .problem .hint { font-style: italic; margin-top: 2px; }
  .problem-locs { list-style: none; margin: 6px 0 2px; padding: 0; display: grid; gap: 4px; }
  .problem-loc { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; font-size: 12px; padding: 5px 9px; border-radius: var(--iris-radius-sm); background: var(--iris-bg); border: 1px solid var(--iris-border); }
  .problem-loc.clickable { cursor: pointer; transition: background-color 0.12s ease, border-color 0.12s ease; }
  .problem-loc.clickable:hover { background: var(--iris-surface-alt); border-color: var(--iris-accent); }
  .problem-loc.clickable .loc-label { color: var(--iris-text-strong); }
  .problem-loc.clickable:hover .loc-label { color: var(--iris-accent); }
  .problem-loc .loc-label { word-break: break-word; font-weight: 500; }
  .problem-loc .loc-meta { color: var(--iris-muted); font-variant-numeric: tabular-nums; font-size: 11px; }
  .problem-loc .loc-file { margin-left: auto; color: var(--iris-muted); font-family: var(--iris-font-mono); font-size: 11px; }
  .problem-more { background: transparent; border: 0; height: auto; color: var(--iris-accent); padding: 3px 0; font-size: 11px; text-align: left; }
  .problem-more:hover { text-decoration: underline; background: transparent; border-color: transparent; }
  .empty { color: var(--iris-muted); padding: 8px 0; }
  .links { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  .links ul { list-style: none; padding: 0; margin: 4px 0 0; }
  .links li { display: flex; justify-content: space-between; gap: 8px; padding: 2px 0; }
  #tip {
    position: fixed;
    pointer-events: none;
    z-index: 10;
    max-width: 360px;
    padding: 5px 8px;
    font-size: 12px;
    border-radius: var(--iris-radius-xs);
    color: var(--vscode-editorHoverWidget-foreground, var(--iris-text));
    background: var(--vscode-editorHoverWidget-background, var(--iris-surface));
    border: 1px solid var(--vscode-editorHoverWidget-border, var(--iris-border));
    display: none;
    white-space: pre-line;
  }
  @media (max-width: 520px) { .links { grid-template-columns: 1fr; } .tile .value { font-size: 20px; } }
</style>
</head>
<body>
<div id="app"></div>
<div id="tip"></div>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
}
