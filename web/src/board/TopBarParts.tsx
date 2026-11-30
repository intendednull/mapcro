// The in-game top bar's parts and unified `HeroTopBar` renderer (TD-141), shared by the scene's
// bar (`board/TopBar.tsx`, edited in place) and Player's (`player/PlayerTopBar.tsx`, read from
// `MapState` at t with paused-Player overrides). Styles: `styles/topbar.css`.
//
// Names follow the game's rule in both (operator, 2026-11-10): never under the bar. A slot's name
// leads its portrait's hover label (`title`); expanded columns show it again, and "Rename…" opens
// its inline editor in place under the portrait while open.

import { For, type JSX, Show, createEffect, createMemo, createResource, createSignal, onCleanup, onMount, splitProps } from "solid-js";
import { formatSouls, ultFromVector, ultStep } from "../core/souls";
import type { RecordId } from "../gen/RecordId";
import type { WorldPos } from "../gen/WorldPos";
import { rosterTeamName } from "../map/model";
import type { Art, Hero } from "../map/pack";
import type { Viewpoint } from "../map/transform";
import { type BuildView, playerBuildView } from "../mapstate/buildView";
import type { HeroState, MapState } from "../mapstate/state";
import { slotKey } from "../match/save";
import { type LoadedTable, ladderKeyFor, loadStatTable, tableKeyFor } from "../match/stats";
import { type CampAt, type RejuvNow, type TimelinePlayer, clockLabel } from "../match/timeline";
import { barSlot } from "../player/barSlot";
import { BuildColumn, type Popover } from "../player/BuildColumn";
import { centreTimer, rejuvTip, respawnTip } from "../player/Camps";
import { DOORMAN_HERO_ID } from "../player/Doors";
import { Hover, TagTip } from "../player/GameTooltip";
import type { PlayerHost } from "../player/host";
import { capture } from "../ui/capture";
import { ContextMenu, type MenuItem } from "../ui/ContextMenu";
import { cx } from "../ui/cx";
import { buildPanels } from "./buildPanels";
import { HeroBadge, hasCard } from "./HeroBadge";
import { PhoneAllBuildsList } from "./PhoneBuildSheet";
import type { Slot } from "./state";

/** The bar's width in Panorama px (citadel_hud_top_bar.vcss): `--u` is the host's width over it. */
export const BAR = 1260;

export type Team = "Amber" | "Sapphire";
export type Side = "friend" | "enemy";

/** Souls as the HUD writes them: "9.0k", the k demoted. */
export function Souls(p: { n: number | null }) {
  const f = createMemo(() => formatSouls(p.n), undefined, {
    equals: (a, b) => a.value === b.value && a.k === b.k,
  });
  const val = createMemo(() => f().value);
  const hasK = createMemo(() => f().k);
  return (
    <>
      {val()}
      <Show when={hasK()}>
        <span class="demote">k</span>
      </Show>
    </>
  );
}

/** A portrait's hover label: the slot's label (its name, else "King 1"), then the hero. */
export const portraitTitle = (label: string, hero: Hero | undefined) => `${label}${hero ? `, ${hero.name}` : ""}`;

/**
 * The bar's frame: the host that measures its unit, the two team columns and the centre (clock,
 * scores, and whatever the mode adds). `overlay` renders before the bar (the hero menu).
 */
export function TopBarFrame(p: {
  ref?: (el: HTMLDivElement) => void;
  art: Art;
  compact?: boolean | undefined;
  class?: string | false;
  mode?: string | undefined;
  overlay?: JSX.Element;
  friend: JSX.Element;
  enemy: JSX.Element;
  children: JSX.Element;
}) {
  let host!: HTMLDivElement;
  const [unit, setUnit] = createSignal(1);
  onMount(() => {
    // Measure now, not only when the observer first fires: the bar's height follows its unit,
    // and a late first measurement moved the map under people's pointers by ~34 px (journal).
    setUnit(host.clientWidth / BAR || 1);
    const ro = new ResizeObserver(() => setUnit(host.clientWidth / BAR));
    ro.observe(host);
    onCleanup(() => ro.disconnect());
  });
  return (
    <div
      ref={(el) => ((host = el), p.ref?.(el))}
      class={cx("tb-host", p.class, p.art.images.has("tb-mask") && "pack-art", p.compact && "compact")}
      style={{ "--u": `${unit()}px` }}
      data-testid="topbar"
      data-mode={p.mode}
    >
      {p.overlay}
      <div class="tb-bar">
        {p.friend}
        {p.enemy}
        <div class="tb-center">{p.children}</div>
      </div>
    </div>
  );
}

/** A team's six portraits, friendly on the left. */
export function TeamColumn(p: { team: Team; side: Side; children: JSX.Element }) {
  return <div class={`tb-team ${p.side} ${p.team.toLowerCase()}`}>{p.children}</div>;
}

/**
 * One portrait slot (CitadelHudTopBarPlayer): the souls tab, the hero badge, and the mode's own
 * parts after them (`children`). Other attributes (data-*, handlers) go on the slot's element.
 */
