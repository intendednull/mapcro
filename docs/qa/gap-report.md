# Exploratory QA Coverage & Gap Report

Generated on 2026-12-08 from `docs/qa/ui-inventory.json`, 9 historical pass reports (`docs/qa/passes/*.md`), and 2 instrumented walk trace(s) (7 sourcemap-mapped JS script bundles).

## 1. Coverage Snapshot

| Metric | Covered / Walked | Universe | % |
|---|---:|---:|---:|
| **UI Inventory (all entries)** | 155 | 610 | 25.4% |
| **Web UI Inventory (excl. desktop-app)** | 154 | 564 | 27.3% |
| **Web Interactive Controls walked (trace + history)** | 112 | 353 | 31.7% |
| **Web UI touched in instrumented trace** | 73 interacted / 274 seen | 564 | 12.9% / 48.6% |
| **Feature-Map Linkage** | 595 mapped (15 `unmapped`) | 610 | 97.5% |
| **Runtime JS Coverage — UI Components (`.tsx`)** | 6619 lines / 1004 branches (56/56 files) | 11546 lines / 1954 branches | 57.3% lines / 51.4% branches |
| **Runtime JS Coverage — All `web/src/`** | 13346 lines / 4166 funcs / 2605 branches (151/156 files) | 23080 lines / 5694 funcs / 4516 branches | 57.8% / 73.2% / 57.7% |

> **Ranking methodology:** Areas are ranked by **user-facing likelihood**, not raw line counts: entry-surface reachability (primary flow > common dialog/menu/sheet > secondary layer > recovery) + unmapped-in-feature-map boost (+32) + 0-hit/low-coverage UI code boost (+8..+26) + never-touched interactive controls (+14..+24) + phone/touch viewport blind spot (+12). Non-click interaction gaps are detailed in §5, game data coverage in §8, and desktop-app-only surfaces in §9.

## 2. Top Ranked Unwalked Areas (Seed Next Charter Here)

