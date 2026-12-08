#!/usr/bin/env node
// Static UI inventory extractor for mapcro.
// Parses web/src/**/*.{ts,tsx} via TypeScript's AST (reused from web/node_modules)
// and writes docs/qa/ui-inventory.json, linking each UI element to docs/qa/feature-map.md rows.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../..");

function findGitCommonRoot() {
  try {
    const common = execFileSync("git", ["rev-parse", "--git-common-dir"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return common ? dirname(resolve(REPO_ROOT, common)) : null;
  } catch {
    return null;
  }
}

export function loadNodeModule(subpath) {
  const mainRoot = findGitCommonRoot();
  const candidates = [
    join(REPO_ROOT, "web/node_modules", subpath),
    ...(mainRoot && mainRoot !== REPO_ROOT ? [join(mainRoot, "web/node_modules", subpath)] : []),
    join("/storage/projects/mapcro/web/node_modules", subpath),
  ];
  const req = createRequire(import.meta.url);
  for (const p of candidates) {
    if (existsSync(p)) return req(p);
  }
  return req(subpath);
}

const ts = loadNodeModule("typescript");

const VIZ_TESTIDS = new Set([
  "trooper",
  "tok-health",
  "scrub-tick",
  "lane-edge",
  "lane-path",
  "recap-hit",
  "recap-icon",
]);

const INTERACTIVE_TAGS = new Set(["button", "a", "input", "select", "textarea", "summary"]);
const INTERACTIVE_ROLES = new Set([
  "button",
  "tab",
  "menuitem",
  "checkbox",
  "switch",
  "slider",
  "option",
  "dialog",
  "alertdialog",
  "menu",
  "listbox",
]);

function walkSourceFiles(dir, out = []) {
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (name === "gen" || name === "wasm" || name === "wasm-replay") continue;
      walkSourceFiles(full, out);
    } else if (/\.(ts|tsx)$/.test(name) && !name.endsWith(".d.ts")) {
      out.push(full);
    }
  }
  return out;
}

