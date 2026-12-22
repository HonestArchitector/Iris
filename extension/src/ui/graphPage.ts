// The graph page without the VS Code API, so that it can also be rendered outside the editor for screenshots.
import type { GraphStrings } from "./graphStrings";
import type { Locale } from "../core/l10n";

// 4 Clean Architecture semantic layer tokens (DESIGN_SYSTEM.md §3.5 & §11.3) + neutral Other/Shared.
const LAYER_TOKENS = [
  "var(--iris-layer-presentation-stroke)",
  "var(--iris-layer-application-stroke)",
  "var(--iris-layer-domain-stroke)",
  "var(--iris-layer-infra-stroke)",
  "var(--iris-muted)",
];
// One color per kind of dependency in the facts contract.
const EDGE_COLORS: Record<string, string> = {
  inheritance: "var(--iris-layer-presentation-stroke)",
  call: "var(--iris-layer-infra-stroke)",
  "type-ref": "var(--iris-layer-application-stroke)",
  import: "var(--iris-layer-domain-stroke)",
};
// Relations of the class diagram (spec/structure.md): the line and its ends say the kind, the color follows the graph's.
const UML_COLORS: Record<string, string> = {
  "uml-generalization": "var(--iris-layer-presentation-stroke)",
  "uml-realization": "var(--iris-layer-presentation-stroke)",
  "uml-embed": "var(--iris-layer-application-stroke)",
  "uml-association": "var(--iris-layer-domain-stroke)",
  "uml-dependency": "var(--iris-muted)",
};

const ICON_ARROW_LEFT = `<svg class="ui-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M12.5 5L7.5 10L12.5 15" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ICON_ARROW_DOWN = `<svg class="ui-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M10 4.5V15.5M6 11.5L10 15.5L14 11.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ICON_ARROW_RIGHT = `<svg class="ui-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M4.5 10H15.5M11.5 6L15.5 10L11.5 14" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ICON_CHEVRON_DOWN = `<svg class="ui-icon ui-chevron" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4.5 6.25L8 9.75L11.5 6.25" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ICON_SCAN = `<svg class="ui-icon search-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true"><circle cx="9.5" cy="9.5" r="5.5" stroke="currentColor" stroke-width="1.6"/><path d="M9.5 6.8L11.8 8.15V10.85L9.5 12.2L7.2 10.85V8.15L9.5 6.8Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M13.8 13.8L17 17" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>`;

