// The score page without the VS Code API, so that it can also be rendered outside the editor for screenshots.
import type { Locale } from "../core/l10n";

/** The HTML of the score page; `script` is the URI of media/score.js as the page may load it. */
export function scorePage(nonce: string, script: string, locale: Locale): string {
  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<title>Iris — Structural Metrics</title>
<style nonce="${nonce}">
  /* AINE / Iris Design System tokens: Technical Blueprint Dark (default) & Crisp Daylight Light. */
  body {
    --bg: #0b1220;
    --surface: #111a2e;
    --surface-alt: #17233b;
    --ink: #eef4ff;
    --ink-2: #8ea0bd;
    --muted: #64748b;
    --grid: #1e2d4a;
    --axis: #2d4268;
    --card: #111a2e;
    --series-1: #3b82f6;
    --series-2: #f59e0b;
    --series-3: #10b981;
    --iris-cyan: #06b6d4;
    --low: #f87171;
    --mid: #8ea0bd;
    --high: #06b6d4;
    --zone: rgba(248, 113, 113, .12);
    --zone-2: rgba(142, 160, 189, .12);
    --line: #1e2d4a;
    --shadow-sm: 0 1px 2px rgba(2, 6, 23, 0.35);
    --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
    --font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  body.vscode-light {
    --bg: #f7f8fa;
    --surface: #ffffff;
    --surface-alt: #f1f5f9;
    --ink: #0f172a;
    --ink-2: #64748b;
    --muted: #94a3b8;
    --grid: #e2e8f0;
    --axis: #cbd5e1;
    --card: #ffffff;
    --series-1: #3b82f6;
    --series-2: #d97706;
    --series-3: #10b981;
    --iris-cyan: #06b6d4;
    --low: #ef4444;
    --mid: #64748b;
    --high: #06b6d4;
    --zone: rgba(239, 68, 68, .09);
    --zone-2: rgba(100, 116, 139, .10);
    --line: #e2e8f0;
    --shadow-sm: 0 1px 2px rgba(15, 23, 42, 0.05);
  }
  html, body { margin: 0; color: var(--ink); background: var(--bg); font: 13px var(--font-sans); }
  #app { padding: 14px 18px 40px; max-width: 1500px; margin: 0 auto; box-sizing: border-box; }
  header { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: baseline; margin-bottom: 4px; }
  h1 { font-size: 18px; font-weight: 700; margin: 0; letter-spacing: -.01em; }
  h2 { font-size: 13px; font-weight: 600; margin: 0 0 2px; }
  .about, .note { color: var(--ink-2); font-size: 12px; margin: 0 0 8px; }
  .note { margin: 0 0 12px; }
  button { color: var(--ink); background: var(--surface-alt); border: 1px solid var(--line); border-radius: 8px; padding: 5px 11px; cursor: pointer; font: 500 12.5px var(--font-sans); transition: border-color .14s ease, background-color .14s ease; }
  button:hover { border-color: var(--iris-cyan); background: color-mix(in srgb, var(--iris-cyan) 12%, var(--surface-alt)); }
  select { color: var(--ink); background: var(--surface); border: 1px solid var(--line); border-radius: 8px; padding: 4px 8px; font: 500 12.5px var(--font-sans); }
  .tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 190px), 1fr)); gap: 12px; margin-bottom: 14px; align-items: start; }
  .tile { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 12px 14px; box-shadow: var(--shadow-sm); }
  .tile .label { color: var(--ink-2); font-size: 11.5px; font-weight: 600; text-transform: uppercase; letter-spacing: .04em; }
  .tile .value { font: 700 26px/1.2 var(--font-mono); margin-top: 2px; }
  .tile .value small { font-size: 12px; font-weight: 400; color: var(--ink-2); }
  .tile .delta { font-size: 12px; font-weight: 600; margin-left: 6px; font-variant-numeric: tabular-nums; color: var(--ink-2); }
  .tile .delta.up { color: var(--series-3); }
  .tile .delta.down { color: var(--low); }
  .tile .about { margin: 2px 0 0; }
  .meter { height: 4px; background: var(--grid); border-radius: 999px; margin-top: 6px; overflow: hidden; }
  .meter > div { height: 100%; border-radius: 999px; }
  .parts { margin-top: 8px; display: grid; gap: 6px; }
  .part { font-size: 12px; }
  .part .row { display: flex; justify-content: space-between; gap: 8px; }
  .part .detail { color: var(--ink-2); font-size: 11px; }
  .tabs { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 14px; border-bottom: 1px solid var(--line); padding-bottom: 8px; }
  .tab { background: transparent; color: var(--ink-2); border: 1px solid transparent; border-radius: 8px; padding: 5px 12px; font-weight: 500; cursor: pointer; }
  .tab:hover { color: var(--ink); background: var(--surface-alt); border-color: var(--line); }
  .tab.active { color: var(--ink); background: var(--card); border-color: var(--line); box-shadow: inset 0 -2px 0 var(--iris-cyan); }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 440px), 1fr)); gap: 12px; align-items: start; }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 14px 16px; min-width: 0; box-shadow: var(--shadow-sm); }
  .card.wide { grid-column: 1 / -1; }
  svg.chart { width: 100%; max-width: 640px; height: auto; display: block; margin: 0 auto; overflow: visible; }
  svg text { fill: var(--ink-2); font-size: 11px; }
  svg .tick { stroke: var(--grid); stroke-width: 1; }
  svg .axis { stroke: var(--axis); stroke-width: 1; }
  svg .sequence { stroke: var(--muted); stroke-width: 1.5; stroke-dasharray: 5 4; }
  svg .zone { fill: var(--zone); }
  svg .zone-2 { fill: var(--zone-2); }
  svg .dot { stroke: var(--bg); stroke-width: 1.5; cursor: pointer; }
  svg .dot.faded { opacity: .35; }
  svg .dot.selected { stroke: var(--ink); stroke-width: 2.5; }
  svg .curve { fill: none; stroke-width: 2; stroke-linejoin: round; }
  svg .bar { fill: var(--series-1); }
  svg .bar:hover, svg .dot:hover { filter: brightness(1.15); }
  svg .critical { stroke: var(--muted); stroke-width: 1; stroke-dasharray: 3 3; }
  svg .cross { stroke: var(--muted); stroke-width: 1; }
  svg .label-ink { fill: var(--ink); }
  .legend { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: 12px; color: var(--ink-2); margin-top: 6px; }
  .legend span::before { content: ""; display: inline-block; width: 10px; height: 10px; border-radius: 50%; margin-right: 5px; vertical-align: -1px; background: var(--swatch); }
  .legend .gradient::before { width: 60px; border-radius: 2px; background: linear-gradient(90deg, var(--low), var(--mid), var(--high)); }
  table { width: 100%; border-collapse: collapse; font: 12px var(--font-mono); font-variant-numeric: tabular-nums; }
  th, td { text-align: right; padding: 5px 7px; border-bottom: 1px solid var(--line); white-space: nowrap; }
  th:first-child, td:first-child { text-align: left; white-space: normal; word-break: break-word; }
  th { color: var(--ink-2); font-family: var(--font-sans); font-weight: 600; cursor: pointer; user-select: none; position: sticky; top: 0; background: var(--card); }
  th[aria-sort="descending"]::after { content: " ↓"; }
  th[aria-sort="ascending"]::after { content: " ↑"; }
  tr.link { cursor: pointer; }
  tr.link:hover td { background: var(--surface-alt); }
  tr.selected td { background: color-mix(in srgb, var(--series-1) 18%, var(--card)); color: var(--ink); }
  .scroll { max-height: 420px; overflow: auto; }
  .problems { max-height: 540px; overflow: auto; }
  .chip { display: inline-block; width: 34px; height: 4px; border-radius: 999px; background: var(--grid); vertical-align: middle; margin-left: 6px; overflow: hidden; }
  .chip > i { display: block; height: 100%; }
  .problem { display: grid; grid-template-columns: 72px 1fr; gap: 4px 12px; padding: 10px 0; border-bottom: 1px solid var(--line); }
  .problem:last-child { border-bottom: 0; }
  .problem .lost { font: 600 13px var(--font-mono); font-variant-numeric: tabular-nums; text-align: right; color: var(--low); }
  .problem .lost .meter { margin-top: 4px; }
  .problem-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 10px; margin-bottom: 2px; }
  .problem-title { font-weight: 600; font-size: 13px; }
  .problem-actions { display: inline-flex; flex-wrap: wrap; gap: 6px; }
  .pill-btn { padding: 2px 9px; font-size: 11px; border-radius: 999px; background: var(--surface-alt); color: var(--ink); border: 1px solid var(--line); }
  .pill-btn:hover { border-color: var(--iris-cyan); background: color-mix(in srgb, var(--iris-cyan) 14%, var(--surface-alt)); }
  .problem .what a, a.module { color: var(--iris-cyan); cursor: pointer; text-decoration: none; }
  .problem .what a:hover, a.module:hover { text-decoration: underline; }
  .problem .detail, .problem .hint { color: var(--ink-2); font-size: 12px; }
  .problem .hint { font-style: italic; margin-top: 2px; }
  .problem-locs { list-style: none; margin: 6px 0 2px; padding: 0; display: grid; gap: 4px; }
  .problem-loc { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; font-size: 12px; padding: 4px 8px; border-radius: 6px; background: color-mix(in srgb, var(--vscode-foreground) 4%, transparent); }
  .problem-loc.clickable { cursor: pointer; transition: background .12s ease; }
  .problem-loc.clickable:hover { background: var(--vscode-list-hoverBackground); }
  .problem-loc.clickable .loc-label { color: var(--vscode-textLink-foreground); }
  .problem-loc .loc-label { word-break: break-word; font-weight: 500; }
  .problem-loc .loc-meta { color: var(--ink-2); font-variant-numeric: tabular-nums; font-size: 11px; padding: 1px 6px; border-radius: 999px; background: color-mix(in srgb, var(--vscode-foreground) 8%, transparent); }
  .problem-loc .loc-file { margin-left: auto; color: var(--ink-2); font-family: var(--vscode-editor-font-family, monospace); font-size: 11px; }
  .problem-more { background: transparent; color: var(--vscode-textLink-foreground); padding: 3px 0; font-size: 11px; text-align: left; }
  .problem-more:hover { text-decoration: underline; filter: none; }
  .empty { color: var(--ink-2); padding: 8px 0; }
  .links { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  .links ul { list-style: none; padding: 0; margin: 4px 0 0; }
  .links li { display: flex; justify-content: space-between; gap: 8px; padding: 2px 0; }
  #tip { position: fixed; pointer-events: none; z-index: 10; max-width: 360px; padding: 5px 8px; font-size: 12px; border-radius: 4px;
    color: var(--vscode-editorHoverWidget-foreground, var(--ink)); background: var(--vscode-editorHoverWidget-background, var(--card));
    border: 1px solid var(--vscode-editorHoverWidget-border, var(--line)); display: none; white-space: pre-line; }
  @media (max-width: 520px) { .links { grid-template-columns: 1fr; } .tile .value { font-size: 22px; } }
</style>
</head>
<body>
<div id="app"></div>
<div id="tip"></div>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
}
