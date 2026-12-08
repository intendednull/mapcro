# Exploratory QA Process Log

An append-only record of how mapcro's Exploratory QA Loop and `tools/qa-browser/` evolve over time.
After each pass (or batch of passes), review the explorer's Process Meta-Notes, record what held
or broke against our predictions, and log concrete upgrades here.

---

## 2026-11-21 — v1: Initial Launch

### What we built
- **Driver (`tools/qa-browser/`):** Zero-new-dependency Node.js CLI (`qa-browser.mjs`) + Unix-socket
  daemon (`daemon.mjs`) reusing Playwright from `web/node_modules` inside `nix develop`.
  - One isolated Playwright `BrowserContext` per named tab (`coachA`, `coachB`), so multi-user
    testing has separate `localStorage` and `IndexedDB`.
  - Auto-starts a throwaway local `mapcro-server` (reusing `target/debug/mapcro-server` or
    `/tmp/lead-gate/target/debug/mapcro-server`, local packs if present, temp `DATA_DIR` and
    `REPLAY_DIR`) with `--mock-replay-129738985` + `feed-replay` so real 6v6 replay `129738985`
    loads in <2s without burning 15s of CPU parsing every pass.
  - Compact `snapshot` command (URL, viewport, headings, overlays, interactive elements with
    `data-testid`, state flags, and bounding boxes, plus console/network error counts) to keep
    agent context lean.
  - Hard screenshot path guardrail: `shot` resolves symlinks and refuses any path inside the repo,
    worktrees, or any git directory (only `/tmp/` and `/home/intendednull/concierge/artifacts/`).
- **Playbook & Living Map (`docs/qa/`):**
  - `README.md`: 5-step loop, viewport matrix (`1440x900`, `1024x600`, `800x600`, `1024x768` touch,
    `390x844` touch), severity taxonomy, guardrails, and pass report template with mandatory
    Process Meta-Notes.
  - `feature-map.md`: Seeded with 72 rows across 15 user-facing domains grounded in `web/src/`,
    `web/e2e/`, and `web/test/` (71 `auto-only`, 1 `unmapped`).

### Design choices
- **Unix socket daemon over per-command browser launch:** Exploratory QA needs fast, stateful
  back-and-forth (click → snapshot → hover → screenshot → check logs). Cold-launching Chromium per
  command would burn ~2s per step and lose page state.
- **Reuse `web/node_modules` Playwright across worktrees:** Worktrees often don't run `npm ci`, so
  the daemon falls back to `<git-common-dir>/../web/node_modules/playwright` and
  `/tmp/lead-gate/web/node_modules/playwright`.
- **Both cache-seed and inbox-watch for `129738985`:** Seeding `DATA_DIR/replays/129738985-cdn.json`
  makes "enter match ID 129738985" instant, while watching `REPLAY_DIR/inbox/` makes `.dem` upload
  flows instant too.

### Predictions / hypotheses to evaluate after Passes 1–3
1. **Narrow desktop & visual overlap bugs:** Automated e2e mostly runs at `1440x900` and phone
   `390x844`. We predict Passes 1–3 will find real layout/overlap/clipping issues at `1024x600`,
   `800x600`, and `1024x768` (touch) that existing e2e never saw.
2. **State-transition & cross-feature interaction bugs:** Automated specs test one feature per file.
   We predict interactive exploration (e.g. Player → open builds → switch viewport → follow another
   peer → switch session tab) will uncover stale overlays, z-index clashes, or focus traps.
3. **Driver ergonomics:** We expect explorers to ask for at least one of:
   - a `touch-tap` / `long-press` command (for `touch-menu` / phone exploration),
   - a `upload` command (to set files on `<input type="file">` for `.dem` and `.mapcro` testing),
   - or a `network` / `ws` inspection helper for offline/reconnect exploration.
   We intentionally kept v1 small and will add these only when Pass Meta-Notes confirm the need.

---

## 2026-11-21 — v1.1: Pass 001 Retro & Driver Upgrades

### Pass 001 evaluation against v1 predictions
Pass 001 (`passes/2026-11-21-pass-001-player-narrow-tablet.md`, Neon medium on `8c6ec5e`) moved 21 rows (`0 unmapped`, `10 deep`, `11 smoke`) and surfaced **10 findings** (`5 bug-minor`, `1 label-violation`, `3 ux-rough`, `1 test-gap`) with zero console/page errors:
1. **Prediction #1 (narrow desktop & tablet visual overlaps) — strongly confirmed:** 4 visual/overflow bugs missed by ~570 automated e2e tests (`800×600` header pushing `More` off-screen, `1024×768 --touch` `.p-top` 138 px overflow clipping `Follow`, `1024×600` `Map layers` popover clipping and rendering behind TopBar portraits, `1024×600`/`800×600` `All builds` column collision).
2. **Prediction #2 (cross-feature state transitions) — confirmed + bonus data bug:** Stale skull recap across large scrubs/Scene flips, stale `Back to replay` toast inside Replay, plus a high-visibility desktop Player data bug in Events `Ults` (raw internal ability slugs + non-ult abilities listed as ults) and a §4b label violation (`title="Parsed from the replay file"`).
3. **Visual screenshot inspection (`read_file` on `/tmp/qa-pass-001/*.png`)** proved essential — DOM metrics alone would have missed `Map layers` z-index occlusion behind TopBar portraits, `All builds` text collisions, and the tablet `Scenes` drawer overlap.

