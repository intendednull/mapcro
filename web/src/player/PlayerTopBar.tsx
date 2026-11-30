// Player's top bar (spec §6b): the in-game bar drawn from the match at playback time t, read-only
// while playing and editable in place when paused (spec #61 §3.2).
// Built on the shared `HeroTopBar` and `PhonePlayerRoster` renderers (`board/TopBarParts.tsx`,
// TD-141), reading hero facts (including `level`) from `MapState` at t: portraits, souls with team
// totals, ult rings, the dead greyed out with their respawn countdown, the clock at t, and under a
// team's souls the Rejuvenator it holds and Mid-Boss respawn timer.
// Only what the match's tier has is shown: no ult data (the metadata tier) reads as untracked,
// never as ready.

import { Show, createEffect, createMemo, createSignal } from "solid-js";
import { slotName, slotPlaceholder } from "../board/roster";
import { easedNumber } from "../board/smooth";
import type { BoardState, Player, Slot } from "../board/state";
import { svgPoint } from "../board/Tokens";
import {
  EyeIcon,
  type HeroMenuOpenFn,
  type HeroMenuState,
  HeroTopBar,
  PhonePlayerRoster,
  Souls,
  type Team,
  TeamScore,
  UltRing,
  buildHeroMenuItems,
  portraitTitle,
} from "../board/TopBarParts";
import { parseSouls, teamTotal } from "../core/souls";
import { LIMITS } from "../gen/limits";
import type { RecordId } from "../gen/RecordId";
import type { WorldPos } from "../gen/WorldPos";
import type { Art } from "../map/pack";
import { type Viewpoint, clampToDisc, viewToWorld } from "../map/transform";
import { playerBuildView } from "../mapstate/buildView";
import {
  pauseKillOps,
  pauseRenameOps,
  pauseReviveOps,
  pauseSoulsOps,
  pauseToggleSightOps,
  pauseUltOps,
  prepareLivePauseEdit,
} from "../mapstate/paused";
import type { MapState } from "../mapstate/state";
import { buildAt, killsAt } from "../match/builds";
import { slotKey } from "../match/save";
import { clockLabel } from "../match/timeline";
import { cx } from "../ui/cx";
import { barSlot } from "./barSlot";
import { GameTip, Hover, useTooltips } from "./GameTooltip";
import type { PlayerHost } from "./host";
import { pauseClock } from "./live";

/**
 * Health at or under this percent puts a portrait in the HUD's `.healthLow` state. The game sets
 * that class from code, so its threshold isn't in the panorama files; 30 is ours, the same as
 * the map tokens' red arc (board/Tokens.tsx).
 */
export const LOW_HEALTH = 30;

