# QA Pass 011: Coverage-Guided Live Fly Walk & Pass 010 Fix Verification (`c71fd7e7`) (2026-12-08)

- **Explorer:** Gemini 4 Neon (High)
- **Commit / Build:** Live Fly.io production `https://mapcro.dmgdeadlock.com` running `c71fd7e7` (`fix/pass-010-phone` merged into `main`, deployed via `infra` `just fly-update-deploy mapcro`; JS `/assets/index-Cf2kmyRF.js`, CSS `/assets/index-BXtj8a9V.css`, `/healthz` `200 ok rooms=3`, `/api/feedback` `200 {"enabled":true}`, active pack `6864-upgrades` client `6864` / rev `11254827` Nov 18 2026).
- **Charter:**
  1. Verify all **4 Pass 010 phone fixes** live on Fly production across `390×844 --touch` and `360×800 --touch` with visual screenshot inspection under `/tmp/qa-pass-011/`.
  2. Run the first **coverage-guided live production walk** using `tools/qa-browser/` v1.8 automatic walk tracing, interaction-type logging, game-entity inspection, and Chromium V8 JS coverage (mapped via local matching `--sourcemap-dir`), targeting the top ranked blind spots from `docs/qa/gap-report.md`: Phone Player Notes sheet, `PhoneBuildSheet`, `ChromeTip` keyboard focus, all right-click context menus (`obj-menu`, `placed-menu`, `map-menu`, `door-menu`, `portrait-menu`), `HeroPicker`, `ReplayPrompt` (`130816395`), `CloneDialog`, `Feedback` dialog, `Landing` (`known-remove` + Undo), `DeadLink`, desktop & phone Session tabs/following/revocation, multi-user remote drag/laser/`TD-160` undo conflict, non-click gesture/resize/keyboard transitions, and a full 12-hero item + ability + T3 tooltip sweep across cached standard-6v6 replays `129738985` and `142815246` (zero prod replay queue flooding; Street Brawl `122134063` strictly excluded).
  3. Map all `15` previously `unmapped` inventory items to `FM-xxx` rows (`FM-149`, `FM-150`, `FM-151`, `FM-052`) and regenerate `docs/qa/ui-inventory.json` and `docs/qa/gap-report.md`.
  4. Findings in Pass 011 are logged only, not fixed in this round.
