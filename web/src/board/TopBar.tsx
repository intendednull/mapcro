// The in-game top bar (design/shared/topbar.js, ported; spec in design/parity/README.md): hero
// portraits, souls with team totals, the scene clock and each player's ult ring. Everything is
// edited in place: click souls or the clock to type; drag around a ring or scroll on it to set
// the cooldown, click it for ready. No health: the board doesn't track it. An editor's right
// click on a portrait (or its token on the map, feedback #53) opens its hero's menu: kill or
// revive, vision, change hero, rename. The player's name (the one typed into the slot, else the
// open match's in-game name; spec §6b "Names") leads the portrait's hover label, as in Player;
// never under the bar (TopBarParts.tsx).
// "Rename…" opens its editor in place, under the portrait, while it is open.
//
// A scene that holds a snapshot of its frame's builds (docs/specs/map-state.md, phase 2) shows
// them as Player does: a click on a portrait opens that hero's build, All builds and holding Tab
// open the twelve, with the same view state, so followers see them (board/buildPanels.ts). The
// column reads the snapshot through the build interface (mapstate/buildView.ts); on the phone's
// compact bar (`p.compact`), builds open in `PhoneBuildSheet`. A scene saved from the open match
// before it could hold one offers Retake on desktop.

import { rosterTeamName } from "../map/model";
import { For, Show, batch, createEffect, createMemo, createResource, createSignal, onCleanup, onMount } from "solid-js";
import { cx } from "../ui/cx";
import { formatClock, parseClock } from "../core/clock";
import { parseSouls, splitTotal, teamTotal } from "../core/souls";
import { colorOf } from "../core/device";
import type { RecordId } from "../gen/RecordId";
import type { WorldPos } from "../gen/WorldPos";
import type { Art } from "../map/pack";
import type { Viewpoint } from "../map/transform";
import { InlineEdit } from "../ui/InlineEdit";
import type { BoardState, Player, Slot } from "./state";
import { BarClock, EyeIcon, PortraitSlot, RejuvBadge, RejuvTimer, RespawnTimer, Souls, TeamColumn, TeamScore, TopBarFrame, UltRing, portraitTitle } from "./TopBarParts";
import { aliveOps } from "./Tokens";
import { slotPlaceholder } from "./roster";
import { LIMITS } from "../gen/limits";
import { ContextMenu, type MenuItem } from "../ui/ContextMenu";
import type { SceneState } from "../gen/SceneState";
import { captured } from "../mapstate/build";
import { toggleSightOps } from "../mapstate/edit";
import { heroDraw } from "../mapstate/shown";
import { type MapState, sameValue } from "../mapstate/state";
import { holdsBuild, sceneBuildView } from "../mapstate/buildView";
import { canRetake, retakeOps, slotKey } from "../match/save";
import { ladderKeyFor, loadStatTable, tableKeyFor, type LoadedTable } from "../match/stats";
import { BuildColumn } from "../player/BuildColumn";
import { centreTimer, effectiveCamp } from "../player/Camps";
import { DOORMAN_HERO_ID } from "../player/Doors";
import type { PlayerHost } from "../player/host";
import { newRecordId } from "../wasm/mapcro_wasm.js";
import { buildPanels } from "./buildPanels";
import { PhoneBuildSheet } from "./PhoneBuildSheet";