export function PlayerTopBar(p: {
  host: PlayerHost;
  state: BoardState;
  /** The match's state at t (mapstate/state.ts). */
  ms: MapState;
  art: Art;
  vp: Viewpoint;
  compact?: boolean;
  /** A click on a hero's portrait focuses it on the map at t (Board's focusHero). */
  onFocus?: (team: string, slot: number) => void;
  /** Currently camera-tracked hero slot key ("amber-0"). */
  trackedHero?: () => string | undefined;
  /** Double-click / double-tap on a hero's portrait toggles camera tracking. */
  onTrackHero?: (slotKey: string) => void;
  /** A build-order row: seek the replay there. */
  onSeek?: (t: number) => void;
  /** Paused Player full scene editing (spec #61 §3.2). */
  pausedEdit?: () => boolean;
  liveScene?: () => RecordId | undefined;
  svg?: () => SVGSVGElement | undefined;
  onPickHero?: (slot: RecordId) => void;
  bindMenu?: (open: HeroMenuOpenFn | undefined) => void;
  onPlaceDoorway?: (team: "amber" | "sapphire", fromPos?: WorldPos) => void;
  onClearDoorways?: (team: "amber" | "sapphire") => void;
  onDropPortrait?: (slot: Slot, pos: WorldPos) => void;
}) {
  const canPauseEdit = () => !p.compact && !!p.pausedEdit?.() && !!p.liveScene?.();
  const livePlayers = createMemo(() => new Map(p.state.playersIn(p.liveScene?.()).map((pl) => [pl.state.slot, pl])));
  const livePlayer = (slotId: RecordId) => livePlayers().get(slotId);
  const pauseEdit = (buildOps: (liveId: RecordId, clock: number) => import("../gen/Op").Op[]) => {
    const liveId = p.liveScene?.();
    if (!canPauseEdit() || !liveId) return;
    const clock = pauseClock(p.host.t());
    prepareLivePauseEdit(p.state, liveId, clock);
    const ops = buildOps(liveId, clock);
    if (ops.length) p.state.edit(ops);
  };
  const [renaming, setRenaming] = createSignal<RecordId>();
  const [soulsEdit, setSoulsEdit] = createSignal<RecordId>();
  let suppressClickSlot: RecordId | undefined;

  createEffect(() => {
    if (!canPauseEdit()) {
      setRenaming(undefined);
      setSoulsEdit(undefined);
    }
  });

  /** Dragging a dead portrait >= 6 px onto the minimap revives that hero at the drop spot. */
  const startPortraitDrag = (e: PointerEvent, slot: Slot, isDead: boolean) => {
    if (!canPauseEdit() || !isDead || e.button !== 0 || !p.onDropPortrait) return;
    const svg = p.svg?.();
    if (!svg) return;
    const startX = e.clientX;
    const startY = e.clientY;
    let moved = false;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 6) return;
      if (!moved) {
        moved = true;
        document.body.style.cursor = "grabbing";
      }
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      document.body.style.cursor = "";
      if (ev.type === "pointerup" && moved) {
        suppressClickSlot = slot.id;
        setTimeout(() => {
          if (suppressClickSlot === slot.id) suppressClickSlot = undefined;
        }, 0);
        const rect = svg.getBoundingClientRect();
        if (ev.clientX >= rect.left && ev.clientX <= rect.right && ev.clientY >= rect.top && ev.clientY <= rect.bottom) {
          const pos = clampToDisc(viewToWorld(svgPoint(svg, ev), p.vp));
          p.onDropPortrait?.(slot, pos);
        }
      }
    };
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
  };

  const build = () => p.host.tl()?.build;
  // The ult indicator's hover: the hero's ultimate's tooltip (feedback #9), its tiers at t.
  const tips = useTooltips(() => p.art, build);
  // Rows by the roster's slots, so the order and names are the board's; the hero is the match's.
  const team = (t: Team) => p.state.roster().filter((s) => s.slot.team === t);
  const heroOf = (t: Team, slot: number) => p.ms.hero(slotKey(t, slot));
  const total = (t: Team) => teamTotal(team(t).map((s) => heroOf(t, s.slot.slot).souls()));
  const known = (t: Team) => team(t).some((s) => heroOf(t, s.slot.slot).souls() != null);
  // Changing values ease (spec §4a): the totals count to each new value.
  // Memos: the totals change with a sample, not every frame (#39).
  const totalShown = (t: Team) => createMemo(() => (known(t) ? total(t) : null));
  const shown = p.compact ? undefined : { Amber: easedNumber(totalShown("Amber")), Sapphire: easedNumber(totalShown("Sapphire")) };

  const score = (t: Team, right: boolean) => {
    const val = () => shown?.[t]() ?? null;
    return (
      <TeamScore
        team={t}
        right={right}
        data-souls={known(t) ? total(t) : "untracked"}
        label={
          <span class="tb-score-label">
            <Show when={val() != null} fallback={"–"}>
              <Souls n={Math.round(val()!)} />
            </Show>
          </span>
        }
      />
    );
  };

  const openMenuTarget = (slot: Slot) => {
    const player = livePlayer(slot.id);
    return player ? { slot, player } : undefined;
  };
  const resolveMenuTarget = (target: { slot: Slot; player: Player }) => {
    const pl = livePlayer(target.slot.id);
    return pl && pl.id === target.player.id ? { slot: target.slot, player: pl } : undefined;
  };
  const resolveMenuByPlayerId = (id: RecordId) => {
    const pl = [...livePlayers().values()].find((x) => x.id === id);
    const slot = pl && p.state.roster().find((s) => s.id === pl.state.slot);
    if (!pl || !slot) return undefined;
    const h = p.ms.hero(slotKey(slot.slot.team, slot.slot.slot));
    const heroId = h.hero();
    const hero = heroId != null ? p.art.heroes.get(heroId) : undefined;
    const nm = (typeof pl.state.more?.name === "string" && pl.state.more.name) || (p.host.showNames() && h.name()) || undefined;
    const label = portraitTitle(slotName(nm ?? "", slot.slot.name) || slotPlaceholder(slot.slot.team, slot.slot.slot), hero);
    return { target: { slot, player: pl }, label };
  };
  const menuItems = (entry: HeroMenuState<{ slot: Slot; player: Player }>) => {
    const m = entry.target;
    const pl = () => resolveMenuTarget(m)?.player;
    const h = () => p.ms.hero(slotKey(m.slot.slot.team, m.slot.slot.slot));
    return buildHeroMenuItems({
      slot: m.slot,
      ms: p.ms,
      heroId: () => h().hero(),
      alive: () => h().alive(),
      onToggleLife: () =>
        pauseEdit((liveId, clock) => {
          const cur = pl();
          if (!cur) return [];
          const pos = h().pos() ?? h().last() ?? { x: 0, y: 0 };
          return h().alive()
            ? pauseKillOps(p.state.records as never, liveId, clock, cur, pos)
            : pauseReviveOps(p.state.records as never, liveId, clock, cur, pos);
        }),
      seen: () => h().inSight(),
      onToggleVision: () =>
        pauseEdit((liveId, clock) => {
          const cur = pl();
          return cur ? pauseToggleSightOps(p.state.records as never, liveId, clock, cur, h().inSight()) : [];
        }),
      onSetSouls: () => setSoulsEdit(m.slot.id),
      canTrack: () => true,
      trackedHero: p.trackedHero,
      onTrackHero: p.onTrackHero,
      onRename: () => setRenaming(m.slot.id),
      onPickHero: p.onPickHero,
      fromToken: entry.fromToken,
      tokenDoorPos: () => h().pos() ?? h().last() ?? undefined,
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
      mode="player"
      compact={p.compact}
      editable={canPauseEdit}
      hasBuilds={() => true}
      patch={build}
      timerT={p.host.t}
      bossCamp={(ms) => ms.scene().bossCamp()}
      trackedHero={p.trackedHero}
      onFocus={p.onFocus}
      onTrackHero={p.onTrackHero}
      onSeek={p.onSeek}
      members={team}
      slot={(s, t, _side, ctx) => {
        // Only what the bar draws, changing when a sample does, not every frame (#39).
        const h = heroOf(t, s.slot.slot);
        const x = barSlot(h);
        const hasX = createMemo(() => !!x());
        const heroId = createMemo(() => x()?.hero_id);
        const hero = createMemo(() => (heroId() !== undefined ? p.art.heroes.get(heroId()!) : undefined));
        // Explicit pause rename shows immediately; otherwise the match's name under Names (spec §6b).
        const pausedName = createMemo(() => {
          const n = livePlayer(s.id)?.state.more?.name;
          return typeof n === "string" && n ? n : undefined;
        });
        const nameOf = createMemo(() => pausedName() ?? ((p.host.showNames() && h.name()) || undefined));
        const label = createMemo(() => slotName(nameOf() ?? "", s.slot.name) || slotPlaceholder(t, s.slot.slot));
        const dead = createMemo(() => !!x()?.dead);
        const aliveAttr = createMemo(() => (hasX() ? String(!dead()) : "unknown"));
        const unseen = createMemo(() => {
          const view = p.host.vision();
          return view !== "all" && view !== t.toLowerCase() && !h.inSight();
        });
        const seenAttr = createMemo(() => String(!unseen()));
        /** Health to draw: replay tier, Health on, alive (.Dead #HealthBar collapses). */
        const hp = createMemo(() => (p.host.showHealth() && !dead() && x()?.health != null ? Math.max(0, Math.min(100, x()!.health!)) : null));
        const low = createMemo(() => hp() != null && hp()! <= LOW_HEALTH);
        const soulsAttr = createMemo(() => x()?.souls ?? "untracked");
        const ultLeft = createMemo(() => x()?.ult ?? null);
        const key = slotKey(t, s.slot.slot);
        const player = createMemo(() => p.host.tl()?.players.find((q) => q.team === t.toLowerCase() && q.slot === s.slot.slot));
        const open = createMemo(() => ctx.expanded(key));
        const souls = easedNumber(() => x()?.souls ?? null);
        const respawn = easedNumber(() => (dead() ? (x()?.respawn ?? null) : null));
        const commitSouls = (text: string) => {
          setSoulsEdit(undefined);
          const v = parseSouls(text);
          if (v === undefined || v === (x()?.souls ?? null)) return;
          pauseEdit((liveId, clock) => {
            const pl = livePlayer(s.id);
            return pl ? pauseSoulsOps(p.state.records as never, liveId, clock, pl, v) : [];
          });
        };
        const commitRename = (text: string) => {
          setRenaming(undefined);
          const next = text.trim() || null;
          if (next === (pausedName() ?? null)) return;
          if (pausedName() == null && next === (h.name() ?? null)) return;
          pauseEdit((liveId, clock) => {
            const pl = livePlayer(s.id);
            return pl ? pauseRenameOps(p.state.records as never, liveId, clock, pl, text) : [];
          });
        };
        const ultId = createMemo(() => hero()?.abilities?.[3] || undefined);
        const hasUltTip = createMemo(() => ultId() != null && !!tips()?.tip(ultId()!));
        const ultTiers = createMemo(() => {
          const pl = player();
          const a = pl && ultId() != null ? buildAt(pl, p.host.second()).abilities?.find((e) => e.id === ultId()) : undefined;
          return a ? Math.max(0, a.level - 1) : null;
        });
        return {
          roster: s.slot,
          heroState: h,
          hero,
          label,
          dead,
          unseen,
          low,
          dataHero: () => heroId() ?? "",
          dataAlive: aliveAttr,
          dataSeen: seenAttr,
          souls: (
            <Show
              when={canPauseEdit() && soulsEdit() === s.id}
              fallback={
                <button
                  type="button"
                  class="tb-souls tb-build-trigger"
                  data-testid="souls-banner"
                  aria-label={`${hero()?.name ?? label()} build`}
                  aria-expanded={open()}
                  aria-controls={`build-${t}-${s.slot.slot}`}
                  onClick={() => ctx.toggle(key)}
                  onDblClick={(e) => {
                    if (!canPauseEdit()) return;
                    e.stopPropagation();
                    setSoulsEdit(s.id);
                  }}
                >
                  <span class="tb-souls-value" data-testid="souls" data-souls={soulsAttr()}>
                    <Show when={souls() != null} fallback={"–"}>
                      <Souls n={Math.round(souls()!)} />
                    </Show>
                  </span>
                </button>
              }
            >
              <div class="tb-souls" data-testid="souls-banner">
                <input
                  class="ie-input tb-souls-value"
                  data-testid="souls-input"
                  aria-label={`${label()} souls`}
                  value={x()?.souls == null ? "" : String(x()!.souls)}
                  maxLength={9}
                  ref={(input) =>
                    queueMicrotask(() => {
                      input.focus();
                      input.select();
                    })
                  }
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Enter") commitSouls(e.currentTarget.value);
                    if (e.key === "Escape") setSoulsEdit(undefined);
                  }}
                  onBlur={(e) => soulsEdit() === s.id && commitSouls(e.currentTarget.value)}
                />
              </div>
            </Show>
          ),
          beforeFocus: (
            <Show
              when={canPauseEdit()}
              fallback={
                <Show when={unseen()}>
                  <span class="tb-vis off" data-testid="tb-vision" data-tip="Not seen" role="img" aria-label="Not seen">
                    <EyeIcon off />
                  </span>
                </Show>
              }
            >
              <button
                type="button"
                class={cx("tb-vis", !h.inSight() && "off")}
                data-testid="tb-vision"
                data-tip={h.inSight() ? "In vision" : "Not seen"}
                aria-label={h.inSight() ? `${label()}, In vision` : `${label()}, Not seen`}
                aria-pressed={!h.inSight()}
                onClick={() =>
                  pauseEdit((liveId, clock) => {
                    const pl = livePlayer(s.id);
                    return pl ? pauseToggleSightOps(p.state.records as never, liveId, clock, pl, h.inSight()) : [];
                  })
                }
              >
                <EyeIcon off={!h.inSight()} />
              </button>
            </Show>
          ),
          showFocus: hasX,
          onFocusPointerDown: (e) => startPortraitDrag(e, s, dead()),
          consumeSuppressedClick: () => {
            if (suppressClickSlot !== s.id) return false;
            suppressClickSlot = undefined;
            return true;
          },
          afterFocus: (
            <>
              <Show when={dead() && x()?.respawn != null && respawn() != null}>
                <span class="tb-respawn" data-testid="tb-respawn" data-respawn={Math.ceil(x()!.respawn!)} aria-label={`${label()} respawn, ${Math.ceil(x()!.respawn!)} s`}>
                  {Math.ceil(respawn()!)}
                </span>
              </Show>
              <Show when={hp() != null}>
                <div class="tb-health" data-testid="tb-health" data-health={hp()!} aria-label={`${label()} health, ${hp()}%`}>
                  <i class="tb-health-back" />
                  <i class="tb-health-fill" style={{ height: `${hp()}%` }} />
                  <i class="tb-health-border" />
                </div>
              </Show>
              <Show when={low()}>
                <span class="tb-critical" data-testid="tb-critical">
                  <span>Critical</span>
                </span>
              </Show>
            </>
          ),
          canBuild: () => !!player(),
          makeBuildView: (visible) => {
            const fallback = player();
            return fallback ? playerBuildView(() => player() ?? fallback, p.host.tl, p.host.t, visible) : undefined;
          },
          buildPlayerName: nameOf,
          ult: (
            <Hover testid="ult-hover" tip={() => hasUltTip() && <GameTip id={ultId()!} art={p.art} tips={tips()!} ctx={{ tiers: ultTiers() }} />}>
              <UltRing
                left={ultLeft()}
                editable={canPauseEdit()}
                label={label()}
                untitled={hasUltTip()}
                onFocus={(on) => {
                  const pl = livePlayer(s.id);
                  if (pl) p.state.presence({ focus: on ? pl.id : null });
                }}
                onCommit={(v) => {
                  if (v === ultLeft()) return;
                  pauseEdit((liveId, clock) => {
                    const pl = livePlayer(s.id);
                    return pl ? pauseUltOps(p.state.records as never, liveId, clock, pl, v) : [];
                  });
                }}
              />
            </Hover>
          ),
          nameSlot: (
            <Show
              when={canPauseEdit() && renaming() === s.id}
              fallback={
                <Show when={nameOf()}>
                  <span class="pl-tb-name" data-testid="tb-name">
                    {nameOf()}
                  </span>
                </Show>
              }
            >
              <input
                class="ie-input pl-tb-name"
                data-testid="tb-name-input"
                aria-label={`${slotPlaceholder(t, s.slot.slot)} name`}
                value={pausedName() ?? h.name() ?? ""}
                maxLength={LIMITS.max_name}
                ref={(input) =>
                  queueMicrotask(() => {
                    input.focus();
                    input.select();
                  })
                }
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter") commitRename(e.currentTarget.value);
                  if (e.key === "Escape") setRenaming(undefined);
                }}
                onBlur={(e) => renaming() === s.id && commitRename(e.currentTarget.value)}
              />
            </Show>
          ),
        };
      }}
      clock={
        <span class="tb-clock-label" data-testid="tb-clock">
          {clockLabel(p.host.second())}
        </span>
      }
      teamKills={(t) => killsAt(p.host.tl(), p.host.second(), t.toLowerCase())}
      score={score}
      bindMenu={p.bindMenu}
      openMenuTarget={openMenuTarget}
      resolveMenuByPlayerId={resolveMenuByPlayerId}
      resolveMenuTarget={resolveMenuTarget}
      menuItems={menuItems}
      compactView={(ctx, setRef) => (
        <PhonePlayerRoster
          ref={setRef}
          host={p.host}
          ms={p.ms}
          art={p.art}
          ctx={ctx}
          members={team}
          known={known}
          total={total}
          trackedHero={p.trackedHero}
          onFocus={p.onFocus}
          onSeek={p.onSeek}
        />
      )}
    />
  );
}