/** The HTML of the graph page; `script` is the URI of media/graph.js as the page may load it. */
export function graphPage(
  nonce: string,
  script: string,
  strings: GraphStrings,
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
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${styleSrc}; script-src 'nonce-${nonce}'">
<title>Iris — Architecture &amp; Dependency Graph</title>
${tokensLink}<style nonce="${nonce}">
  * { box-sizing: border-box; }
  html, body {
    height: 100%;
    margin: 0;
    overflow: hidden;
    color: var(--iris-text);
    background: var(--iris-bg);
    font-family: var(--iris-font-sans);
    font-size: var(--vscode-font-size, 13px);
    -webkit-font-smoothing: antialiased;
  }
  /* Flex-column shell: #bar never overlaps #graph / #arch / #dsm on wrap or resize. */
  body { display: flex; flex-direction: column; height: 100vh; }
  #bar {
    flex: 0 0 auto;
    position: relative;
    z-index: 30;
    padding: 6px 12px;
    display: flex;
    flex-wrap: wrap;
    gap: 6px 8px;
    align-items: center;
    background: var(--iris-surface);
    border-bottom: 1px solid var(--iris-border);
  }
  #workspace {
    flex: 1 1 auto;
    min-height: 0;
    position: relative;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  #legendBar {
    flex: 0 0 auto;
    padding: 4px 12px;
    background: var(--iris-surface);
    border-top: 1px solid var(--iris-border);
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .ui-icon { width: 13px; height: 13px; flex-shrink: 0; display: inline-block; vertical-align: -2px; }
  .ui-chevron { width: 12px; height: 12px; opacity: 0.75; transition: transform 0.14s ease; }
  #displayMenu[open] .ui-chevron { transform: rotate(180deg); }
  button {
    color: var(--iris-btn-sec-fg);
    background: var(--iris-btn-sec-bg);
    border: 1px solid var(--iris-border);
    border-radius: var(--iris-radius-sm);
    height: 26px;
    padding: 0 9px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-family: var(--iris-font-sans);
    font-size: 12px;
    font-weight: 500;
    transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
  }
  button:hover:not(:disabled) {
    border-color: var(--iris-focus);
    background: var(--iris-surface-alt);
  }
  button.btn-primary {
    color: var(--iris-btn-fg);
    background: var(--iris-btn-bg);
    border-color: var(--iris-btn-bg);
  }
  button.btn-primary:hover:not(:disabled) { background: var(--iris-btn-hover); border-color: var(--iris-btn-hover); }
  button[aria-pressed="true"] {
    color: var(--iris-btn-fg);
    background: var(--iris-btn-bg);
    border-color: var(--iris-btn-bg);
  }
  button:disabled { opacity: 0.45; cursor: not-allowed; }
  #staleChip {
    margin-left: auto;
    height: 24px;
    padding: 0 8px;
    font-size: 11px;
    border-color: var(--iris-layer-infra-stroke);
    background: var(--iris-surface-alt);
    color: var(--iris-text);
  }
  .search-wrap { position: relative; display: inline-flex; align-items: center; }
  .search-wrap .search-icon { position: absolute; left: 7px; color: var(--iris-muted); pointer-events: none; }
  #search {
    color: var(--iris-input-fg);
    background: var(--iris-input-bg);
    border: 1px solid var(--iris-input-border);
    border-radius: var(--iris-radius-sm);
    height: 26px;
    padding: 0 8px 0 24px;
    font-family: var(--iris-font-sans);
    font-size: 12px;
    width: 152px;
    transition: border-color 0.15s ease, width 0.16s ease;
  }
  #search::placeholder { color: var(--iris-muted); }
  #search:focus { width: 186px; border-color: var(--iris-focus); }
  #info {
    color: var(--iris-muted);
    font-family: var(--iris-font-mono);
    font-variant-numeric: tabular-nums;
    font-size: 11.5px;
    font-weight: 500;
  }
  #emptyState {
    flex: 1 1 auto;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 10px;
    padding: 24px;
    text-align: center;
    color: var(--iris-muted);
  }
  #emptyState p { margin: 0; max-width: 420px; font-size: 13px; }
  /* 24x24px blueprint dot-grid canvas (DESIGN_SYSTEM.md §7 & §11.3). */
  #graph {
    flex: 1 1 auto;
    width: 100%;
    height: 100%;
    min-height: 0;
    display: block;
    cursor: grab;
    background-color: var(--iris-bg);
    background-image: radial-gradient(var(--iris-dot-grid) 1px, transparent 1px);
    background-size: 24px 24px;
  }
  .edge { fill: none; stroke: var(--iris-muted); stroke-opacity: 0.72; stroke-width: 1.5; pointer-events: none; vector-effect: non-scaling-stroke; transition: opacity 0.15s ease; }
  .edge.kind-inheritance { stroke-width: 2.2; stroke-opacity: 0.9; }
  .edge.kind-type-ref { stroke-dasharray: 5 3; }
  .edge.kind-import { stroke-dasharray: 1.5 3; stroke-linecap: round; }
  .halo { fill: none; stroke: var(--iris-danger); stroke-opacity: 0.32; stroke-width: 6; pointer-events: none; vector-effect: non-scaling-stroke; }
  .head { stroke: none; pointer-events: none; }
  .off { display: none; }
  .hit { fill: none; stroke: transparent; stroke-width: 12; pointer-events: stroke; vector-effect: non-scaling-stroke; }
  .hit.open { cursor: pointer; }
  .node { cursor: pointer; stroke: var(--iris-bg); transition: opacity 0.15s ease; }
  .node.cycle { stroke: var(--iris-danger); }
  .node.selected { stroke: var(--iris-focus); }
  .node.file-match { stroke: var(--iris-accent); }
  .node.peer { fill: var(--iris-muted); }
  .entry-ring { fill: none; stroke-opacity: 0.85; pointer-events: none; vector-effect: non-scaling-stroke; transition: opacity 0.15s ease; }
  .reveal-ring { fill: none; stroke: var(--iris-accent); stroke-opacity: 0.95; pointer-events: none; vector-effect: non-scaling-stroke; }
  .reveal-beacon { fill: none; stroke: var(--iris-accent); stroke-opacity: 0; pointer-events: none; vector-effect: non-scaling-stroke; transform-box: fill-box; transform-origin: center; }
  .reveal-beacon.pulse { animation: iris-pulse 1.1s ease-out 3; }
  @keyframes iris-pulse {
    0% { stroke-opacity: 0.88; transform: scale(1); }
    100% { stroke-opacity: 0; transform: scale(2.15); }
  }
  text.peer { font-weight: 600; }
  text.selected-label { font-weight: 700; }
  text { fill: var(--iris-text); text-anchor: middle; pointer-events: none; paint-order: stroke; stroke: var(--iris-bg); stroke-width: 3.5px; stroke-linejoin: round; transition: opacity 0.15s ease; }
  .dim { opacity: 0.16; }
  .neighbor { opacity: 0.78; }
  .skip { opacity: 0.36; }
  .dense .skip { opacity: 0.14; }
  .dense .edge { stroke-opacity: 0.56; }
  .skip.near, .dense .skip.near { opacity: 1; }
  .skip.dim, .dense .skip.dim { opacity: 0.08; }
  .band-bg { fill: var(--iris-text); fill-opacity: 0.025; pointer-events: none; }
  .band-bg.band-alt { fill-opacity: 0.045; }
  .band-bg.band-active { fill-opacity: 0.085; }
  .band-line { stroke: var(--iris-border); stroke-opacity: 0.85; stroke-dasharray: 4 4; pointer-events: none; vector-effect: non-scaling-stroke; }
  .band-label { fill: var(--iris-text); fill-opacity: 0.72; font-size: 12px; font-weight: 600; stroke: none; pointer-events: all; cursor: pointer; }
  .band-label:hover, .band-label.active { fill: var(--iris-text-strong); fill-opacity: 1; }
  text.via { fill-opacity: 0.55; stroke-width: 2px; stroke-opacity: 0.8; }
  .busy text.via { display: none; }
  .busy text.via.near { display: block; }
  .quiet text { display: none; }
  .quiet text.near, .quiet text.selected-label { display: block; }
  #legend { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  #legend span { display: inline-flex; gap: 4px; align-items: center; font-size: 11.5px; color: var(--iris-muted); }
  #legend i { width: 8px; height: 8px; border-radius: 999px; flex-shrink: 0; }
  #legend i.cycle { box-sizing: border-box; border: 2px solid var(--iris-danger); }
  #legend i.entry { box-sizing: border-box; border: 1.5px solid var(--iris-text); background: var(--iris-text); }
  #legend svg { width: 12px; height: 12px; fill: var(--iris-text); }
  #legend button.link, #legend button.layer {
    display: inline-flex;
    gap: 4px;
    align-items: center;
    height: 22px;
    padding: 0 6px;
    border-radius: var(--iris-radius-xs);
    color: var(--iris-text);
    background: transparent;
    border: 1px solid transparent;
  }
  #legend button.link[aria-pressed="false"] { opacity: 0.45; text-decoration: line-through; }
  #legend button.layer[aria-pressed="true"] { border-color: var(--iris-focus); background: var(--iris-surface-alt); color: var(--iris-text); }
  #legend button.link:hover, #legend button.layer:hover { border-color: var(--iris-border); }
  #legend button.link svg { width: 30px; height: 12px; fill: none; }
  .dir-group { display: inline-flex; gap: 4px; }
  /* Flat docked inspector for Graph & DSM modes (hidden in Architecture/TypeArch where .arch-selection owns details). */
  #relations {
    position: absolute;
    right: 0;
    bottom: 0;
    z-index: 25;
    max-width: min(460px, 60vw);
    max-height: 45vh;
    overflow: auto;
    padding: 10px 12px;
    line-height: 1.5;
    background: var(--iris-surface);
    border-top: 1px solid var(--iris-border);
    border-left: 1px solid var(--iris-border);
  }
  #relations:empty { display: none; }
  #relations .rel-head, .arch-selection .rel-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 4px; flex-wrap: wrap; }
  #relations .rel-actions, .arch-selection .rel-actions { display: inline-flex; gap: 4px; flex-shrink: 0; flex-wrap: wrap; }
  #relations .rel-btn, .arch-selection .rel-btn { height: 22px; padding: 0 7px; font-size: 11px; border-radius: var(--iris-radius-xs); }
  #relations .rel-file, .arch-selection .rel-file {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin: 4px 0 6px;
    padding: 4px 8px;
    border-radius: var(--iris-radius-sm);
    font-family: var(--iris-font-mono);
    font-size: 11px;
    background: var(--iris-surface-alt);
    border: 1px solid var(--iris-border);
  }
  #relations .rel-file span, .arch-selection .rel-file span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #relations b, .arch-selection b { display: block; word-break: break-word; font-family: var(--iris-font-mono); font-size: 12px; }
  #relations .verb, .arch-selection .verb { color: var(--iris-muted); }
  #relations .hint, .arch-selection .hint { color: var(--iris-muted); font-size: 11.5px; }
  .rel-flag { display: inline-flex; align-items: center; color: var(--iris-danger); margin-left: 2px; vertical-align: -2px; }
  #umlToggle, #compactToggle, #transitiveToggle, #hubsToggle, #archLinksToggle {
    display: inline-flex;
    gap: 5px;
    align-items: center;
    cursor: pointer;
    font-size: 12px;
    color: var(--iris-text);
  }
  #viewMode, #archPattern, #typeGroupBy, #egoSelect {
    color: var(--iris-dropdown-fg);
    background: var(--iris-dropdown-bg);
    border: 1px solid var(--iris-dropdown-border);
    border-radius: var(--iris-radius-sm);
    height: 26px;
    padding: 0 8px;
    font-family: var(--iris-font-sans);
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    transition: border-color 0.14s ease;
  }
  #viewMode:focus, #archPattern:focus, #typeGroupBy:focus, #egoSelect:focus { border-color: var(--iris-focus); }
  #backModules {
    font-weight: 600;
    background: var(--iris-surface-alt);
    border: 1px solid var(--iris-border);
    color: var(--iris-text);
  }
  #backModules:hover { border-color: var(--iris-focus); }
  #crumb {
    font-family: var(--iris-font-mono);
    font-size: 11.5px;
    font-weight: 600;
    color: var(--iris-text);
    padding: 2px 7px;
    border-radius: var(--iris-radius-xs);
    background: var(--iris-surface-alt);
    border: 1px solid var(--iris-border);
    max-width: 240px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  #displayMenu { position: relative; }
  #displayMenu > summary {
    list-style: none;
    color: var(--iris-btn-sec-fg);
    background: var(--iris-btn-sec-bg);
    border: 1px solid var(--iris-border);
    border-radius: var(--iris-radius-sm);
    height: 26px;
    padding: 0 9px;
    cursor: pointer;
    user-select: none;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-weight: 500;
    font-size: 12px;
    transition: border-color 0.14s ease;
  }
  #displayMenu > summary::-webkit-details-marker { display: none; }
  #displayMenu[open] > summary, #displayMenu.has-active > summary { border-color: var(--iris-focus); }
  .menu-pop {
    position: absolute;
    top: calc(100% + 4px);
    left: 0;
    min-width: 224px;
    z-index: 40;
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    background: var(--iris-surface);
    border: 1px solid var(--iris-border);
    border-radius: var(--iris-radius-md);
  }
  .menu-row { display: flex; align-items: center; gap: 6px; padding-bottom: 6px; border-bottom: 1px solid var(--iris-border); }
  .arch-tile.file-match rect:first-of-type { stroke: var(--iris-accent); stroke-width: 2; }
  .arch-tile text.tile-kind { font-size: 9.5px; font-weight: 700; text-anchor: middle; pointer-events: none; stroke: none; }
  .arch-tile rect.tile-kind-bg { fill: var(--iris-surface-alt); stroke-width: 1; pointer-events: none; }
  .arch-hint-box {
    padding: 9px 11px;
    border-radius: var(--iris-radius-md);
    font-size: 11.5px;
    color: var(--iris-muted);
    background: var(--iris-surface-alt);
    border: 1px solid var(--iris-border);
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-bottom: 10px;
  }
  /* Architecture View (D-076) inside flex-column workspace. */
  #arch { flex: 1 1 auto; min-height: 0; display: flex; overflow: hidden; background: var(--iris-bg); }
  .arch-canvas {
    flex: 1 1 auto;
    min-width: 0;
    overflow: auto;
    padding: 16px 20px 32px;
    background-color: var(--iris-bg);
    background-image: radial-gradient(var(--iris-dot-grid) 1px, transparent 1px);
    background-size: 24px 24px;
  }
  .arch-svg { display: block; margin: 0 auto; max-width: 100%; height: auto; overflow: visible; }
  .arch-zone-bg { stroke-width: 1.5; transition: opacity 0.15s ease; }
  .arch-zone-bg.unassigned { stroke-dasharray: 5 4; }
  .arch-zone-title { font-size: 12.5px; font-weight: 700; text-anchor: start; stroke: none; pointer-events: none; }
  .arch-zone-count { font-size: 10.5px; font-weight: 500; text-anchor: end; fill: var(--iris-muted); stroke: none; pointer-events: none; font-family: var(--iris-font-mono); font-variant-numeric: tabular-nums; }
  .arch-zone-collapse { font-size: 10.5px; font-weight: 600; text-anchor: end; fill: var(--iris-accent); stroke: none; pointer-events: all; cursor: pointer; }
  .arch-zone-collapse:hover { text-decoration: underline; }
  .arch-flow-arrow { fill: none; stroke: var(--iris-muted); stroke-opacity: 0.45; stroke-width: 1.5; stroke-dasharray: 3 3; pointer-events: none; }
  .arch-flow-head { fill: var(--iris-muted); fill-opacity: 0.55; pointer-events: none; }
  .arch-tile { cursor: pointer; transition: opacity 0.15s ease; }
  .arch-tile rect { fill: var(--iris-surface); stroke: var(--iris-border); stroke-width: 1.2; transition: stroke 0.14s ease, fill 0.14s ease; }
  .arch-tile:hover rect { stroke: var(--iris-focus); fill: var(--iris-surface-alt); }
  .arch-tile.selected rect { stroke: var(--iris-focus); stroke-width: 2; fill: var(--iris-surface-alt); }
  .arch-tile.has-violation rect { stroke: var(--iris-danger); }
  .arch-tile.folder-chip rect { stroke-dasharray: 4 3; fill: var(--iris-surface-alt); }
  .arch-tile text { font-size: 11.5px; font-weight: 500; text-anchor: start; stroke: none; pointer-events: none; fill: var(--iris-text); }
  .arch-tile.selected text { font-weight: 700; }
  .arch-tile rect.tile-badge-bg { fill: var(--iris-badge-bg); stroke: var(--iris-danger); stroke-width: 1; }
  .arch-tile .tile-badge { font-size: 9.5px; font-weight: 700; text-anchor: middle; fill: var(--iris-badge-fg); font-family: var(--iris-font-mono); font-variant-numeric: tabular-nums; }
  .arch-dim { opacity: 0.28; }
  .arch-edge { fill: none; pointer-events: none; transition: opacity 0.15s ease; }
  .arch-edge.normal { stroke: var(--iris-muted); stroke-opacity: 0.46; stroke-width: 1.3; }
  .arch-edge.normal.near { stroke: var(--iris-accent); stroke-opacity: 0.92; stroke-width: 1.9; }
  .arch-edge.violation { stroke: var(--iris-danger); stroke-opacity: 0.88; stroke-width: 2; stroke-dasharray: 6 3; }
  .arch-edge.violation.hl { stroke-opacity: 1; stroke-width: 2.6; stroke-dasharray: none; }
  .arch-edge-head.normal { fill: var(--iris-muted); fill-opacity: 0.55; pointer-events: none; }
  .arch-edge-head.normal.near { fill: var(--iris-accent); fill-opacity: 0.95; }
  .arch-edge-head.violation { fill: var(--iris-danger); fill-opacity: 0.95; pointer-events: none; }
  .arch-panel {
    width: 310px;
    min-width: 250px;
    max-width: 38vw;
    flex: 0 0 auto;
    overflow-y: auto;
    padding: 12px 14px 24px;
    border-left: 1px solid var(--iris-border);
    background: var(--iris-surface);
  }
  .arch-selection {
    padding: 8px 10px;
    margin-bottom: 10px;
    border-radius: var(--iris-radius-md);
    border: 1px solid var(--iris-border);
    background: var(--iris-bg);
    line-height: 1.45;
    font-size: 12px;
  }
  .arch-selection:empty { display: none; }
  .arch-panel-head { display: flex; flex-direction: column; gap: 6px; padding-bottom: 10px; margin-bottom: 10px; border-bottom: 1px solid var(--iris-border); }
  .arch-panel-title { font-size: 13px; font-weight: 700; display: flex; align-items: center; justify-content: space-between; gap: 6px; color: var(--iris-text); letter-spacing: -0.01em; }
  .arch-panel-meta { font-family: var(--iris-font-mono); font-variant-numeric: tabular-nums; font-size: 11px; color: var(--iris-muted); }
  .arch-panel-actions { display: flex; gap: 6px; flex-wrap: wrap; }
  .arch-v-list { display: flex; flex-direction: column; gap: 6px; }
  .arch-v-item {
    padding: 8px 10px;
    border-radius: var(--iris-radius-md);
    border: 1px solid var(--iris-border);
    background: var(--iris-bg);
    cursor: pointer;
    transition: border-color 0.14s ease, background-color 0.14s ease;
  }
  .arch-v-item:hover, .arch-v-item.active { border-color: var(--iris-danger); background: var(--iris-surface-alt); }
  .arch-v-route { font-family: var(--iris-font-mono); font-size: 11.5px; font-weight: 600; word-break: break-word; color: var(--iris-text); }
  .arch-v-meta { font-size: 11px; color: var(--iris-muted); margin-top: 3px; }
  .arch-v-btns { display: flex; gap: 4px; flex-wrap: wrap; margin-top: 6px; }
  .arch-v-btns button { height: 22px; padding: 0 7px; font-size: 10.5px; border-radius: var(--iris-radius-xs); }
  .arch-ok {
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 8px 10px;
    border-radius: var(--iris-radius-md);
    font-size: 12px;
    color: var(--iris-text);
    background: var(--iris-surface-alt);
    border: 1px solid var(--iris-border);
  }
  .dot-high { background: var(--iris-layer-domain-stroke); }
  .dot-medium { background: var(--iris-layer-infra-stroke); }
  .dot-low { background: var(--iris-muted); }
  .dot-danger { background: var(--iris-danger); }
  @media (max-width: 780px) {
    #arch { flex-direction: column; }
    .arch-panel { width: 100%; min-width: 0; max-width: none; max-height: 36vh; border-left: 0; border-top: 1px solid var(--iris-border); }
  }
  /* Dependency Structure Matrix (DSM, Stage 29): zero top/left padding prevents cells bleeding past sticky headers. */
  #dsm { flex: 1 1 auto; min-height: 0; overflow: auto; padding: 0 18px 80px 0; background: var(--iris-bg); }
  .dsm-table { border-collapse: separate; border-spacing: 2px; font-size: 11px; }
  .dsm-table th, .dsm-table td { padding: 0; text-align: center; vertical-align: middle; }
  .dsm-corner { position: sticky; top: 0; left: 0; z-index: 4; background: var(--iris-bg); text-align: left !important; padding: 8px 10px !important; color: var(--iris-muted); font-weight: 500; }
  .dsm-col { position: sticky; top: 0; z-index: 3; background: var(--iris-bg); width: 26px; min-width: 26px; max-width: 26px; height: 122px; vertical-align: bottom !important; cursor: pointer; user-select: none; padding-top: 6px !important; }
  .dsm-col > div { writing-mode: vertical-rl; transform: rotate(180deg); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-height: 110px; padding: 4px 2px; margin: 0 auto; color: var(--iris-text); font-family: var(--iris-font-mono); font-size: 11px; font-weight: 500; }
  .dsm-col.cycle > div, .dsm-row.cycle { color: var(--iris-danger); }
  .dsm-row { position: sticky; left: 0; z-index: 2; background: var(--iris-bg); text-align: left !important; white-space: nowrap; padding: 2px 10px 2px 10px !important; cursor: pointer; user-select: none; font-family: var(--iris-font-mono); font-size: 11px; font-weight: 500; max-width: 240px; overflow: hidden; text-overflow: ellipsis; }
  .dsm-idx { display: inline-block; min-width: 20px; text-align: right; margin-right: 6px; color: var(--iris-muted); font-variant-numeric: tabular-nums; }
  .dsm-dot { display: inline-block; width: 6px; height: 6px; border-radius: 999px; margin-right: 6px; vertical-align: middle; }
  .dsm-cell { width: 24px; height: 24px; min-width: 24px; border-radius: var(--iris-radius-xs); font-family: var(--iris-font-mono); font-size: 10px; font-weight: 600; font-variant-numeric: tabular-nums; background: var(--iris-surface); border: 1px solid var(--iris-border); transition: opacity 0.12s ease, outline-color 0.12s ease; }
  .dsm-cell.diag { background: var(--iris-surface-alt); color: var(--iris-muted); }
  .dsm-cell.fwd { background: color-mix(in srgb, var(--iris-accent) 16%, var(--iris-surface)); color: var(--iris-text); cursor: pointer; }
  .dsm-cell.fwd-med { background: color-mix(in srgb, var(--iris-accent) 32%, var(--iris-surface)); color: var(--iris-text-strong); cursor: pointer; }
  .dsm-cell.fwd-hi { background: color-mix(in srgb, var(--iris-accent) 52%, var(--iris-surface)); color: var(--iris-text-strong); border-color: var(--iris-accent); font-weight: 700; cursor: pointer; }
  .dsm-cell.back { background: color-mix(in srgb, var(--iris-danger) 24%, var(--iris-surface)); color: var(--iris-text); cursor: pointer; border-color: var(--iris-danger); }
  .dsm-cell.back-hi { background: color-mix(in srgb, var(--iris-danger) 42%, var(--iris-surface)); color: var(--iris-text); cursor: pointer; border-color: var(--iris-danger); font-weight: 700; }
  .dsm-hl { outline: 1.5px solid var(--iris-focus); outline-offset: -1px; }
  .dsm-cross { background-color: var(--iris-surface-alt); }
  .dsm-row.dsm-cross, .dsm-col.dsm-cross { background: var(--iris-surface-alt); }
  .dsm-row.dsm-selected, .dsm-col.dsm-selected { background: var(--iris-surface-alt); outline: 1px solid var(--iris-focus); outline-offset: -1px; }
  .dsm-cell.dsm-selected-line { outline: 1px solid color-mix(in srgb, var(--iris-focus) 40%, transparent); outline-offset: -1px; }
  .dsm-cell.dsm-selected-line:not(.fwd):not(.fwd-med):not(.fwd-hi):not(.back):not(.back-hi) { background-color: var(--iris-surface-alt); }
  .dsm-dim { opacity: 0.24; }
  #legend i.dsm-fwd { border-radius: var(--iris-radius-xs); background: color-mix(in srgb, var(--iris-accent) 55%, var(--iris-surface)); }
  #legend i.dsm-back { border-radius: var(--iris-radius-xs); background: color-mix(in srgb, var(--iris-danger) 55%, var(--iris-surface)); }
  #legend i.dsm-diag { border-radius: var(--iris-radius-xs); background: var(--iris-surface-alt); border: 1px solid var(--iris-border); }
  .edge.bundle, .edge.trunk { stroke: var(--iris-muted); stroke-opacity: 0.65; }
  .head.bundle { fill: var(--iris-muted); fill-opacity: 0.85; }
  .badge { cursor: pointer; }
  #legend span.bundle svg { width: 30px; height: 12px; fill: none; }
  .badge circle { fill: var(--iris-surface); stroke: var(--iris-border); stroke-width: 1.3; vector-effect: non-scaling-stroke; }
  .badge text { stroke: none; font-family: var(--iris-font-mono); font-size: 10.5px; font-weight: 600; fill: var(--iris-text); }
  .badge:hover circle { stroke: var(--iris-focus); fill: var(--iris-surface-alt); }
  .node.folder { stroke-dasharray: 3 2; }
  .node.folder:not(.cycle) { stroke: var(--iris-text); }
  [hidden] { display: none !important; }
  .class { cursor: pointer; transition: opacity 0.15s ease; }
  .class .box { fill: var(--iris-surface); stroke-width: 1.4; }
  .class.cycle .box { stroke: var(--iris-danger); stroke-width: 2.2; }
  .class.file-match .box { stroke: var(--iris-focus); stroke-width: 2.2; }
  .class .band { fill-opacity: 0.18; stroke: none; }
  .class .separator { fill: none; stroke-width: 1; }
  .class .row { fill: transparent; stroke: none; }
  .class .row:hover { fill: var(--iris-surface-alt); }
  .class text { text-anchor: start; stroke: none; paint-order: normal; font-family: var(--iris-font-mono); font-size: 11px; pointer-events: none; fill: var(--iris-text); }
  .class text.name { text-anchor: middle; font-weight: 600; font-size: 12px; }
  .class text.stereotype { text-anchor: middle; fill: var(--iris-muted); }
  .class text.abstract { font-style: italic; }
  .class text.static { text-decoration: underline; }
  .class text.more { fill: var(--iris-muted); }
  .edge.kind-uml-generalization, .edge.kind-uml-realization, .edge.kind-uml-embed, .edge.kind-uml-association, .edge.kind-uml-dependency { stroke-width: 1.5; stroke-opacity: 0.9; }
  .edge.kind-uml-realization, .edge.kind-uml-dependency { stroke-dasharray: 6 4; }
  .mark { stroke-width: 1.5; stroke-linejoin: miter; pointer-events: none; vector-effect: non-scaling-stroke; }
  .mark.hollow { fill: var(--iris-surface); }
  .mark.open { fill: none; stroke-linecap: round; }
  text.role { font-size: 10.5px; fill: var(--iris-text); fill-opacity: 0.92; paint-order: stroke; stroke: var(--iris-bg); stroke-width: 4px; stroke-linejoin: round; }
