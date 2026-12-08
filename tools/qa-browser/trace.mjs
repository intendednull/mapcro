// Automatic walk trace recorder and Chromium V8 JS coverage sourcemap aggregator
// for tools/qa-browser. Zero new dependencies (reuses @jridgewell/trace-mapping).

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../..");

function loadTraceMapping() {
  let mainRoot = null;
  try {
    const common = execFileSync("git", ["rev-parse", "--git-common-dir"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (common) mainRoot = dirname(resolve(REPO_ROOT, common));
  } catch {
    // ignore
  }
  const candidates = [
    join(REPO_ROOT, "web/node_modules/@jridgewell/trace-mapping"),
    ...(mainRoot && mainRoot !== REPO_ROOT
      ? [join(mainRoot, "web/node_modules/@jridgewell/trace-mapping")]
      : []),
    "/storage/projects/mapcro/web/node_modules/@jridgewell/trace-mapping",
  ];
  const req = createRequire(import.meta.url);
  for (const p of candidates) {
    if (existsSync(p)) return req(p);
  }
  return req("@jridgewell/trace-mapping");
}

let _traceMapping = null;
function getTraceMapping() {
  if (!_traceMapping) _traceMapping = loadTraceMapping();
  return _traceMapping;
}

const STATIC_FOLLOW_TESTIDS = new Set([
  "follow-chip",
  "follow-where",
  "follow-presenter",
  "follow-again",
  "session-follow-again",
]);

export function sanitizeTestId(tid) {
  if (!tid) return tid;
  if (STATIC_FOLLOW_TESTIDS.has(tid)) return tid;
  if (tid.startsWith("games-follow-")) return "games-follow-*";
  if (tid.startsWith("session-follow-")) return "session-follow-*";
  if (tid.startsWith("follow-")) return "follow-*";
  return tid;
}

export function sanitizeKey(key) {
  if (!key || !key.startsWith("testid:")) return key;
  return `testid:${sanitizeTestId(key.slice(7))}`;
}

export function viewportBucket(vp, touch) {
  const w = vp?.width || 1440;
  if (touch) return w < 700 ? "phone" : "tablet";
  return w < 1200 ? "narrow-desktop" : "desktop";
}

export function canonicalInteractionType(cmd, touch, key) {
  if (cmd === "tap") return "touch";
  if (cmd === "long-press") return "long-press";
  if (cmd === "focus") return "focus";
  if (cmd === "hover" || cmd === "move") return "hover";
  if (cmd === "rclick" || cmd === "rclick-at") return "rclick";
  if (cmd === "dblclick" || cmd === "dblclick-at") return touch ? "touch" : "dblclick";
  if (cmd === "click" || cmd === "click-at" || cmd === "download") return touch ? "touch" : "click";
  if (cmd === "drag" || cmd === "scrub") return "drag";
  if (cmd === "wheel") return "wheel";
  if (cmd === "resize") return "resize";
  if (cmd === "press" || cmd === "type" || cmd === "fill") {
    return cmd === "press" && key === "Tab" ? "focus" : "key";
  }
  return cmd || "other";
}

// In-page probe: captures sanitized route/mode/shell, visible data-testids, overlays,
// and optionally the element targeted by a selector or (x, y) point.
// Privacy: never captures board/session IDs, URL hashes, player names, or input values.
export function probePageInBrowser(opts) {
  const path = location.pathname || "/";
  let route = "other";
  if (path === "/" || path === "") route = "landing";
  else if (path.startsWith("/b/")) route = "board";
  else if (path.startsWith("/s/")) route = "session";

  if (document.querySelector('[data-testid="dead-link"]')) {
    route = "dead-link";
  } else if (route === "board" || route === "session") {
    const pl = document.querySelector('[data-testid="player"]');
    const inPlayer = pl && pl.getAttribute("data-state") === "match";
    route = `${route}:${inPlayer ? "player" : "scene"}`;
  }

  const vis = (el) => {
    if (!el || !(el instanceof Element)) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const st = window.getComputedStyle(el);
    return st.display !== "none" && st.visibility !== "hidden" && Number(st.opacity) !== 0;
  };

  const seenTestIds = new Set();
  for (const el of document.querySelectorAll("[data-testid]")) {
    const tid = el.getAttribute("data-testid");
    if (tid && vis(el)) seenTestIds.add(tid);
  }

  const overlays = new Set();
  const overlaySel =
    '[role="dialog"], [role="alertdialog"], [role="menu"], .p-sheet, .phone-build-sheet, details[open]';
  for (const el of document.querySelectorAll(overlaySel)) {
    if (!vis(el)) continue;
    const tid = el.getAttribute("data-testid");
    if (tid) overlays.add(`testid:${tid}`);
    else {
      const role = el.getAttribute("role") || el.tagName.toLowerCase();
      const cls = String(el.getAttribute("class") || "").split(/\s+/)[0] || "";
      overlays.add(`overlay:${role}${cls ? "." + cls : ""}`);
    }
  }

  const describeEl = (el) => {
    if (!el || !(el instanceof Element)) return null;
    const withTid = el.closest("[data-testid]");
    if (withTid) {
      return {
        key: `testid:${withTid.getAttribute("data-testid")}`,
        testid: withTid.getAttribute("data-testid"),
        tag: withTid.tagName.toLowerCase(),
      };
    }
    const ctrl = el.closest("button, a, input, select, textarea, summary, [role]");
    if (ctrl) {
      const tag = ctrl.tagName.toLowerCase();
      const role = ctrl.getAttribute("role") || "";
      const aria = ctrl.getAttribute("aria-label") || ctrl.getAttribute("data-tip") || "";
      return {
        key: `el:${tag}${role ? ":" + role : ""}${aria ? ":" + aria.slice(0, 32) : ""}`,
        testid: null,
        tag,
      };
    }
    return null;
  };

  let target = null;
  if (opts?.selector) {
    try {
      const el = document.querySelector(opts.selector);
      target = describeEl(el);
    } catch {
      // ignore non-CSS Playwright selector engines
    }
  } else if (Number.isFinite(opts?.x) && Number.isFinite(opts?.y)) {
    const stack = document.elementsFromPoint(opts.x, opts.y);
    for (const el of stack) {
      const d = describeEl(el);
      if (d) {
        target = d;
        break;
      }
    }
  } else if (opts?.activeElement) {
    target = describeEl(document.activeElement);
  }

  // Transient, tooltip, multi-user & game entity observations (sanitized: zero player names/IDs)
  const gameTips = [...document.querySelectorAll('[data-testid="game-tooltip"]')].filter(vis);
  const itemsHovered = [];
  const abilitiesHovered = [];
  let nestedTooltip = gameTips.length > 1;
  let pinnedTooltip = false;
  for (const gt of gameTips) {
    const tipId = Number(gt.getAttribute("data-tip-id"));
    const kind = gt.getAttribute("data-kind") || "";
    if (gt.closest(".gt-pinned, .gt-phone-scene")) pinnedTooltip = true;
    if (gt.querySelectorAll(".gt-component[data-item-id]").length > 0 && gameTips.length > 1) {
      nestedTooltip = true;
    }
    if (!Number.isFinite(tipId)) continue;
    if (kind === "item") {
      itemsHovered.push(tipId);
    } else if (kind === "ability") {
      const tiers = [...gt.querySelectorAll('[data-testid="game-tooltip-tier"]')];
      const bought = tiers.filter((t) => t.classList.contains("bought")).length;
      abilitiesHovered.push({ id: tipId, tiersShown: tiers.length, tiersBought: bought });
    }
  }

  const heroesOpened = new Set();
  for (const hb of document.querySelectorAll('[data-testid="hero-build"]:not([hidden])')) {
    if (!vis(hb)) continue;
    const al = hb.getAttribute("aria-label") || "";
    const m = /^(.+?)\s+build$/i.exec(al.trim());
    if (m && m[1] !== "Hero") heroesOpened.add(m[1]);
  }
  const phoneSheetHead = document.querySelector(".phone-build-sheet .phone-build-hero-name, .phone-build-sheet h2");
  if (phoneSheetHead && vis(phoneSheetHead)) {
    const txt = (phoneSheetHead.textContent || "").trim();
    if (txt && txt !== "All builds") heroesOpened.add(txt);
  }

  const itemsRendered = new Set();
  for (const el of document.querySelectorAll("[data-item-id]")) {
    if (!vis(el)) continue;
    const id = Number(el.getAttribute("data-item-id"));
    if (Number.isFinite(id)) itemsRendered.add(id);
  }

  const abilitiesRendered = new Set();
  for (const el of document.querySelectorAll("[data-ability-id]")) {
    if (!vis(el)) continue;
    const id = Number(el.getAttribute("data-ability-id"));
    if (Number.isFinite(id)) abilitiesRendered.add(id);
  }

  const buildOrderKinds = new Set();
  for (const el of document.querySelectorAll('[data-testid="build-order-row"]')) {
    const k = el.getAttribute("data-kind");
    if (k && vis(el)) buildOrderKinds.add(k);
  }

  const mapObjectsSeen = new Set();
  const mapEl = document.querySelector('[data-testid="map"]');
  if (mapEl) {
    for (const el of mapEl.querySelectorAll("[data-kind], [data-key]")) {
      if (!vis(el)) continue;
      const k = el.getAttribute("data-kind");
      if (k) mapObjectsSeen.add(k);
      const dk = el.getAttribute("data-key");
      if (dk && dk.includes(":")) mapObjectsSeen.add(dk.split(":")[0]);
    }
    if (mapEl.querySelector('[data-testid="door"], .door-badge')) mapObjectsSeen.add("doorman_doorway_linked");
    if (mapEl.querySelector('[data-testid="urn"]')) mapObjectsSeen.add("urn");
    if (mapEl.querySelector('[data-testid="rift"]')) mapObjectsSeen.add("rift");
  }

  const effectsRendered = [...document.querySelectorAll('[data-testid="active-effect"]')].some(vis);

  const transient = [];
  if (seenTestIds.has("chrome-tip")) transient.push("chrome-tip");
  if (seenTestIds.has("hover-label")) transient.push("hover-label");
  if (gameTips.length > 0) transient.push("game-tooltip");
  if (nestedTooltip) transient.push("game-tooltip-nested");
  if (pinnedTooltip) transient.push("game-tooltip-pinned");
  if (document.querySelector(".mm-host.lite")) {
    const liteVis = [...document.querySelectorAll(".mm-host.lite")].some(vis);
    if (liteVis) transient.push("scene-hover-thumbnail");
  }
  for (const tEl of document.querySelectorAll('[data-testid="toast"], [data-testid="session-toast"]')) {
    if (!vis(tEl)) continue;
    transient.push("toast");
    const txt = (tEl.textContent || "").toLowerCase();
    if (txt.includes("undo")) transient.push("undo-toast");
    if (txt.includes("changed elsewhere")) transient.push("edit-conflict-toast");
  }
  const saveEl = document.querySelector('[data-testid="save-status"]');
  if (saveEl) {
    const st = saveEl.getAttribute("data-state");
    if (st && st !== "saved") transient.push(`save-status:${st}`);
  }
  for (const k of ["dead-link", "no-access", "match-notice", "phone-notes-empty", "session-empty", "upload-progress", "replay-prompt", "dismiss-rejection"]) {
    if (seenTestIds.has(k)) transient.push(k);
  }

  const multiUser = [];
  if (seenTestIds.has("follow-chip")) multiUser.push("follow-chip");
  if (seenTestIds.has("follow-presenter")) multiUser.push("presenter-present");
  if (seenTestIds.has("stop-following")) multiUser.push("following-active");
  if (seenTestIds.has("no-access") || seenTestIds.has("games-person-no-access")) multiUser.push("grant-revoked");
  if (transient.includes("edit-conflict-toast")) multiUser.push("edit-conflict");
  const peopleRows = document.querySelectorAll('[data-testid="people"] li, [data-testid="games-person"]');
  if (peopleRows.length > 1) multiUser.push("multi-peer-present");

  return {
    route,
    phoneShell: document.documentElement.classList.contains("phone-shell"),
    viewport: { width: window.innerWidth, height: window.innerHeight },
    seenTestIds: [...seenTestIds],
    overlays: [...overlays],
    target,
    transient,
    multiUser,
    entities: {
      heroesOpened: [...heroesOpened],
      itemsRendered: [...itemsRendered],
      itemsHovered,
      abilitiesRendered: [...abilitiesRendered],
      abilitiesHovered,
      buildOrderKinds: [...buildOrderKinds],
      effectsRendered,
      mapObjectsSeen: [...mapObjectsSeen],
    },
  };
}

export class WalkTrace {
  constructor({ id, traceDir, webDir, sourcemapDir, commit, pack }) {
    this.id = id;
    this.traceDir = traceDir;
    this.webDir = webDir || null;
    this.sourcemapDir = sourcemapDir || null;
    this.commit = commit || null;
    this.pack = pack || null;
    this.startedAt = new Date().toISOString();
    this.commands = {};
    this.interactionTypeCounts = {};
    this.viewports = new Set();
    this.viewportBuckets = new Set();
    this.routes = new Set();
    this.states = new Map(); // "route|bucket" -> { seen, interacted }
    this.seen = new Map(); // key -> { count, routes: Set, viewports: Set }
    this.interacted = new Map(); // key -> { count, actions: Set, types: Set, typeViewports: Map<type, Set<vp>>, routes: Set, viewports: Set }
    this.overlaysSeen = new Map(); // key -> { count, routes: Set, viewports: Set }
    this.keysUsed = new Map(); // key -> { count, routes: Set, viewports: Set }
    this.resizes = { transitions: new Set(), orientations: new Set() };
    this.transientStates = new Map(); // name -> { count, viewports: Set, routes: Set }
    this.multiUserStates = new Map(); // name -> { count, viewports: Set, routes: Set }
    this.entities = {
      heroesOpened: new Map(),
      itemsRendered: new Map(),
      itemsHovered: new Map(),
      abilitiesRendered: new Map(),
      abilitiesHovered: new Map(),
      abilityTiersInspected: new Map(), // id -> { tiersShown, tiersBought, viewports: Set }
      buildOrderKinds: new Map(),
      effectsRendered: new Set(), // viewport buckets
      mapObjectsSeen: new Map(),
    };
    this.coverage = new CoverageAggregator({ webDir, sourcemapDir });
    mkdirSync(this.traceDir, { recursive: true });
  }

  recordCommand(cmd) {
    this.commands[cmd] = (this.commands[cmd] || 0) + 1;
  }

  recordResize(fromVp, toVp, touch) {
    if (!toVp) return;
    const fromB = fromVp ? viewportBucket(fromVp, Boolean(touch)) : null;
    const toB = viewportBucket(toVp, Boolean(touch));
    if (fromVp) {
      this.resizes.transitions.add(`${fromVp.width}x${fromVp.height}->${toVp.width}x${toVp.height}`);
      if (fromB !== toB) this.resizes.transitions.add(`${fromB}->${toB}`);
      const fromOri = fromVp.width >= fromVp.height ? "landscape" : "portrait";
      const toOri = toVp.width >= toVp.height ? "landscape" : "portrait";
      if (fromOri !== toOri) {
        this.resizes.orientations.add(`${toB}:${fromOri}->${toOri}`);
      }
    }
    this.resizes.orientations.add(`${toB}:${toVp.width >= toVp.height ? "landscape" : "portrait"}`);
    this.interactionTypeCounts.resize = (this.interactionTypeCounts.resize || 0) + 1;
  }

  _bumpEntity(map, key, bucket) {
    const k = String(key);
    const set = map.get(k) || new Set();
    set.add(bucket);
    map.set(k, set);
  }

  recordProbe(probe, { action, touch, fallbackKey, key } = {}) {
    if (!probe) return;
    const bucket = viewportBucket(probe.viewport, Boolean(touch));
    const vpLabel = `${probe.viewport.width}x${probe.viewport.height}${touch ? " touch" : ""}`;
    this.viewports.add(vpLabel);
    this.viewportBuckets.add(bucket);
    this.routes.add(probe.route);
    this.resizes.orientations.add(`${bucket}:${probe.viewport.width >= probe.viewport.height ? "landscape" : "portrait"}`);

    const stateKey = `${probe.route}|${bucket}`;
    const st = this.states.get(stateKey) || { seen: 0, interacted: 0 };
    st.seen++;

    for (const rawTid of probe.seenTestIds || []) {
      const k = `testid:${sanitizeTestId(rawTid)}`;
      const rec = this.seen.get(k) || { count: 0, routes: new Set(), viewports: new Set() };
      rec.count++;
      rec.routes.add(probe.route);
      rec.viewports.add(bucket);
      this.seen.set(k, rec);
    }

    for (const rawOv of probe.overlays || []) {
      const ov = sanitizeKey(rawOv);
      const rec = this.overlaysSeen.get(ov) || { count: 0, routes: new Set(), viewports: new Set() };
      rec.count++;
      rec.routes.add(probe.route);
      rec.viewports.add(bucket);
      this.overlaysSeen.set(ov, rec);
    }

    for (const tr of probe.transient || []) {
      const rec = this.transientStates.get(tr) || { count: 0, viewports: new Set(), routes: new Set() };
      rec.count++;
      rec.viewports.add(bucket);
      rec.routes.add(probe.route);
      this.transientStates.set(tr, rec);
    }

    for (const mu of probe.multiUser || []) {
      const rec = this.multiUserStates.get(mu) || { count: 0, viewports: new Set(), routes: new Set() };
      rec.count++;
      rec.viewports.add(bucket);
      rec.routes.add(probe.route);
      this.multiUserStates.set(mu, rec);
    }

    if (probe.entities) {
      const ent = probe.entities;
      for (const h of ent.heroesOpened || []) this._bumpEntity(this.entities.heroesOpened, h, bucket);
      for (const i of ent.itemsRendered || []) this._bumpEntity(this.entities.itemsRendered, i, bucket);
      for (const i of ent.itemsHovered || []) this._bumpEntity(this.entities.itemsHovered, i, bucket);
      for (const a of ent.abilitiesRendered || []) this._bumpEntity(this.entities.abilitiesRendered, a, bucket);
      for (const a of ent.abilitiesHovered || []) {
        this._bumpEntity(this.entities.abilitiesHovered, a.id, bucket);
        const cur = this.entities.abilityTiersInspected.get(String(a.id)) || {
          tiersShown: 0,
          tiersBought: 0,
          viewports: new Set(),
        };
        cur.tiersShown = Math.max(cur.tiersShown, a.tiersShown || 0);
        cur.tiersBought = Math.max(cur.tiersBought, a.tiersBought || 0);
        cur.viewports.add(bucket);
        this.entities.abilityTiersInspected.set(String(a.id), cur);
      }
      for (const bk of ent.buildOrderKinds || []) this._bumpEntity(this.entities.buildOrderKinds, bk, bucket);
      if (ent.effectsRendered) this.entities.effectsRendered.add(bucket);
      for (const mo of ent.mapObjectsSeen || []) this._bumpEntity(this.entities.mapObjectsSeen, mo, bucket);
    }

    if (action) {
      const itype = canonicalInteractionType(action, Boolean(touch), key);
      this.interactionTypeCounts[itype] = (this.interactionTypeCounts[itype] || 0) + 1;

      if (action === "press" && key) {
        const kr = this.keysUsed.get(key) || { count: 0, routes: new Set(), viewports: new Set() };
        kr.count++;
        kr.routes.add(probe.route);
        kr.viewports.add(bucket);
        this.keysUsed.set(key, kr);
      }

      const hitKey = sanitizeKey(probe.target?.key || fallbackKey || null);
      if (hitKey) {
        st.interacted++;
        const rec = this.interacted.get(hitKey) || {
          count: 0,
          actions: new Set(),
          types: new Set(),
          typeViewports: new Map(),
          routes: new Set(),
          viewports: new Set(),
        };
        rec.count++;
        rec.actions.add(action);
        rec.types.add(itype);
        const tv = rec.typeViewports.get(itype) || new Set();
        tv.add(bucket);
        rec.typeViewports.set(itype, tv);
        rec.routes.add(probe.route);
        rec.viewports.add(bucket);
        this.interacted.set(hitKey, rec);
      }

      // Also attribute observed tooltip/hover-label activations to the interaction type & viewport
      if (probe.transient?.includes("chrome-tip")) {
        const ctRec = this.interacted.get("testid:chrome-tip") || {
          count: 0,
          actions: new Set(),
          types: new Set(),
          typeViewports: new Map(),
          routes: new Set(),
          viewports: new Set(),
        };
        ctRec.count++;
        ctRec.actions.add(action);
        ctRec.types.add(itype);
        const tv = ctRec.typeViewports.get(itype) || new Set();
        tv.add(bucket);
        ctRec.typeViewports.set(itype, tv);
        ctRec.routes.add(probe.route);
        ctRec.viewports.add(bucket);
        this.interacted.set("testid:chrome-tip", ctRec);
      }
      if (probe.transient?.includes("game-tooltip")) {
        const gtRec = this.interacted.get("testid:game-tooltip") || {
          count: 0,
          actions: new Set(),
          types: new Set(),
          typeViewports: new Map(),
          routes: new Set(),
          viewports: new Set(),
        };
        gtRec.count++;
        gtRec.actions.add(action);
        gtRec.types.add(itype);
        const tv = gtRec.typeViewports.get(itype) || new Set();
        tv.add(bucket);
        gtRec.typeViewports.set(itype, tv);
        gtRec.routes.add(probe.route);
        gtRec.viewports.add(bucket);
        this.interacted.set("testid:game-tooltip", gtRec);
      }
      if (probe.transient?.includes("hover-label")) {
        const hlRec = this.interacted.get("testid:hover-label") || {
          count: 0,
          actions: new Set(),
          types: new Set(),
          typeViewports: new Map(),
          routes: new Set(),
          viewports: new Set(),
        };
        hlRec.count++;
        hlRec.actions.add(action);
        hlRec.types.add(itype);
        const tv = hlRec.typeViewports.get(itype) || new Set();
        tv.add(bucket);
        hlRec.typeViewports.set(itype, tv);
        hlRec.routes.add(probe.route);
        hlRec.viewports.add(bucket);
        this.interacted.set("testid:hover-label", hlRec);
      }
    }

    this.states.set(stateKey, st);
  }

  toTraceJSON() {
    const serMap = (m, extra) =>
      Object.fromEntries(
        [...m.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => [k, extra(v)]),
      );
    const serEntityMap = (m) =>
      Object.fromEntries(
        [...m.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, s]) => [k, [...s].sort()]),
      );
    return {
      schemaVersion: 2,
      id: this.id,
      commit: this.commit,
      pack: this.pack,
      startedAt: this.startedAt,
      updatedAt: new Date().toISOString(),
      commands: this.commands,
      interactionTypeCounts: this.interactionTypeCounts,
      viewports: [...this.viewports].sort(),
      viewportBuckets: [...this.viewportBuckets].sort(),
      routes: [...this.routes].sort(),
      states: Object.fromEntries([...this.states.entries()].sort(([a], [b]) => a.localeCompare(b))),
      interacted: serMap(this.interacted, (v) => ({
        count: v.count,
        actions: [...v.actions].sort(),
        types: [...(v.types || [])].sort(),
        typeViewports: Object.fromEntries(
          [...(v.typeViewports?.entries() || [])]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([t, s]) => [t, [...s].sort()]),
        ),
        routes: [...v.routes].sort(),
        viewports: [...v.viewports].sort(),
      })),
      seen: serMap(this.seen, (v) => ({
        count: v.count,
        routes: [...v.routes].sort(),
        viewports: [...v.viewports].sort(),
      })),
      overlaysSeen: serMap(this.overlaysSeen, (v) => ({
        count: v.count,
        routes: [...v.routes].sort(),
        viewports: [...v.viewports].sort(),
      })),
      keysUsed: serMap(this.keysUsed, (v) => ({
        count: v.count,
        routes: [...v.routes].sort(),
        viewports: [...v.viewports].sort(),
      })),
      resizes: {
        transitions: [...this.resizes.transitions].sort(),
        orientations: [...this.resizes.orientations].sort(),
      },
      transientStates: serMap(this.transientStates, (v) => ({
        count: v.count,
        routes: [...v.routes].sort(),
        viewports: [...v.viewports].sort(),
      })),
      multiUserStates: serMap(this.multiUserStates, (v) => ({
        count: v.count,
        routes: [...v.routes].sort(),
        viewports: [...v.viewports].sort(),
      })),
      entities: {
        pack: this.pack,
        heroesOpened: serEntityMap(this.entities.heroesOpened),
        itemsRendered: serEntityMap(this.entities.itemsRendered),
        itemsHovered: serEntityMap(this.entities.itemsHovered),
        abilitiesRendered: serEntityMap(this.entities.abilitiesRendered),
        abilitiesHovered: serEntityMap(this.entities.abilitiesHovered),
        abilityTiersInspected: serMap(this.entities.abilityTiersInspected, (v) => ({
          tiersShown: v.tiersShown,
          tiersBought: v.tiersBought,
          viewports: [...v.viewports].sort(),
        })),
        buildOrderKinds: serEntityMap(this.entities.buildOrderKinds),
        effectsRendered: [...this.entities.effectsRendered].sort(),
        mapObjectsSeen: serEntityMap(this.entities.mapObjectsSeen),
      },
    };
  }

  save() {
    mkdirSync(this.traceDir, { recursive: true });
    const traceJson = this.toTraceJSON();
    const covJson = this.coverage.toJSON();
    writeFileSync(join(this.traceDir, "trace.json"), JSON.stringify(traceJson, null, 2) + "\n");
    writeFileSync(join(this.traceDir, "coverage.json"), JSON.stringify(covJson, null, 2) + "\n");
    return {
      traceDir: this.traceDir,
      routes: traceJson.routes.length,
      viewports: traceJson.viewports,
      interactedCount: this.interacted.size,
      seenCount: this.seen.size,
      coverage: covJson.summary,
    };
  }
}

