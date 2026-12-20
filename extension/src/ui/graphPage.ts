// The graph page without the VS Code API, so that it can also be rendered outside the editor for screenshots.
import type { GraphStrings } from "./graphStrings";
import type { Locale } from "../core/l10n";

// Unified AINE / Iris 5-layer palette (DESIGN_SYSTEM.md §3.5) + extended depth accents.
const LAYER_COLORS = ["#6366f1", "#0ea5e9", "#10b981", "#f59e0b", "#94a3b8", "#06b6d4", "#8b5cf6", "#64748b"];
// One color per kind of dependency in the facts contract.
const EDGE_COLORS: Record<string, string> = { inheritance: "#8b5cf6", call: "#f59e0b", "type-ref": "#06b6d4", import: "#10b981" };
// Relations of the class diagram (spec/structure.md): the line and its ends say the kind, the color follows the graph's.
const UML_COLORS: Record<string, string> = {
  "uml-generalization": "#8b5cf6", "uml-realization": "#8b5cf6", "uml-embed": "#6366f1", "uml-association": "#06b6d4", "uml-dependency": "#94a3b8",
};

const IRIS_BRAND_SVG = `<svg class="iris-mark" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5.2 15.8A8 8 0 0 1 15.8 5.2" stroke="#3b82f6" stroke-width="1.9" stroke-linecap="round"/><path d="M18.8 8.2A8 8 0 0 1 8.2 18.8" stroke="#06b6d4" stroke-width="1.9" stroke-linecap="round"/><circle cx="12" cy="12" r="3.2" stroke="#06b6d4" stroke-width="1.8"/></svg>`;

