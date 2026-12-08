# Backlog

Ideas the operator wants kept but not built yet. Newest first. Each entry records when it was raised,
what it is, and what it depends on.


## Exploratory QA Pass 011 findings (2026-12-08)

Found during [QA Pass 011](qa/passes/2026-12-08-pass-011-coverage-fly.md) coverage-guided live walk on Fly.io production (`c71fd7e7`, pack `6864-upgrades`, replays `129738985` & `142815246` + expired `130816395`) — **all 4 Pass 010 phone findings verified fixed live**, **0 `bug-blocker` / 0 `bug-minor` / 0 unexpected console or page errors**, feature-map linkage brought to **100.0% (`610/610`, `0` unmapped)**, UI `.tsx` V8 line coverage raised `57.3% → 75.4%`, and release-hero entity coverage raised `2/44 → 22/44 (50.0%)`. Logged for a future round (not fixed in this round):

- **`details.pl-source` (`Match source` popover) stays open above `ReplayPrompt`'s modal scrim when loading an expired replay** (`ux-rough`, `FM-070`, `FM-071`, `FM-060`): Loading expired match `130816395` from an open `Match source` popover on desktop (`1440×900`) leaves `.pl-source .pl-head` (`z-index: 41`, `web/src/styles/app.css:699`) floating above `ReplayPrompt`'s `z-index: 40` scrim, duplicating all 4 upload/app actions and letting the `REPLAYS_PATH` `ChromeTip` overlap the modal's `Match ID` input / `Upload` button. Fix: auto-close `details.pl-source` when `ReplayPrompt` opens (or raise `.modal-scrim` z-index above `.pl-source .pl-head`).
- **Tablet landscape (`1024×768 --touch`) Session Player `.p-top` lets `games-open` and `follow-presenter` overhang the top edge by `2 px` (`y: -2, h: 44`)** (`ux-rough`, `FM-132`, `FM-100`): Non-blocking (`docOverflowX: 0`, `docOverflowY: 0`, fully legible/tappable), flagged by `audit-layout` when a presenter is active in Session Player mode on `1024×768 --touch`.


## Exploratory QA Pass 010 findings (2026-12-08)

Found during [QA Pass 010](qa/passes/2026-12-08-pass-010-full-walk-fly.md) full 80-row UI walk live on the new Fly.io production (`34cf1f2e`, pack `6864-upgrades`, replays `129738985` & `142815246` + expired `130816395`) — **75/78 web-testable rows PASS + 2 `auto-only` verified (`FM-072` web-visible, `FM-141` silent)**, **Pass 009 Findings #1 & #2 and `FM-091` verified fixed**, Deploys #4–#6 (`ChromeTip` `TD-46`, Phone Player `Notes` `TD-71`, `InlineEdit` `TD-106`, `TD-31` Rift z-order) verified live, and **all 4 phone findings fixed** (`fix/pass-010-phone`, 2026-12-08, with fail-before-fix Playwright regressions in `web/e2e/phone-player.spec.ts`):

- ~~**Compact phone Scene TopBar renders Rejuvenator badges & Mid-Boss timers on top of Row 2 hero portraits** (`bug-minor`, `FM-011`, `FM-056`, `FM-130`).~~ **Fixed** (`board.css`: hid `.phone .tb-host .tb-center` alongside `.tb-clock`/`.tb-scores`; regression `Pass 010 #1` in `web/e2e/phone-player.spec.ts`).
- ~~**Phone (`390×844 --touch`) match-saved Scene WITH a scene note overflows vertically by `+25 px` (`869 / 844`), clipping `.p-nav` in half** (`bug-minor`, `FM-130`, `FM-022`, `FM-147`).~~ **Fixed** (`board.css`: added portrait `.phone:not(.phone-player):has(> .pl-bar):has(> .p-note) .p-map` budget `min(100%, 70dvh, max(36dvh, calc(100dvh - 516px)))` and tightened `.p-note` margin/line-height with `.pl-bar` while preserving landscape `65dvh`; regression `Pass 010 #2` at `390×844` & `360×800` in `web/e2e/phone-player.spec.ts`).
- ~~**Phone Player (`390×844 --touch`) Session `.p-top` collapses `[data-testid="follow-where"]` (`"No access"`) to `0 px` width inside `.p-follow`** (`ux-rough`, `FM-102`, `FM-112`, `FM-131`).~~ **Fixed** (`board.css`: set `.phone.phone-player > .p-top > .p-follow > .where.no-access { flex: none; }` and temporarily hide `.pl-tier-wrap` on narrow Session Player headers while `.where.no-access` is active so `"No access"` stays legible without overflow; regression `Pass 010 #3` at `390×844` & `360×800` in `web/e2e/phone-player.spec.ts`).
- ~~**Phone `Games` sheet peer subtitle collapses spaces around the middot before `"No access"` (`"Final Edit · presenting·No access"`)** (`ux-rough`, `FM-146`, `FM-102`).~~ **Fixed** (`app.css`: added `.games-person-sep { white-space: pre; }` so leading/trailing spaces in `SessionView.tsx:906` are preserved inside the flex row; regression `Pass 010 #4` in `web/e2e/phone-player.spec.ts`).


## Exploratory QA Pass 009 findings (2026-11-30)

Found during [QA Pass 009](qa/passes/2026-11-30-pass-009-post-deploys-1-3-verify.md) live on production (`8f8c6959` + pack `6864-upgrades`, replays `129738985` & `142815246`) — **all Pass 1 Deploys #1–#3 features verified live** (Wave 1/2B, Wave 2A browser WASM parser, Wave 3A playback perf, Wave 3B scene panels follow-matrix, Wave 4A Phone Scene Builds, Wave 4B Neon UX polish; 80 feature-map rows: 77 `deep`, 1 `smoke`, 2 `auto-only`, 0 `unmapped`) and **both live visual findings fixed & deployed (`c1fe9b3d` → `a9712f3e`)**:

- ~~**Phone `.phone-build-sheet` hero portraits rendered invisible/broken when pack art is loaded** (`bug-major`, `FM-147`).~~ **Fixed (`c1fe9b3d`, 2026-11-30):** extended `web/src/map/pack.ts` portrait mask CSS selector to `:is(.tb-host, .phone-roster, .phone-build-sheet).pack-art` with unit + E2E regressions.
- ~~**`.banner.no-access` overlay overflowed/clipped on narrow viewports** (`bug-minor`, `FM-112`).~~ **Fixed (`c1fe9b3d`, 2026-11-30):** constrained `.banner.no-access` max-width/wrapping in `web/src/styles/app.css` with E2E containment regression.


## Exploratory QA Pass 008 findings (2026-11-27)

Found during [QA Pass 008](qa/passes/2026-11-27-pass-008-cycle3-waves12-v17.md) live on production (`f868e17` + pack `6864-upgrades`, replays `129738985` & `142815246`, exercising `tools/qa-browser/` v1.7) — **all Wave 1 + Wave 2 features verified live on prod** (`FM-130` `0 px` overflow across `390×844`/`360×800`/`768×1024`, all 3 Pass 007 touch edge-viewport & dialog `Escape` fixes, `#55` objective health editing + `.mapcro` round-trip, `#16` hero minimap camera tracking + Vision FOW anti-leak, `#61` Player pause edit behavior + D1 Play/scrub discard + `Reset`/`Ctrl+Z` + multi-user isolation + view-only lock) plus **both expanded stress charters clean** (view-only Doorman doorways permissions and `offline on|off` durable queue reconnect; added `FM-142`, `FM-143`, `FM-144` → **74/74 web-testable rows = 100% `deep`**):

- ~~**Desktop `1440×900` Player transport bar overlaps `+` (`speed-up`) and `match-clock` (`"15:55 / 25:14"`) by `30 px` when `#61` paused edits show `Reset` + dirty `"Save as scene"`** (`bug-minor`, `FM-144`, `FM-061`).~~ **Fixed** (`fix-pass008-transport-overlap`, 2026-11-27, Argon responsive fix: removed duplicate `.save-dirty-dot` `margin-right: 6px` inside `.btn` flex containers, added `@container dock (width < 1040px)` compact padding/gap/clock/button sizing so `1440×900` (`dockW = 890px`) stays single-row with generous clearance even on 1-hour clocks + `Reset` + `"• Save as scene"`, raised the 2-row dock wrap threshold from `840px` to `880px` so `1400×900` (`dockW = 850px`) and `1366×768` (`dockW = 816px`) wrap cleanly to 2 rows, and guarded `@media (max-height: 720px)` `720px <= width < 800px` single-row rule with `:not(:has([data-testid=match-reset]))` so `1280×600` wraps cleanly when dirty while `1366×650` stays single-row; regression in `web/e2e/player-pause-edit.spec.ts`).


## Exploratory QA Pass 007 findings (2026-11-26)