export function PortraitSlot(
  props: {
    team: Team;
    side: Side;
    roster: Slot["slot"];
    art: Art;
    hero: Hero | undefined;
    dead: boolean;
    unseen: boolean;
    /** Low health: the badge takes the critical card. */
    low?: boolean | undefined;
    /** Camera is currently tracking this hero. */
    tracked?: boolean | undefined;
    class?: string | false;
    /** The souls tab (`.tb-souls`): a button in Player, an editor in a scene. */
    souls: JSX.Element;
    children?: JSX.Element;
  } & Omit<JSX.HTMLAttributes<HTMLDivElement>, "class" | "children">,
) {
  const [p, rest] = splitProps(props, ["team", "side", "roster", "art", "hero", "dead", "unseen", "low", "tracked", "class", "souls", "children"]);
  const cls = createMemo(() =>
    cx("tb-player", p.team.toLowerCase(), p.side, hasCard(p.art, p.hero) && "card-art", p.dead && "dead", p.unseen && "unseen", p.low && "health-low", p.tracked && "tracked", p.class),
  );
  return (
    <div {...rest} class={cls()} data-slot={`${p.team}-${p.roster.slot}`}>
      {p.souls}
      <HeroBadge art={p.art} slot={p.roster} hero={p.hero} low={!!p.low} />
      {p.children}
    </div>
  );
}

/** The vision mark's eye: struck through when the hero isn't seen. */
export function EyeIcon(p: { off: boolean }) {
  return (
    <svg viewBox="-8 -8 16 16" aria-hidden="true">
      <path d="M-6 0s2.4-4 6-4 6 4 6 4-2.4 4-6 4-6-4-6-4z" />
      <Show when={p.off} fallback={<circle r="1.8" />}>
        <path d="M-6 6L6 -6" />
      </Show>
    </svg>
  );
}

/**
 * The ult ring (.UltimateStatus): `left` is the cooldown left in percent, 0 ready, null untracked.
 * Read-only as is; the scene's ring passes its pointer and wheel handlers and its handle.
 */
export function UltDial(p: {
  left: number | null;
  label: string;
  adjusting?: boolean;
  editable?: boolean;
  /** No native title: a richer hover (Player's ult tooltip) stands in. */
  untitled?: boolean | undefined;
  ref?: (el: HTMLDivElement) => void;
  onPointerDown?: (e: PointerEvent) => void;
  onWheel?: (e: WheelEvent) => void;
  children?: JSX.Element;
}) {
  const u = () => p.left;
  const cls = createMemo(() => cx("tb-ult", u() == null && "untracked", u() != null && u()! <= 0 && "ready", u() != null && u()! > 0 && "cooldown", p.adjusting && "adjusting"));
  const tip = createMemo(() => (p.untitled ? undefined : p.adjusting ? "" : u() == null ? "Ult: untracked" : u()! <= 0 ? "Ult ready" : `Ult ${Math.round(u()!)}%`));
  return (
    <div
      ref={p.ref}
      class={cls()}
      style={u() != null && u()! > 0 ? { "--left": `${Math.min(100, u()!)}%` } : {}}
      data-testid="ult"
      data-ult={u() == null ? "untracked" : String(u())}
      role={p.editable ? "slider" : undefined}
      aria-label={`${p.label} ult cooldown`}
      aria-valuemin={p.editable ? 0 : undefined}
      aria-valuemax={p.editable ? 100 : undefined}
      aria-valuenow={p.editable ? (u() ?? undefined) : undefined}
      data-tip={tip()}
      onPointerDown={p.onPointerDown}
      onWheel={p.onWheel}
    >
      <i class="tb-ult-bg" />
      <i class="tb-ult-icon" />
      <i class="tb-ult-sweep" />
      <i class="tb-ult-fb" />
      {p.children}
    </div>
  );
}

/**
 * Interactive ult cooldown ring (shared by Scene `TopBar` and paused `PlayerTopBar`):
 * drag around the dial or scroll to adjust 0..100%, click to mark ready (`0`).
 */
export function UltRing(p: {
  left: number | null;
  editable: boolean;
  label: string;
  untitled?: boolean | undefined;
  onFocus?: (on: boolean) => void;
  onCommit: (pct: number | null) => void;
}) {
  const [preview, setPreview] = createSignal<number | null | undefined>();
  const value = () => (preview() !== undefined ? preview()! : p.left);
  let el!: HTMLDivElement;
  let wheelTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(wheelTimer));

  const down = (e: PointerEvent) => {
    if (!p.editable || e.button !== 0) return;
    e.preventDefault();
    capture(el, e.pointerId);
    const r = el.getBoundingClientRect();
    const cxPt = r.left + r.width / 2;
    const cyPt = r.top + r.height / 2;
    let moved = false;
    p.onFocus?.(true);
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - cxPt;
      const dy = ev.clientY - cyPt;
      if (!moved && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 3) return;
      moved = true;
      setPreview(ultFromVector(dx, dy));
    };
    const up = (ev: PointerEvent) => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      if (ev.type === "pointerup") p.onCommit(moved ? (preview() ?? 0) : 0);
      setPreview(undefined);
      p.onFocus?.(false);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  const wheel = (e: WheelEvent) => {
    if (!p.editable) return;
    e.preventDefault();
    setPreview(ultStep(value(), e.deltaY > 0));
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(() => {
      const v = preview();
      setPreview(undefined);
      if (v !== undefined) p.onCommit(v);
    }, 350);
  };

  const u = () => value();
  return (
    <UltDial
      ref={(e) => (el = e)}
      left={u()}
      label={p.label}
      editable={p.editable}
      untitled={p.untitled}
      adjusting={preview() !== undefined}
      onPointerDown={down}
      onWheel={wheel}
    >
      <Show when={preview() !== undefined}>
        <i class="tb-ult-handle" style={{ transform: `translate(-50%, -50%) rotate(${(u() ?? 0) * 3.6}deg) translateY(calc(-14 * var(--u)))` }} />
        <b class="tb-ult-pct">{u() == null ? "untracked" : u()! <= 0 ? "ready" : `${Math.round(u()!)}% left`}</b>
      </Show>
    </UltDial>
  );
}

