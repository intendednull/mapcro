# Exploratory QA Coverage & Gap Report

Generated on 2026-12-08 from `docs/qa/ui-inventory.json`, 11 historical pass reports (`docs/qa/passes/*.md`), and 3 instrumented walk trace(s) (22 sourcemap-mapped JS script bundles).

## 1. Coverage Snapshot

| Metric | Covered / Walked | Universe | % |
|---|---:|---:|---:|
| **UI Inventory (all entries)** | 227 | 610 | 37.2% |
| **Web UI Inventory (excl. desktop-app)** | 226 | 564 | 40.1% |
| **Web Interactive Controls walked (trace + history)** | 173 | 353 | 49.0% |
| **Web UI touched in instrumented trace** | 149 interacted / 416 seen | 564 | 26.4% / 73.8% |
| **Feature-Map Linkage** | 610 mapped (0 `unmapped`) | 610 | 100.0% |
| **Runtime JS Coverage — UI Components (`.tsx`)** | 8703 lines / 1815 branches (56/56 files) | 11546 lines / 2973 branches | 75.4% lines / 61% branches |
| **Runtime JS Coverage — All `web/src/`** | 16563 lines / 5748 funcs / 4047 branches (152/156 files) | 23080 lines / 6706 funcs / 6227 branches | 71.8% / 85.7% / 65% |

> **Ranking methodology:** Areas are ranked by **user-facing likelihood**, not raw line counts: entry-surface reachability (primary flow > common dialog/menu/sheet > secondary layer > recovery) + unmapped-in-feature-map boost (+32) + 0-hit/low-coverage UI code boost (+8..+26) + never-touched interactive controls (+14..+24) + phone/touch viewport blind spot (+12). Non-click interaction gaps are detailed in §5, game data coverage in §8, and desktop-app-only surfaces in §9.

## 2. Top Ranked Unwalked Areas (Seed Next Charter Here)