// ---- V8 JS coverage -> SourceMap -> web/src aggregator ----

function buildLineStarts(source) {
  const starts = [0];
  for (let i = 0; i < source.length; i++) {
    if (source.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

function offsetToLineCol(starts, offset) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo + 1, column: Math.max(0, offset - starts[lo]) };
}

function lineColToOffset(starts, line1, col0) {
  const idx = Math.max(0, Math.min(starts.length - 1, line1 - 1));
  return starts[idx] + Math.max(0, col0);
}

// Flatten V8 nested function/block ranges into sorted non-overlapping segments [start, end, count].
export function flattenV8Ranges(functions) {
  const all = [];
  for (const fn of functions || []) {
    for (const r of fn.ranges || []) {
      if (r.endOffset > r.startOffset) {
        all.push({ start: r.startOffset, end: r.endOffset, count: r.count });
      }
    }
  }
  if (all.length === 0) return [];
  all.sort((a, b) => a.start - b.start || b.end - a.end);

  const segments = [];
  const stack = [];
  let cursor = 0;

  const advanceTo = (pos) => {
    while (stack.length > 0 && stack[stack.length - 1].end <= pos) {
      const top = stack.pop();
      if (top.end > cursor) {
        segments.push({ start: cursor, end: top.end, count: top.count });
        cursor = top.end;
      }
    }
    if (stack.length > 0 && pos > cursor) {
      segments.push({ start: cursor, end: pos, count: stack[stack.length - 1].count });
      cursor = pos;
    } else if (pos > cursor) {
      cursor = pos;
    }
  };

  for (const r of all) {
    advanceTo(r.start);
    stack.push(r);
  }
  advanceTo(Infinity);
  return segments;
}

function lookupSegmentCount(segments, offset) {
  let lo = 0;
  let hi = segments.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = segments[mid];
    if (offset < s.start) hi = mid - 1;
    else if (offset >= s.end) lo = mid + 1;
    else return s.count;
  }
  return 0;
}

