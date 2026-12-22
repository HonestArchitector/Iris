// Iris sidebar webview: Current file section + interactive Findings explorer with instant search and collapsible filters.
(function () {
  const vscode = acquireVsCodeApi();
  const app = document.getElementById("app");

  const PAGE_SIZE = 50;
  let data = null;
  let activeTab = "file";
  let levelFilter = "all";
  let showInfo = false;
  let highMedOnly = false;
  let gitOnly = false;
  let filtersOpen = false;
  let groupBy = "file";
  let query = "";
  let visibleLimit = PAGE_SIZE;
  let searchTimer = null;
  const collapsed = new Set();
  const expandedWhy = new Set();

  const SVGNS = "http://www.w3.org/2000/svg";

  // 1.5px stroke SVG icon library aligned with docs/brand/icons/ (zero raw Unicode glyphs).
  const ICON_PATHS = {
    scan: [
      { tag: "circle", attrs: { cx: "9.5", cy: "9.5", r: "5.5", stroke: "currentColor", "stroke-width": "1.6" } },
      { tag: "path", attrs: { d: "M9.5 6.8L11.8 8.15V10.85L9.5 12.2L7.2 10.85V8.15L9.5 6.8Z", stroke: "currentColor", "stroke-width": "1.3", "stroke-linejoin": "round" } },
      { tag: "path", attrs: { d: "M13.8 13.8L17 17", stroke: "currentColor", "stroke-width": "1.7", "stroke-linecap": "round" } },
    ],
    layer: [
      { tag: "path", attrs: { d: "M10 3.5L17 7.2L10 10.9L3 7.2L10 3.5Z", stroke: "currentColor", "stroke-width": "1.6", "stroke-linejoin": "round" } },
      { tag: "path", attrs: { d: "M3 10.6L10 14.3L17 10.6", stroke: "currentColor", "stroke-width": "1.6", "stroke-linecap": "round", "stroke-linejoin": "round" } },
      { tag: "path", attrs: { d: "M3 13.8L10 17.5L17 13.8", stroke: "currentColor", "stroke-width": "1.6", "stroke-linecap": "round", "stroke-linejoin": "round" } },
    ],
    facts: [
      { tag: "path", attrs: { d: "M7.5 4C6 4 5.5 4.8 5.5 6V8.2C5.5 9.2 4.8 10 3.8 10C4.8 10 5.5 10.8 5.5 11.8V14C5.5 15.2 6 16 7.5 16", stroke: "currentColor", "stroke-width": "1.6", "stroke-linecap": "round" } },
      { tag: "path", attrs: { d: "M12.5 4C14 4 14.5 4.8 14.5 6V8.2C14.5 9.2 15.2 10 16.2 10C15.2 10 14.5 10.8 14.5 11.8V14C14.5 15.2 14 16 12.5 16", stroke: "currentColor", "stroke-width": "1.6", "stroke-linecap": "round" } },
      { tag: "circle", attrs: { cx: "10", cy: "10", r: "1.4", fill: "currentColor" } },
    ],
    cycle: [
      { tag: "path", attrs: { d: "M15.5 10A5.5 5.5 0 0 1 6.1 13.9M4.5 10A5.5 5.5 0 0 1 13.9 6.1", stroke: "currentColor", "stroke-width": "1.6", "stroke-linecap": "round" } },
      { tag: "path", attrs: { d: "M13.5 4V6.6H16.1M6.5 16V13.4H3.9", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round" } },
    ],
    diff: [
      { tag: "path", attrs: { d: "M6.5 4.5V10.5M3.5 7.5H9.5", stroke: "currentColor", "stroke-width": "1.7", "stroke-linecap": "round" } },
      { tag: "path", attrs: { d: "M10.5 13.5H16.5", stroke: "currentColor", "stroke-width": "1.7", "stroke-linecap": "round" } },
      { tag: "path", attrs: { d: "M4 15.5L16 4.5", stroke: "currentColor", "stroke-width": "1.2", "stroke-linecap": "round", opacity: "0.6" } },
    ],
    check: [
      { tag: "path", attrs: { d: "M4.5 10.5L8.2 14.2L15.5 6", stroke: "currentColor", "stroke-width": "1.7", "stroke-linecap": "round", "stroke-linejoin": "round" } },
    ],
    arrowRight: [
      { tag: "path", attrs: { d: "M4.5 10H15.5M11.5 6L15.5 10L11.5 14", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round" } },
    ],
    chevronRight: [
      { tag: "path", attrs: { d: "M7.5 5.5L12.5 10L7.5 14.5", stroke: "currentColor", "stroke-width": "1.6", "stroke-linecap": "round", "stroke-linejoin": "round" } },
    ],
    chevronDown: [
      { tag: "path", attrs: { d: "M5.5 7.5L10 12.5L14.5 7.5", stroke: "currentColor", "stroke-width": "1.6", "stroke-linecap": "round", "stroke-linejoin": "round" } },
    ],
  };

  function icon(name, parent) {
    const svg = document.createElementNS(SVGNS, "svg");
    svg.setAttribute("class", "ui-icon");
    svg.setAttribute("viewBox", "0 0 20 20");
    svg.setAttribute("fill", "none");
    svg.setAttribute("aria-hidden", "true");
    for (const part of ICON_PATHS[name] || []) {
      const child = document.createElementNS(SVGNS, part.tag);
      for (const [k, v] of Object.entries(part.attrs)) child.setAttribute(k, v);
      svg.appendChild(child);
    }
    if (parent) parent.appendChild(svg);
    return svg;
  }

  function el(tag, attrs, parent, text) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === "class") node.className = v;
        else node.setAttribute(k, String(v));
      }
    }
    if (text !== undefined) node.textContent = String(text);
    if (parent) parent.appendChild(node);
    return node;
  }

  function fill(template, value) {
    return String(template || "").replace("{0}", String(value));
  }

  function findingKey(f) {
    return `${f.file}:${f.startLine}:${f.ruleId}:${f.message}`;
  }

  function openFinding(f) {
    vscode.postMessage({
      type: "open",
      root: f.root,
      file: f.file,
      startLine: f.startLine,
      startColumn: f.startColumn,
      endLine: f.endLine,
      endColumn: f.endColumn,
    });
  }

  function renderFindingCard(parent, f, S, showFile) {
    const key = findingKey(f);
    const card = el("div", { class: `finding level-${f.level}`, tabindex: "0", role: "button" }, parent);
    card.addEventListener("click", () => openFinding(f));
    card.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        openFinding(f);
      }
    });

    const top = el("div", { class: "finding-top" }, card);
    el("span", { class: `iris-status-dot dot-${f.level}` }, top);
    el("span", { class: "rule-id" }, top, f.ruleId);
    el("span", { class: "rule-title", title: f.ruleTitle }, top, f.ruleTitle);
    el("span", { class: "conf" }, top, f.confidenceLabel);

    el("div", { class: "finding-msg" }, card, f.message);

    if (expandedWhy.has(key) && f.explanation) {
      el("div", { class: "finding-exp" }, card, f.explanation);
    }

    const foot = el("div", { class: "finding-foot" }, card);
    const loc = showFile ? `${f.shortFile}:${f.startLine}` : `:${f.startLine}`;
    el("span", { class: "finding-loc", title: `${f.file}:${f.startLine}` }, foot, loc);
    const footActions = el("span", { class: "foot-actions" }, foot);
    if (S.copyAi) {
      const copyBtn = el("button", { class: "why-btn", type: "button", title: S.copyAiTip }, footActions, S.copyAi);
      copyBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        vscode.postMessage({ type: "copyAi", finding: f });
      });
    }
    if (S.askAi) {
      const askBtn = el("button", { class: "why-btn", type: "button", title: S.askAiTip }, footActions, S.askAi);
      askBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        vscode.postMessage({ type: "askAi", finding: f });
      });
    }
    if (f.explanation) {
      const why = el("button", { class: "why-btn", type: "button" }, footActions, expandedWhy.has(key) ? S.hideWhy : S.why);
      why.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (expandedWhy.has(key)) expandedWhy.delete(key);
        else expandedWhy.add(key);
        render();
      });
    }
  }

  function filterBase(list) {
    return list.filter((f) => {
      if (!showInfo && f.severity === "info") return false;
      if (highMedOnly && f.confidence === "low") return false;
      if (gitOnly && !f.inGitChanges) return false;
      return true;
    });
  }

  function filterList(list) {
    const q = query.trim().toLowerCase();
    return filterBase(list).filter((f) => {
      if (levelFilter !== "all" && f.level !== levelFilter) return false;
      if (!q) return true;
      return f.message.toLowerCase().includes(q)
        || f.ruleId.toLowerCase().includes(q)
        || f.ruleTitle.toLowerCase().includes(q)
        || f.file.toLowerCase().includes(q)
        || f.module.toLowerCase().includes(q);
    });
  }

  function groupKeyOf(f) {
    if (groupBy === "module") return f.module || f.shortFile;
    if (groupBy === "rule") return `${f.ruleId} · ${f.ruleTitle}`;
    if (groupBy === "category") return f.category;
    return f.shortFile;
  }

  function activeFilterCount() {
    return (levelFilter !== "all" ? 1 : 0) + (highMedOnly ? 1 : 0) + (gitOnly ? 1 : 0) + (showInfo ? 1 : 0);
  }

  function render() {
    if (!data) return;
    const S = data.strings;
    const prevScroll = document.documentElement.scrollTop || document.body.scrollTop || 0;
    const activeEl = document.activeElement;
    const keepSearchFocus = activeEl && activeEl.id === "iris-search";
    const selStart = keepSearchFocus ? activeEl.selectionStart : null;

    app.textContent = "";

    if (!data.analyzed) {
      const empty = el("div", { class: "empty-card" }, app);
      el("p", {}, empty, S.welcome);
      const packs = data.onboarding?.packs ?? [];
      const noInstalledPacks = packs.length > 0 && packs.every((p) => !p.installed);
      if (packs.length) {
        const sec = el("div", { class: "pack-section" }, empty);
        el("div", { class: "pack-title" }, sec, S.detectedLanguages);
        const list = el("div", { class: "pack-list" }, sec);
        for (const pack of packs) {
          const row = el("div", { class: "pack-row" }, list);
          el("span", { class: "pack-langs", title: pack.id }, row, pack.languages.join(", "));
          if (pack.installed) {
            const ready = el("span", { class: "pack-ready" }, row);
            icon("check", ready);
            el("span", {}, ready, S.packReady);
          } else {
            const inst = el("button", { class: `btn ${noInstalledPacks ? "btn-primary" : "btn-secondary"} btn-xs`, type: "button", title: pack.id }, row, S.install);
            inst.addEventListener("click", () => vscode.postMessage({ type: "installPack", packId: pack.id }));
          }
        }
        if (noInstalledPacks) {
          el("p", {}, sec, S.installPacksHint);
        }
      }
      const foot = el("div", { class: "empty-foot" }, empty);
      const btn = el("button", { class: `btn ${noInstalledPacks ? "btn-secondary" : "btn-primary"}`, type: "button" }, foot);
      icon("scan", btn);
      el("span", {}, btn, S.analyze);
      btn.addEventListener("click", () => vscode.postMessage({ type: "analyze" }));
      if (S.quickTour) {
        const tour = el("button", { class: "why-btn", type: "button" }, foot, S.quickTour);
        tour.addEventListener("click", () => vscode.postMessage({ type: "showTutorial" }));
      }
      return;
    }

    if (data.stale) {
      const stale = el("div", { class: "stale-row" }, app);
      el("span", {}, stale, S.staleNotice);
      const upd = el("button", { class: "btn btn-primary", type: "button" }, stale, S.updateChanged);
      upd.addEventListener("click", () => vscode.postMessage({ type: "analyzeChanged" }));
    }

    // Current file card
    const fc = el("div", { class: "file-card" }, app);
    const cf = data.currentFile;
    if (!cf) {
      el("div", { class: "file-sub" }, fc, S.openFileHint);
      const actions = el("div", { class: "actions" }, fc);
      const graphBtn = el("button", { class: "btn btn-secondary", type: "button" }, actions);
      icon("layer", graphBtn);
      el("span", {}, graphBtn, S.graph);
      graphBtn.addEventListener("click", () => vscode.postMessage({ type: "showGraph" }));
    } else {
      const head = el("div", { class: "file-head" }, fc);
      const left = el("div", { style: "min-width:0;flex:1" }, head);
      el("div", { class: "file-name", title: cf.file }, left, cf.name);
      const subParts = [cf.moduleName || cf.module, cf.moduleMetrics].filter(Boolean);
      if (subParts.length) el("div", { class: "file-sub", title: cf.module || cf.file }, left, subParts.join(" · "));
      el("span", { class: "lang-badge" }, head, cf.language);

      if (cf.inCycle && cf.module) {
        const cyc = el("div", { class: "cycle-banner", title: S.showOnGraph, tabindex: "0", role: "button" }, fc);
        const cycLeft = el("span", { class: "cycle-banner-left" }, cyc);
        icon("cycle", cycLeft);
        el("span", {}, cycLeft, S.inCycle);
        icon("arrowRight", cyc);
        const reveal = () => vscode.postMessage({ type: "revealInGraph", language: cf.language, root: cf.root, module: cf.module });
        cyc.addEventListener("click", reveal);
        cyc.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); reveal(); } });
      }

      const stats = el("div", { class: "stats" }, fc);
      for (const [val, lbl] of [[cf.loc, S.loc], [cf.types, S.types], [cf.functions, S.functions]]) {
        const box = el("div", { class: "stat" }, stats);
        el("div", { class: "stat-val" }, box, val);
        el("div", { class: "stat-lbl" }, box, lbl);
      }

      if (cf.module) {
        const actions = el("div", { class: "actions" }, fc);
        const showBtn = el("button", { class: "btn btn-secondary", type: "button" }, actions);
        icon("layer", showBtn);
        el("span", {}, showBtn, S.showOnGraph);
        showBtn.addEventListener("click", () => vscode.postMessage({ type: "revealInGraph", language: cf.language, root: cf.root, module: cf.module }));
        if (data.hasScore) {
          const metricsBtn = el("button", { class: "btn btn-secondary", type: "button" }, actions);
          icon("facts", metricsBtn);
          el("span", {}, metricsBtn, S.openScore);
          metricsBtn.addEventListener("click", () => vscode.postMessage({ type: "openScore", language: cf.language, root: cf.root, module: cf.module }));
        }
      }
    }

    if (data.paradigms && data.paradigms.length) {
      el("div", { class: "paradigm-bar" }, app, data.paradigms.join(" · "));
    }

    // Tabs: This file vs All findings
    if (!cf && activeTab === "file") activeTab = "all";
    const tabs = el("div", { class: "tabs", role: "tablist" }, app);
    const fileCount = cf ? filterBase(cf.findings).length : 0;
    const allCount = filterBase(data.findings).length;
    for (const [id, label, count] of [["file", S.tabFile, fileCount], ["all", S.tabAll, allCount]]) {
      const active = activeTab === id;
      const btn = el("button", { class: `tab${active ? " active" : ""}`, type: "button", role: "tab", "aria-selected": active ? "true" : "false" }, tabs);
      el("span", {}, btn, label);
      el("span", { class: "tab-count" }, btn, count);
      btn.addEventListener("click", () => {
        activeTab = id;
        visibleLimit = PAGE_SIZE;
        render();
      });
    }

    if (data.delta && (data.delta.added > 0 || data.delta.resolved > 0)) {
      const bar = el("div", { class: "delta-bar" }, app);
      icon("diff", bar);
      if (data.delta.added > 0) el("span", { class: "delta-add" }, bar, fill(S.added, data.delta.added));
      if (data.delta.resolved > 0) el("span", { class: "delta-fix" }, bar, fill(S.resolved, data.delta.resolved));
    }

    // Search + collapsible filter drawer
    const controls = el("div", { class: "controls" }, app);
    const searchRow = el("div", { class: "search-row" }, controls);
    const search = el("input", { id: "iris-search", class: "search", type: "search", placeholder: S.searchPlaceholder, value: query }, searchRow);
    search.addEventListener("input", () => {
      query = search.value;
      visibleLimit = PAGE_SIZE;
      if (searchTimer) clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        searchTimer = null;
        render();
      }, 120);
    });

    const fCount = activeFilterCount();
    const filterBtn = el("button", {
      class: `btn btn-secondary filter-toggle${fCount > 0 ? " has-active" : ""}`,
      type: "button",
      "aria-expanded": filtersOpen ? "true" : "false",
    }, searchRow, fCount > 0 ? fill(S.filtersCount || "Filters ({0})", fCount) : (S.filters || "Filters"));
    filterBtn.addEventListener("click", () => {
      filtersOpen = !filtersOpen;
      render();
    });

    const source = activeTab === "file" ? (cf ? cf.findings : []) : data.findings;
    const infoCount = source.filter((f) => f.severity === "info").length;

    if (filtersOpen) {
      const panel = el("div", { class: "filter-panel" }, controls);
      const filterRow = el("div", { class: "filter-row" }, panel);
      for (const [lvl, label] of [["all", S.all], ["error", S.errors], ["warning", S.warnings], ["note", S.notes]]) {
        const active = levelFilter === lvl;
        const p = el("button", { class: `pill${active ? " active" : ""}`, type: "button", "aria-pressed": active ? "true" : "false" }, filterRow, label);
        p.addEventListener("click", () => {
          levelFilter = lvl;
          visibleLimit = PAGE_SIZE;
          render();
        });
      }

      const extraRow = el("div", { class: "filter-row" }, panel);
      const confPill = el("button", { class: `pill${highMedOnly ? " active" : ""}`, type: "button", "aria-pressed": highMedOnly ? "true" : "false" }, extraRow, S.highMedConfidence);
      confPill.addEventListener("click", () => {
        highMedOnly = !highMedOnly;
        visibleLimit = PAGE_SIZE;
        render();
      });
      if (data.gitAvailable) {
        const gitPill = el("button", { class: `pill${gitOnly ? " active" : ""}`, type: "button", "aria-pressed": gitOnly ? "true" : "false" }, extraRow, S.gitChangesOnly);
        gitPill.addEventListener("click", () => {
          gitOnly = !gitOnly;
          visibleLimit = PAGE_SIZE;
          render();
        });
      }
      if (infoCount > 0 || showInfo) {
        const infoPill = el("button", { class: `pill${showInfo ? " active" : ""}`, type: "button", "aria-pressed": showInfo ? "true" : "false" }, extraRow, fill(S.showInfoPatterns, infoCount));
        infoPill.addEventListener("click", () => {
          showInfo = !showInfo;
          visibleLimit = PAGE_SIZE;
          render();
        });
      }
      if (activeTab === "all") {
        const sel = el("select", { class: "group-select" }, extraRow);
        for (const [val, label] of [["file", S.groupFile], ["module", S.groupModule], ["rule", S.groupRule], ["category", S.groupCategory]]) {
          const opt = el("option", { value: val }, sel, label);
          if (val === groupBy) opt.selected = true;
        }
        sel.addEventListener("change", () => {
          groupBy = sel.value;
          visibleLimit = PAGE_SIZE;
          render();
        });
      }
    }

    // Findings list (paginated to keep DOM fast on large repositories)
    const visible = filterList(source);
    const page = visible.slice(0, visibleLimit);
    const remaining = visible.length - page.length;
    const list = el("div", { class: "list" }, app);

    if (!visible.length) {
      const hasActiveFilter = Boolean(query) || levelFilter !== "all" || highMedOnly || gitOnly;
      el("div", { class: "muted" }, list, activeTab === "file" && !hasActiveFilter ? S.noFileFindings : S.noFindings);
    } else if (activeTab === "file") {
      for (const f of page) renderFindingCard(list, f, S, false);
    } else {
      const groups = new Map();
      for (const f of page) {
        const k = groupKeyOf(f);
        let arr = groups.get(k);
        if (!arr) groups.set(k, (arr = []));
        arr.push(f);
      }
      for (const [gKey, items] of groups) {
        const isClosed = collapsed.has(gKey);
        const head = el("div", { class: "group-head", tabindex: "0", role: "button", "aria-expanded": isClosed ? "false" : "true" }, list);
        const headLeft = el("span", { class: "group-head-left" }, head);
        icon(isClosed ? "chevronRight" : "chevronDown", headLeft);
        el("span", {}, headLeft, gKey);
        el("span", {}, head, items.length);
        const toggleGroup = () => {
          if (collapsed.has(gKey)) collapsed.delete(gKey);
          else collapsed.add(gKey);
          render();
        };
        head.addEventListener("click", toggleGroup);
        head.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); toggleGroup(); } });
        if (!isClosed) {
          const box = el("div", { class: "group-items" }, list);
          for (const f of items) renderFindingCard(box, f, S, groupBy !== "file");
        }
      }
    }

    if (remaining > 0) {
      const more = el("button", { class: "btn btn-secondary show-more", type: "button" }, list, fill(S.showMore, remaining));
      more.addEventListener("click", () => {
        visibleLimit += PAGE_SIZE;
        render();
      });
    }

    if (keepSearchFocus) {
      const next = document.getElementById("iris-search");
      if (next) {
        next.focus();
        if (selStart !== null) next.setSelectionRange(selStart, selStart);
      }
    }
    if (prevScroll > 0) {
      document.documentElement.scrollTop = prevScroll;
      document.body.scrollTop = prevScroll;
    }
  }

  window.addEventListener("keydown", (event) => {
    const inInput = document.activeElement && (document.activeElement.tagName === "INPUT" || document.activeElement.tagName === "SELECT");
    if (event.key === "/" && !inInput && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const input = document.getElementById("iris-search");
      if (input) {
        event.preventDefault();
        input.focus();
        input.select();
      }
    }
  });

  window.addEventListener("message", (event) => {
    const msg = event.data;
    if (msg.type === "sidebar:data" || msg.type === "sidebar") {
      data = msg.data;
      visibleLimit = PAGE_SIZE;
      render();
    } else if (msg.type === "sidebar:file" && data) {
      data = { ...data, currentFile: msg.currentFile };
      if (activeTab === "file") visibleLimit = PAGE_SIZE;
      render();
    }
  });
  vscode.postMessage({ type: "ready" });
})();