| Rank | Score | UI Area | Why It Matters | Sample Never-Touched Controls & 0-Hit `file:line` |
|---:|---:|---|---|---|
| 1 | 84 | Browser WASM parse & upload progress (`web/src/player/Player.tsx`) | 19 unexecuted branches; 5/5 interactive controls never touched; unwalked on phone/touch | Controls: `parse-browser`, `parse-browser-file`, `upload-progress`, `upload-cancel` · 0-hit branches: `web/src/player/Player.tsx:319`, `web/src/player/Player.tsx:320` · (491/689 lines) |
| 2 | 84 | Tokens (`web/src/board/Tokens.tsx`) | 52 unexecuted branches; 3/3 interactive controls never touched; unwalked on phone/touch | Controls: `map`, `respawn-input` · 0-hit branches: `web/src/board/Tokens.tsx:59`, `web/src/board/Tokens.tsx:153` · (438/590 lines) |
| 3 | 84 | SkullRecap (`web/src/player/SkullRecap.tsx`) | very low code coverage (7% lines); 1/1 interactive controls never touched; unwalked on phone/touch | Controls: `skull-recap-close` · (2/27 lines) |
| 4 | 77 | SessionView (`web/src/session/SessionView.tsx`) | 41 unexecuted branches; 7/28 interactive controls never touched; unwalked on phone/touch | Controls: `session-follow-again`, `session-toast-undo`, `all-games-tab`, `all-games` · 0-hit branches: `web/src/session/SessionView.tsx:75`, `web/src/session/SessionView.tsx:92` · (615/769 lines) |
| 5 | 77 | Landing (`web/src/landing/Landing.tsx`) | 5 unexecuted branches; 5/17 interactive controls never touched; unwalked on phone/touch | Controls: `open-match-pick`, `open-match-upload-file`, `open-match-retry`, `open-match-upload` · 0-hit branches: `web/src/landing/Landing.tsx:185`, `web/src/landing/Landing.tsx:225` · (115/203 lines) |
| 6 | 77 | Events (`web/src/player/Events.tsx`) | 9 unexecuted branches; 3/9 interactive controls never touched; unwalked on phone/touch | Controls: `events-search-clear`, `events-now`, `events-save` · 0-hit branches: `web/src/player/Events.tsx:113`, `web/src/player/Events.tsx:116` · (96/115 lines) |
| 7 | 77 | Canvas drawing & map layers (`web/src/board/Layers.tsx`) | 116 unexecuted branches; 1/3 interactive controls never touched; unwalked on phone/touch | Controls: `map` · 0-hit branches: `web/src/board/Layers.tsx:229`, `web/src/board/Layers.tsx:230` · (994/1642 lines) |
| 8 | 76 | TopBarParts (`web/src/board/TopBarParts.tsx`) | 44 unexecuted branches; 3/17 interactive controls never touched; unwalked on phone/touch | Controls: `hero-menu-souls`, `hero-menu-clear-doors`, `portrait-menu` · 0-hit branches: `web/src/board/TopBarParts.tsx:81`, `web/src/board/TopBarParts.tsx:89` · (496/572 lines) |
| 9 | 76 | TopBar (`web/src/board/TopBar.tsx`) | 6 unexecuted branches; 2/9 interactive controls never touched; unwalked on phone/touch | Controls: `tb-name`, `retake` · 0-hit branches: `web/src/board/TopBar.tsx:227`, `web/src/board/TopBar.tsx:272` · (259/337 lines) |
| 10 | 75 | Phone board shell & sheets (`web/src/board/Board.tsx`) | 27 unexecuted branches; 4/33 interactive controls never touched; unwalked on phone/touch | Controls: `phone-done`, `phone-match-save`, `phone-match-reset`, `header.p-top` · 0-hit branches: `web/src/board/Board.tsx:1639`, `web/src/board/Board.tsx:1642` · (1674/2170 lines) |
| 11 | 75 | Board header, status & overlays (`web/src/board/Board.tsx`) | 190 unexecuted branches; 3/28 interactive controls never touched; unwalked on phone/touch | Controls: `dismiss-rejection`, `Share`, `update-reload` · 0-hit branches: `web/src/board/Board.tsx:140`, `web/src/board/Board.tsx:141` · (1674/2170 lines) |
| 12 | 75 | JoinCard (`web/src/board/JoinCard.tsx`) | 4 unexecuted branches; 3/5 interactive controls never touched; unwalked on phone/touch | Controls: `form.join`, `input.input`, `Colour: *` · 0-hit branches: `web/src/board/JoinCard.tsx:14`, `web/src/board/JoinCard.tsx:15` · (33/33 lines) |
| 13 | 75 | Doorway & empty-map context menus (`web/src/board/Layers.tsx`) | 9 unexecuted branches; 1/9 interactive controls never touched; unwalked on phone/touch | Controls: `door-menu-link` · 0-hit branches: `web/src/board/Layers.tsx:900`, `web/src/board/Layers.tsx:904` · (994/1642 lines) |
| 14 | 74 | GameTooltip (`web/src/player/GameTooltip.tsx`) | 19 unexecuted branches; 2/4 interactive controls never touched; unwalked on phone/touch | Controls: `game-tooltip-float` · 0-hit branches: `web/src/player/GameTooltip.tsx:137`, `web/src/player/GameTooltip.tsx:143` · (262/289 lines) |
| 15 | 74 | Player transport & match source (`web/src/player/Player.tsx`) | 53 unexecuted branches; 1/28 interactive controls never touched; unwalked on phone/touch | Controls: `match-retry` · 0-hit branches: `web/src/player/Player.tsx:50`, `web/src/player/Player.tsx:52` · (491/689 lines) |

## 3. Unmapped UI (Missing From `docs/qa/feature-map.md`)

_All inventory items are currently linked to `feature-map.md` rows._

## 4. 0-Hit UI Components & Top Unexecuted Branches (`file:line`)

### Highest-Signal Unexecuted UI Branches

