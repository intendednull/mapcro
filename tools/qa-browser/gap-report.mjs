#!/usr/bin/env node
// Combines static UI inventory, historical pass reports, walk traces, and runtime V8 JS coverage
// into a ranked user-facing gap report at docs/qa/gap-report.md.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildEntityInventory, indexMatchCorpus, selectCoveringMatches } from "./data-coverage.mjs";
import { buildInventory, parseFeatureMap } from "./inventory.mjs";
import { listAllWebSourceFiles, sanitizeKey } from "./trace.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../..");

const DESKTOP_APP_FILES = new Set([
  "web/src/player/ReplayPicker.tsx",
  "web/src/player/ReplaysFolder.tsx",
  "web/src/player/desktop.ts",
  "web/src/player/folder.ts",
  "web/src/player/picker.ts",
  "web/src/player/reparse.ts",
  "web/src/ui/OpenLink.tsx",
  "web/src/core/applink.ts",
  "web/src/core/update.ts",
]);

const PRIMARY_FILES = [
  "Landing.tsx",
  "Board.tsx",
  "Player.tsx",
  "SessionView.tsx",
  "TopBar.tsx",
  "TopBarParts.tsx",
  "PlayerTopBar.tsx",
  "Toolbar.tsx",
  "MapView.tsx",
  "Layers.tsx",
  "Tokens.tsx",
  "Events.tsx",
  "MapControls.tsx",
  "SceneTree.tsx",
  "BuildColumn.tsx",
  "BuildOrder.tsx",
  "HeroCard.tsx",
];

const OVERLAY_FILES = [
  "ShareDialog.tsx",
  "CloneDialog.tsx",
  "HeroPicker.tsx",
  "JoinCard.tsx",
  "MoreMenu.tsx",
  "Presence.tsx",
  "Feedback.tsx",
  "AddGame.tsx",
  "PhoneBuildSheet.tsx",
  "ReplayPrompt.tsx",
  "ReplayHelp.tsx",
  "ContextMenu.tsx",
  "ChromeTip.tsx",
  "GameTooltip.tsx",
  "StatPanel.tsx",
  "Palette.tsx",
];

function matchPattern(pattern, runtimeValue) {
  if (!pattern || !runtimeValue) return false;
  if (pattern === runtimeValue) return true;
  if (!pattern.includes("*")) return false;
  const re = new RegExp(
    "^" + pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^\\s\"']*") + "$",
  );
  return re.test(runtimeValue);
}