- **Feature Map Rows Touched:** Added **`FM-149`** (Phone Player `Notes` sheet, `deep`), **`FM-150`** (Instant `ChromeTip` portal, `deep`), and **`FM-151`** (Client-parsed replay credit & stale reparse, `auto-only`), bringing the feature map to **83 rows** (`79 deep`, `1 smoke`, `3 auto-only`, `0 unmapped`; **100.0% / 610 of 610** UI inventory entries mapped). Verified Pass 010 fixed rows (`FM-011`, `FM-022`, `FM-056`, `FM-102`, `FM-112`, `FM-130`, `FM-131`, `FM-146`, `FM-147`) and walked `FM-001`–`FM-005`, `FM-010`–`FM-015`, `FM-020`–`FM-025`, `FM-030`–`FM-038`, `FM-040`–`FM-043`, `FM-050`–`FM-057`, `FM-060`–`FM-067`, `FM-070`–`FM-071`, `FM-073`, `FM-080`–`FM-082`, `FM-090`–`FM-094`, `FM-100`–`FM-102`, `FM-110`–`FM-113`, `FM-120`–`FM-121`, `FM-130`–`FM-132`, `FM-142`–`FM-144`, `FM-146`–`FM-150`.
- **Viewports Tested:** Desktop `1440×900`, narrow desktop `1024×600` & `800×600`, tablet `1024×768 --touch` & `768×1024 --touch`, phone `390×844 --touch`, `360×800 --touch`, and short-landscape `615×344 --touch` (at most 2–3 browser contexts open concurrently).
- **Inventory & Code Coverage (Before → After Pass 011):**
  - **Web UI Inventory walked (trace + history):** `27.3%` (`154/564`) → **`40.1%` (`226/564`)** (+12.8 pp)
  - **Web Interactive Controls walked:** `31.7%` (`112/353`) → **`49.0%` (`173/353`)** (+17.3 pp; never-touched cut `149 → 68`)
  - **Web UI touched in instrumented trace:** `12.9%` interacted / `48.6%` seen (`73 / 274`) → **`26.4%` interacted / `73.8%` seen (`149 / 416`)**
  - **Feature-Map Linkage:** `97.5%` (`595/610`, `15` unmapped) → **`100.0%` (`610/610`, `0` unmapped)**
  - **Runtime V8 JS Coverage — UI `.tsx` (56/56 files):** `57.3%` lines / `51.4%` branches → **`75.4%` lines (`8,703/11,546`) / `61.0%` branches (`1,815/2,973`)** (+18.1 pp lines / +9.6 pp branches)
  - **Runtime V8 JS Coverage — All `web/src/` (152/156 files):** `57.8%` lines / `73.2%` funcs / `57.7%` branches → **`71.8%` lines (`16,563/23,080`) / `85.7%` funcs (`5,748/6,706`) / `65.0%` branches (`4,047/6,227`)**
  - **Non-Click & Hard-to-Consider Interactions:** `14/41` → **`32/41`** (`10` interaction types recorded: `hover`, `key`, `click`, `rclick`, `touch`, `drag`, `resize`, `focus`, `wheel`, `long-press`)
  - **Game Data Coverage (`6864-upgrades`):** Release heroes opened `2/44 (4.5%)` → **`22/44 (50.0%)`**; items tooltip-hovered `2/195 (1.0%)` → **`85/195 (43.6%)`** (`126` rendered); hero abilities hovered `2/176 (1.1%)` → **`85/176 (48.3%)`**; T3 upgrade cards inspected `2/176 (1.1%)` → **`85/176 (48.3%)`**; map objects & doorways `1/19 (5.3%)` → **`15/19 (78.9%)`**.