function normalizeSourcePath(src, scriptUrl) {
  if (!src) return null;
  let s = String(src).replace(/\\/g, "/");
  // Strip Vite query strings (?v=..., ?import)
  s = s.replace(/\?.*$/, "");
  if (s.includes("node_modules/") || s.startsWith("\0") || s.startsWith("vite/")) return null;

  // Match web/src/... directly
  const mWeb = /(?:^|\/)(web\/src\/.+\.(?:ts|tsx))$/.exec(s);
  if (mWeb) {
    const p = mWeb[1];
    if (p.startsWith("web/src/gen/") || p.startsWith("web/src/wasm/") || p.startsWith("web/src/wasm-replay/")) {
      return null;
    }
    return p;
  }
  // Relative paths emitted by Vite build sourcemaps (e.g. "../../src/board/Board.tsx" or "src/...")
  const mSrc = /(?:^|\/)src\/(.+\.(?:ts|tsx))$/.exec(s);
  if (mSrc) {
    const p = `web/src/${mSrc[1]}`;
    if (p.startsWith("web/src/gen/") || p.startsWith("web/src/wasm/") || p.startsWith("web/src/wasm-replay/")) {
      return null;
    }
    return p;
  }
  // Vite dev server URL directly serving /src/...
  if (scriptUrl && /\/src\/.+\.(?:ts|tsx)/.test(scriptUrl)) {
    const mUrl = /\/src\/([^?#]+\.(?:ts|tsx))/.exec(scriptUrl);
    if (mUrl) {
      const p = `web/src/${mUrl[1]}`;
      if (!p.startsWith("web/src/gen/") && !p.startsWith("web/src/wasm/") && !p.startsWith("web/src/wasm-replay/")) {
        return p;
      }
    }
  }
  return null;
}

function extractInlineMap(source) {
  const m = /\/\/[#@]\s*sourceMappingURL=data:application\/json[^,]*;base64,([A-Za-z0-9+/=]+)\s*$/.exec(
    source.slice(-Math.min(source.length, 4_000_000)),
  );
  if (!m) return null;
  try {
    return JSON.parse(Buffer.from(m[1], "base64").toString("utf8"));
  } catch {
    return null;
  }
}

function extractMapUrlRef(source) {
  const tail = source.slice(-512);
  const m = /\/\/[#@]\s*sourceMappingURL=([^\s]+)\s*$/m.exec(tail);
  return m ? m[1] : null;
}

export class CoverageAggregator {
  constructor({ webDir, sourcemapDir } = {}) {
    this.webDir = webDir || null;
    this.sourcemapDir = sourcemapDir || null;
    this.scriptsSeen = 0;
    this.scriptsMapped = 0;
    this.scriptsMissingMap = new Set();
    // file -> { lines: Map<line, bool>, funcs: Map<key, {name,line,col,hit}>, branches: Map<key, {line,col,endLine,hit}> }
    this.files = new Map();
    this._sourceLinesCache = new Map();
  }

  _fileEntry(file) {
    let e = this.files.get(file);
    if (!e) {
      e = { lines: new Map(), funcs: new Map(), branches: new Map() };
      this.files.set(file, e);
    }
    return e;
  }

  _sourceLine(relFile, line1) {
    let lines = this._sourceLinesCache.get(relFile);
    if (!lines) {
      const p = join(REPO_ROOT, relFile);
      lines = existsSync(p) ? readFileSync(p, "utf8").split("\n") : [];
      this._sourceLinesCache.set(relFile, lines);
    }
    return (lines[line1 - 1] || "").trim();
  }

  _guessFuncName(relFile, line1, v8Name) {
    if (v8Name && v8Name.length > 1 && !/^[a-zA-Z0-9_$]{1,2}$/.test(v8Name)) return v8Name;
    const src = this._sourceLine(relFile, line1);
    const m =
      /(?:function\s+([A-Za-z0-9_$]+)|(?:const|let|var)\s+([A-Za-z0-9_$]+)\s*=|([A-Za-z0-9_$]+)\s*[:(])/.exec(
        src,
      );
    return (m && (m[1] || m[2] || m[3])) || v8Name || `anon@${line1}`;
  }

  async _loadSourceMap(url, source) {
    const inline = extractInlineMap(source);
    if (inline) return inline;

    const ref = extractMapUrlRef(source);
    const urlPath = (() => {
      try {
        return new URL(url).pathname.replace(/^\/+/, "");
      } catch {
        return "";
      }
    })();

    const searchDirs = [this.sourcemapDir, this.webDir, join(REPO_ROOT, "web/dist")].filter(Boolean);
    const candidates = [];
    for (const dir of searchDirs) {
      if (urlPath) {
        candidates.push(join(dir, `${urlPath}.map`));
        if (ref && !ref.startsWith("data:")) {
          candidates.push(join(dir, dirname(urlPath), ref));
        }
      }
      if (ref && !ref.startsWith("data:")) {
        candidates.push(join(dir, "assets", basename(ref)));
      }
      if (urlPath) {
        candidates.push(join(dir, "assets", `${basename(urlPath)}.map`));
      }
    }
    for (const p of candidates) {
      if (existsSync(p)) {
        try {
          return JSON.parse(readFileSync(p, "utf8"));
        } catch {
          // try next
        }
      }
    }

    // Try fetching <url>.map if running against a local server that serves maps
    if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i.test(url)) {
      try {
        const mapUrl = ref && !ref.startsWith("data:") ? new URL(ref, url).href : `${url}.map`;
        const resp = await fetch(mapUrl, { signal: AbortSignal.timeout(2000) });
        if (resp.ok) return await resp.json();
      } catch {
        // ignore
      }
    }
    return null;
  }

  async ingest(entries) {
    const { TraceMap, originalPositionFor, eachMapping } = getTraceMapping();

    for (const entry of entries || []) {
      const url = entry?.url || "";
      const source = entry?.source || "";
      if (!url || !source || !/^https?:\/\//i.test(url)) continue;
      if (url.includes("/@vite/") || url.includes("/node_modules/") || url.includes("wasm")) continue;

      this.scriptsSeen++;
      const rawMap = await this._loadSourceMap(url, source);
      if (!rawMap) {
        this.scriptsMissingMap.add(basename(url.split("?")[0]));
        continue;
      }
      this.scriptsMapped++;

      const tm = new TraceMap(rawMap);
      const lineStarts = buildLineStarts(source);
      const segments = flattenV8Ranges(entry.functions);

      // 1. Line coverage via every mapping point in the source map
      eachMapping(tm, (m) => {
        if (!m.source || m.originalLine == null) return;
        const origFile = normalizeSourcePath(m.source, url);
        if (!origFile) return;
        const genOff = lineColToOffset(lineStarts, m.generatedLine, m.generatedColumn);
        const count = lookupSegmentCount(segments, genOff);
        const fe = this._fileEntry(origFile);
        const prev = fe.lines.get(m.originalLine) || false;
        fe.lines.set(m.originalLine, prev || count > 0);
      });

      // 2. Function and branch (block) coverage from V8 function/sub-range entries
      for (const fn of entry.functions || []) {
        const ranges = fn.ranges || [];
        if (ranges.length === 0) continue;
        const outer = ranges[0];
        const lc = offsetToLineCol(lineStarts, outer.startOffset);
        const orig = originalPositionFor(tm, lc);
        const origFile = normalizeSourcePath(orig.source, url);
        if (origFile && orig.line != null && !(outer.startOffset === 0 && !fn.functionName)) {
          const fe = this._fileEntry(origFile);
          const fKey = `${orig.line}:${orig.column ?? 0}`;
          const prev = fe.funcs.get(fKey);
          const hit = outer.count > 0 || Boolean(prev?.hit);
          fe.funcs.set(fKey, {
            name: prev?.name || this._guessFuncName(origFile, orig.line, fn.functionName),
            line: orig.line,
            col: orig.column ?? 0,
            hit,
          });
        }

        // Nested sub-ranges represent conditional/block branches inside the function
        for (let i = 1; i < ranges.length; i++) {
          const r = ranges[i];
          if (r.endOffset - r.startOffset < 2) continue;
          const bStart = offsetToLineCol(lineStarts, r.startOffset);
          const bOrig = originalPositionFor(tm, bStart);
          const bFile = normalizeSourcePath(bOrig.source, url);
          if (!bFile || bOrig.line == null) continue;
          const bEnd = originalPositionFor(tm, offsetToLineCol(lineStarts, Math.max(r.startOffset, r.endOffset - 1)));
          const fe = this._fileEntry(bFile);
          const bKey = `${bOrig.line}:${bOrig.column ?? 0}`;
          const prev = fe.branches.get(bKey);
          fe.branches.set(bKey, {
            line: bOrig.line,
            col: bOrig.column ?? 0,
            endLine: bEnd.line || bOrig.line,
            hit: r.count > 0 || Boolean(prev?.hit),
          });
        }
      }
    }
  }

  toJSON() {
    const filesOut = {};
    let linesTotal = 0;
    let linesHit = 0;
    let funcsTotal = 0;
    let funcsHit = 0;
    let branchesTotal = 0;
    let branchesHit = 0;

    for (const [file, fe] of [...this.files.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const lTotal = fe.lines.size;
      const lHit = [...fe.lines.values()].filter(Boolean).length;
      const fList = [...fe.funcs.values()].sort((a, b) => a.line - b.line || a.col - b.col);
      const fHit = fList.filter((x) => x.hit).length;
      const bList = [...fe.branches.values()].sort((a, b) => a.line - b.line || a.col - b.col);
      const bHit = bList.filter((x) => x.hit).length;

      linesTotal += lTotal;
      linesHit += lHit;
      funcsTotal += fList.length;
      funcsHit += fHit;
      branchesTotal += bList.length;
      branchesHit += bHit;

      filesOut[file] = {
        linesTotal: lTotal,
        linesHit: lHit,
        funcsTotal: fList.length,
        funcsHit: fHit,
        branchesTotal: bList.length,
        branchesHit: bHit,
        hitLines: [...fe.lines.entries()].filter(([, v]) => v).map(([k]) => k).sort((a, b) => a - b),
        unhitLines: [...fe.lines.entries()].filter(([, v]) => !v).map(([k]) => k).sort((a, b) => a - b),
        zeroFuncs: fList
          .filter((x) => !x.hit)
          .map((x) => ({ name: x.name, line: x.line, col: x.col })),
        zeroBranches: bList
          .filter((x) => !x.hit)
          .map((x) => ({
            line: x.line,
            col: x.col,
            endLine: x.endLine,
            snippet: this._sourceLine(file, x.line).slice(0, 100),
          })),
      };
    }

    const pct = (h, t) => (t > 0 ? Number(((h / t) * 100).toFixed(1)) : 0);
    return {
      schemaVersion: 1,
      scriptsSeen: this.scriptsSeen,
      scriptsMapped: this.scriptsMapped,
      scriptsMissingMap: [...this.scriptsMissingMap].sort(),
      summary: {
        filesMapped: this.files.size,
        linesTotal,
        linesHit,
        linesPct: pct(linesHit, linesTotal),
        funcsTotal,
        funcsHit,
        funcsPct: pct(funcsHit, funcsTotal),
        branchesTotal,
        branchesHit,
        branchesPct: pct(branchesHit, branchesTotal),
      },
      files: filesOut,
    };
  }
}

export function listAllWebSourceFiles(rootDir = REPO_ROOT) {
  const srcRoot = join(rootDir, "web/src");
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      if (existsSync(full) && name !== "gen" && name !== "wasm" && name !== "wasm-replay") {
        let isDir = false;
        try {
          isDir = readdirSync(full) !== null;
        } catch {
          isDir = false;
        }
        if (isDir) walk(full);
        else if (/\.(ts|tsx)$/.test(name) && !name.endsWith(".d.ts") && name !== "fallback-data.ts") {
          out.push(relative(rootDir, full).replace(/\\/g, "/"));
        }
      }
    }
  };
  walk(srcRoot);
  return out;
}