/** The game clock (.GameClock); its label is the mode's: the time at t, or the scene's editor. */
export function BarClock(p: { children: JSX.Element }) {
  return <div class="tb-clock">{p.children}</div>;
}

/**
 * A team's souls total (.TeamScore), the team icon on the bar's centre side. `label` is the total
 * (`.tb-score-label`): a number in Player, an editor in a scene; `children` go after the row.
 */
export function TeamScore(
  props: { team: Team; right: boolean; class?: string | false; label: JSX.Element; children?: JSX.Element } & Omit<JSX.HTMLAttributes<HTMLDivElement>, "class" | "children">,
) {
  const [p, rest] = splitProps(props, ["team", "right", "class", "label", "children"]);
  return (
    <div {...rest} class={cx("tb-score", p.team.toLowerCase(), p.right && "right", p.class)} data-testid={`total-${p.team}`}>
      <i class="tb-score-bg" />
      <div class="tb-score-row">
        <Show when={p.right}>
          <i class="tb-team-icon" />
        </Show>
        {p.label}
        <Show when={!p.right}>
          <i class="tb-team-icon" />
        </Show>
      </div>
      {p.children}
    </div>
  );
}

/** The Rejuvenator's natural length (crates/replay REJUV_S): its timer drains over it. */
const REJUV_S = 180;
/** The most revives the game draws (team_rejuv_1..4, .RejuvCount_1..4). */
const REJUV_MAX = 4;

/** Without the pack: a drawn stand-in for the game's winged mark (hud/icons/rejuvenator). */
const WING = "M10 0a2 2 0 1 1 0 4a2 2 0 1 1 0-4ZM0 5.5h5c1 2.2 3 3.4 5 3.4s4-1.2 5-3.4h5c0 1.6-1 2.6-3 2.6c-2 2.2-3.6 3.4-5 4l-1.4 8.4h-1.2L9 12.1c-1.4-.6-3-1.8-5-4c-2 0-3-1-3-2.6Z";
const wingsFb = (n: number) => {
  // The game's arrangement (team_rejuv_N): a shallow V, the inner marks lower.
  const xs = Array.from({ length: n }, (_, i) => 57.5 + (i - (n - 1) / 2) * 30);
  const marks = xs.map((x, i) => `<path transform="translate(${x - 14} ${Math.abs(i - (n - 1) / 2) < 1 ? 26 : 10}) scale(1.4)" d="${WING}" fill="#FFCC00"/>`);
  return "data:image/svg+xml," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 115 65">${marks.join("")}</svg>`);
};

/**
 * A team's Rejuvenator under its souls, as the game draws it (#RejuvenatorFriendly / #RejuvenatorEnemy):
 * one gold winged mark per revive left, the game's image for that count, and no text. A change of
 * count crossfades (spec §4a); the data attributes and label keep the exact values.
 */
export function RejuvBadge(p: { held: () => RejuvNow | undefined; team: Team; side: Side; art: Art }) {
  const left = () => Math.min(REJUV_MAX, p.held()?.left ?? 0);
  return (
    <div
      class={cx("pl-rejuv", p.side, p.team.toLowerCase())}
      data-testid="tb-rejuv"
      data-team={p.team.toLowerCase()}
      data-left={left()}
      role={left() ? "img" : undefined}
      aria-label={left() ? `${rosterTeamName(p.team)} Rejuvenator, ${left()} revive${left() === 1 ? "" : "s"}` : undefined}
      data-tip={left() ? `${rosterTeamName(p.team)} Rejuvenator` : undefined}
    >
      {Array.from({ length: REJUV_MAX }, (_, i) => (
        <img class={cx("pl-rejuv-icons", left() === i + 1 && "on")} data-n={i + 1} src={p.art.images.get(`rejuv-${i + 1}`) ?? wingsFb(i + 1)} alt="" />
      ))}
    </div>
  );
}

/**
 * The buff's natural end, as the game's #RejuvenatorTimer shows it: the winged mark on a dark disc,
 * ringed by an arc that drains from pickup (`held().taken`) to 180 s later. No text on it; its
 * hover says the time left ("Archmother Rejuvenator ends in 1:40", feedback #44), at once like the
 * panel's tags. Gone when the buff is (expired, or its revives spent), and with it the hover.
 * Beside the other's when both hold one.
 */
export function RejuvTimer(p: { held: () => RejuvNow | undefined; both: () => boolean; t: () => number; team: Team; side: Side; art: Art }) {
  const on = createMemo(() => (p.held()?.left ?? 0) > 0);
  const frac = () => (on() ? Math.max(0, Math.min(1, (p.held()!.taken + REJUV_S - p.t()) / REJUV_S)) : 0);
  const fracAttr = createMemo(() => frac().toFixed(3));
  const dash = createMemo(() => `${(frac() * 100).toFixed(2)} 100`);
  const img = () => p.art.images.get("rejuv-timer");
  const tip = createMemo(() => (on() ? rejuvTip(p.held()!, p.t()) : undefined));
  const cls = createMemo(() => cx("pl-rejuv-timer", p.side, p.team.toLowerCase(), on() && "on", p.both() && "both"));
  return (
    <Hover tip={() => tip() && <TagTip text={tip()!} />}>
      <div class={cls()} data-testid="tb-rejuv-timer" data-team={p.team.toLowerCase()} data-frac={fracAttr()} role={tip() ? "img" : undefined} aria-label={tip()} aria-hidden={tip() ? undefined : "true"}>
        <svg viewBox="0 0 30 30">
          <circle class="pl-rejuv-disc" cx="15" cy="15" r="13.5" />
          <Show when={img()} fallback={<path class="pl-rejuv-mark" transform="translate(6 6.5) scale(0.9)" d={WING} />}>
            <image class="pl-rejuv-mark" href={img()} x="3" y="3" width="24" height="24" />
          </Show>
          <circle class="pl-rejuv-track" cx="15" cy="15" r="13.5" />
          {/* 0..100 so only time eases, as the ult rings do. */}
          <circle class="pl-rejuv-ring" cx="15" cy="15" r="13.5" transform="rotate(-90 15 15)" pathLength="100" style={{ "stroke-dasharray": dash() }} />
        </svg>
      </div>
    </Hover>
  );
}