| Rank | Score | UI Area | Why It Matters | Sample Never-Touched Controls & 0-Hit `file:line` |
|---:|---:|---|---|---|
| 1 | 106 | Phone Player Notes sheet (`web/src/board/Board.tsx`) | unmapped in feature-map (8 UI items); 3/4 interactive controls never touched; unwalked on phone/touch | Controls: `phone-notes-sheet`, `phone-notes-scene-label`, `phone-notes-scene` · 0-hit branches: `web/src/board/Board.tsx:2146` · (1381/2170 lines) |
| 2 | 96 | Client-parsed replay credit & stale reparse (`web/src/player/Player.tsx`) | unmapped in feature-map (3 UI items); 6 unexecuted branches; 3 unmapped UI elements never touched | Controls: `match-credit-source`, `match-client-stale`, `match-client-stale-text` · 0-hit branches: `web/src/player/Player.tsx:528`, `web/src/player/Player.tsx:540` · (467/689 lines) |
| 3 | 95 | Objective context menu & HP edit (`web/src/board/Layers.tsx`) | very low code coverage (25% lines); 7/8 interactive controls never touched; unwalked on phone/touch | Controls: `obj-menu-stage1`, `obj-menu-stage2`, `obj-menu-hp-*`, `obj-menu-destroyed` · 0-hit branches: `web/src/board/Layers.tsx:212`, `web/src/board/Layers.tsx:213` · (407/1642 lines) |
| 4 | 94 | Placed item & comment context menu (`web/src/board/Layers.tsx`) | very low code coverage (25% lines); 4/5 interactive controls never touched; unwalked on phone/touch | Controls: `comment-side-*`, `recolour-*`, `recolour-none`, `placed-menu` · 0-hit branches: `web/src/board/Layers.tsx:842`, `web/src/board/Layers.tsx:900` · (407/1642 lines) |
| 5 | 93 | Doorway & empty-map context menus (`web/src/board/Layers.tsx`) | very low code coverage (25% lines); 6/9 interactive controls never touched; unwalked on phone/touch | Controls: `door-menu-link`, `door-menu-unlink`, `door-menu-vision`, `door-menu-remove` · 0-hit branches: `web/src/board/Layers.tsx:900`, `web/src/board/Layers.tsx:904` · (407/1642 lines) |
| 6 | 93 | Canvas drawing & map layers (`web/src/board/Layers.tsx`) | very low code coverage (25% lines); 2/3 interactive controls never touched; unwalked on phone/touch | Controls: `map`, `comment-input` · 0-hit branches: `web/src/board/Layers.tsx:212`, `web/src/board/Layers.tsx:213` · (407/1642 lines) |
| 7 | 91 | HeroPicker (`web/src/board/HeroPicker.tsx`) | very low code coverage (3% lines); 7/7 interactive controls never touched; unwalked on phone/touch | Controls: `hero-picker`, `div.dialog`, `hero-search`, `Heroes` · (2/70 lines) |
| 8 | 91 | ReplayPrompt (`web/src/player/ReplayPrompt.tsx`) | very low code coverage (13% lines); 6/6 interactive controls never touched; unwalked on phone/touch | Controls: `replay-prompt`, `replay-prompt-retry`, `replay-prompt-upload` · 0-hit branches: `web/src/player/ReplayPrompt.tsx:18` · (7/56 lines) |
| 9 | 91 | HeroCard (`web/src/player/HeroCard.tsx`) | very low code coverage (2% lines); 1/2 interactive controls never touched; unwalked on phone/touch | Controls: `hero-card-close` · (1/51 lines) |
| 10 | 91 | StatPanel (`web/src/player/StatPanel.tsx`) | very low code coverage (9% lines); 1/1 interactive controls never touched; unwalked on phone/touch | Controls: `stat-weapon-damage` · (5/53 lines) |
| 11 | 89 | CloneDialog (`web/src/board/CloneDialog.tsx`) | very low code coverage (6% lines); 4/5 interactive controls never touched; unwalked on phone/touch | Controls: `clone-dialog`, `form.dialog`, `input.input`, `Cancel` · (2/31 lines) |
| 12 | 89 | PhoneBuildSheet (`web/src/board/PhoneBuildSheet.tsx`) | very low code coverage (0% lines); 3/4 interactive controls never touched; unwalked on phone/touch | Controls: `all-builds-head`, `all-builds-row`, `p-build-close` · (1/243 lines) |
| 13 | 88 | Feedback (`web/src/ui/Feedback.tsx`) | very low code coverage (11% lines); 8/11 interactive controls never touched; unwalked on phone/touch | Controls: `form.dialog`, `Close`, `feedback-link`, `feedback-close` · (9/84 lines) |
| 14 | 84 | Landing (`web/src/landing/Landing.tsx`) | partial code coverage (46% lines); 6/17 interactive controls never touched; unwalked on phone/touch | Controls: `open-match-pick`, `open-match-upload-file`, `open-match-retry`, `open-match-upload` · 0-hit branches: `web/src/landing/Landing.tsx:185`, `web/src/landing/Landing.tsx:225` · (93/203 lines) |
| 15 | 84 | Browser WASM parse & upload progress (`web/src/player/Player.tsx`) | 20 unexecuted branches; 5/5 interactive controls never touched; unwalked on phone/touch | Controls: `parse-browser`, `parse-browser-file`, `upload-progress`, `upload-cancel` · 0-hit branches: `web/src/player/Player.tsx:319`, `web/src/player/Player.tsx:320` · (467/689 lines) |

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
| `chrome-tip` | interaction | both | global | `web/src/ui/ChromeTip.tsx:491` | `traced-interacted` |
| `chrome-tip` | interaction | both | global | `web/src/ui/ChromeTip.tsx:491` | `traced-interacted` |
| `chrome-tip` | popover | both | global | `web/src/ui/ChromeTip.tsx:491` | `traced-interacted` |

## 4. 0-Hit UI Components & Top Unexecuted Branches (`file:line`)

### Highest-Signal Unexecuted UI Branches

