# Lead handoff (2026-11-09)

Written by the lead before compacting its session, for whoever leads next (including itself after
compaction). The newest state is at the top; the history is in git and the other journal entries.

## Deployed 34cf1f2e (Pass 2 Complete — Deploys #4–#6): QA Pass 009 + Waves 5A/5B, 6A/6B, 7A/7B (Round-2 Neon vs Carbon UI/UX Trial) — COMPLETE (2026-11-30, lead 80d4f106)

- **Prod `web` runs `34cf1f2e`** (`infra` `2a43fae`, store **`v20`** `compat_floor = 18` unchanged, `written_rows() == 42` unchanged, `.mapcro` v7 unchanged, newest pack **`6864-upgrades`**).
  - **All 3 Pass 2 deploys rolled out zero-downtime with strictly mapcro-only closure diffs:**
    1. **Deploy #4 (`a9712f3e`, `infra` `9b304b0`, `mapcro-server +17.2 KiB` / `mapcro-web +12.9 KiB`):**
       - **QA Pass 009 (`42d318e9`, Neon high) + both live visual fixes (`c1fe9b3d`):** Verified Pass 1 Deploys #1–#3 live (80 feature-map rows: 77 `deep`, 1 `smoke`, 2 `auto-only`, 0 `unmapped`); fixed Finding #1 (`web/src/map/pack.ts` `:is(.tb-host, .phone-roster, .phone-build-sheet).pack-art` restoring phone All builds portraits with pack art) and Finding #2 (`web/src/styles/app.css` `.banner.no-access` wrapping/bounds), both with unit/E2E regressions.
       - **Wave 5A (`f36bfabf`, Carbon high → 2-round Neon high `APPROVE`):** `TD-20`/`TD-30` shared `Preview` + streamed `Read + Seek` no-mmap preview (`wasm32`-safe checked arithmetic + `decompress_capped` Snappy guard), `TD-28` single-pass extractor decode, `TD-102` relative room-load RSS test (`1,956–2,160 kB` delta), `TD-41`/`TD-48` desktop `CancelHandle`/`ParseRegistry`/`replay_cancel` + `parser_info` & server `timeline_format`, and `matches_opened{path="client"}` / `just stats funnel --path client`.
       - **Wave 5B (`63d4790f`, Neon high → 2-round Carbon high `APPROVE`):** `TD-36` backoff-derived `REJOIN_MS` + half-open peer superseding + `lostSeat` re-attach, `TD-110` server-stamped session-peer preference, `TD-109` view-only tab `grantFallback` + batched override / toast preservation, `TD-104`/`TD-112` fail-closed tri-state `canOpen` + `createTabAsk` target-scoped backoff retry, `TD-152` reactive `createKnownBoards()`, and `TD-113` unified `openMatch.ts`.
    2. **Deploy #5 (`85a1d3a2`, `infra` `a6c8184`, `mapcro-web −1.19 KiB` strictly web-only):**
       - **Wave 6A (`bb34c13a`, Carbon high → 2-round Neon high `APPROVE`):** `TD-11` unified `formatClock` (`H:MM:SS` ≥ 60m, non-finite guard) + shared `web/src/ui/Ico.tsx` + `savedSceneName`, `TD-141` lazy per-second hero `level` on `MapState` + unified `HeroTopBar`/`PhonePlayerRoster`/`PhoneAllBuildsList` (preserving `TD-53` 0 redundant playback writes), and `TD-23` (half 1) extracted `web/src/player/MapControls.tsx` out of `Player.tsx`.
       - **Wave 6B (`f4f38bba`, Neon high → 2-round Carbon high `APPROVE`):** `TD-23` (half 2) TypeScript Compiler AST `web/test/labels.test.ts`, `TD-34` compile-time typed `viewstate.ts` `wire()` (`_PresenceWireCheck`) + `follow-matrix.spec.ts` **−46.2% speedup** (`10.8m → 5.8m`, 119/119 passed), `TD-37`/`TD-40`/`TD-48` `[data-pane-control]` + shared `web/e2e/match-helpers.ts` & atomic `watch`/`markAndGo` in `helpers.ts`, `TD-92` deflaked `laser-gestures`/`session-isolation`/`sessions-client`, and `TD-158` mutation-verified `.board-app .stage` `overflow: clip` test.
       - **`TD-33` (`85a1d3a2`):** Widened `web/test/view-state.test.ts` + `view-state-ledger.ts` to scan `solid-js/store` `createStore` and `board/{Layers,Tokens,TopBar,TopBarParts,PhoneBuildSheet}.tsx`.
    3. **Deploy #6 (`34cf1f2e`, `infra` `2a43fae`, `mapcro-web +18.0 KiB` strictly web-only):**
       - **Pre-existing E2E/layout cleanups:** `bc15a65f` (dirty `1366×650` Player transport wrap + `portrait-menu.spec.ts` `#16` `"Track hero"`), `7ca4262a` (`open-match.test.ts` `{ lastModified: 0 }` flake fix).
       - **Wave 7B — Carbon UI/UX Design Trial #2 (`1dd5e446` + `f591a761`, Carbon high → Round-1 Neon high `APPROVE` with 0 Blockers / 0 Majors):**
         - `TD-106` IME-safe codepoint-aware `InlineEdit` with caret preservation (`inline-edit.test.ts`).
         - Client-parsed credit (`"Replay: parsed on your machine"`), `TD-41` cancelable desktop parse (`LocalSource.timeline(id, { signal })` + `host.ts` abort + per-session `run` nonce), `TD-48` pre-parse format check + `mapcro:update-needed` waking `UpdateBanner` after `Later`, and 1-click browser WASM re-parse (`match-client-stale`).
         - `TD-71` Phone Player `Notes` sheet (`phone-notes-sheet`) inside `More` with live/scene callouts, full scene note, scene selector, and replay moment jump (`0 px` `FM-130` overflow across 5 touch viewports, Chromium + Firefox Android).
         - People list `"No access"` indicator across desktop `PeopleList`, `SessionPeople`, and phone `Games` sheet.
         - Map craft: `TD-31` full `inStencil` 3-disc union hero drag clamp, tightened fallback camp selection rings, `<RiftRings>` rendered underneath `<Layers>`.
       - **Wave 7A — Neon UI/UX Design Trial #2 (`d6b2408e`, Neon high → 2-round Carbon high `APPROVE` after catching & fixing `M1` user-title parens keycap parsing, `M2` dormant `DeathRecap` `<Hover>` swallowing fallback tip + `pendingTarget` handoff, and `m1`–`m4`):**
         - `TD-46`: Migrated all **86 intrinsic HTML `title=` sites across 28 files** to zero-wrapper `data-tip` + single root `<ChromeTip />` portal (`web/src/ui/ChromeTip.tsx`), brass `<kbd>` keycap formatting, ref-counted `GameTooltip` coexistence + `pendingTarget` event-order handoff, touch-silent `TOUCH_GUARD_MS`, `:focus-visible`, non-blocking `Escape`, `Tokens.tsx` double-tap outside-press fix, `0` playback writes (`player-topbar-writes`), and AST `findHtmlTitleAttrs` lint guard (`labels.test.ts`, `chrome-tip.test.ts`, `ux-trial-neon-2.spec.ts`).
  - **Deploy #6 post-merge gates (`34cf1f2e`) & live prod verification:**
    - `just fmt`, `just clippy` (0 warnings), `just ts-check`, `web`/`soak`/`perf` `tsc --noEmit` (0 errors), `vitest run` **99/99 files / 1,182 passed | 1 skipped**, `vite build`, Chromium Playwright E2E **79/79 passed** (16 specs incl. `ux-trial-neon-2`, `ux-trial-carbon-2`, `ux-trial-carbon`, `ux-trial-neon`, `player-topbar-writes`, `player-tooltips`, `player-pause-edit`, `desktop-reparse`, `browser-wasm-parse`, `board-unmount`, `portrait-menu`, `header`, `tool-keys`, `topbar`), Firefox Android E2E **6/6 passed** (`ux-trial-carbon-2`), `nix build --max-jobs 2 --cores 4 --no-link .#web` PASS.
    - Live `https://mapcro.dmgdeadlock.com`: `/healthz` → `ok rooms=0`; `/api/feedback` → `{"enabled":true}`; served `/assets/index-CvPUpB5H.js` + `/assets/index-BhJo4OlK.css` contain `chrome-tip`, `phone-notes-sheet`, and `"parsed on your machine"`; live headless Chromium smoke check returned `{"title":"mapcro","hasFeedback":1,"nativeTitles":0,"dataTips":5,"chromeTipText":"Home","errs":[],"bad":[],"lazy":[]}`; `just stats summary` clean (`0` 5xx, `0` failures, `0` OOM kills, server memory `8.5 MB / 268.4 MB`).
- **Clean workspace & next optional work:** Zero leftover Pass 2 worktrees, branches, or background subagents. Held on purpose per operator policy: trust-boundary changes ("Share a verified upload with every board"). Optional follow-ups when ready: tag `desktop-v0.2.6` to ship `TD-41` (`replay_cancel`) + `TD-48` (`parser_info`) to Windows/Linux desktop users; run live QA Pass 010 covering Deploys #4–#6 (`ChromeTip`, Phone Player `Notes`, People `"No access"`, `TD-31` stencil drag, client-parsed credit & stale WASM re-parse).

## Deployed 8f8c6959: Wave 3A (Player Playback Perf Pass) + Wave 4A (Carbon UX Design Trial: Phone Scene Builds) — COMPLETE (2026-11-29, lead 80d4f106)

- **Prod `web` runs `8f8c6959`** (`infra` `6641df1`, store **`v20`** `compat_floor = 18` unchanged, `written_rows() == 42` unchanged, `.mapcro` v7 unchanged, newest pack **`6864-upgrades`**).
  - **Closure diff & activation:** Strictly web-only (`mapcro-web: +19.2 KiB`; `mapcro-server`, `mapcro-replay`, `mapcro-wasm`, `mapcro-replay-wasm`, Caddy, and DB completely unchanged). `healthz-check.service` passed; `https://mapcro.dmgdeadlock.com/healthz` → `ok rooms=0`; `/api/feedback` → `{"enabled":true}`; headless Chromium smoke check returned `{"title":"mapcro","hasFeedback":1,"htmlClass":"","errs":[],"bad":[],"lazy":[]}`; `just stats summary` clean (`0` 5xx, `0` failures, `0` OOM kills, server memory `8.5 MB / 268.4 MB`).
  - **Wave 3A — Player playback perf pass (`db38f805..16c56d02`, Carbon high `27eb9402`, 2-round Neon high review `cb8546ba` → `APPROVE` after catching & fixing re-entrant `sharedRaf` handle overwrite in `smooth.ts`):**
    - Replaced document-root `html:has(.phone)` / `body:has(.phone-player)` with `html.phone-shell` / `html.phone-player-shell` (cleaned up in `onCleanup`), narrowed `:has()` selectors across `board.css`/`app.css`/`topbar.css`/`transport.css` to direct-child `>`, memoized per-frame `class`/static attributes across `Tokens.tsx`, `TrooperDots`, `HeroBadge`, `TopBarParts`, `PlayerTopBar`, `MapView`, `Skulls`, `Urn`, and `Events` (`createSelector`), moved scrubber `--p` onto leaf `.match-range`, and batched `ease` animations into a single shared rAF loop (`smooth.ts`). Extended `player-topbar-writes.spec.ts` to assert `0` redundant attribute writes across portraits, tokens, troopers (marching + stationary `[data-rift]`), and `.pl-scrub` over 2 s of 4× play (`TD-53` done).
    - **Quiet-box before vs. after (`just perf-player 134623152 300,1735 1,4`, load `0.6–2.0`, recorded in `docs/research/player-render-cost.md`):**
      - 1× `UpdateLayoutTree` (`t=300` / `t=1735`): **`1,160 → 96 ms`** (-91.7%) and **`1,164 → 101 ms`** (-91.3%); `style %`: **`31.6 → 2.9%`** / **`31.3 → 3.4%`**; `main %`: **`64.9 → 32.8%`** / **`64.5 → 34.4%`**; 1× `hover` (`t=1735`): **`114.2/182.6 → 32.4/34.2 ms`**.
      - 4× playing (`t=300` / `t=1735`): FPS **`21.3 → 45.0 fps`** / **`20.0 → 47.7 fps`**; long tasks **`6 (655 ms) → 2 (132 ms)`** / **`15 (1,189 ms) → 1 (50 ms)`**; 4× `hover`: **`453.9 → 88.6 ms`** / **`452.8 → 103.9 ms`**; 4× `Tab`: **`190.4/243 → 115.6/161.6 ms`** / **`198.3/359.6 → 136.3/163.7 ms`**.
  - **Wave 4A — Carbon UI/UX design trial: Scene builds on the phone (`013ff34..22fb888`, Carbon high `abe7d7c9`, 2-round Neon high review `bb276bce` → `APPROVE` after catching & fixing stale `builds.inspect`/`builds.all` invalidation + dynamic chrome `MutationObserver` bounds & clamp + 4 Minors):**
    - Enabled builds on `<TopBar compact>` via new `web/src/board/PhoneBuildSheet.tsx` for both match-saved and `.mapcro`-imported scenes: single-hero `BuildColumn` (`sceneBuildView` + `statTable` + `ladderTable`, readable `Build order`), 12-row `all-builds-list`, inline `44×44` `"All builds"` trigger in `.p-title` paired with `7 px` `.tb-host` top-inset tightening (`0.0 px` `FM-130` height delta), viewport-aware `--scene-sheet-bottom` / `--scene-sheet-top` with `ResizeObserver` + `MutationObserver` and `120 px` min-height clamp, `.gt-phone-scene` bounded tooltips (zero root `:has()`), capture-phase `outside` dismissal, single-layer `Escape` + focus restoration, sheet mutual exclusion, and follow-safe view-state sync (`ux-trial-carbon.spec.ts` Chromium + Firefox Android; `8f8c6959` samples header rects atomically in one frame for Firefox post-tap smooth scroll).
  - **Post-merge gates (`8f8c6959`):** `just fmt` PASS, `just clippy` 0 warnings, `just ts-check` PASS, `just web-test` **96/96 files / 1,134 passed**, `web`/`soak`/`perf` `tsc --noEmit` 0 errors, `vite build` PASS, Playwright Chromium **139/139 passed** (14 specs incl. `ux-trial-carbon`, `player-topbar-writes`, `player-troopers`, `player-follow-view`, `player-visible`, `player-vision`, `heroes-live`, `scene-builds`, `phone`, `phone-player`, `feedback`, `board-unmount`, `ux-trial-neon`, `follow-matrix -g "scene panels"`), Playwright Firefox Android **5/5 passed** (`ux-trial-carbon` 4/4 + `ux-trial-neon` 1/1, plus `2/2` repeat on `multi-viewport layout`), `nix build --no-link .#web .#checks.x86_64-linux.service` PASS.
