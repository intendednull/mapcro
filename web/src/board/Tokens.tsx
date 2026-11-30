// Hero tokens on the map: one per roster slot in the current scene. With the Select tool an
// editor drags a token; while dragging, its position travels through presence (others watch it
// move, with the dragger's name tag), and the drop commits one op (spec §4a).
//
// What a token draws is its hero's state in the frame (`MapState`, map-state spec §6): Player's,
// computed from the match at t, or the scene's, read from its records. The viewer's Vision over
// it is one rule for both (mapstate/shown.ts `heroDraw`). The records are read here only to edit
// them (a drag, K, the respawn time) and to know which slots the scene has.

import { slotName, slotPlaceholder } from "./roster";
import { slotTag } from "../map/model";
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount, untrack } from "solid-js";
import { Portal } from "solid-js/web";
import { formatClock, parseClock } from "../core/clock";
import { capture } from "../ui/capture";
import { cx } from "../ui/cx";
import { MAX_RESPAWN, slotKey } from "../match/save";
import type { Shown } from "../mapstate/frame";
import { heroDraw, playerHero, sceneTokenHealth } from "../mapstate/shown";
import type { MapState } from "../mapstate/state";
import {
  pauseKillOps,
  pauseMoveOps,
  pauseRespawnOps,
  pauseReviveOps,
  prepareLivePauseEdit,
} from "../mapstate/paused";
import { pauseClock } from "../player/live";
import { colorOf } from "../core/device";
import type { PeerPresence } from "../gen/PeerPresence";
import type { RecordId } from "../gen/RecordId";
import type { WorldPos } from "../gen/WorldPos";
import type { Art } from "../map/pack";
import { type Pt, type Viewpoint, clampToDisc, clampToMap, viewToWorld, worldToView } from "../map/transform";
import { FLIP_MS, smoothed } from "./smooth";
import { fadeTiming, fadeTo, visionFade } from "./fade";
import { hoverToken, hoveredToken, registerHover } from "../map/HoverLabel";
import type { BoardState, Player, Slot } from "./state";

export const TOKEN_R = 23;

/** Pointer → view units (0..1000) of the overlay SVG, whatever its size, pan or zoom. */
export function svgPoint(svg: SVGSVGElement, e: { clientX: number; clientY: number }): Pt {
  const m = svg.getScreenCTM();
  if (!m) return { x: 0, y: 0 };
  const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
  return { x: p.x, y: p.y };
}

export function initials(slot: Slot["slot"], heroName: string | undefined): string {
  const src = slot.name.trim() || heroName || "";
  const words = src.split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0]![0]! + words[1]![0]!).toUpperCase();
  if (src) return src.slice(0, 2).toUpperCase();
  return `${slotTag(slot.team)}${slot.slot + 1}`;
}

export function NameTag(p: { at: Pt; name: string; color: number; what?: string | undefined; k: number }) {
  const label = () => (p.what ? `${p.name || "Someone"} · ${p.what}` : p.name || "Someone");
  const w = () => 20 + label().length * 9.4;
  return (
    <g class="p-tag" transform={`translate(${p.at.x + 30 * p.k} ${p.at.y - 46 * p.k}) scale(${p.k})`} data-tag={p.name}>
      <rect width={w()} height="28" rx="5" fill={colorOf(p.color)} />
      <text x="10" y="14">
        {label()}
      </text>
    </g>
  );
}

interface Drag {
  /** The token under the pointer. */
  player: RecordId;
  pointer: number;
  /** Everyone moving: the grabbed token and the rest of the selection, with where they started. */
  group: Array<{ id: RecordId; from: WorldPos }>;
  start: WorldPos;
  delta: { x: number; y: number };
  moved: boolean;
}

/** Kill or revive, in one step: coming back clears the respawn timer. */
export function aliveOps(pl: Player) {
  const alive = !pl.state.alive;
  return [
    { Set: { id: pl.id, value: { PlayerAlive: alive } } },
    ...(alive && pl.state.respawn != null ? [{ Set: { id: pl.id, value: { PlayerRespawn: null } } } as const] : []),
  ];
}

const EYE = "M-6 0s2.4-4 6-4 6 4 6 4-2.4 4-6 4-6-4-6-4z";
/** A small skull: dome, eyes and jaw (eyes and nose are holes, evenodd). */
export const SKULL = "M0 -6a6 6 0 0 1 6 6c0 2-1 3-2 3.6V6H-4V3.6C-5 3-6 2-6 0a6 6 0 0 1 6-6zM-2.4 -1.2a1.5 1.5 0 1 0 0.01 0zM2.4 -1.2a1.5 1.5 0 1 0 0.01 0zM0 1.6l-0.9 1.4h1.8z";

/** What the tokens draw (Board's): the frame, and the viewer's choices over it. */
export interface TokenFrame {
  /** The frame: Player's state, or the open scene's (Board's `mapState()`). */
  ms: () => MapState;
  /** Player: the frame is the match's, drawn as it plays. */
  player: () => boolean;
  /** The viewer's choices (Player's Vision, Show last seen location, names, health, movement, CC). */
  shown: () => Shown;
  /** Whether this moment continues the last in playback: Vision's fades run only then. */
  smooth: () => boolean;
  /** Paused Player entity editing enabled for this user (spec #61). */
  pausedEdit?: () => boolean;
  /** Canonical paused integer second when paused in Player (`undefined` while playing or in Scenes). */
  pauseClock?: () => number | undefined;
}