- **Console / Network Errors:** `0` unexpected console errors; `0` page errors; `0` CSP violations across all contexts (only expected `403`s on the intentionally revoked Session tab grant).
- **Disposable Prod Boards / Sessions Used:** 3 disposable boards + 1 disposable Session (no `#<tok>` capability tokens committed):
  - `3_8ChgbTcNtwuEO1aVJlFQ` (cached `129738985` + saved `31:20` Scene with coaching note + Session Tab 1)
  - `odLLWSWAvFpYbhKJzhfAsw` (blank Scene for context menus, `HeroPicker`, Doorman manual doorways, multi-user remote drag/laser/`TD-160`, and revoked Session Tab 2)
  - `zjT8-DlEWdlCILa0TzU3eQ` (expired `130816395` `ReplayPrompt`, cached `142815246` Doorman & 12-hero tooltip sweep)
  - Session `vfp61jOIH3l9vMox8MWHlw` (2-tab Session for Pass 010 #3/#4 live verification, `tab-menu`, and phone/tablet `Games` sheet)

---

## Live Verification of Pass 010 Phone Fixes (`c71fd7e7`)

| # | Pass 010 Finding | Feature ID | Live Fly Result (`c71fd7e7`) | Measurements & Visual Evidence |
|---|---|---|---|---|
| 1 | Compact phone Scene `.tb-host` Rejuvenator badges overlapping Row 2 portraits | `FM-011`, `FM-056`, `FM-130` | **VERIFIED FIXED** | On `390×844 --touch` (`129738985` saved `31:20` Scene), `.phone .tb-host .tb-center` is `display: none` (`w: 0`), leaving all 6 Row 2 Sapphire hero portraits completely unobstructed (`/tmp/qa-pass-011/01-phone-scene-fixes12.png`). |
| 2 | Phone (`390×844`) saved Scene with coaching note + `.pl-bar.scene` overflows by `+25 px` clipping `.p-nav` | `FM-130`, `FM-022`, `FM-147` | **VERIFIED FIXED** | Same `31:20` saved Scene with a 2-line coaching note fits inside `390×844` (`scrollH: 844 === vh: 844`, `navBottom: 844`, `0 px` overflow) and `360×800` (`scrollH: 800`, `navBottom: 800`, `0 px` overflow) (`/tmp/qa-pass-011/01-phone-scene-fixes12.png`). |
| 3 | Phone Player-in-Session `follow-where` `"No access"` collapses to `0 px` width | `FM-102`, `FM-112`, `FM-131` | **VERIFIED FIXED** | Revoked Tab 2 grant while phone View follower tracked presenter: `[data-testid="follow-where"]` stays `position: static`, `54 px` wide (`scrollW === clientW === 54`), contained inside `.p-follow`, `stopRight: 349 <= 390` (`390×844`) and `319 <= 360` (`360×800`) with `0 px` overflow; `"Full replay"` pill cleanly returns when presenter switches back to Tab 1 (`/tmp/qa-pass-011/03-phone-player-no-access.png`). |
| 4 | Phone `Games` sheet peer subtitle collapses middot spacing (`"presenting·No access"`) | `FM-146`, `FM-102` | **VERIFIED FIXED** | `.games-person-sep` renders symmetric `3 px` left and `3 px` right spacing (`sepW: 9 px`, `dotW: 3 px`), displaying `"QA Pass 011 Revoked · presenting · No access"` (`/tmp/qa-pass-011/04-phone-games-middot.png`). |

---

## What Was Explored (Coverage-Guided Walk)

- **Phone Player & Scene Sheets (`FM-149`, `FM-147`, `FM-130`–`FM-132`):**
  - Opened `phone-notes` (`More → Notes`) in Phone Player (`390×844 --touch`), verified saved `31:20` scene note + badge count, tapped `phone-notes-jump` to seek `10:00 → 31:20` in-place, checked empty state (`phone-notes-empty`), and dismissed via `Escape` (`/tmp/qa-pass-011/02-phone-player-notes-sheet.png`).
  - Exercised `PhoneBuildSheet` (`phone-all-builds`, `all-builds-head`, all 12 `all-builds-row`s, single-hero drill-down, `p-build-close`), `dock-events` / `dock-build` / `dock-scenes`, scrubber & freehand drawing drags, `long-press`, and viewport/orientation sweeps (`390×844 ↔ 360×800 ↔ 615×344 ↔ 768×1024 ↔ 1024×768`).
- **Context Menus, Dialogs & Non-Click Surfaces (`FM-011`, `FM-014`, `FM-020`, `FM-025`, `FM-034`, `FM-036`, `FM-057`, `FM-073`, `FM-113`, `FM-142`, `FM-150`):**
  - Exercised all `Layers.tsx` & `TopBarParts.tsx` right-click menus on desktop (`1440×900`): `obj-menu-*` (Walker & Patron states + `#55` vertical HP drag), `placed-menu` (`comment-side-*`, `recolour-*`, `recolour-none`), `map-menu` (2-step Doorman doorway placement + `door-menu-vision` / `door-menu-unlink`), and `portrait-menu` → `HeroPicker` (`hero-search` Apollo).
  - Triggered `K` (kill/revive) and `F` (camera track) hover shortcuts, map `wheel` zoom, `SceneTree` hover `.mm-host.lite` thumbnail & drag reorder, keyboard `focus` `ChromeTip` (`data-tip`), `CloneDialog`, `Feedback` dialog (open/type/Cancel — never submitted), `Landing` (`1440×900`, `800×600`, `390×844 --touch`, `known-remove` + Undo toast), and `DeadLink` (`/b/nonexistent-qa-pass-11`).
  - Exercised desktop Session `tab-menu` (`tab-rename`, `tab-move-left`, `tab-move-right`) and two-user live remote token drag + laser + `TD-160` `"Couldn't undo: changed elsewhere"` conflict toast.
- **Game Data & Tooltip Deep Sweep (`FM-070`, `FM-071`, `FM-090`–`FM-094`):**
  - Opened expired replay `130816395` from `Match source` (`details.pl-source[open]`) to inspect `ReplayPrompt` (`/tmp/qa-pass-011/05-replay-prompt-130816395.png`) — caught **Finding #1**.
  - Opened `All builds` (`/tmp/qa-pass-011/06-all-builds-129738985.png`), floating `HeroCard` (drag + `hero-card-close`), `StatPanel` (`stat-weapon-damage`, `stat-max-health`), `Build order`, `Effects`, pinned & nested `GameTooltip`, `HoverLabel` (hero, objective, camp, teleporter, Doorman door), and swept **all 12 heroes' items & 4 abilities** across both cached 6v6 replays (`129738985` @ `38:00` and `142815246` @ `20:00`), bringing release-hero coverage to `22/44 (50.0%)` and T3 ability upgrade inspection to `85/176 (48.3%)` with zero broken images or raw HTML entities.

---

## Findings

*(Pass 011 findings are logged only, not fixed in this round.)*

| # | Severity | Feature ID | Summary & Repro | Evidence & Action Taken |
|---|---|---|---|---|
| 1 | `ux-rough` | `FM-070`, `FM-071`, `FM-060` | **`details.pl-source` (`Match source` popover) stays open above `ReplayPrompt`'s scrim when loading an expired replay, duplicating all 4 upload/app controls and letting `ChromeTip` overlap the modal.** **Repro:** On desktop (`1440×900`), open `Match source` (`details.pl-source`), enter expired match ID `130816395`, and click `Load`. **Observed:** `ReplayPrompt` (`"Full replay unavailable"`) mounts at `z-index: 40`, while `.pl-source .pl-head` remains open at `z-index: 41` (`web/src/styles/app.css:699`) floating over the dimmed top-right scrim and duplicating `Upload replay file`, `Where's my replay?`, `Link replays folder`, and `Get the Linux app`. Hovering `Link replays folder` pops the `REPLAYS_PATH` `ChromeTip` over the `Match ID` input and `Upload` button. **Suggested fix:** Close `details.pl-source` when `ReplayPrompt` opens (or raise `.modal-scrim` above `.pl-source .pl-head`). | Screenshot: `/tmp/qa-pass-011/05-replay-prompt-130816395.png`. Logged in `docs/backlog.md` and `docs/qa/feature-map.md`. |
| 2 | `ux-rough` | `FM-132`, `FM-100` | **At `1024×768 --touch` (tablet landscape) in Session Player mode with a presenter active, `games-open` and `follow-presenter` overhang the top edge of the `44 px` `.p-top` bar by `2 px` (`y: -2, h: 44`).** **Repro:** Open a Session in Player mode on `1024×768 --touch` with a peer presenting (`Follow` chip visible) and run `audit-layout`. **Observed:** `docOverflowX: 0`, `docOverflowY: 0`, fully tappable and legible, but `games-open` and `follow-presenter` (`44 px` touch min-height) sit at `y: -2` inside `.p-top` (`h: 44` with top/bottom padding). | Recorded by `audit-layout` at `1024×768 --touch`. Logged in `docs/backlog.md` and `docs/qa/feature-map.md`. |

---

## Next Pass Charter Seed (From Regenerated `docs/qa/gap-report.md`)

1. **Cached corpus entity expansion (`134623152`, patch 6860 — `+105` new entities):** Load already-cached `134623152` on a local throwaway server (or pull 4–6 cached prod standard-6v6 timelines via `just pull-timeline <id> cdn --dev`) to cover `8` unwalked heroes (`Vindicta`, `Lady Geist`, `Dynamo`, `Grey Talon`, `Yamato`, `Billy`, …), `34` new items, and `32` abilities (`26` at T3).
2. **`SkullRecap` (`web/src/player/SkullRecap.tsx`, `7%` lines) & `Events` sidebar:** Click a live death skull in Player (`129738985` @ `12:09`) to cover the skull recap card and exercise the events search clear, jump-to-now, and save-moment buttons on both desktop and phone.
3. **Browser WASM parse & upload progress (`Player.tsx`, `FM-145` / `FM-151`):** Run a local throwaway pass feeding a `.dem` through the browser WASM parse and upload progress/cancel flow to cover the client-parsed credit and stale-reparse paths.
4. **Session All Games grid & undo toasts (`SessionView.tsx`):** Exercise the all-games tab/list view, re-follow button, and session toast undo across desktop and phone.
5. **`Tokens` & phone touch long-press:** Exercise the respawn timer editor, hero token drags on phone (`touch`), and real touch long-press menus once `qa-browser`'s `long-press` supports touch events.

---

## Automated Test & Backlog Feedback

- **Regression tests added (before deploy, `c71fd7e7`):** 4 fail-before-fix Playwright regressions (`Pass 010 #1`–`#4`) in `web/e2e/phone-player.spec.ts` (Chromium `87/87` touched suites, Firefox Android `4/4`, Vitest `99/99` files).
- **Backlog / feature map / inventory updated:** Logged Pass 011 Findings #1 & #2 in `docs/backlog.md`; added `FM-149`, `FM-150`, `FM-151` and updated Pass 010 fixed + Pass 011 walked rows in `docs/qa/feature-map.md`; mapped the 15 unmapped inventory entries in `tools/qa-browser/inventory.mjs` (`0` unmapped remaining); imported `docs/qa/traces/pass-011-coverage-fly.json` and regenerated `docs/qa/ui-inventory.json`, `docs/qa/entity-inventory.json`, and `docs/qa/gap-report.md`.

---

## Process Meta-Notes (Mandatory)

- **Friction in `tools/qa-browser/` v1.8:**
  1. **`long-press` dispatches mouse events, not touch events:** `daemon.mjs` implements `long-press` via `page.mouse.down()` / `waitForTimeout` / `page.mouse.up()`, so touch-only long-press context menus on `--touch` contexts do not trigger from `long-press`.
  2. **Sourcemap lookup against live production required a filename symlink:** Live prod omits public `.js.map` files (by design), while a local `vite build --sourcemap` produces a slightly different content hash (`index-DT5v39SG.js.map` vs prod `index-Cf2kmyRF.js.map`). Symlinking `index-<prodHash>.js.map -> index-<localHash>.js.map` inside `--sourcemap-dir` worked cleanly and mapped `152/156` `web/src/` files directly from live prod!
- **Blind spots / coverage gaps noticed:**
  1. **Touch-originated drags & long-presses:** `gap-report.md` §5 still flags `touch` missing on phone drag/scrubber/long-press rows because `qa-browser`'s `drag` and `long-press` emit mouse pointer events even on `--touch` tabs.
  2. **Client-side WASM parse (`FM-145`/`FM-151`) and `SkullRecap` (`7%` lines):** Intentionally skipped uploading a raw `.dem` to live prod during Pass 011 to avoid touching prod's parse/storage path; best walked on a local throwaway server in Pass 012.
- **Suggested upgrade for next pass:** Add touch-pointer dispatch (`touchstart`/`touchmove`/`touchend` via CDP `Input.dispatchTouchEvent`) to `long-press` and `drag --touch` in `tools/qa-browser/daemon.mjs` when the tab was opened with `--touch`, and allow `--sourcemap-dir` to fall back to the sole `index-*.js.map` in the directory when a live prod bundle hash differs only by build metadata.