### Driver upgrades applied (`tools/qa-browser/` v1.1, from Pass 001 Meta-Notes)
1. **Visible-first locators:** `click`, `rclick`, `dblclick`, `hover`, and `fill` now default to `locator(sel).filter({ visible: true }).first()` (opt-out with `--any`), eliminating repeated 10 s timeouts on hidden desktop/phone duplicate elements.
2. **Accurate `snapshot` visibility + `<summary>`:** `vis()` now walks ancestors so elements inside closed popovers (`opacity: 0` / `visibility: hidden` on a parent) are no longer falsely listed as visible, and `<summary>` elements (e.g. `Match source ▲`) are included in the interactive list.
3. **`upload <tab> <selector> <file>` command:** Added ahead of Pass 002 to drive `<input type="file">` for `.mapcro` board file import and `.dem` upload flows without requiring visible inputs.

### Feedback loop triggered
- Spawned `qa-p1-fixes` (Neon medium) to fix the 5 non-design bugs (`.p-top` tablet overflow, `Map layers` z-index/max-height, `800×600` header overflow, Events `Ults` localization + non-ult filtering, `match-tier` §4b title, stale `Back to replay` toast) with automated e2e/unit regression tests proven to fail before each fix.
- Routed narrow-desktop sidebar auto-collapse and `All builds` narrow-width redesign (`#4`, `#6`) to approved design models per `ui-design-model.md`.
- Next: Pass 002 on Sessions, Multi-Tab Follow, Sharing/Roles, Board Files (`.mapcro` export/import), and Multi-User Undo/Redo using v1.1.

---

## 2026-11-21 — v1.2: Pass 002 Retro, Offline Match Metadata & Tighter Snapshot

### Pass 002 evaluation
Pass 002 (`passes/2026-11-21-pass-002-sessions-sharing-editing.md`, Neon medium on `8c6ec5e`) ran on v1.1, explored 32 rows (advancing 27 out of `auto-only` → **48/72 rows interactively verified**: `25 deep`, `23 smoke`, `24 auto-only`, `0 unmapped`), and surfaced **6 findings** (`2 bug-minor`, `1 label-violation`, `2 ux-rough`, `1 test-gap`) with zero console/page errors:
- **v1.1 upgrades validated:** Visible-first locators eliminated Pass 001's hidden-duplicate timeouts, and `upload` worked on the first try for `.mapcro` round-trip import (`testid:import-board-file`).
- **Notable catches:** Landing `known-rename` navigating into `/b/` on `Enter` (`FM-002`), `HeroPicker` disabled-tile §4b violation (`FM-025`), live-revoked viewer overlay displaying `"Invalid link"` while leaving the full board DOM behind the scrim (`FM-121`), active `Copy` button on revoked rows (`FM-120`; verified no Revoke UI button is intentional per spec §11), and phone Scene shell layout roughness (`FM-130`).

### Driver upgrades applied (`tools/qa-browser/` v1.2, from Pass 002 Meta-Notes)
1. **Offline match metadata seeding:** `registerReplayFeed` (`--mock-replay-129738985` / `feed-replay`) now also seeds `DATA_DIR/matches/<id>.json` and `<id>.preview.json` from `~/.local/share/mapcro/data/matches/` when present, so Landing `Open match` and Session `Add game → Load a game` work offline without `502 Bad Gateway`.
2. **Tighter `snapshot` visibility (`vis()`):** Skips non-`<summary>` descendants of closed `<details:not([open])>` and elements clipped inside zero-width/zero-height `overflow: hidden|clip` ancestors (such as collapsed pickup sub-toggles).

### Feedback loop triggered
- Spawned `qa-p2-fixes` (Neon medium) for the 4 non-design Pass 002 bugs (`known-rename` Enter, `HeroPicker` §4b title, hide `Copy` on revoked `ShareDialog` rows, live-revoked viewer `"Link revoked"` + clear board DOM behind scrim) with regression tests proven to fail before each fix.
- Spawned an approved design model (**Gemini 4 Argon high**, `qa-responsive-design`) for Pass 001 Findings #4/#6 (narrow desktop `1024×600`/`800×600` Player/All builds layout) and Pass 002 Finding #5 (phone `390×844` Scene shell `"Scene 1"` overlap & bottom toolbar alignment).
- Launched Pass 003 on the remaining 24 `auto-only` rows (Phone Player & touch gestures, Objectives/Camps/Lanes/Urn/Rift/Shops/Pings/Troopers, K-preview, `.dem` upload & `Open match` offline flow, Board clone carrying replay, Offline/Reconnect).

---

## 2026-11-21 — v1.3: Pass 003 Retro (70/72 Coverage), Pointer Hover & Snapshot Signal

### Pass 003 evaluation (end of Cycle 1 full-app sweep)
Pass 003 (`passes/2026-11-21-pass-003-world-import-phone-player.md`, Neon medium on `8c6ec5e`) ran on v1.2, explored 29 rows (advancing 22 of 24 remaining `auto-only` rows), bringing the Living Feature Map to **70/72 rows interactively verified** (`34 deep`, `36 smoke`, `2 auto-only` [`FM-072` desktop-app-only, `FM-141` release-feed gated], `0 unmapped`), with zero console/page errors and **5 new findings** (`3 bug-minor`, `1 ux-rough`, `1 test-gap`):
- **v1.2 upgrades validated:** Offline match metadata seeding (`seededMatch: true`) worked on the first try across Landing `Open match`, Session `Load a game`, and Landing `.dem` upload (zero `502`s). Tighter `snapshot` `vis()` cleanly skipped closed `<details>` children.
- **Pass 002 false-positive lesson applied:** During fix triage, `FM-002` (`known-rename` navigating to `/b/` on click) and `FM-120` (`ShareDialog` having no Revoke button) turned out to be intentional per `boards-list.spec.ts:130` and spec §11. Updated `docs/qa/README.md` so explorers verify URLs right after clicks and cross-check specs before filing missing controls.
- **Cycle 1 (Passes 001–003) totals against v1 predictions:**
  - **21 raw findings → 19 confirmed** (`10 bug-minor`, `2 label-violation`, `5 ux-rough`, `2 test-gap`), zero regressions missed, zero game art or player names ever committed.
  - All 3 v1 predictions held strongly: narrow/tablet/phone visual overlaps, cross-feature state bugs (`Scene ""` handoff, stale toasts, live-revoked viewer DOM leak, Events `Ults` slugs/misclassification, `.dem` upload validation order), and iterative driver upgrades (`v1.0 → v1.1 → v1.2 → v1.3`) driven directly by Pass Meta-Notes.