export function TopBar(p: {
  state: BoardState;
  /** The Player host: its view state holds which builds are open, and its match is Retake's. */
  host: PlayerHost;
  art: Art;
  vp: Viewpoint;
  scene: RecordId | undefined;
  /** The scene's frame (Board's `mapState()` on a scene): what the bar draws. The records are
   * read only to edit them. */
  ms: MapState;
  compact?: boolean;
  readOnly?: boolean;
  /** True while mirroring a presenter: only un-heard local overrides are auto-cleared here. */
  following?: () => boolean;
  /** A click on a portrait: pick that slot's hero. */
  onPickHero?: (slot: RecordId) => void;
  /** A click on a hero's portrait focuses it on the map (Board's focusHero). */
  onFocus?: (team: string, slot: number) => void;
  /** Currently camera-tracked hero slot key ("amber-0"). */
  trackedHero?: () => string | undefined;
  /** Double-click on a portrait or `hero-menu-track` toggles camera tracking. */
  onTrackHero?: (slotKey: string) => void;
  /** Hands the board the hero menu, to open from a token's right click on the map (feedback
   * #53); `undefined` once this bar is gone. */
  bindMenu?: (open: ((player: RecordId, at: { x: number; y: number }, fromToken?: boolean) => void) | undefined) => void;
  /** Doorman `hero-menu`: place a doorway (from portrait -> Step 1; from map token -> Step 2 beside token). */
  onPlaceDoorway?: (team: "amber" | "sapphire", fromPos?: WorldPos) => void;
  /** Doorman `hero-menu`: remove all doors belonging to that team in one tx. */
  onClearDoorways?: (team: "amber" | "sapphire") => void;
}) {
  const friend = () => (p.vp === "sapphire" ? "Sapphire" : "Amber");
  const enemy = () => (friend() === "Amber" ? "Sapphire" : "Amber");
  const players = createMemo(() => new Map(p.state.playersIn(p.scene).map((pl) => [pl.state.slot, pl])));
  // One object per (slot, player) pair, so the columns keep their DOM across edits.
  const pairs = new Map<string, { slot: Slot; player: Player }>();
  const team = (t: "Amber" | "Sapphire") =>
    p.state
      .roster()
      .filter((s) => s.slot.team === t)
      .flatMap((s) => {
        const pl = players().get(s.id);
        if (!pl) return [];
        const k = `${s.id}:${pl.id}`;
        let pair = pairs.get(k);
        if (!pair) pairs.set(k, (pair = { slot: s, player: pl }));
        return [pair];
      });
  /** The slot's hero in this scene's frame. */
  const heroOf = (s: Slot) => p.ms.hero(slotKey(s.slot.team, s.slot.slot));
  const total = (t: "Amber" | "Sapphire") => teamTotal(team(t).map((x) => heroOf(x.slot).souls()));
  const editable = () => !p.readOnly && p.state.canEdit();
  const sceneRow = () => p.state.scenes().find((s) => s.id === p.scene);
  // The scene's snapshot (map-state spec §4.5): what it says it holds. None: a scene from before.
  const stateRow = createMemo(() => p.state.rowsIn<SceneState>("SceneState", p.scene)[0]);
  const snap = createMemo(() => captured(stateRow()?.r?.more), undefined, { equals: sameValue });
  /** The hero a slot holds in this scene: its own once the scene holds its heroes (spec D2),
   * else the board roster's. */
  const heroIn = (x: { slot: Slot }) => heroOf(x.slot).hero();
  const hasBuilds = () => snap().builds;
  const validOpenKey = createMemo(() => {
    const k = p.host.openBuild();
    if (!k || !hasBuilds()) return undefined;
    for (const t of [friend(), enemy()] as const) {
      for (const x of team(t)) {
        if (slotKey(t, x.slot.slot.slot) === k) {
          return holdsBuild(x.player.state.more, snap().rows, heroIn(x), snap().heroes) ? k : undefined;
        }
      }
    }
    return undefined;
  });
  let el: HTMLDivElement | undefined;
  const panels = buildPanels(p.host, () => el, hasBuilds, (key) => validOpenKey() === key);
  // Clear stale build view-state on a buildless scene or after a `!holdsBuild` hero swap, while
  // preserving a followed presenter's heard values (the presenter clears its own and sends).
  createEffect(() => {
    if (!p.scene || p.state.roster().length === 0) return;
    const isFollowing = p.following?.() ?? false;
    if (!hasBuilds()) {
      if (!isFollowing) {
        if (p.host.openBuild() || p.host.allBuilds() || p.host.buildPopover() !== "none") panels.close();
      } else {
        batch(() => {
          if (p.host.openBuild() && !p.host.buildInspectHeard()) p.host.setOpenBuild(undefined);
          if (p.host.allBuilds() && !p.host.buildAllHeard()) p.host.setAllBuilds(false);
          if (p.host.buildPopover() !== "none" && !p.host.buildPopoverHeard()) p.host.setBuildPopover("none");
        });
      }
      return;
    }
    if (p.host.openBuild() && !validOpenKey() && (!isFollowing || !p.host.buildInspectHeard())) {
      batch(() => {
        p.host.setOpenBuild(undefined);
        if (p.host.buildPopover() !== "none") p.host.setBuildPopover("none");
      });
    }
  });
  // Double-click / double-tap portrait toggles camera tracking, suppresses duplicate 2nd ping,
  // and closes BuildColumn if click 1 just opened it (spec §2.1).
  let lastPortraitTap: { key: string; t: number; wasBuildOpen: boolean } | undefined;
  onMount(() => {
    const clearTap = (e: PointerEvent) => {
      if (!(e.target as Element | null)?.closest?.(".tb-focus")) lastPortraitTap = undefined;
    };
    document.addEventListener("pointerdown", clearTap, true);
    onCleanup(() => document.removeEventListener("pointerdown", clearTap, true));
  });
  const clickPortrait = (e: MouseEvent, team: "Amber" | "Sapphire", slotNum: number, hasBuild: boolean) => {
    const key = slotKey(team, slotNum);
    const now = performance.now();
    const isDouble =
      !e.shiftKey &&
      lastPortraitTap?.key === key &&
      now - lastPortraitTap.t < 350;
    if (isDouble) {
      const openedOnFirst = hasBuild && !lastPortraitTap!.wasBuildOpen && panels.expanded(key);
      lastPortraitTap = undefined;
      if (openedOnFirst) panels.close();
      p.onTrackHero?.(key);
      return;
    }
    const wasBuildOpen = hasBuild && panels.expanded(key);
    lastPortraitTap = e.shiftKey ? undefined : { key, t: now, wasBuildOpen };
    if (hasBuild) panels.toggle(key);
    else if (p.host.openBuild() || p.host.allBuilds()) panels.close();
    p.onFocus?.(team, slotNum);
  };
  // The snapshot's patch: its stat table (calculated stats) and investment ladder, as Player's.
  const patch = () => snap().patch;
  const [statTable] = createResource(() => (hasBuilds() && tableKeyFor(p.art.stats, patch())) || false, (key) => loadStatTable(p.art.stats, key || null));
  const [ladderTable] = createResource(() => (hasBuilds() && ladderKeyFor(p.art.stats, patch())) || false, (key) => loadStatTable(p.art.stats, key || null));
  // A resource keeps its last value while the next key loads: never show another patch's numbers.
  const current = (t: LoadedTable | undefined, key: string | null) => (t && key && p.art.stats?.tables.get(key)?.clientVersion === t.data.client_version ? t : undefined);
  /** The frame's match second: where the snapshot was taken. */
  const frameT = () => sceneRow()?.scene.source?.t ?? sceneRow()?.scene.clock ?? 0;
  /** Unedited snapshot time (`Scene.source.t`) for Rejuv and Mid-Boss timers (plan §2). */
  const sourceT = () => sceneRow()?.scene.source?.t ?? 0;
  const rejuv = createMemo(() => p.ms.scene().rejuv() ?? []);
  const held = (t: "Amber" | "Sapphire") => rejuv().find((r) => r.team === t.toLowerCase());
  const bossKey = () => p.art.model.markers.find((m) => m.kind === "midboss")?.key;
  const centre = createMemo(() => {
    const k = bossKey();
    const base = k ? p.ms.marker(k).camp() : p.ms.scene().bossCamp();
    const own = k ? p.ms.marker(k).status() : undefined;
    // Contradicting status override (e.g. reviving Mid-Boss) wins over baseline respawn timer (plan §2, §4);
    // matching `Destroyed` from a legacy save → Retake keeps the baseline respawn timer.
    return centreTimer(rejuv(), effectiveCamp(own, base));
  });
  const respawnAt = () => { const c = centre(); return c.kind === "respawn" ? c.at : undefined; };
  // Retake (spec D10): what this scene didn't capture, from its own moment of the open match.
  const sceneWaves = () =>
    new Map(
      p.state
        .rowsIn<import("../gen/Wave").Wave>("Wave", p.scene)
        .map((w) => [w.r.lane, { id: w.id, t: w.r.t, ...(w.r.more ? { more: w.r.more } : {}) }]),
    );
  const retakable = () => {
    const sc = sceneRow();
    return editable() && !p.compact && !!sc && canRetake(sc.scene, stateRow()?.r?.more, p.host.tl(), undefined, p.art.model.markers, p.state.playersIn(p.scene), p.state.roster(), sceneWaves());
  };
  const retake = () => {
    const sc = sceneRow();
    const tl = p.host.tl();
    if (!sc || !tl) return;
    const st = stateRow();
    const txs = retakeOps(sc, st ? { id: st.id, more: st.r?.more } : undefined, p.state.playersIn(p.scene), p.state.roster(), tl, newRecordId, undefined, p.art.model.markers, sceneWaves());
    // In order, stopping at a refusal: the scene's state is last, so it never claims builds
    // that weren't written.
    for (const tx of txs) if (!p.state.edit(tx)) break;
  };
  /** A team's kills at the frame, if every hero's were captured. */
  const teamKills = (t: "Amber" | "Sapphire") => {
    const each = team(t).map((x) => (holdsBuild(x.player.state.more, snap().rows, heroIn(x), snap().heroes) ? x.player.state.more?.kills : undefined));
    return each.length && each.every((k) => typeof k === "number") ? (each as number[]).reduce((a, b) => a + b, 0) : null;
  };
  const focus = (id: RecordId) => (on: boolean) => p.state.presence({ focus: on ? id : null });
  /** The slot's name as its token says it (`HeroState.name`): the scene's own, then the one
   * typed on the board, both shown whatever Names says, then the open match's, under Names. */
  const nameOf = (s: Slot) => heroOf(s).name() ?? undefined;
  // "Rename…" in the menu: opens the slot's name editor, in place under its portrait.
  const [renaming, setRenaming] = createSignal<RecordId>();
  const openName = new Map<RecordId, () => void>();
  const rename = (id: RecordId) => {
    setRenaming(id);
    openName.get(id)?.();
  };
  // The portrait menu: one at a time, for a (slot, player) pair, at the pointer.
  const [menu, setMenu] = createSignal<{ slot: Slot; player: Player; label: string; at: { x: number; y: number }; fromToken?: boolean }>();
  const openMenu = (e: MouseEvent, slot: Slot, player: Player, label: string) => {
    // Editors only; a text field (the souls being typed) keeps the browser's menu.
    const t = e.target as HTMLElement;
    if (!editable() || t.closest("input, textarea, [contenteditable]")) return;
    e.preventDefault();
    // From the keyboard (the menu key, Shift+F10) there is no pointer: under the portrait.
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const at = e.clientX === 0 && e.clientY === 0 ? { x: r.left + 4, y: r.bottom - 4 } : { x: e.clientX, y: e.clientY };
    setMenu({ slot, player, label, at });
  };
  // The same menu from a hero's token on the map: its player in this scene, editors only.
  if (p.bindMenu) {
    const bind = p.bindMenu;
    bind((id, at, fromToken) => {
      if (!editable()) return;
      const player = [...players().values()].find((pl) => pl.id === id);
      const slot = player && p.state.roster().find((s) => s.id === player.state.slot);
      if (!player || !slot) return;
      const held = heroIn({ slot });
      const hero = held != null ? p.art.heroes.get(held) : undefined;
      setMenu({ slot, player, label: portraitTitle(nameOf(slot) || slotPlaceholder(slot.slot.team, slot.slot.slot), hero), at, ...(fromToken ? { fromToken: true } : {}) });
    });
    onCleanup(() => bind(undefined));
  }
  // The hero the menu is for, as it is now; gone (a scene flip, a removed slot): the menu closes.
  const menuPlayer = () => {
    const m = menu();
    const pl = m && players().get(m.slot.id);
    return pl && pl.id === m.player.id ? pl : undefined;
  };
  createEffect(() => {
    if (menu() && (!menuPlayer() || !editable())) setMenu(undefined);
  });

  const column = (t: "Amber" | "Sapphire", side: "friend" | "enemy") => (
    <TeamColumn team={t} side={side}>
      <For each={team(t)}>
        {({ slot, player }) => {
          const h = heroOf(slot);
          const heroId = h.hero;
          const hero = () => (heroId() != null ? p.art.heroes.get(heroId()!) : undefined);
          const label = () => nameOf(slot) || slotPlaceholder(t, slot.slot.slot);
          let openSouls: (() => void) | undefined;
          // The hero's build, if the snapshot holds one that is still this slot's hero's.
          const key = slotKey(t, slot.slot.slot);
          const has = () => hasBuilds() && holdsBuild(player.state.more, snap().rows, heroId(), snap().heroes);
          const open = () => has() && panels.expanded(key);
          // All builds and Tab mount the twelve once: after that they stay, hidden (as Player's).
          const allShown = createMemo((was: boolean) => was || (has() && panels.all()), false);
          const view = sceneBuildView({ more: () => player.state.more, rows: () => snap().rows, hero: () => heroId() ?? 0, alive: h.alive, patch, time: frameT });
          // Under `has("sight")`, portrait dimming follows heroDraw (never dimming under Vision All);
          // on old scenes (`!has("sight")`), keeps legacy D5 (`!h.inSight()`).
          const dimmed = () =>
            heroDraw(
              { team: t.toLowerCase() as "amber" | "sapphire", inSight: h.inSight(), lastSeen: null },
              { vision: p.host.vision(), lastSeen: false },
              p.ms.has("sight"),
              true,
            ).as === "faded";
          return (
            <PortraitSlot
              team={t}
              side={side}
              roster={slot.slot}
              art={p.art}
              hero={hero()}
              dead={!h.alive()}
              unseen={dimmed()}
              tracked={p.trackedHero?.() === key}
              class={open() && "build-open"}
              title={portraitTitle(label(), hero())}
              onContextMenu={(e) => openMenu(e, slot, player, portraitTitle(label(), hero()))}
              souls={
                <div class="tb-souls" data-testid="souls-banner" onClick={() => openSouls?.()}>
                  <InlineEdit
                    bindOpen={(o) => (openSouls = o)}
                    class="tb-souls-value"
                    label={`${label()} souls`}
                    testid="souls"
                    editable={editable()}
                    value={h.souls() == null ? "" : String(h.souls())}
                    placeholder="–"
                    maxLength={9}
                    display={() => <Souls n={h.souls()} />}
                    onEditing={focus(player.id)}
                    onCommit={(text) => {
                      const v = parseSouls(text);
                      if (v === undefined) return false;
                      p.state.edit([{ Set: { id: player.id, value: { PlayerSouls: v } } }]);
                    }}
                  />
                </div>
              }
            >
              {/* With a hero: the portrait focuses it, and an editor changes it from the corner's
                  swap button. Without one, the portrait is the picker. */}
              <Show when={!editable() || heroId() != null}>
                <button
                  class="tb-focus"
                  data-testid="focus-hero"
                  title={`${has() ? "Inspect" : "Show"} ${hero()?.name ?? label()}`}
                  aria-label={`${has() ? "Inspect" : "Show"} ${label()}${hero() ? `, ${hero()!.name}` : ""}`}
                  aria-expanded={has() ? open() : undefined}
                  aria-controls={
                    has()
                      ? p.compact
                        ? panels.all()
                          ? "phone-all-builds-list"
                          : `phone-build-${key}`
                        : `build-${t}-${slot.slot.slot}`
                      : undefined
                  }
                  onClick={(e) => clickPortrait(e, t, slot.slot.slot, has())}
                />
              </Show>
              <Show when={editable()}>
                <button
                  class={cx("tb-pick", heroId() != null && "swap")}
                  data-testid="pick-hero"
                  title={heroId() != null ? "Change hero" : "Pick hero"}
                  aria-label={heroId() != null ? "Change hero" : "Pick hero"}
                  onClick={() => p.onPickHero?.(slot.id)}
                >
                  <Show when={heroId() != null}>
                    <svg viewBox="0 0 16 16" aria-hidden="true">
                      <path d="M3 6h9l-2.5-2.5M13 10H4l2.5 2.5" />
                    </svg>
                  </Show>
                </button>
              </Show>
              <button
                class={cx("tb-vis", dimmed() && "off")}
                data-testid="tb-vision"
                disabled={!editable()}
                hidden={!editable() && !dimmed()}
                title={h.inSight() ? "In vision" : "Not seen"}
                aria-label={h.inSight() ? `${label()}, In vision` : `${label()}, Not seen`}
                aria-pressed={!h.inSight()}
                onClick={() => {
                  const ops = toggleSightOps(p.ms.has("sight"), player.id, player.state);
                  if (ops.length) p.state.edit(ops);
                }}
              >
                <EyeIcon off={!h.inSight()} />
              </button>
              <UltRing
                left={h.ult()}
                editable={editable()}
                label={label()}
                onFocus={(on) => p.state.presence({ focus: on ? player.id : null })}
                onCommit={(v) => {
                  if (v !== player.state.ult_cooldown) p.state.edit([{ Set: { id: player.id, value: { PlayerUltCooldown: v } } }]);
                }}
              />
              {/* As Player's bar: the hero level on the portrait while its build is open. */}
              <Show when={!p.compact && open() && view.level()}>
                {(lv) => <span class="tb-level" data-testid="tb-level" title="Hero level">{lv()}</span>}
              </Show>
              <Show when={!p.compact && has() && (allShown() || open())}>
                <BuildColumn visible={open} inspect={open() && !panels.all()} popover={panels.popover} view={view} art={p.art} hero={hero()} name={nameOf(slot)} id={`build-${t}-${slot.slot.slot}`} stats={current(statTable(), tableKeyFor(p.art.stats, patch()))} ladder={current(ladderTable(), ladderKeyFor(p.art.stats, patch()))} />
              </Show>
              {/* Never under the bar (styles/topbar.css); its editor, opened by "Rename…", shows
                  in place while it is open. */}
              <Show when={nameOf(slot) || renaming() === slot.id}>
                <InlineEdit
                  bindOpen={(o) => (openName.set(slot.id, o), onCleanup(() => openName.delete(slot.id)))}
                  class="pl-tb-name"
                  label={`${slotPlaceholder(t, slot.slot.slot)} name`}
                  testid="tb-name"
                  editable={editable()}
                  value={slot.slot.name}
                  display={() => nameOf(slot)}
                  placeholder={nameOf(slot) ?? ""}
                  maxLength={LIMITS.max_name}
                  onEditing={(on) => {
                    focus(slot.id)(on);
                    if (!on) setRenaming(undefined);
                  }}
                  onCommit={(text) => {
                    const v = text.trim();
                    if (v !== slot.slot.name) p.state.edit([{ Set: { id: slot.id, value: { RosterName: v } } }]);
                  }}
                />
              </Show>
            </PortraitSlot>
          );
        }}
      </For>
    </TeamColumn>
  );

  // Setting a team's total shares it out evenly over its heroes, in one transaction. While
  // someone edits it, presence `focus` names the team's first roster slot, so others can see who.
  const firstSlot = (t: "Amber" | "Sapphire") => p.state.roster().find((x) => x.slot.team === t)?.id;
  const editingTotal = (t: "Amber" | "Sapphire") => {
    const id = firstSlot(t);
    return id ? p.state.peerList().filter((x) => x.state?.focus === id && x.state.scene === p.scene) : [];
  };
  const setTotal = (t: "Amber" | "Sapphire", text: string) => {
    const v = parseSouls(text);
    if (v === undefined) return false;
    const members = team(t);
    const parts = v === null ? members.map(() => null) : splitTotal(v, members.length);
    const ops = members.map((m, i) => ({ Set: { id: m.player.id, value: { PlayerSouls: parts[i] ?? null } } }));
    if (ops.length) p.state.edit(ops);
  };
  const score = (t: "Amber" | "Sapphire", right: boolean) => {
    let openTotal: (() => void) | undefined;
    return (
      <TeamScore
        team={t}
        right={right}
        class={editingTotal(t).length > 0 && "touched"}
        onClick={() => openTotal?.()}
        label={
          <InlineEdit
            class="tb-score-label"
            label={`${rosterTeamName(t)} total souls`}
            testid={`total-edit-${t}`}
            editable={editable()}
            value={String(total(t))}
            maxLength={9}
            display={() => <Souls n={total(t)} />}
            bindOpen={(o) => (openTotal = o)}
            onEditing={(on) => p.state.presence({ focus: on ? (firstSlot(t) ?? null) : null })}
            onCommit={(text) => setTotal(t, text)}
          />
        }
      >
        <For each={editingTotal(t)}>
          {(x) => (
            <span class="tb-tag" data-tag={x.state!.name} style={{ background: colorOf(x.state!.color) }}>
              {x.state!.name || "Someone"} · editing
            </span>
          )}
        </For>
      </TeamScore>
    );
  };

  // Labels follow the hero's state live (another editor may kill it while the menu is open);
  // the items stay the same objects, so focus stays where it is.
  const menuView = (m: NonNullable<ReturnType<typeof menu>>) => {
    const pl = () => menuPlayer() ?? m.player;
    const items: MenuItem[] = [
      {
        get label() {
          return pl().state.alive ? "Kill" : "Revive";
        },
        testid: "hero-menu-life",
        run: () => p.state.edit(aliveOps(pl())),
      },
      {
        get label() {
          const r = pl().state;
          const seen = p.ms.has("sight") ? r.more?.unseen !== true && r.visible !== false : r.visible;
          return seen ? "Mark not seen" : "Mark in vision";
        },
        testid: "hero-menu-vision",
        run: () => {
          const ops = toggleSightOps(p.ms.has("sight"), pl().id, pl().state);
          if (ops.length) p.state.edit(ops);
        },
      },
    ];
    if (pl().state.placed && p.onTrackHero) {
      const slotK = slotKey(m.slot.slot.team, m.slot.slot.slot);
      items.push({
        get label() {
          return p.trackedHero?.() === slotK ? "Stop tracking" : "Track hero";
        },
        testid: "hero-menu-track",
        run: () => p.onTrackHero!(slotK),
      });
    }
    if (heroIn(m) == null && p.onFocus) items.push({ label: "Show on the map", testid: "hero-menu-focus", run: () => p.onFocus!(m.slot.slot.team, m.slot.slot.slot) });
    items.push({ label: "Rename…", testid: "hero-menu-rename", run: () => rename(m.slot.id) });
    if (p.onPickHero) items.push({ label: heroIn(m) != null ? "Change hero…" : "Pick hero…", testid: "hero-menu-hero", run: () => p.onPickHero!(m.slot.id) });
    if (heroIn(m) === DOORMAN_HERO_ID) {
      const doorTeam = m.slot.slot.team === "Amber" ? "amber" : "sapphire";
      if (p.onPlaceDoorway) {
        items.push({
          label: "Place doorway",
          testid: "hero-menu-doorway",
          run: () => p.onPlaceDoorway!(doorTeam, m.fromToken ? pl().state.pos : undefined),
        });
      }
      if (p.onClearDoorways && p.ms.scene().doors().some((d) => d.team === doorTeam)) {
        items.push({
          label: "Clear doorways",
          testid: "hero-menu-clear-doors",
          run: () => p.onClearDoorways!(doorTeam),
        });
      }
    }
    return <ContextMenu at={m.at} label={m.label} testid="hero-menu" onClose={() => setMenu(undefined)} items={items} />;
  };

  return (
    <>
      <TopBarFrame
        ref={(e) => (el = e)}
        art={p.art}
        compact={p.compact}
        class={cx(editable() && "editable", !p.compact && panels.all() && "all-builds")}
        overlay={
          <Show when={menu()} keyed>
            {menuView}
          </Show>
        }
        friend={column(friend(), "friend")}
        enemy={column(enemy(), "enemy")}
      >
        <BarClock>
          <InlineEdit
            class="tb-clock-label"
            label="scene clock"
            testid="tb-clock"
            editable={editable()}
            value={formatClock(sceneRow()?.scene.clock)}
            placeholder="0:00"
            maxLength={8}
            onEditing={(on) => p.state.presence({ focus: on ? (p.scene ?? null) : null })}
            onCommit={(t) => {
              const c = parseClock(t);
              if (c === undefined || !p.scene) return false;
              p.state.edit([{ Set: { id: p.scene, value: { SceneClock: c } } }]);
            }}
          />
        </BarClock>
        <Show when={!p.compact && hasBuilds()}>
          <button type="button" class="tb-all-builds" data-testid="all-builds" aria-expanded={panels.all()} onClick={panels.toggleAll} title="All builds">
            {panels.all() ? "▴" : "▾"} All builds <kbd>Hold Tab</kbd>
          </button>
        </Show>
        <Show when={!p.compact && panels.all()}>
          <div class="tb-build-team-kills"><b>{teamKills(friend()) ?? "—"}</b><span>Kills</span><b>{teamKills(enemy()) ?? "—"}</b></div>
        </Show>
        {/* Under All builds when the scene has both (rows a later build writes); gone while the twelve are open. */}
        <Show when={retakable() && !panels.all()}>
          <button type="button" class={cx("tb-all-builds", "tb-retake", hasBuilds() && "second")} data-testid="retake" onClick={retake} title="Retake">
            Retake
          </button>
        </Show>
        <div class="tb-scores">
          {score(friend(), false)}
          {score(enemy(), true)}
        </div>
        <Show when={p.ms.has("rejuv")}>
          <RejuvBadge held={() => held(friend())} team={friend()} side="friend" art={p.art} />
          <RejuvBadge held={() => held(enemy())} team={enemy()} side="enemy" art={p.art} />
          <RejuvTimer held={() => held(friend())} both={() => !!held(enemy())} t={sourceT} team={friend()} side="friend" art={p.art} />
          <RejuvTimer held={() => held(enemy())} both={() => !!held(friend())} t={sourceT} team={enemy()} side="enemy" art={p.art} />
        </Show>
        <Show when={p.ms.has("camps")}>
          <RespawnTimer at={respawnAt} t={sourceT} art={p.art} />
        </Show>
      </TopBarFrame>
      <Show when={p.compact && hasBuilds() && (panels.all() || !!validOpenKey())}>
        <PhoneBuildSheet
          art={p.art}
          ms={p.ms}
          snap={snap}
          frameT={frameT}
          teams={() => [friend(), enemy()] as const}
          members={team}
          openKey={validOpenKey}
          all={panels.all}
          popover={panels.popover}
          stats={() => current(statTable(), tableKeyFor(p.art.stats, patch()))}
          ladder={() => current(ladderTable(), ladderKeyFor(p.art.stats, patch()))}
          onClose={panels.close}
          onSelectHero={(t, s, k) => {
            panels.only(k);
            p.onFocus?.(t, s);
          }}
        />
      </Show>
    </>
  );
}