/**
 * The same centre circle while no team holds a Rejuvenator and the Mid-Boss is dead, as the game's
 * `#RejuvenatorTimer.midboss_cooldown` draws it: the mark greyed (`saturation: 0`, opacity 0.3),
 * the border at 0.15, no sweep, and under it `.midbossTimerLabel`, the respawn's m:ss (10 px, bold,
 * offWhite at 0.3). Its hover says it: "Mid-Boss respawns in 4:40". Up, it's gone
 * (`.midboss_available`).
 */
export function RespawnTimer(p: { at: () => number | undefined; t: () => number; art: Art }) {
  const img = () => p.art.images.get("rejuv-timer");
  const left = createMemo(() => (p.at() != null ? clockLabel(Math.max(0, Math.ceil(p.at()! - p.t()))) : ""));
  const tip = createMemo(() => (p.at() != null ? respawnTip(p.at()!, p.t()) : undefined));
  const cls = createMemo(() => cx("pl-rejuv-timer", "pl-respawn-timer", p.at() != null && "on"));
  return (
    <Hover tip={() => tip() && <TagTip text={tip()!} />}>
      <div class={cls()} data-testid="tb-respawn-timer" role={tip() ? "img" : undefined} aria-label={tip()} aria-hidden={tip() ? undefined : "true"}>
        <svg viewBox="0 0 30 30">
          <circle class="pl-rejuv-disc" cx="15" cy="15" r="13.5" />
          <Show when={img()} fallback={<path class="pl-rejuv-mark" transform="translate(6 6.5) scale(0.9)" d={WING} />}>
            <image class="pl-rejuv-mark" href={img()} x="3" y="3" width="24" height="24" />
          </Show>
          <circle class="pl-rejuv-track" cx="15" cy="15" r="13.5" />
        </svg>
        <span class="pl-respawn-label" data-testid="tb-respawn-label">{left()}</span>
      </div>
    </Hover>
  );
}

// ---- Shared hero menu & unified HeroTopBar renderer (TD-141) ----

export type HeroMenuOpenFn = (player: RecordId, at: { x: number; y: number }, fromToken?: boolean) => void;

export interface HeroMenuState<M> {
  target: M;
  label: string;
  at: { x: number; y: number };
  fromToken?: boolean | undefined;
}

/** Right-click anchor for a portrait's context menu (ignoring text inputs, falling back under the
 * portrait for keyboard Shift+F10 / Menu invocations where clientX/Y are 0). */
export function menuAnchor(e: MouseEvent): { x: number; y: number } | undefined {
  const t = e.target as HTMLElement;
  if (t.closest("input, textarea, [contenteditable]")) return undefined;
  e.preventDefault();
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  return e.clientX === 0 && e.clientY === 0 ? { x: r.left + 4, y: r.bottom - 4 } : { x: e.clientX, y: e.clientY };
}

/** Shared hero context menu item builder for both Scene `TopBar` and paused `PlayerTopBar`. */
export function buildHeroMenuItems(cfg: {
  slot: Slot;
  ms: MapState;
  heroId: () => number | null;
  alive: () => boolean;
  onToggleLife: () => void;
  seen: () => boolean;
  onToggleVision: () => void;
  onSetSouls?: (() => void) | undefined;
  canTrack: () => boolean;
  trackedHero?: (() => string | undefined) | undefined;
  onTrackHero?: ((slotKey: string) => void) | undefined;
  showFocusWhenEmpty?: boolean | undefined;
  onFocus?: ((team: string, slot: number) => void) | undefined;
  onRename: () => void;
  onPickHero?: ((slot: RecordId) => void) | undefined;
  allowPickWhenEmpty?: boolean | undefined;
  fromToken?: boolean | undefined;
  tokenDoorPos: () => WorldPos | undefined;
  onPlaceDoorway?: ((team: "amber" | "sapphire", fromPos?: WorldPos) => void) | undefined;
  onClearDoorways?: ((team: "amber" | "sapphire") => void) | undefined;
}): MenuItem[] {
  const items: MenuItem[] = [
    {
      get label() {
        return cfg.alive() ? "Kill" : "Revive";
      },
      testid: "hero-menu-life",
      run: cfg.onToggleLife,
    },
    {
      get label() {
        return cfg.seen() ? "Mark not seen" : "Mark in vision";
      },
      testid: "hero-menu-vision",
      run: cfg.onToggleVision,
    },
  ];
  if (cfg.onSetSouls) {
    items.push({ label: "Set souls…", testid: "hero-menu-souls", run: cfg.onSetSouls });
  }
  if (cfg.canTrack() && cfg.onTrackHero) {
    const slotK = slotKey(cfg.slot.slot.team, cfg.slot.slot.slot);
    items.push({
      get label() {
        return cfg.trackedHero?.() === slotK ? "Stop tracking" : "Track hero";
      },
      testid: "hero-menu-track",
      run: () => cfg.onTrackHero!(slotK),
    });
  }
  if (cfg.showFocusWhenEmpty && cfg.heroId() == null && cfg.onFocus) {
    items.push({
      label: "Show on the map",
      testid: "hero-menu-focus",
      run: () => cfg.onFocus!(cfg.slot.slot.team, cfg.slot.slot.slot),
    });
  }
  items.push({ label: "Rename…", testid: "hero-menu-rename", run: cfg.onRename });
  if (cfg.onPickHero) {
    items.push({
      label: !cfg.allowPickWhenEmpty || cfg.heroId() != null ? "Change hero…" : "Pick hero…",
      testid: "hero-menu-hero",
      run: () => cfg.onPickHero!(cfg.slot.id),
    });
  }
  if (cfg.heroId() === DOORMAN_HERO_ID) {
    const doorTeam = cfg.slot.slot.team === "Amber" ? "amber" : "sapphire";
    if (cfg.onPlaceDoorway) {
      items.push({
        label: "Place doorway",
        testid: "hero-menu-doorway",
        run: () => cfg.onPlaceDoorway!(doorTeam, cfg.fromToken ? cfg.tokenDoorPos() : undefined),
      });
    }
    if (cfg.onClearDoorways && cfg.ms.scene().doors().some((d) => d.team === doorTeam)) {
      items.push({
        label: "Clear doorways",
        testid: "hero-menu-clear-doors",
        run: () => cfg.onClearDoorways!(doorTeam),
      });
    }
  }
  return items;
}