/** The HTML of the graph page; `script` is the URI of media/graph.js as the page may load it. */
export function graphPage(nonce: string, script: string, strings: GraphStrings, locale: Locale): string {
  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<title>Iris — Architecture &amp; Dependency Graph</title>
<style nonce="${nonce}">
  /* AINE / Iris Design System tokens: Technical Blueprint Dark (default) & Crisp Daylight Light. */
  :root, body {
    --bg: #0b1220;
    --surface: #111a2e;
    --surface-alt: #17233b;
    --border: #1e2d4a;
    --text: #eef4ff;
    --muted: #8ea0bd;
    --accent: #3b82f6;
    --accent-hover: #60a5fa;
    --iris-cyan: #06b6d4;
    --iris-cyan-hover: #22d3ee;
    --danger: #f87171;
    --emerald: #34d399;
    --amber: #fbbf24;
    --shadow-sm: 0 1px 2px rgba(2, 6, 23, 0.35);
    --shadow-md: 0 10px 28px rgba(2, 6, 23, 0.55);
    --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
    --font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  body.vscode-light {
    --bg: #f7f8fa;
    --surface: #ffffff;
    --surface-alt: #f1f5f9;
    --border: #e2e8f0;
    --text: #0f172a;
    --muted: #64748b;
    --accent: #3b82f6;
    --accent-hover: #2563eb;
    --iris-cyan: #06b6d4;
    --iris-cyan-hover: #0891b2;
    --danger: #ef4444;
    --emerald: #10b981;
    --amber: #d97706;
    --shadow-sm: 0 1px 2px rgba(15, 23, 42, 0.05);
    --shadow-md: 0 8px 24px rgba(15, 23, 42, 0.08);
  }
  html, body { height: 100%; margin: 0; overflow: hidden; color: var(--text); background: var(--bg); font: 12.5px var(--font-sans); }
  #bar { position: fixed; top: 10px; left: 12px; right: 12px; z-index: 30; padding: 7px 12px; display: flex; flex-wrap: wrap; gap: 6px 8px; align-items: center;
    background: var(--surface); border: 1px solid var(--border); border-radius: 12px; box-shadow: var(--shadow-md); }
  .iris-brand { display: inline-flex; align-items: center; gap: 6px; padding-right: 6px; margin-right: 2px; border-right: 1px solid var(--border); font-weight: 700; font-size: 13px; letter-spacing: -0.01em; color: var(--text); user-select: none; }
  .iris-mark { width: 18px; height: 18px; flex-shrink: 0; display: block; }
  button { color: var(--text); background: var(--surface-alt); border: 1px solid var(--border); border-radius: 8px; padding: 4px 10px; cursor: pointer; font: 500 12px var(--font-sans); transition: background-color .14s ease, border-color .14s ease, color .14s ease; }
  button:hover:not(:disabled) { border-color: var(--iris-cyan); background: color-mix(in srgb, var(--iris-cyan) 12%, var(--surface-alt)); }
  button[aria-pressed="true"] { color: #fff; background: var(--accent); border-color: var(--accent); }
  button:disabled { opacity: .45; cursor: not-allowed; }
  #search { color: var(--text); background: var(--bg); border: 1px solid var(--border); border-radius: 8px; padding: 4px 9px; font: 12.5px var(--font-sans); width: 150px; outline: none; transition: border-color .15s ease, width .16s ease, box-shadow .15s ease; }
  #search::placeholder { color: var(--muted); }
  #search:focus { width: 188px; border-color: var(--accent); box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.18); }
  #info { color: var(--muted); font: 500 11.5px var(--font-mono); }
  #graph { width: 100%; height: 100%; display: block; cursor: grab; background: var(--bg);
    background-image: radial-gradient(color-mix(in srgb, var(--muted) 22%, transparent) 1px, transparent 1px);
    background-size: 20px 20px; }
  .edge { fill: none; stroke: var(--muted); stroke-opacity: .72; stroke-width: 1.5; pointer-events: none; vector-effect: non-scaling-stroke; transition: opacity .15s ease; }
  /* The kind of a link reads from its line, not from color alone: thick for inheritance, dashed for type use, dotted for imports. */
  .edge.kind-inheritance { stroke-width: 2.2; stroke-opacity: .9; }
  .edge.kind-type-ref { stroke-dasharray: 5 3; }
  .edge.kind-import { stroke-dasharray: 1.5 3; stroke-linecap: round; }
  .halo { fill: none; stroke: var(--danger); stroke-opacity: .35; stroke-width: 7; pointer-events: none; vector-effect: non-scaling-stroke; }
  /* A compact filled arrowhead pointing to what is inherited, called or used (D-070). */
  .head { stroke: none; pointer-events: none; }
  .off { display: none; }
  .hit { fill: none; stroke: transparent; stroke-width: 12; pointer-events: stroke; vector-effect: non-scaling-stroke; }
  .hit.open { cursor: pointer; }
  .node { cursor: pointer; stroke: var(--bg); filter: drop-shadow(0 2px 4px rgba(2, 6, 23, .32)); transition: opacity .15s ease; }
  .node.cycle { stroke: var(--danger); }
  .node.selected { stroke: var(--iris-cyan); filter: drop-shadow(0 0 8px color-mix(in srgb, var(--iris-cyan) 65%, transparent)); }
  .node.file-match { stroke: var(--accent); filter: drop-shadow(0 0 6px color-mix(in srgb, var(--accent) 55%, transparent)); }
  .node.peer { fill: var(--muted); }
  .entry-ring { fill: none; stroke-opacity: .85; pointer-events: none; vector-effect: non-scaling-stroke; transition: opacity .15s ease; }
  .reveal-ring { fill: none; stroke: var(--iris-cyan); stroke-opacity: .95; pointer-events: none; vector-effect: non-scaling-stroke; }
  .reveal-beacon { fill: none; stroke: var(--iris-cyan); stroke-opacity: 0; pointer-events: none; vector-effect: non-scaling-stroke; transform-box: fill-box; transform-origin: center; }
  .reveal-beacon.pulse { animation: nomos-pulse 1.1s ease-out 3; }
  @keyframes nomos-pulse {
    0% { stroke-opacity: .88; transform: scale(1); }
    100% { stroke-opacity: 0; transform: scale(2.15); }
  }
  text.peer { font-weight: 600; }
  text.selected-label { font-weight: 700; }
  text { fill: var(--text); text-anchor: middle; pointer-events: none; paint-order: stroke; stroke: var(--bg); stroke-width: 3.5px; stroke-linejoin: round; transition: opacity .15s ease; }
  .dim { opacity: .14; }
  .neighbor { opacity: .75; }
  /* Edges skipping more than one level stay quiet until a connected node or level is focused (D-070). */
  .skip { opacity: .22; }
  .dense .skip { opacity: .08; }
  .dense .edge { stroke-opacity: .52; }
  .skip.near, .dense .skip.near { opacity: 1; }
  .skip.dim, .dense .skip.dim { opacity: .05; }
  /* Level bands behind the graph (D-070). */
  .band-bg { fill: var(--text); fill-opacity: .025; pointer-events: none; }
  .band-bg.band-alt { fill-opacity: .045; }
  .band-bg.band-active { fill-opacity: .085; }
  .band-line { stroke: var(--border); stroke-opacity: .7; stroke-dasharray: 4 4; pointer-events: none; vector-effect: non-scaling-stroke; }
  .band-label { fill: var(--muted); font-size: 11px; font-weight: 600; stroke: none; pointer-events: all; cursor: pointer; }
  .band-label:hover, .band-label.active { fill: var(--text); }
  /* The types a line reaches in a folded module: present, but quieter than the names of nodes. */
  text.via { fill-opacity: .55; stroke-width: 2px; stroke-opacity: .8; }
  .busy text.via { display: none; }
  .busy text.via.near { display: block; }
  .quiet text { display: none; }
  .quiet text.near, .quiet text.selected-label { display: block; }
  #legend { display: flex; gap: 8px; flex-wrap: wrap; }
  #legend span { display: flex; gap: 4px; align-items: center; font-size: 11.5px; color: var(--muted); }
  #legend i { width: 10px; height: 10px; border-radius: 50%; }
  #legend i.cycle { box-sizing: border-box; border: 2px solid var(--danger); }
  #legend i.entry { box-sizing: border-box; border: 1.5px solid var(--text); background: transparent; box-shadow: inset 0 0 0 2px var(--bg); background-color: var(--text); }
  #legend svg { width: 12px; height: 12px; fill: var(--text); }
  #legend button.link, #legend button.layer { display: flex; gap: 4px; align-items: center; padding: 2px 6px; color: var(--text); background: transparent; border: 1px solid transparent; }
  #legend button.link[aria-pressed="false"] { opacity: .45; text-decoration: line-through; }
  #legend button.layer[aria-pressed="true"] { border-color: var(--accent); background: var(--surface-alt); }
  #legend button.link:hover, #legend button.layer:hover { border-color: var(--border); }
  #legend button.link svg { width: 30px; height: 12px; fill: none; }
  .dir-group { display: inline-flex; gap: 3px; }
  /* Bottom right floating island inspector for selected node relations. */
  #relations { position: fixed; right: 14px; bottom: 14px; max-width: min(460px, 60vw); max-height: 45vh; overflow: auto; padding: 12px 14px; line-height: 1.55;
    background: var(--surface); border: 1px solid var(--border); border-radius: 14px; box-shadow: var(--shadow-md); }
  #relations:empty { display: none; }
  #relations .rel-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 4px; }
  #relations .rel-actions { display: inline-flex; gap: 4px; flex-shrink: 0; }
  #relations .rel-btn { padding: 2px 8px; font-size: 11px; border-radius: 6px; }
  #relations .rel-file { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 4px 0 6px; padding: 5px 8px; border-radius: 8px; font: 11px var(--font-mono);
    background: color-mix(in srgb, var(--iris-cyan) 12%, var(--surface-alt)); border: 1px solid color-mix(in srgb, var(--iris-cyan) 36%, transparent); }
  #relations .rel-file span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #relations b { display: block; word-break: break-word; font-family: var(--font-mono); }
  #relations .verb { color: var(--muted); }
  #relations .hint { color: var(--muted); }
  #umlToggle, #compactToggle, #transitiveToggle, #hubsToggle, #archLinksToggle { display: flex; gap: 5px; align-items: center; cursor: pointer; font-size: 12px; color: var(--text); }
  #viewMode, #archPattern, #typeGroupBy, #egoSelect { color: var(--text); background: var(--bg); border: 1px solid var(--border); border-radius: 8px; padding: 4px 9px; font: 500 12px var(--font-sans); cursor: pointer; outline: none; transition: border-color .14s ease; }
  #viewMode:focus, #archPattern:focus, #typeGroupBy:focus, #egoSelect:focus { border-color: var(--accent); box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.16); }
  #backModules { font-weight: 600; background: color-mix(in srgb, var(--iris-cyan) 14%, var(--surface-alt)); border: 1px solid color-mix(in srgb, var(--iris-cyan) 42%, transparent); color: var(--text); }
  #backModules:hover { background: color-mix(in srgb, var(--iris-cyan) 24%, var(--surface-alt)); }
  #crumb { font: 600 12px var(--font-mono); color: var(--text); padding: 3px 8px; border-radius: 6px; background: var(--surface-alt); border: 1px solid var(--border); max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #displayMenu { position: relative; }
  #displayMenu > summary { list-style: none; color: var(--text); background: var(--surface-alt); border: 1px solid var(--border); border-radius: 8px; padding: 4px 10px; cursor: pointer; user-select: none; display: inline-flex; align-items: center; gap: 5px; font-weight: 500; font-size: 12px; transition: border-color .14s ease; }
  #displayMenu > summary::-webkit-details-marker { display: none; }
  #displayMenu > summary::after { content: "▾"; font-size: 10px; opacity: .75; }
  #displayMenu[open] > summary { border-color: var(--accent); }
  #displayMenu.has-active > summary { border-color: var(--iris-cyan); }
  .menu-pop { position: absolute; top: calc(100% + 6px); left: 0; min-width: 224px; z-index: 40; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px;
    background: var(--surface); border: 1px solid var(--border); border-radius: 10px; box-shadow: var(--shadow-md); }
  .menu-row { display: flex; align-items: center; gap: 6px; padding-bottom: 6px; border-bottom: 1px solid var(--border); }
  .arch-tile.file-match rect:first-of-type { stroke: var(--iris-cyan); stroke-width: 2.2; fill: color-mix(in srgb, var(--iris-cyan) 14%, var(--surface)); }
  .arch-tile text.tile-kind { font-size: 9.5px; font-weight: 700; text-anchor: middle; fill: #fff; pointer-events: none; stroke: none; }
  .arch-tile rect.tile-kind-bg { stroke: none !important; pointer-events: none; }
  .arch-hint-box { padding: 9px 11px; border-radius: 10px; font-size: 11.5px; color: var(--muted); background: var(--surface-alt); border: 1px solid var(--border); display: flex; flex-direction: column; gap: 6px; margin-bottom: 10px; }
  /* Architecture View (Stage 33, D-076) styled to AINE Drill-down. */
  #arch { position: fixed; left: 0; right: 0; bottom: 0; top: 58px; display: flex; overflow: hidden; background: var(--bg); }
  .arch-canvas { flex: 1 1 auto; overflow: auto; padding: 16px 20px 80px; box-sizing: border-box;
    background-image: radial-gradient(color-mix(in srgb, var(--muted) 20%, transparent) 1px, transparent 1px);
    background-size: 20px 20px; }
  .arch-svg { display: block; margin: 0 auto; overflow: visible; }
  .arch-zone-bg { fill-opacity: .14; stroke-width: 1.5; stroke-opacity: .72; transition: fill-opacity .15s ease, stroke-opacity .15s ease; }
  body.vscode-light .arch-zone-bg { fill-opacity: .09; stroke-opacity: .65; }
  .arch-zone-bg.unassigned { fill-opacity: .06; stroke-dasharray: 5 4; stroke-opacity: .42; }
  .arch-zone-title { font-size: 12.5px; font-weight: 700; text-anchor: start; stroke: none; pointer-events: none; }
  .arch-zone-count { font-size: 10.5px; font-weight: 500; text-anchor: end; fill: var(--muted); stroke: none; pointer-events: none; font-family: var(--font-mono); }
  .arch-zone-collapse { font-size: 10.5px; font-weight: 600; text-anchor: end; fill: var(--accent); stroke: none; pointer-events: all; cursor: pointer; }
  .arch-zone-collapse:hover { text-decoration: underline; }
  .arch-flow-arrow { fill: none; stroke: var(--muted); stroke-opacity: .45; stroke-width: 1.5; stroke-dasharray: 3 3; pointer-events: none; }
  .arch-flow-head { fill: var(--muted); fill-opacity: .55; pointer-events: none; }
  .arch-tile { cursor: pointer; transition: opacity .15s ease; }
  .arch-tile rect { fill: var(--surface); stroke: var(--border); stroke-width: 1.2; transition: stroke .14s ease, fill .14s ease; }
  .arch-tile:hover rect { stroke: var(--iris-cyan); fill: color-mix(in srgb, var(--iris-cyan) 9%, var(--surface)); }
  .arch-tile.selected rect { stroke: var(--accent); stroke-width: 2.2; fill: color-mix(in srgb, var(--accent) 14%, var(--surface)); filter: drop-shadow(0 0 7px color-mix(in srgb, var(--accent) 45%, transparent)); }
  .arch-tile.has-violation rect { stroke: color-mix(in srgb, var(--danger) 75%, transparent); }
  .arch-tile.folder-chip rect { stroke-dasharray: 4 3; fill: var(--surface-alt); }
  .arch-tile text { font-size: 11.5px; font-weight: 500; text-anchor: start; stroke: none; pointer-events: none; fill: var(--text); }
  .arch-tile.selected text { font-weight: 700; }
  .arch-tile rect.tile-badge-bg { fill: var(--danger); stroke: none; }
  .arch-tile .tile-badge { font-size: 9.5px; font-weight: 700; text-anchor: middle; fill: #fff; }
  .arch-dim { opacity: .28; }
  .arch-edge { fill: none; pointer-events: none; transition: opacity .15s ease; }
  .arch-edge.normal { stroke: var(--muted); stroke-opacity: .46; stroke-width: 1.3; }
  .arch-edge.normal.near { stroke: var(--iris-cyan); stroke-opacity: .92; stroke-width: 1.9; }
  .arch-edge.violation { stroke: var(--danger); stroke-opacity: .88; stroke-width: 2.1; stroke-dasharray: 6 3; }
  .arch-edge.violation.hl { stroke-opacity: 1; stroke-width: 3; stroke-dasharray: none; }
  .arch-edge-head.normal { fill: var(--muted); fill-opacity: .55; pointer-events: none; }
  .arch-edge-head.normal.near { fill: var(--iris-cyan); fill-opacity: .95; }
  .arch-edge-head.violation { fill: var(--danger); fill-opacity: .95; pointer-events: none; }
  .arch-panel { width: 320px; min-width: 260px; max-width: 38vw; flex: 0 0 auto; overflow-y: auto; padding: 14px 16px 80px; box-sizing: border-box;
    border-left: 1px solid var(--border); background: var(--surface); }
  .arch-panel-head { display: flex; flex-direction: column; gap: 6px; padding-bottom: 10px; margin-bottom: 10px; border-bottom: 1px solid var(--border); }
  .arch-panel-title { font-size: 13.5px; font-weight: 700; display: flex; align-items: center; justify-content: space-between; gap: 6px; color: var(--text); }
  .arch-panel-meta { font: 11px var(--font-mono); color: var(--muted); }
  .arch-conf { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 10px; font-weight: 600; }
  .arch-conf.high { background: color-mix(in srgb, var(--emerald) 18%, transparent); color: var(--emerald); }
  .arch-conf.medium { background: color-mix(in srgb, var(--amber) 18%, transparent); color: var(--amber); }
  .arch-conf.low { background: var(--surface-alt); color: var(--muted); }
  .arch-panel-actions { display: flex; gap: 6px; flex-wrap: wrap; }
  .arch-v-list { display: flex; flex-direction: column; gap: 8px; }
  .arch-v-item { padding: 9px 11px; border-radius: 10px; border: 1px solid color-mix(in srgb, var(--danger) 35%, transparent);
    background: color-mix(in srgb, var(--danger) 7%, var(--bg)); cursor: pointer; transition: border-color .14s ease, background-color .14s ease; }
  .arch-v-item:hover, .arch-v-item.active { border-color: var(--danger); background: color-mix(in srgb, var(--danger) 13%, var(--bg)); }
  .arch-v-route { font: 600 11.5px var(--font-mono); word-break: break-word; color: var(--text); }
  .arch-v-meta { font-size: 11px; color: var(--muted); margin-top: 3px; }
  .arch-v-btns { display: flex; gap: 4px; flex-wrap: wrap; margin-top: 6px; }
  .arch-v-btns button { padding: 2px 7px; font-size: 10.5px; border-radius: 6px; }
  .arch-ok { padding: 10px 12px; border-radius: 10px; font-size: 12px; color: var(--emerald);
    background: color-mix(in srgb, var(--emerald) 12%, transparent); border: 1px solid color-mix(in srgb, var(--emerald) 35%, transparent); }
  .ego-group { display: inline-flex; gap: 2px; align-items: center; }
  .ego-group button { padding: 3px 8px; font-size: 11px; }
  /* Dependency Structure Matrix (DSM, Stage 29). */
  #dsm { position: fixed; left: 0; right: 0; bottom: 0; top: 58px; overflow: auto; padding: 14px 18px 80px; box-sizing: border-box; background: var(--bg); }
  .dsm-table { border-collapse: separate; border-spacing: 2px; font-size: 11px; }
  .dsm-table th, .dsm-table td { padding: 0; text-align: center; vertical-align: middle; }
  .dsm-corner { position: sticky; top: 0; left: 0; z-index: 4; background: var(--bg); text-align: left !important; padding: 4px 8px !important; color: var(--muted); font-weight: 500; }
  .dsm-col { position: sticky; top: 0; z-index: 3; background: var(--bg); width: 26px; min-width: 26px; max-width: 26px; height: 118px; vertical-align: bottom !important; cursor: pointer; user-select: none; }
  .dsm-col > div { writing-mode: vertical-rl; transform: rotate(180deg); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-height: 110px; padding: 4px 2px; margin: 0 auto; color: var(--text); font: 500 11px var(--font-mono); }
  .dsm-col.cycle > div, .dsm-row.cycle { color: var(--danger); }
  .dsm-row { position: sticky; left: 0; z-index: 2; background: var(--bg); text-align: left !important; white-space: nowrap; padding: 2px 10px 2px 6px !important; cursor: pointer; user-select: none; font: 500 11px var(--font-mono); max-width: 240px; overflow: hidden; text-overflow: ellipsis; }
  .dsm-idx { display: inline-block; min-width: 20px; text-align: right; margin-right: 6px; color: var(--muted); font-variant-numeric: tabular-nums; }
  .dsm-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 6px; vertical-align: middle; }
  .dsm-cell { width: 24px; height: 24px; min-width: 24px; border-radius: 5px; font: 600 10px var(--font-mono); font-variant-numeric: tabular-nums; background: var(--surface); border: 1px solid var(--border); transition: opacity .12s ease, outline-color .12s ease; }
  .dsm-cell.diag { background: var(--surface-alt); color: var(--muted); }
  .dsm-cell.fwd { background: color-mix(in srgb, var(--accent) 24%, var(--surface)); color: var(--text); cursor: pointer; }
  .dsm-cell.fwd-med { background: color-mix(in srgb, var(--accent) 48%, var(--surface)); color: #fff; cursor: pointer; }
  .dsm-cell.fwd-hi { background: color-mix(in srgb, var(--iris-cyan) 72%, var(--accent)); color: #fff; cursor: pointer; }
  .dsm-cell.back { background: color-mix(in srgb, var(--danger) 35%, var(--surface)); color: var(--text); cursor: pointer; box-shadow: inset 0 0 0 1px var(--danger); }
  .dsm-cell.back-hi { background: color-mix(in srgb, var(--danger) 72%, var(--surface)); color: #fff; cursor: pointer; box-shadow: inset 0 0 0 1px var(--danger); }
  .dsm-hl { outline: 1.5px solid var(--iris-cyan); outline-offset: -1px; }
  .dsm-cross { background-color: var(--surface-alt); }
  .dsm-row.dsm-cross, .dsm-col.dsm-cross { background: var(--surface-alt); }
  .dsm-row.dsm-selected, .dsm-col.dsm-selected { background: color-mix(in srgb, var(--accent) 22%, var(--surface)); box-shadow: inset 0 0 0 1.5px var(--accent); }
  .dsm-cell.dsm-selected-line { outline: 1px solid color-mix(in srgb, var(--accent) 36%, transparent); outline-offset: -1px; }
  .dsm-cell.dsm-selected-line:not(.fwd):not(.fwd-med):not(.fwd-hi):not(.back):not(.back-hi) { background-color: color-mix(in srgb, var(--accent) 12%, var(--surface)); }
  .dsm-dim { opacity: .24; }
  #legend i.dsm-fwd { border-radius: 3px; background: color-mix(in srgb, var(--accent) 60%, var(--surface)); }
  #legend i.dsm-back { border-radius: 3px; background: color-mix(in srgb, var(--danger) 68%, var(--surface)); }
  #legend i.dsm-diag { border-radius: 3px; background: var(--surface-alt); border: 1px solid var(--border); }
  /* The compact view (D-064): a bundle and a trunk are neutral lines, as thick as what they hold; the badge counts the links. */
  .edge.bundle, .edge.trunk { stroke: var(--muted); stroke-opacity: .65; }
  .head.bundle { fill: var(--muted); fill-opacity: .85; }
  .badge { cursor: pointer; }
  #legend span.bundle svg { width: 30px; height: 12px; fill: none; }
  .badge circle { fill: var(--surface); stroke: var(--border); stroke-width: 1.3; vector-effect: non-scaling-stroke; }
  .badge text { stroke: none; font: 600 10.5px var(--font-mono); fill: var(--text); }
  .badge:hover circle { stroke: var(--iris-cyan); fill: var(--surface-alt); }
  .node.folder { stroke-dasharray: 3 2; }
  .node.folder:not(.cycle) { stroke: var(--text); }
  [hidden] { display: none !important; }
  /* A UML class: a box in the surface color, the header tinted with the color of its depth. */
  .class { cursor: pointer; filter: drop-shadow(0 2px 6px rgba(2, 6, 23, .28)); transition: opacity .15s ease; }
  .class .box { fill: var(--surface); stroke-width: 1.5; }
  .class.cycle .box { stroke: var(--danger); stroke-width: 3; }
  .class.file-match .box { stroke: var(--iris-cyan); stroke-width: 2.8; filter: drop-shadow(0 0 6px color-mix(in srgb, var(--iris-cyan) 50%, transparent)); }
  .class .band { fill-opacity: .22; stroke: none; }
  .class .separator { fill: none; stroke-width: 1; }
  .class .row { fill: transparent; stroke: none; }
  .class .row:hover { fill: var(--surface-alt); }
  .class text { text-anchor: start; stroke: none; paint-order: normal; font-family: var(--font-mono); font-size: 11px; pointer-events: none; fill: var(--text); }
  .class text.name { text-anchor: middle; font-weight: 600; font-size: 12px; }
  .class text.stereotype { text-anchor: middle; fill: var(--muted); }
  .class text.abstract { font-style: italic; }
  .class text.static { text-decoration: underline; }
  .class text.more { fill: var(--muted); }
  .edge.kind-uml-generalization, .edge.kind-uml-realization, .edge.kind-uml-embed, .edge.kind-uml-association, .edge.kind-uml-dependency { stroke-width: 1.5; stroke-opacity: .9; }
  .edge.kind-uml-realization, .edge.kind-uml-dependency { stroke-dasharray: 6 4; }
  .mark { stroke-width: 1.5; stroke-linejoin: miter; pointer-events: none; vector-effect: non-scaling-stroke; }
  .mark.hollow { fill: var(--surface); }
  .mark.open { fill: none; stroke-linecap: round; }
  text.role { font-size: 10px; fill-opacity: .85; stroke-width: 2px; }
${LAYER_COLORS.map((color, i) => `  .layer-${i} { fill: ${color}; background: ${color}; }\n  .box-${i} { stroke: ${color}; }`).join("\n")}
${Object.entries(EDGE_COLORS).map(([kind, color]) => `  .kind-${kind} { stroke: ${color}; }\n  .head.kind-${kind} { fill: ${color}; stroke: none; }`).join("\n")}
${Object.entries(UML_COLORS).map(([kind, color]) => `  .kind-${kind} { stroke: ${color}; }\n  .mark.solid.kind-${kind} { fill: ${color}; }`).join("\n")}
</style>
</head>
<body>
<div id="bar"><span class="iris-brand" title="Iris — All In Eye">${IRIS_BRAND_SVG}<span>Iris</span></span><button id="backModules" title="${escape(strings.backToModulesHint)}" hidden>${escape(strings.backToModules)}</button><span id="crumb" hidden></span><select id="viewMode" title="${escape(strings.viewModeHint)}"><option value="architecture">${escape(strings.viewArchitecture)}</option><option value="graph">${escape(strings.viewGraph)}</option><option value="dsm">${escape(strings.viewDsm)}</option></select><select id="archPattern" title="${escape(strings.archPatternHint)}" hidden><option value="auto">${escape(strings.archAuto)}</option><option value="layered">${escape(strings.archPatterns.layered)}</option><option value="onion">${escape(strings.archPatterns.onion)}</option><option value="hexagonal">${escape(strings.archPatterns.hexagonal)}</option><option value="mvc">${escape(strings.archPatterns.mvc)}</option><option value="microkernel">${escape(strings.archPatterns.microkernel)}</option><option value="pipeline">${escape(strings.archPatterns.pipeline)}</option></select><select id="typeGroupBy" title="${escape(strings.typeGroupByHint)}" hidden><option value="role">${escape(strings.typeGroupByRole)}</option><option value="file">${escape(strings.typeGroupByFile)}</option></select><input id="search" type="search" placeholder="${escape(strings.searchPlaceholder)}" autocomplete="off"><label id="archLinksToggle" title="${escape(strings.archAllLinksHint)}" hidden><input type="checkbox" id="archAllLinks"><span> ${escape(strings.archAllLinks)}</span></label><select id="egoSelect" title="${escape(strings.egoSelectHint)}" hidden><option value="all">${escape(strings.egoAll)}</option><option value="1">${escape(strings.ego1)}</option><option value="2">${escape(strings.ego2)}</option><option value="blast">${escape(strings.egoBlast)}</option></select><details id="displayMenu" hidden><summary id="displaySummary" title="${escape(strings.displayMenuHint)}">${escape(strings.displayMenu)}</summary><div class="menu-pop"><div class="menu-row"><span class="dir-group" id="dirGroup"><button data-dir="top-down" title="${escape(strings.topDownHint)}">${escape(strings.topDown)}</button><button data-dir="left-right" title="${escape(strings.leftRightHint)}">${escape(strings.leftRight)}</button></span></div><label id="compactToggle" title="${escape(strings.compactHint)}"><input type="checkbox" id="compact" checked><span> ${escape(strings.compact)}</span></label><button id="fold" title="${escape(strings.foldHint)}" hidden>${escape(strings.fold)}</button><label id="transitiveToggle" title="${escape(strings.hideTransitiveHint)}"><input type="checkbox" id="transitive"><span> ${escape(strings.hideTransitive)}</span></label><label id="hubsToggle" title="${escape(strings.hideHubsHint)}" hidden><input type="checkbox" id="hubs"><span> ${escape(strings.hideHubs)}</span></label></div></details><span id="info"></span><div id="legend" data-colors="${LAYER_COLORS.length}"></div></div>
<svg id="graph"></svg>
<div id="dsm" hidden></div>
<div id="arch" hidden></div>
<div id="relations"></div>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
}

function escape(text: string): string {
  return text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}
