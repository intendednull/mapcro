// Follow mode (spec §8), the parts that are pure: who can be followed, who is presenting, and
// the view rectangle that mirrors a presenter's viewport.

import { MAX_RECONNECT_WAIT_MS, followable } from "../core/session";
import type { PeerPresence } from "../gen/PeerPresence";
import type { Viewport } from "../gen/Viewport";
import { FIT_VIEW, MARGIN, type Viewpoint, viewToWorld, worldToView } from "../map/transform";
import { slotKey } from "../match/timeline";

export interface ViewRect {
  x: number;
  y: number;
  w: number;
}

export const FIT: ViewRect = { ...FIT_VIEW };
export const MIN_W = 160; // the deepest zoom: about 6×
/** The widest view: the map and its notes margin all round. */
export const MAX_W = 1000 + 2 * MARGIN;
/** Default zoom width when starting hero camera tracking from a wide view (2.5× zoom). */
export const TRACK_DEFAULT_W = 400;
/** Starting hero tracking when wider than this zooms in to `TRACK_DEFAULT_W`; narrower keeps current zoom. */
export const TRACK_ZOOM_THRESHOLD_W = 480;

/** Anyone with edit rights can be followed; view-only people can't (the server stamps roles).
 * In a session's tab, the session's role counts too (core/session.ts). */
export { followable };

/**
 * How long a follow waits for its presenter to come back (spec §8). After this page's own
 * reconnect, everyone else is coming back too (a server restart being every deploy), so the wait
 * derives directly from `BoardSession`'s worst-case reconnect delay (`MAX_RECONNECT_WAIT_MS`) plus
 * a margin for auth and presence arrival (TD-36). After the presenter's connection alone goes, its
 * own reconnect takes about a second.
 */
export const REJOIN_MARGIN_MS = 5_000;
export const REJOIN_MS = MAX_RECONNECT_WAIT_MS + REJOIN_MARGIN_MS;
export const RECONNECT_MS = 5_000;

/**
 * Whether `candidate` outranks `current` among followable peers sharing a seat (TD-36, TD-110):
 * a peer the server stamped with this session (`session_role != null`) always outranks an
 * unstamped board-only peer; within the same tier, the newer connection (`peer` id) wins so a
 * reconnected presenter immediately supersedes a stale half-open socket.
 */
export function isBetterSeatPeer(candidate: PeerPresence, current: PeerPresence): boolean {
  const cSess = candidate.session_role != null;
  const curSess = current.session_role != null;
  if (cSess !== curSess) return cSess;
  return candidate.peer > current.peer;
}

/**
 * The best followable peer with `seat` (never `me`): prefers peers stamped with this session
 * (`session_role != null`, TD-110) over unstamped board-only peers, then newest `peer` id (TD-36).
 */
export function pickBySeat(peers: PeerPresence[], seat: number, me: number | undefined): PeerPresence | undefined {
  let best: PeerPresence | undefined;
  for (const p of peers) {
    if (p.peer !== me && followable(p) && p.state?.seat === seat && (!best || isBetterSeatPeer(p, best))) {
      best = p;
    }
  }
  return best;
}

/** Whom a follow is on: their peer id on the join it was made on (`joins`), and their seat. */
export interface FollowTarget {
  peer: number;
  seat?: number | undefined;
  /** `joined().n` when `peer` was last seen: an id from an earlier join names nobody now. */
  joins: number;
  /** When the presenter was first missed (or when a post-restart "Follow again" began), while waiting. */
  lostAt?: number;
}

export type Located =
  /** Here: `peer` is the presenter's connection now (its id may be a new one). */
  | { kind: "here"; peer: PeerPresence }
  /** Not here yet; look again at `until`. */
  | { kind: "wait"; until: number }
  | { kind: "gone" };

/**
 * Where a follow's presenter is now. On the same join, its peer, unless that peer now has
 * another seat (someone else), or a better followable peer with the same seat has arrived (a
 * reconnected socket superseding a stale half-open peer, TD-36, or a session-stamped peer beating
 * an unstamped board-only peer, TD-110). Otherwise, the best followable peer with its seat.
 * Missing: wait while a reconnect may bring it back, then gone. A presenter with no seat (an
 * older client) is found by peer only, and only on the join the follow was made on.
 */
export function locate(t: FollowTarget, peers: PeerPresence[], me: number | undefined, joined: { n: number; at: number }, now: number): Located {
  const best = t.seat != null ? pickBySeat(peers, t.seat, me) : undefined;
  if (t.joins === joined.n) {
    const same = peers.find((p) => p.peer === t.peer && p.state);
    const seat = same?.state?.seat;
    if (same && (t.seat == null || seat == null || seat === t.seat)) {
      if (best && best.peer !== same.peer && isBetterSeatPeer(best, same)) return { kind: "here", peer: best };
      return { kind: "here", peer: same };
    }
  }
  if (t.seat == null) return { kind: "gone" };
  if (best) return { kind: "here", peer: best };
  const until =
    t.joins !== joined.n
      ? Math.max(joined.at + REJOIN_MS, t.lostAt !== undefined ? t.lostAt + RECONNECT_MS : 0)
      : (t.lostAt ?? now) + RECONNECT_MS;
  return now < until ? { kind: "wait", until } : { kind: "gone" };
}