export interface HeroBarPanels {
  popover: Popover;
  all: () => boolean;
  expanded: (key: string) => boolean;
  close: () => void;
  toggleAll: () => void;
  toggle: (key: string) => void;
  only: (key: string) => void;
  clickPortrait: (e: MouseEvent, team: Team, slotNum: number, hasBuild?: boolean) => void;
  stats: () => LoadedTable | undefined;
  ladder: () => LoadedTable | undefined;
  friend: () => Team;
  enemy: () => Team;
}

export interface HeroSlotModel {
  roster: Slot["slot"];
  heroState: HeroState;
  hero: () => Hero | undefined;
  label: () => string;
  dead: () => boolean;
  unseen: () => boolean;
  low?: (() => boolean) | undefined;
  dataHero?: (() => string | number) | undefined;
  dataAlive?: (() => string) | undefined;
  dataSeen?: (() => string) | undefined;
  souls: JSX.Element;
  beforeFocus?: JSX.Element;
  showFocus: () => boolean;
  onFocusPointerDown?: ((e: PointerEvent) => void) | undefined;
  consumeSuppressedClick?: (() => boolean) | undefined;
  afterFocus?: JSX.Element;
  canBuild: () => boolean;
  makeBuildView: (open: () => boolean) => BuildView | undefined;
  buildPlayerName: () => string | undefined;
  ult: JSX.Element;
  nameSlot: JSX.Element;
}

export interface HeroTopBarProps<M, T = M> {
  host: PlayerHost;
  ms: MapState;
  art: Art;
  vp: Viewpoint;
  mode?: "player" | undefined;
  compact?: boolean | undefined;
  editable: () => boolean;
  hasBuilds: () => boolean;
  canInspect?: ((key: string) => boolean) | undefined;
  patch: () => number | undefined;
  timerT: () => number;
  bossCamp: (ms: MapState) => CampAt | undefined;
  trackedHero?: (() => string | undefined) | undefined;
  onFocus?: ((team: string, slot: number) => void) | undefined;
  onTrackHero?: ((slotKey: string) => void) | undefined;
  onSeek?: ((t: number) => void) | undefined;
  members: (team: Team) => ReadonlyArray<M>;
  slot: (item: M, team: Team, side: Side, ctx: HeroBarPanels) => HeroSlotModel;
  clock: JSX.Element;
  teamKills: (team: Team) => number | null;
  extraCenter?: ((ctx: HeroBarPanels) => JSX.Element) | undefined;
  score: (team: Team, right: boolean) => JSX.Element;
  /** Optional hero context menu lifecycle (Scene editors and paused Player). */
  bindMenu?: ((open: HeroMenuOpenFn | undefined) => void) | undefined;
  openMenuTarget?: ((item: M) => T | undefined) | undefined;
  resolveMenuByPlayerId?: ((id: RecordId) => { target: T; label: string } | undefined) | undefined;
  resolveMenuTarget?: ((target: T) => T | undefined) | undefined;
  menuItems?: ((entry: HeroMenuState<T>) => MenuItem[]) | undefined;
  /** Optional custom compact body (Player's `.phone-roster`); Scene keeps `TopBarFrame compact` + `afterFrame`. */
  compactView?: ((ctx: HeroBarPanels, setRef: (el: HTMLDivElement) => void) => JSX.Element) | undefined;
  afterFrame?: ((ctx: HeroBarPanels) => JSX.Element) | undefined;
}

/**
 * Unified top bar renderer shared by Scene `TopBar` and `PlayerTopBar` (TD-141):
 * owns `buildPanels`, portrait double-click camera tracking, stat/ladder table loading, hero
 * context menu lifecycle, team columns (`PortraitSlot`, `.tb-focus`, `.tb-level` from `MapState`,
 * `BuildColumn`), and `.tb-center` (`BarClock`, `All builds`, team kills, scores, Rejuvenator
 * badges/timers, and Mid-Boss respawn timer).
 */