| Location | Area | Line Cov | Source Snippet |
|---|---|---:|---|
| `web/src/board/Board.tsx:2146` | Phone Player Notes sheet | 64% | `ref={phoneEl}` |
| `web/src/player/Player.tsx:528` | Client-parsed replay credit & stale reparse | 68% | `ref={file}` |
| `web/src/player/Player.tsx:540` | Client-parsed replay credit & stale reparse | 68% | `ref={browserFile}` |
| `web/src/board/Layers.tsx:212` | Objective context menu & HP edit | 25% | `const id = peer.state!.drag?.id ?? peer.state!.focus;` |
| `web/src/board/Layers.tsx:213` | Objective context menu & HP edit | 25% | `if (id) m.set(id, [...(m.get(id) ?? []), peer]);` |
| `web/src/board/Layers.tsx:842` | Placed item & comment context menu | 25% | `if (menu() && (!menuRecord() \|\| !editor())) setMenu(undefined);` |
| `web/src/board/Layers.tsx:900` | Placed item & comment context menu | 25% | `if (m && (!editor() \|\| !canEditEntities() \|\| resolveDoorIndex(sceneD` |
| `web/src/board/Layers.tsx:904` | Doorway & empty-map context menus | 25% | `if (m && (!editor() \|\| !canEditEntities() \|\| m.scene !== p.scene)) s` |
| `web/src/player/ReplayPrompt.tsx:18` | ReplayPrompt | 13% | `<Show when={h.prompt.shown() && h.unavailable()}>` |
| `web/src/landing/Landing.tsx:185` | Landing | 46% | `ref={pick}` |
| `web/src/landing/Landing.tsx:225` | Landing | 46% | `<ReplayHelp class="inline" id={/^[1-9]\d{0,11}$/.test(matchId().trim()) ` |
| `web/src/player/Player.tsx:319` | Browser WASM parse & upload progress | 68% | `const stale = () => !!app && canUpload() && staleUpload(h.job());` |
| `web/src/player/Player.tsx:320` | Browser WASM parse & upload progress | 68% | `const staleClient = () => !app && canUpload() && staleUpload(h.job()) &&` |
| `web/src/board/Tokens.tsx:176` | Tokens | 52% | `if (s.drag) {` |
| `web/src/board/Tokens.tsx:202` | Tokens | 52% | `const slot = (e.target as Element \| null)?.closest(".tok")?.getAttribut` |
| `web/src/map/MapView.tsx:91` | MapView | 97% | `<Layer img="boss-health-final-stage2-fill" wash={c()} part="hp-core" spa` |
| `web/src/map/MapView.tsx:113` | MapView | 97% | `case "heal":` |
| `web/src/board/Board.tsx:140` | Board follow controls | 64% | `class={cx("save", v().kind === "connecting" ? "syncing" : v().kind === "` |
| `web/src/board/Board.tsx:141` | Board follow controls | 64% | `data-tip={p.quiet && v().kind === "saved" ? v().text : undefined}` |
| `web/src/session/SessionView.tsx:74` | SessionView | 75% | `const openKey = (board: string, grant: string \| undefined) => `${board}` |
| `web/src/session/SessionView.tsx:134` | SessionView | 75% | `tabAsk.syncTarget(follow.presenter()?.state?.tab ?? undefined, active())` |
| `web/src/board/Board.tsx:1639` | Phone board shell & sheets | 64% | `if (typeof document === "undefined") return;` |
| `web/src/board/Board.tsx:1642` | Phone board shell & sheets | 64% | `const isPhonePlayer = isPhone && inPlayer();` |
| `web/src/player/Events.tsx:113` | Events | 78% | `row?.scrollIntoView({ block: "nearest", behavior: untrack(p.playing) ? "` |
| `web/src/player/Events.tsx:123` | Events | 78% | `if (kept.length !== untrack(picked).size) setPicked(new Set(kept));` |

## 5. Non-Click & Hard-to-Consider Interaction Gaps (14/41 triggered in trace)

**Recorded interaction types:** `key`: 26, `hover`: 10, `click`: 9, `drag`: 3, `resize`: 3, `touch`: 3, `focus`: 2, `rclick`: 2, `wheel`: 1
**Keys exercised:** `1`, `2`, `3`, `ArrowRight`, `Control+z`, `Escape`, `Space`, `e`
**Resize / orientation transitions:** `1440x900->800x600`, `390x844->615x344`, `800x600->1440x900`, `desktop->narrow-desktop`, `narrow-desktop->desktop` (orientations seen: `desktop:landscape`, `narrow-desktop:landscape`, `phone:landscape`, `phone:portrait`, `phone:portrait->landscape`)

| Category | Interaction Surface | Viewport | Observed | Missing (`type × viewport`) |
|---|---|---|---|---|
| `keyboard-focus` | Hover hero kill/revive shortcut (K) | desktop | — **never triggered** | never key'd at desktop; never hover'd at desktop |
| `keyboard-focus` | Hover hero camera track shortcut (F) | desktop | — **never triggered** | never key'd at desktop; never hover'd at desktop |
| `multi-user-state` | Multi-user edit conflict skipped undo/redo toast (TD-160) | both | — **never triggered** | multi-user never reached; never key'd at desktop; never key'd at phone |
| `resize-orientation` | Resize desktop <-> narrow desktop (1024x600 / 800x600) | desktop | resize @ narrow-desktop | never resize'd at desktop |
| `resize-orientation` | Phone orientation switch portrait <-> landscape (390x844 <-> 615x344) | phone | resize @ phone | never touch'd at phone |
| `resize-orientation` | Tablet touch viewport (768x1024 / 1024x768) | phone | — **never triggered** | never resize'd at phone; never touch'd at phone |
| `multi-user-state` | Multi-user Follow & Presenting state (2 contexts) | both | — **never triggered** | multi-user never reached; never click'd at desktop; never click'd at phone |
| `multi-user-state` | Multi-user live grant revocation / No access state | both | — **never triggered** | multi-user never reached; transient never reached |
| `keyboard-focus` | Tab key: All builds hold & dialog Tab focus order | desktop | — **never triggered** | never key'd at desktop; never focus'd at desktop |
| `gesture-drag` | Freehand stroke / arrow / laser drag on minimap | both | drag @ desktop | never drag'd at phone; never touch'd at phone |
| `gesture-drag` | Objective vertical HP drag scrub (#55) | both | — **never triggered** | never drag'd at desktop; never drag'd at phone |
| `context-menu` | Right-click placed drawing/comment menu | both | — **never triggered** | never rclick'd at desktop; never long-press'd at phone |
| `context-menu` | Right-click doorway & empty-map menu | both | — **never triggered** | never rclick'd at desktop; never long-press'd at phone |
| `context-menu` | Right-click objective context menu | both | — **never triggered** | never rclick'd at desktop; never long-press'd at phone |
| `gesture-drag` | Touch long-press context menu (tokens/objectives/doors/placed) | phone | — **never triggered** | never long-press'd at phone; never touch'd at phone |
| `gesture-drag` | SceneTree drag reorder & group nesting | desktop | — **never triggered** | never drag'd at desktop |
| `hover-ui` | Scene row hover preview thumbnail (.mm-host.lite) | desktop | — **never triggered** | never hover'd at desktop |
| `gesture-drag` | Hero token drag on minimap | both | — **never triggered** | never drag'd at desktop; never drag'd at phone; never touch'd at phone |
| `multi-user-state` | Multi-user live remote token drag / laser / hover preview | both | — **never triggered** | multi-user never reached; never drag'd at desktop; never drag'd at phone |
| `context-menu` | Right-click portrait context menu | both | — **never triggered** | never rclick'd at desktop; never long-press'd at phone |
| `hover-ui` | Map HoverLabel (hero, objective, camp, door, teleporter) | both | — **never triggered** | never hover'd at desktop |
| `gesture-drag` | Map wheel zoom / touch pinch zoom & pan | both | — **never triggered** | never wheel'd at desktop; never wheel'd at phone; never drag'd at desktop |
| `hover-ui` | Nested / component GameTooltip hover | both | — **never triggered** | never hover'd at desktop |
| `hover-ui` | Pinned GameTooltip (click / phone tap) | both | — **never triggered** | never click'd at desktop; never click'd at phone; never touch'd at phone |
| `gesture-drag` | Floating HeroCard panel drag & z-order front-bring | desktop | — **never triggered** | never drag'd at desktop |
| `transient-state` | Loading & replay upload / WASM parse progress state | both | — **never triggered** | transient never reached |
| `transient-state` | Error, rejection & empty states (match-notice, dead-link, phone-notes-empty) | both | — **never triggered** | transient never reached |
| `gesture-drag` | Timeline scrubber drag | both | drag @ desktop | never drag'd at phone; never touch'd at phone |
| `hover-ui` | Calculated StatPanel hover card | both | — **never triggered** | never hover'd at desktop |
| `context-menu` | Right-click Session tab menu | desktop | — **never triggered** | never rclick'd at desktop |
| `keyboard-focus` | ChromeTip keyboard focus (`data-tip`) | both | focus @ desktop | never focus'd at phone; never key'd at desktop; never key'd at phone |
| `transient-state` | Undo toast (Landing remove / Board clear-ink / Session tab-remove) | both | — **never triggered** | transient never reached; never click'd at desktop; never click'd at phone |

## 6. Route × Viewport State Matrix (Instrumented Traces)

| Route / State | desktop | narrow-desktop | tablet | phone |
|---|:---:|:---:|:---:|:---:|
| `landing` | 0 act / 3 seen | — **unwalked** | — **unwalked** | — **unwalked** |
| `board:scene` | 24 act / 53 seen | — **unwalked** | — **unwalked** | — **unwalked** |
| `board:player` | 38 act / 96 seen | 0 act / 2 seen | — **unwalked** | 4 act / 10 seen |
| `session:scene` | 0 act / 1 seen | — **unwalked** | — **unwalked** | — **unwalked** |
| `session:player` | 1 act / 2 seen | — **unwalked** | — **unwalked** | 8 act / 17 seen |
| `dead-link` | 0 act / 2 seen | — **unwalked** | — **unwalked** | — **unwalked** |

## 7. Never-Touched Web Interactive Controls (149/353)

- **board:both** (58): `dismiss-rejection`, `stop-following`, `phone-undo` *(phone)*, `phone-redo` *(phone)*, `phone-done` *(phone)*, `phone-match-save` *(phone)*, `phone-match-reset` *(phone)*, `header.p-top` *(phone)*, `p-next` *(phone)*, `Share`, `update-reload`, `form.dialog`, `input.input`, `Cancel`, `div.dialog`, `hero-search`, `Heroes`, `button` _(+30 more)_
- **board:player** (28): `dock-build` *(phone)*, `dock-scenes` *(phone)*, `dock-all-builds` *(phone)*, `phone-events-sheet` *(phone)*, `phone-notes-sheet` *(phone)*, `phone-notes-scene` *(phone)*, `phone-notes-jump` *(phone)*, `events-search-clear`, `events-now`, `events-save`, `hero-card-close`, `match-upload`, `parse-browser`, `match-fetch`, `parse-browser-file`, `upload-cancel`, `match-retry`, `souls-input` _(+7 more)_
- **board:scene** (5): `clone-dialog`, `hero-picker`, `scene-drawer-close`, `scene-caret`, `clear-pop`
- **dead-link** (1): `New board`
- **global** (8): `form.dialog`, `Close`, `feedback-link`, `feedback-close`, `feedback-description`, `feedback-match-check`, `feedback-cancel`, `feedback-send`
- **landing** (6): `open-match-pick`, `open-match-upload-file`, `open-match-retry`, `open-match-upload`, `Board title`, `known-title`
- **session** (16): `add-match-file`, `add-match-pick`, `add-match-upload`, `session-follow-again`, `session-toast-undo`, `tab-rename`, `tab-move-left`, `tab-move-right`, `tab-remove-menu`, `tab-revoke`, `all-games-tab`, `all-games`, `update-reload`, `tab-menu`, `all-games-list`

## 8. Game Data Coverage & Dataset Match Selection

Active pack inventory: **`6864-upgrades`** (client `6864`, rev `11254827`, Nov 18 2026; **28** historical patch tooltip overlays `6711–6860`). Packs observed in traces: `pack (6864)`.

| Entity Universe | Rendered in Trace | Inspected / Tooltip Hovered | Universe | Inspected % |
|---|---:|---:|---:|---:|
| **Release Heroes (sheets opened)** | 2 | 2 | 44 | 4.5% |
| **Items (tooltips hovered)** | 41 | 2 | 195 (57 active, 96 passive, 64 component-upgrades) | 1.0% |
| **Hero Abilities (tooltips hovered)** | 8 | 2 | 176 | 1.1% |
| **Ability T3 Upgrade Cards Inspected** | 8 | 2 | 176 (525 total tiers) | 1.1% |
| **Map Objects & Doorways** | 1 | 1 | 19 | 5.3% |
| **Build-Order Shapes** | 2 | 2 | 7 (`bought`, `sold`, `merged`, `removed`, `later`, `empty`, `unavailable`) | 28.6% |
| **Status Effects Panel** | yes (desktop, narrow-desktop) | seen | 1246 (3 hard CC) | — |

### Sample Never-Inspected Entities
- **Heroes never opened (42):** Abrams, Apollo, Baba, Bebop, Billy, Calico, Celeste, Deadman Danny, Drifter, Dynamo, Graves, Grey Talon …
- **Active items never tooltip-hovered (57/57):** Golden Goose Egg (T1), Rusted Barrel (T1), Grit (T1), Healing Rite (T1), Cold Front (T2), Slowing Hex (T2), Spirit Sap (T2), Guardian Ward (T2), Restorative Locket (T2), Return Fire (T2) …
- **Hero abilities with T3 upgrade card never inspected (174/176):** Abrams: Seismic Impact, Abrams: Infernal Resilience, Abrams: Shoulder Charge, Abrams: Siphon Life, Apollo: Flawless Advance, Apollo: Itani Lo Sahn, Apollo: Disengaging Sigil, Apollo: Riposte, Baba: Feed The Birds, Baba: Threadsap …

### Recommended Cached Matches (Greedy Set Cover — Standard 6v6 Only)

| Priority | Match ID | Source | Patch | Newly Covered Entities | Highlights |
|---:|---|---|---:|---:|---|
| 1 | `129738985` | `local-timeline` | 6839 | **+210** | 11 new heroes (Abrams, Wraith, Haze, Viscous, Mirage, Venator…); 101 items; 47 abilities (46 at T3); stacks |
| 2 | `134623152` | `local-timeline` | 6860 | **+89** | 8 new heroes (Vindicta, Lady Geist, Dynamo, Grey Talon, Yamato, Billy…); 18 items; 35 abilities (28 at T3); stacks |
| 3 | `108440637` | `local-match-meta` | summary | **+5** | 5 new heroes (Bebop, Calico, Drifter, Victor, Graves) |

**Local corpus status:** 3 cached standard-6v6 matches locally (2 full timelines: `129738985` [patch 6839], `134623152` [patch 6860]; plus summary-only `108440637`; Street Brawl `122134063` strictly excluded). Together they reach **26/44 heroes (59.1%)**, **121/195 items (62.1%)**, and **84/176 hero abilities (47.7%)** (76 at T3).
**Pass-referenced matches not yet cached locally:** `130816395`, `142815246` (e.g. `142815246` carries Doorman doorways). **To grow the local corpus without hitting Steam/CDN or prod's replay queue:** list already-cached prod timelines read-only with `just stats timelines` and pull 4–6 diverse standard-6v6 timelines covering the remaining 18 heroes via `just pull-timeline <id> cdn --dev`.

## 9. Desktop-App & Release-Gated Surfaces (Tracked Separately)

- Desktop-app: ReplayPicker (`web/src/player/ReplayPicker.tsx`) — 6 interactive items (6 never-touched in web), 11/130 lines
- Desktop-app: OpenLink (`web/src/ui/OpenLink.tsx`) — 12 interactive items (9 never-touched in web), 31/74 lines
- Desktop-app: ReplaysFolder (`web/src/player/ReplaysFolder.tsx`) — 5 interactive items (4 never-touched in web), 94/160 lines
- Desktop-app: Player (`web/src/player/Player.tsx`) — 2 interactive items (2 never-touched in web), 467/689 lines
- Desktop-app: Board (`web/src/board/Board.tsx`) — 1 interactive items (1 never-touched in web), 1381/2170 lines