export function Tokens(p: {
  state: BoardState;
  art: Art;
  vp: Viewpoint;
  scene: RecordId | undefined;
  tool: string;
  /** Marker scale for zoom: tokens keep their on-screen size. */
  k: number;
  svg: () => SVGSVGElement | undefined;
  selection: () => Set<RecordId>;
  setSelection: (s: Set<RecordId>) => void;
  /** A press on a hero ends an objective group selection. */
  editing?: boolean | undefined;
  onPress?: () => void;
  frame: TokenFrame;
  /** A hero just focused from its portrait ("Amber-0"): its token flashes; `n` restarts it. */
  focused?: (() => { slot: string; n: number } | undefined) | undefined;
  /** Under a match preview, a single click (no drag) with the Select tool on a hero ("amber", 0):
   * Player's hero panel (player/HeroCard.tsx). */
  /** A token clicked under a match preview: its slot, and the token (its panel opens beside it, #48). */
  onOpen?: ((team: string, slot: number, token?: Element) => void) | undefined;
  /** Currently camera-tracked hero slot key ("amber-0"). */
  trackedHero?: (() => string | undefined) | undefined;
  /** Double-click / double-tap on a token toggles camera tracking for that hero. */
  onTrackHero?: ((slot: string) => void) | undefined;
  /** Player: whether a hero's HeroCard is already open (so tap 2 only closes cards opened by tap 1). */
  isCardOpen?: ((slot: string) => boolean) | undefined;
  /** Player: close a hero's HeroCard (when tap 1 opened it and tap 2 starts tracking). */
  onCloseCard?: ((slot: string) => void) | undefined;
  /** Scenes: notify Board while locally dragging hero token(s) and when dropped, to suspend/re-center camera tracking. */
  onDragHero?: ((dragging: Set<string> | undefined, dropped?: Set<string>) => void) | undefined;
  /** Hands Layers a stationary-tap handler for view-only / phone Look mode (where Layers pans on pointerdown). */
  bindTap?: ((tap: ((tok: Element, e: PointerEvent) => void) | undefined) => void) | undefined;
}) {
  const [drag, setDrag] = createSignal<Drag | undefined>();
  const slots = createMemo(() => new Map(p.state.roster().map((s) => [s.id, s.slot])));
  const players = createMemo(() => p.state.playersIn(p.scene).filter((pl) => slots().has(pl.state.slot)));
  const bySlot = createMemo(() => new Map(players().map((pl) => [pl.state.slot, pl])));
  const slotIds = createMemo(() => players().map((pl) => pl.state.slot), undefined, { equals: (a, b) => a.length === b.length && a.every((x, i) => x === b[i]) });
  const live = () => p.frame.player();
  const posOf = (id: RecordId) => {
    const e = p.state.records[id];
    if (!e || !("PlayerState" in e.record)) return undefined;
    const ps = e.record.PlayerState;
    if (live()) {
      const sl = slots().get(ps.slot);
      if (sl) {
        const h = p.frame.ms().hero(slotKey(sl.team, sl.slot));
        return h.pos() ?? h.last() ?? (ps.placed ? ps.pos : undefined);
      }
    }
    return ps.pos;
  };
  const moved = (from: WorldPos, d: { x: number; y: number }) => clampToDisc({ x: from.x + d.x, y: from.y + d.y });

  /** Others' drags (and the groups moving with them) and focus, by the record they touch. */
  const touching = createMemo(() => {
    const m = new Map<RecordId, { peer: PeerPresence; at: WorldPos | undefined }[]>();
    const add = (id: RecordId, peer: PeerPresence, at: WorldPos | undefined) => m.set(id, [...(m.get(id) ?? []), { peer, at }]);
    const myClock = live() ? p.frame.pauseClock?.() : undefined;
    for (const peer of p.state.peerList()) {
      const s = peer.state!;
      if (live()) {
        if (myClock === undefined || !s.playback || s.playback.playing || pauseClock(s.playback.t) !== myClock) continue;
      }
      if (s.drag) {
        add(s.drag.id, peer, s.drag.pos);
        const from = posOf(s.drag.id);
        if (from) {
          const d = { x: s.drag.pos.x - from.x, y: s.drag.pos.y - from.y };
          for (const id of s.drag_group ?? []) {
            const q = posOf(id);
            if (q) add(id, peer, moved(q, d));
          }
        }
      } else if (s.focus) add(s.focus, peer, undefined);
    }
    return m;
  });

  const canPauseEdit = () => live() && !!p.frame.pausedEdit?.();
  const editable = () => p.tool === "select" && (p.state.canEdit() && p.editing !== false) && (!live() || !!p.frame.pausedEdit?.());

  // Double-tap timestamp for minimap hero tokens (spec §2.2: pointer capture on <svg> in Scenes
  // prevents native DOM `dblclick` on <g class="tok">).
  let lastTokTap: { key: string; t: number; openedCard: boolean } | undefined;
  const DOUBLE_TAP_MS = 400;
  createEffect(on([() => p.scene, live], () => { lastTokTap = undefined; }, { defer: true }));
  // An intervening press outside the tapped token ends the double-tap window.
  const clearTapOnOtherPress = (e: PointerEvent) => {
    if (!lastTokTap) return;
    const slot = (e.target as Element | null)?.closest(".tok")?.getAttribute("data-slot")?.toLowerCase();
    if (slot !== lastTokTap.key) lastTokTap = undefined;
  };
  window.addEventListener("pointerdown", clearTapOnOtherPress, true);
  onCleanup(() => window.removeEventListener("pointerdown", clearTapOnOtherPress, true));

  const handleStationaryTap = (slot: Slot["slot"], tok: Element | undefined, shiftKey: boolean) => {
    if (p.tool === "erase" || tok?.getAttribute("data-fading") === "out") {
      lastTokTap = undefined;
      return;
    }
    const k = slotKey(slot.team, slot.slot);
    const now = performance.now();
    if (live()) {
      if (shiftKey) {
        lastTokTap = undefined;
        p.onOpen?.(slot.team.toLowerCase(), slot.slot, tok);
        return;
      }
      if (lastTokTap && lastTokTap.key === k && now - lastTokTap.t < DOUBLE_TAP_MS) {
        const opened = lastTokTap.openedCard;
        lastTokTap = undefined;
        if (opened) p.onCloseCard?.(k);
        p.onTrackHero?.(k);
        return;
      }
      const wasOpen = p.isCardOpen?.(k) ?? false;
      p.onOpen?.(slot.team.toLowerCase(), slot.slot, tok);
      lastTokTap = { key: k, t: now, openedCard: !wasOpen };
      return;
    }
    if (shiftKey) {
      lastTokTap = undefined;
      return;
    }
    if (lastTokTap && lastTokTap.key === k && now - lastTokTap.t < DOUBLE_TAP_MS) {
      lastTokTap = undefined;
      p.onTrackHero?.(k);
    } else {
      lastTokTap = { key: k, t: now, openedCard: false };
    }
  };

  if (p.bindTap) {
    const bind = p.bindTap;
    bind((tok, e) => {
      if (e.button !== 0 || p.tool === "erase") {
        lastTokTap = undefined;
        return;
      }
      const pid = tok.getAttribute("data-player");
      const pl = pid ? players().find((x) => x.id === pid) : undefined;
      const slot = pl && slots().get(pl.state.slot);
      if (slot) handleStationaryTap(slot, tok, e.shiftKey);
      else lastTokTap = undefined;
    });
    onCleanup(() => bind(undefined));
  }

  /** A click under a match preview: press and release within a few px, the map's own pan aside. */
  const click = (pl: Player, e: PointerEvent) => {
    const slot = slots().get(pl.state.slot);
    if (!slot || (!p.onOpen && !p.onTrackHero)) return;
    const from = { x: e.clientX, y: e.clientY };
    const tok = (e.target as Element | null)?.closest(".tok") ?? undefined;
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      if (ev.type === "pointerup" && Math.hypot(ev.clientX - from.x, ev.clientY - from.y) < 6) {
        handleStationaryTap(slot, tok, e.shiftKey);
      }
    };
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
  };

  const down = (pl: Player, e: PointerEvent) => {
    if (live() && !editable() && p.tool === "select" && e.button === 0) click(pl, e);
    if (!editable() || e.button !== 0) return;
    const svg = p.svg();
    if (!svg) return;
    e.preventDefault();
    e.stopPropagation();
    p.onPress?.();
    const sel = p.selection();
    if (e.shiftKey) {
      lastTokTap = undefined;
      // Shift-click adds a hero to the selection, or takes it out.
      const next = new Set(sel);
      if (next.has(pl.id)) next.delete(pl.id);
      else next.add(pl.id);
      p.setSelection(next);
      return;
    }
    const ids = sel.has(pl.id) ? [...sel] : [pl.id];
    if (!sel.has(pl.id) && sel.size) p.setSelection(new Set());
    const group = ids.flatMap((id) => {
      const from = posOf(id);
      return from ? [{ id, from }] : [];
    });
    const dragKeys = new Set(
      group.flatMap((g) => {
        const rec = players().find((x) => x.id === g.id);
        const sl = rec && slots().get(rec.state.slot);
        return sl ? [slotKey(sl.team, sl.slot)] : [];
      }),
    );
    const tok = (e.target as Element | null)?.closest(".tok") ?? undefined;
    const pressedSlot = slots().get(pl.state.slot);
    const fromClient = { x: e.clientX, y: e.clientY };
    const slop = e.pointerType === "touch" ? 6 : 4;
    capture(svg, e.pointerId);
    const start = clampToMap(viewToWorld(svgPoint(svg, e), p.vp));
    setDrag({ player: pl.id, pointer: e.pointerId, group, start, delta: { x: 0, y: 0 }, moved: false });
    p.state.presence({ focus: pl.id });
    const move = (ev: PointerEvent) => {
      const d = drag();
      if (!d || ev.pointerId !== d.pointer) return;
      if (!d.moved && Math.hypot(ev.clientX - fromClient.x, ev.clientY - fromClient.y) < slop) return;
      if (!d.moved) {
        lastTokTap = undefined;
        p.onDragHero?.(dragKeys);
      }
      const at = clampToMap(viewToWorld(svgPoint(svg, ev), p.vp));
      const delta = { x: at.x - d.start.x, y: at.y - d.start.y };
      setDrag({ ...d, delta, moved: true });
      const me = d.group.find((g) => g.id === d.player)!;
      p.state.presence({ drag: { id: d.player, pos: moved(me.from, delta) }, drag_group: d.group.filter((g) => g.id !== d.player).map((g) => g.id), cursor: at });
    };
    const up = (ev: PointerEvent) => {
      const d = drag();
      if (!d || ev.pointerId !== d.pointer) return;
      svg.removeEventListener("pointermove", move);
      svg.removeEventListener("pointerup", up);
      svg.removeEventListener("pointercancel", up);
      const dropped = ev.type === "pointerup" && d.moved;
      // The whole group lands as one transaction: one undo step.
      if (dropped) {
        if (live()) {
          const liveId = p.scene;
          const clock = p.frame.pauseClock?.();
          if (liveId && clock !== undefined) {
            const moves = d.group.map((g) => ({ id: g.id, pos: moved(g.from, d.delta), from: g.from }));
            if (moves.some((m) => m.pos.x !== m.from.x || m.pos.y !== m.from.y)) {
              prepareLivePauseEdit(p.state, liveId, clock);
              const ops = pauseMoveOps(p.state.records as never, liveId, clock, moves);
              if (ops.length) p.state.edit(ops);
            }
          }
        } else {
          p.state.edit(d.group.map((g) => ({ Set: { id: g.id, value: { PlayerPos: moved(g.from, d.delta) } } })));
        }
      }
      setDrag(undefined);
      p.state.presence({ drag: null, drag_group: [], focus: null });
      if (d.moved) p.onDragHero?.(undefined, dropped ? dragKeys : undefined);
      if (ev.type === "pointerup" && !d.moved && pressedSlot) {
        handleStationaryTap(pressedSlot, tok, e.shiftKey);
      }
    };
    svg.addEventListener("pointermove", move);
    svg.addEventListener("pointerup", up);
    svg.addEventListener("pointercancel", up);
  };

  /** Dead or alive (K on a hovered hero, skull, or portrait). */
  const toggleAlive = (pl: Player) => {
    if (!(p.state.canEdit() && p.editing !== false) || (live() && !canPauseEdit())) return;
    if (live()) {
      const liveId = p.scene;
      const clock = p.frame.pauseClock?.();
      const sl = slots().get(pl.state.slot);
      if (!liveId || clock === undefined || !sl) return;
      const h = p.frame.ms().hero(slotKey(sl.team, sl.slot));
      const pos = h.pos() ?? h.last() ?? { x: 0, y: 0 };
      prepareLivePauseEdit(p.state, liveId, clock);
      const ops = h.alive()
        ? pauseKillOps(p.state.records as never, liveId, clock, pl, pos)
        : pauseReviveOps(p.state.records as never, liveId, clock, pl, pos);
      if (ops.length) p.state.edit(ops);
      return;
    }
    p.state.edit(aliveOps(pl));
  };
  // K acts on the hero under the pointer: the hover is a hint, and is checked against what is
  // actually under the pointer at the key press (a token that moved, unmounted or flipped
  // scenes leaves no stale target). Never under a match preview.
  const [hovered, setHovered] = createSignal<RecordId>();
  const [timing, setTiming] = createSignal<RecordId>();
  // A dead hero's unset respawn label is an invisible hint over the hero below it in the default
  // layout: it shows, and takes the pointer, only once the pointer came to it from its own hero
  // (armed on entering the token, kept while the pointer stays over the token, its label or the
  // gap between), so the hero below stays grabbable from anywhere else.
  const [armed, setArmed] = createSignal<RecordId>();
  let root: SVGGElement | undefined;
  createEffect(on(() => p.scene, () => setHovered(undefined), { defer: true }));
  onMount(() => {
    let at: { x: number; y: number } | undefined;
    const move = (e: PointerEvent) => {
      at = { x: e.clientX, y: e.clientY };
      const id = armed();
      if (!id) return;
      const box = [root?.querySelector(`.tok[data-player="${id}"]`), labels.querySelector(`[data-player="${id}"]`)].flatMap((el) => (el ? [el.getBoundingClientRect()] : []));
      const inside = box.length > 0 && e.clientX >= Math.min(...box.map((b) => b.left)) && e.clientX <= Math.max(...box.map((b) => b.right)) && e.clientY >= Math.min(...box.map((b) => b.top)) && e.clientY <= Math.max(...box.map((b) => b.bottom));
      if (!inside) setArmed(undefined);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "k" || e.ctrlKey || e.metaKey || e.altKey || e.repeat || !at || (live() && !canPauseEdit())) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      const els = document.elementsFromPoint(at.x, at.y);
      const under = els.map((el) => el.closest?.(".tok[data-player]")?.getAttribute("data-player")).find(Boolean);
      let pl = under === hovered() ? players().find((x) => x.id === under) : undefined;
      if (!pl && live() && canPauseEdit()) {
        // Allow K on a dead hero's skull or top-bar portrait while paused to revive/kill.
        const rawSlot = els
          .map((el) => el.closest?.(".pl-skull[data-slot], .tb-player[data-slot]")?.getAttribute("data-slot"))
          .find(Boolean);
        if (rawSlot) {
          const norm = rawSlot.toLowerCase();
          pl = players().find((x) => {
            const sl = slots().get(x.state.slot);
            return sl && slotKey(sl.team, sl.slot) === norm;
          });
        }
      }
      if (!pl) return;
      e.preventDefault();
      toggleAlive(pl);
    };
    window.addEventListener("pointermove", move, true);
    window.addEventListener("keydown", key);
    onCleanup(() => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("keydown", key);
    });
  });
  const setRespawn = (pl: Player, text: string) => {
    setTiming(undefined);
    const v = parseClock(text);
    if (v === undefined) return;
    const s = v === null ? null : Math.min(MAX_RESPAWN, v);
    if (live()) {
      const liveId = p.scene;
      const clock = p.frame.pauseClock?.();
      if (!liveId || clock === undefined) return;
      const sl = slots().get(pl.state.slot);
      const curRespawn = sl ? (p.frame.ms().hero(slotKey(sl.team, sl.slot)).respawn() ?? null) : (pl.state.respawn ?? null);
      if (s === curRespawn) return;
      prepareLivePauseEdit(p.state, liveId, clock);
      const ops = pauseRespawnOps(p.state.records as never, liveId, clock, pl, s);
      if (ops.length) p.state.edit(ops);
      return;
    }
    if (s !== (pl.state.respawn ?? null)) p.state.edit([{ Set: { id: pl.id, value: { PlayerRespawn: s } } }]);
  };

  // Each dead hero's respawn label hangs below its token, where the next row of heroes stands
  // in the default layout: drawn in its own layer above every token, so no neighbour, whatever
  // its place in the roster, covers it and takes its click.
  const labels = document.createElementNS("http://www.w3.org/2000/svg", "g");
  labels.setAttribute("class", "respawns");

  return (
    <g class="tokens" ref={root}>
      <For each={slotIds()}>
        {(slotId) => {
          // Keyed by roster slot, not by record: a flip keeps each hero's node, and it glides.
          let last: Player | undefined;
          const pl = () => (last = bySlot().get(slotId) ?? last)!;
          const slot = () => slots().get(pl().state.slot)!;
          const slotKeyStr = createMemo(() => `${slot().team}-${slot().slot}`);
          const team = createMemo(() => (slot().team === "Amber" ? "amber" : "sapphire"));
          /** Its hero in the frame (Player's or the scene's: `MapState`). */
          const h = () => p.frame.ms().hero(slotKey(slot().team, slot().slot));
          // The viewer's Vision over the frame's sight, one rule in both (D3): Player's ghost
          // where last seen, or nothing; in a scene, faded where it stands, and only that.
          const sight = createMemo(() => {
            const x = h();
            return heroDraw({ team: team(), get inSight() { return x.inSight(); }, get lastSeen() { return x.lastSeen(); } }, p.frame.shown(), p.frame.ms().has("sight"), !live());
          }, undefined, { equals: (a, b) => a.as === b.as && (a.as !== "ghost" || (b.as === "ghost" && a.ago === b.ago && a.at.x === b.at.x && a.at.y === b.at.y)) });
          /** Player: the hero as the frame draws it under the viewer's choices, where it is or
           * its ghost; none in a scene. */
          const raw = createMemo(() => (live() ? playerHero(h(), sight(), p.frame.shown()) : undefined));
          // Vision (Player): coming into sight it fades in; leaving it, it stays where it was
          // last drawn while it fades out, unhoverable (board/fade.ts). Snaps on a seek.
          const [el, setEl] = createSignal<SVGGElement>();
          const smooth = () => p.frame.smooth();
          const vf = visionFade({ value: () => (raw()?.pos ? raw() : undefined), hidden: () => !!raw()?.unseen, smooth, el });
          const leaving = vf.leaving;
          const pv = () => vf.shown() ?? raw();
          // Player draws no timeline-dead hero; a hero killed while paused renders as a dead
          // token with its badge and respawn label (spec #61 §3.1 #3).
          const killedWhilePaused = createMemo(() => live() && p.frame.pauseClock?.() !== undefined && !h().alive() && !pl().state.alive && pl().state.placed);
          const alive = createMemo(() => (live() ? !killedWhilePaused() : h().alive()));
          // In one team's Vision, an enemy out of its sight: a ghost where last seen (Player).
          const ghost = createMemo(() => pv()?.ghost ?? null);
          // Dim: Player's ghost, or a scene's hero out of the viewer's sight (D3, D5).
          const visible = createMemo(() => ghost() == null && sight().as !== "faded");
          // Player: the match's hero. A scene: its own once it holds its heroes (D2), else the
          // board roster's.
          const heroId = createMemo(() => h().hero());
          const hero = createMemo(() => (heroId() != null ? p.art.heroes.get(heroId()!) : undefined));
          const playerId = createMemo(() => pl().id);
          const mine = createMemo(() => {
            const d = drag();
            const g = d?.group.find((x) => x.id === playerId());
            return d && g ? moved(g.from, d.delta) : undefined;
          });
          const others = createMemo(
            () => (touching().get(playerId()) ?? []).map((t) => t.peer),
            [],
            { equals: (a, b) => a.length === b.length && a.every((x, i) => x === b[i]) },
          );
          const remote = createMemo(() => (touching().get(playerId()) ?? []).find((t) => t.at));
          const remoteDrag = createMemo(() => remote()?.peer);
          const remoteAt = smoothed(() => remote()?.at);
          // Local or remote drag wins over frame position so paused dragging previews live.
          const target = () => mine() ?? remoteAt() ?? pv()?.pos ?? h().last() ?? pl().state.pos;
          // A scene flip: from the last scene's spot to this one's (render only, never across Player/Sandbox).
          const flipped = smoothed(target, FLIP_MS, () => (live() ? undefined : p.scene));
          const shown = () => flipped() ?? target();
          const selected = createMemo(() => p.selection().has(playerId()));
          const tracked = createMemo(() => p.trackedHero?.() === slotKey(slot().team, slot().slot));
          const at = createMemo(() => worldToView(shown(), p.vp), undefined, {
            equals: (a, b) => !!a && a.x === b.x && a.y === b.y,
          });
          const transform = createMemo(() => `translate(${at().x} ${at().y})`);
          const home = () => worldToView(posOf(playerId()) ?? pl().state.pos, p.vp);
          const r = createMemo(() => TOKEN_R * p.k);
          // In Player, an explicit pause rename wins, else the match's name under Player names, else the slot name.
          const pausedName = createMemo(() => {
            if (!live() || p.frame.pauseClock?.() === undefined) return undefined;
            const n = pl().state.more?.name;
            return typeof n === "string" && n ? n : undefined;
          });
          const pvName = createMemo(() => pv()?.name);
          const name = createMemo(() => (live() ? (pausedName() ?? pvName()) : h().name()) || slotName(slot().name, undefined) || slotPlaceholder(slot().team, slot().slot));
          const ghostFloor = createMemo(() => (ghost() != null ? Math.floor(ghost()!) : null));
          const label = createMemo(() => `${name()}${hero() ? `, ${hero()!.name}` : ""}${ghostFloor() != null ? ` · Seen ${formatClock(ghostFloor()!)} ago` : ""}`);
          // The map's hover label (map/HoverLabel.tsx), by roster slot, never the player's id.
          const hoverId = slotKeyStr;
          const hasPvPos = createMemo(() => !!pv()?.pos);
          /** Drawn: Player, where the frame has it (or killed while paused); a scene, once its token is placed. */
          const drawn = createMemo(() => (live() ? (hasPvPos() || killedWhilePaused()) : h().last() != null));
          const shownOnMap = createMemo(() => drawn() && !leaving());
          const tokClass = createMemo(() =>
            cx("tok", team(), !alive() && "dead", !visible() && "ghost", selected() && "selected", tracked() && "tracked", (!!remoteDrag() || !!mine()) && "preview", !!mine() && "dragging"),
          );
          const visibleAttr = createMemo(() => String(visible()));
          const seenAttr = createMemo(() => (live() ? String(ghost() == null) : undefined));
          const fadingAttr = createMemo(() => (leaving() ? "out" : undefined));
          const remoteColor = createMemo(() => (remoteDrag() ? colorOf(remoteDrag()!.state!.color) : undefined));
          const hasPortrait = createMemo(() => !!hero()?.portrait);
          const bodyStyle = createMemo<Record<string, string | number>>(() => {
            const rc = remoteColor();
            if (rc) return { stroke: rc, "stroke-width": 4 };
            if (hasPortrait()) return { fill: "#0b1714", stroke: `var(--${team()})`, "stroke-width": 3 };
            return {};
          });
          const imgFilter = createMemo(() => (alive() ? "none" : "grayscale(1) brightness(0.5)"));
          const imgPos = createMemo(() => -r() + 2 * p.k);
          const imgSize = createMemo(() => 2 * r() - 4 * p.k);
          createEffect(() => {
            const off = registerHover("token", hoverId(), () => (shownOnMap() ? { x: at().x, y: at().y, gap: r() + 12 * p.k, text: label() } : undefined));
            onCleanup(off);
          });
          const hover = () => hoverToken({ kind: "token", id: hoverId() });
          const unhover = () => {
            if (hoveredToken()?.id === hoverId()) hoverToken(undefined);
          };
          onCleanup(unhover);
          // On its way out it's no longer under the pointer: no label, and K skips it.
          createEffect(() => {
            if (!leaving()) return;
            if (hovered() === playerId()) setHovered(undefined);
            unhover();
          });
          // A ghost seen again somewhere else: the hero fades in where it is, and its ghost
          // fades out where it was (the echo), rather than one token jumping between them.
          const [echo, setEcho] = createSignal<{ pos: WorldPos; ago: number }>();
          const echoState = createMemo(
            () => {
              const sm = smooth();
              const next = raw();
              return {
                sm,
                hasPos: !!next?.pos,
                isGhost: next?.ghost != null,
                ghostPos: next?.ghost != null ? (next.pos ?? undefined) : undefined,
                ghostAgo: next?.ghost ?? undefined,
              };
            },
            undefined,
            {
              equals: (a, b) =>
                !!a &&
                a.sm === b.sm &&
                a.hasPos === b.hasPos &&
                a.isGhost === b.isGhost &&
                a.ghostAgo === b.ghostAgo &&
                a.ghostPos?.x === b.ghostPos?.x &&
                a.ghostPos?.y === b.ghostPos?.y,
            },
          );
          createEffect(
            on(echoState, (next, prev) => {
              if (!next.sm) return setEcho(undefined);
              if (!prev?.hasPos || !prev.isGhost || !prev.ghostPos || prev.ghostAgo == null || !next.hasPos || next.isGhost || fadeTiming().ms <= 0) return;
              const curPos = untrack(raw)?.pos;
              if (!curPos) return;
              const [a, b] = [worldToView(prev.ghostPos, p.vp), worldToView(curPos, p.vp)];
              if (Math.hypot(a.x - b.x, a.y - b.y) < r() / 2) return;
              setEcho({ pos: prev.ghostPos, ago: prev.ghostAgo });
              const e = el();
              if (e) fadeTo(e, 1);
            }),
          );
          return (
            <Show when={drawn()}>
              <Show when={echo()} keyed>
                {(e) => {
                  const v = worldToView(e.pos, p.vp);
                  let g!: SVGGElement;
                  onMount(() => {
                    if (!fadeTo(g, 0, () => setEcho(undefined))) setEcho(undefined);
                  });
                  return (
                    <g ref={g} class={cx("tok", team(), "ghost")} data-echo={slotKeyStr()} data-seen="false" data-fading="out" transform={`translate(${v.x} ${v.y})`} aria-hidden="true">
                      <circle class="body" r={r()} style={hasPortrait() ? { fill: "#0b1714", stroke: `var(--${team()})`, "stroke-width": 3 } : {}} />
                      <Show when={hero()?.portrait} fallback={<text style={{ "font-size": `${15 * p.k}px`, display: "inline" }}>{initials(slot(), hero()?.name)}</text>}>
                        {(src) => <image href={src()} x={imgPos()} y={imgPos()} width={imgSize()} height={imgSize()} style={{ "clip-path": "circle(50%) fill-box", "pointer-events": "none" }} />}
                      </Show>
                      <g class="vis off" transform={`translate(${r() * 0.78} ${-r() * 0.78}) scale(${p.k})`}>
                        <circle r="9" />
                        <path d={EYE} />
                        <path class="slash" d="M-6 6L6 -6" />
                      </g>
                    </g>
                  );
                }}
              </Show>
              <Show when={remoteDrag()}>
                {(o) => (
                  <g class="drag-trail" style={{ "--c": colorOf(o().state!.color) }}>
                    <path d={`M${home().x} ${home().y} L${at().x} ${at().y}`} style={{ stroke: colorOf(o().state!.color) }} />
                    <circle cx={home().x} cy={home().y} r={r()} style={{ stroke: colorOf(o().state!.color) }} />
                  </g>
                )}
              </Show>
              <g
                class={tokClass()}
                transform={transform()}
                data-slot={slotKeyStr()}
                data-player={playerId()}
                data-visible={visibleAttr()}
                data-seen={seenAttr()}
                data-fading={fadingAttr()}
                onPointerDown={(e) => down(pl(), e)}
                aria-label={label()}
                onPointerEnter={() => {
                  if (leaving()) return;
                  setHovered(playerId());
                  setArmed(playerId());
                  hover();
                }}
                onPointerLeave={() => {
                  if (hovered() === playerId()) setHovered(undefined);
                  unhover();
                }}
                // Off the map (a hero that died, a token taken off) with no pointerleave: unhovered.
                ref={(e) => {
                  setEl(e);
                  onCleanup(() => {
                    if (hovered() === playerId()) setHovered(undefined);
                    unhover();
                  });
                }}
              >
                <Show when={tracked()}>
                  <circle class="tok-track-ring" r={r() + 5.5 * p.k} />
                </Show>
                <Show when={selected()}>
                  <circle class="sel" r={r() + 5 * p.k} />
                </Show>
                {/* Focused from its portrait: a ring that pulses out once (keyed: each focus restarts it). */}
                <Show when={p.focused?.()?.slot === slotKeyStr() && p.focused!()!.n} keyed>
                  {(n) => <circle class="focus-ring" data-focus={n} r={r() + 4 * p.k} />}
                </Show>
                <circle
                  class="body"
                  r={r()}
                  style={bodyStyle()}
                />
                {(() => {
                  const health = createMemo(() => (live() ? (pv()?.health ?? null) : sceneTokenHealth(h(), alive(), visible(), p.frame.shown())));
                  return (
                    <Show when={health() != null}>
                      {(_) => {
                        // Player and replay-saved scenes (Q3): health as an arc round the token.
                        // Heavier than the body's stroke so it reads at the default zoom (handoff).
                        const hr = createMemo(() => r() + 4.5 * p.k);
                        const hp = createMemo(() => health() ?? 0);
                        const hpStrokeW = createMemo(() => `${5 * p.k}`);
                        const hpClass = createMemo(() => cx("tok-hp tok-hp-fill", team(), hp() <= 30 && "low"));
                        const hpDash = createMemo(() => `${hp()} 100`);
                        return (
                          <g data-testid="tok-health" data-health={hp()}>
                            <circle class="tok-hp tok-hp-bg" r={hr()} style={{ "stroke-width": hpStrokeW() }} />
                            <circle
                              class={hpClass()}
                              r={hr()}
                              transform="rotate(-90)"
                              // Measured as 0..100 so a zoom changes nothing to ease; only health does.
                              pathLength="100"
                              style={{ "stroke-width": hpStrokeW(), "stroke-dasharray": hpDash() }}
                            />
                          </g>
                        );
                      }}
                    </Show>
                  );
                })()}
                <Show
                  when={hero()?.portrait}
                  fallback={
                    <text style={{ "font-size": `${15 * p.k}px`, display: "inline" }}>{initials(slot(), hero()?.name)}</text>
                  }
                >
                  {(src) => (
                    <image
                      href={src()}
                      x={imgPos()}
                      y={imgPos()}
                      width={imgSize()}
                      height={imgSize()}
                      style={{ "clip-path": "circle(50%) fill-box", "pointer-events": "none", filter: imgFilter() }}
                    />
                  )}
                </Show>
                {(() => {
                  // Living, seen heroes show movement and CC in both Player and scenes (plan §3, §5 R2).
                  const hasRawPos = createMemo(() => !!raw()?.pos);
                  const statusOn = createMemo(() => (live() ? !leaving() && ghost() == null && hasRawPos() : alive() && visible() && h().pos() != null));
                  const zipline = createMemo(() => (live() ? !!raw()?.zipline : p.frame.shown().movement && h().zipline()));
                  const height = createMemo(() => (live() ? raw()?.height : p.frame.shown().movement ? h().height() : undefined));
                  const cc = createMemo(() => (live() ? raw()?.cc : p.frame.shown().cc ? h().cc() : undefined));
                  return (
                    <>
                      <Show when={statusOn()}>
                        <Show when={zipline()}><circle class="tok-zipline" data-testid="tok-zipline" r={r() + 6 * p.k}><title>Riding a zipline</title></circle></Show>
                        <Show when={height() === 1 || height() === 2}>
                          <g class="tok-height" data-testid="tok-height" transform={`translate(${r() * .7} ${-r() * .75}) scale(${p.k})`}>
                            <title>{height() === 1 ? "Above street level" : "Below street level"}</title>
                            <circle r="11" /><text>{height() === 1 ? "▲" : "▼"}</text>
                          </g>
                        </Show>
                      </Show>
                      <Show when={statusOn() && cc()}>
                        {(label) => (
                          <g class="tok-cc" data-testid="tok-cc" transform={`translate(0 ${r() + 10 * p.k}) scale(${p.k})`} aria-hidden="true">
                            <rect x="-28" y="-7" width="56" height="14" rx="3" />
                            <text>{label()}</text>
                          </g>
                        )}
                      </Show>
                    </>
                  );
                })()}
                {/* Kill and vision are set from the portrait's right-click menu (TopBar), or K;
                    the token only shows them: the dead badge, and the eye-slash when unseen. */}
                <Show when={!visible()}>
                  <g class="vis off" data-testid="unseen-mark" transform={`translate(${r() * 0.78} ${-r() * 0.78}) scale(${p.k})`}>
                    <circle r="9" />
                    <path d={EYE} />
                    <path class="slash" d="M-6 6L6 -6" />
                  </g>
                </Show>
                <Show when={!alive()}>
                  <g class="dead-badge" transform={`translate(0 ${r() * 0.55}) scale(${p.k})`}>
                    <circle r="8" />
                    <path class="skull" d={SKULL} />
                  </g>
                </Show>
              </g>
              <Show when={!alive()}>
                <Portal mount={labels} isSVG>
                  <g class="respawn" data-testid="respawn" data-player={pl().id} transform={`translate(${at().x} ${at().y + r() + 14 * p.k}) scale(${p.k})`}>
                    <Show
                      when={timing() === pl().id}
                      fallback={
                        <g
                          class={cx("respawn-label", (p.state.canEdit() && p.editing !== false) && "editable", h().respawn() == null && "unset", armed() === pl().id && "hint")}
                          onPointerDown={(e) => {
                            if (e.button !== 0 || !(p.state.canEdit() && p.editing !== false)) return;
                            e.preventDefault();
                            e.stopPropagation();
                            setTiming(pl().id);
                          }}
                        >
                          <rect x="-44" y="-10" width="88" height="20" rx="4" />
                          <text>{h().respawn() != null ? `respawn ${formatClock(h().respawn())}` : "respawn"}</text>
                        </g>
                      }
                    >
                      <foreignObject x="-44" y="-12" width="88" height="24">
                        <input
                          class="respawn-input"
                          data-testid="respawn-input"
                          aria-label="Respawn in (m:ss)"
                          value={formatClock(h().respawn())}
                          ref={(el) => queueMicrotask(() => el.select())}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") setRespawn(pl(), e.currentTarget.value);
                            if (e.key === "Escape") setTiming(undefined);
                            e.stopPropagation();
                          }}
                          onBlur={(e) => timing() === pl().id && setRespawn(pl(), e.currentTarget.value)}
                        />
                      </foreignObject>
                    </Show>
                  </g>
                </Portal>
              </Show>
              <For each={others()}>
                {(o, i) => (
                  <>
                    <circle class="p-ring" cx={at().x} cy={at().y} r={r() + 6 * p.k} stroke={colorOf(o.state!.color)} />
                    <NameTag
                      at={{ x: at().x, y: at().y - i() * 32 * p.k }}
                      name={o.state!.name}
                      color={o.state!.color}
                      what={o.state!.drag?.id === pl().id || o.state!.drag_group?.includes(pl().id) ? "moving" : undefined}
                      k={p.k}
                    />
                  </>
                )}
              </For>
            </Show>
          );
        }}
      </For>
      {labels}
    </g>
  );
}