- **All 4 waves (Deploys #1–#3) complete & clean.** Held on purpose per operator policy: trust-boundary changes (e.g., "Share a verified upload with every board", awaiting spec/security review plan).

## Deployed 5faa4c02: Wave 2A (Browser WASM Parser) + Wave 3B (Fidelity & Follow-Matrix) + Wave 4B (Neon UX Design Trial) — COMPLETE (2026-11-29, lead 80d4f106)

- **Prod `web` runs `5faa4c02`** (`infra` `2a65352`, store **`v20`** `compat_floor = 18` unchanged, `written_rows() == 42` unchanged, `.mapcro` v7 unchanged, newest pack **`6864-upgrades`**).
  - **Closure diff & activation:** Strictly mapcro-only (`mapcro-web: +874.1 KiB` from the lazy-loaded `mapcro_replay_wasm` asset; `mapcro-server`, `mapcro-replay`, `mapcro-stats`, `mapcro.service`, `mapcro-replay.service`; zero Caddy or system changes). `healthz-check.service` passed; `https://mapcro.dmgdeadlock.com/healthz` → `ok rooms=0`; `/api/feedback` → `{"enabled":true}`; headless Chromium check returned `{"title":"mapcro","hasFeedback":1,"errs":[],"bad":[],"lazy":[]}` (0 errors and 0 initial `replay_wasm`/`wasmWorker` fetches); `just stats summary` clean (0 5xx, 0 failures, 0 OOM kills, server memory `8.5 MB / 268.4 MB`).
  - **Wave 2A — Browser-side WASM replay parser (`fe6592f..92d987c`, Carbon high `8d3db9d5`, 2-round Neon high review `031e2b5d` → `APPROVE`):**
    - `crates/replay-wasm`: streamed `wasm-bindgen` parser (`0` `-sys`/C crates, `wasm-opt -O2` **859.5 KiB raw / 323.3 KiB gzipped**, Nix `packages.replay-wasm` + `just replay-wasm`).
    - Lazy `FileReaderSync` 1 MiB chunk-streaming Web Worker (`web/src/player/{wasmWorker.ts,wasmParse.ts}`), gzip upload (`CompressionStream("gzip")` + plain JSON fallback) to existing board-scoped `POST /api/boards/{board}/replays/{id}/timeline`, and `"Parse in this browser"` fallback in Player on `queue_full`/`busy`/`rate_limited` or `"waiting"` queue state. Round-2 review fixed `host.ts` waiting→browser handoff race, `onmessageerror`/`postMessage` throw cleanup, and `CompressionStream` unhandled rejection.
    - **Reference demo `129738985.dem` (504 MB) WASM benchmark:** **7.27–7.79 s** wall time (+0.08 s gzip → **508.2 KiB**), **25.13 MiB** peak WASM linear memory (reclaimed via `worker.terminate()`), exact byte-identical SHA-256 `519fe388b97474383d4ea192ea175983962fdb53f4e1d934dab633c06a9c2a6f` (`1,576,224` B). Documented in `docs/research/parser-memory.md` §7, `docs/research/browser-side-replays.md`, `docs/research/README.md`, and `docs/backlog.md`.
  - **Wave 3B — Follow-matrix scene column & data fidelity (`48c3b274`, `a00a3da0`, Neon high `3a9b008a`, Carbon medium review `89d215a5` → `APPROVE`):**
    - `matches.rs::anchors()` hardened (`REVIVE_RUN_MAX = 4`, sorted/deduped deaths, cumulative-drift window) after empirically refuting uniform pause subtraction on API paths (`docs/research/match-replay.md` §1.2 addendum: 9/12 players in `130816395` have zero stationary samples during its 29 s pause; extra zero-health runs were 3-sample Rejuvenator revives).
    - Completed `#38` `stack_probe` survey of `129738985.dem` in `docs/research/hero-stacks.md` (11/11 self-stacking gameplay abilities/items verified captured; 13 target-applied modifiers catalogued; zero player names/account IDs).
    - Added `test.describe("scene panels", ...)` to `web/e2e/follow-matrix.spec.ts` pinning all 4 scene-active panel keys (`inspect`, `builds.all`, `builds.tab`, `builds.popover`, 11 tests).
  - **Wave 4B — Neon UI/UX design trial (`05246bc3`, Neon high `ede16467`, 2-round Carbon high review `c0ab99bc` → `APPROVE` after catching & fixing `TD-116` direct `S_A → S_B` split-brain Major + 5 Minors):**
    - `TD-38`: Shared `web/src/ui/Toast.tsx` (`TOAST_MS`, `createToast`, `<Toast />` with `role="status"`/`aria-live="polite"`, timer cleanup) across `Landing`, `Board`, and `SessionView`.
    - `TD-160`: `BoardSession.step()` `onStepSkipped("undo" | "redo")` toast (including immediate offline `saveState()` persistence on all-no-op `SetIf` drops).
    - `TD-156` / `TD-157`: Narrow desktop `.pl-vision` shrink + `.vision-mark > i` `flex: none` (`0 px` clipping at `720×768`/`740×800`), and scrollable `.dialog.rp-dialog` bounded inside `.mapfit` (`800×768`/`800×600`).
    - `TD-116`: Phone Session "In this session" people list with `44×44` `Follow`/`Following` buttons inside the `Games` sheet (`SessionView.tsx`) + unified `across.seat()` sync in `Board.tsx` (`0 px` overflow across `360×800`, `390×844`, `768×1024`, `615×344`, Chromium + Firefox).
  - **Post-merge gates (`5faa4c02`):** `just fmt` PASS, `just clippy` + no-`parse` `mapcro-server` clippy 0 warnings, `just wasm` + `just replay-wasm` + `just ts-check` PASS, `just test` PASS (workspace + failpoints + 2×1,000 sim + `reader-check` vs `539bbcd`), `just web-test` **96/96 files / 1,130 passed**, `web`/`soak`/`perf` `tsc --noEmit` 0 errors, `vite build` PASS, Playwright Chromium **119/119 passed** (`108` across `browser-wasm-parse`, `upload-ux`, `board-unmount`, `ux-trial-neon`, `phone-player`, `sessions`, `session-follow` + `11` `follow-matrix` `scene panels`), Playwright Firefox `ux-trial-neon.spec.ts` **1/1 passed**, `nix build --no-link .#replay-wasm .#web .#checks.x86_64-linux.service` PASS.
- **Next queued waves (for Deploy #3):**
  - **Wave 3A (`player-playback-perf`, Carbon high → Neon high review):** Fix the 4 root causes measured in quiet-box baseline `/tmp/mapcro-perf/out/player-baseline-4380a6a` (`UpdateLayoutTree` jumped 15× from `76 ms` → `1,164 ms`, 4× playing `20.0 fps`, hover `452.8 ms` due to document-root `html:has(.phone)` / `body:has(.phone-player)` + un-memoed `class` writes on `TrooperDots` and `Tokens.tsx` + ancestor `--p` on `.pl-scrub`), then re-measure on a quiet box (`just perf-player 134623152 300,1735 1,4`).
  - **Wave 4A (`ux-trial-carbon`, Carbon high → Neon high review — Carbon's half of the UI/UX design evaluation trial):** Scene builds on the phone (`TopBar.tsx` + shared `phone-build-sheet` for match-saved scenes on phones, `0 px` overflow across touch viewports, `>= 44×44` tap targets, Chromium + Firefox E2E).

## Deployed ef62c986: Wave 1 (TD-2/TD-3/TD-8/TD-10) + Wave 2B (TD-4/TD-17/TD-44/TD-54/TD-55/TD-62 & `prod-watch` token alert) — COMPLETE (2026-11-29, lead 80d4f106)

- **Prod `web` runs `ef62c986`** (`infra` `38b2999`, store **`v20`** `GRANT_SWEEP` additive with **`compat_floor = 18`** unchanged, `written_rows() == 42` unchanged, `.mapcro` v7 unchanged, newest pack **`6864-upgrades`**, `pre-v20` SQLite backup verified `ok` at `/var/lib/mapcro/mapcro.sqlite.pre-v20` `32M 0600`).
  - **Closure diff & activation:** Strictly mapcro-only (`mapcro-server: +219.1 KiB`, `mapcro-replay`, `mapcro-wasm`, `mapcro-web`, `mapcro-stats`, `mapcro.service`, `mapcro-replay.service`; zero Caddy or non-mapcro restarts). `journalctl` confirms `migrated database schema to=20`; `healthz-check.service` passed; `https://mapcro.dmgdeadlock.com/` renders with 0 console/page/HTTP errors (`{"title":"mapcro","hasFeedback":1,"errs":[]}`); `just stats limits` now reports live caps for both **`replay cache` (`48.4 MB / 1.1 GB`, 5%)** and **`match cache` (`11.3 MB / 536.9 MB`, 2%)**.
  - **Wave 1A (`8250293f`, `539194be`, lead + Neon medium review `c3bf543b` → `APPROVE`):**
    - `TD-2`: Pure `cargo fmt` across 124 `.rs` files (workspace + `desktop/app`, 0 `crates/vendor/` files, 0 logic changes) + `.git-blame-ignore-revs`.
    - `TD-3`: Gated `just fmt`, `just clippy`, `just ts-check`, and `soak`/`perf` `tsc --noEmit` across `justfile`, `.github/workflows/ci.yml`, and `~/.local/share/mapcro-lead/lead-gate.sh`; fixed multi-line `.route(...)` parsing in `crates/server/tests/sessions.rs`.
  - **Wave 1B-2 (`0f4c7fa6`, Neon high `bfa27dae`, Carbon medium review `10faa559` → `APPROVE`):**
    - `TD-10` server half: Split 2,710-line `crates/server/src/replays.rs` into 9 submodules under `crates/server/src/replays/` (all ≤ 444 lines, 1-to-1 parity across all 111 items).
  - **Wave 1B-1 (`82950834`, Carbon high `09a4a45b`, 2-round Neon high review `538bbe6b` → `APPROVE`):**
    - `TD-10` replay half (`29ff286f`): Split 3,630-line `crates/replay/src/derive.rs` into 6 submodules under `crates/replay/src/derive/`.
    - `TD-8` (`0f1daa37`, `c00a9758`): Incremental `entity_index.rs` (`LiveEntities` over `ctx.entities().entity_changes()`), dirty-gated per-tick trackers, `PawnMap` change detection, zero per-tick scratch allocations, and slimmer `Obs` (`NameTracker`, change-only `ObjTracker` spans, narrower numeric types). On reference `129738985.dem`: **`observe` wall time dropped ~58–61% (`13.67 s` → `5.31–5.49 s`)**, peak `RssAnon` dropped `30.5 MB` → `23.3 MB`, `VmHWM` dropped `34.3 MB` → `27.1 MB`, with byte-for-byte identical output (`1,576,224` bytes, SHA-256 `519fe388b97474383d4ea192ea175983962fdb53f4e1d934dab633c06a9c2a6f`) on both `full` and `full-mapped`; `wasm32-unknown-unknown` `--no-default-features --features parse` clean. Updated `docs/research/parser-memory.md` §6 and `docs/research/README.md`.
  - **Wave 2B (`bfe59496`, Neon high `75324be2`, 2-round Carbon high review `f0bc3c03` → `APPROVE` after catching & fixing `Bytes::slice` 8 MiB heap pin, `Weak<str>` DST `ArcInner<str>` pin, and `close_deleted` multi-threaded race):**
    - `TD-4`: `Authority::hello` emits `Outgoing::Rebase { seq, decided_below }` without cloning `Doc`; `Room::rebase_doc` shares one `Arc<String>` per `(doc, seq)` (pruned in `publish_weight`); `ws.rs` splices `store::rebase_frame` only under `app.base_sends`.
    - `TD-44`: `boardfile::export_body` streams independent 64 KiB `Bytes::copy_from_slice` chunks while holding `OwnedSemaphorePermit` until EOF/disconnect/`EXPORT_SEND` (30 s, dropping the full buffer immediately); `ImportIpSlot` caps per-IP concurrent imports at `IMPORTS_PER_IP = 2`.
    - `TD-54`: Transactional FK-safe `Store::delete_board` (both boards and sessions, revoking target grant links), atomic `RoomCmd::CloseDeleted` + synchronous registry removal, and `"deleted"` column in `role_matrix_session_role_by_grant_by_tab`.
    - `TD-55` / `TD-62`: Additive `v19 → v20` (`GRANT_SWEEP`, `compat_floor = 18`) adding `session_grants.unreferenced_since` + daily `sessions::spawn_housekeeping` sweeping grants unreferenced for 30 days (including page-close orphans) and revoking `links` + open room sessions.
    - `TD-17` & `stats limits`: Added `MATCH_MAX_CACHE_BYTES` (512 MiB default) oldest-first trimming alongside `.preview.json`, exposed `mapcro_cache_max_bytes{cache=replays|matches}` in `stats limits`, and added 24h `feedback_token` expiry alert + 11 offline unit tests in `tools/prod-watch/`.
  - **Post-merge gates (`ef62c986`):** `just fmt` PASS, `just clippy` 0 warnings (incl. `mapcro-server` no-`parse` build), `just ts-check` PASS, `just test` PASS (all workspace tests + failpoints 2/2 + 2×1,000 sim seeds [5,379 rebases each] + `reader-check` vs `539bbcd` 40 boards / 10,619 txs), `just web-test` **93/93 files / 1,111 passed**, `soak`/`perf` `tsc --noEmit` PASS, `tools/prod-watch` 11/11 PASS, `wasm32` replay check PASS, targeted Playwright E2E **44/44 PASSED**, and `nix build .#checks.x86_64-linux.service` (NixOS VM test) PASS.
- **Next queued waves:**
  - **Wave 2A:** Browser-side WASM replay parser (`crates/replay-wasm` + Web Worker + `"Parse in this browser"` fallback on `queue_full`/`busy`/`rate_limited` → existing `POST .../timeline`), Carbon high implementer + Neon high reviewer.
  - **Wave 3:** Quiet-box `just perf-player` baseline, then Player playback perf pass (`#39` troopers canvas/path, clip-path, remaining per-frame `fromTimeline` trims, `TD-50` cleanup; Carbon high) in parallel with non-UI test/fidelity items (`follow-matrix` scene column, `stack_probe` survey on `129738985.dem`, API pause-drift investigation; Neon high).
  - **Wave 4 (Neon vs Carbon UI/UX evaluation trial):** Carbon high on Phone scene builds (`TopBar` / `phone-build-sheet`) vs Neon high on narrow-desktop & UX polish (`TD-156`, `TD-157`, `TD-38` shared `Toast`, `TD-160` skipped-undo toast, `TD-116` phone Session people follow).

## Deployed f868e17: Wave 2 — GitHub `#61` Player Pause Edit + Pass 007 Touch Edge-Viewport Fixes (zero schema/wire/server bump) — COMPLETE (2026-11-27, lead 2a42cd74)

- **Prod `web` runs `f868e17`** (`infra` `e4ae6e5`, JS `/assets/index-C6M63Add.js`, CSS `/assets/index-kykq_DsE.css`, `/healthz ok rooms=0`, `/api/feedback {"enabled":true}`, closure diff strictly `mapcro-web: +60.2 KiB` — `mapcro-server` unchanged; store **`v19`** floor **`18`** unchanged, `written_rows() == 42`, `.mapcro` v7 unchanged, newest pack **`6864-upgrades`**).
  - **GitHub `#61` Player Pause Edit Behavior (`d9c00cc..1b38663`, Neon high `0fb72b4d`, 6-round Fly DeepSeek adversarial CRDT audit → `APPROVE`; closed `#61`):**
    - Full scene editing while Player is paused (`liveScene` `placed: false` baseline + legacy normalization, deterministic `liveSceneStateId`/`liveWaveId`/`liveObjId` with `Restore`-before-`Set` zero-tombstone reuse, `Scene.clock`-scoped `fromPausedPlayer` overlay, `#55` objective health drag/`obj-menu`, `#16` tracking coexistence, Doorman doorway edits, `Save as scene` baking all edits + matching `Scene.clock` including builds-overflow fallback, explicit `Reset` undoable via `Ctrl+Z`, Play/scrub discarding temporary entity overrides while keeping live ink per D1 + `Replica::drop_history_for` pruning live entity undo/redo including `layer.ts` reload cleanup).
    - Hardened across 6 cross-family Fly DeepSeek rounds: `playFrom` / scene-mode Play clock-guard isolation, split ink vs doorway Erase preserving live-ink undo, remote wave drag previews across deterministic tombstones, `SetIf` tombstone key safety, no-op cross-timestamp guards, and self-healing lost-clock-race rollback (`Replica::take_undo_for` + ephemeral `take_confirmed_inverse` + `confirmedSceneClock` + `clearPauseOverridesOps` always clearing `SceneClock -> null`, handling live own-`Entry`, reconnect silent-cleanup exclusion, `Rebase`, and journal-restored pending edits with unified `Create`+`Restore` `Delete` gating; 28/28 `pause-edit.test.ts` + 9/9 `player-pause-edit.spec.ts`).
  - **Pass 007 Touch Edge-Viewport Fixes (`a39b72d..cbbf5d3`, Argon high `56da0872`, 2-round Fly DeepSeek audit → `APPROVE`):**
    - Fixed `615×344` Session Player `.p-top` `+73 px` horizontal overflow (`0 px` overflow across all 8 touch viewports), scoped short-landscape `.pl-tier-wrap` hide strictly to `:has(.games-open):has(.p-follow)` so non-Session + no-presenter keep `match-tier` visible, kept `"Full replay"` legible at `360×800` / `1024×768` (never `"F..."`), wired focus-on-open + single-layer `Escape` + input-safe `Escape` + auto-close across `games-sheet`, `PhoneSheet`, `SceneTree` drawer, `ReplayPicker`, `SkullRecap`, `dismissDisclosure`, and `dockEvents()`.
  - **Post-merge gates:** Fly (`mapcro-fly-1`): `just clippy` 0 warnings, `just test` (587 Rust workspace tests + 2 failpoints + 2×1000-seed sim + reader-check), `just web-test` **93/93 Vitest files / 1,111 passed**, `tsc --noEmit` 0 errors, `vite build` PASS. Local: combined Playwright E2E **115/115** (plus `5/5` on `playFrom` after explicit `0:40` row selector fix `f868e17`).
- **Exploratory QA Cycle 3 / Pass 008 (`43c6c9e`) & Pass 008 Finding #1 Fix (`c7c6461`, Argon `94608e9e`):**
  - Live prod verification against `f868e17` using `tools/qa-browser/` v1.7 across 6 isolated contexts (`0` console/page/network errors): **ALL Wave 1 + Wave 2 features PASSED** (`FM-130`, all 3 Pass 007 touch fixes + full dialog `Escape` sweep, `#55` objective health + `.mapcro` round-trip, `#16` hero tracking + Vision FOW anti-leak, `#61` pause-edit + Save as scene + D1 Play discard + view-only lock) plus both expanded stress charters (view-only Doorman doorways permissions and `offline on|off` durable queue reconnect). Added **`FM-142` (`#55`), `FM-143` (`#16`), `FM-144` (`#61`)** at `deep` → **74/74 web-testable rows = 100% `deep`** (76 total: 74 `deep`, 2 `auto-only`, 0 `smoke`, 0 `unmapped`). Captured concrete v1.7 Meta-Notes & v1.8 proposals in `docs/qa/passes/2026-11-27-pass-008-cycle3-waves12-v17.md`.
  - Pass 008 caught 1 `bug-minor` at `1440×900` (`speed-up` / `match-clock` `30 px` overlap when `#61` `Reset` + dirty `"• Save as scene"` appeared) → immediately fixed on Argon (`c7c6461`, `transport.css` `@container dock (width < 1040px)` tier + `880px` wrap threshold: `1440×900` stays single-row with `+42 px` / `+22 px` clearance, `0` overlaps across all 9 desktop viewports `1024×600..1920×1080`, verified `93/93` Vitest / `1,111` passed + `player-pause-edit` `10/10` + `player-transport-fit` + `phone-player` `61/61`) and deployed to prod.
- **Cleanup:** Fly host `mapcro-fly-1` destroyed cleanly (`fly-dispatch ls`: `used: 0`, `hosts: []`); all temporary Wave 1+2 / Pass 008 worktrees, branches, and subagents archived (`player-transport` `6ed0179` untouched).

## Deployed c9216f9: Wave 1 — `FM-130` Phone Scene Fit + `#55` Objective Health Editing + `#16` Hero Camera Tracking + QA Pass 007 & `qa-browser` v1.7 (web-only, zero schema/wire bump) — COMPLETE (2026-11-27, lead 2a42cd74)

- **Prod `web` runs `c9216f9`** (`infra` `63b60b2`, JS `/assets/index-C2ztUgS7.js`, CSS `/assets/index-9aNrQC-r.css`, `/healthz ok rooms=0`, `/api/feedback {"enabled":true}`, closure diff strictly `mapcro-web: +23.0 KiB`, store **`v19`** floor **`18`** unchanged, `written_rows() == 42`, newest pack **`6864-upgrades`**).
  - **Specs (`c50b4e2`, `#61` v2 `cb99620`):** Argon UX + architecture specs landed for `#55` (`docs/specs/objective-health-edit.md`), `#16` (`docs/specs/hero-camera-follow.md`), and `#61` (`docs/specs/player-pause-edit.md`, revised after Fly DeepSeek adversarial spec review caught 8 CRDT/lifecycle blockers `B1–B8` + 10 majors `M1–M10`).
  - **Exploratory QA Cycle 3 / Pass 007 (`9f2f411`) & `tools/qa-browser/` v1.7 (`71c580c`):** 9/9 live prod checks passed (`50c3041`: Doorman doorways R1+R2 on `142815246`, `.mapcro` v7 + TD-162, phone `44×44`, short-landscape elapsed clock, `FM-091`, Batches 1–3); added `FM-057` → **71/71 web-testable rows at 100% `deep`**; Goal 2 stress charters passed multi-user race + undo/reload and surfaced 3 touch edge-viewport findings (queued in Wave 2). Upgraded `tools/qa-browser/` to v1.7 (`click-at`/`rclick-at`/`dblclick-at`, `scrub`, `audit-layout`, `offline on|off`) via Fly DeepSeek.
  - **`FM-130` Phone Scene vertical fit (`2afec32`, Argon high `4f953fc6`, Fly DeepSeek Round 1 `REQUEST_CHANGES` → Round 2 `APPROVE`):** Eliminated `+112 px` / `+176 px` vertical overflow on `390×844` (`844/844`), `360×800` (`800/800`), and `768×1024`; single-row `.p-nav`, deduplicated `.map-controls` with working `<PlayerSheets />`, single-row horizontally scrollable `.p-tools` when `Edit` is open on match-saved Scenes, `phone-match` `stopFollowing`, separate matchless vs `:has(> .pl-bar)` portrait `.p-map` budgets.
  - **GitHub `#55` Objective health editing (`a7f2695`, Neon high `8ae85585`, Fly DeepSeek Round 1 caught `rows` `Op::Set` regression Blocker + 2 Majors → Round 2 `APPROVE`; closed `#55`):** Vertical drag (`>= 6 px`, `Shift` 5% snap, live `[data-adjusting="true"]` fill + `.obj-hp-dial` §4b readout, `0%` → Destroyed, upward drag revives, `< 6 px` toggle preserved) + right-click / `500 ms` long-press `obj-menu` presets & Patron Stage 1/2, using `Op::SetIf` CAS on `rows` (`33`) and `ObjectiveStatus` so concurrent `rows: 42` writers never regress.
  - **GitHub `#16` Hero minimap camera tracking (`8abd1ac`, Neon high `f2b6e45f`, Fly DeepSeek Round 1 caught `F` overlay blocklist + zoom rAF Majors → Round 2 `APPROVE`; closed `#16`):** Portrait dblclick, minimap token `400 ms` dbltap (`0` undo ops in Scenes), hover `F` hotkey (blocked over overlays without falling through to `followPresenter`), `hero-menu-track` + `hero-card-track`, free wheel & 2-finger pinch zoom while tracking, strict `playerPlace()` Vision FOW anti-leak, `.tok-track-ring` + dismissible `track-chip`, `trackedHero` in `view-state-ledger.ts`.
  - **Post-merge gates:** Fly (`mapcro-fly-1`, `performance-8x`): `just web-test` **92 files / 1,084 tests PASSED**, `just clippy` 0 warnings, `vite build` PASS. Local: combined Playwright E2E across 8 specs (`phone-player`, `phone`, `feedback`, `objective-health`, `objectives`, `hero-camera-follow`, `hero-focus`, `doorman-doors-scenes`) **96/96 PASSED**.
- **In flight (Wave 2, branched off `c9216f9`):**
  - GitHub `#61` Player Pause Edit (`feat-61-pause-edit`, Neon high `0fb72b4d`)
  - Pass 007 touch edge-viewport fixes (`pass007-touch-fixes`, Argon high `56da0872`)
  - Followed by Wave 2 deploy, live Exploratory QA Pass 008 using `tools/qa-browser/` v1.7, and `mapcro-fly-1` teardown.

## Deployed 50c3041: Straightforward Backlog & Tech-Debt Batch 3 (8 items, web-only, schema/wire/format-neutral) — COMPLETE (2026-11-25, lead 2a42cd74)

- **Prod `web` runs `50c3041`** (`infra` `21a0730`, JS `/assets/index-BPtA_SVm.js`, CSS `/assets/index-VJmreSPo.css`, `/healthz ok rooms=0`, store **`v19`** floor **`18`** unchanged, newest pack **`6864-upgrades`**).
  - **Batch 3 (`ccc7c21`, merged `50c3041`, Neon worker `d5afd13d`, Claude Opus 5.5 review `APPROVE` 0 Blockers / 0 Majors; 0 Rust files changed):**
    - `TD-12`: removed dead TypeScript (`ICON_HEALS`, `ICON_CRATES`, unused locals/imports) and permanently gated `"noUnusedLocals": true` in `web/tsconfig.json`.
    - Argon #8: Feedback dialog now offers saved scene match details (`source.match_id`, `t`, `tier`) on match-derived scenes while omitting match info on blank scenes (`feedback.ts`, `Board.tsx`, `feedback.spec.ts`).
    - Opus Batch 1 & 2 polish: `TD-14` overlapping hidden/visible timed marker hit-test pin (`Camps.tsx` / `objective-tips.test.ts`), `TD-7` `/@vite/client` ready probe + shorter per-attempt timeout (`solid-dev-warnings.spec.ts`), `"Follow again"` 5 s wait floor (`max(joined.at + REJOIN_MS, now + RECONNECT_MS)` in `follow.ts`), `FM-091` catalog-level entity decoding in `pack.ts` covering events/builds/tooltips, stale `--me` comment in `app.css`, and `F4` `!settled` presence guard in `host.ts`.
    - `TD-35`: `Player.tsx` `playFrom` sends live-layer `ensure` as its own transaction before copied drawings, and `core/session.ts` recognises refused `IdTaken` on deterministic live-layer creates across reloads.
    - `TD-64`: bounded wait on previous session's `ending` in `core/session.ts` with cleanup on all exit paths (passing `board-unmount.spec.ts` leaked-timer checks).
    - `TD-75`: cross-check test pinning `SWING_WINDOW` (`crates/replay/src/timeline.rs`) against `SWING_WINDOW_S` (`web/src/player/events.ts`).
    - `TD-111`: focus/visibility check clears stale `"Not sent"` strip dots once IndexedDB pending queues empty.
  - **Gate & deploy:** `just web-test` (`90/90` files, `1,071` passed, `tsc --noEmit` with `"noUnusedLocals": true` 0 errors), `just clippy` (0 warnings), `just test` (workspace + failpoints 2/2 + 2× 1,000 sim seeds + `reader-check` 40/40 boards), Chromium Playwright E2E (`66/66` across 11 specs). Strictly `mapcro-web`-only NixOS closure diff (`0` Rust crate rebuilds).
  - **Live prod verification (`https://mapcro.dmgdeadlock.com`):** `/healthz ok rooms=0`, blank scene Feedback had `0` match checkboxes, saved scene from `129738985` offered `Includes: match 129738985 at 10:00 (Full replay)`, `0` console/page errors.
- **Status:** All straightforward backlog & tech-debt items shipped across Batches 1–3 (`38b0099`, `09b9c79`, `ccc7c21`) — remaining items in `docs/backlog.md` / `docs/tech-debt.md` and open GitHub `feedback` issues (`#61`, `#55`, `#16`) are design, feature, policy, or hardware/Windows-verification work awaiting operator prioritization. All temporary worktrees, branches, workspaces, and subagents cleaned up (`player-transport` `6ed0179` remains untouched).

## Deployed 251f9d1: Straightforward Backlog & Tech-Debt Batches 1 + 2 (18 items, schema/wire/format-neutral) — COMPLETE (2026-11-25, lead 2a42cd74)

- **Prod `web` runs `251f9d1`** (`infra` `7955018`, JS `/assets/index-CzNrFP83.js`, CSS `/assets/index-VJmreSPo.css`, `/healthz ok rooms=0`, store **`v19`** floor **`18`** unchanged, newest pack **`6864-upgrades`**).
  - **Batch 1 (`38b0099`, merged `e73541a`, Neon worker `b6177d93`, Claude Opus 5.5 review `APPROVE` 0 Blockers / 0 Majors):**
    - `FM-091`: single-pass post-tokenization `decodeEntities` across ability/item tooltips (fixes Apollo `Riposte` Tier 3 `&amp;` across all deployed packs without re-extraction).
    - Scene note draft saved to previous scene on scene switch (`Board.tsx`, `note.spec.ts`).
    - Follower sees presenter's hovered teleporter pair (`Camps.tsx`, `map-furniture.spec.ts`).
    - Rift trooper hover priority ahead of rift marker + `TD-13` drop unused `HoverRef.part` (`HoverLabel.tsx`, wire compat preserved).
    - `HeroPicker` & `takenBy` use match player names (`Board.tsx`, `HeroPicker.tsx`).
    - Top-bar hover rings wear viewer's `--me` colour (`Board.tsx` `.app.board-app` & `.phone` roots).
    - Follow-across-restarts leftovers (`"Follow again"` `wasJoin` / `myPeer`, `followingHere()` `begun.seen` guard) + `justfile` `[positional-arguments]` e2e quoting.
    - `POST /api/feedback` malformed `match` returns `Invalid::Match` (`"the match details aren't valid"`).
    - `TD-6` unique extractor temp dir with `Drop`, `TD-7` Vite `--strictPort` retry + default upload limit, `TD-14` hidden cleared timed camp silence e2e, `TD-4` prod memory peak verification (`39.2 MB` RSS / `26.2 MB` anon vs `268.4 MB` cap, `0` OOM kills — historical peak was reclaimable page cache), stale `backlog.md` cleanup.
  - **Batch 2 (`09b9c79`, merged `49fd4fd` + docs `251f9d1`, Neon worker `16b2367c`, Claude Opus 5.5 review `APPROVE` 0 Blockers / 0 Majors, 0 file overlap with Batch 1):**
    - Adopted `rv_fuzz` (500 seeds = 60,000 steps) + `rv_chunk` wasm `changed`-diff fuzz tests (`crates/wasm/src/lib.rs`).
    - `TD-15`: raw `FieldValue` diffing & hoisted keys in `crates/replay/examples/heal_probe.rs`.
    - `TD-59` + `TD-62`: `POST /api/sessions/{s}/grants` returns live board `title` for pasted boards (`sessions.md` updated); failed tab edit withdraws newly created `201` grants only (never `200`).
    - `TD-150` + `TD-151` + `TD-153`: strip preserves active job on failed job fetch, ignores stale pre-open refusals for active board, and follow re-checks `canOpen` via one-shot `went`/`dropAllowed` so followers never jump back onto a revoked tab.
    - `TD-86` + `TD-159`: extracted leaf `web/src/core/txChunk.ts` and `web/src/mapstate/keys.ts`, breaking the `core/session.ts` ↔ `mapstate/undo.ts` circular import.
    - `TD-134`: detached touch cancel fallback to `svg` + 3 missing `touch-menu.spec.ts` rows.
    - Map-state `F4` (no-match presenter follow consistency), `holdsBuild` hero-change browser e2e (`scene-builds.spec.ts`), and `TD-100` (Patron Stage 2 independent of viewer `Health` toggle).
  - **Gates & deploy:** Batch 1 (`just clippy` 0 warnings, `just test` 581 workspace + failpoints + 2× 1000-seed sim + `reader-check` vs `539bbcd`, `just web-test` 89/89 / 1,054 passed, Chromium E2E 152/152) and Batch 2 (`just clippy` 0 warnings, `just test`, `just web-test` 90/90 / 1,063 passed, Chromium E2E 61/61). Strictly `mapcro`-only closure diff (`mapcro-server: +34.8 KiB` + updated `mapcro-web` & `mapcro-replay`).
  - **Live prod verification (`https://mapcro.dmgdeadlock.com`):** `/healthz ok rooms=0`, `POST /api/sessions/{s}/grants` returned `201` with live board `title`, malformed `POST /api/feedback` `match` returned `400 {"error":"the match details aren't valid"}`, and `129738985` at `20:00` Apollo `Riposte` Tier 3 rendered `"Bullet, Spirit & Melee Lifesteal"` (`HAS_RAW_AMP: false`, `HAS_DECODED: true`), `0` console/page errors.
- **Next (in flight):** **Batch 3 (`backlog-straightforward-3`, Neon worker `d5afd13d`)** covering `TD-12` (dead TS + gating `noUnusedLocals`), Argon #8 (Feedback match details from saved scenes), 6 Opus Batch 1/2 polish minors (`TD-14` hit-test pin, `TD-7` `/@vite/client` ready probe, `"Follow again"` 5 s wait floor, catalog label entity decoding, `--me` comment, `F4` `!settled` guard), `TD-35`, `TD-64`, `TD-75`, and `TD-111`.

## Deployed 539bbcd: Doorman Doorways Stage 3 / Release 2 (Scene Writer + manual Scene placement, store v19 floor 18, .mapcro v7) — COMPLETE (2026-11-24, lead 2a42cd74)

- **Prod `web` runs `539bbcd`** (`infra` `ba5c930`, JS `/assets/index-CiobRwlt.js`, CSS `/assets/index-VJmreSPo.css`, `/healthz ok`, store **`v19`**, `compat_floor = 18`, `PRAGMA integrity_check: ok`, newest asset pack **`6864-upgrades`** `pack_id: 62feb9ec...`).
  - **What shipped:** Flipped rows `40..=41` (`has_doors`, `doors`) to `Status::Live` (`written_rows() == 42`, `.mapcro` v7, `DOORS_WRITER = 19` floor `18`). Wired `Save scene`, `Retake`, `New scene` / `Duplicate`, `.mapcro` v7 export & TD-162 matchless import, and full manual Scene doorway UX (Doorman portrait/token `hero-menu` + empty-map `map-menu` 2-step placement, view-space token Door 1 offset, inert map handles while placing, `Select` live drag + drop commit with zero `Presence.drag` change, `Arrow` snap, `door-menu` link/unlink/sight-toggle/remove with Amendment #4 D5 fade on no-sight scenes, `Erase` + hover-`D`, `Ctrl+Z` undo/redo, `Op::SetIf` + `DoorIdentity` concurrent-edit safety, per-op `max_more_bytes` preflight, phone view-mode guards, `44×44` touch targets).
  - **Review & gates:** Independent Claude Opus 5.5 adversarial review (`antigravity-acp-2/claude-opus-5-5-medium`, 2 rounds) caught 3 Majors (M1 `SetIf` + `DoorIdentity`, M2 inert handles + view-space token offset, M3 uniform `rows: 42` + dormant-flag clear) + 6 Minors → unconditional **`APPROVE`** on `048f5bf`. **6/6** manual mutants killed (`100%`). Stage C gate: `just clippy` (0 warnings), `just test` (workspace + failpoints `2/2` + 2× 1,000-seed sim + `reader-check` vs `d1db21f`: `40 boards, 10,619 txs` byte-for-byte), `just web-test` (`89/89` Vitest / `1,053` passed, `0` TS errors), Chromium Playwright E2E (`189/189`), Firefox Android E2E (`52 passed, 22 skipped`).
  - **Live `v19 → v18` (`d1db21f`) binary rollback check:** Passed pixel-for-pixel against the exact deployed R1 Nix store binary & web bundle on a live `v19` SQLite DB (identical door coords & SVG link path, `schema_version=19` / `compat_floor=18` preserved untouched, R2 v7 export refused by R1 as `422 {"error":"newer"}`; documented cosmetic D5 no-sight fade downgrade in `docs/deploy.md`).
  - **Prod deploy & backup:** Mandatory online SQLite backup verified at `/var/lib/mapcro/mapcro.sqlite.pre-v19` (`32M`, `0600`, `PRAGMA integrity_check: ok`). Closure diff strictly mapcro-only (`DIFF: 15.4 KiB`; only `mapcro-replay.service` & `mapcro.service` restarted; `healthz-check.service` passed; `journalctl` confirmed `migrated database schema to=19` and all 10 asset packs indexed cleanly).
  - **Live prod verification (`https://mapcro.dmgdeadlock.com`):** Real 6v6 Doorman replay `142815246` (`format: 11`, `Full replay`) rendered pack icon `/packs/62feb9ec.../icons/doorman_doorway_psd.png`; `Save scene` at `t=200s` (linked pair, `doors: 2, links: 1, retakeCount: 0`) & `t=150s` (unpaired); `.mapcro` v7 export (`version: 7, rows: 42`) + TD-162 matchless import (`matches: []`) rendered doors with no match open; blank Scene manual placement → drag → `door-menu` D5 faded sight toggle → remove → `Ctrl+Z` undo passed with `0` console/page errors.
  - **Post-deploy locks & cleanup:** `just rows-lock` verified unchanged at **42 rows**; `justfile` `reader` bumped to **`539bbcd`**; `doorman-doors-r2` worktree, branch, Paseo workspace & agents cleaned up. (`player-transport` `6ed0179` remains untouched and unmerged per `memory/player-direction.md`.)
- **Next open backlog items:**
  - `FM-091` (`bug-minor` from QA Pass 006): decode HTML entities (`&amp;`, etc.) in ability upgrade tooltip text (Apollo `Riposte` Tier 3).
  - `FM-130` (`ux-rough` from QA Pass 005): Phone Session Scene with match loaded overflows vertically by `+112 px` (route to Argon if prioritized).

## Deployed d1db21f: Doorman Doorways Stage 2 / Release 1 (Player + Scene Reader, FORMAT 11, store v18 floor 16) + `desktop-v0.2.5` (2026-11-24, lead 2a42cd74)

- **Prod `web` runs `d1db21f`** (`infra` `8c6801d`, JS `/assets/index-DGspKEXZ.js`, CSS `/assets/index-7inpsUny.css`, `/healthz ok rooms=0`, store **`v18`**, `compat_floor = 16`, `PRAGMA integrity_check: ok`, newest asset pack **`6864-upgrades`** `pack_id: 62feb9ec...`).
  - Operator approved `"go with lean"` (`timeline::FORMAT = 11` + Argon's team-tinted rim & crisp off-white little door glyph).
  - **Review & gate:** Independent Claude Opus 5.5 adversarial review (`antigravity-acp-2/claude-opus-5-5-medium`, 2 rounds) caught M1 (short-span `DoorLink` `visionFade` leak on zoom-in) + 7 Minor/Nit hardening fixes → unconditional **`APPROVE`** on `a46fdc8`. **5/5** manual mutants killed; real 159 MB 6v6 replay `142815246.dem` verified (`match_142815246_has_doorman_doorways`, 24 doors = 10 pairs + 4 unpaired, `eclass == 88` FOW); full `just clippy`, `just test` (incl. `reader-check` vs `c94cdac`), `just web-test`, Chromium Playwright E2E (`doorman-doors` 4/4, `player-vision` 15/15, `phone-player` 57/57, `follow-matrix` 108/108) green.
  - **Closure diff strictly mapcro-only** (`DIFF: 94.2 KiB`; only `mapcro-replay.service` & `mapcro.service` restarted; `healthz-check.service` passed).
  - **Live prod verification (`142815246`):** Prod `mapcro-replay` fetched & parsed `142815246` into `format: 11` (`Full replay`). Verified `t=150s` unpaired Sapphire little door using pack icon `/packs/62feb9ec.../icons/doorman_doorway_psd.png`, `t=200s` linked pair + curved dashed link arc + `"Doorway"` hover with pair-wide highlight (`hotDoors: 2, hotLinks: 1`), `t=1430s` Vision (`all: 2, enemy: 0, own: 2`), dormant Scene writer (`retakeCount: 0, sceneDoors: 0`), `0` console/page errors.
  - **Post-deploy locks & desktop release:** `crates/schema/rows.lock` locked at **42 rows** (`has_doors`, `doors`), `justfile` `reader` bumped to **`d1db21f`**, and **`desktop-v0.2.5`** committed & tagged so `desktop.yml` publishes the `FORMAT = 11` desktop update.
- **Next (active now):** **Stage 3 (Release 2 — Scene Writer + manual Scene placement, `Status::Live`, store `v19` floor `18`, `.mapcro` v7)** on `doorman-doors-r2`.

## Deployed 7ad68f3: Player transport short-landscape elapsed-only clock (Option 1) + Doorman Stage 0 probe (`4817f46`) (2026-11-24, lead 2a42cd74)

- **Prod `web` runs `7ad68f3`** (`infra` `5af0948`, CSS `/assets/index-CYBqpk3k.css`, JS `/assets/index-pHZ7jrMg.js`, `/healthz ok rooms=0`, store **v17** floor **16**, `justfile` `reader := "c94cdac"`, newest asset pack **`6864-upgrades`** `pack_id: 62feb9ec...`).
  - Per operator + concierge confirmation (`2026-11-24`, Option 1), applied ONLY the elapsed-only clock on landscape phones `<= 700px` wide (`--clock-w: 44px`, `.clock-of { display: none }`) to `web/src/styles/transport.css` + the 2 speed-sync e2e assertions (`web/e2e/player-sidebar-speed.spec.ts`) and `.clock-of` Red→Green coverage (`web/e2e/phone-player.spec.ts`). Gated 72/72 Chromium + 5/5 Firefox Android; deployed strictly `mapcro-web-0.0.0` (`DIFF: 168 bytes`) and verified live on `615×344`, `667×375`, `844×390`, `390×844`. Stopped carrying `player-transport` (`6ed0179`) as held; its branch stays untouched and unmerged per `memory/player-direction.md`.
- **Doorman doorway indicators — Player + Scenes (`4817f46` Stage 0 DONE, Stage 1 DONE → ready for Stage 2):**
  - Operator requested little-door indicators ("like how they show up in game") in **both Player and Scenes**. Valve's `icons/doorman_doorway_psd` (`137×137`, white-alpha open door with doorknob & arrow; `.map_button.doorman_doorway` in `hud_minimap.vcss`) is already extracted in **all** deployed asset packs (`6860-*`, `6861-*`, `6864-upgrades`) — zero pack re-extraction needed.
  - **Stage 0 merged (`4817f46`):** `docs/research/doorman-doors.md`, `docs/research/README.md`, `crates/replay/examples/doorman_door_probe.rs` (0 clippy warnings). Confirmed non-pooled `CCitadel_DoorwayPortal`, exact skeleton origin + yaw, `m_iTeamNum`, `m_hLinkedDoorway`, deterministic `door1`/`door2` via `m_flCreateTime`, exact enemy LOS FOW in `CCitadelTeam.m_vecFOWEntities` (`m_eClass == 88` matched by live entity index; linked pairs flip in lockstep), ~3.2 KB raw JSON/match.
  - **Stage 1 merged (`docs/specs/doorman-doors.md` + Argon `docs/specs/doorman-doors-design.md`):** Little-door badge (`DOOR_R = 14 * k`, `DOOR_GLYPH = 21 * k`, upright, team-tinted rim + off-white door glyph, dashed unpaired Door 1 vs solid linked pair + curved dashed link arc, always-on without taking `Presence.layers` bit 7, `"Doorway"` §4b hover, `visionFade` in Player / D3 faded in Scenes), Scene placement via Doorman `hero-menu` + empty-map `map-menu` (zero toolbar bloat / zero phone height added), `Select` local drag + drop commit, `door-menu`, `Erase`, sequential `Doorway.id`, and two-release SQLite ladder (`DOORS_READER = 18` additive floor `16` → `DOORS_WRITER = 19` floor `18`, `.mapcro` v7).
  - **Next:** Awaiting operator's quick confirmation on `timeline::FORMAT` (`10 → 11` + `desktop-v0.2.5` vs optional in `10`) and Argon's little-door design before kicking off **Stage 2 (Release 1)** → **Stage 3 (Release 2)**.

## Deployed c8d5782: GitHub Feedback #62 (property-only ability upgrade tooltips) + pack `6864-upgrades` (2026-11-24, lead 2a42cd74)

- **Prod `web` runs `c8d5782`** (`infra` `4bdf782`, bundle `/assets/index-CYA9NFiz.js`, `/healthz ok rooms=0`).
  - **Asset pack `6864-upgrades` deployed & active** (`pack_id: 62feb9eca38f2d3ec082e5ce7b9bafe65dfd79fc9c270d86ff37ce33d1035826`, `client_version: 6864`, `769` blobs, 28 boon-data overlays + `vdata-6864`, zero skipped packs, `healthz-check.service` passed; symlinked locally under `~/.local/share/mapcro/packs/6864-upgrades`).
  - **Fix & audit:** Backwards-compatible `Tip::upgrade_props` (`format: 1`, populated on 69 abilities) + `upgradeLines` fallback formatting from `m_vecPropertyUpgrades`. Across all 600 tooltip records, **380/383** localized text-less tiers resolve cleanly (including all 4 Pocket abilities: Barrage, Flying Cloak, Enchanter's Satchel, Affliction; 3 remaining properties have no `_label` token in Deadlock's localization).
  - **Gate passed before merge:** `just clippy` (0 warnings after fixing 2 Rust 1.99 lints), `just test` (workspace + failpoints + 2,000 sim seeds + `reader-check` vs `c94cdac`), `just web-test` (88/88 files, 1,034 passed | 1 skipped), `vite build`, Chromium Playwright 19/19 (`player-tooltips`, `player-inspect`, `scene-builds`). Closure diff strictly mapcro-only (`DIFF: 1.62 KiB`).
  - **Live prod verification (`129738985`):** Hovered all **48 abilities** across all 12 heroes at `20:00` — **41** property-only tiers rendered cleanly (including `+1 Charges`, `-12s Cooldown`, `+16 Damage Per Second`, `+8m Dash Range`, `+1s Immobilize Duration`), **0 blank tiers out of 144**, **0 console/page errors**; visually verified screenshot and deleted temp file.
  - **Closed GitHub issue `#62`** as completed and cleaned up `feedback-62-ability-tooltips` worktree & remote branch.
- **Next in active queue:**
  - **Exploratory QA Cycle 2, Pass 006 — COMPLETE & MERGED (`docs/qa/passes/2026-11-24-pass-006-r3-tooltips-100pct-deep.md`):**
    - Verified all Goal 1 live prod items on `c8d5782` + pack `6864-upgrades` (`129738985`): Phase 5 R3 Group B (`1:00`, `10:30`, `11:30` `"Rift opens in 0:46"`, `12:40` Rift rings + 1-click camp revive & Rift swap, `31:20` Sapphire 3-revive Rejuv + 10 hero health arcs), `.mapcro` v6 (`rows: 40`) export + TD-162 matchless import, and Feedback `#62` `.gt-tier-props` tooltips (0 blank tiers).
    - Deepened all **14 remaining `smoke` rows → `deep`**, reaching **70 `deep` / 0 `smoke` / 2 `auto-only` / 0 `unmapped`** (**100% of web-testable rows**!) with 0 console/page/network errors.
    - Found 1 minor bug (`FM-091` `bug-minor`: raw `&amp;` HTML entity in Apollo `Riposte` T3 tooltip text, logged in `docs/backlog.md`).
    - Upgraded `tools/qa-browser/` to **v1.6** (`resize <tab> <WxH>` + composable `testid:` selector expansion) and logged Pass 006 retro in `docs/qa/process-log.md`.
  - **Doorman doorway indicators — Player + Scenes (2026-11-24, QUEUED & Stage 0 in progress):**
    - Operator greenlit Doorman doors in **both Player and Scenes** and asked to queue the work (`docs/backlog.md`).
    - Art already extracted in `6864-upgrades` (`icons/doorman_doorway_psd`).
    - Staged pipeline: Stage 0 demo probe on standard 6v6 Doorman replay `142815246` (`doorman-doors-probe`) → Stage 1 spec + Argon visual/Scene UX design → Stage 2 Release 1 (Player + Scene Reader `Status::Ahead`) → Stage 3 Release 2 (Scene Writer + manual Scene placement `Status::Live`, store `v18` floor `17`).
  - **Player transport short-landscape elapsed-only clock (2026-11-24, Option 1 — DEPLOYING):**
    - Per operator + concierge confirmation (`2026-11-24`), `player-transport` (`6ed0179`, 2026-11-16) was already superseded on 2026-11-18 by `player-alt-blend` (`web/src/styles/transport.css`, live on prod). Applied ONLY the remaining lean — elapsed-only clock on landscape phones `<= 700px` wide (`--clock-w: 44px`, `.clock-of { display: none }`) — plus the 2 extra speed-sync e2e assertions onto `transport.css` (`transport-short-landscape`, gated 72/72 Chromium + 5/5 Firefox Android). Stopped carrying `player-transport` as held; its branch remains untouched and unmerged per `memory/player-direction.md`.

## Deployed c94cdac: Map-state Phase 5, Release R3 (Writer B, store v17 floor 16, file v6) — Phase 5 COMPLETE (2026-11-24, lead 2a42cd74)

- **Prod `web` runs `c94cdac`** (`infra` `6b90446`, bundle `/assets/index-qKSeC2sg.js`, `/healthz ok rooms=0`).
  - **Store migrated cleanly to v17** (`Step::NeedsReader { reader: 16 }`, `compat_floor = 16`,
    `PRAGMA integrity_check: ok`; mandatory online SQLite backup verified at
    `/var/lib/mapcro/mapcro.sqlite.pre-v17`, `32M`, `0600 mapcro:mapcro`, `PRAGMA integrity_check: ok`).
  - **Closure diff strictly mapcro-only** (`DIFF: 1.80 KiB`; only `mapcro-server`, `mapcro-replay`,
    `mapcro-web`, `mapcro-stats`, and their systemd units changed; zero non-mapcro downtime;
    `healthz-check.service` passed; `journalctl` confirmed `migrated database schema to=17` and all
    9 asset packs indexed with zero errors; `mapcro-stats` 0 5xx / 0 abnormal WS closes / 0 OOM).
  - **Live prod verification (`129738985`):** `11:30` pre-live announced Rift (`Active`/`Destroyed`,
    0 rings, `"Rift opens in 0:46"`), `31:20` Sapphire 3-revive Rejuvenator HUD + 10 hero health
    arcs, 0 Retake buttons, `.mapcro` v6 export (`{ format: "mapcro-board", version: 6, rows: 40 }`),
    0 console/page errors.
  - **Full gate + Stage C3b rollback check passed before merge:** 4 rounds of independent adversarial
    review (`APPROVE`), 12/12 manual mutants killed, Stage C1 (590 workspace tests, 2,000 sim seeds,
    `reader-check` vs R2.1 `9d1f206`, 88/88 web suites / 1,032 passed), C2a Chromium 589/589, C2b
    Firefox Android 52/52, C3a NixOS VM test, C3b live walkthrough (`1:00`, `10:30`, `11:30`,
    `12:40`, `31:20`, 20-scene `.mapcro` v6 avg 3.15 ObjectiveStates/scene, TD-162 matchless
    import), and live R3 (`v17`) → R2.1 (`9d1f206`, `v16`) binary rollback check (pixel-identical
    rendering, `schema_version=17 / compat_floor=16` preserved untouched).
  - **Post-deploy locks updated:** `crates/schema/rows.lock` verified unchanged at all **40
    map-state rows**; `justfile` `reader` bumped to **`c94cdac`**. `map-state-r3-p5` worktree &
    branch cleaned up.
- **Next in active queue (resumed 2026-11-24, Antigravity/agy usage only):**
  1. **GitHub feedback `#62`** (`feedback-62-ability-tooltips`, `9a26449`): gate, re-extract asset
     pack with `upgrade_props` + boon-data, deploy web + pack, verify live, close `#62`.
  2. **Exploratory QA Cycle 2, Pass 006** (`qa-browser` v1.5, Neon medium): live prod verification
     of R3 + `#62` (`FM-091`) + deepen all 14 remaining `smoke` rows → 100% `deep` (`70/70`).
  3. **Held:** `player-transport` (`6ed0179`) stays held awaiting the operator's 2 answers.

## Paused (operator, 2026-11-23) [RESUMED 2026-11-24]

Paused per operator instruction relayed by the concierge (`84c1d783`, `2026-11-23 ~09:02 UTC`). All
workers are cleanly committed, pushed, and archived; zero mapcro processes or heavy jobs are running
on the box. Stay paused until the operator says resume.

### Production state
- **Prod `web` runs `9d1f206`** (Phase 5 **R2.1** web-only reader parity patch on top of R2 `01e29a8`;
  `infra` `0e11b50`, bundle `/assets/index-CwB4y3tj.js`, `/healthz ok rooms=0`).
  - Closure diff was strictly `mapcro-web-0.0.0` (`+168 bytes`, only `mapcro.service` restarted, zero
    DB/schema change, zero downtime for other services). Gated on 87/87 web unit test suites + 23/23
    targeted Chromium Playwright E2E + `healthz-check.service`.
  - Adds client reader parity (`codec.ts`, `scene.ts`, `Camps.tsx`, `Rift.tsx`, `scenes.ts`,
    `web/test/map-state-r2-1-reader.test.ts`) for R3's pre-live announced rift (`open === 0` slot-1
    site hash) and sparse `obj_health` unknown sentinel (`pct === -1`), making `9d1f206` the exact
    v16 rollback target for R3.
- **Database & locks:** Store **v16** (`compat_floor = 15`, `PRAGMA integrity_check: ok`; verified
  online backups `/var/lib/mapcro/mapcro.sqlite.pre-v15` and `pre-v16` on `web`).
  `crates/schema/rows.lock` stays locked at all **40 map-state rows**; `justfile` `reader` is bumped
  to **`9d1f206`** on `main` (`01117e2`, pushed to `origin/main` & `origin/dev`).
- **QA Pass 005 & `tools/qa-browser/` v1.5 landed on `main` (`c9e2559`, `b378bc3`):**
  - Verified **10/10** Goal 1 items live on prod `01e29a8` (Argon Phone `390×844` & `360×800`
    Feedback header fix, TD-117 owner/guest `mapcro://s/...` links, R2 Q2/Q3/Q5/Q7 + TD-161,
    `.mapcro` v5 export + TD-162 matchless import) and deepened 13 more `smoke` rows → `deep`.
    `docs/qa/feature-map.md` is now **56 `deep` / 14 `smoke` / 2 `auto-only` / 0 `unmapped`**.
  - Logged 1 non-blocking `ux-rough` finding (`FM-130`: stacked `.pl-bar.scene` + `.p-bar` vertical
    fold `+112 px` scrollable on match-loaded Phone Session Scene) in `docs/backlog.md`.
  - Upgraded `tools/qa-browser/` to v1.5 (`IGNORE_TESTIDS` applied before native button matching in
    `snapshot`; `--force` on `click`/`rclick`/`dblclick`).

### What is in flight (clean, committed, pushed — workers stopped & archived)
1. **Phase 5, Release R3 (Writer B, store v17 floor 16, file v6) — branch `map-state-r3-p5` (`5182161`,
   pushed to `origin/map-state-r3-p5`, worktree `/storage/projects/mapcro.worktrees/map-state-r3-p5`):**
   - Flips Group B rows `27..=39` (`has_camps`..`rejuv`) to `Status::Live` (all 40 rows live,
     `WRITTEN = 40`, `boardfile::READS = 6`, store step `16 -> 17` `NeedsReader { reader: 16 }`,
     completing Map-state Phase 5). Rebased cleanly onto `01117e2` (deployed R2.1 `9d1f206`).
   - **Independent adversarial review (`codex/gpt-6.2-astra` high, 4 rounds):** Caught stale payload
     clearing at `rows: 40`, per-op `max_more_bytes` shrink-before-grow ordering in Retake, pre-live
     rift announcement/countdown + rollback parity (resolved via R2.1), redo `has_*` flag atomicity,
     sparse `obj_health` unknown sentinel + rollback parity (resolved via R2.1), build-only Retake
     per-op budgeting, `needsBuilds` guard in `canRetake`, and `docs/deploy.md` copy-loss accuracy.
     Final verdict on `5182161`: **unconditional `APPROVE`**.
   - **Mutation pass:** **12/12 manual mutants killed (100%)**.
   - **Lead Stage C gate on `5182161` (in `/tmp/lead-gate`, paused cleanly right before Stage C3b):**
     - **Stage C1 PASS:** `just wasm && just ts` (0 diff, `rows.lock` untouched at 40 rows),
       `just clippy` (0 warnings), `just test` (590 workspace tests, failpoints 2/2, 2,000 sim seeds
       across `READS` & `deployed`, `just reader-check` vs deployed R2.1 `9d1f206`), `just web-test`
       (**88/88 files, 1,032 passed | 1 skipped, 0 TS errors**), `vite build`.
     - **Stage C2a PASS:** Full Chromium Playwright E2E **589 passed, 0 failed** (16 skipped).
     - **Stage C2b PASS:** Full Firefox Android Playwright E2E **52/52 passed** (exit 0; 51 passed +
       1 passed on retry after known TD-133 Firefox `boundingBox` hang, 22 skipped).
     - **Stage C3a PASS:** NixOS VM check (`.#checks.x86_64-linux.service` /
       `vm-test-run-mapcro-service.drv`) passed on first try.
     - **Remaining for R3:** Stage C3b live walkthrough on `129738985` + live R3 (`v17`) → R2.1
       (`9d1f206`, `v16`) binary rollback check, merge to `main`, mandatory `pre-v17` online SQLite
       backup, and deploy R3 (`v17`).
2. **GitHub feedback `#62` (missing ability upgrade tooltips — 405 property-only tiers) — branch
   `feedback-62-ability-tooltips` (`f12c28c`, pushed to `origin/feedback-62-ability-tooltips`,
   worktree `/storage/projects/mapcro.worktrees/feedback-62-ability-tooltips`):**
   - Operator approved `#62` via concierge. Implemented backwards-compatible `upgrade_props` in
     `crates/extract/src/tooltips.rs` (`TOOLTIP_FORMAT` stays `1`) + `m_vecPropertyUpgrades`
     fallback rendering (`upgradeLines` in `web/src/match/tooltips.ts` and `GameTooltip.tsx`) +
     `docs/research/README.md` note + Red→Green Rust & Vitest unit tests (`cargo test -p
     mapcro-extract`, `vitest run test/tooltips.test.ts`, `tsc --noEmit` all green).
   - **Remaining for `#62`:** Rebase onto post-R3 `main`, full Rust/web/Playwright tooltip gate,
     run `just extract` to re-extract the asset pack with `upgrade_props`, deploy updated web + pack
     to `web`, verify live on prod (`129738985`), and close GitHub issue `#62` as completed.
3. **Held / queued (not started):**
   - **Exploratory QA Cycle 2, Pass 006** (live prod R3 + `#62` tooltips + final 14 `smoke` → `deep`
     rows to reach 100% `deep` coverage).
   - **Pass 005 Finding #1 (`FM-130`, `ux-rough`):** Phone Session Scene vertical fold with match
     loaded (route to Argon if desired).
   - **`player-transport` (`6ed0179`, Astra):** still waiting on the operator's two questions — do
     not merge without operator approval.

### Exact resume order
1. **Complete Phase 5 R3 Stage C3b + deploy `v17` (`map-state-r3-p5` `5182161`):**
   - Run Stage C3b live walkthrough on cached `129738985` in `/tmp/lead-gate` (dismiss `JoinCard`
     via `[data-testid=join-card] input` + `button[type=submit]`, switch to Player, expand Match
     source if collapsed, load `129738985`): verify `1:00` camps/Mid-Boss/8 shops, `10:30` Urn,
     `11:30` pre-live announced Rift (lit + `"Rift opens in 0:46"`), `12:40` active Rift capture
     rings + 4 open shops + 1-click camp override, `31:20` Rejuvenator + Mid-Boss respawn, 20-scene
     `.mapcro` v6 (`version: 6, rows: 40`) record-count savings, TD-162 matchless import, and **live
     R3 (`v17`) → R2.1 (`9d1f206`, `v16`) binary rollback check** (using `/tmp/r2-1-bin/` if still
     present or rebuilding `9d1f206`; verify `schema_version=17, compat_floor=16` stays untouched
     and `11:30` announced rift + `12:40` + `31:20` render identically on R2.1). Visually inspect &
     delete `/tmp/r3-walkthrough/`.
   - Merge `map-state-r3-p5` to `main`, push `main`/`dev`, inspect Nix closure diff in
     `/tmp/infra-deploy` (mapcro-only), take **mandatory `/var/lib/mapcro/mapcro.sqlite.pre-v17`**
     online SQLite backup (`0600 mapcro:mapcro`, `PRAGMA integrity_check: ok`), run
     `just deploy web`, verify `migrated database schema to=17`, `schema_version=17`,
     `compat_floor=16`, `/healthz`, `mapcro-stats`, live prod browser smoke check (`version: 6,
     rows: 40`), commit/push `infra` `flake.lock`, verify `just rows-lock` unchanged (40 rows),
     bump `justfile` `reader` to deployed R3 commit, clean up `map-state-r3-p5` worktree/branch,
     and report Phase 5 completion to concierge.
2. **Land & deploy GitHub feedback `#62` (`feedback-62-ability-tooltips` `f12c28c`):**
   - Rebase onto post-R3 `main`, run `just clippy && just test && just web-test` + Chromium
     `e2e/player-tooltips.spec.ts`, run `just extract` and confirm zero blank property-only upgrade
     tiers in extracted `tooltips.json`, merge to `main`, push `main`/`dev`, deploy updated web
     build + asset pack to `web` (`docs/deploy.md`), verify live on prod (`129738985`), clean up
     worktree/branch, and close GitHub issue `#62` (`--reason completed`).
3. **Exploratory QA Cycle 2, Pass 006** on `qa-browser` v1.5 (live prod R3 + `#62` + final 14
   `smoke` rows → 100% `deep`), plus optional Argon polish for Pass 005 `FM-130`.

## Deployed 01e29a8: Map-state Phase 5, Release R2 (Writer A, store v16 floor 15) (2026-11-22, lead 2a42cd74)

- **Prod `web` runs 01e29a8** (infra `0329765`, bundle `/assets/index-B0Qo8onT.js`). Store migrated
  cleanly to **v16** (`Step::NeedsReader { reader: 15 }`, `compat_floor = 15`, zero SQL/DDL;
  `pre-v16` online SQLite backup verified `PRAGMA integrity_check: ok` at
  `/var/lib/mapcro/mapcro.sqlite.pre-v16`, 32M `0600 mapcro:mapcro`). Closure diff strictly
  mapcro-only (`+11.2 KiB`); only `mapcro.service` and `mapcro-replay.service` restarted.
- **Post-deploy locks updated:** `crates/schema/rows.lock` remains locked at all **40 map-state
  rows** (unchanged since R1); `justfile` `reader` bumped to `01e29a8` for R3 `reader-check`.
- **What shipped in R2 (`01e29a8`):**
  - **Group A rows `16..=26` flipped `Live`** (`WRITTEN = 27`, `boardfile::READS = 5`): saved
    replay scenes now write hero sight (`unseen`), CC (`cc`), elevation/zipline (`height`/`zipline`),
    exact two-edge lane splits (`Wave.more.edges`), and static death skulls (`skulls`), while Group B
    rows `27..=39` remain `Ahead`.
  - **Scene hero health arcs ON (Q3)** in `Tokens.tsx` / `shown.ts`, **TD-162** (`MapControls`,
    `VisionMark`, `useVisionKeys` active on matchless imported R2 scenes), **R2 copy
    materialization** for dropped Group B baselines (`scenes.ts`), compatible per-version `(version,
    rows)` `.mapcro` export headers (`v2/v3 -> 15`, `v4 -> 16`, `v5 -> 27`, `v6 -> 40`), Retake
    `max_more_bytes` preflight + authoritative `Op::Set` atomicity in `sceneGroup` + `decideStep`
    Group A capture redo hardening, and Astra's R1 `{written: 40/27, builds: false}` overflow fix.
    Logged **TD-164** for the two protocol-level Retake concurrency boundaries requiring a future
    Reader-first `Op::Require` / non-skipping `SetIf` op.
- **Preceding Stage A web-only deploy (`e5a5cff`, infra `8d0bc6b`, bundle `/assets/index-CTMzeswh.js`):**
  - **TD-117** re-enabled session `Open in app` (`mapcro://s/<session>?tab=<tab>#<token>` now that
    desktop 0.2.4 is shipped).
  - **Exploratory QA Pass 004** (live prod check of `e2438b4` using `129738985`, plus `qa-browser`
    v1.4 upgrade `6514610`) verified 15/16 Cycle 1 fixes and caught a prod-only Phone `390×844`
    Session Scene `.p-top` overflow with `Feedback` enabled; fixed by **Argon medium** (`fdc19da`,
    `d05f50d`) + Playwright regression tests in `feedback.spec.ts` (verified live on prod:
    `390/390`, `"Can edit"` unclipped `60 px`, `Feedback` icon `44×44` unclipped).
- **Review & verification for R2 (`01e29a8`):**
  - Independent adversarial review (`codex/gpt-6.2-astra` high, 5 rounds, zero Claude quota spent):
    caught real Retake `max_more_bytes` atomicity, legacy `(version, rows)` export header, remapped
    marker prefix, dormant-flag, and capture-redo edge bugs; final verdict **APPROVE WITH MINOR
    NOTES** (final 1-line note folded in `481ddf2`).
  - Worker Stage B (`1077a4ac`): `just wasm`/`just ts` (0 diff), `just clippy` (0 warnings),
    `just test` (574 workspace, failpoints 2/2, 1000-seed sims `READS` & `deployed`, `reader-check`
    vs R1 `e2438b4`: 40 boards / 10,211 txs byte-for-byte), `just web-test` (86/86 / 1,014 passed),
    **16/16 mutants killed (100%)**, and **live R2→R1 rollback DB check** (prebuilt R1 opened R2 v16
    DB cleanly and exported all Group A keys byte-for-byte).
  - Lead Stage C on merged tree (`01e29a8`): C1 Rust/sims/`reader-check`/`just web-test`/vite build
    all green; C2a Chromium e2e **585/585** (updated stale scalar `data-t` assertion in
    `replay.spec.ts` to R2 two-edge `data-amber`/`data-sapphire` in `58d46d2`); C2b Firefox Android
    e2e **51/52** (+ 2/3 repeat on `phone.spec.ts:135` confirming TD-133 flake); C3a NixOS VM check
    (`vm-test-run-mapcro-service`) passed; C3b live walkthrough on `129738985` visually verified all
    4 screenshots (health arcs, two-edge lanes, static skull, Vision filtering, v5 export, matchless
    TD-162 import).
  - Live prod check (re-verified after dev box reboot at ~10:01 UTC): journal confirmed `migrated
    database schema to=16`, all 9 packs indexed, `PRAGMA integrity_check: ok`, `schema_version=16`,
    `compat_floor=15`, `/healthz ok`, `mapcro-stats`: 0 5xx / 0 failures / 0 ops rejected / 0 OOM
    kills / RSS 16.3 MB; live browser check on cached `129738985` confirmed `tokHealth: 10`,
    two-edge lanes, `skulls: 1`, `.mapcro` export `{ version: 5, rows: 27 }`, 0 console/page errors.
- **Up next:**
  - **Map-state Phase 5, Release R3 (Writer B, store v17 floor 16):** flip Group B rows `27..=39` to
    `Status::Live`, `WRITTEN = 40`, `boardfile::READS = 6`, store step `16 -> 17`
    (`NeedsReader { reader: 16 }`), completing Map-state Phase 5!
  - **Exploratory QA Cycle 2, Pass 005:** live prod verification of R2 (scene health arcs, two-edge
    lanes, Vision/CC/movement, static skulls, matchless `.mapcro` v5 import TD-162, phone Session
    Scene with match + Feedback) + deepening remaining `smoke` rows in `docs/qa/feature-map.md`.
  - **GitHub feedback #62** (405 blank ability upgrade tiers): root-caused, still awaiting operator
    go-ahead.

## Deployed e2438b4: Map-state Phase 5, Release R1 (readers A & B Ahead, store v15) (2026-11-22, lead 2a42cd74)

- **Prod `web` runs e2438b4** (infra `f5b62b1`, bundle `/assets/index-Etbdjkg4.js`). Store migrated
  cleanly to **v15** (`Step::Additive`, floor stays 12, zero SQL/DDL; `pre-v15` backup taken at
  `/var/lib/mapcro/mapcro.sqlite.pre-v15`, 32M `0600`). Closure diff: `mapcro-server +23.5 KiB`,
  `mapcro-web +25.7 KiB` only; only `mapcro.service` and `mapcro-replay.service` restarted.
- **Post-deploy locks updated:** `just rows-lock` locked all **40 map-state rows** in
  `crates/schema/rows.lock` (+24 rows); `justfile` `reader` bumped to `e2438b4`.
- **What shipped:** Both Group A (rows 16–26: `has_sight`/`unseen`/`cc`/`height`/`zipline`,
  `has_lanes`/`edges`, `has_skulls`/`skulls`) and Group B (rows 27–39: `has_camps`/`camps`,
  `has_obj_health`/`obj_health`, `has_powerups`/`powerups`, `has_rifts`/`rifts`, `has_urn`/`urn`,
  `has_rejuv`/`rejuv`) readers + dormant capture/Retake/copy-filter + TD-108 file version table
  (`v3..=v6`, `READS == 4`) + TD-140/141/161/163. All 24 new rows remain `Status::Ahead` (`WRITTEN =
  16`), zero visible change on R1, scene hero health arcs kept OFF until R2.
- **Review & verification:**
  - Independent adversarial review (`codex/gpt-6.2-astra` high, 2 rounds, 8 real edge-case bugs
    caught and fixed, **56/56 mutants killed**, final verdict **APPROVE WITH MINOR NOTES**; 1
    nonblocking note for `{written: 40, builds: false}` queued for R2).
  - Full staged gate on merged tree (`1773529`): `just clippy` (0 warnings), `just test` (workspace
    cargo tests, failpoints 2/2, 1000-seed sims `READS` & `--admit deployed`, `just reader-check`),
    `just web-test` (85/85 Vitest suites / 996 passed, `tsc` 0 errors, zero diff on `web/src/gen`),
    Chromium e2e (578/578 + `laser-gestures` 18/18), Firefox Android e2e (52/52 + `phone follows`
    3/3), NixOS VM check (`vm-test-run-mapcro-service`, 15.46s), and R1 live walkthrough on
    `129738985` (4 screenshots visually inspected, 0 console/page errors).
  - Live prod check: journal confirmed `migrated database schema to=15`, all 9 packs indexed,
    `/healthz` `ok rooms=2`, live browser smoke check 0 console/warning/page/network errors,
    `mapcro-stats`: 0 5xx, 0 failures, 0 ops rejected, 0 OOM kills, server RSS 21.2 MB.
- **Up next (checking box slot with concierge first):**
  - **Map-state Phase 5, Release R2 (Writer A, store v16 floor 15):** flip Group A rows `16..=26` to
    `Status::Live`, enable Writer A (`WRITTEN = 27`, scene hero health arcs ON, Retake Group A, drop
    baseline copy materialization, TD-162, plus Astra's nonblocking `{written: 40, builds: false}`
    policy fix).
  - **TD-117** (`APP_OPENS_SESSIONS = true` + `header.spec.ts` / `open-link.spec.ts`): desktop 0.2.4
    out since 2026-11-17.
  - **Exploratory QA Cycle 2 (Pass 004+):** on `qa-browser` v1.3 against `e2438b4`, verifying the 16
    Cycle 1 fixes live + Phase 5 R1 + deepening remaining `smoke` rows.
  - **GitHub feedback #62** (405 blank ability upgrade tiers): root-caused, still awaiting operator
    go-ahead.

## Deployed a8f726a: Exploratory QA Cycle 1 fixes (Passes 1–3) & Argon responsive UI polish (2026-11-21, lead 2a42cd74)

- **Prod `web` runs a8f726a** (infra `9bfc723`, bundle `/assets/index-OWUYLE0p.js`). Store unchanged
  (v14, floor 12; `rows.lock` unchanged). Only `mapcro.service` and `mapcro-replay.service`
  restarted (+11.7 KiB on `mapcro-web`, zero downtime for other services on `web`).
- **What shipped (16 confirmed Exploratory QA Cycle 1 findings + Argon responsive design polish, all
  with fail-before-fix regression tests):**
  - **Pass 1 (`qa-p1-fixes`):** Localized Events `Ults` ability names + non-ult filtering via pack
    `buildCatalog` (documented in `docs/research/README.md`), tablet `1024×768 --touch` `.p-top`
    overflow fix, `1024×600` `Map layers` z-index + `--pop-max` scroll cap, desktop `800×600` header
    overflow fix, spec §4b `match-tier` hover text cleanup, and auto-dismissing stale `"Back to
    replay"` toasts on entering Player.
  - **Pass 2 (`qa-p2-fixes`):** `HeroPicker` §4b `title` fix + balanced-brace scanner in
    `labels.test.ts`, hiding `Copy` on revoked `ShareDialog` rows, and `"Link revoked"` copy + board
    DOM unmount behind `DeadLink` scrim on live revocation.
  - **Pass 3 (`qa-p3-fixes`):** Unnamed-scene `Scene “Scene 1”` fallback in Player→Scene handoff bar,
    `looksLikeDemo` before id validation in Landing & `AddGame`, `host.ts` `take()` guard on empty
    `matchId()`, and omitting `[1]`/`[2]`/`[3]` shortcut brackets in phone `Vision` `<select>`.
  - **Argon responsive UI polish (`qa-responsive-design`):** Narrow desktop (`1024×600`/`800×600`)
    stage breathing room + `--map-free-h`-bounded `All builds` layout (`1440×900` unchanged), phone
    (`390×844`) Scene shell `"Scene 1"` clearance + centered `.p-tools` + unclipped `role-chip`, and
    tablet `Scenes` drawer 48 px row height/gap. Before/after showcase at
    `/home/intendednull/concierge/artifacts/mapcro-qa-responsive/index.html`.
- **Gate & live check:** `just web-test` (85/85 Vitest suites, `tsc` 0 errors), full Chromium e2e
  (578 passed, 16 skipped), Firefox Android phone/tablet e2e (52 passed, 22 skipped). Live prod:
  `/healthz` `ok rooms=2`, `800×600` header `800/800` (`moreRight: 790`), 0 console/page/network
  errors; `mapcro-stats`: 0 5xx, 0 failures, 0 OOM kills, server RSS 18.5 MB, op ack p50 0.50 ms.
- **Next immediately in flight:**
  - **Map-state Phase 5 R1 (`map-state-p5`, `a85b890` + merged `main`):** Implemented (both readers
    A+B `Ahead`, store v15 additive floor 12, TD-108/140/141/163, 56/56 mutants killed) and
    **APPROVED WITH MINOR NOTES** by independent adversarial reviewer (`codex/gpt-6.2-astra` high
    `e88f1fbd`; 1 nonblocking note for `{written: 40, builds: false}` queued for R2). Starting full
    R1 staged gate + NixOS VM check + R1 walkthrough on `129738985`, then `pre-v15` SQLite backup,
    deploy R1, `just rows-lock` (40 rows) + `justfile` `reader` update, then Phase 5 R2.
  - **Exploratory QA Cycle 2 (Pass 004+):** Run on `qa-browser` v1.3 after Phase 5 R1 lands.
  - **TD-117** (`APP_OPENS_SESSIONS = true`): queued after Phase 5 R1.
  - **GitHub feedback #62** (405 blank ability upgrade tiers): root-caused, awaiting operator OK.

## Deployed 8c6ec5e: TD-145, hero undo/redo coherence (2026-11-21, lead 2a42cd74)

- **Prod `web` runs 8c6ec5e** (infra `ed63e47`, bundle `/assets/index-DYYoqXbF.js`). Store unchanged
  (v14, floor 12; `rows.lock` unchanged). Only `mapcro.service` and `mapcro-replay.service`
  restarted (+12.5 KiB on `mapcro-web`, zero downtime for other services on `web`).
- **What a coach gets:** undoing or redoing a hero pick or Retake across another editor's pick,
  Retake, or scene delete/restore keeps every hero slot whole with its own build, via replica-local
  `undo_as`/`redo_as` and `decideStep` (`web/src/mapstate/undo.ts`), with no wire or store change.
  TD-159 and TD-160 are logged for the `undo.ts` import cycle and silent no-op undo drops.
- **Verification:** prior merge gate (`8d7b834`: 571 e2e, Firefox 51, VM, reader-check) + two-person
  walkthrough on the clean merge (`c579a20`: all 6 UI sequences `(1)`, `(2)`, `(3)`, `(B1.1)`,
  `(B1.2)`, `(B1.3)` passed, 0 page errors, screenshot verified).
- **Live check & stats:** `/healthz` `ok rooms=2`; live browser check (create board, join, pick
  hero, undo, redo, switch to Player) passed with 0 console/page/network errors; `mapcro-stats` 0
  5xx, 0 failures, 0 OOM kills, server RSS peak 20.7 MB / anon 9.6 MB, op ack p50 0.50 ms.
- **In flight (Neon workers):**
  - **Map-state Phase 5:** plan revised & approved (`fd75dcd` on `map-state-p5`, Neon high
    `c9f973c3`); R1 (both readers A+B `Ahead`, store v15 additive, TD-108/140/141/163, marker
    clicks, dormant capture/Retake) is actively finishing on `map-state-p5` (Neon high `7957a71a`,
    revived after Paseo 0.17 restart at `24ba263`).
  - **Exploratory QA Loop** (new operator standing process, 2026-11-21): `tools/qa-browser/` v1.1,
    `docs/qa/README.md`, living `docs/qa/feature-map.md`, and `docs/qa/process-log.md`. Passes 001
    and 002 explored **48/72 rows** (`25 deep`, `23 smoke`, `24 auto-only`, `0 unmapped`) and found
    16 issues missed by automated e2e. `qa-p1-fixes` (Neon medium `a86939af`, revived after Paseo
    0.17 restart) is finishing the 6 non-design fixes + regression tests from Pass 001.
  - **Next:** merge & gate `qa-p1-fixes`, adversarial review & gate Phase 5 R1, apply `qa-browser`
    v1.2 + Pass 002 fixes + Pass 003, TD-117 (session Open in app), and GitHub feedback #62
    (405 blank ability upgrade tiers across 206 heroes; root-caused, awaiting operator OK).

## Paused (2026-11-19, operator: weekly usage at 97%)

- **Prod runs 04545be** (infra 064667d), store v14 floor 12, healthy. Nothing in flight; no heavy
  jobs queued. Main is f09c0c1.
- **Resume order:**
  1. **TD-145** (`td-145-undo`, ae6386b): reviewed, fixed, and gated on merge 8d7b834 (571 e2e,
     VM, reader-check, Firefox 51 passed). Left: the two-person walkthrough on the merge
     (`/tmp/td145/walk-merge.sh` via `tools/heavy.sh`), then merge, deploy (server and client
     together: the build id changes, old tabs see Update available), live check.
  2. **Phase 5:** plan on `map-state-p5` (1845dba). Send the operator's answers and the plan
     review's must-fixes (lead memory `map-state-spec.md`, 2026-11-18 entry) to an Opus high
     implementer to revise the plan, then build R1 (both readers).
  3. TD-117 (session Open in app) when desktop 0.2.4 has been out a while.

## Deployed 04545be: the Player transport, the operator's blend (2026-11-18, lead 9eb2516b)

- **Prod `web` runs 04545be** (infra 064667d). Store unchanged (v14, floor 12).
- **What a coach gets:** speed −, Back, Play, Forward, speed + with Play at the bar's centre, the
  source at the left, the clock and Save scene at the right. Portrait phones keep the speed list
  with Play centred. TD-121 (tools overflowing at 800 to 1024 px) is fixed.
- **The operator accepted these trade-offs:** a shorter timeline on landscape phones, two rows on
  landscape tablets, Play beside the timeline while the Laser or Edit rail is open, and smaller
  keys at 720 px tall or less (an 800×600 scene keeps a map of about 130 px).
- **Review (Opus medium) caught two blockers:** a tall, empty bar in Sandbox and a broken bar on a
  phone scene. Both are fixed, along with short windows clipping controls, with rows shown to fail
  without each fix. TD-155 to TD-158 are new.
- **Gate, in stages:** 571 e2e, VM, reader-check, and the walkthrough 10 of 10 on the merge.
  Firefox had one failure, "phone follows the presenter's replay time" (TD-133), then 16 of 16.
  Live check at 1440×900, 1024×600 and a phone: Play 0 px off centre, the key order right, play
  advances the clock, 0 page errors.
- **The other design branches stay unmerged** (`player-transport`, `player-alt-*`).
- **Next:** TD-145 (`td-145-undo`, Opus high: the client re-decides a hero record's undo or redo
  step through a replica-local `undo_as`/`redo_as`, no wire or store change), then phase 5.

## Deployed 6d62ad0: TD-119, a pick racing a Retake (2026-11-18, lead 9eb2516b)

- **Prod `web` runs 6d62ad0** (infra baeb540). Store unchanged (v14, floor 12). Client only.
- **What a coach gets:** when one editor picks a hero while another Retakes the scene, the slot
  ends whole, with whichever landed last: the picked hero with no build, or the match's hero with
  its whole build.
- **Adversarial review (Opus high):** no regression in the race. Its partial-build finding was
  reproduced and fixed. Two undo and redo sequences that mix builds were reproduced, are also on
  main's code, and are logged under TD-145, still open. **Fix TD-145 before phase 5:** phase 5's
  first new row makes Retake available on every scene that holds its heroes.
- **Gate, in stages:** clippy, tests, model-sim, Firefox 37 passed, VM, reader-check, and the
  two-person walkthrough in both orders on the merge. Two flakes, both added to TD-92: one Rust
  presence test (40 of 40 on repeat) and two laser rows (60 of 60 on repeat), so the final e2e run
  was 534 passed, 2 failed. Live walkthrough: 0 page errors, 0 5xx.
- **Next:** the Player blend (`player-blend-build`), then TD-145, then phase 5.

## Deployed 9b24876: TD-118, the session strip's smaller gaps (2026-11-18, lead 9eb2516b)

- **Prod `web` runs 9b24876** (infra d87eff6). Store unchanged (v14, floor 12). Client only.
- **What a coach gets:** a late joiner whose first tab is refused is asked for a name over No
  access, once. The open tab's chip keeps what its board says. A tab that doesn't answer is asked
  again with a backoff of 10 s up to 60 s, ended by an answer or the session's room reconnecting.
- **Review (Opus medium) caught a must-fix:** with a tab's owner link opened elsewhere, the open
  board's details went to the old key and the chip stuck on Sandbox. Fixed, with a row shown to
  fail without the fix. TD-150 to TD-153 are new.
- **Gate, run in stages** (operator's OK: one job hit the 2-hour background limit): 536 e2e, VM,
  reader-check. Firefox had one failure, "phone follows the presenter's replay time", a stall
  before any gesture (TD-133); it then passed 8 of 8 on this merge. Live session check: all true,
  0 page errors, 0 5xx.
- **Next:** TD-119 (`td-119-retake`), then the Player blend (`player-blend-build`). The operator
  accepted the blend's layout trade-offs. Phase 5 follows; TD-145 should be fixed before it.

## Deployed 9e07b5f: map-state phase 4, markers and bars (2026-11-18, lead 9eb2516b)

- **Prod `web` runs 9e07b5f** (infra fce2540). Store unchanged (v14, floor 12). Phase 4's renderer
  is done: tokens, markers and both top bars read `mapState()`, and `matchPreview` is gone.
- **Review (Opus medium):** no blocker. TD-142 is new (a scene's own name can't be renamed; only a
  hand-edited file reaches it). The 32 pins and the behaviour rows were run on main's code: 7 of 7.
- **Gate:** 533 e2e, VM, reader-check. Firefox passed with one flaky row (TD-133's stall, before
  any gesture). The walkthrough on prod is line for line the merged tree's; 0 page errors, 0 5xx.
- **Running next:** TD-119 (`td-119-retake`) and TD-118 (`td-118-strip`).
- **Waiting:** TD-117 (turn on a session tab's Open in app once desktop 0.2.4, published
  2026-11-17, has been out a while); the operator's Player direction (`player-alt-blend` and the
  other candidates, nothing merged); phase 5 (remaining rows), to confirm with the operator.

## Deployed 48cc8ad: TD-107, the long press on touch (2026-11-18, lead 9eb2516b)

- **Prod `web` runs 48cc8ad** (infra 2335139). Store unchanged (v14, floor 12).
- **What a coach gets:** in Select, a finger held still for 500 ms on or within 22 px of a comment,
  arrow or stroke opens the right-click menu. Comments and arrows have No colour. Menus on touch
  have 44 px rows and 40 px swatches.
- **Review (Opus medium) caught a must-fix:** a long press inside the comment being typed closed
  the editor and could delete the comment. Fixed, with a row shown to fail without the fix.
- **Gate:** 525 e2e, VM, reader-check. Firefox had one failure, `phone-player.spec.ts` "phone
  follows the presenter's replay time": it stalls 1 run in 8 on the branch and on main (TD-133).
  The touch rows pass 8 of 8 in Firefox. Live check with emulated touch in Chromium: all true.
- **Not checked:** a real phone. **The operator is asked to try a long press once in Firefox for
  Android** (TD-130).
- **Next:** phase 4's markers and bars (`ms-p4-markers`, reviewed, in its gate), then TD-117 and
  debt (TD-118, TD-119).

## Deployed ba36854: map-state phase 4, tokens (2026-11-18 ~03:50 UTC, lead 9eb2516b)

- **Prod `web` runs ba36854** (infra d07aaf9). The store is unchanged (v14, floor 12), so no
  backup and no `reader` bump.
- **What changed:** one `mapState()` in Board; the tokens read `HeroState` and `heroDraw` in Player
  and in scenes. A coach sees nothing new. The operator's faded-only rule is in `heroDraw`, but a
  scene has no per-team sight until phase 5, so only `shown.test.ts` holds it for now.
- **Review (Opus medium):** no blocker. The journal's reason for the one surviving mutant was
  corrected.
- **Gate:** 516 e2e, Firefox 29, VM, reader-check byte for byte. The walkthrough passed on the
  merged tree and on prod, with 0 page errors and 0 5xx.
- **Player alternatives:** the page is
  `/home/intendednull/concierge/artifacts/mapcro-player-alternatives/index.html`. The operator
  likes Astra's Shuttle Deck and Opus's Deck and asked for a middle ground, now being designed on
  `player-alt-blend`. **Nothing merges until the operator picks a direction**, `player-transport`
  included.

## Resumed (2026-11-18 ~00:20 UTC, lead 9eb2516b)

The operator lifted the pause (via the concierge). Astra's `player-transport` still waits on the
operator's two questions; don't merge it. Running:

- **Map-state phase 4, steps 2 and 3:**
  - TD-97's four e2e gaps first;
  - one `mapState()` in Board;
  - `Tokens.tsx` on `HeroState` and `heroDraw`;
  - the operator's faded-only rule.

  Opus high, worktree `ms-p4-tokens`. Markers and bars are the next unit.
- **TD-107** (long press for a placed thing's menu on touch) and "no colour" in that menu: Opus
  medium, worktree `touch-menu`.
- **TD-117:** desktop 0.2.4 (3e046c0, tag `desktop-v0.2.4`) carries the session-link parser.
  After it has been out a while (the updater moves installs on launch), set
  `APP_OPENS_SESSIONS = true`. Then `header.spec.ts` and `open-link.spec.ts` expect the session's
  link, with the token checked as the viewer's own.

Next after these: debt (TD-118, TD-119 first).

## PAUSED (2026-11-17 ~08:40 UTC, lead 9eb2516b): resume only when the operator says so

The operator (via the concierge) asked to pause after this cycle's in-flight work. Both build
units landed, and Astra's Player transport design pass finished. **Nothing is running.**

Astra's branch `player-transport` (tip 6ed0179, off 42480b0, not merged):
- Desktop: the timeline is on its own row above Back, brass Play, Forward, one speed stepper and
  the clock; the bar keeps 79 px reserved while it loads.
- Its 42 transport, dock and phone rows pass, and `player-dock.spec.ts`'s overlap rows are
  unchanged.
- Before/after at nine sizes: `/home/intendednull/concierge/artifacts/mapcro-player-transport/index.html`
  (screenshots are not committed).
- The design note is `docs/journal/2026-11-16-player-transport.md` on the branch.

**Prod `web` runs 4be082f** (infra b6892d5). The store is **v14, floor 12**. Backups on the box:
`/var/lib/mapcro/mapcro.sqlite.pre-v11`, `.pre-v12`, `.pre-v13` and `.pre-v14`. rows.lock is 16
rows, unchanged; the justfile `reader` is **4be082f** (reader-check green with it).

**This cycle's deploys:**
1. **9c213c3: sessions phase 5** (strip details, Load a game and New board, All games, the phone
   Games sheet, `mapcro://` session links, the people list's Session group). No store change.
   - Review (Opus medium): no correctness blocker. Fixed at review:
     - `job()` runs a load asked for meanwhile;
     - no strip re-ask while the page is hidden;
     - New board waits for a running Load a game;
     - the stray `mutants.out/` commit is removed and ignored.
   - **Held: a session tab's Open in app** (`APP_OPENS_SESSIONS = false`, TD-117). The released
     desktop app parses only `mapcro://b/`. To turn it on: a `desktop-v*` release with the new
     `link.rs`, out a while, then flip it, and `open-link.spec.ts` and `header.spec.ts` expect
     the session's link again.
   - `sessions-polish`'s late-joiner row raced the join card (it shows only while a board
     connects; a refused first tab never shows it). The row is fixed (fda23a3). The product gap
     is in TD-118: a late joiner on a refused tab isn't asked a name until a tab admits them.
   - Gate: 513 e2e, Firefox 29, VM, reader-check. Re-gate of the fixes: 847 unit, 91 affected
     e2e, the racy row 4/4. Prod check: tiers, Sandbox, dots, the Session group and follow
     across tabs, New board, and the phone sheet were all true; 0 page errors and 0 5xx.
2. **4be082f: map-state D2's writer, store v14 (floor 12).** A saved scene holds its own heroes
   (`has_heroes` Live); a board file holding it is version 4.
   - Accepted decisions:
     - a save that can't hold its heroes is refused, not saved through the roster;
     - Retake on a replay-sourced scene is offered only with the replay open.
   - Review (Opus high): no blocker. Docs were corrected: an app-made board keeps its random
     roster, and after a rollback a large copy is chunked, so only its state is refused. TD-119
     is new: a pick racing a Retake can give the picked hero the old hero's build.
   - Gate: 511 e2e, plus 2 load flakes rerun green. Firefox 29, VM, reader-check 98 own-hero
     transactions byte for byte. Walkthrough on the merged tree and on prod: all true.

**To resume, in order:**
1. **Astra's Player transport branch** (`player-transport`): the operator judges it. Two
   questions for them:
   - is the extra desktop dock height worth an unbroken timeline?
   - is elapsed-only time OK on the shortest landscape phones?
2. **Map-state phase 4:** `Tokens.tsx` reads `heroDraw`, with TD-97's four specs. Under Show last
   seen a scene draws only the faded hero (operator rule), so drop the ghost and flip
   `shown.test.ts`.
3. **Feedback follow-ups:**
   - TD-107: a touch (long-press) path for the placed-thing menu.
   - A colour can't go back to "no colour" except by undo.
4. **TD-117:** a desktop release carrying the session-link parser, then turn on a session tab's
   Open in app.
5. **Debt to weigh:**
   - TD-92 (load flakes);
   - TD-102 to TD-119, of which TD-118 (the late joiner's name, the strip's gaps) and TD-119
     (pick versus Retake) are the newest with user effect.

## Resumed (2026-11-16, lead 9eb2516b)

The operator said "We can resume". Running:

- **Map-state D2's writer, v14** (`NeedsReader { reader: 12 }`): Opus high, worktree `d2-writer`.
  The two must-fixes come first.
- **Sessions phase 5 (polish)**, plus following someone nobody follows yet: Opus medium,
  worktree `sessions-p5`.
- **An Astra (codex/gpt-6-astra, high) design pass on Player's transport controls** (play, speed,
  skip, scrubber, clock), asked for by the operator.
  - Paseo agent 6df03c7a, worktree `player-transport`.
  - It writes a design note and implements on the branch.
  - Screenshots go only to `/home/intendednull/concierge/artifacts/mapcro-player-transport/`.
  - It is a design pass for the operator to judge, not merged without their say.

Next in line: feedback follow-ups (TD-107, a touch path for the placed-thing menu).

## PAUSED (2026-11-15 ~07:50 UTC, lead 9eb2516b): resume only when the operator says so

The operator paused mapcro to save usage for their interview, Tue 2026-11-17 13:00 PT. Both
in-flight units landed first. **Nothing is running.** Every worktree is clean and merged into main,
and no agent is active. Prod watching may continue.

**Prod `web` runs 8efbfac** (infra 9d733b6). The store is **v13, floor 11**. Backups on the box:
`/var/lib/mapcro/mapcro.sqlite.pre-v11`, `.pre-v12` and `.pre-v13`. Main is 9a44b67.

- **Last deploy: feedback release 2,** the writer for #56 (scene names up to 48), #59 (a comment's
  side, via right-click), #60 (recolour comments, arrows and strokes). #56–#60 are closed.
  - Store step `Step::NeedsReader { reader }`; `SIDES_WRITER = 13`.
  - Reviewed (Opus medium): no blocker. Deploy docs fixed: the v12 rollback target is
    **18b41c6**, and a rolled-back build refuses its own export of a long name or side.
  - Gate: 505 e2e, VM, reader-check (134 long names, 87 sides, 377 colours byte for byte on
    v12). Firefox: one 412×915 load flake, 2/2 alone.
  - The walkthrough on the merged tree and a prod check (a 48-character name, seen by a second
    person and after a reload) are green; 0 5xx.
- **After the deploy:** rows.lock is 16 rows, unchanged; the justfile `reader` is **8efbfac**.

**Today's prod sequence:**
1. 91e81c2: mobile defaults and map-state release 2.
2. 3423072: map-state D4.
3. ae169e6: sessions phase 3.
4. ce1ec0c: feedback release 1, v11.
5. 3aa59af: map-state D2 reader, v12.
6. 18b41c6: sessions phase 4.
7. 8efbfac: feedback release 2, v13.

**To resume, in order:**
1. **Map-state D2's writer, v14 (`Step::NeedsReader { reader: 12 }`).** Branch from main. Fix the
   two must-fixes in docs/deploy.md's D2 writer steps first:
   - the "neither" save case: with the flag written, a save with no room stores neither heroes
     nor roster;
   - Retake's health tier check.
   Then the flip (the five tests that change on purpose are listed there), and `just rows-lock`.
   Map-state phase 4 continues after: `Tokens.tsx` reads `heroDraw`, with TD-97's four specs.
   **Operator rule:** under Show last seen, a scene draws only the faded hero, so drop the ghost
   and flip `shown.test.ts`.
2. **Sessions phase 5 (polish), spec §10.** Plus the unassigned item: following someone on
   another tab whom nobody follows yet (§8, the people list's "Session" group).
3. **Feedback follow-ups:**
   - TD-107: the placed-thing menu needs a touch (long-press) path.
   - A colour can't go back to "no colour" except by undo (review N4, design).
4. **Debt to weigh at the next deploy:** TD-92 (load flakes; many rows today), TD-102 (room-load
   RSS drift), TD-103 (metadata-tier health after a rollback), and TD-104 to TD-112.

**Process notes for the next lead:**
- **Models:** Opus 5.5 for implementers, designers and routine reviews (medium; high for store
  versions and sync). Fable only for the hardest tasks, with a reason. Run
  `concierge/bin/claude-sub-usage` before believing a "limit" 429.
- **Deploys:** use `/tmp/lead-deploy.sh` with `DEPLOY=1`. It needs the ssh wrapper at
  `/tmp/lead-sshwrap/ssh`; the runbook has how to recreate it if /tmp was wiped.
- **Gates:** the full gate is `/tmp/lead-gate-full.sh` (gate, Firefox, VM, reader-check). Wait on
  "reader-check exit", not on "ALL DONE", and never start a second one while one runs.
- **QA scripts** (scratch, recreate if /tmp was wiped): `/tmp/qa-r3`, `/tmp/qa-d4`, `/tmp/qa-fb1`
  and `/tmp/qa-sp3`. A local QA stack needs the replay worker.

## Deployed 18b41c6: sessions phase 4 (2026-11-15 ~06:40 UTC, lead 9eb2516b)

- **Prod `web` runs 18b41c6** (infra f25edfc). Follow across tabs:
  - A follower goes along tab to tab with the presenter (board mounted ~180 ms after the click).
  - "No access" on a tab the follower can't open.
  - Picking a tab stops the follow; "Follow again" resumes it.
  - A "Not sent" dot on a tab left with pending edits.
  - Store unchanged (v12).
- **Built by:** Fable (a3f5fd1), then finished by Opus high after the 429.
- **Review (Opus medium, adversarial and security):** the security core is sound. Three fixes:
  - The dot no longer clears falsely (`pendingCount` from the replica).
  - The reconnect wait for a presenter on another tab now starts at the loss.
  - Board-only people no longer learn a session tie: the server blanks `following`
    per reader, in `room.rs` `following_for`.
  - Nits are logged as TD-110 to TD-112.
- **Checks:**
  - Gate green on 18b41c6: 502 e2e, Firefox 27/27, VM, reader-check.
  - The lead's walkthrough: 7/7 switches followed; dead tab, pick and Follow again correct; 0
    errors.
  - Prod: 200 then 304 revalidation, Player and scenes fine, 0 5xx.
- **Open for phase 5 or later:** following someone on another tab whom nobody follows yet (the
  people list's "Session" group, spec §8). It is in neither phase's list.

## Operator decisions (2026-11-14, late, via the concierge)

- **Pause mapcro after the current units land:** feedback release 2 (v13) and the sessions phase
  4 finish, through gate, deploy and verification. Then stop the implementers, write handoffs,
  and stay paused until the operator says resume. Don't start D2's writer or any new unit. Each
  in-flight unit gets one independent Opus medium adversarial reviewer.
- **Show last seen in a scene:** a saved scene draws only the faded hero, with no last-seen marker.
  This overrides the lead's "both". Recorded in spec map-state.md §6 and in docs/backlog.md, for
  when `Tokens.tsx` reads `heroDraw`.

## Deployed 3aa59af: map-state D2 reader, store v12 (2026-11-15 ~02:10 UTC, lead 9eb2516b)

- **Prod `web` runs 3aa59af** (infra d42ebe6). The store reads `schema_version 12`,
  `compat_floor 9`. Backup: `/var/lib/mapcro/mapcro.sqlite.pre-v12` (it was at v11, integrity ok).
  - `has_heroes` lands `Ahead`; the writer is dormant.
  - Scenes without the flag behave as on main.
  - Metadata-tier saves store no health (TD-103: after a rollback, the stat calculator sees full
    health).
- **Review (Opus high):** no blocker. Docs corrected; the admission test now
  covers every entity.
- **Must fix before D2's writer** (recorded in deploy.md's writer steps):
  - The "neither" save case: with the flag written, a save without room stores neither the
    heroes nor the roster.
  - Retake's health tier check.
- **Checks:**
  - Gate green: 486 e2e, Firefox 27/27, VM, reader-check.
  - QA locally and on prod (scene save, copy and ▶, Player, the D4 respawn label).
  - Stats: 0 5xx.
- **After deploy:** rows.lock is 16 rows (`has_heroes`); the justfile `reader` is 3aa59af
  (86d619a); the backup ref `map-state-d2-pre-rebase` is deleted.
- **Next:**
  - Feedback writer v13 (floor 11): Opus high, merging main.
  - Sessions phase 4 finish: Opus high.
  - D2's writer: v14, `reader: 12`, after feedback's v13. Fix the two must-fixes first.

## Fable limit reached (2026-11-15 ~00:20 UTC, lead 9eb2516b)

- **Correction (concierge):** Fable was not out. `bin/claude-sub-usage` showed its 7-day window
  at 2% after an operator reset. Check that tool before reporting a limit. The streams stay on
  Opus per the operator's rule.
- Both Fable sessions stopped with a 429 ("You've reached your Fable limit"). Every stream is on
  Opus now:
  - **Feedback release 2** (writer, v12-or-v13, floor 11): fresh Opus high on `feedback-56-60`.
    The Fable session had only merged main; nothing was lost.
  - **Sessions phase 4:** built by Fable (a3f5fd1). Its last batch was green: units, 24/24
    mutants, interop against ae169e6, and the walkthrough. I committed its two uncommitted test
    edits as WIP (0a555e9). A fresh Opus high implementer finishes it: merge main, full checks,
    e2e mutants and the journal. Scratch is in `~/.cache/mapcro-sp4-scratch/`.
  - **Map-state D2 reader (v12):** Opus high, unaffected.

## Deployed ce1ec0c: feedback release 1, store v11 (2026-11-14 ~23:58 UTC, lead 9eb2516b)

- **Prod `web` runs ce1ec0c** (infra 50dbf7e). The store reads `schema_version 11`,
  `compat_floor 9` on the box. Backup: `/var/lib/mapcro/mapcro.sqlite.pre-v11`, integrity ok.
  - Reader for #56 (scene names up to 48), #59 (a callout's side) and #60 (stroke colour): all
    `Ahead`, written by no client.
  - #57: Player shows events, a scene shows its note, and the sidebar tabs are gone.
  - #58: speed − and +; upright phones keep the list.
  - #57 and #58 are closed.
- **Checks:**
  - Gate green: 484 e2e, VM, and reader-check (40 boards byte for byte).
  - Firefox: one 412×915 timeout, then 2/2 alone.
  - QA locally and on prod: events vs note by mode, speeds 1→8→0.5 with ends disabled, 390 list
    and 844 landscape buttons, no errors.
  - Stats: 0 5xx.
- **After deploy:** `just rows-lock` is unchanged (15 rows), and the justfile `reader` is ce1ec0c
  (d75f745).
- **Store numbers:** map-state D2's reader is **v12**; a fresh Opus high implementer is rebasing it
  onto main. Feedback's writer (release 2, started) is **v13**, floor 11 via
  `Step::NeedsReader { reader: 11 }`. D2's writer comes after (probably v14, `reader: 12`).
- **Running:** sessions phase 4 (Fable high, started before the model rule), feedback release 2
  (same Fable session, ~470k), and D2's reader (Opus high).

## Working rule: models for spawns (operator via the concierge, 2026-11-14 evening)

- **Opus 5.5** for implementers, designers and routine reviews and QA: medium by default, high
  only where clearly warranted.
- **Fable 5.2** only for genuinely hardest tasks, with a one-line reason in the brief.
- **Design and UX** still go only to Argon, Astra, Sol (small tasks), Fable or Opus.
- **From the next spawn.** Running sessions finish their current unit: the sessions phase 4
  implementer (started on Fable high just before this) runs to its phase boundary. Map-state D2's
  next implementer and sessions phase 5 go to Opus.

## Deployed ae169e6: sessions phase 3 (2026-11-14 ~22:20 UTC, lead 9eb2516b)

- **Prod `web` runs ae169e6** (infra 44744b3). Sessions phase 3:
  - Tab switches without a board pool (paint-first).
  - Per-tab layers.
  - Edits in flight at a switch still land.
  - Timeline revalidation through `X-Mapcro-Timeline` / `X-Mapcro-Held`.
  - Store unchanged (v10).
- **Reviews:** adversarial ×2 and security. The first review's Caddy "blocker" didn't reproduce:
  the server compresses the route itself, so `encode` skips it. The custom headers were kept as
  hardening, with a real-Caddy test of both cases.
- **Gate:** green apart from load flakes that passed alone (TD-92).
  - VM test and reader-check passed.
  - The loaded-room RSS bound was raised from 7,000 to 9,000: ~5,900 alone on main, over 7,000
    under load (TD-102).
- **Checks after deploy:**
  - The walkthrough on the gate tree: 9/9 switches as left, 304s, no errors.
  - On prod: 200 zstd with the validator, then 304 with `X-Mapcro-Held`; stats 0 5xx.
- **Phases 4–5 go to a fresh implementer.** The phase 3 agent ended at ~540k context. Its
  journal is `docs/journal/2026-11-14-sessions-build.md`; open phase-4 checks are in spec §10.
- **Next:** feedback release 1 merges main (Board.tsx conflict), then gate (VM, reader-check),
  backup `pre-v11`, deploy, then bump the justfile `reader`.

## Deployed 3423072 (2026-11-14 ~20:40 UTC, lead 9eb2516b)

- **Prod `web` runs 3423072** (infra 84debc0): map-state D4, so a new scene's dead hero keeps its
  respawn time, and Player's state is read lazily. Client only, store v10.
- **Checks:**
  - Gate on 44aa4a3 green (470 e2e); Firefox 27/27.
  - QA on the real replay, locally and on prod: dead at 6:00, the saved scene shows a dark token
    with a timed label, not "unset"; no errors.
  - Stats: 0 5xx, 0 failures.
- **QA script gotchas:** a QA runner needs the replay worker too (`/tmp/qa-r3/run.sh` has it).
  Player marks the dead in the top bar (`.tb-player.dead`), not on map tokens.
- **Feedback release 1** (b0ee0f6): review found no blocker and the reader is rollback-safe. It
  now merges main and fixes the phone speed test, the note unmount under a typing follower, and
  focus at the speed ends. Then gate (server change: VM test, reader-check, backup `pre-v11`).
- **Sessions p3:** re-review fixes in progress (quick-switch ink, nav reset, flaky opaque-tag
  assert, stale-copy scene reset, 5xx as unknown).
- **Store order:** feedback v11 reader → v12/v13 for D2's reader and feedback's writer, whichever
  is ready first. Writer floors come from `Step::NeedsReader { reader }` (feedback release 2).

## In flight (2026-11-14 ~17:45 UTC, lead 9eb2516b)

- **D4 gate:** `/tmp/lead-gate` at 44aa4a3 = main 6d36aee + map-state-p3 1694b2a (D4: a new scene's
  dead hero keeps its respawn time). Client only. Reviewed by a fresh Fable: S2/S3/N2/N3 fixed, N1
  and N4 are TD-99 and TD-100. Then QA (a dead hero's "respawn 0:05" in a new scene), deploy.
- **D2** (`map-state-d2` 1860187, the `has_heroes` reader, writer dormant): the old implementer
  stopped at ~590k context. Handoff is at the top of the map-state journal on that branch; the
  rebased full run's result is in `/tmp/ms-d2/summaryK`. Store **v12** (after feedback's v11);
  the writer flip is probably v14. A fresh Fable high implementer takes it once v11 is on main.
  Delete the backup ref `map-state-d2-pre-rebase` once the rebased branch is accepted.
- **Sessions p3:** the adversarial review's B1 blocker (Caddy `encode` rewrites the ETag, so 304s
  never match) is being fixed with X-Mapcro validator headers and a real-Caddy test. S1 (lead):
  a tab switch is not a new session for stale ink. Follow row is written to spec §6.2 as it stands.
- **Feedback release 1:** checks queued (full e2e, mutation run, walkthrough).
- **Operator question open:** under Show last seen, should a scene draw both the faded hero and
  its ghost? The lead's call (both) stands until answered.

## Deployed 91e81c2 (2026-11-14 17:11 UTC, lead 9eb2516b)

- **Prod `web` runs 91e81c2** (infra 8985bca). The release is mobile defaults (ad60722) and
  map-state release 2 (e1d7796): Player's frame on three clocks (phase 3, TD-50), and scene copies
  keep their source and ▶ chip. Client only, store still v10, no backup needed.
- **Checks:**
  - Gate on 5e966b0 green, after one vitest load flake.
  - Firefox phone run: 26 passed, plus one 1024×768 load flake that passed 3/3 alone (TD-92).
  - Browser QA locally and on prod (phones, tablet, Player plays, the copy's ▶ chip, no errors).
  - Prod stats after deploy: 0 5xx, 0 failures.
- **Deploy gotcha:** the ssh agent no longer holds the infra key, so `just deploy web` was refused
  (publickey). Fix: run it as
  `nix develop -c bash -c 'export PATH=/tmp/lead-sshwrap:$PATH; just deploy web'`, where
  `/tmp/lead-sshwrap/ssh` execs ssh with `-i ~/.ssh/id_infra_2026 -o IdentitiesOnly=yes`.
- **Next:**
  - D4 candidate: map-state-p3 merges main and resolves the cherry-pick conflicts.
  - Sessions phase 3 (f5c0a1e): security review clean (L1–L3 optional); adversarial review
    running.
  - Feedback release 1: its checks are queued.

## Resumed after the Paseo restart (2026-11-14 ~13:50 UTC, lead 9eb2516b)

- **Lead gate** rerun on 5e966b0, detached via `/tmp/lead-gate-run.sh` (logs `/tmp/lead-gate.log`,
  `/tmp/lead-ff.log`; "ALL DONE" at the end).
- **tools/box-busy.sh** now asks `box-state` first (c22b731); exit 0 means busy.
- **Implementers resumed** (same sessions) with heavy jobs detached through heavy.sh.
- **Lead calls on their questions:**
  - *Feedback:* narrow phones keep the speed list (backlog follow-up); the tick test change is
    OK; the justfile `reader` stays e878c30 until v11 deploys; v11 and v12 belong to feedback.
  - *Map-state:* D2 goes into phase 4 with its edit (the picker writes the scene's state, and
    Save stops rewriting the roster); capture stops writing health Player doesn't hold;
    a scene draws the faded hero and its ghost; source-less scenes keep the open match's names
    (D1 note).
  - *Sessions:* its two questions become phase 4 checks.
  - The operator may override any of these.

## Paused for the Paseo daemon restart (2026-11-14 ~13:45 UTC, lead 9eb2516b)

The concierge asked for a safe checkpoint: the restart ends every agent process and background
job. Nothing is deployed or half-deployed. Prod is still **baddb20** (store v10).

- **Lead gate stopped mid-e2e.** `/tmp/lead-gate` at 5e966b0 (main + ad60722 mobile defaults +
  e1d7796 map-state release 2) passed clippy, test and web-test. It was stopped during `just e2e`
  with load ~53, mostly Adora's selftest e2e (`adora-scratch-*/selftest-A`, which `box-busy.sh`
  doesn't match yet). **Rerun the whole gate** (`bash /tmp/lead-gate.sh`), then the Firefox run,
  then browser QA, merge and deploy, as in the section below.
- **Queued heavy jobs cancelled** (none had started): feedback's full e2e (`/tmp/fb5660-e2e3.sh`)
  and then its mutation run; sessions' `/tmp/sp3-batch6.sh` (it grabbed the lock as the gate
  released it and was killed in its first seconds); map-state's vitest rerun
  (`/tmp/ms-p3-qa/jobB2.sh`) and calm-box perf rounds (`/tmp/ms-p4/jobE.sh`). Each implementer
  was told to commit (WIP is fine) and write a "Resume after restart" section in its branch
  journal. **All three checkpointed, worktrees clean, nothing queued.** Tips: map-state-p3
  **59efdec**, map-state-r2 **e1d7796**, sessions-p3 **958638b**, feedback-56-60 **bccfa8f**,
  mobile-defaults **ad60722**. Each branch journal's "Resume after restart" lists its reruns.
- **Per stream, after the restart:**
  - *map-state:* rerun `/tmp/ms-p3-qa/jobB2.sh` (cda86fb perf, still held, no worse so far)
    and `/tmp/ms-p4/jobE.sh` (full vitest on 674fca5+). Phase 4 sits at its release boundary D4
    (ca0b0f2, a dead hero's respawn time, no row, no store bump). Open for the operator: D2 must
    ship with its edit (the picker writes the roster), metadata-tier health on Save, a scene's
    last-seen ghost, and whether source-less scenes keep the open match's names.
  - *sessions:* run `/tmp/sp3-batch6.sh` alone and detached (~50 min; copy in
    `~/.cache/mapcro-sp3-scratch/`). Pool stays removed (66–80 ms drawn, bar ~80). Then a review
    and a security review before release.
  - *feedback:* release 1 (reader, store v11 floor 9, plus #57/#58) needs the full e2e, the
    mutation run, a walkthrough and a main merge. Lead calls owed: narrow phones keep the speed
    list under 390 px; a changed tick-hover test; v11/v12 belong to this stream, so others follow;
    the justfile `reader` stays e878c30 (baddb20 has no store change).
- **Resume order:** (1) the lead gate on 5e966b0, then QA, merge and deploy; (2) a fresh Fable high
  implementer per stream, briefed with its branch journal's resume section; each reruns its
  cancelled jobs through `tools/heavy.sh`.
- **Box-busy gap:** add Adora's selftest e2e to `tools/box-busy.sh` (or rely on the load ≥12 check,
  which caught it here only because load was high).

## State (2026-11-14 ~12:30 UTC, lead 9eb2516b, before compacting)

- **Prod:** `web` runs **baddb20** (infra a1a28bb), store v10. That's #54 (a scene copy keeps its
  ink and note; a copy too big for the board is refused whole). #49 and #54 are closed.
- **In the gate now:** `/tmp/lead-gate` at **5e966b0**, which is main 5ed22f5 + **ad60722**
  (mobile defaults) + **e1d7796** (map-state release 2: phase 3 step 1 and copies carry `source`).
  Both are client-only.
  - The full gate logs to `/tmp/lead-gate.log`; then `just e2e-firefox` logs to `/tmp/lead-ff.log`.
    It ends with "vm exit skipped".
  - Then: browser QA (phone 344×615, 615×344 and a 1024×768 tablet; a scene copy's ▶ chip; Player
    plays), merge both branches to main (`mobile-defaults`, `map-state-r2`), deploy, report.
  - No schema change, so no backup is needed.
- **Implementers running** (harness subagents; they report to this session):
  - **map-state** (Fable high, worktree `map-state-p3`): the interleaved perf test of the held
    **cda86fb** (phase 3 rest), a map-DOM control walk, a TD row for 4 missed e2e mutants (TD-97+),
    then phase 4 to its first release boundary.
  - **sessions phase 3** (Fable high, `sessions-p3`): six items to finish phase 3.
    - The pool stays removed if a "left earlier" switch draws in ≤ ~80 ms with the paint-first
      change.
    - A tab remembers layers and Vision only once you set them there.
    - Kill the missed server mutant, run the browser mutant, the walkthrough and the full e2e.
    - Its TD rows are TD-93..96.
  - **feedback #56–#60** (Fable high, `feedback-56-60`): release 1 is the reader (a scene-name
    limit of 48, the callout side, recolour) plus #57 (no events list in scenes; scene notes
    hidden in Player) and #58 (−/+ speed). Release 2 is the writer.
  - **Done:** mobile defaults (ad60722, in the gate).
- **Process, all 2026-11-14:**
  - `tools/heavy.sh` queues mapcro heavy jobs, and `tools/box-busy.sh` waits for Adora. The
    lead's deploy builds skip the queue but wait for box-busy.
  - Implementers run to the end of a scoped task, with no context cutoff.
  - Fable implementers while the tokens last.
  - The vanished `target/` dirs were the operator's one-off cleanup; rebuild them.
  - A single rustc SIGSEGV gets one retry (ISS-013).
- **Waiting on the operator:** whether to set up the `mapcro-perf` Fly Sprite as an off-box e2e
  runner (the queue makes each heavy run wait 30–50 min).
- **Answered:** the home page shows "Get the Windows/Linux app" on those systems (checked on prod).

## Working rule: let agents finish (operator, 2026-11-14)

- **No context cutoff for implementers.** The operator: "I don't think we need to be cutting off
  sessions early ... let them complete their tasks before we handoff to a new agent ... we'll have
  to re-read a lot of the tokens anyway ... we control how big that context gets by just giving
  them reasonable tasks."
- **Scope each brief to one reviewable unit with a clear stop** (one release, or one phase up to
  its release boundary), and let the agent run to it. Hand off only when the task is done, or the
  agent truly can't continue.
- **Why:** on 2026-11-14 several agents stopped at ~250k mid-verification. Each fresh agent re-read
  the same context, and work was left half-checked.

## State (2026-11-14 ~06:00 UTC, lead 9eb2516b)

- **Prod:** `web` runs **e878c30** (infra 0deb3a3), **schema v10, floor 9**: map-state phase 2.
  Scenes keep every hero's build, and the scene viewer's build dropdowns, All builds and hold-Tab
  work as in Player. **#49 is closed.**
  - Old scenes get builds with Retake while their match is open.
  - There are no whole-board copies on the edit path any more (drag 5.09 → 0.05 ms at 3 KB per hero).
  - The pre-v10 backup is `/var/lib/mapcro/mapcro.sqlite.pre-v10`. The rollback target is 1dcbd31 only.
  - Checks:
    - an adversarial review said safe, with four can-follow findings, now in the backlog;
    - the gate (464/0), `reader-check`, the VM test;
    - a dev database copy (91 boards) on v10 and on 1dcbd31;
    - the lead's browser walk, locally and on prod: 12/12 builds match Player, also after a reload.
  - After the deploy: `rows.lock` is unchanged (15 rows), `reader` is e878c30, and reader-check
    builds per rev (433f6c9).
- **Map-state next:** phases 3+ (Player producers for the rest, one renderer, editing) when the
  operator wants them. The backlog has the review leftovers: duplicating a big scene after Retake
  fails silently (F1), follow with a no-match presenter (F4), phone scene builds.
- **Waiting on the operator:** the four mobile questions (defaults: fold the status strip on short
  landscape, keep the clock, add a Firefox e2e run, wrap All builds on a tablet).
- **Privacy:** a QA agent once printed two player names into its own transcript (build-column text
  holds names). The lead scrubbed them to `[name]`. Briefs now warn about it.

## State (2026-11-14 ~03:40 UTC, lead 9eb2516b)

- **Sharing the box with Adora (operator, 2026-11-14):** "just take turns, share the box, or do
  work on fly if possible." No shared lock.
  - Before any heavy job (gates, Playwright, VM tests, cargo test, deploys), read the process list
    and wait while Adora runs `cargo xtask verify`/`android`, `land_unit.sh` or `adora-deploy`
    here. A `delegate.sh --where sprite` that only names them runs on Fly.
  - `tools/box-busy.sh` checks this (exit 0 = busy). Briefs run it before every heavy job.
  - Prefer the `mapcro-perf` Sprite for heavy checks, destroyed after each session. A dedicated Fly
    Machine needs the concierge's OK.

- **Prod:** `web` runs **1dcbd31** (infra c486ee6), **schema v9, floor 8**: the map-state writer
  on the server. The 11 rows and `SceneState` are live; kills, deaths, assists and max health are
  `Ahead`. No client writes them yet. The pre-v9 backup is `/var/lib/mapcro/mapcro.sqlite.pre-v9`.
  - The gate passed (458/0), with `reader-check` and the VM test.
  - A dev database copy (91 boards) loaded on v9, and on the v8 reader after the migration.
  - Review fix F1 is in: exported files say the rows this build writes (11), so the v8 reader
    reads them.
  - `rows.lock` has 15 rows, and the justfile's `reader` is 1dcbd31 (61de6cb).
- **Also deployed:** e9f9801 (the phone fixes from the operator's screenshot: portraits, the clock
  over Events, a square board map, the Events filters). The operator's phone is about 344×615 CSS
  px.
  - Four mobile design questions wait on the operator, with defaults: fold the status strip on
    short landscape; keep the clock; add a Firefox e2e run; wrap All builds on a tablet.
- **Running:** phase 2 client (Fable, high) on `map-state-p2`. It does F2 (pickups in hundredths)
  first, then F3/F4, the edit cost and browser verification. Its release flips the 4 rows and
  `UNFIT_UNDO` live (store v10, floor 9) and fixes #49.
- **Gate note:** the QA header script's `share=false` is a timing artifact. Share appears after
  the board syncs; wait for it.

## State (2026-11-14 ~01:30 UTC, lead 9eb2516b)

- **Prod:** `web` runs **13d2fd1** (infra 630daec), **schema v8**: the map-state reader (phase 1).
  Nothing writes the new data yet: 11 rows are `Ahead`, and admission refuses them and
  `SceneState`. The pre-v8 backup is `/var/lib/mapcro/mapcro.sqlite.pre-v8`.
  - Two independent Fable reviews passed it.
  - Before the deploy, a dev database copy (88 boards) loaded on v8, and again on the v7 server
    after the migration.
  - `rows.lock` (11 rows) is committed (6b9b4d1), so phase 2 may flip them `Live`.
- **Also deployed earlier:** 3d30bb8 (#52 Feedback beside Share, #53 right-click a token for its hero
  menu); both issues closed. Desktop 0.2.3 is published; #47 is closed.
- **Running:**
  - Phase 2 (Fable, high; the operator's exception for map state) in worktree `map-state-p2`.
    It builds builds end to end and fixes #49, plus review items F3, F4, TD-80 and the browser edit
    cost.
  - Mobile QA (Fable, medium) in worktree `mobile-qa`, from the operator's phone screenshot:
    empty roster portraits, names over souls, the clock over Events.
- **Copying the prod database off the box is blocked** (user data). Check against a dev database
  copy instead.

## State (2026-11-13 ~22:40 UTC, new lead 9eb2516b)

- **Prod:** `web` runs **0bb907d** (infra 8700e14), the former `ready-to-deploy` branch, now
  main. It holds sessions phase 2 and the grant cap, the phone/tablet/touch shell, event starts,
  the desktop header, and feedback #47, #48, #50 and #51. No schema bump (still v7). The VM test
  was green. Prod QA with Playwright on 129738985: the header at 1920/1180, the hero panel beside
  its token, the phone layout playing. Stats: 0 5xx, 0 failures, 0 OOM. Closed #48, #50 and #51.
- **Standing release permission** (operator, relayed by the concierge 2026-11-13): "you have my
  standing permission to release new versions as we need them." It covers version bumps and
  release tag pushes, including `desktop-v*` tags that auto-publish public releases. Report each
  release to the concierge.
- **Desktop 0.2.3** (3a19293, tag `desktop-v0.2.3`) is the app half of #47 (Save as through the
  app's dialog). Close #47 once it publishes.
- **Map state:** the spec is `docs/specs/map-state.md` on `scene-state` (f5addeb). A fresh Fable
  xhigh adversarial review was rerun (the first one hit the weekly limit). Its verdict goes to the
  operator; **no Phase 0 until the operator decides.**
- **Open feedback:** #47 (above), #49 (superseded by map state), #16 (parked).

## State (2026-11-12 ~23:50 UTC, lead)

- **Prod:** `web` runs 074647d (infra a94edb7). **Schema v7** (sessions; additive, floor 5). The
  pre-v7 backup is at `/var/lib/mapcro/mapcro.sqlite.pre-v7`. Healthz ok, 0 5xx, 0 OOM.
- **Shipped 2026-11-12:**
  - Player perf (#39 closed): per-sample redraws, Tab keeps its columns, the events list skips
    off-screen rows, the buildAt index, map icons, top-bar guard. `just perf-player` measures it.
  - Laser seams (#46 closed).
  - The lead's match lookup (`just stats timelines`, `just pull-timeline`).
  - Sessions phase 1 (server, no UI). It passed a Fable adversarial review and a re-review.
- **Open feedback:** only #16 (parked).
- **Next:** sessions phase 2 (client UI, spec §10 item 2); TD-57 (the per-board grant cap can
  lock the owner out). Fly Sprite profiling is parked (backlog).
- **DeepSeek** (Paseo, opencode provider) handles mechanical perf/fix tasks well and cheaply
  (about $0.20 for the whole day). Review its output, as with the buildAt walk-back gap and the
  laser clip churn.

## State (2026-11-12 ~07:45 UTC, lead)

- **Prod:** `web` runs aa783fc (infra 1166f8a) + pack **6861-stacks** (game 6861, with `stack_label`).
  Healthz ok, 0 OOM, 0 5xx; `id_taken` 0 since the fix (last one 2026-11-11 08:12).
- **Desktop 0.2.2 published** (auto-publish): updates install only on a click (#43). The .deb offers
  no update (package manager). Apps on 0.2.1 or older self-install 0.2.2 once, at start.
- **Replay FORMAT is 10** (own hero stacks, #38). Old uploads show "Upload replay file", or in the
  app "Outdated · Reparse" when the demo is in the replays folder.
- **Feedback closed today:** #38, #40–45. Open: #39 (agent `lateperf`, worktree `late-perf`, profiling
  late-match sluggishness), #16 parked.
- **Next:** gate/QA/deploy late-perf; sessions phase 1 (server sessions + grants, then a security
  review) not started; TD-36 (follower wait vs reconnect backoff) still to consider.

## In flight at compaction (2026-11-11 ~14:00 UTC, lead mapcro-2d)

- **Prod:** `web` runs 4a5a384 + pack 6860-tooltips. **Main is 3cbc680** (+ handoff docs): adds the
  streamed parse (vendored boon/pbdems2) and desktop 0.2.0 bump/smoke fix. Gate on 3cbc680: clippy,
  test, web-test, model-sim green; e2e 226 passed / **1 failed** (`upload-ux.spec.ts:260` upload
  progress + Cancel; re-running with --repeat-each 2 → `/tmp/lead-upload-e2e.log`); **VM test failed
  only on a corrupt local nix store path** (`mapcro-replay-deps` checksum), deleted and rebuilding
  → `/tmp/lead-vm.log`. Deploy 3cbc680 once both are green (normal flow), then run the old-map and
  Brawl refusal tests (`MAPCRO_OLD_REPLAY`, `MAPCRO_BRAWL_REPLAY`; local demos by exact path, refusal
  only, never as data). Then lower the worker's `memoryMax`/`LimitFSIZE` once
  `stats series zstd_window_bytes` + `parse_peak_anon_bytes` have real fetches.
- **Desktop 0.2.0:** tag `desktop-v0.2.0` (d323e70) release run 43011973558 builds a **draft**.
  Check its assets (setup.exe, portable zip, stable-named copies, Linux AppImage/.deb, latest.json
  with windows + linux), then **ask the operator before publishing**. 0.1.0 installs (operator +
  a friend) self-update after publish. `WINDOWS_APP_RELEASED` (web) stays false until the operator
  says to show the download link.
- **Agents running** (worktrees under `mapcro.worktrees/`):
  - `view-state` (agent viewstateimpl): registry steps 1–3, test-first (characterisation matrix,
    mutation testing). Operator: extra vigilance; **after it reports, run an independent adversarial
    review (fresh Fable agent, medium effort, given the diff) before merging.**
  - `rift-troopers` (rifttroopers): flag rift troopers (kothtrooper modifier / scale ≥ 1.5, bit 15
    of the trooper id, no FORMAT bump), draw bigger + darker, filter 56 base phantom units. Merge →
    close feedback #5.
  - `sessions-spec` (sessionsspec): docs-only spec for **sessions of linked boards** (operator's
    reframe of multi-replay tabs: each tab a full board, switch = fresh mount, remove = unlink,
    undo = relink, existing boards addable, notes per board, no tab cap). Build only after view-state
    lands (active tab = a registry row).
  - `fix-batch-2` (fixbatch2): feedback #21 (map cutout clip + border over), #22 (All builds vs
    Rejuvenator overlap), #23 (desktop off-site links incl. target=_blank → system browser). Close
    those issues when merged.
- **Waiting on the operator:** the 4 mobile decisions in `mobile-ux` `team/proposal.md` (team done
  and stopped; argon quota resets 2026-11-17, not needed).
- **Rules learned today** (also in memory): follow the game's words/behaviour over suggestions;
  labels are tags (spec §4b); close feedback issues when their fix merges; feedback = suggestions
  weighed against the plan; state changes need characterisation tests + mutation testing +
  adversarial review; consult Fable when research stalls; tech-debt register reviewed each deploy.

## Mobile UX design team (throwaway branch `mobile-ux`, operator 2026-11-11)

Four Paseo designers in `/storage/projects/mapcro.worktrees/mobile-ux` (brief and roster:
`design/mobile/BRIEF.md`): sol (codex gpt-6.1-sol), astra (codex gpt-6-astra), argon (antigravity
gemini-4-argon-medium), flash (antigravity gemini-3.8-flash-high). Docs and static HTML only, no app
code. Operator: keep pushing and routing them; restart each when its quota resets, until a finished
proposal/prototype or the week's tokens run out. **argon resets 2026-11-17 06:48 UTC**: restart it
then with "read BRIEF.md and your NOTES.md, continue".
**Finished 2026-11-11:** `team/prototype/index.html` (+ `flows.html`) and `team/proposal.md` (52 features: 51 kept/moved, 1 deferred, 4 open decisions) on `mobile-ux` (unpushed). Team stopped; argon not needed unless the operator wants another round. Known nit: landscape tool rail overlaps the Layers button.

## Production

- **2026-11-11 ~12:00 UTC (lead mapcro-2d):** `web` runs **4a5a384** (infra bba10f9): tooltips +
  stat panels + minimap hero panel, web polish (feedback fixes), follow sync, local previews, salts
  fixes, 32% lighter parse, clippy gated. Pack **6860-tooltips** (40 MB, newest) at
  `~/.local/share/mapcro-lead/packs/6860-tooltips`. Desktop 0.1.0 published; 0.2.0 waits on the
  Windows smoke fix (agent winsmoke, branch `ci-windows-smoke`). Running: `stream-parse` (vendored
  streaming parser), `fix-batch-2` (#21 #22 #23). Open feedback: #5 (no data), #16 (backlog), #21–#23.
- **2026-11-11 ~05:45 UTC (lead mapcro-2d):** `web` runs **98a21ae** (infra e339ef9): calculated
  hero stats (`crates/stats`, WASM), timeline **format 9** (statue pickups), the client-timeline
  route, ≈ on calculated values. Pack **6860-stats** (c9c55048…, 689 files: 6860-items plus 28
  stat tables for 6711–6860) placed and newest; source `~/.local/share/mapcro-lead/packs/6860-stats`,
  boon-data snapshots in `/tmp/stat-calc-prod/boon`. Open: `desktop-app` (unmerged; needs the
  operator's updater key and a CSP decision), label sweep, fmt/clippy at a quiet point.
- **2026-11-11 ~04:25 UTC (lead mapcro-2d):** `web` runs **26b3016** (infra afad58e): UX batch 1
  (build order, skull recap, save-scene toast, dialog focus), the replays-folder link (Chromium,
  second Steam libraries only), feedback limits 100/h per client and 500/day, darkened unseen
  portraits, plus docs (research map, AGENTS.md, desktop-app research, tech-debt register). Same
  pack. Open branches: `client-timeline` (done, next deploy), `desktop-app`, `stat-calc-prod`
  (format 9: ship a desktop app update with any FORMAT bump once the app is out).
- **2026-11-11 ~02:50 UTC (lead mapcro-2d):** `web` runs **df638a0**, the UI prototype (layout
  regroup, Tab scoreboard, effects, death recaps, elevation/zipline layer, vision portraits,
  scene timeline, shared top-bar parts) and timeline **format 8** (level, kills, assists, max HP).
  Infra main 0a593e2. Pack **6860-items** (9290ecf6…, 649 files: shop item artwork from
  3978b87) placed and newest; its source is
  `~/.local/share/mapcro-lead/packs/6860-items`. Gate, VM test, unit diff
  (mapcro, mapcro-replay only), healthz and fleet probes green; used on prod. Open: an effect with
  only an internal name shows it (fall back to its item's label); the max HP the replay records
  updates only at respawn (calculated max HP from branch `stat-calc` should replace it).
- Earlier: `web` ran **5ea3e66**, deployed 2026-11-10 ~08:50 UTC. Packs now carry item, ability and
  modifier names and icons: `data/abilities.json` holds 2,876 records keyed by timeline token,
  plus 318 icons, at manifest schema 4. The server now serves `application/json` blobs. The pack
  **6860-abilities** (79435f56…) is placed and is now the newest. Its source is
  `~/.local/share/mapcro-lead/packs/abilities`. Verified on prod: the table, an icon and the
  hero tokens return 200, and 129738985 renders on the new pack. None of it is user-visible: the
  UI is held for the operator.
  - Gate note: the gate (`just test`) never runs `cargo fmt` or clippy, and both fail on main
    under rust 1.99.1. That is in the backlog, waiting on the operator.
- **The Argon UX pass is done and held for the operator.** Gemini 4 Argon ran it at High in
  `mapcro.worktrees/argon-ux`, as Paseo agent f31cee01. The artifact is at
  `concierge/artifacts/mapcro-ux-argon/` (git-ignored, because it embeds pack art; the pack copies
  are in the worktree's `design-input/`).
  - Its recommendations:
    1. map layers get their own bar;
    2. one stage for Player and scenes;
    3. the new data in three tiers: marks, then a hero card, then a scoreboard-style dropdown;
    4. the death recap on demand;
    5. the match source moves to the header.
  - It has 5 decisions, D1–D5, for the operator. Its 8 bugs are in the backlog as unverified.
  - Its session is about 645k tokens: after the icon swap it writes a handoff in NOTES.md, and the
    next session starts fresh.
  - The operator also has a `topbar-ux` worktree (38d8a5a), not made by the lead. Leave it alone.
- Before that, `web` ran **c02d230**, deployed 2026-11-09 ~22:10 UTC: timeline FORMAT 7 (hero builds, abilities,
  casts + cooldown ends, charges, CC, icon effects, death recaps, height, zipline: STORED ONLY, the
  operator holds the UI as too cluttered; plus Heavy boxes, tough crates broken/back in Player),
  zstd/gzip timelines, MAX_BYTES 6 MiB, test-harness port races fixed (server 442ebcd, web afcaa04).
  Verified on prod (129738985: format 7, counts match, zstd, 78 crates). Pack re-extract for the
  crates pending (built-in fallback positions match meanwhile).
- Before that, **f53127b** (~20:45 UTC): a fading team-coloured skull at a death
  (Vision rules; verified on prod). 111a40d (~20:25) before it: feedback issues carry the open match
  (checkbox, server-validated). Feedback issue #2 (pause bug) closed with a comment, operator OK'd.
  Studies on main, awaiting the operator: elevation.md, abilities-and-items.md (decisions section;
  chooser artifact in concierge/artifacts/mapcro-abilities-items), status-effects.md. Plan: ONE
  FORMAT bump for items/abilities/cooldowns/status effects (each bump forces upload re-uploads).
- Before that, **a3a35b5** (~20:05 UTC): the replay clock holds through in-game
  pauses (FORMAT 6; `m_nTotalPausedTicks` only grows at the unpause, so the running pause counts from
  `m_nPauseStartTick`); before, a pause froze its stretch and lost as much play after it, and an
  objective that fell in the lost stretch never fell (feedback issue #2, match 134570618, an upload
  Valve has no demo for: needs a re-upload). Verified on prod: 129738985 re-parsed to format 6, every
  second 149–175 moves. Also: scenes show the match's names, no side roster, portrait Rename….
- Before that, **f2aa2f1** (~19:35 UTC): a follower draws the presenter's Vision and
  Show last seen (new optional `Playback.vision` in presence; changing either stops following,
  operator OK'd); verified on prod with two browsers.
- Before that, **715421d** (~18:40 UTC): a clone keeps its board's matches and
  uploaded replay (hard-linked timeline, no re-parse); verified on prod (clone of 129738985 opens
  at Full replay). b3b5a80 before it added vision fades and lane shops closing with their guardian.
- Before that, **c9815a4** (~16:25 UTC): shops (8) and teleporters (4) always shown, 36 heal pickups behind a "Heals" toggle, timeline FORMAT 5; acf9b44 before it fixed Sinner's Sacrifice/camp tiers. Earlier (c561062, 11:08 UTC): vision hides unseen
  enemies by default ("Show last seen location" brings ghosts back), the carried urn follows
  vision, and hero kill/vision moved to a right-click menu on the portrait. 
  The infra main pin is pushed.
- **Feedback form: live** since 2026-11-09 ~18:10 UTC. The token is a fine-grained PAT (intendednull/mapcro
  only, Issues read/write); the operator's copy is in `~/.config/mapcro-secrets/github-feedback-token`, the server's
  in `/var/lib/secrets/mapcro-feedback-github-token` (root 600, out of band, not sops). Infra sets
  `services.mapcro.feedbackGithubTokenFile`. Tested end to end with issue #1, then closed. When the token
  expires the form fails with 502s (`stats failures`); nothing alerts yet (backlog).
- **Held for the operator's review:** the GPT Sol UX pass. Its findings are on branch `ux-pass-2`
  (Paseo worktree `~/.paseo/worktrees/3mqv6wf1/ux-pass-2`, kept). Its one code fix, 11506df
  (keyboard-reachable replay picker), is reverted on main in c561062 until the review. Don't act on
  the findings before the operator says so.
- **Packs on prod:** `6860-rejuv` (c9c81b76…, newest, with the Rejuvenator HUD art), `6860-badges`,
  `6860p`. Its source is kept in `~/.local/share/mapcro-lead/packs/rejuv`.
- **Agents work in worktrees** (`/storage/projects/mapcro.worktrees/<name>`, operator and spawning.md
  item 13); the lead merges, gates, deploys and removes the worktree. None are running.
- The database is at schema **v6**, migrated 2026-11-09 01:12 UTC. Its backup is
  `/var/lib/mapcro-backup/pre-v6-20261109T0109.sqlite`, integrity ok, 20 boards. From v6 on,
  rollbacks are safe: a server older than the database opens it as long as it's at or above the
  database's compat floor. Rolling back *past* this deploy means restoring that backup.
- **Asset packs:** `6860-badges` is placed and is the newest, alongside the old `68d73323…`. It holds
  the card art, the critical portraits and the urn sites. It was built with `just extract
  ~/.local/share/Steam/steamapps/common/Deadlock/game/citadel /tmp/lead-pack` and placed as in
  docs/deploy.md "Asset packs".
- **Timeline format** is 2. Cached CDN timelines in an older format re-parse once, when an editor
  attaches the match or loads its timeline (491f6de).
- **Metrics:** `just stats summary|failures|funnel|limits|usage|series` runs over SSH; `just stats
  local …` reads the dev database.
- **Watcher:** the `mapcro-prod-watch` user timer (`just watch-install`, which must be re-run after a
  reboot) alerts the lead's Paseo id, kept in `~/.config/mapcro-watch/lead`. **A new lead session
  must write its own id there.**

## Running when this was written

- **Update 2026-11-09 07:35:** buffs-timers and timer-audit are done and deployed or committed
  (audit: docs/research/replay-timers-audit.md). **timer-gaps** (Claude agent) now builds the audit's
  gaps 1, 2 and 5: Rejuvenator, open-rift progress and give-up, statue and urn-return timers.
  Held for the operator: who holds a bridge buff (inferred), item and ability cooldowns.

- **buffs-timers** (Claude agent). It is adding:
  - each powerup's buff type, with the game's icons; its worker part, 814e697 (format 2), is
    already committed;
  - hover spawn timers for rifts, buffs, the urn and the mid boss;
  - one instant hover label for map icons and tokens, replacing the SVG `<title>`s;
  - the presenter's hover mirrored to followers, through a Presence `hover` field (a schema change,
    so BUILD_ID moves).
  Its uncommitted work is in web/src/player, web/src/map and the e2e specs.
- **timer-audit** (Claude agent). It audits every timer-like field in 129738985 and writes
  docs/research/replay-timers-audit.md plus a rerunnable tool. Hand its gaps to buffs-timers, or to
  the next agent.
- **The salt study.** The `mapcro-salt-study` user unit runs until about 2026-11-10 14:00 UTC, data
  in /tmp/salt-study/. Summarise it with `python3 -I /tmp/salt-study/summarise.py`. The design and
  part 1 are in docs/research/deadlock-api-salts.md: a stored salts row always wins, and the
  players' ingest tool writes rows with no replay salt, so the Steam lookup never fills one. Analyse
  the data when it's done and write the "Results" section.

## After the reboot (2026-11-09 ~00:50 PST)

The operator rebooted the dev box; /tmp was wiped and the salt study's first 8 h of data were lost
(the planned backup had not been made). Recovered 00:45 PST:
1. The lead's scripts now live in `~/.local/share/mapcro-lead/` (gate.sh, mapcro-busy.sh,
   lead-gate.sh), rebuilt from the session transcripts. **After any reboot run
   `~/.local/share/mapcro-lead/restore-tmp.sh`**: it relinks them into /tmp and recreates the
   /tmp/lead-gate worktree.
2. Re-arm the watcher: `just watch-install` (done 00:45).
3. The salt study restarted fresh at 00:41 PST with its data in `~/.local/share/mapcro/salt-study/`
   (probe.py, summarise.py, obs.jsonl, state.json); /tmp/salt-study links there. It runs 38 h, to
   about 2026-11-10 22:40 UTC. After a reboot, relaunch it with the same command and it resumes:
   `systemd-run --user --unit mapcro-salt-study -p RuntimeMaxSec=40h /run/current-system/sw/bin/python3 -I ~/.local/share/mapcro/salt-study/probe.py ~/.local/share/mapcro/salt-study`.
4. The live dev stack (vite :5173) is gone. Start it again only if the operator wants it.
5. **Agents stopped mid-work. Their WIP notes say where each left off:**
   - **timer-gaps:** Rejuvenator, rift progress, statue and urn timers, and the operator's
     hover-label rules. Note: docs/journal/2026-11-09-timer-gaps-wip.md.
   - **board-ux:** selection in the user's colour, the stencil at the map edge, Q E R T A S D F keys,
     team names Hidden King / Archmother (`teamName()` landed in d86b63d), hero focus on a portrait
     click. Note: docs/journal/2026-11-09-board-ux-wip.md.

   Their uncommitted edits are in the tree. Both were resumed at 00:47 PST.
6. **Next after timer-gaps:** build vision control from docs/research/replay-vision.md. The
   control is "Vision: All / Hidden King / Archmother"; enemies are ghosted at their last-seen spot
   (the lead's default, told to the operator).

## Open items

1. **Investigate `ops_rejected{id_taken}`.** It happened twice in 6 h on prod (stats, 2026-11-09).
   The guess is two tabs creating a match's live layer (fixed ids) at once, but it isn't checked.
   Find where the server rejects for `IdTaken` (engine) and which client path creates records
   with fixed ids.
2. **A "New version · Reload" chip.** Web-only deploys don't reload open tabs, because BUILD_ID only
   covers schema and engine. Proposed to the operator; no answer yet.
3. **Next deploy:** buffs-timers' batch. Gate it on a clean worktree, with the VM test, since it
   changes the schema.
4. **The `stats summary` "(-0%)" cosmetic**: a small DeepSeek job.
5. **Trooper styling** to match the in-game minimap, waiting on an operator screenshot.
6. **Backlog** (docs/backlog.md):
   - a settings page
   - browser parsing (wasm)
   - board export and import
   - data decisions
   - rebase fan-out
   - older maps
   - "Resume a scene"
7. **The browser-side deadlock-api lookup is dropped** (docs/research/browser-side-replays.md). The
   lever for more auto-fetches is getting replay salts into deadlock-api (a companion that submits
   them), which is on hold.

## Working notes, learned the hard way

- **Shared working tree.**
  - Commit only your own hunks. Use normal context patches (`git diff` → filter hunks → `git apply
    --cached`), **never `-U0` / `--unidiff-zero`**, which applied a hunk in the wrong place
    (ba78cae, fixed in 0be6ef2).
  - Then check the committed tree builds in a scratch worktree (/tmp/lead-gate).
  - Agents must never `git checkout --`, restore or stash shared files: ease-all wiped the lead's
    hunks that way.
- **Gate.**
  - `/tmp/lead-gate.sh` runs in the /tmp/lead-gate worktree; check out the commit first.
  - Add the VM test (`nix build .#checks.x86_64-linux.service`) when the server, worker or nix
    changes.
  - Every heavy run goes behind `/tmp/mapcro-scripts/gate.sh`, which aborts on timeout.
- **Flaky tests.** "Flaky" e2e tests have repeatedly been real bugs: a store object aliased, the
  stale-ink sweep, leaked browser contexts (fixtures.ts now closes them). Investigate before
  dismissing one.
- **Replay fixtures.** Synthetic replay timelines in e2e stamp `TIMELINE_FORMAT` (from
  e2e/server.ts), never a literal.
- **Unknown paths.** The public site answers any unknown path with 200 and the app's page, so a
  health or exposure check must look at the body.
- **Deploy routine.**
  1. Back up the database before a schema bump (`sqlite3 .backup` through `nix shell` on `web`).
  2. Diff the units and the Caddy config.
  3. Deploy.
  4. Run the healthz gate and probe the 5 sites.
  5. Use the feature on prod.
  6. Run `just stats summary`.
  7. Report to the concierge.
- **DeepSeek** (OpenCode, through Paseo) suits small, mechanical tasks. Review its diffs and check
  the balance afterwards (`/home/intendednull/concierge/bin/deepinfra-balance`). The operator says
  the balance is fine for now.