export function parseFeatureMap(mdPath) {
  const text = readFileSync(mdPath, "utf8");
  const rows = new Map();
  for (const line of text.split("\n")) {
    const m = /^\|\s*(FM-\d+)\s*\|\s*([^|]+)\|\s*([^|]+)\|\s*`?([^`|]+)`?\s*\|\s*([^|]+)\|\s*([^|]+)\|/.exec(line);
    if (!m) continue;
    rows.set(m[1], {
      id: m[1],
      area: m[2].trim(),
      feature: m[3].trim(),
      depth: m[4].trim(),
      lastPass: m[5].trim(),
      tests: m[6].trim(),
    });
  }
  return rows;
}

function lineOf(sf, node) {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

function extractStringValues(expr) {
  if (!expr) return [];
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return [expr.text];
  }
  if (ts.isJsxExpression(expr)) return extractStringValues(expr.expression);
  if (ts.isParenthesizedExpression(expr)) return extractStringValues(expr.expression);
  if (ts.isAsExpression(expr) || ts.isNonNullExpression(expr)) {
    return extractStringValues(expr.expression);
  }
  if (ts.isConditionalExpression(expr)) {
    return [...extractStringValues(expr.whenTrue), ...extractStringValues(expr.whenFalse)];
  }
  if (ts.isTemplateExpression(expr)) {
    let pattern = expr.head.text;
    for (const span of expr.templateSpans) {
      pattern += "*" + span.literal.text;
    }
    return [pattern];
  }
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
    return [...extractStringValues(expr.left), ...extractStringValues(expr.right)];
  }
  return [];
}

function getJsxTag(node) {
  const tag = ts.isJsxElement(node) ? node.openingElement.tagName : node.tagName;
  return tag.getText();
}

function getJsxAttrs(node) {
  const list = ts.isJsxElement(node) ? node.openingElement.attributes : node.attributes;
  const map = new Map();
  for (const prop of list.properties) {
    if (!ts.isJsxAttribute(prop)) continue;
    map.set(prop.name.getText(), prop.initializer);
  }
  return map;
}

function jsxAttrString(attrs, name) {
  const init = attrs.get(name);
  if (!init) return "";
  const vals = extractStringValues(init);
  return vals[0] || "";
}

function jsxInnerText(node) {
  if (!ts.isJsxElement(node)) return "";
  const bits = [];
  for (const child of node.children) {
    if (ts.isJsxText(child)) {
      const t = child.text.replace(/\s+/g, " ").trim();
      if (t) bits.push(t);
    } else if (ts.isJsxExpression(child) && child.expression) {
      const vals = extractStringValues(child.expression);
      if (vals.length === 1 && vals[0].length <= 32) bits.push(vals[0]);
    }
  }
  return bits.join(" ").slice(0, 60);
}

function isTrivialPreventDefault(init) {
  if (!init || !ts.isJsxExpression(init) || !init.expression) return false;
  const txt = init.expression.getText().replace(/\s+/g, "");
  return /^\([^)]*\)=>[^.]+\.preventDefault\(\)$/.test(txt);
}

function classifyKind({ tag, role, testid, attrs, isMenuItem }) {
  const t = testid || "";
  if (isMenuItem || role === "menuitem") return "menu-item";
  if (tag === "ModalScrim" || role === "dialog" || role === "alertdialog" || /-dialog$|^join-card$|^hero-picker$|^replay-prompt$|^feedback-modal$|^add-game-dialog$/.test(t)) {
    return "dialog";
  }
  if (tag === "ContextMenu" || role === "menu" || /menu$|clear-pop$/.test(t)) return "menu";
  if (tag === "PhoneSheet" || tag === "PhoneBuildSheet" || /-sheet$|^phone-build-sheet$|^games-sheet$/.test(t)) {
    return "sheet";
  }
  if (/drawer$/.test(t) || tag === "SceneTree") return "drawer";
  if (tag === "details" || /tooltip|tip$|recap$|hover-label|^chrome-tip$/.test(t)) return "popover";
  if (VIZ_TESTIDS.has(t)) return "viz";
  if (tag === "Toast" || role === "status" || role === "alert" || /toast|banner|status|chip|badge/.test(t)) {
    return "status";
  }
  if (
    role === "tab" ||
    role === "switch" ||
    role === "checkbox" ||
    attrs?.has("aria-pressed") ||
    attrs?.has("aria-expanded") ||
    attrs?.has("aria-selected") ||
    (tag === "input" && ["checkbox", "radio"].includes(jsxAttrString(attrs, "type"))) ||
    /^mode-|^toggle-|-toggle$|^vis-|^vision-|^flip-map$|^all-builds|^dock-|^phone-edit|^tool-/.test(t)
  ) {
    return "toggle";
  }
  if (tag === "input" || tag === "textarea" || tag === "select" || tag === "InlineEdit") return "input";
  if (tag === "a" || attrs?.has("href")) return "link";
  if (tag === "button" || tag === "summary" || role === "button") return "button";
  return "element";
}

function isInteractiveEntry(kind, tag, role, attrs, isMenuItem) {
  if (isMenuItem) return true;
  if (["button", "link", "input", "toggle", "menu-item", "dialog", "menu", "sheet", "drawer"].includes(kind)) {
    return true;
  }
  if (INTERACTIVE_TAGS.has(tag) || (role && INTERACTIVE_ROLES.has(role))) return true;
  if (attrs) {
    for (const ev of ["onClick", "onDblClick", "onChange", "onSubmit", "onInput"]) {
      if (attrs.has(ev) && !isTrivialPreventDefault(attrs.get(ev))) return true;
    }
    if (attrs.has("onContextMenu") && !isTrivialPreventDefault(attrs.get("onContextMenu"))) return true;
  }
  return false;
}

function classifyViewport(relFile, fnStack, testid, cls, vpContext) {
  const t = testid || "";
  if (
    relFile.includes("ReplayPicker.tsx") ||
    relFile.includes("ReplaysFolder.tsx") ||
    relFile.includes("OpenLink.tsx") ||
    /^(open-link|app-update|replay-pick|replays-folder|folder-|reparse-|match-reparse|match-pick)/.test(t)
  ) {
    return "desktop-app";
  }
  if (
    vpContext === "phone" ||
    relFile.includes("PhoneBuildSheet.tsx") ||
    fnStack.includes("PhoneBoard") ||
    fnStack.includes("PhoneSheet") ||
    fnStack.includes("PhoneBuildSheet") ||
    /^(phone-|p-sheet|p-prev|p-next|p-title|dock-|games-open|games-sheet|games-close|games-add|games-people|games-person|games-follow|phone-roster)/.test(t) ||
    /\bp-sheet\b|\bp-top\b|\bp-nav\b|\bp-tools\b|\bphone-/.test(cls || "")
  ) {
    return "phone";
  }
  if (
    vpContext === "desktop" ||
    relFile.includes("Toolbar.tsx") ||
    relFile.includes("SceneTree.tsx") ||
    fnStack.includes("DesktopBoard") ||
    /^(toolbar|clear-pop|scene-tree|tab-strip)/.test(t)
  ) {
    return "desktop";
  }
  return "both";
}

function classifySurface(relFile, testid) {
  const t = testid || "";
  if (relFile.includes("Landing.tsx")) return "landing";
  if (relFile.includes("DeadLink.tsx")) return "dead-link";
  if (relFile.includes("SessionView.tsx") || relFile.includes("AddGame.tsx")) return "session";
  if (
    relFile.includes("ReplayPicker.tsx") ||
    relFile.includes("ReplaysFolder.tsx") ||
    relFile.includes("OpenLink.tsx")
  ) {
    return "desktop-app";
  }
  if (relFile.startsWith("web/src/player/")) return "board:player";
  if (relFile.includes("ChromeTip.tsx") || relFile.includes("Toast.tsx") || relFile.includes("Feedback.tsx")) {
    return "global";
  }
  if (/^(match-|events-|dock-|phone-events|phone-notes|pl-|speed-|scrub-|vision-|replay-|live-callout)/.test(t)) {
    return "board:player";
  }
  if (/^(scene-|tool-|clear-|hero-picker|clone-|note|phone-all-builds|phone-build-sheet)/.test(t)) {
    return "board:scene";
  }
  return "board:both";
}

// Honest feature-map linkage rules. Anything NOT represented in docs/qa/feature-map.md
// intentionally returns [] so the gap report surfaces it as `unmapped`.
function matchFeatureRows(entry, validFms) {
  const f = entry.file;
  const t = entry.testid || "";
  const lbl = (entry.label || "").toLowerCase();
  const c = entry.component || "";
  const hits = new Set();
  const add = (...ids) => {
    for (const id of ids) if (validFms.has(id)) hits.add(id);
  };

  // Explicit unmapped new UI surfaces (added after Pass 009; no FM row yet):
  if (f.includes("ChromeTip.tsx") || /^chrome-tip/.test(t)) return [];
  if (/^phone-notes/.test(t) || t === "live-callout-list") return [];
  if (/^(match-client-stale|match-credit-source|client-parsed|stale-reparse|parse-cancel)/.test(t)) return [];

  // Routes
  if (entry.kind === "route") {
    if (entry.id === "route:/") add("FM-001");
    else if (entry.id === "route:/b/:id#scene") add("FM-010");
    else if (entry.id === "route:/b/:id#player") add("FM-060");
    else if (entry.id === "route:/s/:id#scene" || entry.id === "route:/s/:id#player") add("FM-100");
    else if (entry.id === "route:dead-link") add("FM-003");
    return [...hits];
  }

  // Specific testid rules first (high precision)
  if (/^known-/.test(t)) add("FM-002");
  else if (/^app-get|^open-in-app-get/.test(t)) add("FM-004");
  else if (/^open-link|^open-in-app/.test(t)) add("FM-003");
  else if (/^app-update|^update-available|^update-reload/.test(t)) add("FM-141");
  else if (/^import-board/.test(t) || t === "download") add("FM-122");
  else if (/^mode-|^save-status|^dismiss-rejection|^board-title/.test(t)) add("FM-010");
  else if (/^feedback/.test(t) || f.includes("Feedback.tsx")) add("FM-014");
  else if (/^more-|^more$/.test(t) || f.includes("MoreMenu.tsx")) add("FM-013");
  else if (/^clone/.test(t) || f.includes("CloneDialog.tsx")) add("FM-021", "FM-073");
  else if (/^share/.test(t) || f.includes("ShareDialog.tsx")) add("FM-120");
  else if (/^join-/.test(t) || f.includes("JoinCard.tsx")) add("FM-110");
  else if (/^presence|^people|^rename$/.test(t) || f.includes("Presence.tsx")) add("FM-110");
  else if (/^follow-|^stop-following|^session-follow/.test(t)) add("FM-112", "FM-102");
  else if (/^games-people|^games-person|^games-follow/.test(t)) add("FM-146", "FM-102");
  else if (/^games-/.test(t)) add("FM-100", "FM-131");
  else if (/^tab-|^all-games|^session-empty|^session$/.test(t)) add("FM-100");
  else if (/^add-/.test(t) || f.includes("AddGame.tsx")) add("FM-100");
  else if (/^toast|^session-toast/.test(t) || f.includes("Toast.tsx")) add("FM-148");
  else if (/^hero-picker|^hero-search|^hero-clear|^hero-opt/.test(t) || f.includes("HeroPicker.tsx")) add("FM-025");
  else if (/^hero-menu-track|^hero-card-track|^track-chip/.test(t)) add("FM-143");
  else if (/^hero-menu-focus|^focus-hero/.test(t)) add("FM-041");
  else if (/^hero-menu-doorway|^hero-menu-clear-doors|^door-|^map-menu-doorway/.test(t) || f.includes("Doors.tsx")) add("FM-057");
  else if (/^hero-menu-|^portrait-menu/.test(t)) add("FM-012");
  else if (/^obj-menu/.test(t)) add("FM-142", "FM-050");
  else if (/^placed-menu|^comment-side|^recolour-/.test(t)) add("FM-036", "FM-037");
  else if (/^map-menu/.test(t)) add("FM-057", "FM-036");
  else if (/^scene-note/.test(t)) add("FM-022");
  else if (/^scene-clone/.test(t)) add("FM-021");
  else if (/^scene-|^p-prev|^p-next|^p-title|^dock-scenes/.test(t) || f.includes("SceneTree.tsx")) add("FM-020");
  else if (/^tool-|^toolbar/.test(t) || f.includes("Toolbar.tsx")) add("FM-032", "FM-034");
  else if (/^clear-/.test(t)) add("FM-034");
  else if (/^palette|^swatch|^colour-/.test(t) || f.includes("Palette.tsx")) add("FM-033");
  else if (/^phone-undo|^phone-redo|^undo$|^redo$/.test(t)) add("FM-113");
  else if (/^callout/.test(t)) add("FM-037");
  else if (/^names-toggle/.test(t)) add("FM-023", "FM-066");
  else if (/^phone-build-sheet|^phone-all-builds/.test(t) || f.includes("PhoneBuildSheet.tsx")) add("FM-147", "FM-024");
  else if (/^all-builds|^dock-all-builds|^dock-build|^hero-build|^build-order|^souls-banner/.test(t) || f.includes("BuildColumn.tsx") || f.includes("BuildOrder.tsx") || f.includes("HeroCard.tsx")) add("FM-090", "FM-024");
  else if (/^stat-/.test(t) || f.includes("StatPanel.tsx")) add("FM-092");
  else if (/^game-tooltip|^active-effect/.test(t) || f.includes("GameTooltip.tsx") || f.includes("ActiveEffects.tsx")) add("FM-091");
  else if (/^skull|^death-recap|^recap-/.test(t) || f.includes("Skulls.tsx") || f.includes("SkullRecap.tsx") || f.includes("DeathRecap.tsx")) add("FM-093");
  else if (/^urn/.test(t) || f.includes("Urn.tsx")) add("FM-055");
  else if (/^rift|^rejuv/.test(t) || f.includes("Rift.tsx")) add("FM-056");
  else if (/^trooper/.test(t)) add("FM-053");
  else if (/^event-ping/.test(t)) add("FM-064");
  else if (/^events-|^dock-events|^phone-events/.test(t) || f.includes("Events.tsx")) add("FM-063");
  else if (/^vision-|^tb-vision/.test(t)) add("FM-080");
  else if (/^vis-|^map-layers|^phone-layers|^flip-map/.test(t) || f.includes("MapControls.tsx")) add("FM-081");
  else if (/^match-reset/.test(t)) add("FM-144");
  else if (/^match-save/.test(t)) add("FM-065", "FM-144");
  else if (/^match-time|^match-clock|^play-toggle|^speed-|^scrub-/.test(t)) add("FM-061");
  else if (/^wasm-|^parse-browser|^browser-parse/.test(t)) add("FM-145");
  else if (/^replay-prompt|^rp-|^match-id|^match-load|^match-tier|^match-source|^match-file|^match-upload/.test(t) || f.includes("ReplayPrompt.tsx") || f.includes("ReplayHelp.tsx")) add("FM-070", "FM-071");
  else if (f.includes("ReplayPicker.tsx") || f.includes("ReplaysFolder.tsx")) add("FM-072");
  else if (f.includes("HoverLabel.tsx") || /^hover-label/.test(t)) add("FM-042");
  else if (f.includes("OpenLink.tsx")) add("FM-003");
  else if (f.includes("Wordmark.tsx")) add("FM-001", "FM-010");
  else if (f.includes("DeadLink.tsx")) add("FM-003");
  else if (f.includes("Landing.tsx")) {
    if (lbl.includes("session")) add("FM-005");
    else if (lbl.includes("import")) add("FM-122");
    else if (lbl.includes("download") || lbl.includes("app")) add("FM-004");
    else if (lbl.includes("match") || lbl.includes("replay")) add("FM-070", "FM-071");
    else add("FM-001");
  } else if (f.includes("MapView.tsx")) add("FM-030");
  else if (f.includes("Tokens.tsx")) add("FM-040", "FM-043");
  else if (f.includes("Layers.tsx")) add("FM-034", "FM-050");
  else if (f.includes("TopBar.tsx") || f.includes("TopBarParts.tsx") || f.includes("HeroBadge.tsx")) add("FM-011");
  else if (f.includes("PlayerTopBar.tsx")) add("FM-066", "FM-011");
  else if (f.includes("Player.tsx")) add("FM-060");
  else if (f.includes("SessionView.tsx")) add("FM-100");
  else if (f.includes("ModalScrim.tsx")) add("FM-015");
  else if (f.includes("ContextMenu.tsx")) add("FM-036");
  else if (f.includes("Board.tsx")) {
    if (/^phone-|^p-sheet/.test(t) || c === "PhoneBoard" || c === "PhoneSheet") add("FM-130");
    else if (lbl.includes("zoom") || lbl.includes("fit")) add("FM-030");
    else if (lbl.includes("share")) add("FM-120");
    else if (lbl.includes("scene")) add("FM-020");
    else add("FM-010");
  }

  return [...hits];
}

export function buildInventory(rootDir = REPO_ROOT) {
  const srcRoot = join(rootDir, "web/src");
  const fmPath = join(rootDir, "docs/qa/feature-map.md");
  const featureMap = parseFeatureMap(fmPath);
  const validFms = new Set(featureMap.keys());
  const files = walkSourceFiles(srcRoot);

  const entries = [];
  const seenKeys = new Set();

  function addEntry(entry) {
    if (seenKeys.has(entry.id)) return;
    seenKeys.add(entry.id);
    const featureRows = matchFeatureRows(entry, validFms);
    entries.push({
      ...entry,
      featureRows,
      mapped: featureRows.length > 0,
    });
  }

  // 1. Canonical routes / top-level views (from web/src/App.tsx)
  const routes = [
    { id: "route:/", label: "Landing page", file: "web/src/App.tsx", line: 32, component: "App", surface: "landing", viewport: "both" },
    { id: "route:/b/:id#scene", label: "Board (Scene mode)", file: "web/src/App.tsx", line: 39, component: "App", surface: "board:scene", viewport: "both" },
    { id: "route:/b/:id#player", label: "Board (Player mode)", file: "web/src/board/Board.tsx", line: 1, component: "Board", surface: "board:player", viewport: "both" },
    { id: "route:/s/:id#scene", label: "Session (Scene mode)", file: "web/src/App.tsx", line: 42, component: "App", surface: "session", viewport: "both" },
    { id: "route:/s/:id#player", label: "Session (Player mode)", file: "web/src/session/SessionView.tsx", line: 1, component: "SessionView", surface: "session", viewport: "both" },
    { id: "route:dead-link", label: "Dead / malformed link", file: "web/src/App.tsx", line: 35, component: "App", surface: "dead-link", viewport: "both" },
  ];
  for (const r of routes) {
    addEntry({ ...r, kind: "route", tag: "route", testid: null, interactive: true });
  }

  // 2. AST walk over every web/src/**/*.{ts,tsx}
  for (const fullPath of files) {
    const relFile = relative(rootDir, fullPath).replace(/\\/g, "/");
    const content = readFileSync(fullPath, "utf8");
    const isTsx = fullPath.endsWith(".tsx");
    const sf = ts.createSourceFile(
      fullPath,
      content,
      ts.ScriptTarget.Latest,
      true,
      isTsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );

    const fnStack = [];
    const vpStack = [];
    const currentFn = () => fnStack[fnStack.length - 1] || "";
    const currentVp = () => vpStack[vpStack.length - 1] || "";

    function detectVpBranch(node) {
      if (!ts.isJsxElement(node)) return "";
      const tag = getJsxTag(node);
      if (tag === "PhoneSheet" || tag === "PhoneBuildSheet") return "phone";
      if (tag !== "Show" && tag !== "Match") return "";
      const attrs = getJsxAttrs(node);
      const when = attrs.get("when");
      if (!when || !ts.isJsxExpression(when) || !when.expression) return "";
      const txt = when.expression.getText().replace(/\s+/g, "");
      if (/(^|[&|(!])!(?:p\.)?phone\(\)|!(?:p\.)?isPhone\b/.test(txt)) return "desktop";
      if (/(^|[&|(])(?:p\.)?phone\(\)|(?:p\.)?isPhone\b/.test(txt)) return "phone";
      return "";
    }

    function visit(node) {
      let pushed = false;
      let pushedVp = false;
      if (ts.isFunctionDeclaration(node) && node.name) {
        fnStack.push(node.name.text);
        pushed = true;
      } else if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer &&
        (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
      ) {
        fnStack.push(node.name.text);
        pushed = true;
      }
      const vpHint = detectVpBranch(node);
      if (vpHint) {
        vpStack.push(vpHint);
        pushedVp = true;
      }

      // JSX elements
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = getJsxTag(node);
        const attrs = getJsxAttrs(node);
        const line = lineOf(sf, node);
        const role = jsxAttrString(attrs, "role") || undefined;
        const cls = jsxAttrString(attrs, "class") || jsxAttrString(attrs, "className") || "";
        const label =
          jsxAttrString(attrs, "aria-label") ||
          jsxAttrString(attrs, "data-tip") ||
          jsxAttrString(attrs, "title") ||
          jsxAttrString(attrs, "placeholder") ||
          jsxInnerText(node) ||
          "";

        const testidExpr = attrs.get("data-testid") || attrs.get("testid");
        const testids = testidExpr ? extractStringValues(testidExpr) : [];

        if (testids.length > 0) {
          for (const tid of testids) {
            const kind = classifyKind({ tag, role, testid: tid, attrs, isMenuItem: false });
            const interactive = isInteractiveEntry(kind, tag, role, attrs, false);
            const viewport = classifyViewport(relFile, fnStack, tid, cls, currentVp());
            const surface = classifySurface(relFile, tid);
            // Include viewport in id when same testid has distinct phone & desktop implementations
            const baseId = `testid:${tid}`;
            const id = seenKeys.has(baseId) ? `${baseId}@${viewport}:${relFile}:${line}` : baseId;
            addEntry({
              id,
              testid: tid,
              kind,
              tag,
              ...(role ? { role } : {}),
              label: label || tid,
              interactive,
              file: relFile,
              line,
              component: currentFn(),
              surface,
              viewport,
            });
          }
        } else if (!testidExpr) {
          // Non-testid interactive elements or overlays (dialogs, menus, buttons, inputs, links, summaries)
          const kind = classifyKind({ tag, role, testid: null, attrs, isMenuItem: false });
          const hasClick =
            (attrs.has("onClick") && !isTrivialPreventDefault(attrs.get("onClick"))) ||
            (attrs.has("onDblClick") && !isTrivialPreventDefault(attrs.get("onDblClick"))) ||
            (attrs.has("onChange") && !isTrivialPreventDefault(attrs.get("onChange")));
          const isControl =
            INTERACTIVE_TAGS.has(tag) ||
            (role && INTERACTIVE_ROLES.has(role)) ||
            kind === "dialog" ||
            kind === "menu" ||
            kind === "sheet" ||
            tag === "details" ||
            (hasClick && /^[a-z]/.test(tag) && tag !== "div" && tag !== "svg" && tag !== "g");
          // Skip internal primitive wrappers whose children/callsites are already enumerated
          const isPrimitive =
            relFile.includes("ModalScrim.tsx") ||
            relFile.includes("ContextMenu.tsx") ||
            relFile.includes("Toast.tsx") ||
            relFile.includes("InlineEdit.tsx");

          if (isControl && !isPrimitive) {
            const viewport = classifyViewport(relFile, fnStack, "", cls, currentVp());
            const surface = classifySurface(relFile, "");
            const slug = (label || cls.split(/\s+/)[0] || tag)
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, "-")
              .replace(/^-|-$/g, "")
              .slice(0, 32);
            const id = `el:${relFile}:${line}:${tag}${slug ? ":" + slug : ""}`;
            addEntry({
              id,
              testid: null,
              kind,
              tag,
              ...(role ? { role } : {}),
              label: label || `${tag}${cls ? "." + cls.split(/\s+/)[0] : ""}`,
              interactive: true,
              file: relFile,
              line,
              component: currentFn(),
              surface,
              viewport,
            });
          }
        }
      }

      // Object literals with `testid: "..."` (ContextMenu items, MoreMenu items, Toast actions)
      if (ts.isObjectLiteralExpression(node)) {
        let tidProp = null;
        let lblProp = null;
        for (const prop of node.properties) {
          if (!ts.isPropertyAssignment(prop)) continue;
          const name = prop.name.getText();
          if (name === "testid") tidProp = prop.initializer;
          if (name === "label") lblProp = prop.initializer;
        }
        if (tidProp) {
          const testids = extractStringValues(tidProp);
          const lbl = lblProp ? extractStringValues(lblProp)[0] || "" : "";
          const line = lineOf(sf, node);
          for (const tid of testids) {
            const kind = classifyKind({ tag: "menuitem", role: "menuitem", testid: tid, isMenuItem: true });
            const viewport = classifyViewport(relFile, fnStack, tid, "", currentVp());
            const surface = classifySurface(relFile, tid);
            const baseId = `testid:${tid}`;
            const id = seenKeys.has(baseId) ? `${baseId}@${viewport}:${relFile}:${line}` : baseId;
            addEntry({
              id,
              testid: tid,
              kind,
              tag: "menuitem",
              role: "menuitem",
              label: lbl || tid,
              interactive: true,
              file: relFile,
              line,
              component: currentFn(),
              surface,
              viewport,
            });
          }
        }
      }

      ts.forEachChild(node, visit);
      if (pushedVp) vpStack.pop();
      if (pushed) fnStack.pop();
    }

    visit(sf);
  }

  entries.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.id.localeCompare(b.id));

  const summary = {
    total: entries.length,
    withTestId: entries.filter((e) => e.testid).length,
    uniqueTestIds: new Set(entries.filter((e) => e.testid).map((e) => e.testid)).size,
    withoutTestId: entries.filter((e) => !e.testid && e.kind !== "route").length,
    interactive: entries.filter((e) => e.interactive).length,
    mapped: entries.filter((e) => e.mapped).length,
    unmapped: entries.filter((e) => !e.mapped).length,
    byKind: countBy(entries, (e) => e.kind),
    byViewport: countBy(entries, (e) => e.viewport),
    bySurface: countBy(entries, (e) => e.surface),
  };

  return {
    schemaVersion: 1,
    generatedFrom: "web/src",
    featureMapRows: featureMap.size,
    summary,
    entries,
  };
}

function countBy(list, fn) {
  const out = {};
  for (const item of list) {
    const k = fn(item);
    out[k] = (out[k] || 0) + 1;
  }
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outArg = process.argv.includes("--out")
    ? process.argv[process.argv.indexOf("--out") + 1]
    : join(REPO_ROOT, "docs/qa/ui-inventory.json");
  const inv = buildInventory(REPO_ROOT);
  if (outArg !== "-") {
    writeFileSync(outArg, JSON.stringify(inv, null, 2) + "\n");
  }
  console.log(JSON.stringify({ out: outArg, ...inv.summary }, null, 2));
}