| Location | Area | Line Cov | Source Snippet |
|---|---|---:|---|
| `web/src/player/Player.tsx:319` | Browser WASM parse & upload progress | 71% | `const stale = () => !!app && canUpload() && staleUpload(h.job());` |
| `web/src/player/Player.tsx:320` | Browser WASM parse & upload progress | 71% | `const staleClient = () => !app && canUpload() && staleUpload(h.job()) &&` |
| `web/src/board/Tokens.tsx:59` | Tokens | 74% | `const label = () => (p.what ? `${p.name \|\| "Someone"} · ${p.what}` : p` |
| `web/src/board/Tokens.tsx:153` | Tokens | 74% | `if (!e \|\| !("PlayerState" in e.record)) return undefined;` |
| `web/src/session/SessionView.tsx:75` | SessionView | 80% | `const noteOpen = (key: string, ok: boolean) => setOpenable((m) => (m.get` |
| `web/src/session/SessionView.tsx:92` | SessionView | 80% | `if (stillWanted) noteOpen(key, true);` |
| `web/src/landing/Landing.tsx:185` | Landing | 57% | `ref={pick}` |
| `web/src/landing/Landing.tsx:225` | Landing | 57% | `<ReplayHelp class="inline" id={/^[1-9]\d{0,11}$/.test(matchId().trim()) ` |
| `web/src/player/Events.tsx:113` | Events | 83% | `row?.scrollIntoView({ block: "nearest", behavior: untrack(p.playing) ? "` |
| `web/src/player/Events.tsx:116` | Events | 83% | `if (p.playing()) setFollow(true);` |
| `web/src/board/Layers.tsx:229` | Canvas drawing & map layers | 61% | `const keys = new Set(peer.state?.picked ?? []);` |
| `web/src/board/Layers.tsx:230` | Canvas drawing & map layers | 61% | `if (!keys.size \|\| peer.state?.scene !== p.scene) return [];` |
| `web/src/board/TopBarParts.tsx:81` | TopBarParts | 87% | `setUnit(host.clientWidth / BAR \|\| 1);` |
| `web/src/board/TopBarParts.tsx:89` | TopBarParts | 87% | `class={cx("tb-host", p.class, p.art.images.has("tb-mask") && "pack-art",` |
| `web/src/board/TopBar.tsx:227` | TopBar | 77% | `class={editingTotal(t).length > 0 && "touched"}` |
| `web/src/board/TopBar.tsx:272` | TopBar | 77% | `const pl = () => resolveMenuTarget(m)?.player ?? m.player;` |
| `web/src/board/Board.tsx:1639` | Phone board shell & sheets | 77% | `if (typeof document === "undefined") return;` |
| `web/src/board/Board.tsx:1642` | Phone board shell & sheets | 77% | `const isPhonePlayer = isPhone && inPlayer();` |
| `web/src/board/Board.tsx:140` | Board header, status & overlays | 77% | `class={cx("save", v().kind === "connecting" ? "syncing" : v().kind === "` |
| `web/src/board/Board.tsx:141` | Board header, status & overlays | 77% | `data-tip={p.quiet && v().kind === "saved" ? v().text : undefined}` |
| `web/src/board/JoinCard.tsx:14` | JoinCard | 100% | `const [name, setName] = createSignal(p.initial?.name ?? "");` |
| `web/src/board/JoinCard.tsx:15` | JoinCard | 100% | `const [color, setColor] = createSignal(p.initial?.color ?? Math.floor(Ma` |
| `web/src/board/Layers.tsx:900` | Doorway & empty-map context menus | 61% | `if (m && (!editor() \|\| !canEditEntities() \|\| resolveDoorIndex(sceneD` |
| `web/src/board/Layers.tsx:904` | Doorway & empty-map context menus | 61% | `if (m && (!editor() \|\| !canEditEntities() \|\| m.scene !== p.scene)) s` |
| `web/src/player/GameTooltip.tsx:137` | GameTooltip | 91% | `const slot = () => SLOT_CLASS[p.record.slot ?? "spirit"];` |