### Driver upgrades applied (`tools/qa-browser/` v1.3, from Pass 003 Meta-Notes)
1. **`move <tab> <x> <y>` and `hover --force`:** Map `.mk` markers sit under `<svg class="mm-overlay map">` (`.notes-area` intercepts pointer hit-testing), causing standard `locator.hover()` actionability checks to time out. Added `move` (direct `page.mouse.move(x, y)`) and `--force` on `hover`.
2. **Exclude dense non-interactive SVG visualization `data-testid`s in `snapshot`:** Filtered `trooper`, `tok-health`, `scrub-tick`, `lane-edge`, and `lane-path` out of `snapshot`'s interactive list so the 120-item default cap never truncates real controls on dense Player screens.

### Feedback loop triggered
- Spawned `qa-p3-fixes` (Neon medium) for Pass 003's 3 confirmed bugs (`Scene ""` handoff label on unnamed scenes, Landing `.dem` `looksLikeDemo` before `idFromName`, Player `host.ts` `take()` empty-`matchId` handling + stale error clear, and omitting `[1]`/`[2]`/`[3]` shortcut brackets on touch Vision `<select>`) with regression tests proven to fail before each fix.
- **Cycle 1 fixes shipped (2026-11-21):** Merged all 4 fix/polish branches (`qa-p1-fixes`, `qa-p2-fixes`, `qa-p3-fixes`, and Argon `qa-responsive-design` — 16 confirmed findings closed with fail-before-fix regression tests, zero conflicts), gated across `just web-test` (85 suites), full Chromium Playwright (`578 passed, 16 skipped`), and Firefox Android phone/tablet Playwright (`52 passed, 22 skipped`).
- Next QA cycle (Cycle 2, Pass 004+): run after Phase 5 R1 + Cycle 1 fixes land on prod, targeting live regression verification of all 16 fixes + deepening remaining `smoke` rows to `deep`.

---

## 2026-11-22 — v1.4: Pass 004 Retro (Live Prod Cycle 2, 15/16 Verified + Prod-Only Catch)

### Pass 004 evaluation
Pass 004 (`passes/2026-11-22-pass-004-prod-cycle2-verify.md`, Neon medium against live prod `e2438b4` with cached reference replay `129738985` — zero local stack/build!) verified **15/16 Cycle 1 fixes**, **all Phase 5 R1 zero-regression invariants** (`.mapcro` export `version: 4`, `rows: 16`, scene hero health arcs OFF, Urn/Rift/Rejuv/Mid-Boss), deepened **9 more `smoke` rows → `deep`** (**43 `deep` / 27 `smoke` / 2 `auto-only` / 0 `unmapped`**), and uncovered **1 genuine prod-only bug + 1 CI test gap**:
- **Prod-only layout bug (`FM-130`, `FM-014`):** On live prod (where GitHub `Feedback` is configured), Phone `390×844 --touch` Session Scene `.p-top` overflows by `+78 px` (`468 / 390`) because `[data-testid="feedback-open"]` (`109 px`, `flex: none`) + `wordmark` (`87 px`, hidden only at `<= 360px`) + `games-open` (`145 px`) + `save-status` (`73 px`) crush `role-chip` to `16 px` (`"C"`) and clip `Feedback` off-screen. Local/CI e2e missed it because local servers omit GitHub feedback config.
- **v1.3 upgrades validated:** `hover --force` and `move` worked on the first try for map markers under `<svg class="mm-overlay">` (`"Urn delivery point"`, `"Respawns in 6:45"`).

### Driver upgrades applied (`tools/qa-browser/` v1.4, from Pass 004 Meta-Notes)
1. **Viewport & scrollable-ancestor clipping in `snapshot` (`vis()`):** Skips elements scrolled outside the viewport or outside any scrollable/clipped ancestor (`overflow: auto|scroll|hidden|clip`), and excludes `recap-hit`/`recap-icon`/`death-recap` from `IGNORE_TESTIDS` so loaded Player `snapshot`s stay well under the 120-item cap without off-scroll Events DOM noise.
2. **`download <tab> <selector> <out-file>`:** Added Playwright `waitForEvent("download")` command gated by the same outside-repo path guardrail (`validateShotPath`) so `.mapcro` export tests need no `URL.createObjectURL` hooking.

### Feedback loop triggered
- Spawned an approved design model (**Gemini 4 Argon medium**, `qa-p4-phone-feedback`) to fix the Phone `390×844` Session Scene `.p-top` + `Feedback` header overflow and add Playwright e2e coverage with GitHub feedback configured so prod-only chrome is tested in CI.
- Next QA pass (Pass 005): run after Phase 5 R2 (Writer A + scene hero health arcs + TD-162) + `TD-117` + `qa-p4-phone-feedback` ship to prod, verifying live Group A features + remaining `smoke` rows.

---

## 2026-11-23 — v1.5: Pass 005 Retro (Live Prod R2 10/10 Verified, 56 `deep`, Snapshot & Force Click)

