# Exploratory QA Coverage & Gap Report

Generated on 2026-12-08 from `docs/qa/ui-inventory.json`, 9 historical pass reports (`docs/qa/passes/*.md`), and 1 instrumented walk trace(s) (5 sourcemap-mapped JS script bundles).

## 1. Coverage Snapshot

| Metric | Covered / Walked | Universe | % |
|---|---:|---:|---:|
| **UI Inventory (all entries)** | 135 | 569 | 23.7% |
| **Web UI Inventory (excl. desktop-app)** | 134 | 523 | 25.6% |
| **Web Interactive Controls walked (trace + history)** | 97 | 312 | 31.1% |
| **Web UI touched in instrumented trace** | 49 interacted / 231 seen | 523 | 9.4% / 44.2% |
| **Feature-Map Linkage** | 556 mapped (13 `unmapped`) | 569 | 97.7% |
| **Runtime JS Coverage — UI Components (`.tsx`)** | 6030 lines / 943 branches (55/56 files) | 11546 lines / 1816 branches | 52.2% lines / 51.9% branches |
| **Runtime JS Coverage — All `web/src/`** | 12484 lines / 3877 funcs / 2284 branches (149/156 files) | 23080 lines / 5324 funcs / 4199 branches | 54.1% / 72.8% / 54.4% |

> **Ranking methodology:** Areas are ranked by **user-facing likelihood**, not raw line counts: entry-surface reachability (primary flow > common dialog/menu/sheet > secondary layer > recovery) + unmapped-in-feature-map boost (+32) + 0-hit/low-coverage UI code boost (+8..+26) + never-touched interactive controls (+14..+24) + phone/touch viewport blind spot (+12). Desktop-app-only surfaces are separated in §7.

## 2. Top Ranked Unwalked Areas (Seed Next Charter Here)