export function HeroTopBar<M, T = M>(p: HeroTopBarProps<M, T>) {
  let el: HTMLDivElement | undefined;
  const friend = (): Team => (p.vp === "sapphire" ? "Sapphire" : "Amber");
  const enemy = (): Team => (friend() === "Amber" ? "Sapphire" : "Amber");
  const rawPanels = buildPanels(p.host, () => el, p.hasBuilds, p.canInspect);

  // Double-click / double-tap portrait toggles camera tracking, suppresses duplicate 2nd ping,
  // and closes BuildColumn if click 1 just opened it (spec §2.1).
  let lastPortraitTap: { key: string; t: number; wasBuildOpen: boolean } | undefined;
  onMount(() => {
    const clearTap = (e: PointerEvent) => {
      if (!(e.target as Element | null)?.closest?.("[data-testid=focus-hero]")) lastPortraitTap = undefined;
    };
    document.addEventListener("pointerdown", clearTap, true);
    onCleanup(() => document.removeEventListener("pointerdown", clearTap, true));
  });
  const close = () => {
    lastPortraitTap = undefined;
    rawPanels.close();
  };
  const toggleAll = () => {
    lastPortraitTap = undefined;
    rawPanels.toggleAll();
  };
  const clickPortrait = (e: MouseEvent, team: Team, slotNum: number, hasBuild = true) => {
    const key = slotKey(team, slotNum);
    const now = performance.now();
    const isDouble =
      !e.shiftKey &&
      lastPortraitTap?.key === key &&
      now - lastPortraitTap.t < 350 &&
      (!hasBuild || lastPortraitTap.wasBuildOpen || rawPanels.expanded(key));
    if (isDouble) {
      const openedOnFirst = hasBuild && !lastPortraitTap!.wasBuildOpen && rawPanels.expanded(key);
      lastPortraitTap = undefined;
      if (openedOnFirst) close();
      p.onTrackHero?.(key);
      return;
    }
    const wasBuildOpen = hasBuild && rawPanels.expanded(key);
    lastPortraitTap = e.shiftKey ? undefined : { key, t: now, wasBuildOpen };
    if (hasBuild) rawPanels.toggle(key);
    else if (p.host.openBuild() || p.host.allBuilds()) close();
    p.onFocus?.(team, slotNum);
  };

  // Per-patch stat table and investment ladder; guarded by `clientVersion` while next key loads.
  const [statTable] = createResource(() => (p.hasBuilds() && tableKeyFor(p.art.stats, p.patch())) || false, (key) => loadStatTable(p.art.stats, key || null));
  const [ladderTable] = createResource(() => (p.hasBuilds() && ladderKeyFor(p.art.stats, p.patch())) || false, (key) => loadStatTable(p.art.stats, key || null));
  const currentTable = (t: LoadedTable | undefined, key: string | null) =>
    t && key && p.art.stats?.tables.get(key)?.clientVersion === t.data.client_version ? t : undefined;
  const stats = () => currentTable(statTable(), tableKeyFor(p.art.stats, p.patch()));
  const ladder = () => currentTable(ladderTable(), ladderKeyFor(p.art.stats, p.patch()));

  const ctx: HeroBarPanels = {
    popover: rawPanels.popover,
    all: rawPanels.all,
    expanded: rawPanels.expanded,
    close,
    toggleAll,
    toggle: rawPanels.toggle,
    only: rawPanels.only,
    clickPortrait,
    stats,
    ladder,
    friend,
    enemy,
  };

  if (p.compact && p.compactView) {
    return p.compactView(ctx, (e) => (el = e));
  }

  // Shared hero context menu lifecycle (right-click on portrait or map token/skull via `bindMenu`).
  const [menu, setMenu] = createSignal<HeroMenuState<T>>();
  if (p.bindMenu) {
    const bind = p.bindMenu;
    bind((id, at, fromToken) => {
      if (!p.editable()) return;
      const hit = p.resolveMenuByPlayerId?.(id);
      if (!hit) return;
      setMenu({ target: hit.target, label: hit.label, at, ...(fromToken ? { fromToken: true } : {}) });
    });
    onCleanup(() => bind(undefined));
  }
  createEffect(() => {
    const m = menu();
    if (!m) return;
    if (!p.editable() || (p.resolveMenuTarget && !p.resolveMenuTarget(m.target))) {
      setMenu(undefined);
    }
  });
  const openPortraitMenu = (e: MouseEvent, item: M, label: string) => {
    if (!p.editable() || !p.menuItems) return;
    const resolved = p.openMenuTarget
      ? p.openMenuTarget(item)
      : p.resolveMenuTarget
        ? p.resolveMenuTarget(item as unknown as T)
        : (item as unknown as T);
    if (!resolved) return;
    const at = menuAnchor(e);
    if (at) setMenu({ target: resolved, label, at });
  };

  const rejuv = createMemo(() => p.ms.scene().rejuv() ?? []);
  const held = (t: Team) => rejuv().find((r) => r.team === t.toLowerCase());
  const centre = createMemo(() => centreTimer(rejuv(), p.bossCamp(p.ms)));
  const respawnAt = () => {
    const c = centre();
    return c.kind === "respawn" ? c.at : undefined;
  };

  const column = (t: Team, side: Side) => (
    <TeamColumn team={t} side={side}>
      <For each={p.members(t)}>
        {(item) => {
          const spec = p.slot(item, t, side, ctx);
          const key = slotKey(t, spec.roster.slot);
          const canBuild = createMemo(() => spec.canBuild());
          const open = createMemo(() => canBuild() && ctx.expanded(key));
          // All builds and Tab mount the twelve once: after that they stay, hidden (TD-50/TD-52).
          const allShown = createMemo((was: boolean) => was || (canBuild() && ctx.all()), false);
          const hasShownBuild = createMemo(() => !p.compact && canBuild() && (allShown() || open()));
          const tracked = createMemo(() => p.trackedHero?.() === key);
          const slotCls = createMemo(() => open() && "build-open");
          const slotTitle = createMemo(() => portraitTitle(spec.label(), spec.hero()));
          const focusTitle = createMemo(() => `${canBuild() ? "Inspect" : "Show"} ${spec.hero()?.name ?? spec.label()}`);
          const focusAria = createMemo(() => `${canBuild() ? "Inspect" : "Show"} ${spec.label()}${spec.hero() ? `, ${spec.hero()!.name}` : ""}`);
          const focusControls = createMemo(() =>
            canBuild()
              ? p.compact
                ? ctx.all()
                  ? "phone-all-builds-list"
                  : `phone-build-${key}`
                : `build-${t}-${spec.roster.slot}`
              : undefined,
          );
          return (
            <PortraitSlot
              team={t}
              side={side}
              roster={spec.roster}
              art={p.art}
              hero={spec.hero()}
              dead={spec.dead()}
              unseen={spec.unseen()}
              low={spec.low?.()}
              tracked={tracked()}
              class={slotCls()}
              data-hero={spec.dataHero?.()}
              data-alive={spec.dataAlive?.()}
              data-seen={spec.dataSeen?.()}
              data-tip={slotTitle()}
              onContextMenu={(e) => openPortraitMenu(e, item, slotTitle())}
              souls={spec.souls}
            >
              {spec.beforeFocus}
              <Show when={spec.showFocus()}>
                <button
                  class="tb-focus"
                  data-testid="focus-hero"
                  data-tip={focusTitle()}
                  aria-label={focusAria()}
                  aria-expanded={canBuild() ? open() : undefined}
                  aria-controls={focusControls()}
                  onPointerDown={spec.onFocusPointerDown}
                  onClick={(e) => {
                    if (spec.consumeSuppressedClick?.()) return;
                    clickPortrait(e, t, spec.roster.slot, canBuild());
                  }}
                />
              </Show>
              {spec.afterFocus}
              <Show when={!p.compact && open() && spec.heroState.level()}>
                {(lv) => (
                  <span class="tb-level" data-testid="tb-level" data-tip="Hero level">
                    {lv()}
                  </span>
                )}
              </Show>
              {spec.ult}
              <Show when={hasShownBuild()}>
                {(_shown) => {
                  const view = spec.makeBuildView(open);
                  return view ? (
                    <BuildColumn
                      visible={open}
                      inspect={open() && !ctx.all()}
                      popover={ctx.popover}
                      onSeek={p.onSeek}
                      view={view}
                      art={p.art}
                      hero={spec.hero()}
                      name={spec.buildPlayerName()}
                      id={`build-${t}-${spec.roster.slot}`}
                      stats={stats()}
                      ladder={ladder()}
                    />
                  ) : null;
                }}
              </Show>
              {spec.nameSlot}
            </PortraitSlot>
          );
        }}
      </For>
    </TeamColumn>
  );

  return (
    <>
      <TopBarFrame
        ref={(e) => (el = e)}
        art={p.art}
        compact={p.compact}
        class={cx(p.mode === "player" && "pl-topbar", p.editable() && "editable", !p.compact && ctx.all() && "all-builds")}
        mode={p.mode}
        overlay={
          <Show when={menu()} keyed>
            {(m) => {
              const items = p.menuItems?.(m) ?? [];
              return (
                <ContextMenu
                  at={m.at}
                  label={m.label}
                  testid="hero-menu"
                  onClose={() => setMenu(undefined)}
                  items={items}
                />
              );
            }}
          </Show>
        }
        friend={column(friend(), "friend")}
        enemy={column(enemy(), "enemy")}
      >
        <BarClock>{p.clock}</BarClock>
        <Show when={!p.compact && p.hasBuilds()}>
          <button
            type="button"
            class="tb-all-builds"
            data-testid={p.mode === "player" ? undefined : "all-builds"}
            aria-expanded={ctx.all()}
            onClick={toggleAll}
            data-tip="All builds"
          >
            {ctx.all() ? "▴" : "▾"} All builds <kbd>Hold Tab</kbd>
          </button>
        </Show>
        <Show when={!p.compact && ctx.all()}>
          <div class="tb-build-team-kills">
            <b>{p.teamKills(friend()) ?? "—"}</b>
            <span>Kills</span>
            <b>{p.teamKills(enemy()) ?? "—"}</b>
          </div>
        </Show>
        {p.extraCenter?.(ctx)}
        <div class="tb-scores">
          {p.score(friend(), false)}
          {p.score(enemy(), true)}
        </div>
        <Show when={p.mode === "player" || p.ms.has("rejuv")}>
          <RejuvBadge held={() => held(friend())} team={friend()} side="friend" art={p.art} />
          <RejuvBadge held={() => held(enemy())} team={enemy()} side="enemy" art={p.art} />
          <RejuvTimer held={() => held(friend())} both={() => !!held(enemy())} t={p.timerT} team={friend()} side="friend" art={p.art} />
          <RejuvTimer held={() => held(enemy())} both={() => !!held(friend())} t={p.timerT} team={enemy()} side="enemy" art={p.art} />
        </Show>
        <Show when={p.mode === "player" || p.ms.has("camps")}>
          <RespawnTimer at={respawnAt} t={p.timerT} art={p.art} />
        </Show>
      </TopBarFrame>
      {p.afterFrame?.(ctx)}
    </>
  );
}