### Pass 005 evaluation
Pass 005 (`passes/2026-11-23-pass-005-prod-r2-verify.md`, Neon medium against live prod `01e29a8` with cached reference replay `129738985`) passed **10/10 Goal 1 live checks** (Pass 004 Argon Phone `390×844` & `360×800` Feedback header fix, TD-117 owner vs guest `mapcro://s/...` deep links, Phase 5 R2 Q3 hero health arcs, Q7 two-edge lane splits + gap-preserving drag, Q5 static death skull, Q2 Vision × `Last seen` + `Mark not seen`/`Mark in vision`, TD-161 zero no-op `Retake`, `.mapcro` v5 `rows: 27` export, and TD-162 matchless import), deepened **13 `smoke` rows → `deep`** (**56 `deep` / 14 `smoke` / 2 `auto-only` / 0 `unmapped`**), and surfaced **1 new `ux-rough` finding** (`FM-130`):
- **Phone Session Scene vertical fold with match loaded:** Stacking `.pl-bar.scene` (`101 px` handoff bar) above `.p-bar` on `390×844` (`956 / 844`, `+112 px`) and `360×800` pushes `.p-bar` below the initial fold (scrollable, non-blocking). Logged in `docs/backlog.md` for an approved design model pass after Phase 5 R3 ships.
- **v1.4 upgrades validated:** `download` captured `.mapcro` v5 cleanly on the first try without `URL.createObjectURL` hooking, and scrollable-ancestor `vis()` cut loaded Player `snapshot` from `1254` → `515` so toolbar & transport controls all appeared inside `--max 120`.

### Driver upgrades applied (`tools/qa-browser/` v1.5, from Pass 005 Meta-Notes)
1. **Apply `IGNORE_TESTIDS` before native interactive matching in `snapshot`:** Filters `scrub-tick` `<button>` elements (and other dense visualization `data-testid`s) out of `all` before counting/collecting, dropping loaded Player `snapshot` below the 120-item default cap with zero truncation.
2. **Support `--force` on `click`, `rclick`, and `dblclick`:** Matches `hover --force` so explorers can click/right-click `.mk` map markers beneath `<svg class="mm-overlay">` without pointer-interception timeouts.

### Feedback loop triggered
- Next QA pass (Pass 006): run after Phase 5 R3 (Writer B + store v17 + `.mapcro` v6 `rows: 40`) ships to prod, verifying all Group B features live on `129738985` and deepening the final **14 `smoke` rows** to reach 100% `deep` interactive coverage across the Feature Map.

---

## 2026-11-24 — v1.6: Pass 006 Retro (Live Prod R3 + `#62` Verified, 70/70 = 100% `deep`)

### Pass 006 evaluation (100% `deep` web-testable coverage milestone!)
Pass 006 (`passes/2026-11-24-pass-006-r3-tooltips-100pct-deep.md`, Neon medium against live prod `c8d5782` + pack `6864-upgrades` with cached reference replay `129738985`) passed **all Goal 1 live checks** (Phase 5 R3 Group B `1:00`/`10:30`/`11:30`/`12:40`/`31:20` including pre-live announced Rift `"Rift opens in 0:46"`, active Rift rings + 1-click camp revive & Rift swap/toggle, Sapphire 3-revive Rejuvenator HUD, `.mapcro` v6 `rows: 40` export + TD-162 matchless import, and Feedback `#62` property-only ability upgrade tooltips with 0 blank tiers across all 12 inspected abilities) and deepened **all 14 remaining `smoke` rows → `deep`**, reaching **70 `deep` / 0 `smoke` / 2 `auto-only` / 0 `unmapped`** (**100% of web-testable rows**!) with 0 console/page/unexpected-network errors.
- **Real prod bug caught (`FM-091`, `bug-minor`):** Apollo's `Riposte` Tier 3 tooltip displays a literal `&amp;` HTML entity in visible text (`"Gain 75% Bullet, Spirit &amp; Melee Lifesteal against the Riposte target for 13s"`). Logged in `docs/backlog.md` for HTML entity decoding + regression test.
- **v1.5 upgrades validated:** `scrub-tick` pre-filtering dropped loaded Player `snapshot` candidates from `1254` (v1.3) → `515` (v1.4) → **`191` (v1.5)** with `0` `scrub-tick` entries (~85% noise reduction); `--force` on `click`/`rclick`/`dblclick` eliminated every SVG `.mk` / `.tok` pointer-interception timeout on the first try.

### Driver upgrades applied (`tools/qa-browser/` v1.6, from Pass 006 Meta-Notes)
1. **Consistent `WxH` viewport syntax on `resize`:** `resize` now accepts both `resize <tab> <width> <height>` and `resize <tab> <WxH>` (matching `open --viewport`).
2. **Composable `testid:` shorthand in `normalizeSelector`:** Expands `testid:<id>` anywhere inside comma-separated or compound CSS selectors (e.g. `testid:clone-go, [role=dialog] button:has-text("Clone")`), not only when `sel` starts with a bare `testid:`.

### Feedback loop triggered
- **Cycle 2 complete:** All 70 web-testable Feature Map rows are now `deep`; only `FM-072` (desktop-app-only) and `FM-141` (protocol/release-feed gated) remain `auto-only`.
- Open non-blocking backlog items from Cycle 2 Passes 005–006: Pass 005 Finding #1 (`FM-130` `ux-rough` Phone Session Scene vertical fold with match loaded, route to Argon) and Pass 006 Finding #1 (`FM-091` `bug-minor` raw `&amp;` entity in tooltip text).

---

## 2026-11-26 — Cycle 3 / Pass 007: Doorman Doorways R1+R2, Batches 1–3 & Touch/Stress Hunt (71/71 = 100% `deep`)