| Rank | Score | UI Area | Why It Matters | Sample Never-Touched Controls & 0-Hit `file:line` |
|---:|---:|---|---|---|
| 1 | 114 | Phone Player Notes sheet (`web/src/board/Board.tsx`) | unmapped in feature-map (8 UI items); 4 unexecuted branches; 3/4 interactive controls never touched; unwalked on phone/touch | Controls: `phone-notes-sheet`, `phone-notes-scene-label`, `phone-notes-scene` · 0-hit branches: `web/src/board/Board.tsx:2146`, `web/src/board/Board.tsx:2160` · (1358/2170 lines) |
| 2 | 96 | Client-parsed replay credit & stale reparse (`web/src/player/Player.tsx`) | unmapped in feature-map (3 UI items); 4 unexecuted branches; 3 unmapped UI elements never touched | Controls: `match-credit-source`, `match-client-stale`, `match-client-stale-text` · 0-hit branches: `web/src/player/Player.tsx:528`, `web/src/player/Player.tsx:540` · (438/689 lines) |
| 3 | 96 | BuildOrder (`web/src/player/BuildOrder.tsx`) | very low code coverage (9% lines); 2/2 interactive controls never touched; unwalked on phone/touch | Controls: `Build order ·`, `build-order-row` · (2/23 lines) |
| 4 | 96 | Canvas drawing & map layers (`web/src/board/Layers.tsx`) | very low code coverage (24% lines); 1/1 interactive controls never touched; unwalked on phone/touch | Controls: `comment-input` · 0-hit branches: `web/src/board/Layers.tsx:1728`, `web/src/board/Layers.tsx:1730` · (392/1642 lines) |
| 5 | 95 | Objective context menu & HP edit (`web/src/board/Layers.tsx`) | very low code coverage (24% lines); 6/7 interactive controls never touched; unwalked on phone/touch | Controls: `obj-menu-stage1`, `obj-menu-stage2`, `obj-menu-hp-*`, `obj-menu-destroyed` · 0-hit branches: `web/src/board/Layers.tsx:1057` · (392/1642 lines) |
| 6 | 94 | Placed item & comment context menu (`web/src/board/Layers.tsx`) | very low code coverage (24% lines); 3/4 interactive controls never touched; unwalked on phone/touch | Controls: `comment-side-*`, `recolour-*`, `recolour-none` · 0-hit branches: `web/src/board/Layers.tsx:842`, `web/src/board/Layers.tsx:900` · (392/1642 lines) |
| 7 | 92 | Doorway & empty-map context menus (`web/src/board/Layers.tsx`) | very low code coverage (24% lines); 5/8 interactive controls never touched; unwalked on phone/touch | Controls: `door-menu-link`, `door-menu-unlink`, `door-menu-vision`, `door-menu-remove` · 0-hit branches: `web/src/board/Layers.tsx:900`, `web/src/board/Layers.tsx:904` · (392/1642 lines) |
| 8 | 91 | HeroPicker (`web/src/board/HeroPicker.tsx`) | very low code coverage (3% lines); 7/7 interactive controls never touched; unwalked on phone/touch | Controls: `hero-picker`, `div.dialog`, `hero-search`, `Heroes` · (2/70 lines) |
| 9 | 91 | ReplayPrompt (`web/src/player/ReplayPrompt.tsx`) | very low code coverage (13% lines); 6/6 interactive controls never touched; unwalked on phone/touch | Controls: `replay-prompt`, `replay-prompt-retry`, `replay-prompt-upload` · 0-hit branches: `web/src/player/ReplayPrompt.tsx:18` · (7/56 lines) |
| 10 | 91 | HeroCard (`web/src/player/HeroCard.tsx`) | very low code coverage (2% lines); 1/2 interactive controls never touched; unwalked on phone/touch | Controls: `hero-card-close` · (1/51 lines) |
| 11 | 90 | ActiveEffects (`web/src/player/ActiveEffects.tsx`) | 0% runtime code coverage; 1/1 interactive controls never touched; unwalked on phone/touch | Controls: `Effects ·` · (0/31 lines) |
| 12 | 89 | CloneDialog (`web/src/board/CloneDialog.tsx`) | very low code coverage (6% lines); 4/5 interactive controls never touched; unwalked on phone/touch | Controls: `clone-dialog`, `form.dialog`, `input.input`, `Cancel` · (2/31 lines) |
| 13 | 89 | PhoneBuildSheet (`web/src/board/PhoneBuildSheet.tsx`) | very low code coverage (0% lines); 3/4 interactive controls never touched; unwalked on phone/touch | Controls: `all-builds-head`, `all-builds-row`, `p-build-close` · (1/243 lines) |
| 14 | 88 | Feedback (`web/src/ui/Feedback.tsx`) | very low code coverage (11% lines); 8/11 interactive controls never touched; unwalked on phone/touch | Controls: `form.dialog`, `Close`, `feedback-link`, `feedback-close` · (9/84 lines) |
| 15 | 84 | Landing (`web/src/landing/Landing.tsx`) | partial code coverage (46% lines); 6/17 interactive controls never touched; unwalked on phone/touch | Controls: `open-match-pick`, `open-match-upload-file`, `open-match-retry`, `open-match-upload` · 0-hit branches: `web/src/landing/Landing.tsx:185`, `web/src/landing/Landing.tsx:225` · (93/203 lines) |

## 3. Unmapped UI (Missing From `docs/qa/feature-map.md`)

| ID | Kind | Viewport | Surface | Location | Walk Status |
|---|---|---|---|---|---|
| `phone-notes-sheet` | sheet | phone | board:player | `web/src/board/Board.tsx:2000` | `never-touched` |
| `phone-notes-scene-label` | element | phone | board:player | `web/src/board/Board.tsx:2011` | `never-touched` |
| `phone-notes-scene` | input | phone | board:player | `web/src/board/Board.tsx:2017` | `never-touched` |
| `phone-notes-jump` | button | phone | board:player | `web/src/board/Board.tsx:2039` | `never-touched` |
| `live-callout-list` | element | phone | board:player | `web/src/board/Board.tsx:2057` | `never-touched` |
| `phone-notes-empty` | element | phone | board:player | `web/src/board/Board.tsx:2087` | `never-touched` |
| `phone-notes` | button | phone | board:player | `web/src/board/Board.tsx:2119` | `seen-only` |
| `phone-notes-count` | element | phone | board:player | `web/src/board/Board.tsx:2122` | `seen-only` |
| `teleporter-link` | element | both | board:player | `web/src/player/Camps.tsx:340` | `history-mentioned` |
| `match-credit-source` | element | both | board:player | `web/src/player/Player.tsx:554` | `never-touched` |
| `match-client-stale` | status | both | board:player | `web/src/player/Player.tsx:649` | `never-touched` |
| `match-client-stale-text` | element | both | board:player | `web/src/player/Player.tsx:651` | `never-touched` |
| `chrome-tip` | popover | both | global | `web/src/ui/ChromeTip.tsx:491` | `seen-only` |