## 5. Non-Click & Hard-to-Consider Interaction Gaps (32/41 triggered in trace)

**Recorded interaction types:** `hover`: 534, `key`: 190, `click`: 97, `rclick`: 56, `touch`: 47, `drag`: 21, `resize`: 15, `focus`: 10, `wheel`: 3, `long-press`: 2
**Keys exercised:** `1`, `2`, `3`, `ArrowRight`, `Control+z`, `Enter`, `Escape`, `Space`, `Tab`, `a`, `e`, `f`, `k`, `s`, `v`, `w`
**Resize / orientation transitions:** `1024x600->800x600`, `1440x900->1024x600`, `1440x900->800x600`, `360x800->390x844`, `390x844->360x800`, `390x844->615x344`, `615x344->768x1024`, `768x1024->1024x768`, `800x600->1440x900`, `desktop->narrow-desktop`, `narrow-desktop->desktop`, `phone->tablet` (orientations seen: `desktop:landscape`, `narrow-desktop:landscape`, `phone:landscape`, `phone:portrait`, `phone:portrait->landscape`, `tablet:landscape`, `tablet:landscape->portrait`, `tablet:portrait`, `tablet:portrait->landscape`)

| Category | Interaction Surface | Viewport | Observed | Missing (`type × viewport`) |
|---|---|---|---|---|
| `keyboard-focus` | Hover hero kill/revive shortcut (K) | desktop | key @ desktop | never hover'd at desktop |
| `keyboard-focus` | Hover hero camera track shortcut (F) | desktop | key @ desktop | never hover'd at desktop |
| `multi-user-state` | Multi-user edit conflict skipped undo/redo toast (TD-160) | both | multi-user @ desktop | never key'd at desktop; never key'd at phone; transient never reached |
| `resize-orientation` | Resize desktop <-> narrow desktop (1024x600 / 800x600) | desktop | resize @ narrow-desktop | never resize'd at desktop |
| `resize-orientation` | Phone orientation switch portrait <-> landscape (390x844 <-> 615x344) | phone | resize @ phone | never touch'd at phone |
| `resize-orientation` | Tablet touch viewport (768x1024 / 1024x768) | phone | resize @ tablet | never resize'd at phone; never touch'd at phone |
| `multi-user-state` | Multi-user Follow & Presenting state (2 contexts) | both | multi-user @ desktop, phone | never click'd at desktop; never click'd at phone |
| `multi-user-state` | Multi-user live grant revocation / No access state | both | multi-user @ desktop, phone | transient never reached |
| `keyboard-focus` | Tab key: All builds hold & dialog Tab focus order | desktop | focus @ desktop | never key'd at desktop |
| `gesture-drag` | Freehand stroke / arrow / laser drag on minimap | both | drag @ desktop, phone | never touch'd at phone |
| `gesture-drag` | Objective vertical HP drag scrub (#55) | both | — **never triggered** | never drag'd at desktop; never drag'd at phone |
| `context-menu` | Right-click placed drawing/comment menu | both | rclick @ desktop | never long-press'd at phone |
| `context-menu` | Right-click doorway & empty-map menu | both | rclick @ desktop | never long-press'd at phone |
| `context-menu` | Right-click objective context menu | both | rclick @ desktop | never long-press'd at phone |
| `gesture-drag` | Touch long-press context menu (tokens/objectives/doors/placed) | phone | long-press @ phone | never touch'd at phone |
| `gesture-drag` | SceneTree drag reorder & group nesting | desktop | — **never triggered** | never drag'd at desktop |
| `gesture-drag` | Hero token drag on minimap | both | — **never triggered** | never drag'd at desktop; never drag'd at phone; never touch'd at phone |
| `multi-user-state` | Multi-user live remote token drag / laser / hover preview | both | — **never triggered** | multi-user never reached; never drag'd at desktop; never drag'd at phone |
| `context-menu` | Right-click portrait context menu | both | — **never triggered** | never rclick'd at desktop; never long-press'd at phone |
| `gesture-drag` | Map wheel zoom / touch pinch zoom & pan | both | wheel @ desktop | never wheel'd at phone; never drag'd at desktop; never drag'd at phone |
| `hover-ui` | Nested / component GameTooltip hover | both | — **never triggered** | never hover'd at desktop |
| `hover-ui` | Pinned GameTooltip (click / phone tap) | both | — **never triggered** | never click'd at desktop; never click'd at phone; never touch'd at phone |
| `gesture-drag` | Floating HeroCard panel drag & z-order front-bring | desktop | — **never triggered** | never drag'd at desktop |
| `transient-state` | Loading & replay upload / WASM parse progress state | both | — **never triggered** | transient never reached |
| `gesture-drag` | Timeline scrubber drag | both | drag @ desktop, phone | never touch'd at phone |
| `keyboard-focus` | ChromeTip keyboard focus (`data-tip`) | both | focus @ desktop | never focus'd at phone; never key'd at desktop; never key'd at phone |
| `transient-state` | Undo toast (Landing remove / Board clear-ink / Session tab-remove) | both | transient @ desktop | never click'd at desktop; never click'd at phone |

## 6. Route × Viewport State Matrix (Instrumented Traces)

| Route / State | desktop | narrow-desktop | tablet | phone |
|---|:---:|:---:|:---:|:---:|
| `landing` | 2 act / 9 seen | 0 act / 1 seen | — **unwalked** | 0 act / 1 seen |
| `board:scene` | 118 act / 262 seen | 0 act / 2 seen | — **unwalked** | 11 act / 28 seen |
| `board:player` | 389 act / 813 seen | 0 act / 2 seen | — **unwalked** | 13 act / 30 seen |
| `session:scene` | 2 act / 9 seen | — **unwalked** | — **unwalked** | 1 act / 2 seen |
| `session:player` | 15 act / 32 seen | — **unwalked** | 4 act / 10 seen | 17 act / 39 seen |
| `dead-link` | 0 act / 3 seen | — **unwalked** | — **unwalked** | — **unwalked** |

## 7. Never-Touched Web Interactive Controls (68/353)

- **board:both** (25): `dismiss-rejection`, `phone-done` *(phone)*, `phone-match-save` *(phone)*, `phone-match-reset` *(phone)*, `header.p-top` *(phone)*, `Share`, `update-reload`, `button`, `hero-clear`, `form.join`, `input.input`, `Colour: *`, `door-menu-link`, `button.switch`, `session-follow-*`, `span.name`, `button.btn`, `respawn-input` _(+4 more)_
- **board:player** (13): `events-search-clear`, `events-now`, `events-save`, `parse-browser`, `parse-browser-file`, `upload-cancel`, `match-retry`, `souls-input`, `tb-name-input`, `replay-prompt-retry`, `replay-prompt-file`, `skull-recap-close`
- **board:scene** (1): `clear-pop`
- **dead-link** (1): `New board`
- **global** (4): `form.dialog`, `feedback-link`, `feedback-close`, `feedback-match-check`
- **landing** (5): `open-match-pick`, `open-match-upload-file`, `open-match-retry`, `open-match-upload`, `Board title`
- **session** (10): `add-match-file`, `add-match-pick`, `add-match-upload`, `session-follow-again`, `session-toast-undo`, `all-games-tab`, `all-games`, `update-reload`, `all-games-list`

## 8. Game Data Coverage & Dataset Match Selection

Active pack inventory: **`6864-upgrades`** (client `6864`, rev `11254827`, Nov 18 2026; **28** historical patch tooltip overlays `6711–6860`). Packs observed in traces: `pack (6864)`.

| Entity Universe | Rendered in Trace | Inspected / Tooltip Hovered | Universe | Inspected % |
|---|---:|---:|---:|---:|
| **Release Heroes (sheets opened)** | 22 | 22 | 44 | 50.0% |
| **Items (tooltips hovered)** | 126 | 85 | 195 (57 active, 96 passive, 64 component-upgrades) | 43.6% |
| **Hero Abilities (tooltips hovered)** | 88 | 85 | 176 | 48.3% |
| **Ability T3 Upgrade Cards Inspected** | 88 | 85 | 176 (525 total tiers) | 48.3% |
| **Map Objects & Doorways** | 15 | 15 | 19 | 78.9% |
| **Build-Order Shapes** | 2 | 2 | 7 (`bought`, `sold`, `merged`, `removed`, `later`, `empty`, `unavailable`) | 28.6% |
| **Status Effects Panel** | yes (desktop, narrow-desktop, phone, tablet) | seen | 1246 (3 hard CC) | — |

### Sample Never-Inspected Entities
- **Heroes never opened (22):** Baba, Billy, Drifter, Dynamo, Grey Talon, Holliday, Ivy, Kelvin, Lady Geist, McGinnis, Mina, Mo & Krill …
- **Active items never tooltip-hovered (44/57):** Golden Goose Egg (T1), Rusted Barrel (T1), Grit (T1), Healing Rite (T1), Cold Front (T2), Spirit Sap (T2), Guardian Ward (T2), Restorative Locket (T2), Return Fire (T2), Decay (T3) …
- **Hero abilities with T3 upgrade card never inspected (91/176):** Baba: Feed The Birds, Baba: Threadsap, Baba: Baba's Brew, Baba: Granny Long Legs, Billy: Rising Ram, Billy: Bashdown, Billy: Blasted, Billy: Chain Gang, Drifter: Bloodscent, Drifter: Eternal Night …

### Recommended Cached Matches (Greedy Set Cover — Standard 6v6 Only)

| Priority | Match ID | Source | Patch | Newly Covered Entities | Highlights |
|---:|---|---|---:|---:|---|
| 1 | `134623152` | `local-timeline` | 6860 | **+105** | 8 new heroes (Vindicta, Lady Geist, Dynamo, Grey Talon, Yamato, Billy…); 34 items; 32 abilities (26 at T3); stacks |
| 2 | `129738985` | `local-timeline` | 6839 | **+11** | 0 new heroes (); 5 items; 3 abilities (3 at T3); stacks |
| 3 | `108440637` | `local-match-meta` | summary | **+1** | 1 new heroes (Drifter) |

**Local corpus status:** 3 cached standard-6v6 matches locally (2 full timelines: `129738985` [patch 6839], `134623152` [patch 6860]; plus summary-only `108440637`; Street Brawl `122134063` strictly excluded). Together they reach **26/44 heroes (59.1%)**, **121/195 items (62.1%)**, and **84/176 hero abilities (47.7%)** (76 at T3).
**Pass-referenced matches not yet cached locally:** `130816395`, `142815246` (e.g. `142815246` carries Doorman doorways). **To grow the local corpus without hitting Steam/CDN or prod's replay queue:** list already-cached prod timelines read-only with `just stats timelines` and pull 4–6 diverse standard-6v6 timelines covering the remaining 18 heroes via `just pull-timeline <id> cdn --dev`.

## 9. Desktop-App & Release-Gated Surfaces (Tracked Separately)

- Desktop-app: ReplayPicker (`web/src/player/ReplayPicker.tsx`) — 6 interactive items (6 never-touched in web), 11/130 lines
- Desktop-app: OpenLink (`web/src/ui/OpenLink.tsx`) — 12 interactive items (9 never-touched in web), 31/74 lines
- Desktop-app: ReplaysFolder (`web/src/player/ReplaysFolder.tsx`) — 5 interactive items (4 never-touched in web), 94/160 lines
- Desktop-app: Player (`web/src/player/Player.tsx`) — 2 interactive items (2 never-touched in web), 491/689 lines
- Desktop-app: Board (`web/src/board/Board.tsx`) — 1 interactive items (1 never-touched in web), 1674/2170 lines
