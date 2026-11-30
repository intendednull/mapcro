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
// them as Player does through the shared `HeroTopBar` renderer (`board/TopBarParts.tsx`, TD-141):
// a click on a portrait opens that hero's build, All builds and holding Tab open the twelve, with
// the same view state, so followers see them (board/buildPanels.ts). On the phone's compact bar
// (`p.compact`), builds open in `PhoneBuildSheet`. A scene saved from the open match before it
// could hold one offers Retake on desktop.

import { For, Show, batch, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { formatClock, parseClock } from "../core/clock";
import { colorOf } from "../core/device";
import { parseSouls, splitTotal, teamTotal } from "../core/souls";
import { LIMITS } from "../gen/limits";
import type { RecordId } from "../gen/RecordId";
import type { SceneState } from "../gen/SceneState";
import type { WorldPos } from "../gen/WorldPos";
import { rosterTeamName } from "../map/model";
import type { Art } from "../map/pack";
import type { Viewpoint } from "../map/transform";
import { captured } from "../mapstate/build";
import { holdsBuild, sceneBuildView } from "../mapstate/buildView";
import { toggleSightOps } from "../mapstate/edit";
import { heroDraw } from "../mapstate/shown";
import { type MapState, sameValue } from "../mapstate/state";
import { canRetake, retakeOps, slotKey } from "../match/save";
import { effectiveCamp } from "../player/Camps";
import type { PlayerHost } from "../player/host";
import { cx } from "../ui/cx";
import { InlineEdit } from "../ui/InlineEdit";
import { newRecordId } from "../wasm/mapcro_wasm.js";
import { PhoneBuildSheet } from "./PhoneBuildSheet";
import { slotPlaceholder } from "./roster";
import type { BoardState, Player, Slot } from "./state";
import { aliveOps } from "./Tokens";
import {
  EyeIcon,
  type HeroMenuOpenFn,
  type HeroMenuState,
  HeroTopBar,
  Souls,
  type Team,
  TeamScore,
  UltRing,
  buildHeroMenuItems,
  portraitTitle,
} from "./TopBarParts";

type SceneMember = { slot: Slot; player: Player };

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
  bindMenu?: (open: HeroMenuOpenFn | undefined) => void;
  /** Doorman `hero-menu`: place a doorway (from portrait -> Step 1; from map token -> Step 2 beside token). */
  onPlaceDoorway?: (team: "amber" | "sapphire", fromPos?: WorldPos) => void;
  /** Doorman `hero-menu`: remove all doors belonging to that team in one tx. */
  onClearDoorways?: (team: "amber" | "sapphire") => void;
}) {
  const players = createMemo(() => new Map(p.state.playersIn(p.scene).map((pl) => [pl.state.slot, pl])));
  // One object per (slot, player) pair, so the columns keep their DOM across edits.
  const pairs = new Map<string, SceneMember>();
  const team = (t: Team) =>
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
  const total = (t: Team) => teamTotal(team(t).map((x) => heroOf(x.slot).souls()));
  const editable = () => !p.readOnly && p.state.canEdit();
  const sceneRow = () => p.state.scenes().find((s) => s.id === p.scene);
  // The scene's snapshot (map-state spec §4.5): what it says it holds. None: a scene from before.
  const stateRow = createMemo(() => p.state.rowsIn<SceneState>("SceneState", p.scene)[0]);
  const snap = createMemo(() => captured(stateRow()?.r?.more), undefined, { equals: sameValue });
  const heroIn = (x: { slot: Slot }) => heroOf(x.slot).hero();
  const hasBuilds = () => snap().builds;
  const validOpenKey = createMemo(() => {
    const k = p.host.openBuild();
    if (!k || !hasBuilds()) return undefined;
    for (const t of ["Amber", "Sapphire"] as const) {
      for (const x of team(t)) {
        if (slotKey(t, x.slot.slot.slot) === k) {
          return holdsBuild(x.player.state.more, snap().rows, heroIn(x), snap().heroes) ? k : undefined;
        }
      }
    }
    return undefined;
  });

  // Clear stale build view-state on a buildless scene or after a `!holdsBuild` hero swap, while
  // preserving a followed presenter's heard values (the presenter clears its own and sends).
  createEffect(() => {
    if (!p.scene || p.state.roster().length === 0) return;
    const isFollowing = p.following?.() ?? false;
    if (!hasBuilds()) {
      if (!isFollowing) {
        if (p.host.openBuild() || p.host.allBuilds() || p.host.buildPopover() !== "none") {
          batch(() => {
            p.host.setOpenBuild(undefined);
            p.host.setAllBuilds(false);
            p.host.setBuildPopover("none");
          });
        }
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

  const patch = () => snap().patch;
  /** The frame's match second: where the snapshot was taken. */
  const frameT = () => sceneRow()?.scene.source?.t ?? sceneRow()?.scene.clock ?? 0;
  /** Unedited snapshot time (`Scene.source.t`) for Rejuv and Mid-Boss timers (plan §2). */
  const sourceT = () => sceneRow()?.scene.source?.t ?? 0;
  const bossCamp = (ms: MapState) => {
    const k = p.art.model.markers.find((m) => m.kind === "midboss")?.key;
    const base = k ? ms.marker(k).camp() : ms.scene().bossCamp();
    const own = k ? ms.marker(k).status() : undefined;
    // Contradicting status override (e.g. reviving Mid-Boss) wins over baseline respawn timer (plan §2, §4);
    // matching `Destroyed` from a legacy save → Retake keeps the baseline respawn timer.
    return effectiveCamp(own, base);
  };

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
    for (const tx of txs) if (!p.state.edit(tx)) break;
  };

  /** A team's kills at the frame, if every hero's were captured. */
  const teamKills = (t: Team) => {
    const each = team(t).map((x) => (holdsBuild(x.player.state.more, snap().rows, heroIn(x), snap().heroes) ? x.player.state.more?.kills : undefined));
    return each.length && each.every((k) => typeof k === "number") ? (each as number[]).reduce((a, b) => a + b, 0) : null;
  };
  const focus = (id: RecordId) => (on: boolean) => p.state.presence({ focus: on ? id : null });
  const nameOf = (s: Slot) => heroOf(s).name() ?? undefined;
  const [renaming, setRenaming] = createSignal<RecordId>();
  const openName = new Map<RecordId, () => void>();
  const rename = (id: RecordId) => {
    setRenaming(id);
    openName.get(id)?.();
  };

  // Setting a team's total shares it out evenly over its heroes, in one transaction. While
  // someone edits it, presence `focus` names the team's first roster slot, so others can see who.
  const firstSlot = (t: Team) => p.state.roster().find((x) => x.slot.team === t)?.id;
  const editingTotal = (t: Team) => {
    const id = firstSlot(t);
    return id ? p.state.peerList().filter((x) => x.state?.focus === id && x.state.scene === p.scene) : [];
  };
  const setTotal = (t: Team, text: string) => {
    const v = parseSouls(text);
    if (v === undefined) return false;
    const members = team(t);
    const parts = v === null ? members.map(() => null) : splitTotal(v, members.length);
    const ops = members.map((m, i) => ({ Set: { id: m.player.id, value: { PlayerSouls: parts[i] ?? null } } }));
    if (ops.length) p.state.edit(ops);
  };
  const score = (t: Team, right: boolean) => {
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

  const resolveMenuTarget = (m: SceneMember) => {
    const pl = players().get(m.slot.id);
    return pl && pl.id === m.player.id ? { slot: m.slot, player: pl } : undefined;
  };
  const resolveMenuByPlayerId = (id: RecordId) => {
    const player = [...players().values()].find((pl) => pl.id === id);
    const slot = player && p.state.roster().find((s) => s.id === player.state.slot);
    if (!player || !slot) return undefined;
    const held = heroIn({ slot });
    const hero = held != null ? p.art.heroes.get(held) : undefined;
    return {
      target: { slot, player },
      label: portraitTitle(nameOf(slot) || slotPlaceholder(slot.slot.team, slot.slot.slot), hero),
    };
  };
  const menuItems = (entry: HeroMenuState<SceneMember>) => {
    const m = entry.target;
    const pl = () => resolveMenuTarget(m)?.player ?? m.player;
    return buildHeroMenuItems({
      slot: m.slot,
      ms: p.ms,
      heroId: () => heroIn(m),
      alive: () => pl().state.alive,
      onToggleLife: () => p.state.edit(aliveOps(pl())),
      seen: () => {
        const r = pl().state;
        return p.ms.has("sight") ? r.more?.unseen !== true && r.visible !== false : r.visible;
      },
      onToggleVision: () => {
        const ops = toggleSightOps(p.ms.has("sight"), pl().id, pl().state);
        if (ops.length) p.state.edit(ops);
      },
      canTrack: () => pl().state.placed,
      trackedHero: p.trackedHero,
      onTrackHero: p.onTrackHero,
      showFocusWhenEmpty: true,
      onFocus: p.onFocus,
      onRename: () => rename(m.slot.id),
      onPickHero: p.onPickHero,
      allowPickWhenEmpty: true,
      fromToken: entry.fromToken,
      tokenDoorPos: () => pl().state.pos,
      onPlaceDoorway: p.onPlaceDoorway,
      onClearDoorways: p.onClearDoorways,
    });
  };

  return (
    <HeroTopBar
      host={p.host}
      ms={p.ms}
      art={p.art}
      vp={p.vp}
      compact={p.compact}
      editable={editable}
      hasBuilds={hasBuilds}
      canInspect={(key) => validOpenKey() === key}
      patch={patch}
      timerT={sourceT}
      bossCamp={bossCamp}
      trackedHero={p.trackedHero}
      onFocus={p.onFocus}
      onTrackHero={p.onTrackHero}
      members={team}
      slot={({ slot, player }, t) => {
        const h = heroOf(slot);
        const heroId = h.hero;
        const hero = createMemo(() => (heroId() != null ? p.art.heroes.get(heroId()!) : undefined));
        const label = createMemo(() => nameOf(slot) || slotPlaceholder(t, slot.slot.slot));
        let openSouls: (() => void) | undefined;
        const has = createMemo(() => hasBuilds() && holdsBuild(player.state.more, snap().rows, heroId(), snap().heroes));
        const dimmed = createMemo(() =>
          heroDraw(
            { team: t.toLowerCase() as "amber" | "sapphire", inSight: h.inSight(), lastSeen: null },
            { vision: p.host.vision(), lastSeen: false },
            p.ms.has("sight"),
            true,
          ).as === "faded",
        );
        return {
          roster: slot.slot,
          heroState: h,
          hero,
          label,
          dead: () => !h.alive(),
          unseen: dimmed,
          souls: (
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
          ),
          showFocus: () => !editable() || heroId() != null,
          afterFocus: (
            <>
              <Show when={editable()}>
                <button
                  class={cx("tb-pick", heroId() != null && "swap")}
                  data-testid="pick-hero"
                  data-tip={heroId() != null ? "Change hero" : "Pick hero"}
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
                data-tip={h.inSight() ? "In vision" : "Not seen"}
                aria-label={h.inSight() ? `${label()}, In vision` : `${label()}, Not seen`}
                aria-pressed={!h.inSight()}
                onClick={() => {
                  const ops = toggleSightOps(p.ms.has("sight"), player.id, player.state);
                  if (ops.length) p.state.edit(ops);
                }}
              >
                <EyeIcon off={!h.inSight()} />
              </button>
            </>
          ),
          canBuild: has,
          makeBuildView: () =>
            sceneBuildView({
              more: () => player.state.more,
              rows: () => snap().rows,
              hero: () => heroId() ?? 0,
              alive: h.alive,
              patch,
              time: frameT,
            }),
          buildPlayerName: () => nameOf(slot),
          ult: (
            <UltRing
              left={h.ult()}
              editable={editable()}
              label={label()}
              onFocus={(on) => p.state.presence({ focus: on ? player.id : null })}
              onCommit={(v) => {
                if (v !== player.state.ult_cooldown) p.state.edit([{ Set: { id: player.id, value: { PlayerUltCooldown: v } } }]);
              }}
            />
          ),
          nameSlot: (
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
          ),
        };
      }}
      clock={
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
      }
      teamKills={teamKills}
      extraCenter={(ctx) => (
        <Show when={retakable() && !ctx.all()}>
          <button type="button" class={cx("tb-all-builds", "tb-retake", hasBuilds() && "second")} data-testid="retake" onClick={retake} data-tip="Retake">
            Retake
          </button>
        </Show>
      )}
      score={score}
      bindMenu={p.bindMenu}
      resolveMenuByPlayerId={resolveMenuByPlayerId}
      resolveMenuTarget={resolveMenuTarget}
      menuItems={menuItems}
      afterFrame={(ctx) => (
        <Show when={p.compact && hasBuilds() && (ctx.all() || !!validOpenKey())}>
          <PhoneBuildSheet
            art={p.art}
            ms={p.ms}
            snap={snap}
            frameT={frameT}
            teams={() => [ctx.friend(), ctx.enemy()] as const}
            members={team}
            openKey={validOpenKey}
            all={ctx.all}
            popover={ctx.popover}
            stats={ctx.stats}
            ladder={ctx.ladder}
            onClose={ctx.close}
            onSelectHero={(t, s, k) => {
              ctx.only(k);
              p.onFocus?.(t, s);
            }}
          />
        </Show>
      )}
    />
  );
}