## 4. 0-Hit UI Components & Top Unexecuted Branches (`file:line`)

### 0-Hit Web UI Components (`.tsx`)

- `web/src/player/ActiveEffects.tsx` — 0/31 lines, 0/2 funcs

### Highest-Signal Unexecuted UI Branches

| Location | Area | Line Cov | Source Snippet |
|---|---|---:|---|
| `web/src/board/Board.tsx:2146` | Phone Player Notes sheet | 63% | `ref={phoneEl}` |
| `web/src/board/Board.tsx:2160` | Phone Player Notes sheet | 63% | `if (player.openBuild()) player.setOpenBuild(undefined);` |
| `web/src/player/Player.tsx:528` | Client-parsed replay credit & stale reparse | 64% | `ref={file}` |
| `web/src/player/Player.tsx:540` | Client-parsed replay credit & stale reparse | 64% | `ref={browserFile}` |
| `web/src/board/Layers.tsx:1728` | Canvas drawing & map layers | 24% | `<g data-erase={s.id} data-stroke={s.id} class={cx(erasing().has(s.id) &&` |
| `web/src/board/Layers.tsx:1730` | Canvas drawing & map layers | 24% | `<path class={cx("ink", erasing().has(s.id) && "erasing")} d={d()} stroke` |
| `web/src/board/Layers.tsx:1057` | Objective context menu & HP edit | 24% | `onCleanup(() => holding?.());` |
| `web/src/board/Layers.tsx:842` | Placed item & comment context menu | 24% | `if (menu() && (!menuRecord() \|\| !editor())) setMenu(undefined);` |
| `web/src/board/Layers.tsx:900` | Placed item & comment context menu | 24% | `if (m && (!editor() \|\| !canEditEntities() \|\| resolveDoorIndex(sceneD` |
| `web/src/board/Layers.tsx:904` | Doorway & empty-map context menus | 24% | `if (m && (!editor() \|\| !canEditEntities() \|\| m.scene !== p.scene)) s` |
| `web/src/player/ReplayPrompt.tsx:18` | ReplayPrompt | 13% | `<Show when={h.prompt.shown() && h.unavailable()}>` |
| `web/src/landing/Landing.tsx:185` | Landing | 46% | `ref={pick}` |
| `web/src/landing/Landing.tsx:225` | Landing | 46% | `<ReplayHelp class="inline" id={/^[1-9]\d{0,11}$/.test(matchId().trim()) ` |
| `web/src/player/Player.tsx:319` | Browser WASM parse & upload progress | 64% | `const stale = () => !!app && canUpload() && staleUpload(h.job());` |
| `web/src/player/Player.tsx:320` | Browser WASM parse & upload progress | 64% | `const staleClient = () => !app && canUpload() && staleUpload(h.job()) &&` |
| `web/src/board/Tokens.tsx:689` | Tokens | 51% | `<Show when={p.focused?.()?.slot === slotKeyStr() && p.focused!()!.n} key` |
| `web/src/board/Tokens.tsx:698` | Tokens | 51% | `const health = createMemo(() => (live() ? (pv()?.health ?? null) : scene` |
| `web/src/session/SessionView.tsx:74` | SessionView | 75% | `const openKey = (board: string, grant: string \| undefined) => `${board}` |
| `web/src/session/SessionView.tsx:134` | SessionView | 75% | `tabAsk.syncTarget(follow.presenter()?.state?.tab ?? undefined, active())` |
| `web/src/board/Board.tsx:140` | Board follow controls | 63% | `class={cx("save", v().kind === "connecting" ? "syncing" : v().kind === "` |
| `web/src/board/Board.tsx:141` | Board follow controls | 63% | `data-tip={p.quiet && v().kind === "saved" ? v().text : undefined}` |
| `web/src/board/Board.tsx:1938` | Phone board shell & sheets | 63% | `? document.activeElement` |
| `web/src/board/Board.tsx:1945` | Phone board shell & sheets | 63% | `if (opener?.isConnected) opener.focus();` |
| `web/src/board/TopBarParts.tsx:81` | TopBarParts | 63% | `setUnit(host.clientWidth / BAR \|\| 1);` |
| `web/src/board/TopBarParts.tsx:89` | TopBarParts | 63% | `class={cx("tb-host", p.class, p.art.images.has("tb-mask") && "pack-art",` |

## 5. Route × Viewport State Matrix (Instrumented Traces)

| Route / State | desktop | narrow-desktop | tablet | phone |
|---|:---:|:---:|:---:|:---:|
| `landing` | 0 act / 3 seen | — **unwalked** | — **unwalked** | — **unwalked** |
| `board:scene` | 15 act / 31 seen | — **unwalked** | — **unwalked** | — **unwalked** |
| `board:player` | 22 act / 50 seen | 0 act / 1 seen | — **unwalked** | — **unwalked** |
| `session:scene` | 0 act / 1 seen | — **unwalked** | — **unwalked** | — **unwalked** |
| `session:player` | 1 act / 2 seen | — **unwalked** | — **unwalked** | 8 act / 17 seen |
| `dead-link` | 0 act / 2 seen | — **unwalked** | — **unwalked** | — **unwalked** |

## 6. Never-Touched Web Interactive Controls (130/312)

- **board:both** (62): `dismiss-rejection`, `stop-following`, `phone-undo` *(phone)*, `phone-redo` *(phone)*, `phone-done` *(phone)*, `phone-match-save` *(phone)*, `phone-match-reset` *(phone)*, `header.p-top` *(phone)*, `p-next` *(phone)*, `Share`, `update-reload`, `form.dialog`, `input.input`, `Cancel`, `div.dialog`, `hero-search`, `Heroes`, `button` _(+34 more)_
- **board:player** (32): `dock-build` *(phone)*, `dock-scenes` *(phone)*, `dock-all-builds` *(phone)*, `phone-events-sheet` *(phone)*, `phone-notes-sheet` *(phone)*, `phone-notes-scene` *(phone)*, `phone-notes-jump` *(phone)*, `Effects ·`, `Build order ·`, `build-order-row`, `events-search-clear`, `events-now`, `events-save`, `hero-card-close`, `last-seen-toggle`, `match-upload`, `parse-browser`, `match-fetch` _(+11 more)_
- **board:scene** (5): `clone-dialog`, `hero-picker`, `scene-drawer-close`, `scene-caret`, `clear-pop`
- **dead-link** (1): `New board`
- **global** (8): `form.dialog`, `Close`, `feedback-link`, `feedback-close`, `feedback-description`, `feedback-match-check`, `feedback-cancel`, `feedback-send`
- **landing** (6): `open-match-pick`, `open-match-upload-file`, `open-match-retry`, `open-match-upload`, `Board title`, `known-title`
- **session** (16): `add-match-file`, `add-match-pick`, `add-match-upload`, `session-follow-again`, `session-toast-undo`, `tab-rename`, `tab-move-left`, `tab-move-right`, `tab-remove-menu`, `tab-revoke`, `all-games-tab`, `all-games`, `update-reload`, `tab-menu`, `all-games-list`

## 7. Desktop-App & Release-Gated Surfaces (Tracked Separately)

- Desktop-app: ReplayPicker (`web/src/player/ReplayPicker.tsx`) — 6 interactive items (6 never-touched in web), 11/130 lines
- Desktop-app: OpenLink (`web/src/ui/OpenLink.tsx`) — 12 interactive items (9 never-touched in web), 31/74 lines
- Desktop-app: ReplaysFolder (`web/src/player/ReplaysFolder.tsx`) — 5 interactive items (4 never-touched in web), 83/160 lines
- Desktop-app: Player (`web/src/player/Player.tsx`) — 2 interactive items (2 never-touched in web), 438/689 lines
- Desktop-app: Board (`web/src/board/Board.tsx`) — 1 interactive items (1 never-touched in web), 1358/2170 lines