${LAYER_TOKENS.map((color, i) => `  .layer-${i} { fill: ${color}; background: ${color}; }\n  .box-${i} { stroke: ${color}; }`).join("\n")}
${Object.entries(EDGE_COLORS).map(([kind, color]) => `  .kind-${kind} { stroke: ${color}; }\n  .head.kind-${kind} { fill: ${color}; stroke: none; }`).join("\n")}
${Object.entries(UML_COLORS).map(([kind, color]) => `  .kind-${kind} { stroke: ${color}; }\n  .mark.solid.kind-${kind} { fill: ${color}; }`).join("\n")}
</style>
</head>
<body>
<div id="bar"><button id="backModules" title="${escape(strings.backToModulesHint)}" hidden>${ICON_ARROW_LEFT}<span class="btn-lbl">${escape(strings.backToModules)}</span></button><span id="crumb" hidden></span><select id="viewMode" title="${escape(strings.viewModeHint)}"><option value="architecture">${escape(strings.viewArchitecture)}</option><option value="graph">${escape(strings.viewGraph)}</option><option value="dsm">${escape(strings.viewDsm)}</option></select><select id="archPattern" title="${escape(strings.archPatternHint)}" hidden><option value="auto">${escape(strings.archAuto)}</option><option value="layered">${escape(strings.archPatterns.layered)}</option><option value="onion">${escape(strings.archPatterns.onion)}</option><option value="hexagonal">${escape(strings.archPatterns.hexagonal)}</option><option value="mvc">${escape(strings.archPatterns.mvc)}</option><option value="microkernel">${escape(strings.archPatterns.microkernel)}</option><option value="pipeline">${escape(strings.archPatterns.pipeline)}</option></select><select id="typeGroupBy" title="${escape(strings.typeGroupByHint)}" hidden><option value="role">${escape(strings.typeGroupByRole)}</option><option value="file">${escape(strings.typeGroupByFile)}</option></select><span class="search-wrap">${ICON_SCAN}<input id="search" type="search" placeholder="${escape(strings.searchPlaceholder)}" autocomplete="off"></span><label id="archLinksToggle" title="${escape(strings.archAllLinksHint)}" hidden><input type="checkbox" id="archAllLinks"><span> ${escape(strings.archAllLinks)}</span></label><select id="egoSelect" title="${escape(strings.egoSelectHint)}" hidden><option value="all">${escape(strings.egoAll)}</option><option value="1">${escape(strings.ego1)}</option><option value="2">${escape(strings.ego2)}</option><option value="blast">${escape(strings.egoBlast)}</option></select><details id="displayMenu" hidden><summary id="displaySummary" title="${escape(strings.displayMenuHint)}"><span class="btn-lbl">${escape(strings.displayMenu)}</span>${ICON_CHEVRON_DOWN}</summary><div class="menu-pop"><div class="menu-row"><span class="dir-group" id="dirGroup"><button data-dir="top-down" title="${escape(strings.topDownHint)}">${ICON_ARROW_DOWN}<span class="btn-lbl">${escape(strings.topDown)}</span></button><button data-dir="left-right" title="${escape(strings.leftRightHint)}">${ICON_ARROW_RIGHT}<span class="btn-lbl">${escape(strings.leftRight)}</span></button></span></div><label id="compactToggle" title="${escape(strings.compactHint)}"><input type="checkbox" id="compact" checked><span> ${escape(strings.compact)}</span></label><button id="fold" title="${escape(strings.foldHint)}" hidden>${escape(strings.fold)}</button><label id="transitiveToggle" title="${escape(strings.hideTransitiveHint)}"><input type="checkbox" id="transitive"><span> ${escape(strings.hideTransitive)}</span></label><label id="hubsToggle" title="${escape(strings.hideHubsHint)}" hidden><input type="checkbox" id="hubs"><span> ${escape(strings.hideHubs)}</span></label></div></details><span id="info"></span><button id="staleChip" type="button" title="${escape(strings.staleUpdateHint)}" hidden><span class="iris-status-dot dot-medium"></span><span class="btn-lbl">${escape(strings.staleUpdate)}</span></button></div>
<div id="workspace">
  <div id="emptyState" hidden><p id="emptyText">${escape(strings.noData)}</p><button id="analyzeEmptyBtn" class="btn-primary" type="button">${escape(strings.analyzeWorkspace)}</button></div>
  <svg id="graph"></svg>
  <div id="dsm" hidden></div>
  <div id="arch" hidden></div>
  <div id="relations"></div>
</div>
<div id="legendBar" hidden><div id="legend" data-colors="${LAYER_TOKENS.length}"></div></div>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
}

function escape(text: string): string {
  return text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}