### Pass 007 evaluation
Pass 007 (`passes/2026-11-26-pass-007-cycle3-doorways-batches-stress.md`, Neon high against live prod `50c3041` + pack `6864-upgrades` with standard 6v6 replays `142815246` and `129738985`) ran on `tools/qa-browser/` v1.6 and passed **9/9 Goal 1 live checks** (Doorman doorways R1+R2 in Player & Scenes, Vision + `Last seen`, `Save scene`, `.mapcro` v7 `rows: 42` export + TD-162 matchless Landing UI import, full manual CRUD via `hero-menu`/`map-menu`/`door-menu`/`Select` drag/`Erase` + hover-`D`/undo-redo/reload, 2-user concurrent `Op::SetIf`, Phone `390×844` `44×44` `.pl-hit`; short-landscape elapsed-only clock `7ad68f3` across `615×344`/`667×375`/`844×390`; all Batches 1–3 fixes including `FM-091` Apollo `Riposte` T3 entity decoding, immediate scene-switch note save, follower teleporter pair hover, `TD-13` rift trooper hover priority, HeroPicker `takenBy` match names, `--me` top-bar rings, Sessions `TD-59` & `TD-153`, `TD-100` Patron Stage 2 independent of Health toggle, and Argon #8 Feedback context from saved scene) plus **2/3 Goal 2 stress charters clean** (parallel two-user rapid race stress converged with 100% bit-for-bit DOM parity; mixed multi-step undo/redo + full page reload recovery passed with 0 orphans/errors).
- **Feature Map updated:** Added **`FM-057`** (Doorman doorways R1+R2 at `deep`) and updated 23 touched rows → **73 total rows: 71/71 web-testable rows = 100% `deep`**, `0` `smoke`, `2` `auto-only`, `0` `unmapped`.
- **3 new findings caught during Goal 2 touch edge-viewport stress (`360×800`, `390×844`, `615×344`, `1024×768` `--touch`):**
  1. **`bug-minor` (`FM-131`, `FM-112`, `FM-100`):** Short-landscape phone (`615×344 --touch`) Session Player `.p-top` overflows horizontally by `+73 px`, clipping `games-open` (`r: 628 > 615`) and pushing `Follow` (`follow-presenter`, `l: 648..708`) completely off-screen when a peer is presenting.
  2. **`bug-minor` (`FM-015`, `FM-100`, `FM-130`):** Touch Session `Games` sheet (`[data-testid="games-sheet"]`, `role="dialog"`) never moves focus inside itself on open (`activeElement` stays `BODY`), rendering its `Escape` dismiss handler (`SessionView.tsx:644`) unreachable dead code; sheet stays stuck open across `Player → Scene` mode switches until `×` is tapped.
  3. **`ux-rough` (`FM-131`, `FM-070`, `FM-132`):** Session Player `.p-top` crushes `match-tier` (`"Full replay"`) to `"F..."` / `"F.."` at `360×800 --touch` (plus presenter name `"C."`) and `1024×768 --touch` when the `Follow` chip is shown.
- **v1.6 upgrades validated:** `resize <tab> <WxH>` worked cleanly across all 6 touch viewport resizes, and invoking `qa-browser.mjs` directly with system `node` after initial `start` enabled fast parallel two-user race testing.

### Proposed upgrades for `tools/qa-browser/` v1.7+ (from Pass 007 Meta-Notes)
1. **`click-at <tab> <x> <y>` & `rclick-at <tab> <x> <y>`:** Real `page.mouse.click` at viewport coordinates for map-canvas interactions (doorway placement, empty-map `map-menu`, comment placement) without synthetic `PointerEvent` capture failures or zoom workarounds.
2. **`scrub <tab> <seconds|mm:ss>`:** Built-in range-slider setter returning the updated `match-clock` text.
3. **`audit-layout <tab>`:** One-shot horizontal/vertical overflow & off-screen interactive element check (filtering horizontally scrollable `.events-chips` rows) so `.p-top` / `.pl-bar` clips surface automatically on every viewport sweep.
4. **`offline <tab> on|off`:** Exposes Playwright `context.setOffline()` for Charter C offline-queue & durable reconnect exploratory passes.
5. **Playbook false-positive guardrail:** Scope main-map DOM queries under `[data-testid="map"]` so `.mm-host.lite` scene-row hover thumbnails never masquerade as stale main-map objectives.

---

## 2026-11-27 — v1.7: Pass 007 Meta-Notes Tool Upgrade (Coordinate Clicks, Scrub, Layout Audit, Offline)

### Driver upgrades applied (`tools/qa-browser/` v1.7, from Pass 007 Meta-Notes)
1. **`click-at` / `rclick-at` / `dblclick-at <tab> <x> <y>`:** Trusted `page.mouse.click(x, y, { button, clickCount })` at viewport coordinates, with finite-number validation and `{ ok, x, y, button }` responses. Unlocks clean 2-step Doorman doorway placement, empty-map `map-menu`, comment placement, exact-point erasing, `#55` objective drag, and `#16` token double-click without synthetic `PointerEvent` capture failures.
2. **`scrub <tab> <seconds|mm:ss>`:** Parses plain seconds (`955`, `955.5`) or `m:ss` / `mm:ss` (`15:55` → `955`), sets `[data-testid="match-time"]` via the native `HTMLInputElement` value setter, dispatches `input` + `change`, waits a rAF, and returns `{ ok, seconds, clock }` (clock read from `[data-testid="match-clock"]`).
3. **`audit-layout <tab>`:** One-call viewport audit returning `{ vw, vh, docOverflowX, docOverflowY, containers, clippedInteractive }`; checks `.p-top`, `.pl-bar`, `.p-nav`, `.p-tools`, `header.top`, `.p-sheet`, `.games-sheet`, and skips intentionally scrollable `.events-chips` / off-scroll `.p-sheet-body` / `.events-list` rows.
4. **`offline <tab> <on|off>`:** Exposes `context.setOffline()` for network-flake and durable offline edit-queue charters.
5. **Playbook notes:** Documented the new commands, the `testid:` selector caution, the `[data-testid="map"]` scoping rule for `.mm-host.lite` hover thumbnails, and Pass 008+ charter ideas (touch dialog focus/`Escape`, view-only doorways, offline queue reconnect, `#16`/`#55`/`#61`/`FM-130` live verification).

---

## 2026-11-27 — Cycle 3 / Pass 008: Wave 1 + Wave 2 Live Verification, Stress Charters & v1.7 Evaluation (74/74 = 100% `deep`)

### Pass 008 evaluation
Pass 008 (`passes/2026-11-27-pass-008-cycle3-waves12-v17.md`, Neon high against live prod `f868e17` + pack `6864-upgrades` with standard 6v6 replays `129738985` and `142815246`) exercised `tools/qa-browser/` v1.7 across 6 isolated browser contexts and 10 desktop/touch viewports with `0` console errors, `0` page errors, and `0` unexpected network errors:
- **Wave 1 + Wave 2 live verification:** All 7 live checks passed (`FM-130` `0 px` vertical & horizontal overflow on `390×844`/`360×800`/`768×1024` match-loaded Session Scenes with `Edit` OFF & ON; all 3 Pass 007 touch edge-viewport fixes including `615×344` `.p-top` `0 px` overflow across Session+presenter/non-Session+presenter/Session-without-presenter, full `"Full replay"` pill at `360×800` & `1024×768`, and full focus/`Escape` sweep on `games-sheet`, `PhoneSheet`, `SceneTree` drawer, layered `events-search`, and `dock-events`; `#55` objective health editing end-to-end + `.mapcro` round-trip; `#16` hero minimap camera tracking all 4 triggers + overlay `F`-guards + free wheel zoom + Vision FOW anti-leak; `#61` Player pause edit behavior across hero/TopBar/objective/wave/doorway edits, `Save as scene` baking + reload, Play/scrub D1 discard keeping live ink + clean `Ctrl+Z`, explicit `Reset` + `Ctrl+Z`, 2-tab sync & independent-timestamp isolation, and desktop + phone view-only locks).
- **Both expanded stress charters passed:** View-only Doorman doorways permissions (sees doors, `"Doorway"` hover, live drag/sight sync & Vision fade; all menus/drag/hover-`D` blocked) and `offline on|off` durable queue reconnect (`4` offline Scene edits queued as `"Syncing 4"`, flushed cleanly to `"Saved"`, converged bit-for-bit to `coachB`, and survived reload).
- **Feature Map updated:** Added **`FM-142`** (`#55`), **`FM-143`** (`#16`), and **`FM-144`** (`#61`) at `deep` and updated 19 touched rows → **76 total rows: 74/74 web-testable rows = 100% `deep`**, `0` `smoke`, `2` `auto-only`, `0` `unmapped`.
- **1 real new prod bug caught (`bug-minor`, `FM-144`, `FM-061`):** On `1440×900` desktop, whenever `#61` paused edits show `Reset` (`59 px`) + dirty `"• Save as scene"` (`137 px`), the transport bar stays single-row above the `~1370 px` wrap breakpoint and overflows the right `1fr` column leftward by `30 px`, drawing `match-clock` (`"15:55 / 25:14"`) directly on top of `+` (`speed-up`). Logged in `docs/backlog.md` & `docs/qa/feature-map.md`.

### v1.7 evaluation & proposed upgrades for `tools/qa-browser/` v1.8
- **Validated wins:** `click-at` / `rclick-at` / `dblclick-at`, `scrub`, `offline on|off`, and `audit-layout` eliminated every Pass 007 pointer-capture and slider-eval hack and accelerated multi-viewport sweeps dramatically.
- **v1.7 friction to fix in v1.8:**
  1. **`audit-layout` noise & blind spot:** Hardcoded scroll-container allowlist missed desktop Events (`OL.pl-list`, dumping ~42 KB of off-scroll rows) and horizontally scrollable edit rails (`.p-tools`, `.p-rail-tools`), strict `< 0` flagged `-0.5 px` subpixel top edges, and sibling grid collisions (`speed-up` vs `match-clock` with `overflowX: 0`) went unreported. **Fix:** skip elements clipped inside any `overflow-x|y: auto|scroll` ancestor (checking the container itself fits), add `1 px` subpixel tolerance, and add pairwise sibling-overlap checks for `.pl-bar`, `.p-top`, and `header.top`.
  2. **`normalizeSelector` whitespace bug on `testid:`:** `'testid:follow-Coach A'` split into `[data-testid="follow-Coach"] A`. **Fix:** warn or quote whitespace, or require explicit `[data-testid="..."]`.
  3. **`wait` lacks visible-first filtering:** Unlike `click`/`fill`, `wait` matched hidden inputs inside closed `<details>`. **Fix:** default `wait` to `.filter({ visible: true }).first()` (opt-out with `--any`).
  4. **`drag` lacks `--button right|middle`:** Needed for desktop right-drag map panning (`#16` pan-dismiss in desktop Select mode). **Fix:** add `--button <left|right|middle>` to `drag`.

---

## 2026-12-08 — Cycle 4 / Pass 010: Full 80-Row UI Walk on New Fly.io Production (`34cf1f2e`)

### Pass 010 evaluation
Pass 010 (`passes/2026-12-08-pass-010-full-walk-fly.md`, Neon high against new Fly.io production `https://mapcro.dmgdeadlock.com` running `34cf1f2e` + pack `6864-upgrades` with standard 6v6 replays `129738985`, `142815246`, and expired `130816395`) walked **all 80 feature-map rows** across desktop (`1440×900`), narrow desktop (`1024×600`, `800×600`, `720×768`), tablet (`1024×768`, `768×1024` `--touch`), and phone (`390×844`, `360×800`, `615×344` `--touch`) while keeping ≤ 3 browser contexts open at once, with `0` unexpected console errors, `0` page errors, and `0` CSP violations:
- **Fly.io migration checks:** First-request `/healthz` TTFB `223.7 ms` (`ok rooms=1`) vs `76.6 ms` warm (`+147 ms` delta); cached replays `129738985` (`1,490 ms`) and `142815246` (`602 ms`) + all `10` asset packs (`450` images, `0` broken) migrated cleanly; WebSocket `offline on|off` durable queue flush & peer convergence clean; `/api/feedback` `{"enabled":true}` & CSP `'wasm-unsafe-eval'` clean (noted Fly/Caddy proxy emitting `strict-transport-security` 3× and `via` 2×); pre-migration board ID without token cleanly rejected identically to nonexistent IDs (opening pre-migration board CRDT contents requires an operator-held `#<tok>` link since tokens are never committed to git).
- **Pass 009 findings, earlier minors & Deploys #4–#6 verified fixed/live:** Pass 009 Finding #1 (`FM-147` phone Scene `All builds` 12/12 real pack portraits), Pass 009 Finding #2 (`FM-102` `.no-access` `follow-where` `position: static` containment), `FM-091` (Apollo `Riposte` T3 `0` `&amp;`), Wave 7A `TD-46` instant `ChromeTip` (`0` native `[title]` attrs, live `Play → Pause`, `GameTooltip` suppression, touch-silent), and Wave 7B (`TD-71` Phone Player `Notes` sheet, `TD-106` codepoint `InlineEdit`, `TD-31` `<RiftRings>` underneath tokens, People `"No access"`).
- **4 new phone findings caught via visual screenshot inspection (`2 bug-minor`, `2 ux-rough`) → 75/78 web-testable rows PASS, 3 FAIL (`FM-011`, `FM-056`, `FM-130`), 2 `auto-only` verified:**
  1. **`bug-minor` (`FM-011`, `FM-056`, `FM-130`):** `.phone .tb-host` (`board.css:1139–1140`) hides `.tb-clock` & `.tb-scores` but omits `.tb-center` / `.pl-rejuv` / `.pl-rejuv-timer`, drawing Rejuvenator badges directly over Row 2 hero portraits (`Sapphire-2` & `Sapphire-3`) on saved replay Scenes (`31:20`).
  2. **`bug-minor` (`FM-130`, `FM-022`, `FM-147`):** Phone (`390×844`) match-saved Scene WITH a non-empty scene note (`p-note`) + `.pl-bar.scene` overflows vertically by `+25 px` (`869 / 844`), clipping `.p-nav` in half.
  3. **`ux-rough` (`FM-102`, `FM-112`, `FM-131`):** On Phone Player (`390×844`), `.where.no-access` inside `.p-follow` shrinks to `0 px` width beside `games-open` + `Full replay` + `Stop`.
  4. **`ux-rough` (`FM-146`, `FM-102`):** Phone `Games` sheet peer subtitle renders `"Final Edit · presenting·No access"` with collapsed whitespace around the second middot (`SessionView.tsx:906`).
- **Coverage insight:** Existing phone Scene E2E specs tested empty-note saved scenes without active Rejuvenator buffs, letting Findings #1 and #2 slip past CI until visual inspection on `129738985` @ `31:20`. Next fix batch should add a Rejuvenator + scene-note phone Scene regression test.

---

## 2026-12-08 — v1.8: Coverage-Guided Blind-Spot Pipeline (Static UI Inventory, Automatic Walk Trace, V8 Coverage & Ranked Gap Report)

### What we built
- **Static UI inventory (`tools/qa-browser/inventory.mjs` → `docs/qa/ui-inventory.json`):** TypeScript AST scanner over `web/src/` enumerating `569` UI entries (`521` with `data-testid` / `testid` covering `464` unique patterns, `42` non-testid interactive controls, `6` canonical routes; `338` interactive; tagged by `desktop` / `phone` / `both` / `desktop-app`) and linked to `docs/qa/feature-map.md` (flagging `13` uncovered post-Pass-009 entries as `unmapped`).
- **Automatic walk trace + Chromium V8 JS coverage (`tools/qa-browser/trace.mjs`, wired into `daemon.mjs` & `qa-browser.mjs`):**
  - Every `qa-browser` command automatically records sanitized routes, viewports, seen elements, interacted elements (including coordinate clicks via `elementsFromPoint`), and active overlays to `--trace-dir` (default `/tmp/qa-browser-traces/<id>`). Dynamic peer-name suffixes (`follow-*`, `session-follow-*`, `games-follow-*`) are scrubbed so zero player names, board/session IDs, or tokens enter traces.
  - Playwright `page.coverage.startJSCoverage({ resetOnNavigation: false })` runs automatically on every tab and maps V8 function/block ranges through source maps (`@jridgewell/trace-mapping`, zero new deps) to `web/src/` files, lines, functions, and branches on `close`, `trace-flush`, and `stop`.
- **Ranked gap report (`tools/qa-browser/gap-report.mjs` → `docs/qa/gap-report.md`):** Merges `ui-inventory.json`, historical pass reports (`docs/qa/passes/*.md`), and sanitized trace/coverage bundles (`docs/qa/traces/*.json`) into a user-facing likelihood ranking of unwalked areas, `unmapped` UI, 0-hit `.tsx` components and branches (`file:line`), and Route × Viewport state matrix gaps (separating desktop-app-only surfaces).
- **Playbook updated (`docs/qa/README.md`):** Each pass now starts by charting from `gap-report.md` and ends by importing its sanitized trace, regenerating `ui-inventory.json` + `gap-report.md`, reporting inventory + UI code coverage %, and adding `FM-xxx` rows for new/unmapped UI.

### Baseline validation (local throwaway server + `129738985` & `134623152` + sourcemap `web/dist`, 2 contexts)
- **Inventory walked (Passes 001–009 history + local coverage walks):** `154/564` web UI entries (`27.3%`), `112/353` web interactive controls (`31.7%`), `73` interacted / `274` seen in instrumented traces, `15` `unmapped` entries.
- **Non-click & hard-to-consider interactions:** `41` enumerated surfaces across hover tooltips (nested/pinned/`ChromeTip`/`HoverLabel`), keyboard shortcuts & focus/`Escape`, drag/wheel/long-press, right-click menus, resize/orientation changes, transient toasts/error/empty/loading states, and multi-user follower/presenter/revoked/conflict states (`14/41` triggered in local baseline; `9` interaction types recorded: `click`, `hover`, `focus`, `key`, `drag`, `touch`, `rclick`, `wheel`, `resize`, plus new `tap`, `focus`, `long-press` commands).
- **Runtime V8 JS coverage:** `57.3%` UI `.tsx` lines (`6619/11546`, `56/56` files, `51.4%` branches); `57.8%` all `web/src/` lines (`13346/23080`), `73.2%` functions (`4166/5694`), `57.7%` branches (`2605/4516`).
- **Game data coverage (`tools/qa-browser/data-coverage.mjs` → `docs/qa/entity-inventory.json`):** Enumerated pack `6864-upgrades` (`client_version: 6864`, 28 historical patch overlays `6711–6860`): `44` release heroes, `176` hero abilities (`525` upgrade tiers), `195` real shop items (`57` active, `96` passive, `64` component-upgrades), `1246` status effects (`3` hard CC), `19` map objects/doorways, `7` build-order shapes. Local cached standard-6v6 corpus (`129738985` [patch `6839`], `134623152` [patch `6860`], `108440637` [summary]; `122134063` Street Brawl excluded) covers `26/44` heroes (`59.1%`), `121/195` items (`62.1%`), and `84/176` abilities (`47.7%`); baseline walk opened `2/44` hero sheets, rendered `41/195` items (`2` tooltip-hovered), and inspected `2/176` ability T3 tooltips.

---

## 2026-12-08 — Cycle 4 / Pass 011: Coverage-Guided Live Fly Walk & Pass 010 Fix Verification (`c71fd7e7`)

### Pass 011 evaluation
Pass 011 (`passes/2026-12-08-pass-011-coverage-fly.md`, Neon high against live Fly.io production `https://mapcro.dmgdeadlock.com` running `c71fd7e7` + pack `6864-upgrades`, using cached standard-6v6 replays `129738985`, `142815246`, and expired `130816395`) was the first live production walk driven by the v1.8 coverage-guided pipeline (`trace.mjs` + V8 JS coverage via local matching `--sourcemap-dir` + `gap-report.md`):
- **All 4 Pass 010 phone fixes verified live (`c71fd7e7`):** Compact phone Scene TopBar `.tb-center` hidden (`w: 0`, Row 2 portraits unobstructed); phone saved Scene with coaching note + `.pl-bar.scene` fits `390×844` & `360×800` with `0 px` overflow; phone Player-in-Session `follow-where` `"No access"` stays `position: static` at `54 px` width (`0 px` overflow) and restores `"Full replay"` on accessible tabs; phone `Games` sheet `.games-person-sep` renders symmetric `3 px` left/right middot spacing (`"QA Pass 011 Revoked · presenting · No access"`).
- **Coverage jump (Before → After Pass 011):**
  - Web UI inventory walked: `27.3%` (`154/564`) → **`40.1%` (`226/564`)**; interactive controls: `31.7%` (`112/353`) → **`49.0%` (`173/353`)** (never-touched cut `149 → 68`); traced web UI: `73 / 274` → **`149 interacted / 416 seen`**.
  - Feature-map linkage: `97.5%` (`15` unmapped) → **`100.0%` (`610/610`, `0` unmapped)** after adding `FM-149` (Phone Player `Notes` sheet), `FM-150` (`ChromeTip` portal), and `FM-151` (client-parsed replay credit/stale reparse) and linking `teleporter-link` to `FM-052` (83 total feature-map rows: `79 deep`, `1 smoke`, `3 auto-only`, `0 unmapped`).
  - Runtime V8 JS coverage: UI `.tsx` `57.3%` → **`75.4%` lines** (`8,703/11,546`, `56/56` files) & `51.4%` → **`61.0%` branches**; all `web/src/` `57.8%` → **`71.8%` lines**, `73.2%` → **`85.7%` funcs**, `57.7%` → **`65.0%` branches** (`152/156` files).
  - Non-click interactions: `14/41` → **`32/41`** (`10` canonical types recorded).
  - Game data (`6864-upgrades`): release heroes opened `2/44 (4.5%)` → **`22/44 (50.0%)`**; items hovered `2/195 (1.0%)` → **`85/195 (43.6%)`** (`126` rendered); hero abilities & T3 upgrade cards `2/176 (1.1%)` → **`85/176 (48.3%)`**; map objects/doorways `1/19` → **`15/19 (78.9%)`**.
- **2 `ux-rough` findings logged (0 `bug-blocker`, 0 `bug-minor`, 0 unexpected console/page errors):**
  1. **`FM-070`/`FM-071`/`FM-060`:** `details.pl-source` (`z-index: 41`) stays open above `ReplayPrompt`'s `z-index: 40` scrim when loading expired match `130816395`, duplicating upload/app controls and allowing `ChromeTip` to overlap the modal.
  2. **`FM-132`/`FM-100`:** `1024×768 --touch` Session Player `.p-top` lets `games-open` & `follow-presenter` overhang `y: -2` by `2 px` (`docOverflowX: 0`, `docOverflowY: 0`).

### Proposed upgrades for `tools/qa-browser/` v1.9 (from Pass 011 Meta-Notes)
1. **Touch-pointer dispatch on `--touch` tabs for `long-press` and `drag`:** Emit CDP `Input.dispatchTouchEvent` (`touchstart`/`touchmove`/`touchend`) on `--touch` contexts so phone touch long-press menus and touch drags are genuinely exercised and recorded as `touch`/`long-press`.
2. **Sourcemap hash fallback for live prod coverage:** Allow `--sourcemap-dir` to fall back to the matching `index-*.js.map` when auditing live production bundles whose content hash differs only by build metadata, eliminating the manual filename symlink step.