Found during [QA Pass 007](qa/passes/2026-11-26-pass-007-cycle3-doorways-batches-stress.md) live on production (`50c3041` + pack `6864-upgrades`, replays `142815246` & `129738985`) — **all 9/9 Goal 1 items passed live on prod** (Doorman doorways R1+R2 end-to-end across Player, Scenes, `.mapcro` v7 + TD-162 matchless import, manual CRUD, concurrent 2-user `Op::SetIf`, and Phone `390×844` `44×44` touch targets; short-landscape elapsed-only clock `7ad68f3`; all Batches 1–3 fixes including `FM-091` Apollo `Riposte` T3 entity decoding, immediate scene-switch note save, follower teleporter hover, `TD-13`, HeroPicker `takenBy`, `--me`, `TD-59`, `TD-153`, `TD-100`, and Argon #8) plus parallel 2-user race stress & mixed undo/redo + full reload recovery clean (`FM-057` added → **71/71 web-testable rows = 100% `deep`**):

- ~~**Short-landscape phone (`615×344 --touch`) Session Player `.p-top` overflows horizontally by `+73 px`, clipping `games-open` and pushing `Follow` (`follow-presenter`) completely off-screen** (`bug-minor`, `FM-131`, `FM-112`, `FM-100`).~~ **Fixed** (`pass007-touch-fixes`, 2026-11-27, Argon responsive fix: removed `.p-top > :not(.viewonly):not(.spacer)` `flex: none` override on `.games-open`/`.pl-tier-wrap`/`.p-follow`, tightened short-landscape `.p-dock-tabs`/`.p-top` spacing and `.phone.phone-player > .p-top` specificity, kept `match-tier` visible on non-Session Player with presenter and Session Player without presenter via `flex: 0 1 auto`, and hid `.pl-tier-wrap` + `.p-follow > .ico` in the `<= 700px` short-landscape dock header only when both `.games-open` and `.p-follow` are present so `games-open`, `Follow`/`Stop`, and `save-status` fit strictly inside `615 px` with zero overflow; regression in `web/e2e/phone-player.spec.ts`).
- ~~**Touch Session `Games` sheet (`[data-testid="games-sheet"]`, `role="dialog"`) never moves focus inside itself on open, making its `Escape` dismiss handler (`web/src/session/SessionView.tsx:644`) unreachable dead code** (`bug-minor`, `FM-015`, `FM-100`, `FM-130`).~~ **Fixed** (`pass007-touch-fixes`, 2026-11-27: added `tabIndex={-1}` + `.focus()` on open, window `Escape` handling, clean focus restoration to `games-open` on close, auto-close across tab/mode/scene/sheet/layout transitions, and matching focus + `Escape` support on sibling touch sheets `PhoneSheet`, `SceneTree` drawer, and `ReplayPicker`; regressions in `web/e2e/phone-player.spec.ts`, `web/e2e/phone.spec.ts`, and `web/e2e/sessions.spec.ts`).
- ~~**Session Player `.p-top` crushes `match-tier` (`"Full replay"`) to `"F..."` / `"F.."` at `360×800 --touch` and `1024×768 --touch` when the `Follow` presenter chip is shown** (`ux-rough`, `FM-131`, `FM-070`, `FM-132`).~~ **Fixed** (`pass007-touch-fixes`, 2026-11-27, Argon responsive fix: gave `.pl-tier-wrap` `flex: 0 0 auto; max-width: 132px` so `"Full replay"`/`"API summary"` never shrink to 1-character pills while long queue labels still cap cleanly, hid `.wordmark` and capped `.games-open` when `.p-top:has(.games-open):has(.p-follow)` on narrow headers (`<= 700px` portrait and `<= 1100px` landscape right-pane) so `games-open`, `match-tier`, and `p-follow` all remain legible across `344×615`, `360×800`, `390×844`, `768×1024`, `844×390`, and `1024×768`; regression in `web/e2e/phone-player.spec.ts`).


## ~~Doorman doorway indicators — Player + Scenes (2026-11-24)~~ — **Done & live on prod (`d1db21f` R1 + `539bbcd` R2)**

Operator request (2026-11-24): show little door indicators on the minimap where The Doorman (`hero_id: 69`) has placed his doors — **styled as little doors like they show up in-game** — in **both Player and Scenes**. Art is already extracted in pack `6864-upgrades` (`icons/doorman_doorway_psd` from `panorama/images/minimap/doorman_doorway_psd.vtex_c`, plus `.map_button.doorman_doorway` in `hud_minimap.vcss` and `ability_doorman_doorway` `m_ColorStart`/`m_ColorEnd` in vdata), with a crisp fallback SVG door icon when running without a pack.

Staged plan (Antigravity/agy usage only):
1. ~~**Stage 0 — Demo probe & research:**~~ **Done (`4817f46`, `docs/research/doorman-doors.md`, `crates/replay/examples/doorman_door_probe.rs`).** Probed standard 6v6 Doorman replay `142815246` (`game_mode == 1`, build `6865`, 1,514.5 s): confirmed non-pooled `CCitadel_DoorwayPortal` (24 spawns = 10 pairs + 4 unpaired; `Body::of` origin + `m_angRotation` yaw, `m_iTeamNum`, `m_hLinkedDoorway`, deterministic `door1`/`door2` via `m_flCreateTime`), exact enemy FOW in `CCitadelTeam.m_vecFOWEntities` (`m_eClass == 88`, match by live entity index; own team always visible, enemy flips dynamically in lockstep for linked pairs), and ~3.2 KB raw JSON/match (0 bytes when no Doorman played).
2. ~~**Stage 1 — Spec & Argon visual/interaction design:**~~ **Done (`60dc20d`, `docs/specs/doorman-doors.md`, `docs/specs/doorman-doors-design.md`).** Gemini 4 Argon designed the little-door badge (`icons/doorman_doorway_psd` + exact fallback SVG, `DOOR_R = 14 * k`, `DOOR_GLYPH = 21 * k`, always upright, team-tinted rim + off-white door glyph, dashed unpaired Door 1 vs solid linked pair + curved dashed link arc, always-on without consuming bit 7 of `Presence.layers`, Vision `visionFade` in Player + D3 faded in Scenes, `"Doorway"` §4b hover label, Doorman `hero-menu` + empty-map `map-menu` 2-step placement, `Select` drag, `door-menu`, `Erase`, `44×44` touch targets). Operator approved `"go with lean"` (`timeline::FORMAT` `10 → 11` + Argon's team-tinted little doors).
3. ~~**Stage 2 — Release 1 (Player + Scene Reader, `Status::Ahead`, store `v18` floor `16`):**~~ **Done & live on prod (`d1db21f`, `infra` `8c6801d`, `desktop-v0.2.5` tagged, `rows.lock` locked at 42 rows, `justfile` `reader := "d1db21f"`).** Passed 2 rounds of independent Claude Opus 5.5 adversarial review (`APPROVE`), 5/5 manual mutants killed, real-demo `142815246.dem` verification (`24` doors = `10` pairs + `4` unpaired, `eclass == 88` FOW), full `just clippy`/`just test`/`just web-test`/Playwright E2E, and live prod smoke check on `142815246`.
4. ~~**Stage 3 — Release 2 (Scene Writer + manual Scene placement, `Status::Live`, store `v19` floor `18`, `.mapcro` v7):**~~ **Done & live on prod (`539bbcd`, `infra` `ba5c930`, `justfile` `reader := "539bbcd"`).** Flipped rows `40..=41` to `Status::Live`, shipped `Save scene` / `Retake` / `New scene` / `Duplicate`, `.mapcro` v7 export & TD-162 matchless import, manual Scene placement (`hero-menu`, `map-menu`, 2-step link/unpaired, `Select` drag, `Arrow` snap, `door-menu` link/unlink/sight/remove, `Erase` + hover-`D`, `Ctrl+Z` undo/redo, `Op::SetIf` + `DoorIdentity` concurrent-edit safety, `44×44` touch targets). Passed 2 rounds of independent Claude Opus 5.5 adversarial review (`APPROVE`), 6/6 manual mutants killed, full Stage C gate (Chromium 189/189, Firefox Android 52 passed), live `v19 → v18` (`d1db21f`) binary rollback check (pixel-identical), `pre-v19` prod SQLite backup, and live prod smoke verification on `142815246` + blank Scene manual UX.


## Exploratory QA Pass 006 findings (2026-11-24)

Found during [QA Pass 006](qa/passes/2026-11-24-pass-006-r3-tooltips-100pct-deep.md) live on production (`c8d5782` + pack `6864-upgrades`, reference replay `129738985`) — **all Goal 1 items passed live on prod** (Phase 5 R3 Group B `1:00`/`10:30`/`11:30`/`12:40`/`31:20`, `.mapcro` v6 export + TD-162 matchless import, Feedback `#62` `.gt-tier-props` tooltips with 0 blank upgrade tiers) and **all 14 remaining `smoke` rows deepened to `deep` (`70/70` = 100% web coverage)**:

- ~~**Raw HTML entity `&amp;` rendered in visible ability upgrade tooltip text on Apollo's `Riposte` Tier 3** (`bug-minor`, `FM-091`).~~ **Fixed** (`backlog-straightforward`, 2026-11-25): added single-pass `decodeEntities` in `web/src/match/tooltips.ts` (called on `parseMarkup` text nodes after tag tokenization so escaped tags never become HTML, plus `str()`, `upgradeLines()`, and `GameTooltip.tsx` card/row labels) with regression tests in `web/test/tooltips.test.ts` — fixes Apollo's `Riposte` Tier 3 across all deployed packs without re-extraction.


## Exploratory QA Pass 005 findings (2026-11-23)

Found during [QA Pass 005](qa/passes/2026-11-23-pass-005-prod-r2-verify.md) live on production (`01e29a8`, reference replay `129738985`) — **all Goal 1 items passed live on prod** (Pass 004 Phone `390×844` & `360×800` Feedback header fix, TD-117 Session `Open in app` owner/guest token isolation, Phase 5 R2 Q2/Q3/Q5/Q7 + TD-161, `.mapcro` v5 export + TD-162 matchless import; 13 more `smoke` rows deepened to `deep`):

- ~~**Phone (`390×844 --touch` & `360×800 --touch`) Session Scene WITH match loaded overflows vertically by `+112 px` (`956 / 844`), pushing the bottom `.p-bar` below the initial fold** (`ux-rough`, `FM-130`).~~ **Fixed** (`fm130-phone-scene-fit`, 2026-11-26, Argon responsive fix: consolidated `.p-nav` into a single 53 px row with `Scenes` and matchless `PlayerSwitch`, routed match-loaded Scene `Map layers` through `phone-layers-sheet` (`PlayerSheets`) instead of duplicating `.map-controls` above `.p-map`, scoped `.p-rail` to `inPlayer()`, compacted `.p-top`/`.p-title`/`.tb-host`/`.pl-scene-row` and upright `< 480px` `.pl-play.resume` circle disc so `390×844`, `360×800`, and `768×1024` Scenes fit in one viewport with zero vertical/horizontal overflow; regressions in `phone-player.spec.ts`, `phone.spec.ts`, and `feedback.spec.ts`).


## Exploratory QA Pass 004 findings (2026-11-22)

Found during [QA Pass 004](qa/passes/2026-11-22-pass-004-prod-cycle2-verify.md) live on production (`e2438b4`, reference replay `129738985`) — **both resolved** on `qa-p4-phone-feedback` (2026-11-22, Argon responsive fix; all 15 other Cycle 1 fixes and Phase 5 R1 checks passed live on prod):

- ~~**Phone (`390×844 --touch`) Session Scene `.p-top` header overflows by `+78 px` (`468 / 390`) when live-prod `Feedback` is enabled, crushing `role-chip` to `16 px` (`"C"`) and clipping `Feedback` off-screen** (`bug-minor`, `FM-130`, `FM-014`).~~ **Fixed** (`fdc19da`, `d05f50d`, Argon: icon-only 44×44 `feedback-open` on `.phone .p-top` preserving `aria-label="Feedback"`/`title="Feedback"`, `.save` dot compaction when crowded, `.wordmark span` hide at `<= 420px` + `.games-open` `34vw` cap, and hiding `.pl-tier-wrap` on phone Session Scene tabs so all `.p-top` combos fit cleanly at `390×844`, `360×800`, and `344×615`).
- ~~**Phone header overflow regressions escape automated e2e because local/CI servers omit `[data-testid="feedback-open"]`** (`test-gap`, `FM-130`, `FM-014`).~~ **Fixed** (`fdc19da`, `d05f50d`: added phone `390×844` & `360×800` Session Scene + `390×844` Session Player→Scene with `matchId()` loaded tests in `web/e2e/feedback.spec.ts` against the fake-GitHub server).


## Exploratory QA Pass 003 findings (2026-11-21)

Found during [QA Pass 003](qa/passes/2026-11-21-pass-003-world-import-phone-player.md) on `8c6ec5e`
(reference replay `129738985`) — **all 4 resolved** on `qa-p3-fixes` (2026-11-21, pending Cycle 2 live check):

- ~~**Player→Scene handoff bar shows `Scene “”` (empty quotes) on unnamed scenes** (`bug-minor`,
  `FM-065`, `FM-130`).~~ **Fixed** (`fdd49b2`, `Player.tsx` uses `sceneName(s.scene.name, idx)`; regression in `player-handoff.spec.ts`).
- ~~**Landing `.dem` upload reports `"Invalid id"` instead of `"Not a replay"` for corrupt
  non-numeric filenames** (`bug-minor`, `FM-071`).~~ **Fixed** (`cb155db`, `Landing.tsx` + `AddGame.tsx` run `looksLikeDemo(f)` before id validation; regression in `upload-ux.spec.ts` + `upload-validation.test.ts`).
- ~~**Player `host.ts` `take()` silently no-ops when `matchId()` is empty and leaves stale error
  notice** (`bug-minor`, `FM-071`).~~ **Fixed** (`cb155db`, `host.ts` guards `if (gone || !id) return;` before & after `looksLikeDemo`; regression in `upload-validation.test.ts`).
- ~~**Phone (`390×844 --touch`) `Vision` `<select>` displays desktop keyboard-shortcut brackets
  (`Vision: All [3]`)** (`ux-rough`, `FM-131`, `FM-130`).~~ **Fixed** (`fdd49b2`, phone omits `[1]`/`[2]`/`[3]` brackets while desktop keeps them; regression in `phone-player.spec.ts`).


## Exploratory QA Pass 002 findings (2026-11-21)

Found during [QA Pass 002](qa/passes/2026-11-21-pass-002-sessions-sharing-editing.md) on `8c6ec5e` —
**all 4 confirmed findings resolved** on `qa-p2-fixes` + `qa-responsive-design` (2026-11-21, pending Cycle 2 live check):

- ~~**Landing inline board rename navigates into the board on `Enter`** (`bug-minor`, `FM-002`).~~
  **Working as designed** (verified 2026-11-21 against `Landing.tsx:56-60` and `web/e2e/boards-list.spec.ts:130`):
  clicking `known-rename` intentionally opens `/b/<id>#<tok>` with `board-title-input` focused because
  board titles live in CRDT `BoardMeta` (no REST rename endpoint).
- ~~**`HeroPicker` disabled tiles use sentence-style `title` tooltips violating spec §4b**
  (`label-violation`, `FM-025`).~~ **Fixed** (`d1ce85d`, `HeroPicker.tsx` uses `title={h.name}`; `labels.test.ts` extended to scan conditional `{...}` expressions).
- ~~**`ShareDialog` keeps `Copy` active on revoked rows** (`bug-minor`, `FM-120`).~~ **Fixed** (`d1ce85d`, `ShareDialog.tsx` hides `Copy` when `r.link.revoked`; omitting Revoke UI stays per spec §11).
- ~~**Live-revoked viewer overlay says `"Invalid link"` (contradicting header `"Link revoked"`) and
  leaves board DOM visible behind the scrim** (`bug-minor`, `FM-121`).~~ **Fixed** (`d1ce85d`, `DeadLink.tsx` shows `"Link revoked"`, `Board.tsx` unmounts board content behind the scrim; regression in `share.spec.ts`).
- ~~**Phone (`390×844 --touch`) Scene shell layout roughness** (`ux-rough`, `FM-130`).~~ **Fixed** (`ae49ea6`, Argon responsive polish: separated `"Scene 1"` above portraits, centered `.p-tools`, hid redundant `.role-side` suffix when compact header controls appear; regression in `phone.spec.ts`).


## Exploratory QA Pass 001 findings (2026-11-21, FM-132 / Player)

Found during [QA Pass 001](qa/passes/2026-11-21-pass-001-player-narrow-tablet.md) on `8c6ec5e`
(reference replay `129738985`) — **resolved** on `qa-p1-fixes` + `qa-responsive-design` (2026-11-21, pending Cycle 2 live check; 1 low-priority open question left on skull recap across scrubs):

- ~~**Desktop header overflows at `800×600`, clipping `More` (`⋯`) off-screen** (`bug-minor`, `FM-010`,
  `FM-013`, `FM-132`).~~ **Fixed** (`3a9dec5`, `board.css` `@media (max-width: 1024px)/(max-width: 900px)`; regression in `header.spec.ts`).
- ~~**Tablet `1024×768 --touch` header (`.p-top`) overflows by 138 px, clipping `Follow`** (`bug-minor`,
  `FM-132`, `FM-112`).~~ **Fixed** (`686f528`, `.phone.phone-player > .p-top` flex shrinking + landscape compacting; regression in `phone-player.spec.ts`).
- ~~**`Map layers` popover clips off top of map pane and renders behind TopBar portraits at `1024×600`**
  (`bug-minor`, `FM-081`, `FM-132`).~~ **Fixed** (`3a9dec5`, `.mapfit:has(.map-layers[open])` `z-index: 30` + dynamic `--pop-max` scroll cap; regression in `player-visible.spec.ts`).
- ~~**`All builds` overlay collides horizontally and overlaps map controls at `1024×600` and `800×600`**
  (`bug-minor`, `FM-090`, `FM-132`).~~ **Fixed** (`ae49ea6`, Argon narrow desktop polish: `--map-free-h` ResizeObserver height cap, widened build tracks, `2×2` ability grid `<= 960px`; regression in `player-transport-fit.spec.ts`).
- ~~**Events sidebar `Ults` shows raw internal ability slugs and includes non-ult abilities**
  (`bug-minor`, `FM-063`).~~ **Fixed** (`3a9dec5`/`686f528`, `events.ts` `abilityRecord` + `isUltEvent` via pack `buildCatalog`; documented in `docs/research/README.md`; regression in `player-events.test.ts`).
- ~~**Narrow desktop (`1024×600` / `800×600`) crushes minimap to `170×170 px` / `164×164 px`**
  (`ux-rough`, `FM-060`, `FM-061`, `FM-132`).~~ **Fixed** (`ae49ea6`, Argon narrowed sidebars/dock padding at `<= 1080px`/`<= 960px`, growing stage width to `592px` / `432px`).
- ~~**`[data-testid="match-tier"]` `title="Parsed from the replay file"` violates spec §4b**
  (`label-violation`, `FM-070`).~~ **Fixed** (`3a9dec5`/`91be83f`, removed provenance prose + `OLDER_PARSE`; guarded in `labels.test.ts`, updated `player-tier.spec.ts` + `player-format-refresh.spec.ts`).
- ~~**Stale `Saved scene · Back to replay` toast inside Replay & tablet `Scenes` drawer overlap** (`FM-065`, `FM-132`).~~ **Fixed** (`3a9dec5` dismisses `"Back to replay"` toast when entering Player, regression in `player-handoff.spec.ts`; `ae49ea6` adds 48 px row height + 4 px gap in `.scenes.drawer`).
- **Skull death recap remains open across large scrubs and Scene↔Replay flips** (`ux-rough`, `FM-093`, open design question). Left open to confirm whether auto-dismissing a followed skull recap on scrub/mode flip is desired.


## Follow across tabs: what phase 4 left (2026-11-14, from sessions-p4)

- ~~**Someone on another tab whom nobody follows yet can't be followed from where you are.**~~
  **Done in sessions phase 5** (operator-approved) and **on phones in `ux-trial-neon`** (`05246bc3`,
  2026-11-29, `TD-116`): the people list's "Session" group on desktop and the "In this session"
  section inside the phone's `Games` sheet (who is on another tab, which, Follow) plus the tabs'
  avatar dots (sessions.md §8).
- ~~**The people list says "following <name>" for you while your presenter is on a tab you
  can't open**, and the chip says "No access"; the list has no "No access" of its own.~~ **Done (`1dd5e446`, 2026-11-30, `ux-trial-carbon-2`):** desktop `PeopleList`, `SessionPeople`, and phone `Games` sheet now show `"No access"` when following a presenter on an inaccessible tab (`ux-trial-carbon-2.spec.ts`).
- **A follower is told nothing when its own pick lands on a dead tab** beyond that board's
  "No access" banner: as before phase 4.
- **The strip's mark for a tab left with changes not sent is a dot with the hover "Not sent"**
  (TD-101). It has no count, and it isn't on the phone's strip any differently. The label
  wants the lead's check against §4b.

## A scene under Show last seen draws only the faded hero (2026-11-14, operator decision): resolved

Resolved (merged with map-state phase 4 & 5): `heroDraw` draws out-of-sight heroes in a scene faded where they stand with no ghost, pinned by `web/test/shown.test.ts` and `web/e2e/player-vision.spec.ts`.

## Speed on a phone held upright is still the list (2026-11-14, from feedback-56-60; for mobile-defaults)

Feedback #58 made speed two buttons, − and +, around the current speed. A phone 480 px wide or
less keeps the list (`.pl-speed-list` in `Player.tsx`, shown by a media query in `app.css`):

- Under 390 px the buttons don't fit the transport's second row beside the clock and the tabs:
  two 44 px targets and the readout need 122 px, where the list had 58 (the lead agreed,
  2026-11-14).
- From 390 px they fit, but Play and the speed share the transport grid's first column, so they
  widen it and take 58 px from the scrubber (`player-dock.spec.ts` holds it over 250 px on an
  iPhone 13; it came to 244).

A phone on its side, a tablet and the desktop have the buttons. Whoever next lays out the phone
transport decides whether upright phones get them too: a column of its own for the speed, a
third row, or a single button that cycles.

## A scene change under someone typing the scene note drops what they typed (2026-11-14, found in the feedback-56-60 review): resolved

Resolved (`backlog-straightforward`, 2026-11-25): `Board.tsx` now commits any unsaved `noteDraft` directly to the previous scene (`saveNoteTo(prev, draft)`, guarded against deleted scenes) before clearing the draft and moving presence `focus` on scene change; regression in `web/e2e/note.spec.ts`.

## The scrubber is 36 px wide in a window just over 800 px (2026-11-14, found by feedback-56-60): resolved

Resolved by `player-alt-blend` (`web/src/styles/transport.css`): the desktop transport gives `.pl-scrub` its own full-width `"lane"` grid row at every desktop width (and wraps keys onto their own row under `840 px`).

## Map-state phase 2 leftovers from its review (2026-11-14, lead)

From the adversarial review of e878c30 (scene builds, #49); none blocked the deploy.
- ~~**Follow with a no-match presenter (F4).**~~ **Resolved (`09b9c79` + `backlog-straightforward-3`, 2026-11-25):** `host.ts` `presence()` sends `{ player: false, match_id: 0, ... }` for a no-match presenter once initial `api.matches()` settles (or immediately if a scene build panel is open), avoiding any mount/reload Sandbox flicker (pinned in `timeline-load.test.ts`).
- **Stats for an alive hero with no stored health (F5).** `statOf` (`web/src/mapstate/build.ts`
  ~179) gives 100 where Player's `statBuild` gives `null` (skipping life-threshold items); stored
  health is rounded and clamped. Not expected in replay data.
- ~~**Fuzz the wasm `changed` diff.**~~ **Resolved (`09b9c79`, 2026-11-25):** adopted `mod rv_fuzz` (500 seeds = 60,000 steps) and `mod rv_chunk` in `crates/wasm/src/lib.rs`.
- ~~**Scene builds on the phone** and the follow matrix's scene column (from the implementer).~~ **Resolved** (both shipped 2026-11-29: `fidelity-and-matrix` + `ux-trial-carbon`).

## Map state phase 2, left over (2026-11-13, fourth implementer)

Found while building the scene's builds (`docs/journal/2026-11-13-map-state-build.md`); none is
needed for #49 on the desktop.

- ~~**Scene builds on the phone.**~~ **Resolved (`ux-trial-carbon`, 2026-11-29):** `<TopBar compact>` enables builds on match-saved and `.mapcro`-imported scenes via `web/src/board/PhoneBuildSheet.tsx`, with an inline `44×44` `"All builds"` trigger in `.p-title` (`0 px` `FM-130` growth), 12-row `all-builds-list` + single-hero `BuildColumn`, bounded `.gt-phone-scene` tooltips, dynamic `ResizeObserver`+`MutationObserver` bounds clamping, sheet mutual exclusion, single-layer `Escape`/focus restoration, follow sync, and Chromium + Firefox Android E2E (`web/e2e/ux-trial-carbon.spec.ts`).
- ~~**The follow matrix's scene column.**~~ **Resolved (`fidelity-and-matrix`, 2026-11-29):** `web/e2e/follow-matrix.spec.ts` `scene panels` now pins all 4 scene-active panel keys (`inspect`, `builds.all`, `builds.tab`, `builds.popover`, 11 tests) across mirroring, follower's own change, Stop following, late joiner, presenter leaves, and server restart mid-follow.
- ~~**A scene's build after its slot's hero changes shows nothing, in a browser.**~~ **Resolved (`09b9c79`, 2026-11-25):** browser e2e added in `web/e2e/scene-builds.spec.ts` pinning that changing a slot's hero removes its open build column.
- **A board with a match reopens in Player after a reload**, not on the scene that was shown
  (seen in phase 2's QA; as before this work). A coach who saved a scene and reloads has to pick
  it again. Decide whether the last view should be kept per device.
- ~~**Health, level badge and ult tiers behind the build interface.**~~ **Done (`bb34c13a`, 2026-11-30, `topbar-clock-unify`, `TD-141`):** `MapState` carries lazy per-second hero `level` and unified `HeroTopBar`/`PhonePlayerRoster`/`PhoneAllBuildsList` read the shared bar interface with `0` redundant playback writes.
- **Retake when the roster's hero differs.** Retake stores the match's hero for a slot; a slot
  whose hero was changed since shows no build, with nothing saying why. Phase 6's per-scene hero
  is the fix.

## Phone and tablet layout: left from the mobile QA pass (2026-11-13, from mobile-qa)

The pass fixed the roster's portraits, the clock under Events, the stretched board map and a few
smaller things (spec §6b Phone; `web/e2e/phone-layout.ts`). The operator's four defaults are built
(mobile-defaults, 2026-11-13): no strip row on a phone in landscape, the clock kept, the Firefox
run, All builds' items wrapped. Seen and not fixed:
- **The board (not Player) on a tablet is the phone page, scaled up:** a 70dvh square map with
  the tools and scene nav under it, and the page scrolls (1024 × 768: 1006 px tall). It works and
  nothing overlaps; it is P2 of the phone direction (move the board into the shell) that fixes it.
- **Firefox for Android: desktop Gecko stands in for it.** `just e2e-firefox` runs the phone
  specs in nix's Playwright Firefox (spec §6b Phone, Firefox). It is not Fenix: no dynamic
  toolbar (the address bar sliding away changes `100dvh`), no real touch input (the CDP drags
  skip there), no Android font metrics. A check on the operator's phone itself, or on an Android
  emulator, is still the only real one.
- **A 568 × 320 phone in landscape** (a 300 px pane) still has the totals heading the roster's
  rows (they need 312 px), so its dock is about 85 px. Smaller than any phone the operator named.
- **A short dock's Events row with a tick box** (an editor at 615 × 344): tick box, jump and the
  closed recap share one line, which leaves the label about 110 px. Checked with the fixture's
  short labels only (one line, a 45 px row); a real match's label will wrap there. Not checked
  against one.
- **The selected tab's underline** (Events, Map layers, ⋯ in the transport's row 2) is an inset
  shadow on a button with rounded corners, so its ends curl up. Cosmetic.

## Map state: one shape, computed by Player, stored by a scene (2026-11-13, operator): resolved

Resolved (shipped through Phase 5 R3 `c94cdac` + Doorman doorways `539bbcd`): `MapState` unifies Player and Scenes across all 42 rows (heroes, builds, sight, CC, movement, lane edges, skulls, camps, powerups, objective health, rifts, urn, rejuvenator, Doorman doorways), with Retake, TD-162 matchless `.mapcro` v7 files, and two-release reader/writer rollouts. Remaining minor follow-ups (phone scene builds, follow-matrix scene column) remain tracked in their own entries above.

## The hero menu on a phone, and the token menu with the scene-state rework (2026-11-13, from fb-hero-feedback)

Feedback #53 put the portrait's hero menu (Kill/Revive, vision, Rename…, Change hero…) on a right
click of the hero's token in a scene (desktop only; `Layers.tsx` `onHeroMenu` → `TopBar.tsx`
`bindMenu`). Left for later:
- **The phone has no way in.** Its top bar is read-only and a touch has no right click; in phone
  Edit, a long press on a token could open the same menu. Not built: phone scene editing is
  thin today, and the `scene-state` map-state redesign will rework scene editing.
- **Fold into `scene-state`.** The menu is opened from the map through a callback the top bar
  binds; when `scene-state` reworks scene editing, give the menu its own home (one component both
  the portrait and the token call) rather than keeping the bind.
- **Keyboard:** tokens aren't focusable, so no key opens a token's menu; the portrait (focusable)
  still opens it with the menu key or Shift+F10.

## Profiling on a Fly Sprite: parked (2026-11-12)

Branch `perf-sprite` (`just perf-sprite`, tools/perf-sprite/): runs `just perf-player` on one Fly Sprite
(`mapcro-perf`, destroyed after each session) with an anonymized timeline, because the shared dev box's
numbers drift about ±15% (4x fps 32–49 for one build). Setup works: Nix with its store bind-mounted
from /tmp (the Sprite's root overlay faulted), the dev shell, and Chromium from nixpkgs.
- **Blocked:** on the Sprite, the page's own `GET /api/boards/{board}/matches/{id}` gets the metadata
  summary, while a direct GET of the same URL from Node gets `tier: replay`. The cache files exist
  and parse, `REPLAY_DIR` is set, and the page opens after the upload. So it's the page's request
  path (another server, port or board?), not timing or disk. It works on the dev box.
- **Next if picked up:** log which server and board the page's request reaches. Or use a Fly Machine
  with dedicated CPUs and a normal disk (the operator allowed one; tear it down after).
- ~~**Server gap found on the way:** `timeline()` falls back to the summary without logging why.~~ Already resolved in `crates/server/src/replays.rs:780` (`tracing::debug!(match_id = %id, reason = why, kind = ?kind, "match timeline: metadata summary")`).

## Share a verified upload with every board (2026-11-12, operator: backlog)

Today an uploaded timeline is served only to the board that uploaded it (and its clones), because a
demo carries no match id and an upload's claim to be match N can't be checked (spec §11, Scope). A
fetched (CDN) timeline is shared by every board. Idea: share an upload too, once it is verified.

- **Verify against the match's metadata** (deadlock-api): the hero lineup per team, duration,
  winner and team kill totals must all match. Forging that means building a consistent demo.
- **Precedence:** a CDN timeline always wins over a shared upload. An upload that doesn't match
  stays private to its board, as today. A match with no metadata is never shared.
- **Why:** fresh matches often can't be fetched (salt lookups, ~3/h) and old ones expire after
  three weeks, so one upload would open the match for everyone after; it also shows which
  matches people review.
- **Privacy:** nothing new. CDN timelines already carry the same in-game names and are shared.
- **Needs:** a spec update (§6a tiers, §11 scope and threat table) with the matching rule, and a
  security review before merge (it changes what the server trusts). Builds on the lead's upload
  lookup (2026-11-12).

## Player's cost while a replay plays: what #39 left (2026-11-12, from late-perf)

Measured on match 134623152 (6v6, 42 min) at 28:55 and 5:00 in Playwright's Chromium, release
build, 1x and 4x CPU throttle (`Emulation.setCPUThrottlingRate`), box load under ~6. The work
didn't grow with match time; it was per frame of playback. Branch `late-perf` cut playback's JS
per frame by about two thirds (main thread 51% → 31% at 1x; 27 → 47 fps at 4x; tooltips at 4x
while playing 156 → 96 ms), see its commit. What's left:

- **Playback style storm fixed (`player-playback-perf`, 2026-11-29, `16c56d02`, [player-render-cost](research/player-render-cost.md)):**
  - After phone `:has()` rules landed, quiet-box `just perf-player 134623152 300,1735 1,4` (`4380a6ab`) showed `UpdateLayoutTree` had jumped 15× to `1,160–1,164 ms / 3 s` (4× playing `20.0–21.3 fps`, 4× hover `453 ms`).
  - Replacing `html:has(.phone)`/`body:has(.phone-player)` with `html.phone-shell`/`html.phone-player-shell`, narrowing `:has()` to `>`, memoizing per-frame attributes on `Tokens.tsx`/`TrooperDots`/`Events`/`PlayerTopBar`/`Skulls`/`Urn`/`Lanes`, moving `--p` to leaf `.match-range`, and batching `ease` into a single shared rAF cut `UpdateLayoutTree` by **~91%** (`1,164 → 101 ms` at 1×), `style %` `31.3 → 3.4%`, `main %` `64.5 → 34.4%`, raised 4× playing from **`20.0 → 47.7 fps`** (`15` long tasks / `1,189 ms` → `1` / `50 ms`), cut 4× hover **`452.8 → 103.9 ms`** and 1× hover **`114.2 → 32.4 ms`**, and cut 4× Tab **`198.3/359.6 → 136.3/163.7 ms`**. Extended `player-topbar-writes.spec.ts` guards `0` redundant writes across portraits, tokens, troopers, and `.pl-scrub` (`TD-53` done).
- **The map's drawing is now the bulk of a frame** (trace at 1x, 3 s of play at 28:55): Layerize
  200 ms, PrePaint 118, HitTest 115, Paint 111, style 76, layout 51, against 309 ms of JS. Hiding
  the map cuts Layerize to 62 and HitTest to 56; most of the invalidations are troopers (about
  2,600 attribute and "SVG resource invalidated" invalidations in 3 s) and tokens, whose groups
  are clipped (`clip-path: var(--mm-stencil-view)`, minimap.css). The events list no longer costs
  PrePaint (branch `events-layout`: `content-visibility: auto` on its rows, a frame touches no
  row): 190 → 39 ms at 1x, 303 → 73 at 4x, and 4x play 34 → 44 fps. Ideas left: troopers on a
  canvas, or one path per team; the clip on the map's group, not per layer. At 4x the main
  thread is still saturated.
- **The top bar's class writes and `:has()` storm are gone** (topbar-churn, 2026-11-12):
  - On 30d8667 each portrait's `.tb-badge` class was written again every frame with the same
    value: about 726 writes a second. Each write restyled `.tb-disc` (2,148 in 3 s) and re-ran
    the stage's `:has()` rules (1,439 in 3 s).
  - late-perf's `barSlot.ts` cut that to once per sample (22 writes per 2 s; 36 and 7 in 3 s).
  - A memo on the badge's class now stops the writes altogether. That's a guard, not a
    speed-up: `just perf-player` at 4x reads 32–46 fps for both builds.
  - What's left: 7 `:has()` checks on `.stage` in 3 s, from nodes inserted under it
    (`.stage:has(.tb-host)` is a descendant `:has`). There are also 36 `.tb-disc` restyles in
    3 s from `.tb-player:has(.tb-focus:hover, …)`. Without that rule the restyles go to 0;
    making it a child `:has(> …)` doesn't stop them. Both are too small to measure, so they're
    left as they are (TD-53).
- **Tab mounts twelve build columns on each press** (about 11 ms of JS at 1x for the columns,
  plus their layout): Tab to painted is about 35 ms at 1x and 120–180 ms at 4x, paused or
  playing, and slower late (more items). Keeping the columns mounted while hidden would make Tab
  a class toggle, but then the hidden columns must not follow t (their memos would run per
  frame).
- `buildAt` still scans every cast, charge and stack per frame for each open column (about 50 ms
  per 3 s with all twelve open at 1x). A cursor or binary search by t would make it O(log n).
- The whole `host.preview` (Board's `matchPreview`) is still built per frame; `markerStates`
  and the marker-key cache only stop it reaching the markers. See TD-50.
- `e2e/status.spec.ts` ("an outage: offline with changes kept…") failed here at the token
  positions after the restart, alone and on main's build too (aa783fc, 2026-11-12 00:55), then
  passed in the full `just e2e --workers 2` run: intermittent, not this branch.
- **Measure before and after with `just perf-player`** (web/perf/player/, the justfile has its
  flags): the numbers above are its rows, the trace and invalidation counts included.

## Reparse in the app: follow-ups (2026-11-11, from desktop-reparse)

- After Later on the installed app's Update available, nothing offers Install again until the
  app restarts; an outdated app's Reparse alert then says only "Update the mapcro app". Could
  bring the banner back (clear Later) when the server refuses `outdated_parser`.
- A fetched (CDN) timeline in an older format is fetched again on open; past Valve's three weeks
  it stays old. In the app, the same Reparse could serve it when the folder has the demo (today
  it's offered only for the board's own upload, which the server marks `stale`).

## Owner delete of a board (2026-11-11, operator, from boards-list)

- "Your boards" Remove takes a board off one device's list only (spec §11). Real deletion, by the
  owner link, server side (its records, log, links and sessions' grants), is not built. Needs a
  decision on what happens to open sessions and to sessions that hold it as a tab.

## Feedback wave 4 (2026-11-11, operator decisions)

Decided, to build after fix-batch-4 (#41 #42) and harrow-stacks (#38) land:

- **#43 desktop auto-update:** never close the app or run the installer unasked. When an update is
  ready, show a banner "Update available" with **Install** and **Later**; install only on click.
- **#45 scrub hitbox:** pressing and dragging along the event-marker row scrubs like the bar; a plain
  click on a marker still jumps to it.
- **#40 hero panels anywhere:** panels move anywhere in the main board area (not only the minimap
  pane), clamped to it; followers get places relative to that area.
  **Built** on branch `panels-anywhere` (2026-11-11): the panels' pane is the board area round the
  map (`.mapfit`, between the top bar and the dock) on a desktop, the map on a phone; the death
  recap moves the same way (same code). Place shape unchanged on the wire (spec §6b, §8).
- **#44 dead midboss hover:** only the respawn time; the Rejuvenator countdown shows on hover of the
  central rejuv timer under the souls count. Check the game's own HUD wording first.
- **#39 sluggish late-match:** profile after the above land (Tab and tooltips lag at 28:55, match
  134623152). **Profiled and partly fixed** on branch `late-perf` (2026-11-12); what's left is
  under "Player's cost while a replay plays" above.
- **#38 follow-up:** survey every hero's stacks, not just Harrow's (operator).

## e2e: player-names "Scenes show the match's names" fails in a fresh worktree (2026-11-11, panels-anywhere)

- On branch `panels-anywhere` (off bff5abc) `player-names.spec.ts:159` times out at
  `mode-sandbox` ("element is not visible": the match source isn't open when the click comes),
  three runs out of three, at load ~2 too, and also with `Board.tsx` put back to bff5abc's, so
  it isn't #40. The lead's gate passed it at 20:14, so it is likely this tree's environment or
  a race with the source closing after an API-summary load. Check it at the gate.

## Follow across restarts: small leftovers (2026-11-11, restart-follow): resolved

Resolved (`backlog-straightforward`, 2026-11-25):
- `stopFollowing` passes the target's original `wasJoin` through `"Follow again"` into `startFollow(..., wasJoin, myPeer, Date.now())` so post-restart re-follows never match a reused peer id and wait the rest of the 20 s `REJOIN_MS` window — and at least `RECONNECT_MS` (5 s) from the click (`web/test/follow.test.ts`).
- `Board.tsx` sets `followJoin` only once `begun.seen` (or `locate`) confirms the presenter on this join, so `followingHere()` never marks a wrong peer during the reconnect wait.
- `justfile` `e2e`, `e2e-webkit`, and `e2e-firefox` use `[positional-arguments]` with `"$@"` so `-g "a|b"` is quoted safely.

## Feedback wave 3: hotkeys, names, layout (2026-11-11, operator decisions)

Decided; to build after fix-batch-3 (#24 #26 #27 #34 #36) lands, as one batch (the first group
below is built on branch `feedback-keys`, 2026-11-11):

- **#28 tool keys:** Q Select, W Laser, E Draw, A Arrow, S Comment, D Erase. **C opens the Clear
  menu; Shift+C clears everything at once** (one undoable step; operator: "a button that clears
  without opening the menu").
- **#30 split scene:** T.
- **#31:** the Move tool is renamed **Select**.
- **#32 Vision keys:** 1 Hidden King, 2 Archmother, 3 All.
- **#29:** each Vision option shows its key, e.g. "Vision: All [3]"; tool hovers show the new keys.
- **#33:** Map layers and Vision sit at the bottom left of the map pane, just above the timeline
  controls, so the Tab panel never covers them.

After view-state (the registry) lands:

- **#35 / #37 draggable panels:** the death recap and hero panels drag by their top; several hero
  panels can be open at once. Followers get which panels are open **and where** (operator,
  2026-11-11: "if possible"): positions travel relative to the board pane (fractions of its
  width and height, anchored to the nearest edge), so a different screen size keeps the layout,
  clamped so a panel never sits off-screen or over the follower's own controls. Both are
  view-state registry rows.
  **Built** on branch `panels` (2026-11-11): registry rows `recap.skull.place` and
  `heroes.panels` (spec §6b "Moving panels", §8 "Panels"), with the match source closing after
  Load. Open questions for the operator are in the branch's hand-back.

## Rift troopers: follow-ups (2026-11-11, lead QA of 03fda8c)

- ~~**The "Rift trooper" hover rarely wins on real data.**~~ **Fixed** (`backlog-straightforward`, 2026-11-25): `HoverLabel.tsx` `localHover` now orders `[token(), unit(), marker(), handle()]` so hovered Rift troopers beat static markers like the rift spawner underneath them while hero tokens still win (`web/test/hover-label.test.ts`).
- **Timelines parsed before 03fda8c lack the bit**, so their rift troopers draw as ordinary ones
  until the match is re-parsed. No action unless someone asks.

## Tooltips: follow-ups (2026-11-11, from tooltips)

Shipped on branch `tooltips` (spec §6b "Tooltips", "Hero panel"; plan 2026-11-10-game-tooltips).
- **Stat panels' other stats**: the weapon card (gun name, "Medium Range / Heavy Hitter", DPS,
  falloff) and the panels' fire rate, ammo, reload, bullet velocity, regen, move speed, stamina,
  CDR, lifesteal and the Spirit Power Impact rows need calculator rules (and hero weapon data
  from `heroes.vdata` `m_mapStartingStats` / weapon info). The panels show only the five stats
  mapcro calculates.
- **Tier cards' ability-point cost**: hard-coded 1 / 2 / 5 (operator, 2026-11-11); if the game's
  own source turns up, read it instead (and see "To verify in the running game").
- **Pin a tooltip open**: not now (operator, 2026-11-11).
- **Live values in the tooltip**: the remaining cooldown and charges at t are on the icon only;
  the game's tooltip shows the static value.
- ~~**Hero panel for followers**~~: shared with #37 (branch `panels`).
- **Spirit-scaled values on items**: only abilities' cards take the calculated spirit power with
  "≈"; items' scaled properties show the base value.

## Stream the replay parse: browser, app, worker (2026-11-11, from parser-memory)

The follow-up to [parser-memory](research/parser-memory.md), and the step that makes "Parse
replays in the browser" possible on phones. Steps 1–4 are done on branch `stream-parse`
(parser-memory §5): the timeline of 129738985 is the same bytes from `.dem`, `.zst`, `.bz2` and
a wasm32 build; a job's VmHWM fell from ~540 to 37–40 MB and a download writes 1.9 MB, not 506.

1. ~~Vendor pbdems2 0.4.1 and boon 0.19 with `[patch.crates-io]` and a reader-based forward
   pass.~~ Done (`crates/vendor/VENDORED.md`, TD-29). Not checked on an old-map or a Brawl demo
   (only 129738985 may be opened here): their refusals come from the header and `derive`, which
   the stream doesn't change, but run `local_replay` with `MAPCRO_OLD_REPLAY` and
   `MAPCRO_BRAWL_REPLAY` once where those demos are allowed.
2. ~~Use it in the worker and the app instead of `from_file`.~~ Done: `parse::observe` streams,
   so the desktop app's parse (`worker::job`) does too. The preview still maps (TD-30).
3. ~~Feed `worker::expand`'s decoder straight into the parse.~~ Done (`demo_reader`).
4. ~~Split a `worker` feature off `parse` (TD-25) and ship the browser Web Worker entry.~~ Done
   (`browser-wasm-parser`, 2026-11-29; [parser-memory](research/parser-memory.md) §7): `crates/replay-wasm`
   + `web/src/player/{wasmWorker.ts,wasmParse.ts}` stream `.dem` files in 1 MiB `FileReaderSync`
   slices (`859.5 KiB` raw / `323.3 KiB` gzipped lazy `.wasm`, 0 B on initial load), parsing
   `129738985.dem` in 7.27–7.79 s at 25.13 MiB peak WASM memory with byte-identical timeline output
   (508.2 KiB gzipped upload via `POST /api/boards/{board}/replays/{id}/timeline`).
5. Then decide the worker's `memoryMax`: 384M a job is far above the ~33–37 MB peak, and with no
   mapped file there are no file pages left for the cap to reclaim, so the cap is now about
   anonymous memory alone. Read `stats series parse_peak_anon_bytes` and `zstd_window_bytes`
   after the first fetches (`window_log_max(27)` allows up to 128 MiB). `LimitFSIZE` (1100 MiB,
   for the expanded demo) could drop to a few MiB: the worker only writes timelines now.

Cheaper wins that don't need the reader, in order: slimmer per-second `Obs` (~14 → ~6 MB: the
name once, objectives as changes, narrower types), and trackers that walk only changed entities
(TD-8: ~40% of parse time, the main cost on a phone).

## A macOS desktop app (2026-11-11, operator: only if users ask)

Parked. Deadlock has no macOS client, so the app's job (the local replays folder, previews, local
parse) has nothing to work on; Mac users get the full site in Safari/Chrome (the WebKit e2e pass
covers Safari's engine). If users ask: GitHub's macOS runners can build a `.dmg` and run unit tests
without a Mac, but `tauri-driver` doesn't support WKWebView (no smoke test), and unsigned apps are
blocked by Gatekeeper ("damaged" on Apple silicon), so a usable build needs the Apple Developer
Program ($99/yr) and notarization per release, plus a real Mac for the first check. Niche case:
CrossOver/Whisky players have replays inside the Wine bottle; the app could look there.
Research: docs/research/desktop-app.md.

## Follow a hero's token with the camera (2026-11-11, feedback #16; operator: after the tooltips)

Keep the map centred on a chosen hero while zooming freely: start from a double-click on the
hero's top-bar portrait or minimap token, or a hotkey over a hovered token/portrait; stop on pan
or Escape. Needs a camera model (the map doesn't pan to follow today) and a decision on how it
interacts with presenter follow (followers' cameras already mirror the presenter's).

## Demo previews: the rest (2026-11-11, from demo-preview)

The app reads each card's preview from the demo (spec §6a "Read from the demo first";
docs/research/demo-preview.md). Left over:

- **Drop the server preview?** The app falls back to `GET /api/matches/{id}/preview` only when its
  own read fails (a broken file, an older app). Once every app in the field has `replay_preview`,
  the route serves no one: retire it with its cache (TD-17), or keep it for a browser picker.
- **Old maps on cards:** a pre-6712 demo previews fine (6683 and 6701 read), but picking it fails
  as `old_map`. The card could say "Older map" from `build` before the pick.
- **The match's time on a card** (operator, 2026-11-11: "Played 2 d ago", not the file's time):
  the demo has no wall-clock start (research demo-preview, `start_time`), so a card read locally
  shows the file's time ("Downloaded" on hover). Options: ask the server for the time only where
  it's free (a cached summary), or estimate it from the match id (ids rise over time, a fit
  from known pairs). Needs the operator's call.
- **A Windows cold-cache timing**: measured on Linux only (0.05–0.56 s, page cache warm or not on a
  shared box). A first listing of ten 500 MB demos on a spinning disk is ~100–200 MB of reads.
- **Previews ahead of view:** cards read one at a time as they scroll in; the next page's could be
  read while the picker is idle.

## Follow: what a follower still doesn't share (2026-11-11, from follow-sync)

Following carries the map layers, Vision, the open panels (death recaps, builds and the popover
open in the inspected one) and the events list's filters and search (spec §8; the view-state
registry, branch `view-state`). Held:
- **The events list's scroll** (following Now or not), and **it doesn't scroll to a recap the
  presenter opens**: it opens in place, so an older death's recap may open out of view.
- **The hero panel opened from a token on the map** (HeroCard, tooltips #9): this browser's;
  ledger `unshared`. Small: a `Slot` key in the `panels` group, if the operator wants it.
- **The teleporter pair's line** (below, "A follower doesn't see the presenter's teleporter pair").
- **Sidebar tab (Events or Notes), the Layers popover being open, and the side panels on the
  phone:** layout, each person's own (operator 2026-11-11).

## A server restart ends every follow, and a follower may see "Conflict" after it (2026-11-11, view-state): resolved

Resolved 2026-11-11 (branch `restart-follow`). The follow: presence carries a random per-page
`seat`, and a follower finds its presenter by it after a reconnect, its own or theirs (spec §8
"A follow survives a reconnect"); the follow matrix's restart rows now say `follows`. The
Conflict was not the restart: a second editor joining a board in Player started from the
room's reused snapshot (behind the log), made Player's live layer again before its catch-up,
and was refused `IdTaken` (the layer's ids are derived). Every such joiner saw it. Ready now
carries `head`, the live layer waits for a current copy, and an `ensure` that loses the race
isn't reported (spec §5).


Found pinning follow behaviour (`web/e2e/follow-matrix.spec.ts`, the restart scenario): after the
server restarts, everyone reconnects with a new peer id, so a follower's `following` points at
nobody and it is told the presenter left (its own layers and Vision come back). Following again
is one click. Separately, the follower that joined just before the restart showed "Conflict ×"
in its save status afterwards (a `rejected: "IdTaken"`), though it made no edit of its own; not
investigated. Both are pinned as they are (`reconnect: "drops"`); a deploy restarts the server,
so coaching sessions lose their follows at each deploy.

## Previews of matches cached before acf63c3 have no winner (2026-11-11, lead, prod check)

## Previews of matches cached before acf63c3 have no winner (2026-11-11, lead, prod check): resolved

Resolved 2026-11-11 (branch `server-debt`, 6064363): the summary cache is stamped `summary_format`; an unstamped one without a winner is derived again from one metadata read, once a process, and a card with `winner: null` is made again from the summary (spec §6a, Previews).

`GET /api/matches/129738985/preview` on prod answers `"winner": null`: the summary was cached
before the summary kept the winner, and the preview is derived from that cache. Kills and souls
are there. Either re-derive the summary when a cached one lacks `winner` (one metadata read, the
same rate-limited path), or stamp the summary cache with a version like the timeline's `format`.

## To verify in the running game (2026-11-10, operator: "keep track of what needs to be verified")

The operator may later let an agent look at the running game. Until then, one list, in one place,
of claims only the game (or its client) can settle. Add to it; strike items once checked.

- **Stat calculator** (shipped on branch `stat-calc-prod`, docs/research/stat-calc-spike.md "Open questions"):
  - The Spirit panel rounds rather than ceils: a sandbox value with a fractional part near .3–.5.
  - Bullet and Spirit Resilience count toward resist (their property has no modifier binding).
  - Battle Vest's resist under and over 65% health.
  - The 22:30 Tab-scoreboard reference: if its match id or replay is known, it is resist ground
    truth for 12 builds.
- **Replays folder** (spec §6b; docs/research/desktop-app.md):
  - Whether watching a match in the client writes `<match id>.dem` without a separate download,
    and whether it is written in place (a partial file while downloading; the 5 s wait is a guess).
  - On Windows: the default folder path and that `steamlocate` finds it.
  - In real Chrome with a second Steam library: the folder picker, "Allow on every visit", and the
    blocklist refusal on the default folder.
- **Tab scoreboard investment bars:** how the game fills them (the scoreboard's HUD source isn't
  in the pack). The 22:30 reference shows partial fills at 16–24k net worth, which fits filling
  along the investment ladder's breakpoints; confirm with a hero near and past a breakpoint.
  Implemented rule (spec §6b "Calculated stats"): each ladder row takes its `flPercentOnGraph`
  share and fills linearly from the row below; full only at 28.8K. Also check what counts as
  spent: we count each owned item's tier price (not sold items, not components used up by an
  upgrade, not what was paid after an upgrade discount).
- **Ability tier costs:** the tooltip's tier cards show 1 / 2 / 5 ability points, hard-coded
  (`web/src/match/tooltips.ts` `TIER_COSTS`, from `item-djinns-mark.png`; no file holds them).
  Check after a patch that touches ability upgrades that the game still shows these.
- **Stacks held** (feedback #38, branch `harrow-stacks`): where the HUD's own ability and item
  buttons draw a stack count, if they do (Player puts it at the top right, in the tooltip bonus
  green); that "Current Bonus:" on an ability is its stack count; what Siphon Bullets' and Spirit
  Snatch's counts (health, spirit) read as in the game.
- **HUD:** the kill-streak threshold that switches the souls tab to the mint `.KillStreak` style,
  and when the gloat card portrait appears (backlog "Kill-streak mint souls tab").

## Client-parsed timelines: follow-ups (2026-11-10, from client-timeline)

`POST …/timeline` (spec §6a, "Timelines parsed on the user's machine"):
- ~~Player's source line says "Replay: uploaded" for a client timeline; the status carries
  `client: true` (and the timeline `source: "client"`) for a "parsed on your machine" label.~~ **Done (`1dd5e446`, 2026-11-30, `ux-trial-carbon-2`):** Player now renders `"Replay: parsed on your machine"` when `status.client` / `timeline.source === "client"`.
- ~~`matches_opened{path}` counts a client timeline as `uploaded`, and `just stats funnel --path`
  has no `client`; `replay_jobs{source=client}` is the only place it shows apart.~~ **Done (`f36bfabf`, 2026-11-30, Wave 5A):** `matches_opened{path="client"}` and `just stats funnel --path client` now track client-parsed opens distinctly.
- ~~A board's stale client timeline is marked `stale` like an upload's, so Player offers "Upload
  replay file"; for a desktop user, re-parsing locally would be the better offer.~~ **Done (`desktop-reparse` + `1dd5e446`, 2026-11-30, `ux-trial-carbon-2`):** desktop users get local re-parse (with pre-parse format check, `TD-48`), and browser users get 1-click WASM re-parse (`match-client-stale`) directly in Player.
- zstd bodies aren't accepted (gzip only); add one if the wasm parse prefers it.

## Label sweep (2026-11-10, from stat-calc-prod; spec §4b): resolved

Resolved 2026-11-11 (branch `web-polish`): the top bar's Rejuvenator ("Hidden King Rejuvenator";
aria "…, 2 revives"), portrait ("Abrams build"), vision mark ("Not seen"), focus button ("Inspect
Abrams"), respawn and health aria ("Amber 1 respawn, 12 s"), the transport's and Map layers'
explanatory hovers (dropped where they repeated the label), the Vision and Last seen hovers, the
build order rows, the replays-folder and landing hovers, "Play from here", the skull's recap and
the board top bar's aria-labels. `web/test/labels.test.ts` fails on any literal `title` or
`aria-label` in `web/src` over four words (a key hint in parentheses and a value after a comma
don't count) or written as a sentence. Left on purpose: the map markers' timer hovers ("Respawns
in 1:20 · …", spec §6b) and the tier chip's hint (it explains what the summary lacks; spec §6b
"tap or hover the summary"), which the operator may want shortened.

## Calculated stats: follow-ups (2026-11-10, from stat-calc-prod)

- **A quiet "≈" on calculated values** (spec §4b rule 5): approved and shipped (topbar.css).
- **Stat panels** (the tooltips plan's part 2): shipped with the ladder and the five calculated
  stats (branch `tooltips`); the other panel stats are in "Tooltips: follow-ups".
- **Stacking items** (Berserker, Cultist Sacrifice, Escalating Resilience …) from `effects`
  stack counts, and Spirit Snatch's stolen values from the stat viewer: later rules, the spike's
  largest remaining misses.
- **Refresh the pack's tables after each patch**: `just stat-data <dir>`, re-extract with
  `--stat-data`, then `just stat-check` on one fresh match's metadata (one free deadlock-api read).
- **Pickups in the metadata timeline**: the API tier has `power_up_buffs`; `matches.rs` doesn't
  pass them on, so API-tier timelines have no `level`/`pickups` and show "—".

## Windows app: follow-ups (2026-11-10, desktop-app)

These were left out of the first cut of `desktop/` (desktop/README.md), and are ordered by how
much they matter.
- **First Windows run.** Nothing has been built or run on Windows yet. The `desktop.yml` CI
  job is the first build. Then check by hand:
  - WebView2 renders Player as Chromium does;
  - the registry lookup works;
  - the replay picker: the folder is found, a download in progress is left out until it settles
    (whether the game writes the `.dem` in place or renames it in; the 5 s is a guess), and
    Change folder's chooser opens over the window and is kept across runs;
  - the passive update path works end to end;
  - links off the site (desktop/README.md, Links off the site; feedback #23), installer and
    portable: the feedback form's "See this issue in GitHub" (`target="_blank"`) and a landing
    or help page link open in the default browser, the app's window stays put and no second
    window opens. The smoke test checks `window.open` and plain links on Linux (a stand-in
    `xdg-open`), but a `target="_blank"` click there raises no new-window request, so the
    link the bug was about is checked only here. A real Linux desktop: does a `target="_blank"`
    link open anything at all (it didn't under WebKitWebDriver)?
- **Picker follow-ups (2026-11-10, replay-picker).** Held out of the first cut:
  - **Back to Steam's folder.** After Change folder there's no "use the default" action: the
    chosen folder wins while it exists (choose Steam's folder again, or delete
    `replays-folder.txt` in the app's config folder).
  - **The browser's linked folder in the picker** (Chromium, second Steam libraries): the seam
    is there (`ReplaySource`); the operator kept browsers unchanged for now.
  - **A file still downloading** isn't listed; a "Downloading" card could show it instead.
- **Memory cap for the parse child.** A Windows Job object (`JOB_OBJECT_LIMIT_PROCESS_MEMORY`)
  would be like the worker's 384M cgroup. Today the child has only a time limit and runs at low
  priority.
- **Big fallback reads.** `replay_read` hands the page the whole `.dem` over IPC (up to 1 GiB
  in memory). It matters only while the server lacks the timeline route; drop it once that's
  deployed everywhere.
- **Authenticode signing**, when SmartScreen warnings cost users (research §1: Azure Artifact
  Signing ~$10/month, US/Canada individuals).
- **Linux build:** built (branch `linux-desktop`: `just e2e-webkit`, `.#mapcro-desktop`, the
  AppImage and .deb in `desktop.yml`, the WebDriver smoke test). Left:
  - **First Linux run on a real desktop** (only Xvfb so far): GNOME and KDE, the folder chooser,
    a real Steam install, Wayland and X11, an NVIDIA machine (does the DMA-BUF blank window
    happen, and does `WEBKIT_DISABLE_DMABUF_RENDERER=1` fix it).
  - **NVIDIA workaround in the AppImage/.deb.** Only the nix wrapper sets it. In the app it is
    `std::env::set_var` before the webview, which is `unsafe` under edition 2024 and the crate
    forbids `unsafe`; a launcher script in the bundle is the other way. Decide after the real run.
  - **WebKit frame cost.** Headless WebKit drew a scene flip at ~10 fps (Chromium ~30), so the
    heroes-live glide spec is fixme on WebKit. Measure Player at 8× in the real app before calling
    it slow.
  - **WebKit in CI.** `just e2e-webkit` is opt-in and local; the main CI runs no e2e at all.
- **Portable build (2026-11-11, deep-links; desktop/README.md, Installer or portable).** Left:
  - **First tagged release:** the release job's portable step (`cargo tauri build --no-bundle
    --features portable`, `gh release upload` into the draft) has not run yet; check the draft
    has `mapcro_<v>_x64-portable.zip`, `mapcro_x64-portable.zip` and `mapcro_x64-setup.exe`.
  - **By hand on Windows:** unzip and run; a board's Open in app reaches it; Update available
    shows against an older copy and opens the release page in the browser.
  - **A moved or deleted portable copy** leaves `HKCU\Software\Classes\mapcro` pointing at it
    until another copy or the installer runs.
- **Board links (2026-11-11, deep-links; desktop/README.md, Deep links).** Built: `mapcro://`
  registration, the hand-off to the running app, Open in app, Open link and Ctrl+L. Left:
  - **Check on Windows by hand:** a browser's "Open in app" asks to open mapcro and the app
    opens the board, cold and running; the NSIS uninstaller removes `HKCU\Software\Classes\mapcro`.
  - **Check on a real Linux desktop:** clicking a `mapcro://` link in Firefox and Chrome with
    the .deb installed, and with an AppImage (its self-registration writes a desktop file in
    `~/.local/share/applications` on every start).
  - **Open in app on Linux browsers** is on (2026-11-11, app-link) with the Linux download link
    (the AppImage only: the site links only self-updating builds); the real-desktop check above
    covers it.
  - **Open in app when the app isn't installed** does nothing visible (the browser drops an
    unknown scheme); a quiet "Get the app" sits beside it (operator, 2026-11-11). Detecting
    the missing handler (blur/visibility timing) isn't done.

## The salts backoff holds back free reads (2026-11-10, from salts-docs): resolved

Resolved 2026-11-11 (branch `server-debt`, aaf90b1; TD-9): the free read goes first and a 429 holds back only the Steam-capable read of a no-row match; the 400 is `no_replay`; a match before the ~2 h salts pass is held until it (spec §6a, Remembered failures and Pacing).

deadlock-api answers a stored salts row before its rate limiter, so only a lookup of a match with
no row spends its 3/h Steam budget (docs/research/deadlock-api-salts.md "When the backend asks the
GC"). Our handling is broader than that, in `crates/server/src/replays.rs`; logged, not changed:

- A 429 sets one backoff for every fetch (`back_off`, `limited`), though reads of matches it
  holds would still succeed for free. A per-match "no row, limited" mark would let those through.
- The free 400 "won't be fetched, as it has metadata already" falls into `upstream_down` and the
  6 h negative cache. It means Steam won't be asked for this match: `no_replay` says it better.
- A row without `replay_salt` is `no_replay` for 6 h (`NEGATIVE_FOR`), but the share with a salt
  grows from about 10% at 1 h to 42% at 2 h (salts "Results"), so a match opened at 30 min isn't
  tried on open again until well after its salt likely arrived. Fetch replay still goes past it.

## Replays folder: follow-ups (2026-11-10, replay-watch)

The linked replays folder (spec §6b) works only for a second Steam library (Chromium's blocklist).
- A desktop bridge for default installs would plug in as another `ReplaySource`
  (`web/src/player/folder.ts`).
- Check in a real Chrome with a real second library: the picker, the "Allow on every visit"
  prompt, and whether the game writes a partial `.dem` while downloading (the 5 s wait is a
  guess).
- The landing page has no folder offer; Player's "Recent replays" covers a board with no match.

## Build the data retention policy, raise caps, cheap storage (2026-11-10, operator: when the limits call for it)

The policy is agreed (architecture-design.md §9a): idle boards expire at 180 days, replay
timelines and metadata 90 days after last opened, journald 30 days, a privacy note. Build it, and
work out cheap bulk storage (e.g. object storage for timelines and board snapshots) so the caps
can rise, when the prod watcher opens a `plan:<limit>` alert (60% of a cap, or the cap within 30
days at the 7-day trend). Gaps found while wiring that alert:
- ~~`stats limits` shows no cap for the replay cache (deploy.md says 1 GiB) or the match cache, so
  neither can alert. Report their caps.~~ **Done (`bfe59496`, 2026-11-29):** `mapcro_cache_max_bytes{cache=replays|matches}` + `MATCH_MAX_CACHE_BYTES` (default 512 MiB) oldest-first trimming (`TD-17`) and `stats limits` caps are wired so `prod-watch` alerts on both caches.
- ~~`memory, server` peaked at 268.2 MB of its 268.4 MB cap in the 7 days to 2026-11-11, with no
  OOM kill (likely reclaimable page cache counted in the cgroup). Confirm what it was before
  raising the limit.~~ **Confirmed (2026-11-25):** 100% reclaimable page cache (`anon` 26.2 MB peak, 0 OOM kills), and rebase fan-out is now bounded (`TD-4`, `bfe59496`).

## Sessions: several boards as game tabs (2026-11-10, operator; redirected 2026-11-11)

A multi-game review (series, scrim block) under one URL, with a strip of game tabs. The first
sketch put several games on one board (`/home/intendednull/concierge/artifacts/mapcro-multi-replay/index.html`).
**Operator, 2026-11-11:** don't. Use a **session** instead: a shareable view that links several
existing boards as tabs. Each tab is a full, normal board with its own room, scenes, notes,
Player and presence. A switch loads that board's whole state, so nothing leaks across games.
Removing a tab un-links the board, and undo re-links it. Existing boards can be added. Notes
are per board. No hard limit on tabs.
- **Spec: [docs/specs/sessions.md](specs/sessions.md)** (draft): the session document on the
  sync engine, grants (a session never gives more than its adder had, capped at edit), the
  isolation rules, follow across tabs, a phased build plan, and 11 open questions for the
  operator.
- Later: cross-game build comparison, series scoreline.
- **Phase 2, rotating a board's owner token** (2026-11-12, sessions phase 1 security review):
  rotation doesn't cut grants or links the old owner minted (sessions §3.7). When the owner
  rotates because the token leaked, the rotate UI should offer to review or revoke what was
  minted, "Session: …" grants included.

## UX follow-ups from the Argon and Sol passes (2026-11-10, operator approved the first batch)

First batch, one agent after the prototype deploys: (1) per-hero build-order list in the single-hero
dropdown, click a buy to seek; (2) open the death recap from the map skull; (4) souls-leader
highlight on the souls tab (the HUD's mint `#90FFE3`); (5) Save scene keeps drawings visible and
shows "Saved · Switch to scene" (check the Argon bug "Save scene makes live drawings vanish"
first); (9) dialog focus trapping, Escape, focus return (Share, Join, Clone, hero picker).

First batch done 2026-11-10 (branch `ux-batch-1`), except (4):
- (1) Build order: a popover beside Effects in the single-hero dropdown (`player/BuildOrder.tsx`,
  `match/builds.ts` `buildOrder`). It lists each buy, sale and upgrade with the pack's icon and
  time, folds an upgrade's used-up components into its buy, and dims rows after t. A row seeks
  there. Effects and Build order open one at a time.
- (2) With the Move tool, a skull whose death has a recap opens it in a card on the map
  (`player/SkullRecap.tsx`). Skulls follow the vision rules as before, and the card closes when
  the Vision's team didn't see the death (`skulls.ts` `deathShown`).
- (4) Dropped by the lead: the mint is the HUD's kill streak, not a leader. See "Kill-streak
  mint souls tab".
- (5) Saving still shows the new scene with the drawings in it, and a toast now says "Saved
  scene N" with a "Back to replay" action. The Argon bug didn't reproduce on main (below).
- (9) One modal contract for every dialog (`ui/modal.ts`, `ui/ModalScrim.tsx`).
- Also fixed: an effect with an internal name takes its parent ability's or item's name in the
  Effects list (`player/effects.ts`).
Later: (3) "ACTIVE" badge on active items (with the tooltip extraction, plan
`docs/plans/2026-11-10-game-tooltips.md`); (6) "Play with scene plan" (scene drawings over the
live replay); (7) remaining-time sweep on the CC label; (8) a Remove-replay action on the
open-match form; (10) tablet layout: sidebars as drawers below ~1024 px. Reproduce on the
prototype before fixing: the two-tab disconnect loop, Save scene clipped at 1280 px, scene save
ignoring team vision, scene hover preview over portraits, Feedback missing match info from a scene.
The passes' branches (`argon-ux`, `ux-pass-2`) are kept, not merged.

## Kill-streak mint souls tab (HUD .KillStreak) (2026-11-10, from ux-batch-1)

The mint souls tab is the game's kill-streak state, not a networth leader's. In the 6860 pack's
`hud/citadel_hud_top_bar.vcss`, `.KillStreak .SoulsValueContainer{background-color: #90FFE3;}`
and `.KillStreak .SoulsValue{wash-color: offBlack;}` (offBlack `#10130D`, citadel_base_styles);
`hud/hero_badge.vcss` washes the portrait the same mint (`CitadelHudTopBarPlayer.KillStreak
CitadelHeroBadge .HeroImageBackground`), and `.KillStreak #KillStreakContainer` shows the streak
particles and `#kill_hype_KillStreak_count` (citadel_hud_top_bar_player.vxml). The Argon pass
(`concierge/artifacts/mapcro-ux-argon/NOTES.md` §134) called it a "leader highlight", and the
first UX batch asked for a networth-leader rule with `#09221B` text. Neither comes from the
HUD: no rule mentions a leader, and `#09221B` appears nowhere in the pack. The lead dropped
the leader version (2026-11-10).

Still possible: a streak can be derived from the recorded `kills` series and `deaths` (kills
since the last death). What's missing is the game's threshold for the class. No panorama script
in the pack sets it (the top-bar layouts have no `<scripts>`; `CitadelHudTopBarPlayer` is a
native panel, so code sets the class). The extractor would need to look in `panorama/scripts`
and the `kill_hype_*` localisation (citadel_gc / hud english strings). Don't guess the threshold.

The whole streak look (the lead's check, 2026-11-10; backlog only, not built):
- **Gloat card.** heroes.vdata has `m_strIconHeroCardGloat` (`heroes/<name>_card_gloat.psd`) for
  45 of 64 heroes. The extractor takes only `m_strIconHeroCard` and `m_strIconHeroCardCritical`
  (`crates/extract/src/heroes.rs`), so the pack has no gloat card. No vcss references it, so code
  swaps it in. We don't know when.
- **While on a streak** (`CitadelHudTopBarPlayer.KillStreak`, citadel_hud_top_bar.vcss and
  citadel_hud_top_bar_player.vxml): `.HeroImageBackground` turns mint `#90FFE3`; the souls tab
  turns mint with offBlack text; `#KillStreakContainer` shows at 0.25 opacity with the particle
  `particles/ui/ui_topbar_killstreak_stylized.vpcf`.
- **At the trigger** (`.TriggerKillStreak`): the container goes to full opacity and
  `#KillStreakText` plays the 1 s `KillStreakTextIn` animation. It holds the count
  (`#kill_hype_KillStreak_count`, `.KillStreakNum` in `#25FFAF`) and the label
  (`#kill_hype_KillStreak`, localised), or First Blood (`#kill_hype_FirstBlood`, with
  `.IsFirstBlood`).
- **The threshold** is set in code and still unknown. An operator screenshot of a streak would
  confirm it.

## The death recap shows internal ability names (2026-11-10, from ux-batch-1): resolved

Resolved 2026-11-11 (branch `web-polish`): `player/recap.ts` `recapAbility` uses the parent's name, else "Weapon" or "Ability"; never the engine name.


The recap's hit rows (`player/DeathRecap.tsx`) print `record.label` as it is, so a record whose
`label_from` is `"internal"` reads as the engine name. In 129738985, Infernus's death at 6:45
lists "deadpack_primary_weapon_charge" under Deadman Danny. The Effects list now falls back to
the parent ability's or item's name (`player/effects.ts` `effectLabel`). The recap could share
that fallback.

## A death and its recap can be a second apart (2026-11-10, from ux-batch-1): resolved

Resolved 2026-11-11 (branch `web-polish`): `recapOf` takes the latest lethal hit up to 1.5 s before the death's second. Amber 1's recap at 2545 s with no death stays unpaired (a revive in place, or past the parse's end).


`recapOf` (player/recap.ts) pairs a death with the recap whose `ceil(t / 10)` equals the death's
second exactly. In 129738985, Amber 3's death at 521 s has a recap at 520 s, so neither the
events list nor its skull offers that recap. Amber 1 also has a recap at 2545 s with no death in
`deaths`. Pairing within a second, or the extractor writing both from one tick, would fix it.

## Sixteen e2e tests act on controls the prototype moved into disclosures (2026-11-10, from scene-parity): resolved

Resolved 2026-11-10 (branch `proto-e2e-fix`). The sixteen were a sample: 46 specs acted on the
match source's controls (`match-id`, `match-load`, `match-upload`, `mode-sandbox`…), the Map
layers toggles or the scene note while the prototype keeps them closed. `revealControls`
(e2e/helpers.ts) now knows each control's place (source disclosure, Map layers, Scene Notes tab),
throws for one it doesn't, and every spec reveals before it acts; each disclosure closes on a
press outside it, so a reveal goes before each use. player-visible's top-bar test and pack's
"terrain, markers and portraits" failed on the base for the same cause (`match-id`,
`crates-toggle` hidden), not another; both pass 4 of 4 repeated.

The specs also follow the prototype's deliberate changes (journal 2026-11-10-prototype-controls):
saving a replay scene shows it (a second save goes Back first), no scene is current in the tree
while watching, the heals toggle is "Healing pickups", the play title is static, and a format-7
timeline's death recap shows in the events list (player-format7 allows exactly that line).

App fixes the run turned up: the phone had lost the tier chip (moved to the desktop header only;
now in the phone header too, its role chip ellipsised so the page doesn't overflow); the source
popover opened under the replay prompt's map scrim, so Scenes, Load and Upload couldn't be
pressed while the prompt was up (now above it); the layer toggles' ○/✓ marks were read into
their accessible names (CSS alt text drops them).

Left for the operator: the phone's source summary clips "Match <id>" at its left edge; with no
match loaded an editor's Player shows a closed "Match source" rather than the id field, and the
Scenes button lives inside that disclosure.

## Scenes' stage head repeats what the bar and the list show (2026-11-10, from scene-parity)

In Scenes the stage head ("Scene 2 of 2 · 5:00 Match moment", Board.tsx `.stage-head`) sits above
the top bar, so the bar and map sit ~28 px lower than in replay, the one layout difference left
between the modes. Its clock editor repeats the bar's (`tb-clock`), its name editor the scene
list's, and the player bar's scene row says "Scene “…” · 5:00" again. Dropping it (or folding the
name editor into the scene row) would finish the parity, but `scene-name` / `scene-clock` are
used by six e2e specs (scenes, scene-names, scene-tree, topbar, phone, player-review) and the
phone layout. Needs the operator's call on where a scene's name is edited.

## The scene's Rename… editor opens empty for a match's name (2026-11-10, from scene-parity)

With no typed name, the slot's name editor opens empty: `InlineEdit` gives its input no
placeholder, so the match's name ("Coach") is not shown while typing. A `placeholder` on the input
would help here, but it changes every inline editor (scene names would show "Scene 2").

## Fill the in-game scoreboard's missing values (2026-11-10, operator)

The topbar UX worktree now follows the operator's in-game scoreboard reference. Keep the
remaining data work separate from visual refinement; unavailable values display as “—”.

- **Hero level over time.** The timeline's ability levels are unlock/upgrade tiers, not hero
  level. Capture the real level changes for the portrait's circular level badge.
- **Kills and assists over time.** Deaths are already recorded. Death-event killer attribution
  is optional and the current sample lacks it, so it cannot produce exact kill totals or the
  center team-kill counters. Capture authoritative killer and assist credit; damage recaps are
  not assist credit. Preserve a distinction between a true zero and unavailable data.
- **Maximum HP and bullet/spirit resistance over time.** Current health is only a percentage.
  Capture the actual scoreboard values, including changes due to items, upgrades and effects;
  do not reverse-engineer them from health percentage or today's shop stats.
- **Weapon / Spirit / Vitality bar progression.** Verify and capture the game's category
  progression/tier values. The current UI labels its bars as equipped-item value at current
  catalog prices; that is not verified as the game's progression formula.
- **Active-item designation.** The reference marks active items. Add authoritative item metadata
  to the pack; absence of a recorded cast does not establish that an item is passive.

**Update (2026-11-10, prototype-data; implementation authorized separately by operator):**
Format 8 now records actual controller hero level, player kills, assists, and pawn maximum HP
at 1 Hz as optional sparse changes with explicit unknown gaps. Standard replay 129738985
verified all 12 players: levels 1–45, maximum HP 690–4560, final totals 74 kills / 134 assists;
74 kills match 74 deaths. The API-summary tier remains unavailable. See
[scoreboard-values.md](research/scoreboard-values.md) for exact sources and cache policy.
Resistance totals, category progression and active-item designation remain open; no inferred
values were added. The bounded controller/pawn field census found no direct named resistance
or category progression values. A matching-build authoritative HUD/formula audit is still
needed, including temporary effects; modifier contributions alone do not establish totals.

**Update (2026-11-10, proto-resist):** No recorded source exists for bullet or spirit resistance.
Across replay 129738985's 929 networked classes, the only resist field is an item counter. The
controller's stat viewer holds just permanent statue pickups and Spirit Snatch stacks; item armor
and hero base values never appear there. Neither the modifier table nor any user message
carries a resist value. The HUD calculates resistance from modifiers and vdata. That calculation
needs a build-matched catalog (6839 for this replay; we hold 6860) and operator sign-off, because
it would be a calculated value, not a recorded one. The UI stays "—". Details in
[scoreboard-values.md](research/scoreboard-values.md#bullet-and-spirit-resistance-no-recorded-source-2026-11-10-proto-resist).

Audit the demo/controller properties and metadata payload before choosing sources. Keep times,
units, missing-data behavior and replay/API-summary coverage explicit. Any persisted timeline
addition needs the format/cache-upgrade policy, focused boundary tests, and verification on
standard 6v6 replay 129738985. No extraction implementation is authorized by this backlog entry.

## Bugs the Argon UX pass reported, unverified (2026-11-10, from argon-ux)

Gemini 4 Argon reported these while exploring prod for its design pass
(`concierge/artifacts/mapcro-ux-argon/NOTES.md` §5). None has been reproduced yet. Check each one
before fixing it.
1. **Two tabs in one browser evict each other.** Both tabs load the same `client` id from
   IndexedDB, and each reconnect kicks the other off, so they loop Offline ↔ Saved. Check whether
   this is real: the tabs may share the id by design.
2. **Save scene in Player makes the live drawings vanish.** `onSaved` moves the live scene's
   records into the new scene, and `setScene` marks it active in the tree, but the stage stays in
   Player and shows the now-empty live scene (`Board.tsx` `onSaved`, `Player.tsx` `saveOne`).
   *Not reproduced on main (2026-11-10, ux-batch-1).* `onSaved` is `pickScene`, which leaves
   Player for the new scene, so the moved drawing shows there. player-handoff's
   `boardWithScene` asserts it. A "Saved scene N · Back to replay" toast now says what happened.
3. **At 1280×800 with both sidebars open, Save scene is clipped** (`.pl-tail` doesn't wrap and
   `.stage` hides the overflow), and Redo wraps onto a row of its own. The UX pass proposes moving
   the map toggles to a Layers control, which would fix this.
4. **Names disappear in a scene saved from the match.** This may be stale: a3a35b5 made scenes take
   the match's names. Also, there is no Names toggle in a scene.
5. **A scene saved under a team Vision shows every hero.** `matchSceneOps` (`match/save.ts`) sets
   `visible: true` for all of them, so unseen enemies appear in the scene.
6. **The scene-row hover thumbnail covers the first two portraits** in the top bar
   (`SceneThumb`).
7. **The dialogs don't hold focus.** This is the same as "The other dialogs don't hold the focus",
   below. *Resolved 2026-11-10 (ux-batch-1).*
8. ~~**Feedback offers no match while you're viewing a scene saved from a match.**~~
   *Resolved (`backlog-straightforward-3`, 2026-11-25):* `feedbackMatchOf` reads the viewed scene's `source` (`{ match_id, t, tier }`) when `!player`, offering its match details for saved match scenes and omitting them on blank sandbox scenes (`web/test/feedback.test.ts`, `web/e2e/feedback.spec.ts`).

## Own stacks: the rest (2026-11-11, from harrow-stacks, feedback #38)

Format 10's `stacks` covers every stack a hero holds on its own ability or item through a
self-applied modifier (docs/research/README.md "Own stacks"). Seen and shown on 129738985: Nurse
Harrow's Leech Therapy, Celeste's Radiant Daggers, Rat King's Royal Pestments, and the items
Berserker, Spellslinger, Escalating Resilience, Siphon Bullets, Spirit Snatch, Glass Cannon,
Mystic Regeneration, Split Shot. Left:

- **Unverified on a replay** (the vdata gives them stack, per-kill or collected properties, but
  129738985 has no such stack): Grey Talon's Guided Owl, Vindicta's Assassinate, Warden's Last
  Stand and Mina's Rake (per-kill bonuses), Mina's Nox Nostra (`BonusBatsCurrent_label`), Violet's
  Still Life ("Sketches Collected:") and Living Ink, Silver's Slam Fire and Lycan Curse, Paradox's
  Kinetic Carbine, Calico's Ava, Solomon's Develop Queen, Apollo's Flawless Advance, Baba's
  Threadsap and Feed The Birds, Lash's Death Slam lock-on, Mirage's Fire Scarabs. If one keeps its
  count anywhere but a self-applied modifier (an ability field, the stat viewer), it won't show.
  Check with `examples/stack_probe.rs` on a replay where each is played.
- **Stacks on targets** are `effects` rows with the most an application reached, not the count at
  t (TD-47): Haze's Fixation and Sleep Dagger, Mirage's Djinn's Mark, Deadman Danny's Jettison
  Fuel and Strix Salvo, Rat King's Rat Swarm and Scrap Grenade, Lady Geist's Malice, Vyper's
  Screwjab Dagger, Graves' Jar of Dead and Borrowed Decree, Shiv's Serrated Knives, Paradox's
  Pulse Grenade, Pocket's Barrage, and items (Escalating Exposure, Crushing Fists, Siphon Bullets'
  health loss). Hidden target stacks (Rat Swarm's `ratking_nibble_enemy_linger`, Card Trick's
  `diamond_card_debuff`, Spirit Snatch's debuff) aren't kept at all.
- **Harrow's Healing Needles and Lurking Terrors** scale with leeches
  (`ChargePercentPerSecondPerLeech`, `FearDurationPerLeechStack`); their tooltips could show the
  leech count's effect. Not built.

## Three modifiers on heroes have no name in the pack (2026-11-10, from pack-abilities)

The names table resolves 476 of the 479 modifiers seen on heroes in 129738985, and 707 of the
711 on any entity. Six engine modifiers that no vdata defines are listed by name in
`abilities::ENGINE_MODIFIERS`, among them `modifier_citadel_tossup` and `modifier_player_pinged`.
The other 3 are engine modifiers too, and we don't know their names: tokens 2332482372,
2693099904 and 3959802243 (on any entity, 2072993276 as well). Hashing a candidate name list
against those tokens would find them; boon-data's catalog has them from `client_strings.txt`.
A patch that adds an engine modifier needs the list extended by hand.

## Icons the pack leaves out (2026-11-10, from pack-abilities)

The pack carries icons for items still in the shop, playable heroes' four signature abilities and
modifiers with a HUD icon (spec §12). It leaves out:
- disabled items (74 with an image);
- unreleased heroes' abilities;
- weapon, melee and innate abilities;
- NPC abilities;
- HUD images outside the allow-list's four folders (one is `hud/crosshair/…`).

A replay from an older patch that has a since-disabled item shows it without an icon. Widening
`abilities::wants_icon` is a one-line change; it adds about 1 MB.

## Fallback labels keep their underscores (2026-11-10, from pack-abilities)

A record with no localised name gets its internal name with the prefix stripped
(`label_from: internal`, for example `citadel_knockdown`), as abilities-and-items.md §3 says.
821 of the 2,061 modifiers end up there. Whether the UI shows those at all, or turns `_` into
spaces, waits on the build-card UX.

## Clippy fails on engine and server under rust 1.99 (2026-11-10, from pack-abilities): resolved

Resolved 2026-11-11 (branch `server-debt`, 749182e; TD-1): the workspace is clippy-clean and `just clippy` gates it in `just check` and CI.

`cargo clippy --workspace --all-targets -- -D warnings` (nix dev shell, rust 1.99.1) stops before
it reaches most crates:
- `large_enum_variant` on `WireIn` (crates/engine/src/wire.rs:32) and on `RoomCmd`
  (crates/server/src/room.rs:48);
- `unwrap_used` in wire.rs's tests (lines 377–385);
- the replay and packs.rs entries below.

All of these are on main 38d8a5a, untouched by pack-abilities. `mapcro-extract` is clippy-clean.
`cargo fmt --check` also reports about 1,500 diffs on main, so the gate's fmt step can't pass as
written either.

## The dev-warnings e2e picks Vite's port the old way (2026-11-09, from web-test-ports): resolved

Resolved (`backlog-straightforward`, 2026-11-25; TD-7): `web/e2e/solid-dev-warnings.spec.ts` passes `--strictPort`, detects early Vite exit, and retries up to 5 free ports cleanly.

## Check the API's item ids against a demo (2026-11-09, from match-data-v7)

Format 7 reads the metadata's `items[]` into `items` and `abilities` (spec §6a) on the guess that
`item_id` is the demo's CUtlStringToken and that an entry carrying `upgrade_info` is an ability.
No untrimmed metadata payload is cached locally and the fixture is trimmed, so neither is
checked. One untrimmed response for a match we have the demo of (129738985) settles both; a
wrong guess means re-fetching the summary-tier matches cached since.

## The modifier token lists go stale with patches (2026-11-09, from match-data-v7)

`crates/replay/src/modifiers.rs` (the icon-shown modifiers and the CC modifiers) is generated from
boon-data's catalog for client 6860 by `tools/modifier-tokens/gen.py`. A modifier a later patch
adds isn't stored as an effect, and it can't be recovered without a re-parse. Regenerate per
patch, or have the worker read the list from the pack once the extractor reads
`modifiers.vdata` and `abilities.vdata` (the names-and-icons task).

**Update (2026-11-10, pack-abilities):** the pack's names table now has what gen.py reads from
boon-data, for 2,067 modifiers: `icon_class` and a HUD icon for `ICON_MODIFIERS`, and the
enabled-state mask's names (`states`) for `CC_MODIFIERS`. gen.py could read `data/abilities.json`
instead. The CC bits still need the state name → index map (boon-data's `modifier_states`), and no
vdata holds it, so the 9 `CC_STATES` would be vendored by name. The generic CC list by hand stays
as it is. Two caveats:
- The pack is only on the operator's machine, so regenerating stays a local step.
- The pack's `icon` is set only where the HUD icon file is under the allow-list. Read
  `icon_class`, and a non-empty `m_strHudIcon` if gen.py needs it exactly, which would mean
  keeping the raw path in the table.

## Format 7 costs 3.4 s of parse time (2026-11-09, from match-data-v7): resolved

Resolved (`82950834`, 2026-11-29; `TD-8`): `entity_index.rs` incremental `LiveEntities` + dirty-gated trackers + slimmed `Obs` cut `129738985.dem` `observe` wall time from `13.67 s` to `5.31–5.49 s` (~58–61% faster) and peak `RssAnon` from `30.5 MB` to `23.3 MB` with byte-identical output (`docs/research/parser-memory.md` §6).

## Casts without a cooldown end, and allies' CC (2026-11-09, from match-data-v7)

On 129738985, 120 of 2227 casts have no `cooldown_end` (the ability entity's cooldown didn't move
within 1.5 s: charge abilities with charges left, or items bought that second). Separately, CC
sources are inferred from enemy applications only, so Viscous's cube on a teammate (8 of 18
cube intervals attributed) has no source. Both are worth a look before cooldowns or CC are shown.

## Under Vision, a death ping marks a death the skull hides (2026-11-09, from death-skull)

Death skulls (spec §6b) follow Vision: in a team's view an enemy's death it didn't see draws no
skull. The event pings stay omniscient by the operator's call ("Vision leaves the rest of Player
omniscient", below), so while playing, that same unseen death still gets its team-coloured ping
ring on the spot, the very cue the skull withholds. Worth asking the operator whether death pings
(and the jump ring) should take the skull's rule (`player/skulls.ts` `deathSeen`) in a team's
view; the events list could stay as it is.

## A malformed feedback `match` gets the generic 400 (2026-11-09, from feedback-match): resolved

Resolved (`backlog-straightforward`, 2026-11-25): `Submit.r#match` (`crates/server/src/feedback.rs`) deserialises as `Option<serde_json::Value>` and validates into `MatchRef`, returning `Invalid::Match` (`"the match details aren't valid"`) for any malformed `match` shape while preserving title/description validation precedence.

## clippy: `unwrap()` in packs.rs (2026-11-09, from feedback-match): resolved

Resolved 2026-11-11 (branch `server-debt`, 749182e; TD-1): the workspace is clippy-clean and `just clippy` gates it in `just check` and CI.

`cargo clippy -p mapcro-server --all-targets` warns `clippy::unwrap_used` at
crates/server/src/packs.rs:188 (`p.0.parse().unwrap()` in `newest_first`). Already on main; an
`expect` with a reason would quiet it.

## Why one tough crate took 300 s to come back (2026-11-09, from heavy-crates)

On 129738985, 231 of 232 tough crate breaks are back 180 s later; `tough_crate:neutral:lane1:18`
(-6033, -3520), broken at 815.9 s, was back at 1115.9 s. The timeline keeps the real back time,
so Player is right; only a break the recording ends inside is assumed back on 180 s. Worth a look
on a second replay: a hero standing on the spot, or a longer timer for some spots.

## Wooden crates and item containers (2026-11-09, from heavy-crates)

Their breaks are as observable as the tough crates' (the entity goes inactive; the subclass
token tells them apart). 591 more icons and about 8 times the Heavy boxes' timeline bytes, so a
toggle of their own at least. Not asked for; the audit's candidates list has the row.

## heal_probe is slow on the breakable props (2026-11-09, from heavy-crates): resolved

Resolved (`09b9c79`, 2026-11-25; TD-15): `crates/replay/examples/heal_probe.rs` stores raw `FieldValue`s and compares in place via `same_value` (`f32::to_bits`), formatting and resolving world position only on NEW/active/diff, with rules and per-class field keys hoisted out of the tick/entity loops.

## Clippy: collapsible_if in derive.rs's buffs (2026-11-09, from heavy-crates): resolved

Resolved 2026-11-11 (branch `server-debt`, 749182e; TD-1): the workspace is clippy-clean and `just clippy` gates it in `just check` and CI.

`cargo clippy -p mapcro-replay --all-targets` warns `collapsible_if` at
crates/replay/src/derive.rs:751 (`} else if !b.active && up { if let Some(l) = out.last_mut()`),
in the powerup code, not touched by heavy-crates. Likely one of the "two more errors in the lib"
in the clippy entry below.

## Mark in-game pauses on the scrubber (2026-11-09, from replay-pauses)

Since format 6 the replay timeline leaves pauses out: its clock holds through them, as the game's
does, so playback runs straight over a pause with no sign of it. deadlock-api's metadata lists
them (`match_pauses[]`: `game_time_s`, `pause_duration_s`, `player_slot`, one zero-length row
for the pause call and one for its length; 134570618 has four, 296 s in all), and the replay's
rules carry `m_bGamePaused`, `m_nPauseStartTick` and `m_iPauseTeam`. A tick on the scrubber, or a
"Paused (Sapphire), 1:57" event, would explain a sudden jump in positions. Needs a timeline field
or an event kind (a format bump) and a summary-tier counterpart.

## Does the API tier's path drift come from pauses? (2026-11-09, from replay-pauses): resolved

Resolved (`fidelity-and-matrix`, 2026-11-29; `docs/research/match-replay.md` §1.2 addendum): empirically **no** — path drift is per-player sample drift (9/12 players in `130816395` have zero stationary samples during its 29 s pause and 8/12 keep 0 offset immediately after, while drifting players diverge across pause-free stretches). Uniformly subtracting `match_pauses` would break non-drifting players. Extra zero-health runs without `death_details` were all 3-sample Rejuvenator in-place revives; `matches.rs::anchors()` now skips completed runs `<= 4` samples, sorts/dedups deaths, and bounds matching relative to cumulative drift.

## "Presenter left" has no test that the follower's own Vision comes back (2026-11-09, from follow-vision): resolved

Resolved 2026-11-11 (follow-sync): `player-follow-view.spec.ts` closes the presenter's context
mid-follow and checks the follower's own Vision and map layers come back.

## Player puts the match's name before a typed slot name (2026-11-09, from scene-names)

In Scenes a name typed into a slot (portrait menu, Rename…) wins over the open match's in-game
name. Player does the opposite on the tokens: Tokens.tsx `label` reads `pv()?.name ||
slot().name`, and PlayerTopBar's `tb-name` shows only the match's name while the portrait title
shows the typed one. So a renamed slot reads "Captain" in Scenes, "Coach" under Player's portrait
and on its token, and "Captain" in Player's portrait title. Needs a call on which wins in Player;
then one helper (`slotName` in board/roster.ts) for both.

**Update (2026-11-10, scene-parity):** Player's portrait title now follows its token and Tab
column (the match's name, then a typed one), and no bar shows names under it any more. The
Scenes/Player order difference itself is unchanged and still needs the call.

## A scene saved from another match shows no names (2026-11-09, from scene-names)

Scenes take names from the open match's timeline (`player.tl()`); a scene whose `source.match_id`
is a different match than the one open shows the slot labels (K1…) rather than the wrong
players' names. Showing its own match's names would mean loading that match's timeline (or
carrying the names on the scene). Rare: a board with several matches, switching between them.

## The hero picker and "taken" labels don't use the match's names (2026-11-09, from scene-names): resolved

Resolved (`backlog-straightforward`, 2026-11-25): `Board.tsx` resolves `slotDisplayName` through `sceneState.hero(...).name()` (respecting the Names toggle and typed names) for both `takenBy` and `<HeroPicker name={...}>`; regression in `web/e2e/player-names.spec.ts`.

## A blank scene on a match board doesn't take the match's heroes (2026-11-09, from scene-names)

The roster's heroes are board state; Save as scene sets them to the match's ("Roster → match
heroes"), but a board opened from a match keeps an empty (or random) roster until then, so its
first scene shows K1…A6 discs. Left as is on purpose: a display-only hero fallback would disagree
with the picker, `takenBy` and every other reader of `slot.hero`. A possible follow-up: when a
match is attached and every slot is empty, offer (or do, once, as the owner) the same
"Roster → match heroes" transaction.

## Unplayable heroes can't be picked any more (2026-11-09, from scene-names)

The side roster's `<select>` listed every hero in the pack, unplayable ones (schema 3: no top-bar
portrait, e.g. work-in-progress heroes) included; the portrait's picker lists playable heroes
only, and the side roster is gone. Probably right; noted in case someone wanted a WIP hero.

## A clone made while an upload is still parsing doesn't get it (2026-11-09, from clone-replay)

Clone carries the board's matches and each uploaded timeline already cached
(`carry_to_clone`, replays.rs). An upload still queued or parsing has no timeline yet, so the clone
opens that match at the fetched or summary tier, and someone has to upload the file again there.
A fix would record the clone against the job and link the result to it when it lands.

## An e2e spec that uploads over 6 times fails without saying why (2026-11-09, from vision-fade): resolved

Resolved (`backlog-straightforward`, 2026-11-25; TD-7): `web/e2e/server.ts` defaults `REPLAY_PER_CLIENT_PER_HOUR="100"` (overridable via `extraEnv` for rate-limit tests).

## Clippy fails on crates/replay/src/parse.rs (2026-11-09, from shop-state): resolved

Resolved 2026-11-11 (branch `server-debt`, 749182e; TD-1): the workspace is clippy-clean and `just clippy` gates it in `just check` and CI.

`cargo clippy -p mapcro-replay --tests -- -D warnings` (rust 1.99) stops on
`clippy::chunks_exact_to_as_chunks` at parse.rs:658 (`key.chunks_exact(4)`), and on two more
errors in the lib. Not touched by shop-state. `as_chunks::<4>()` is the suggested fix.

## The pack's sapphire shop keys name the wrong lane (2026-11-09, from shop-state)

The extractor keys a shop by the lump's `LaneNum`, which the map mirrors on Sapphire's side:
`shop:sapphire:lane1:1` is the shop beside the lane 6 guardian, and `shop:sapphire:lane6:1` the
lane 1 one (docs/research/map-objectives-audit.md, "Shops"). Nothing reads a shop's lane today:
Player pairs shops with guardians by place. A key fix would rekey the shops, so a board that
refers to one by key would need a migration.

## How many Sinner's Sacrifice machines are left (2026-11-09, from the map objectives audit)

Three Sinner's Sacrifice camps hold more than one machine: the bell tower has 3, and the theater
balcony and the slums garage roof have 2 each. The camp timer only says up or cleared. Each
machine is its own networked `CNPC_Neutral_SinnersSacrifice` the whole match
(docs/research/map-objectives-audit.md), so a partial clear could show on hover ("1 of 3 left").
That changes the timeline (`timeline::FORMAT`).

## A follower doesn't see the presenter's teleporter pair (2026-11-09, from map-layers): resolved

Resolved (`backlog-straightforward`, 2026-11-25): `TeleporterLink` (`web/src/player/Camps.tsx`) now reads `localHover() ?? remoteHover()?.ref`, matching `HoverLabels` and `DoormanDoors`; regression in `web/e2e/map-furniture.spec.ts`.

## The extractor's real-install test writes a fixed path in /tmp (2026-11-09, from map-layers): resolved

Resolved (`backlog-straightforward`, 2026-11-25; TD-6): `crates/extract/tests/extract.rs` `real_install` writes to a unique per-process temp dir with `Drop` cleanup.

## The other dialogs don't hold the focus (2026-11-09, from the feedback form): resolved

Resolved 2026-11-10 (branch `ux-batch-1`). Share, Clone, the hero picker, the join card and
Feedback mount through `ModalScrim` (ui/ModalScrim.tsx). Each is `aria-modal`, makes the board
inert, wraps Tab and Shift+Tab, keeps its keys from the board (`dialogKeys`), closes on Escape
(the join card excepted: joining is how you enter) and gives focus back to its opener. Modals
stack: Clone opened from Share gives focus back to Share's opener. Spec: e2e/dialog-focus.


Share, Clone and the hero picker render inside the page and don't contain the keyboard: Tab
walks out of the dialog into the board behind it, which stays interactive (the known Share
focus-escape issue). `web/src/ui/modal.ts`, built for the feedback dialog, is the fix: render the
dialog through a `<Portal>`, call `useModal(() => scrimEl)`, and stop key presses at the dialog
so the board's window listeners (Escape's `leaveControl`, Space) don't act on them. The
feedback e2e spec's Tab, inert and focus-return checks can be copied.

## Feedback on phones (2026-11-09)

The phone board (`PhoneBoard`) has no Feedback button; the landing's footer link works there.
Add it to the phone top bar if phone users should reach it from a board.

## Alert when the feedback token stops working (2026-11-09): resolved

Resolved (`bfe59496`, 2026-11-29): `tools/prod-watch/watch.py` checks 24h `feedback_rejected{reason=github_error}` and `stats failures` (`github issues ...`), opening alert `"feedback_token"` (covered by `tools/prod-watch/test_watch.py`).

## Vision for objectives, camps and troopers (2026-11-09)

Player's Vision (spec §6b) covers heroes only. The same feed (`CCitadelTeam.m_vecFOWEntities`,
docs/research/replay-vision.md) carries `m_bVisibleOnMap` for objectives by `m_eClass`: 5
guardian, 8 mid boss, 28 shrine, 29 walker, 30 base guardian, 31 patron; also 41 bridge buff,
43 rejuv/gold, 44 urn, 45 rift spawner, 92 rift cash-in. Classes 34–38 resolve to no entity
(probably camps, unconfirmed). A `seen` per objective key (like `Player.seen`) would let a team's
view hide an objective's health and state changes out of its sight. Troopers' entries weren't
probed.

## Vision leaves the rest of Player omniscient (2026-11-09): resolved, by design

Operator, 2026-11-09: "vision should only hide the hero on the map, everything else can stay
visible." So the behaviour below is intended. Keep it unless the operator asks again.


In a team's Vision only the enemy tokens on the map change. Still shown as SourceTV saw them:
the top bar's enemy health, ult, souls and respawn timers (`PlayerTopBar.tsx`); the events list
and its pings and jump rings (an enemy's death or ult where nobody on the team saw it; the jump
ring in `host.ts` `ring` follows the hero's true position); the trooper dots; objectives'
health. Some of that a player does know in game (the scoreboard has souls and respawns), so each
needs a call per item, not a blanket filter.

## Vision checked on one replay (2026-11-09)

`m_bVisibleOnMap`'s meaning was validated on 129738985 alone (build 6839). Worth re-checking on a
second standard 6v6 match and after patches: the first sighting near the laners' first contact,
almost every death seen, the FOW position matching the true one while visible. The spike's open
questions stand: hero 81's death while hidden for 2 s (stealth?), the spectator team's list, and
`m_nOwnerOnlyEntIndex`.

## The HUD's per-player Rejuvenator marks (2026-11-09)

Noticed by rejuv-icons while reading `citadel_hud_top_bar.vcss` for the Rejuvenator marks. A state
the game draws that Player doesn't (its mid-boss timer circle, `.midboss_cooldown`, is drawn since
midboss-hover, 2026-11-11):
- Per player: `.HasRejuvenator .SoulsValueContainer { border-bottom: 3px solid gold }` and the
  `.Rejuvenator` / `.RebirthIcon` / `.RebirthAndRejuvenator` icons on a player's card
  (`citadel_hud_top_bar_player.vxml`). Who carries a pending revive isn't in the timeline yet.

## laser-gestures "two trails" flakes under load (2026-11-11)

Seen by midboss-hover: `e2e/laser-gestures.spec.ts:69` ("two laser gestures are two trails …")
failed once in the full `just e2e --workers 2` and once in 4 runs alone (`--repeat-each 3`), at
different assertions each time (a `toBeGreaterThan` on the trail, then a `toHaveCount`), with the
1-min load at 13–17 from other jobs. It passed in the lead's gate. The trail fades by age on the
clock (#42), so the spec's timing likely depends on load. That branch changed nothing in the laser.

## Hover-label token parts are unused now (2026-11-09): resolved

Resolved (`backlog-straightforward`, 2026-11-25; TD-13): dropped `part` from `HoverRef`, the resolver signature, `hoverWire`, and `data-part` (`hoverFromWire` still strips legacy `:part` suffixes cleanly).

## Camp selection rings oversized on the fallback map (2026-11-09)

Noticed by board-ux while checking the selection-in-your-colour shots
(`web/e2e/selection-colour.spec.ts`, `shots/selection-colour-objectives.png`). On the fallback map
(no pack), a camp's `.mk` box is about 2.5x its drawn triangle or square. So the picked ring
(`.mk.picked::after`, `inset: -14%` of the box) circles far past the icon, and neighbouring camps'
rings overlap. With pack art the icon fills the box. Fix: size the fallback camp glyph to its box,
or size the ring from the glyph. Not checked against every real-art camp tier.

## Top-bar hover rings don't wear the viewer's colour (2026-11-09): resolved

Resolved (`backlog-straightforward`, 2026-11-25): moved `--me` onto `.app.board-app` and `.phone` roots in `Board.tsx` so top-bar portraits and roster chips inherit the viewer's presence colour too.

## Rift capture rings under the hero tokens (2026-11-09)

Noticed by rejuv-rift while checking 129738985's screenshots: on a contested rift (12:20 to 12:59)
the heroes stand on the point, and `player/Rift.tsx`'s rings are drawn over their tokens
(Board.tsx puts `RiftRings` after `Layers`, beside `UrnMark`), so a ring crosses a portrait. It may
read better drawn under the tokens, or with radii that clear a token on the point. Screenshots of
that rift come from `e2e/shots-rejuv-rift.spec.ts` (set `MAPCRO_SHOT_REPLAY` to a format-3 parse).

## A hidden marker's silence has no test of its own (2026-11-09): resolved

Resolved (`backlog-straightforward`, 2026-11-25; TD-14): `web/e2e/hover-hidden.spec.ts` saves a replay scene with cleared timed markers (`CAMP` & `BOSS`), marks `CAMP` `Hidden`, and asserts hovering it shows no `hover-label` while `BOSS` keeps `"Respawns in ..."`.

## Parse replays in the browser (2026-11-08): resolved

Resolved (`browser-wasm-parser`, 2026-11-29; [parser-memory](research/parser-memory.md) §7,
[browser-side-replays](research/browser-side-replays.md)): shipped `crates/replay-wasm` (`wasm-bindgen`,
0 `-sys`/C crates, `wasm-opt -O2` **859.5 KiB raw / 323.3 KiB gzipped**, lazy-loaded only on click)
and a `FileReaderSync` 1 MiB chunk-streaming Web Worker (`web/src/player/{wasmWorker.ts,wasmParse.ts}`),
offering **"Parse in this browser"** in Player when the server upload queue is full, busy, or waiting.
The resulting timeline is compressed via `CompressionStream("gzip")` (plain JSON fallback) and posted
to the existing board-scoped `POST /api/boards/{board}/replays/{id}/timeline` route. On reference
replay `129738985.dem` (504 MB), parsing finishes in **7.27–7.79 s**, peaks at **25.13 MiB** WASM
linear memory (reclaimed via `worker.terminate()`), and emits the byte-identical **1,576,224 B**
timeline (**508.2 KiB** gzipped). Remaining open question: real-phone wall time/memory check on an
actual handset.

<details>
<summary>History</summary>

Build the replay parser to WebAssembly and parse an uploaded `.dem` in the user's browser, then send
the small timeline instead of a 500 MB upload. That removes our upload bandwidth and parse CPU for
uploads. A browser-parsed timeline is untrusted, so it applies only to the board that sent it,
never the shared per-match cache. Open questions: does boon build for wasm32 (it mmaps the file
today), and are the time and memory acceptable for a 500 MB demo on a phone. Also weigh
deadlock-api's `/v1/matches/demo/query` (they parse; 200 req/h per IP), though they're at capacity.
Notes: `docs/research/browser-side-replays.md`. Deferred by the operator in favour of moving the
deadlock-api calls to the browser first.

**2026-11-10 update (operator):** now more useful, as a fallback when the server's replay queue is
full or busy (`queue_full`, `busy`): Player offers "Parse in this browser" and the result goes up
through the client-timeline route that the Windows app uses (`POST
/api/boards/{board}/replays/{id}/timeline`, spec §6a), which already validates and board-scopes it.
Same code as the server and the app (`crates/replay` `worker::job`) built for wasm32. Run it in a
Web Worker so the page stays responsive, and read the `.dem` from the `File` in slices rather than
whole (the app's parse of 129738985 took 14.5 s and about 26 MB on the server's numbers; a 500 MB
file must not be loaded into memory at once). Blockers to check first: boon on wasm32 (mmap,
threads), the zstd/bzip2 crates on wasm, and phone memory. The format-9 lockstep applies: the
browser build ships with the server, so it never lags `FORMAT`.

**2026-11-11 (parser-memory):** measured. boon needs the whole file in one buffer (+481 MB), and
it has no reader API, but the forward pass needs no random access. A small vendored patch gives
a streamed parse at a projected 35–40 MB of wasm memory. `cargo check` for wasm32 passes, but
zstd-sys builds host objects (TD-25). Plan:
[Stream the replay parse](#stream-the-replay-parse-browser-app-worker-2026-11-11-from-parser-memory);
evidence: [parser-memory](research/parser-memory.md).

**2026-11-11 (stream-parse):** the streamed parse is built and the wasm question is answered: a
`cdylib` over `mapcro-replay`'s `parse` feature builds for wasm32 with no C code, and read
129738985 through an imported chunk reader in node in 30.7 MiB of wasm memory, 21 s, with the
server's exact timeline bytes. Left: the Web Worker entry and its glue, and a phone's speed
(parser-memory §5).

</details>

## A settings page (2026-11-08)

As display preferences pile up, give them one home. Today they sit on Player's transport bar:
Troopers, Health, Pings, and the per-viewer Names toggle ("anonymous mode" for content creators).
A settings page or panel would hold the per-viewer ones, stored in the browser and never synced,
and could later hold board-wide ones for the owner. Decide which stay as quick toggles on the bar.

## The canvas fills the centre area (2026-11-09)

Operator: "can we make the canvas the entire center area? more space to draw … seemless". Today the
drawable area is the map's square box plus a notes margin of a quarter map each side
(`MARGIN`, web/src/map/transform.ts); the host clips at the square. Backlogged as too big for now,
because it moves the clip from `.mapbox` to `.mapfit`, and the clamps `clampToBoard`, `clampShift`,
`clampView` and `MAX_W` all have to widen. The follow view (centre plus zoom) then has to look right on
a follower whose centre area has a different shape. The dashed edge of the margin is gone already
(2026-11-09), so the canvas reads as one.

## "Resume a scene" (2026-11-08): in-app playback shipped

- **Playback is in progress**, as Player (spec §6b): it plays an imported match on the map, with
  annotation over it kept only by saving a scene (operator, decided).
- ~~**Resume a scene:** start playback from a saved scene's moment, to show "here's what you should have
  done" (the scene, edited) next to "here's what you actually did" (the match playing on from that point).~~ **Shipped** as `"▶ Play with scene plan"` (`data-testid="play-from-here"`, `web/src/player/Player.tsx`), starting playback from a saved scene's moment with its drawings intact.
- **Open question:** resuming inside the game client itself, rather than in mapcro's playback, would
  need a way to load game state into Deadlock. No public mechanism for that is known.

## Board download and upload (2026-11-08)

Resolved (board-file, 2026-11-11): Download in the board's top bar and Import board on the landing,
a versioned `.mapcro.json` (spec §6; limits and checks §11, Board files). Left: TD-42 (the
document's own version), TD-43 (boards over 8 MiB).

## Data and storage decisions (deferred by the operator, 2026-11-08)

- **Idle boards:** whether to expire boards nobody has opened, for example after 180 days.
- **Backups:** a nightly off-box snapshot of the server database; the provider is undecided.
- **Cached match timelines:** whether to keep them forever. They're small, and they're the only copy
  once a replay expires.

## Older maps (2026-11-08)

Replays from before build 6712 are refused as "Old map". Supporting them needs the 16384 coordinate
correction (`docs/research/replay-parsing-exploration.md`) plus asset packs from that era.

## Replay timeline format versions (2026-11-08): resolved

Resolved 2026-11-08 (spec §6a, Format stamp; journal 2026-11-08-urn-polish): the server reads the
stamp (`mapcro_replay::timeline::FORMAT`). A stale fetched timeline inside Valve's three weeks is
fetched and parsed again once on open, served meanwhile and swapped in place; past them it stays.
A stale upload stays, and Player offers "Upload replay file". Open: "once a match" is kept in
memory, so a restart allows one more refetch per match.

## Server

- **A burst of 26 `ws_closes{reason=protocol}` in one minute on prod** (2026-11-09 08:14 UTC; `just
  stats series ws_closes`). It wasn't near a deploy (07:32 and 09:44 UTC) and there were none
  before or after. It looks like one client in a reconnect loop that sends something the server
  rejects as a protocol error: maybe a tab still on the pre-07:32 client against the new
  Presence (`hover`), or a malformed op. Check what the server logs on a protocol close (room.rs /
  wire.rs `is_valid`), whether a close for protocol makes the client retry at once, and whether an
  old-build client can trip it. Not a data-loss path: a rejected frame is never applied.

- Presence relay is O(n²) in bytes per room (perf report finding 4). It's fine at our scale.
- Base frames aren't chunked. A board over 8 MiB of JSON falls back to paged catch-up.
- ~~**Rebase fan-out isn't bounded** (sync review 2026-11-08, finding 4)~~ — **Resolved (`bfe59496`, 2026-11-29; `TD-4`):** `Authority::hello` emits `Outgoing::Rebase { seq, decided_below }`, `Room::rebase_doc` shares one `Arc<String>` per `(doc, seq)` tracked in `room.weight`, and `ws.rs` splices `store::rebase_frame` only under `app.base_sends`.