/**
 * A follow begun by a click: on `peer`, with `seat` if the click knows it ("Follow again" knows
 * the seat it was on). That seat wins over whoever holds `peer` now: after a reconnect the id
 * may be someone else's. When `wasJoin` is from an earlier join than `joins` ("Follow again"
 * after a restart), `peer` is never matched on the new join — only `seat` is — and if the
 * presenter isn't back yet `target.joins` stays `wasJoin` (with `lostAt: now` when given) so
 * `locate` waits the rest of `REJOIN_MS` from the join and at least `RECONNECT_MS` from the
 * click. `seen`: the presenter's current presence, when found (`locate` waits by seat otherwise).
 */
export function startFollow(
  peer: number,
  seat: number | undefined,
  peers: PeerPresence[],
  joins: number,
  wasJoin = joins,
  me?: number,
  now?: number,
): { target: FollowTarget; seen: PeerPresence | undefined } {
  if (wasJoin !== joins) {
    const best = seat != null ? pickBySeat(peers, seat, me) : undefined;
    return best
      ? { target: { peer: best.peer, seat, joins }, seen: best }
      : { target: { peer, seat, joins: wasJoin, ...(now !== undefined ? { lostAt: now } : {}) }, seen: undefined };
  }
  const x = peers.find((p) => p.peer === peer && p.state);
  const s = seat ?? x?.state?.seat;
  const has = x?.state?.seat;
  const same = x && (s == null || has == null || has === s) ? x : undefined;
  const best = s != null ? pickBySeat(peers, s, me) : undefined;
  const chosen = best && (!same || (best.peer !== same.peer && isBetterSeatPeer(best, same))) ? best : same;
  return { target: { peer: chosen ? chosen.peer : peer, seat: s, joins }, seen: chosen };
}

/** Presenters: followable people someone is following, with how many follow them. */
export function presenters(peers: PeerPresence[], me: number | undefined, iFollow: number | undefined) {
  const count = new Map<number, number>();
  for (const p of peers) if (p.state?.following != null) count.set(p.state.following, (count.get(p.state.following) ?? 0) + 1);
  if (iFollow !== undefined) count.set(iFollow, (count.get(iFollow) ?? 0) + 1);
  return peers.filter((p) => followable(p) && p.peer !== me && (count.get(p.peer) ?? 0) > 0).map((p) => ({ peer: p, followers: count.get(p.peer)! }));
}

/** Whether picking `id` from the scene list is a user view override (stops following and clears
 * any armed `lostSeat` auto-reattach, TD-36): in Sandbox only when changing scenes; in Player
 * always, even when clicking the already-selected background scene. */
export function scenePickOverrides(id: string, currentScene: string | undefined, inPlayer: boolean): boolean {
  return id !== currentScene || inPlayer;
}

/** A view inside the board: the map and its notes margin (operator, 2026-11-07). */
export function clampView(v: ViewRect): ViewRect {
  const w = Math.max(MIN_W, Math.min(MAX_W, v.w));
  const c = (u: number) => Math.max(-MARGIN, Math.min(1000 + MARGIN - w, u));
  return { w, x: c(v.x), y: c(v.y) };
}

/** Zoom by `factor` (>1 zooms out) keeping the view point `at` fixed on screen. */
export function zoomAt(v: ViewRect, at: { x: number; y: number }, factor: number): ViewRect {
  const w = Math.max(MIN_W, Math.min(MAX_W, v.w * factor));
  const k = w / v.w;
  return clampView({ w, x: at.x - (at.x - v.x) * k, y: at.y - (at.y - v.y) * k });
}

/** What presence carries: the centre in world units (right in either viewpoint) and zoom. */
export function toViewport(v: ViewRect, vp: Viewpoint): Viewport {
  return { center: viewToWorld({ x: v.x + v.w / 2, y: v.y + v.w / 2 }, vp), zoom: Math.round((1000 * 1000) / v.w), side: vp === "sapphire" ? "Sapphire" : "Amber" };
}

/** The side a presenter's map is turned to (`undefined` before they've sent a view). */
export function sideOf(p: Viewport | null | undefined): Viewpoint | undefined {
  if (!p) return undefined;
  return p.side === "Sapphire" ? "sapphire" : "amber";
}

export function fromViewport(p: Viewport | null, vp: Viewpoint): ViewRect {
  if (!p || p.zoom <= 0) return FIT;
  const w = (1000 * 1000) / p.zoom;
  const c = worldToView(p.center, vp);
  return clampView({ w, x: c.x - w / 2, y: c.y - w / 2 });
}

/** View centred on a world position at view width `w`, clamped to the board. */
export function centerViewOnWorld(pos: { x: number; y: number }, w: number, vp: Viewpoint = "amber"): ViewRect {
  const cw = Math.max(MIN_W, Math.min(MAX_W, w));
  const c = worldToView(pos, vp);
  return clampView({ x: c.x - cw / 2, y: c.y - cw / 2, w: cw });
}

/** Normalize a DOM `data-slot` value (e.g. `"Amber-0"` or `"amber-0"`) to canonical `slotKey`. */
export function normalizeSlotKey(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const m = /^(amber|sapphire)-(\d+)$/i.exec(raw.trim());
  return m ? slotKey(m[1]!.toLowerCase(), Number(m[2]!)) : undefined;
}