/** Compact touch roster and `.phone-build-sheet` for Player (`<PlayerTopBar compact>`), sharing
 * `PhoneAllBuildsList` with Scene's `PhoneBuildSheet`. */
export function PhonePlayerRoster(p: {
  ref: (el: HTMLDivElement) => void;
  host: PlayerHost;
  ms: MapState;
  art: Art;
  ctx: HeroBarPanels;
  members: (team: Team) => ReadonlyArray<Slot>;
  known: (team: Team) => boolean;
  total: (team: Team) => number;
  trackedHero?: (() => string | undefined) | undefined;
  onFocus?: ((team: string, slot: number) => void) | undefined;
  onSeek?: ((t: number) => void) | undefined;
}) {
  const { openBuild } = p.host;
  const teams = () => [p.ctx.friend(), p.ctx.enemy()] as const;
  const shownBuilds = () => p.host.tl()?.players.filter((q) => p.ctx.expanded(slotKey(q.team, q.slot))) ?? [];
  return (
    <div class={cx("phone-roster", p.art.images.has("tb-mask") && "pack-art")} data-testid="topbar" data-mode="player" ref={p.ref}>
      <For each={teams()}>
        {(t) => (
          <div class="phone-team">
            <For each={p.members(t)}>
              {(s) => {
                const key = slotKey(t, s.slot.slot);
                const h = p.ms.hero(key);
                const hero = createMemo(() => p.art.heroes.get(h.hero() ?? 0));
                const x = barSlot(h);
                const dead = createMemo(() => !!x()?.dead);
                const respawn = createMemo(() => (dead() && x()?.respawn != null ? Math.ceil(x()!.respawn!) : null));
                const tracked = createMemo(() => p.trackedHero?.() === key);
                const cellCls = createMemo(() => cx(`tb-player ${t.toLowerCase()}`, dead() && "dead", tracked() && "tracked"));
                const btnCls = createMemo(() => cx("phone-hero", tracked() && "tracked"));
                return (
                  <div class={cellCls()} data-slot={`${t}-${s.slot.slot}`}>
                    <HeroBadge art={p.art} slot={s.slot} hero={hero()} />
                    <span class="phone-souls" data-testid="souls" data-souls={x()?.souls ?? "untracked"}>
                      <Show when={x()?.souls != null} fallback={"–"}>
                        <Souls n={x()!.souls!} />
                      </Show>
                    </span>
                    <Show when={respawn() != null}>
                      <span class="phone-respawn" data-testid="tb-respawn" data-respawn={respawn()!}>
                        {respawn()}
                      </span>
                    </Show>
                    <button
                      class={btnCls()}
                      data-slot={`${t}-${s.slot.slot}`}
                      data-testid="focus-hero"
                      aria-label={`${hero()?.name ?? "Hero"} build`}
                      aria-expanded={p.ctx.expanded(key)}
                      onClick={(e) => p.ctx.clickPortrait(e, t, s.slot.slot, true)}
                    />
                  </div>
                );
              }}
            </For>
            <span class={`phone-total ${t.toLowerCase()}`} data-testid="team-souls" data-souls={p.known(t) ? p.total(t) : "untracked"}>
              <Show when={p.known(t)} fallback={"–"}>
                <Souls n={p.total(t)} />
              </Show>
            </span>
          </div>
        )}
      </For>
      <button class="btn ghost phone-all" data-testid="phone-all-builds" aria-pressed={p.ctx.all()} onClick={p.ctx.toggleAll}>
        All builds
      </button>
      <Show when={openBuild() || p.ctx.all()}>
        <section class="phone-build-sheet" aria-label="Builds">
          <header class="p-sheet-head">
            <b>{p.ctx.all() ? "All builds" : (p.art.heroes.get(shownBuilds()[0]?.hero_id ?? 0)?.name ?? "Hero")}</b>
            <button class="btn ghost p-build-close" aria-label="Close" onClick={p.ctx.close}>
              ×
            </button>
          </header>
          <Show
            when={p.ctx.all()}
            fallback={
              <div class="phone-build-content">
                <For each={shownBuilds()}>
                  {(pl) => {
                    const view = playerBuildView(() => pl, p.host.tl, p.host.t);
                    return (
                      <BuildColumn
                        inspect={!p.ctx.all()}
                        popover={p.ctx.popover}
                        onSeek={p.onSeek}
                        view={view}
                        art={p.art}
                        hero={p.art.heroes.get(pl.hero_id)}
                        name={p.host.playerName(pl.team, pl.slot)}
                        id={`phone-build-${slotKey(pl.team, pl.slot)}`}
                        stats={p.ctx.stats()}
                        ladder={p.ctx.ladder()}
                      />
                    );
                  }}
                </For>
              </div>
            }
          >
            <PhoneAllBuildsList
              art={p.art}
              teams={teams}
              members={p.members}
              row={(s, t) => {
                const key = slotKey(t, s.slot.slot);
                const pl = createMemo(() => p.host.tl()?.players.find((q) => slotKey(q.team, q.slot) === key));
                const hero = createMemo(() => p.art.heroes.get(pl()?.hero_id ?? 0));
                const h = p.ms.hero(key);
                const emptyPlayer: TimelinePlayer = {
                  team: t === "Amber" ? "amber" : "sapphire",
                  slot: s.slot.slot,
                  hero_id: 0,
                  x: [],
                  y: [],
                  health: [],
                  deaths: [],
                  souls: [],
                };
                const view = playerBuildView(() => pl() ?? emptyPlayer, p.host.tl, p.host.t);
                return {
                  slot: s.slot,
                  hero,
                  label: () => "Hero",
                  valid: () => !!pl(),
                  souls: h.souls,
                  view,
                  onSelect: () => {
                    p.ctx.only(key);
                    p.onFocus?.(t, s.slot.slot);
                  },
                };
              }}
            />
          </Show>
        </section>
      </Show>
    </div>
  );
}