function isNoiseBranch(snippet) {
  const s = (snippet || "").trim();
  if (!s || s.length < 4) return true;
  if (/^(return|break|continue|}|{|\/\/|\/\*|\*)/.test(s)) return true;
  if (/\b(?:throw new|console\.|catch\s*\(|import\.meta|assert)\b/.test(s)) return true;
  if (/^if\s*\(\s*![a-zA-Z0-9_$().]+\s*\)\s*return\b/.test(s)) return true;
  return false;
}

function parsePassHistory(passesDir, inventory) {
  const mentionedTestIds = new Set();
  const mentionedFms = new Set();
  const passFiles = existsSync(passesDir)
    ? readdirSync(passesDir)
        .filter((f) => f.endsWith(".md"))
        .sort()
    : [];

  const allTestIds = [...new Set(inventory.entries.map((e) => e.testid).filter(Boolean))];
  const exactTestIds = allTestIds.filter((t) => !t.includes("*") && t.length >= 4);
  const viewportsSeen = new Set();

  for (const f of passFiles) {
    const text = readFileSync(join(passesDir, f), "utf8");
    for (const m of text.matchAll(/\bFM-\d{3}\b/g)) mentionedFms.add(m[0]);
    for (const m of text.matchAll(/testid:([A-Za-z0-9_.:-]+)/g)) mentionedTestIds.add(m[1]);
    for (const m of text.matchAll(/data-testid=["']?([A-Za-z0-9_.:-]+)/g)) mentionedTestIds.add(m[1]);
    // Backticked exact testids mentioned in prose
    for (const tid of exactTestIds) {
      if (text.includes("`" + tid + "`")) mentionedTestIds.add(tid);
    }
    if (/1440[×x]900/.test(text)) viewportsSeen.add("desktop");
    if (/(?:1024[×x]600|800[×x]600|800[×x]768|720[×x]768|740[×x]800)/.test(text)) {
      viewportsSeen.add("narrow-desktop");
    }
    if (/(?:1024[×x]768|768[×x]1024)/.test(text)) viewportsSeen.add("tablet");
    if (/(?:390[×x]844|360[×x]800|344[×x]615|615[×x]344)/.test(text)) viewportsSeen.add("phone");
  }

  return { passCount: passFiles.length, passFiles, mentionedTestIds, mentionedFms, viewportsSeen };
}

function loadTraceBundles(tracesDir, extraDirs = []) {
  const traces = [];
  const coverages = [];

  if (existsSync(tracesDir)) {
    for (const name of readdirSync(tracesDir).sort()) {
      if (!name.endsWith(".json")) continue;
      try {
        const doc = JSON.parse(readFileSync(join(tracesDir, name), "utf8"));
        if (doc.trace) traces.push({ source: name, ...doc.trace });
        if (doc.coverage) coverages.push({ source: name, ...doc.coverage });
      } catch {
        // skip unreadable file
      }
    }
  }

  for (const dir of extraDirs) {
    const tPath = join(dir, "trace.json");
    const cPath = join(dir, "coverage.json");
    if (existsSync(tPath)) {
      traces.push({ source: basename(dir), ...JSON.parse(readFileSync(tPath, "utf8")) });
    }
    if (existsSync(cPath)) {
      coverages.push({ source: basename(dir), ...JSON.parse(readFileSync(cPath, "utf8")) });
    }
  }
  return { traces, coverages };
}

function mergeTraces(traces) {
  const interacted = new Map();
  const seen = new Map();
  const overlays = new Map();
  const states = new Map();
  const routes = new Set();
  const viewports = new Set();
  const viewportBuckets = new Set();
  const interactionTypeCounts = {};
  const keysUsed = new Map();
  const resizes = { transitions: new Set(), orientations: new Set() };
  const transientStates = new Map();
  const multiUserStates = new Map();
  const packsSeen = new Set();
  const entities = {
    heroesOpened: new Map(),
    itemsRendered: new Map(),
    itemsHovered: new Map(),
    abilitiesRendered: new Map(),
    abilitiesHovered: new Map(),
    abilityTiersInspected: new Map(),
    buildOrderKinds: new Map(),
    effectsRendered: new Set(),
    mapObjectsSeen: new Map(),
  };

  const mergeEntryMap = (target, src, hasActions) => {
    for (const [k, v] of Object.entries(src || {})) {
      const cur = target.get(k) || {
        count: 0,
        routes: new Set(),
        viewports: new Set(),
        ...(hasActions ? { actions: new Set(), types: new Set(), typeViewports: new Map() } : {}),
      };
      cur.count += v.count || 0;
      for (const r of v.routes || []) cur.routes.add(r);
      for (const vp of v.viewports || []) cur.viewports.add(vp);
      if (hasActions) {
        for (const a of v.actions || []) cur.actions.add(a);
        for (const ty of v.types || []) cur.types.add(ty);
        for (const [ty, vps] of Object.entries(v.typeViewports || {})) {
          const s = cur.typeViewports.get(ty) || new Set();
          for (const vp of vps || []) s.add(vp);
          cur.typeViewports.set(ty, s);
        }
      }
      target.set(k, cur);
    }
  };

  const mergeEntitySetMap = (target, src) => {
    for (const [k, vps] of Object.entries(src || {})) {
      const s = target.get(k) || new Set();
      for (const vp of vps || []) s.add(vp);
      target.set(k, s);
    }
  };

  for (const t of traces) {
    if (t.pack?.id || t.pack?.clientVersion) {
      packsSeen.add(`${t.pack.id || "pack"}${t.pack.clientVersion ? ` (${t.pack.clientVersion})` : ""}`);
    }
    for (const [ty, n] of Object.entries(t.interactionTypeCounts || {})) {
      interactionTypeCounts[ty] = (interactionTypeCounts[ty] || 0) + (n || 0);
    }
    for (const r of t.routes || []) routes.add(r);
    for (const vp of t.viewports || []) viewports.add(vp);
    for (const b of t.viewportBuckets || []) viewportBuckets.add(b);
    for (const [sk, sv] of Object.entries(t.states || {})) {
      const cur = states.get(sk) || { seen: 0, interacted: 0 };
      cur.seen += sv.seen || 0;
      cur.interacted += sv.interacted || 0;
      states.set(sk, cur);
    }
    mergeEntryMap(interacted, t.interacted, true);
    mergeEntryMap(seen, t.seen, false);
    mergeEntryMap(overlays, t.overlaysSeen, false);
    mergeEntryMap(keysUsed, t.keysUsed, false);
    mergeEntryMap(transientStates, t.transientStates, false);
    mergeEntryMap(multiUserStates, t.multiUserStates, false);
    for (const tr of t.resizes?.transitions || []) resizes.transitions.add(tr);
    for (const ori of t.resizes?.orientations || []) resizes.orientations.add(ori);

    const ent = t.entities || {};
    mergeEntitySetMap(entities.heroesOpened, ent.heroesOpened);
    mergeEntitySetMap(entities.itemsRendered, ent.itemsRendered);
    mergeEntitySetMap(entities.itemsHovered, ent.itemsHovered);
    mergeEntitySetMap(entities.abilitiesRendered, ent.abilitiesRendered);
    mergeEntitySetMap(entities.abilitiesHovered, ent.abilitiesHovered);
    mergeEntitySetMap(entities.buildOrderKinds, ent.buildOrderKinds);
    mergeEntitySetMap(entities.mapObjectsSeen, ent.mapObjectsSeen);
    for (const vp of ent.effectsRendered || []) entities.effectsRendered.add(vp);
    for (const [aid, info] of Object.entries(ent.abilityTiersInspected || {})) {
      const cur = entities.abilityTiersInspected.get(aid) || {
        tiersShown: 0,
        tiersBought: 0,
        viewports: new Set(),
      };
      cur.tiersShown = Math.max(cur.tiersShown, info.tiersShown || 0);
      cur.tiersBought = Math.max(cur.tiersBought, info.tiersBought || 0);
      for (const vp of info.viewports || []) cur.viewports.add(vp);
      entities.abilityTiersInspected.set(aid, cur);
    }
  }

  return {
    interacted,
    seen,
    overlays,
    states,
    routes,
    viewports,
    viewportBuckets,
    interactionTypeCounts,
    keysUsed,
    resizes,
    transientStates,
    multiUserStates,
    packsSeen,
    entities,
  };
}

function mergeCoverage(coverages, allSourceFiles) {
  const files = new Map();
  const missingMaps = new Set();
  let scriptsMapped = 0;

  for (const cov of coverages) {
    scriptsMapped += cov.scriptsMapped || 0;
    for (const m of cov.scriptsMissingMap || []) missingMaps.add(m);
    for (const [file, info] of Object.entries(cov.files || {})) {
      let cur = files.get(file);
      if (!cur) {
        cur = {
          hitLines: new Set(),
          unhitLines: new Set(),
          funcsTotal: 0,
          funcsHit: 0,
          branchesTotal: 0,
          branchesHit: 0,
          zeroFuncs: new Map(),
          hitFuncs: new Set(),
          zeroBranches: new Map(),
          hitBranches: new Set(),
        };
        files.set(file, cur);
      }
      for (const l of info.hitLines || []) cur.hitLines.add(l);
      for (const l of info.unhitLines || []) cur.unhitLines.add(l);
      // Track functions/branches conservatively by line:col across runs
      cur.funcsTotal = Math.max(cur.funcsTotal, info.funcsTotal || 0);
      cur.branchesTotal = Math.max(cur.branchesTotal, info.branchesTotal || 0);
      const runZeroF = new Set();
      for (const f of info.zeroFuncs || []) {
        const k = `${f.line}:${f.col}`;
        runZeroF.add(k);
        if (!cur.hitFuncs.has(k)) cur.zeroFuncs.set(k, f);
      }
      // Any previously-zero func not in this run's zero list was hit
      for (const [k] of [...cur.zeroFuncs.entries()]) {
        if (!runZeroF.has(k) && (info.funcsTotal || 0) > 0) {
          cur.zeroFuncs.delete(k);
          cur.hitFuncs.add(k);
        }
      }
      const runZeroB = new Set();
      for (const b of info.zeroBranches || []) {
        const k = `${b.line}:${b.col}`;
        runZeroB.add(k);
        if (!cur.hitBranches.has(k)) cur.zeroBranches.set(k, b);
      }
      for (const [k] of [...cur.zeroBranches.entries()]) {
        if (!runZeroB.has(k) && (info.branchesTotal || 0) > 0) {
          cur.zeroBranches.delete(k);
          cur.hitBranches.add(k);
        }
      }
    }
  }

  // Finalize per-file stats (remove lines that became hit in any run from unhitLines)
  const outFiles = new Map();
  let linesTotal = 0;
  let linesHit = 0;
  let funcsTotal = 0;
  let funcsHit = 0;
  let branchesTotal = 0;
  let branchesHit = 0;
  let uiLinesTotal = 0;
  let uiLinesHit = 0;
  let uiBranchesTotal = 0;
  let uiBranchesHit = 0;

  for (const file of allSourceFiles) {
    const cur = files.get(file);
    const isUi = file.endsWith(".tsx");
    if (!cur) {
      outFiles.set(file, {
        file,
        isUi,
        unloaded: true,
        desktopApp: DESKTOP_APP_FILES.has(file),
        linesTotal: 0,
        linesHit: 0,
        funcsTotal: 0,
        funcsHit: 0,
        branchesTotal: 0,
        branchesHit: 0,
        zeroFuncs: [],
        zeroBranches: [],
      });
      continue;
    }
    for (const l of cur.hitLines) cur.unhitLines.delete(l);
    const lTotal = cur.hitLines.size + cur.unhitLines.size;
    const lHit = cur.hitLines.size;
    const fTotal = cur.funcsTotal;
    const fHit = Math.max(0, fTotal - cur.zeroFuncs.size);
    const bTotal = cur.branchesTotal;
    const bHit = Math.max(0, bTotal - cur.zeroBranches.size);

    linesTotal += lTotal;
    linesHit += lHit;
    funcsTotal += fTotal;
    funcsHit += fHit;
    branchesTotal += bTotal;
    branchesHit += bHit;
    if (isUi) {
      uiLinesTotal += lTotal;
      uiLinesHit += lHit;
      uiBranchesTotal += bTotal;
      uiBranchesHit += bHit;
    }

    outFiles.set(file, {
      file,
      isUi,
      unloaded: false,
      desktopApp: DESKTOP_APP_FILES.has(file),
      linesTotal: lTotal,
      linesHit: lHit,
      funcsTotal: fTotal,
      funcsHit: fHit,
      branchesTotal: bTotal,
      branchesHit: bHit,
      zeroFuncs: [...cur.zeroFuncs.values()].sort((a, b) => a.line - b.line),
      zeroBranches: [...cur.zeroBranches.values()].sort((a, b) => a.line - b.line),
    });
  }

  const pct = (h, t) => (t > 0 ? Number(((h / t) * 100).toFixed(1)) : 0);
  return {
    scriptsMapped,
    missingMaps: [...missingMaps],
    files: outFiles,
    summary: {
      totalFiles: allSourceFiles.length,
      filesHit: [...outFiles.values()].filter((f) => f.linesHit > 0).length,
      uiFilesTotal: [...outFiles.values()].filter((f) => f.isUi).length,
      uiFilesHit: [...outFiles.values()].filter((f) => f.isUi && f.linesHit > 0).length,
      linesTotal,
      linesHit,
      linesPct: pct(linesHit, linesTotal),
      funcsTotal,
      funcsHit,
      funcsPct: pct(funcsHit, funcsTotal),
      branchesTotal,
      branchesHit,
      branchesPct: pct(branchesHit, branchesTotal),
      uiLinesTotal,
      uiLinesHit,
      uiLinesPct: pct(uiLinesHit, uiLinesTotal),
      uiBranchesTotal,
      uiBranchesHit,
      uiBranchesPct: pct(uiBranchesHit, uiBranchesTotal),
    },
  };
}

function areaKeyForEntry(entry) {
  const t = entry.testid || "";
  if (entry.file.includes("ChromeTip.tsx") || /^chrome-tip/.test(t)) return "Instant ChromeTip portal (`web/src/ui/ChromeTip.tsx`)";
  if (/^phone-notes|^live-callout-list/.test(t)) return "Phone Player Notes sheet (`web/src/board/Board.tsx`)";
  if (/^match-client-stale|^match-credit-source/.test(t)) return "Client-parsed replay credit & stale reparse (`web/src/player/Player.tsx`)";
  if (t === "teleporter-link") return "Teleporter hover pair link (`web/src/player/Camps.tsx`)";
  if (entry.viewport === "desktop-app" || DESKTOP_APP_FILES.has(entry.file)) {
    return `Desktop-app: ${basename(entry.file, ".tsx")} (\`${entry.file}\`)`;
  }
  if (entry.file.includes("Board.tsx")) {
    if (entry.viewport === "phone") return "Phone board shell & sheets (`web/src/board/Board.tsx`)";
    if (/^follow-|^stop-following/.test(t)) return "Board follow controls (`web/src/board/Board.tsx`)";
    return "Board header, status & overlays (`web/src/board/Board.tsx`)";
  }
  if (entry.file.includes("Player.tsx")) {
    if (/^parse-browser|^upload-/.test(t)) return "Browser WASM parse & upload progress (`web/src/player/Player.tsx`)";
    return "Player transport & match source (`web/src/player/Player.tsx`)";
  }
  if (entry.file.includes("Layers.tsx")) {
    if (/^obj-menu/.test(t)) return "Objective context menu & HP edit (`web/src/board/Layers.tsx`)";
    if (/^door-menu|^map-menu/.test(t)) return "Doorway & empty-map context menus (`web/src/board/Layers.tsx`)";
    if (/^placed-menu|^comment-side|^recolour/.test(t)) return "Placed item & comment context menu (`web/src/board/Layers.tsx`)";
    return "Canvas drawing & map layers (`web/src/board/Layers.tsx`)";
  }
  const stem = basename(entry.file).replace(/\.(tsx|ts)$/, "");
  return `${stem} (\`${entry.file}\`)`;
}

function baseReachabilityScore(file, isDesktopApp) {
  if (isDesktopApp) return 5;
  const b = basename(file);
  if (PRIMARY_FILES.includes(b)) return 40;
  if (OVERLAY_FILES.includes(b)) return 35;
  if (b === "DeadLink.tsx" || b === "wasmParse.ts" || b === "wasmWorker.ts") return 20;
  if (file.endsWith(".tsx")) return 28;
  return 18;
}

function evaluateNonClickEntry(entry, mergedTrace) {
  const id = entry.id;
  const hitVps = new Set();
  const hitTypes = new Set();
  const byTypeVp = new Map(); // type -> Set<vp>
  const recordHit = (type, vps) => {
    hitTypes.add(type);
    const s = byTypeVp.get(type) || new Set();
    for (const vp of vps || []) {
      hitVps.add(vp);
      s.add(vp);
    }
    byTypeVp.set(type, s);
  };

  const recFor = (tid) => mergedTrace.interacted.get(`testid:${tid}`);
  const trFor = (name) => mergedTrace.transientStates.get(name);
  const muFor = (name) => mergedTrace.multiUserStates.get(name);
  const keys = mergedTrace.keysUsed;

  if (id === "nc:hover:chrome-tip-pointer") {
    const r = recFor("chrome-tip");
    if (r?.typeViewports?.get("hover")?.size) recordHit("hover", r.typeViewports.get("hover"));
  } else if (id === "nc:focus:chrome-tip-keyboard") {
    const r = recFor("chrome-tip");
    if (r?.typeViewports?.get("focus")?.size) recordHit("focus", r.typeViewports.get("focus"));
  } else if (id === "nc:hover:game-tooltip-item") {
    if (mergedTrace.entities.itemsHovered.size > 0) {
      const vps = new Set();
      for (const s of mergedTrace.entities.itemsHovered.values()) for (const v of s) vps.add(v);
      recordHit("hover", vps);
    }
  } else if (id === "nc:hover:game-tooltip-ability") {
    if (mergedTrace.entities.abilitiesHovered.size > 0) {
      const vps = new Set();
      for (const s of mergedTrace.entities.abilitiesHovered.values()) for (const v of s) vps.add(v);
      recordHit("hover", vps);
    }
  } else if (id === "nc:hover:game-tooltip-nested") {
    const tr = trFor("game-tooltip-nested");
    if (tr) recordHit("hover", tr.viewports);
  } else if (id === "nc:touch:game-tooltip-pinned") {
    const tr = trFor("game-tooltip-pinned");
    if (tr) recordHit(tr.viewports.has("phone") ? "touch" : "click", tr.viewports);
  } else if (id === "nc:hover:stat-panel") {
    const r = recFor("stat-weapon-damage") || recFor("stat-spirit-power");
    if (r?.typeViewports?.get("hover")?.size) recordHit("hover", r.typeViewports.get("hover"));
  } else if (id === "nc:hover:map-hover-label") {
    const tr = trFor("hover-label");
    if (tr) recordHit("hover", tr.viewports);
  } else if (id === "nc:hover:scene-thumbnail") {
    const tr = trFor("scene-hover-thumbnail");
    if (tr) recordHit("hover", tr.viewports);
  } else if (id === "nc:key:tool-shortcuts") {
    for (const k of ["q", "w", "e", "a", "s", "d", "c", "Q", "W", "E", "A", "S", "D", "C"]) {
      if (keys.has(k)) recordHit("key", keys.get(k).viewports);
    }
  } else if (id === "nc:key:player-transport") {
    for (const k of ["Space", " ", "ArrowLeft", "ArrowRight", "Shift+ArrowLeft", "Shift+ArrowRight"]) {
      if (keys.has(k)) recordHit("key", keys.get(k).viewports);
    }
  } else if (id === "nc:key:vision-123") {
    for (const k of ["1", "2", "3"]) if (keys.has(k)) recordHit("key", keys.get(k).viewports);
  } else if (id === "nc:key:kill-k") {
    for (const k of ["k", "K"]) if (keys.has(k)) recordHit("key", keys.get(k).viewports);
  } else if (id === "nc:key:track-f") {
    for (const k of ["f", "F"]) if (keys.has(k)) recordHit("key", keys.get(k).viewports);
  } else if (id === "nc:key:all-builds-tab") {
    if (keys.has("Tab")) recordHit("focus", keys.get("Tab").viewports);
  } else if (id === "nc:key:undo-redo") {
    for (const k of ["Control+z", "Control+Z", "Control+Shift+Z", "Control+Shift+z", "Meta+z"]) {
      if (keys.has(k)) recordHit("key", keys.get(k).viewports);
    }
  } else if (id === "nc:key:escape-layering") {
    if (keys.has("Escape")) recordHit("key", keys.get("Escape").viewports);
  } else if (id === "nc:drag:timeline-scrub") {
    const r = recFor("match-time");
    if (r?.typeViewports?.get("drag")?.size) recordHit("drag", r.typeViewports.get("drag"));
  } else if (id === "nc:drag:ink-stroke-arrow" || id === "nc:drag:hero-token" || id === "nc:drag:objective-health") {
    const r = recFor("map");
    if (r?.typeViewports?.get("drag")?.size && id === "nc:drag:ink-stroke-arrow") {
      recordHit("drag", r.typeViewports.get("drag"));
    }
  } else if (id === "nc:wheel:map-zoom") {
    const r = recFor("map");
    if (r?.typeViewports?.get("wheel")?.size) recordHit("wheel", r.typeViewports.get("wheel"));
  } else if (id === "nc:touch:long-press-menu") {
    if ((mergedTrace.interactionTypeCounts["long-press"] || 0) > 0) recordHit("long-press", ["phone"]);
  } else if (id.startsWith("nc:rclick:")) {
    const menuTid = entry.testid;
    const seenOv = mergedTrace.overlays.get(`testid:${menuTid}`) || mergedTrace.seen.get(`testid:${menuTid}`);
    if (seenOv) {
      recordHit(seenOv.viewports.has("phone") ? "long-press" : "rclick", seenOv.viewports);
    }
  } else if (id === "nc:resize:narrow-desktop") {
    if (mergedTrace.resizes.transitions.has("desktop->narrow-desktop") || mergedTrace.resizes.transitions.has("narrow-desktop->desktop")) {
      recordHit("resize", ["narrow-desktop"]);
    }
  } else if (id === "nc:resize:phone-orientation") {
    if ([...mergedTrace.resizes.orientations].some((o) => o.startsWith("phone:") && o.includes("->"))) {
      recordHit("resize", ["phone"]);
    }
  } else if (id === "nc:resize:tablet-touch") {
    if (mergedTrace.viewportBuckets.has("tablet")) recordHit("resize", ["tablet"]);
  } else if (id === "nc:transient:undo-toast") {
    const tr = trFor("undo-toast");
    if (tr) recordHit("transient", tr.viewports);
  } else if (id === "nc:transient:offline-syncing") {
    for (const [k, v] of mergedTrace.transientStates.entries()) {
      if (k.startsWith("save-status:")) recordHit("transient", v.viewports);
    }
  } else if (id === "nc:transient:error-and-empty") {
    for (const k of ["dead-link", "match-notice", "phone-notes-empty", "session-empty", "dismiss-rejection"]) {
      if (trFor(k)) recordHit("transient", trFor(k).viewports);
    }
  } else if (id === "nc:transient:loading-upload") {
    if (trFor("upload-progress")) recordHit("transient", trFor("upload-progress").viewports);
  } else if (id === "nc:multi:follower-presenter") {
    if (muFor("following-active") || muFor("presenter-present")) {
      recordHit("multi-user", (muFor("following-active") || muFor("presenter-present")).viewports);
    }
  } else if (id === "nc:multi:grant-revoked") {
    if (muFor("grant-revoked")) recordHit("multi-user", muFor("grant-revoked").viewports);
  } else if (id === "nc:multi:edit-conflict-toast") {
    if (muFor("edit-conflict")) recordHit("multi-user", muFor("edit-conflict").viewports);
  }

  // Build explicit missing (interaction type × viewport) diagnostics
  const expectedVps =
    entry.viewport === "phone"
      ? ["phone"]
      : entry.viewport === "desktop"
        ? ["desktop"]
        : ["desktop", "phone"];
  const missingPairs = [];
  for (const trig of entry.triggers || []) {
    if (trig === "multi-user" || trig === "transient") {
      if (!hitTypes.has(trig)) missingPairs.push(`${trig} never reached`);
      continue;
    }
    const vpsHit = byTypeVp.get(trig) || new Set();
    for (const vp of expectedVps) {
      if (trig === "touch" && vp !== "phone") continue;
      if (trig === "long-press" && vp !== "phone") continue;
      if (trig === "rclick" && vp === "phone") continue;
      if (trig === "hover" && vp === "phone") continue;
      if (!vpsHit.has(vp)) missingPairs.push(`never ${trig}'d at ${vp}`);
    }
  }

  return {
    tracedHit: hitTypes.size > 0,
    hitTypes: [...hitTypes].sort(),
    hitViewports: [...hitVps].sort(),
    missingPairs,
  };
}

export function generateGapReport({
  rootDir = REPO_ROOT,
  extraTraceDirs = [],
  refreshInventory = false,
  outPath = join(REPO_ROOT, "docs/qa/gap-report.md"),
} = {}) {
  const invPath = join(rootDir, "docs/qa/ui-inventory.json");
  const entPath = join(rootDir, "docs/qa/entity-inventory.json");
  let inventory;
  if (refreshInventory || !existsSync(invPath)) {
    inventory = buildInventory(rootDir);
    writeFileSync(invPath, JSON.stringify(inventory, null, 2) + "\n");
  } else {
    inventory = JSON.parse(readFileSync(invPath, "utf8"));
  }
  let entityInv;
  if (refreshInventory || !existsSync(entPath)) {
    entityInv = buildEntityInventory();
    if (entityInv.available) {
      writeFileSync(entPath, JSON.stringify(entityInv, null, 2) + "\n");
    }
  } else {
    entityInv = JSON.parse(readFileSync(entPath, "utf8"));
  }

  const featureMap = parseFeatureMap(join(rootDir, "docs/qa/feature-map.md"));
  const history = parsePassHistory(join(rootDir, "docs/qa/passes"), inventory);
  const { traces, coverages } = loadTraceBundles(join(rootDir, "docs/qa/traces"), extraTraceDirs);
  const mergedTrace = mergeTraces(traces);
  const allSrcFiles = listAllWebSourceFiles(rootDir);
  const mergedCov = mergeCoverage(coverages, allSrcFiles);

  // Match every inventory entry against trace + pass history
  const traceInteractedTids = [...mergedTrace.interacted.keys()]
    .filter((k) => k.startsWith("testid:"))
    .map((k) => k.slice(7));
  const traceSeenTids = [...mergedTrace.seen.keys()]
    .filter((k) => k.startsWith("testid:"))
    .map((k) => k.slice(7));
  const historyTids = [...history.mentionedTestIds];

  const evaluated = inventory.entries.map((entry) => {
    const tid = entry.testid;
    let interactedInTrace = false;
    let seenInTrace = false;
    const traceVps = new Set();
    let mentionedInHistory = false;
    let nonClickEval = null;

    if (entry.kind === "interaction") {
      nonClickEval = evaluateNonClickEntry(entry, mergedTrace);
      interactedInTrace = nonClickEval.tracedHit;
      seenInTrace = nonClickEval.tracedHit;
      for (const vp of nonClickEval.hitViewports) traceVps.add(vp);
      mentionedInHistory = false; // Require instrumented interaction-type proof for non-click surfaces
    } else if (entry.kind === "route") {
      const routeCode =
        entry.id === "route:/"
          ? "landing"
          : entry.id === "route:/b/:id#scene"
            ? "board:scene"
            : entry.id === "route:/b/:id#player"
              ? "board:player"
              : entry.id === "route:/s/:id#scene"
                ? "session:scene"
                : entry.id === "route:/s/:id#player"
                  ? "session:player"
                  : "dead-link";
      if (mergedTrace.routes.has(routeCode)) {
        interactedInTrace = true;
        seenInTrace = true;
        for (const [sk] of mergedTrace.states.entries()) {
          if (sk.startsWith(routeCode + "|")) traceVps.add(sk.split("|")[1]);
        }
      }
      mentionedInHistory = entry.featureRows.some((fm) => history.mentionedFms.has(fm));
    } else if (tid) {
      for (const rt of traceInteractedTids) {
        if (matchPattern(tid, rt)) {
          interactedInTrace = true;
          const rec = mergedTrace.interacted.get(`testid:${rt}`);
          for (const vp of rec?.viewports || []) traceVps.add(vp);
        }
      }
      for (const rt of traceSeenTids) {
        if (matchPattern(tid, rt)) {
          seenInTrace = true;
          const rec = mergedTrace.seen.get(`testid:${rt}`);
          for (const vp of rec?.viewports || []) traceVps.add(vp);
        }
      }
      for (const ht of historyTids) {
        if (matchPattern(tid, ht)) {
          mentionedInHistory = true;
          break;
        }
      }
    } else {
      // Non-testid element: check overlay/tag match in trace or file coverage
      for (const [k, rec] of mergedTrace.interacted.entries()) {
        if (k.startsWith(`el:${entry.tag}:`)) {
          interactedInTrace = true;
          for (const vp of rec.viewports) traceVps.add(vp);
        }
      }
      const fc = mergedCov.files.get(entry.file);
      if (fc && fc.linesHit > 0 && !fc.unloaded) {
        // Only mark seen if the specific line executed
        const srcCov = coverages.some((c) => (c.files?.[entry.file]?.hitLines || []).includes(entry.line));
        if (srcCov) seenInTrace = true;
      }
    }

    const fmDepths = entry.featureRows.map((id) => featureMap.get(id)?.depth || "unmapped");
    const status = interactedInTrace
      ? "traced-interacted"
      : mentionedInHistory
        ? "history-mentioned"
        : seenInTrace
          ? "seen-only"
          : "never-touched";

    const phoneBlindSpot =
      (entry.viewport === "both" || entry.viewport === "phone") &&
      entry.interactive &&
      !traceVps.has("phone") &&
      (traceVps.has("desktop") || status === "never-touched");

    return {
      ...entry,
      status,
      interactedInTrace,
      seenInTrace,
      mentionedInHistory,
      traceViewports: [...traceVps].sort(),
      fmDepths,
      phoneBlindSpot,
      nonClickEval,
    };
  });

  // Aggregate into ranked UI Areas
  const areaMap = new Map();
  const getArea = (key, file, isDesktopApp) => {
    let a = areaMap.get(key);
    if (!a) {
      a = {
        key,
        file,
        desktopApp: Boolean(isDesktopApp),
        totalItems: 0,
        interactiveItems: 0,
        minLine: Infinity,
        maxLine: 0,
        unmappedItems: [],
        neverTouchedInteractive: [],
        seenOnlyInteractive: [],
        phoneGapItems: [],
        featureRows: new Set(),
      };
      areaMap.set(key, a);
    }
    return a;
  };

  for (const e of evaluated) {
    const isApp = e.viewport === "desktop-app" || DESKTOP_APP_FILES.has(e.file);
    const key = areaKeyForEntry(e);
    const a = getArea(key, e.file, isApp);
    a.totalItems++;
    if (e.line > 0) {
      if (e.line < a.minLine) a.minLine = e.line;
      if (e.line > a.maxLine) a.maxLine = e.line;
    }
    if (e.interactive) a.interactiveItems++;
    for (const fm of e.featureRows) a.featureRows.add(fm);
    if (!e.mapped) a.unmappedItems.push(e);
    if (e.interactive && e.status === "never-touched") a.neverTouchedInteractive.push(e);
    if (e.interactive && e.status === "seen-only") a.seenOnlyInteractive.push(e);
    if (e.phoneBlindSpot && e.status !== "traced-interacted") a.phoneGapItems.push(e);
  }

  // Also ensure any 0-hit .tsx UI component with no inventory gaps still appears
  for (const fc of mergedCov.files.values()) {
    if (!fc.isUi) continue;
    if (fc.linesHit === 0) {
      const key = `${basename(fc.file, ".tsx")} (\`${fc.file}\`)`;
      getArea(key, fc.file, fc.desktopApp);
    }
  }

  const rankedAreas = [];
  for (const a of areaMap.values()) {
    const fc = mergedCov.files.get(a.file);
    const allZeroBranches = (fc?.zeroBranches || []).filter((b) => !isNoiseBranch(b.snippet));
    // Deduplicate branches by line and prefer branches inside this area's line span
    const dedupByLine = (arr) => {
      const seenL = new Set();
      return arr.filter((b) => (seenL.has(b.line) ? false : (seenL.add(b.line), true)));
    };
    const scopedBranches =
      a.minLine <= a.maxLine
        ? allZeroBranches.filter((b) => b.line >= a.minLine - 30 && b.line <= a.maxLine + 40)
        : [];
    const zeroBranches = dedupByLine(scopedBranches.length > 0 ? scopedBranches : allZeroBranches);
    const zeroFuncs = fc?.zeroFuncs || [];
    const fileZeroHit = Boolean(fc && fc.linesHit === 0);
    const hasGap =
      a.unmappedItems.length > 0 ||
      a.neverTouchedInteractive.length > 0 ||
      a.seenOnlyInteractive.length > 0 ||
      fileZeroHit ||
      zeroBranches.length > 0;
    if (!hasGap) continue;

    let score = baseReachabilityScore(a.file, a.desktopApp);
    const reasons = [];

    if (a.unmappedItems.length > 0) {
      score += 32;
      reasons.push(`unmapped in feature-map (${a.unmappedItems.length} UI items)`);
    }
    if (fileZeroHit && mergedCov.scriptsMapped > 0) {
      score += 26;
      reasons.push("0% runtime code coverage");
    } else if (fc && fc.linesTotal > 0) {
      const lineCov = fc.linesHit / fc.linesTotal;
      if (lineCov < 0.25) {
        score += 20;
        reasons.push(`very low code coverage (${Math.round(lineCov * 100)}% lines)`);
      } else if (lineCov < 0.5) {
        score += 14;
        reasons.push(`partial code coverage (${Math.round(lineCov * 100)}% lines)`);
      } else if (zeroBranches.length >= 3) {
        score += 8;
        reasons.push(`${zeroBranches.length} unexecuted branches`);
      }
    }
    const unmappedNeverTouched = a.unmappedItems.filter((x) => x.status === "never-touched").length;
    if (a.neverTouchedInteractive.length > 0) {
      const frac = a.interactiveItems > 0 ? a.neverTouchedInteractive.length / a.interactiveItems : 0;
      score += Math.round(14 + 10 * frac);
      reasons.push(`${a.neverTouchedInteractive.length}/${a.interactiveItems} interactive controls never touched`);
    } else if (unmappedNeverTouched > 0) {
      score += 16;
      reasons.push(`${unmappedNeverTouched} unmapped UI elements never touched`);
    } else if (a.seenOnlyInteractive.length > 0) {
      score += 12;
      reasons.push(`${a.seenOnlyInteractive.length} seen-only interactive controls`);
    }
    if (a.phoneGapItems.length > 0 && !a.desktopApp) {
      score += 12;
      reasons.push("unwalked on phone/touch");
    }
    if (a.desktopApp) {
      score = Math.max(1, score - 45);
    }

    rankedAreas.push({
      ...a,
      score,
      reasons,
      cov: fc || null,
      topZeroBranches: zeroBranches.slice(0, 4),
      topZeroFuncs: zeroFuncs.slice(0, 4),
    });
  }

  rankedAreas.sort(
    (a, b) =>
      b.score - a.score ||
      b.unmappedItems.length - a.unmappedItems.length ||
      b.neverTouchedInteractive.length - a.neverTouchedInteractive.length ||
      a.key.localeCompare(b.key),
  );

  const webAreas = rankedAreas.filter((a) => !a.desktopApp);
  const desktopAppAreas = rankedAreas.filter((a) => a.desktopApp);

  // Summary metrics
  const webEntries = evaluated.filter((e) => e.viewport !== "desktop-app");
  const webInteractive = webEntries.filter((e) => e.interactive);
  const webWalked = webEntries.filter(
    (e) => e.status === "traced-interacted" || e.status === "history-mentioned",
  );
  const webInteractiveWalked = webInteractive.filter(
    (e) => e.status === "traced-interacted" || e.status === "history-mentioned",
  );
  const tracedInteracted = webEntries.filter((e) => e.status === "traced-interacted");
  const tracedSeen = webEntries.filter((e) => e.seenInTrace);
  const neverTouchedWeb = webInteractive.filter((e) => e.status === "never-touched");
  const unmappedEntries = evaluated.filter((e) => !e.mapped);

  const pct = (n, d) => (d > 0 ? ((n / d) * 100).toFixed(1) : "0.0");

  // Build Markdown report
  const lines = [];
  const today = new Date().toISOString().slice(0, 10);
  lines.push(`# Exploratory QA Coverage & Gap Report`);
  lines.push("");
  lines.push(
    `Generated on ${today} from \`docs/qa/ui-inventory.json\`, ${history.passCount} historical pass reports (\`docs/qa/passes/*.md\`), and ${traces.length} instrumented walk trace(s) (${mergedCov.scriptsMapped} sourcemap-mapped JS script bundles).`,
  );
  lines.push("");
  lines.push("## 1. Coverage Snapshot");
  lines.push("");
  lines.push("| Metric | Covered / Walked | Universe | % |");
  lines.push("|---|---:|---:|---:|");
  lines.push(
    `| **UI Inventory (all entries)** | ${evaluated.filter((e) => e.status === "traced-interacted" || e.status === "history-mentioned").length} | ${evaluated.length} | ${pct(evaluated.filter((e) => e.status === "traced-interacted" || e.status === "history-mentioned").length, evaluated.length)}% |`,
  );
  lines.push(
    `| **Web UI Inventory (excl. desktop-app)** | ${webWalked.length} | ${webEntries.length} | ${pct(webWalked.length, webEntries.length)}% |`,
  );
  lines.push(
    `| **Web Interactive Controls walked (trace + history)** | ${webInteractiveWalked.length} | ${webInteractive.length} | ${pct(webInteractiveWalked.length, webInteractive.length)}% |`,
  );
  lines.push(
    `| **Web UI touched in instrumented trace** | ${tracedInteracted.length} interacted / ${tracedSeen.length} seen | ${webEntries.length} | ${pct(tracedInteracted.length, webEntries.length)}% / ${pct(tracedSeen.length, webEntries.length)}% |`,
  );
  lines.push(
    `| **Feature-Map Linkage** | ${evaluated.length - unmappedEntries.length} mapped (${unmappedEntries.length} \`unmapped\`) | ${evaluated.length} | ${pct(evaluated.length - unmappedEntries.length, evaluated.length)}% |`,
  );
  lines.push(
    `| **Runtime JS Coverage — UI Components (\`.tsx\`)** | ${mergedCov.summary.uiLinesHit} lines / ${mergedCov.summary.uiBranchesHit} branches (${mergedCov.summary.uiFilesHit}/${mergedCov.summary.uiFilesTotal} files) | ${mergedCov.summary.uiLinesTotal} lines / ${mergedCov.summary.uiBranchesTotal} branches | ${mergedCov.summary.uiLinesPct}% lines / ${mergedCov.summary.uiBranchesPct}% branches |`,
  );
  lines.push(
    `| **Runtime JS Coverage — All \`web/src/\`** | ${mergedCov.summary.linesHit} lines / ${mergedCov.summary.funcsHit} funcs / ${mergedCov.summary.branchesHit} branches (${mergedCov.summary.filesHit}/${mergedCov.summary.totalFiles} files) | ${mergedCov.summary.linesTotal} lines / ${mergedCov.summary.funcsTotal} funcs / ${mergedCov.summary.branchesTotal} branches | ${mergedCov.summary.linesPct}% / ${mergedCov.summary.funcsPct}% / ${mergedCov.summary.branchesPct}% |`,
  );
  lines.push("");

  if (mergedCov.missingMaps.length > 0) {
    lines.push(
      `> **Note:** ${mergedCov.missingMaps.length} script(s) had no source map (${mergedCov.missingMaps.join(", ")}). Run local coverage walks against \`npx vite build --sourcemap\` or \`just dev\`.`,
    );
    lines.push("");
  }

  lines.push(
    "> **Ranking methodology:** Areas are ranked by **user-facing likelihood**, not raw line counts: entry-surface reachability (primary flow > common dialog/menu/sheet > secondary layer > recovery) + unmapped-in-feature-map boost (+32) + 0-hit/low-coverage UI code boost (+8..+26) + never-touched interactive controls (+14..+24) + phone/touch viewport blind spot (+12). Non-click interaction gaps are detailed in §5, game data coverage in §8, and desktop-app-only surfaces in §9.",
  );
  lines.push("");

  // Section 2: Top Ranked Unwalked Areas
  lines.push("## 2. Top Ranked Unwalked Areas (Seed Next Charter Here)");
  lines.push("");
  lines.push("| Rank | Score | UI Area | Why It Matters | Sample Never-Touched Controls & 0-Hit `file:line` |");
  lines.push("|---:|---:|---|---|---|");
  webAreas.slice(0, 15).forEach((a, idx) => {
    const sampleCtrls = [
      ...new Set(
        [...a.unmappedItems.slice(0, 3), ...a.neverTouchedInteractive.filter((x) => x.mapped).slice(0, 4)].map(
          (x) => (x.testid ? `\`${x.testid}\`` : `\`${x.label}\``),
        ),
      ),
    ].slice(0, 4);
    const branchBits = a.topZeroBranches
      .slice(0, 2)
      .map((b) => `\`${a.file}:${b.line}\``);
    const covBit =
      a.cov && a.cov.linesTotal > 0
        ? `(${a.cov.linesHit}/${a.cov.linesTotal} lines)`
        : a.cov?.unloaded
          ? "(0-hit / unloaded)"
          : "";
    const detail = [
      sampleCtrls.length ? `Controls: ${sampleCtrls.join(", ")}` : "",
      branchBits.length ? `0-hit branches: ${branchBits.join(", ")}` : "",
      covBit,
    ]
      .filter(Boolean)
      .join(" · ");
    lines.push(
      `| ${idx + 1} | ${a.score} | ${a.key} | ${a.reasons.join("; ")} | ${detail || "—"} |`,
    );
  });
  lines.push("");

  // Section 3: Unmapped UI
  lines.push("## 3. Unmapped UI (Missing From `docs/qa/feature-map.md`)");
  lines.push("");
  if (unmappedEntries.length === 0) {
    lines.push("_All inventory items are currently linked to `feature-map.md` rows._");
  } else {
    lines.push("| ID | Kind | Viewport | Surface | Location | Walk Status |");
    lines.push("|---|---|---|---|---|---|");
    for (const e of unmappedEntries) {
      lines.push(
        `| \`${e.testid || e.label}\` | ${e.kind} | ${e.viewport} | ${e.surface} | \`${e.file}:${e.line}\` | \`${e.status}\` |`,
      );
    }
  }
  lines.push("");

  // Section 4: 0-Hit Components & User-Facing Branches
  lines.push("## 4. 0-Hit UI Components & Top Unexecuted Branches (`file:line`)");
  lines.push("");
  const zeroUiFiles = [...mergedCov.files.values()].filter(
    (f) => f.isUi && !f.desktopApp && f.linesHit === 0,
  );
  if (zeroUiFiles.length > 0) {
    lines.push("### 0-Hit Web UI Components (`.tsx`)");
    lines.push("");
    for (const f of zeroUiFiles) {
      lines.push(
        `- \`${f.file}\` — ${f.unloaded ? "never loaded/executed" : `0/${f.linesTotal} lines, 0/${f.funcsTotal} funcs`}`,
      );
    }
    lines.push("");
  }

  lines.push("### Highest-Signal Unexecuted UI Branches");
  lines.push("");
  lines.push("| Location | Area | Line Cov | Source Snippet |");
  lines.push("|---|---|---:|---|");
  const branchRows = [];
  const seenBranchLocs = new Set();
  for (const a of webAreas.slice(0, 24)) {
    if (!a.cov) continue;
    const lp =
      a.cov.linesTotal > 0 ? `${Math.round((a.cov.linesHit / a.cov.linesTotal) * 100)}%` : "0%";
    for (const b of a.topZeroBranches.slice(0, 2)) {
      const loc = `${a.file}:${b.line}`;
      if (seenBranchLocs.has(loc)) continue;
      seenBranchLocs.add(loc);
      branchRows.push({
        score: a.score,
        loc,
        area: a.key.replace(/\s*\(`[^`]+`\)$/, ""),
        lp,
        snippet: (b.snippet || "").replace(/\|/g, "\\|").slice(0, 72),
      });
    }
  }
  for (const br of branchRows.slice(0, 25)) {
    lines.push(`| \`${br.loc}\` | ${br.area} | ${br.lp} | \`${br.snippet}\` |`);
  }
  lines.push("");

  // Section 5: Non-Click & Hard-to-Consider Interaction Gaps
  const nonClickEntries = evaluated.filter((e) => e.kind === "interaction");
  const nonClickWalked = nonClickEntries.filter((e) => e.nonClickEval?.tracedHit);
  const nonClickPartialOrMissed = nonClickEntries.filter(
    (e) => !e.nonClickEval?.tracedHit || (e.nonClickEval?.missingPairs?.length || 0) > 0,
  );

  lines.push(
    `## 5. Non-Click & Hard-to-Consider Interaction Gaps (${nonClickWalked.length}/${nonClickEntries.length} triggered in trace)`,
  );
  lines.push("");
  const typeSummary = Object.entries(mergedTrace.interactionTypeCounts)
    .sort(([, a], [, b]) => b - a)
    .map(([k, v]) => `\`${k}\`: ${v}`)
    .join(", ");
  lines.push(`**Recorded interaction types:** ${typeSummary || "_none yet_"}`);
  const keysList = [...mergedTrace.keysUsed.keys()].sort();
  lines.push(`**Keys exercised:** ${keysList.length ? keysList.map((k) => `\`${k}\``).join(", ") : "_none_"}`);
  const resTransitions = [...mergedTrace.resizes.transitions].sort();
  const resOris = [...mergedTrace.resizes.orientations].sort();
  lines.push(
    `**Resize / orientation transitions:** ${resTransitions.length ? resTransitions.map((x) => `\`${x}\``).join(", ") : "_none_"} (orientations seen: ${resOris.map((x) => `\`${x}\``).join(", ") || "_none_"})`,
  );
  lines.push("");
  lines.push("| Category | Interaction Surface | Viewport | Observed | Missing (`type × viewport`) |");
  lines.push("|---|---|---|---|---|");
  for (const e of nonClickPartialOrMissed) {
    const obs = e.nonClickEval?.hitTypes?.length
      ? `${e.nonClickEval.hitTypes.join("/")} @ ${e.nonClickEval.hitViewports.join(", ")}`
      : "— **never triggered**";
    const miss = (e.nonClickEval?.missingPairs || []).slice(0, 3).join("; ") || "—";
    lines.push(`| \`${e.interactionCategory}\` | ${e.label} | ${e.viewport} | ${obs} | ${miss} |`);
  }
  lines.push("");

  // Section 6: Viewport & Route State Matrix
  lines.push("## 6. Route × Viewport State Matrix (Instrumented Traces)");
  lines.push("");
  const matrixRoutes = ["landing", "board:scene", "board:player", "session:scene", "session:player", "dead-link"];
  const matrixVps = ["desktop", "narrow-desktop", "tablet", "phone"];
  lines.push(`| Route / State | ${matrixVps.join(" | ")} |`);
  lines.push(`|---|${matrixVps.map(() => ":---:").join("|")}|`);
  for (const r of matrixRoutes) {
    const cells = matrixVps.map((vp) => {
      const st = mergedTrace.states.get(`${r}|${vp}`);
      if (!st) return "— **unwalked**";
      return `${st.interacted} act / ${st.seen} seen`;
    });
    lines.push(`| \`${r}\` | ${cells.join(" | ")} |`);
  }
  lines.push("");

  // Section 7: Never-Touched Interactive Controls by Domain
  lines.push(`## 7. Never-Touched Web Interactive Controls (${neverTouchedWeb.length}/${webInteractive.length})`);
  lines.push("");
  const bySurface = new Map();
  for (const e of neverTouchedWeb.filter((x) => x.kind !== "interaction")) {
    const arr = bySurface.get(e.surface) || [];
    arr.push(e);
    bySurface.set(e.surface, arr);
  }
  for (const [surf, items] of [...bySurface.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const uniq = [
      ...new Set(items.map((e) => `\`${e.testid || e.label}\`${e.viewport === "phone" ? " *(phone)*" : ""}`)),
    ];
    const shown = uniq.slice(0, 18);
    const more = uniq.length > 18 ? ` _(+${uniq.length - 18} more)_` : "";
    lines.push(`- **${surf}** (${items.length}): ${shown.join(", ")}${more}`);
  }
  lines.push("");

  // Section 8: Game Data Coverage & Dataset Match Recommendations
  const corpus = indexMatchCorpus({ passesDir: join(rootDir, "docs/qa/passes") });
  const heroByName = new Map((entityInv?.heroes || []).map((h) => [h.name.toLowerCase(), h]));
  const heroById = new Map((entityInv?.heroes || []).map((h) => [h.id, h]));
  const itemById = new Map((entityInv?.items || []).map((i) => [i.id, i]));
  const abilById = new Map((entityInv?.heroAbilities || []).map((a) => [a.id, a]));

  const openedHeroIds = new Set();
  for (const hName of mergedTrace.entities.heroesOpened.keys()) {
    const h = heroByName.get(hName.toLowerCase());
    if (h) openedHeroIds.add(h.id);
  }
  const hoveredItemIds = new Set([...mergedTrace.entities.itemsHovered.keys()].map(Number).filter((id) => itemById.has(id)));
  const renderedItemIds = new Set([...mergedTrace.entities.itemsRendered.keys()].map(Number).filter((id) => itemById.has(id)));
  const hoveredAbilIds = new Set([...mergedTrace.entities.abilitiesHovered.keys()].map(Number).filter((id) => abilById.has(id)));
  const renderedAbilIds = new Set([...mergedTrace.entities.abilitiesRendered.keys()].map(Number).filter((id) => abilById.has(id)));
  const t3InspectedIds = new Set(
    [...mergedTrace.entities.abilityTiersInspected.entries()]
      .filter(([, info]) => info.tiersBought >= 3 || info.tiersShown >= 3)
      .map(([k]) => Number(k))
      .filter((id) => abilById.has(id)),
  );

  // Build set of already-inspected entity keys so greedy set cover recommends matches for UNCOVERED entities
  const coveredEntityKeys = new Set();
  for (const id of openedHeroIds) coveredEntityKeys.add(`hero:${id}`);
  for (const id of hoveredItemIds) coveredEntityKeys.add(`item:${id}`);
  for (const id of hoveredAbilIds) coveredEntityKeys.add(`ability:${id}`);
  for (const id of t3InspectedIds) coveredEntityKeys.add(`ability-t3:${id}`);
  const matchPlan = entityInv?.available ? selectCoveringMatches(corpus, entityInv, coveredEntityKeys, 5) : null;

  lines.push("## 8. Game Data Coverage & Dataset Match Selection");
  lines.push("");
  if (!entityInv?.available) {
    lines.push("_No local asset pack found (`~/.local/share/mapcro/packs/`). Run `data-coverage.mjs` on a host with packs installed._");
  } else {
    const es = entityInv.summary;
    const ap = entityInv.activePack;
    lines.push(
      `Active pack inventory: **\`${ap.name}\`** (client \`${ap.clientVersion}\`, rev \`${ap.sourceRevision}\`, ${ap.date}; **${ap.patchOverlayCount}** historical patch tooltip overlays \`${ap.patchOverlayRange.join("–")}\`). Packs observed in traces: ${mergedTrace.packsSeen.size ? [...mergedTrace.packsSeen].map((p) => `\`${p}\``).join(", ") : "_not recorded_"}.`,
    );
    lines.push("");
    lines.push("| Entity Universe | Rendered in Trace | Inspected / Tooltip Hovered | Universe | Inspected % |");
    lines.push("|---|---:|---:|---:|---:|");
    lines.push(
      `| **Release Heroes (sheets opened)** | ${openedHeroIds.size} | ${openedHeroIds.size} | ${es.heroes} | ${pct(openedHeroIds.size, es.heroes)}% |`,
    );
    lines.push(
      `| **Items (tooltips hovered)** | ${renderedItemIds.size} | ${hoveredItemIds.size} | ${es.items} (${es.itemsActive} active, ${es.itemsPassive} passive, ${es.itemsWithComponents} component-upgrades) | ${pct(hoveredItemIds.size, es.items)}% |`,
    );
    lines.push(
      `| **Hero Abilities (tooltips hovered)** | ${renderedAbilIds.size} | ${hoveredAbilIds.size} | ${es.heroAbilities} | ${pct(hoveredAbilIds.size, es.heroAbilities)}% |`,
    );
    lines.push(
      `| **Ability T3 Upgrade Cards Inspected** | ${renderedAbilIds.size} | ${t3InspectedIds.size} | ${es.heroAbilities} (${es.abilityTiers} total tiers) | ${pct(t3InspectedIds.size, es.heroAbilities)}% |`,
    );
    lines.push(
      `| **Map Objects & Doorways** | ${mergedTrace.entities.mapObjectsSeen.size} | ${mergedTrace.entities.mapObjectsSeen.size} | ${es.mapObjects} | ${pct(mergedTrace.entities.mapObjectsSeen.size, es.mapObjects)}% |`,
    );
    lines.push(
      `| **Build-Order Shapes** | ${mergedTrace.entities.buildOrderKinds.size} | ${mergedTrace.entities.buildOrderKinds.size} | ${es.buildOrderShapes} (\`bought\`, \`sold\`, \`merged\`, \`removed\`, \`later\`, \`empty\`, \`unavailable\`) | ${pct(mergedTrace.entities.buildOrderKinds.size, es.buildOrderShapes)}% |`,
    );
    lines.push(
      `| **Status Effects Panel** | ${mergedTrace.entities.effectsRendered.size ? "yes (" + [...mergedTrace.entities.effectsRendered].join(", ") + ")" : "0"} | ${mergedTrace.entities.effectsRendered.size ? "seen" : "never opened"} | ${es.statusEffects} (${es.ccStates} hard CC) | — |`,
    );
    lines.push("");

    // Sample never-inspected entities
    const uninspectedHeroes = entityInv.heroes.filter((h) => !openedHeroIds.has(h.id)).slice(0, 12).map((h) => h.name);
    const unhoveredActiveItems = entityInv.items.filter((i) => i.isActive && !hoveredItemIds.has(i.id)).slice(0, 10).map((i) => `${i.name} (T${i.tier})`);
    const unhoveredT3 = entityInv.heroAbilities.filter((a) => !t3InspectedIds.has(a.id)).slice(0, 10).map((a) => `${a.heroName}: ${a.name}`);
    lines.push("### Sample Never-Inspected Entities");
    lines.push(`- **Heroes never opened (${es.heroes - openedHeroIds.size}):** ${uninspectedHeroes.join(", ")}${es.heroes - openedHeroIds.size > 12 ? " …" : ""}`);
    lines.push(`- **Active items never tooltip-hovered (${entityInv.items.filter((i) => i.isActive && !hoveredItemIds.has(i.id)).length}/${es.itemsActive}):** ${unhoveredActiveItems.join(", ")} …`);
    lines.push(`- **Hero abilities with T3 upgrade card never inspected (${es.heroAbilities - t3InspectedIds.size}/${es.heroAbilities}):** ${unhoveredT3.join(", ")} …`);
    lines.push("");

    // Greedy set-cover match recommendations
    lines.push("### Recommended Cached Matches (Greedy Set Cover — Standard 6v6 Only)");
    lines.push("");
    lines.push("| Priority | Match ID | Source | Patch | Newly Covered Entities | Highlights |");
    lines.push("|---:|---|---|---:|---:|---|");
    matchPlan.picked.forEach((p, idx) => {
      const heroNames = p.newHeroes.map((id) => heroById.get(id)?.name || `#${id}`);
      const hi = [
        `${heroNames.length} new heroes (${heroNames.slice(0, 6).join(", ")}${heroNames.length > 6 ? "…" : ""})`,
        p.newItemsCount ? `${p.newItemsCount} items` : "",
        p.newAbilitiesCount ? `${p.newAbilitiesCount} abilities (${p.newT3Count} at T3)` : "",
        p.hasDoors ? "Doorman doors" : "",
        p.hasStacks ? "stacks" : "",
      ].filter(Boolean).join("; ");
      lines.push(
        `| ${idx + 1} | \`${p.matchId}\` | \`${p.source}\` | ${p.patch ?? "summary"} | **+${p.newEntitiesCount}** | ${hi} |`,
      );
    });
    lines.push("");
    lines.push(
      `**Local corpus status:** ${matchPlan.corpusMatchCount} cached standard-6v6 matches locally (${matchPlan.fullTimelineCount} full timelines: \`129738985\` [patch 6839], \`134623152\` [patch 6860]; plus summary-only \`108440637\`; Street Brawl \`122134063\` strictly excluded). Together they reach **${matchPlan.corpusHeroesCovered}/${es.heroes} heroes (${pct(matchPlan.corpusHeroesCovered, es.heroes)}%)**, **${matchPlan.corpusItemsCovered}/${es.items} items (${pct(matchPlan.corpusItemsCovered, es.items)}%)**, and **${matchPlan.corpusAbilitiesCovered}/${es.heroAbilities} hero abilities (${pct(matchPlan.corpusAbilitiesCovered, es.heroAbilities)}%)** (${matchPlan.corpusT3Covered} at T3).`,
    );
    if (matchPlan.remotePassOnlyIds.length > 0) {
      lines.push(
        `**Pass-referenced matches not yet cached locally:** ${matchPlan.remotePassOnlyIds.map((id) => `\`${id}\``).join(", ")} (e.g. \`142815246\` carries Doorman doorways). **To grow the local corpus without hitting Steam/CDN or prod's replay queue:** list already-cached prod timelines read-only with \`just stats timelines\` and pull 4–6 diverse standard-6v6 timelines covering the remaining ${es.heroes - matchPlan.corpusHeroesCovered} heroes via \`just pull-timeline <id> cdn --dev\`.`,
      );
    }
  }
  lines.push("");

  // Section 9: Desktop-App / Gated Surfaces
  lines.push("## 9. Desktop-App & Release-Gated Surfaces (Tracked Separately)");
  lines.push("");
  for (const a of desktopAppAreas) {
    const covBit =
      a.cov && a.cov.linesTotal > 0 ? `${a.cov.linesHit}/${a.cov.linesTotal} lines` : "0-hit in web run";
    lines.push(
      `- ${a.key} — ${a.interactiveItems} interactive items (${a.neverTouchedInteractive.length} never-touched in web), ${covBit}`,
    );
  }
  lines.push("");

  writeFileSync(outPath, lines.join("\n"));

  return {
    outPath,
    inventoryTotal: evaluated.length,
    webInventoryTotal: webEntries.length,
    webInteractiveTotal: webInteractive.length,
    webWalkedCount: webWalked.length,
    webWalkedPct: Number(pct(webWalked.length, webEntries.length)),
    webInteractiveWalkedPct: Number(pct(webInteractiveWalked.length, webInteractive.length)),
    tracedInteractedCount: tracedInteracted.length,
    tracedSeenCount: tracedSeen.length,
    unmappedCount: unmappedEntries.length,
    nonClickTotal: nonClickEntries.length,
    nonClickWalked: nonClickWalked.length,
    coverage: mergedCov.summary,
    dataCoverage: entityInv?.available
      ? {
          pack: entityInv.activePack.name,
          clientVersion: entityInv.activePack.clientVersion,
          heroesOpened: openedHeroIds.size,
          heroesTotal: entityInv.summary.heroes,
          itemsHovered: hoveredItemIds.size,
          itemsRendered: renderedItemIds.size,
          itemsTotal: entityInv.summary.items,
          abilitiesHovered: hoveredAbilIds.size,
          abilitiesTotal: entityInv.summary.heroAbilities,
          t3Inspected: t3InspectedIds.size,
          corpusRecommended: matchPlan?.picked?.map((p) => p.matchId) || [],
        }
      : null,
    top10: webAreas.slice(0, 10).map((a, i) => ({
      rank: i + 1,
      score: a.score,
      area: a.key,
      reasons: a.reasons,
      unmapped: a.unmappedItems.length,
      neverTouched: a.neverTouchedInteractive.length,
      linesHit: a.cov?.linesHit ?? 0,
      linesTotal: a.cov?.linesTotal ?? 0,
    })),
  };
}

function sanitizeTraceMap(obj) {
  const out = {};
  for (const [rawK, v] of Object.entries(obj || {})) {
    const k = sanitizeKey(rawK);
    if (!out[k]) {
      out[k] = { ...v };
    } else {
      out[k].count = (out[k].count || 0) + (v.count || 0);
      out[k].routes = [...new Set([...(out[k].routes || []), ...(v.routes || [])])].sort();
      out[k].viewports = [...new Set([...(out[k].viewports || []), ...(v.viewports || [])])].sort();
      if (v.actions) {
        out[k].actions = [...new Set([...(out[k].actions || []), ...v.actions])].sort();
      }
    }
  }
  return out;
}

function importTraceDir(srcDir, name, rootDir = REPO_ROOT) {
  const tPath = join(srcDir, "trace.json");
  const cPath = join(srcDir, "coverage.json");
  if (!existsSync(tPath)) throw new Error(`Missing trace.json in ${srcDir}`);
  const rawTrace = JSON.parse(readFileSync(tPath, "utf8"));
  const trace = {
    ...rawTrace,
    interacted: sanitizeTraceMap(rawTrace.interacted),
    seen: sanitizeTraceMap(rawTrace.seen),
    overlaysSeen: sanitizeTraceMap(rawTrace.overlaysSeen),
  };
  const coverage = existsSync(cPath) ? JSON.parse(readFileSync(cPath, "utf8")) : null;
  const outDir = join(rootDir, "docs/qa/traces");
  mkdirSync(outDir, { recursive: true });
  const slug = String(name || trace.id || "walk").replace(/[^a-zA-Z0-9._-]+/g, "-");
  const dest = join(outDir, `${slug}.json`);
  writeFileSync(dest, JSON.stringify({ schemaVersion: 1, name: slug, trace, coverage }) + "\n");
  return dest;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const extraTraceDirs = [];
  let refreshInventory = false;
  let importSrc = null;
  let importName = null;
  let outPath = join(REPO_ROOT, "docs/qa/gap-report.md");

  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--trace-dir") extraTraceDirs.push(argv[++i]);
    else if (argv[i] === "--refresh-inventory") refreshInventory = true;
    else if (argv[i] === "--import-trace") importSrc = argv[++i];
    else if (argv[i] === "--name") importName = argv[++i];
    else if (argv[i] === "--out") outPath = resolve(argv[++i]);
  }

  if (importSrc) {
    const saved = importTraceDir(resolve(importSrc), importName, REPO_ROOT);
    console.error(`Imported sanitized trace+coverage -> ${saved}`);
  }

  const res = generateGapReport({ rootDir: REPO_ROOT, extraTraceDirs, refreshInventory, outPath });
  console.log(JSON.stringify(res, null, 2));
}
