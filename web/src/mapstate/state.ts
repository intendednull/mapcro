// MapState: everything a frame holds, behind one interface (map-state spec §3, §6).
//
// A frame is four kinds of entity (a hero by slot, a marker by key, a lane by key, and the
// scene's own match-wide facts), each a flat set of fields. A field is a memo: a reader reruns
// only when the value it reads changes. It holds facts, never the viewer's choices (D9): health
// is in it whether or not Health is on, and each hero's sight whichever Vision is picked.
//
// `fromTimeline` is Player's producer: the fields rest on the frame's three clocks (frame.ts), so
// one that the timeline holds per second is computed once a second. The renderers read `MapState`
// in both modes (phase 4, with `fromScene` giving the same interface); the viewer's choices apply
// in shown.ts.

import { type Accessor, createMemo, getOwner, runWithOwner } from "solid-js";
import type { ObjectiveStatus } from "../gen/ObjectiveStatus";
import { type CampAt, type DoorNow, type PowerupAt, type RejuvNow, type RiftAt, type Timeline, type UrnNow, markerKey, positionAt, respawnAt, riftAt, slotKey, urnAt } from "../match/timeline";
export type { DoorNow };
import type { CrowdControl } from "../player/cc";
import { SKULL_S, type Skull, deathSeen, skullsAt } from "../player/skulls";
import { hasVision, seenFrom } from "../player/vision";
import { type FrameMarkers, type SecondPart, type TenthPart, secondPart, tenthPart } from "./frame";

type Pos = { x: number; y: number };

/** A hero at the frame, by slot ("amber-0" … "sapphire-5"). */
export interface HeroState {
  /** Whether the frame holds a hero in this slot at all (else every field is empty). */
  present: Accessor<boolean>;
  hero: Accessor<number | null>;
  /** Its player's name in the match, when the match has one. */
  name: Accessor<string | null>;
  alive: Accessor<boolean>;
  /** Where it is; `null` while dead. */
  pos: Accessor<Pos | null>;
  /** Where it last stood alive (a dead hero's place). */
  last: Accessor<Pos | null>;
  /** While dead: seconds until it respawns, when the match knows. */
  respawn: Accessor<number | null>;
  souls: Accessor<number | null>;
  /** Ult cooldown left, in percent. */
  ult: Accessor<number | null>;
  /** Health in percent (0: dead); `null` when the frame doesn't hold it. */
  health: Accessor<number | null>;
  /** Hero level at the frame; `undefined` when the frame doesn't hold it. */
  level: Accessor<number | undefined>;
  /** Whether its enemies have it in sight. Always true in a match without sight data. */
  inSight: Accessor<boolean>;
  /** Out of its enemies' sight: where they last saw it and how many seconds ago. `null`: in
   * sight, or not seen since it last came into the match. */
  lastSeen: Accessor<{ at: Pos; ago: number } | null>;
  cc: Accessor<CrowdControl | undefined>;
  height: Accessor<number | undefined>;
  zipline: Accessor<boolean>;
}

/** A marker at the frame, by the board's marker key. */
export interface MarkerState {
  /** The status a scene stores for the marker; it wins over the detail below (spec §5).
   * `undefined`: none stored (always so in Player, whose state is computed). */
  status: Accessor<ObjectiveStatus | undefined>;
  /** An objective that is down. */
  down: Accessor<boolean>;
  /** A rift or powerup site: up or not (`undefined`: the frame doesn't say). */
  site: Accessor<"Active" | "Destroyed" | undefined>;
  /** A lane shop closed, its guardian down. */
  shopClosed: Accessor<boolean>;
  camp: Accessor<CampAt | undefined>;
  powerup: Accessor<PowerupAt | undefined>;
  /** An objective's health in percent, and a patron's stage. */
  health: Accessor<{ pct: number; stage?: number } | undefined>;
  rift: Accessor<RiftAt | undefined>;
}

/** A lane at the frame, by lane key. */
export interface LaneState {
  /** Where the lane's waves meet (`Wave.t`'s scale): the middle of the colours' gap in Player,
   * the stored split in a scene. `undefined`: the frame doesn't hold it. */
  split: Accessor<number | undefined>;
  /** The zipline colours' edges (`Wave.t`'s scale); `undefined`: the frame doesn't hold them. */
  edges: Accessor<{ amber: number; sapphire: number } | undefined>;
}

/** A death in the frame's last seconds, and whether the dead hero's enemies saw it. */
export type Death = Skull & { seen: boolean };

/** What the frame holds match-wide. */
export interface SceneFacts {
  /** The Soul Urn, its sites by marker key (`undefined`: no urn data). */
  urn: Accessor<UrnNow | undefined>;
  /** The Rejuvenators held (`undefined`: no data). */
  rejuv: Accessor<RejuvNow[] | undefined>;
  /** The Mid-Boss's camp state, independent of whether the pack has a midboss marker. */
  bossCamp: Accessor<CampAt | undefined>;
  /** Deaths in the last seconds, every team's. */
  deaths: Accessor<Death[]>;
  /** Active Doorman doorways in the frame (Player or Scene). */
  doors: Accessor<DoorNow[]>;
}

/** What a frame can hold beyond the heroes' places: computed by Player when its timeline has
 * the data, captured (or not) in a scene. */
export const FEATURES = ["health", "sight", "cc", "movement", "lanes", "skulls", "camps", "powerups", "obj_health", "rifts", "urn", "rejuv", "doors"] as const;
export type Feature = (typeof FEATURES)[number];

export interface MapState {
  hero(slot: string): HeroState;
  marker(key: string): MarkerState;
  lane(key: string): LaneState;
  scene(): SceneFacts;
  /** Captured in a scene, or computed by Player. */
  has(feature: Feature): boolean;
}

/** Whether two plain values (numbers, strings, arrays and objects of them) hold the same: as
 * `Object.is` has it for each (so -0 is not 0, and NaN is NaN). */
export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => k in b && sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

export interface StateSource {
  tl: Accessor<Timeline | undefined>;
  t: Accessor<number>;
  markers: Accessor<FrameMarkers>;
}

/** Player's state: `MapState`, and the clocks' parts whole, for readers of every hero or every
 * marker at once (the map's markers). */
export interface PlayerState extends MapState {
  /** The second's part: new when t enters a new second (`undefined`: no timeline). */
  second: Accessor<SecondPart | undefined>;
  /** The tenth's part: new when t enters a new tenth. */
  tenth: Accessor<TenthPart | undefined>;
}

/** What the timeline holds, by feature. */
export function featuresOf(m: Timeline): Record<Feature, boolean> {
  const replay = m.tier === "replay";
  const some = (f: (p: Timeline["players"][number]) => unknown) => m.players.some((p) => !!f(p));
  return {
    health: replay,
    sight: hasVision(m),
    cc: replay && some((p) => p.cc?.length),
    movement: replay && some((p) => p.height?.length || p.zipline?.length),
    lanes: !!m.zips?.length,
    skulls: true,
    camps: !!(m.camps?.length || m.heals?.length || m.crates?.length),
    powerups: !!m.powerups?.some((p) => !!p.spawns?.length),
    obj_health: replay && !!m.objective_health?.length,
    rifts: !!m.rifts,
    urn: !!m.urn,
    rejuv: !!m.rejuv,
    doors: !!m.doors?.length,
  };
}

/**
 * Player's producer: the match at `t`, each field on the slowest clock its data allows (the
 * second's part once a second, the tenth's once a tenth, places and what is counted from t each
 * frame). Entities are made when first asked and kept. Empty with no timeline. Call inside a
 * component or root: the memos live as long as it does.
 */
export function fromTimeline(src: StateSource): PlayerState {
  const owner = getOwner();
  const memo = <T,>(f: () => T, equals?: (a: T, b: T) => boolean): Accessor<T> => runWithOwner(owner, () => createMemo(f, undefined, equals ? { equals } : undefined))!;
  // A field's memo is made when the field is first read, not with its entity: a memo runs
  // whenever what it reads changes, read or not, so one made for nobody would compute a place
  // every frame for a reader that only asks who is in sight (review S2).
  const field = <T,>(f: () => T, equals?: (a: T, b: T) => boolean): Accessor<T> => {
    let made: Accessor<T> | undefined;
    return () => (made ??= memo(f, equals))();
  };
  const kept = <T,>(by: Map<string, T>, key: string, make: () => T): T => {
    let v = by.get(key);
    if (!v) by.set(key, (v = make()));
    return v;
  };
  const second = memo(() => Math.floor(src.t()));
  const tenth = memo(() => Math.floor(src.t() * 10));
  const sec = memo(() => {
    const m = src.tl();
    return m && secondPart(m, second(), src.markers());
  });
  const ten = memo(() => {
    const m = src.tl();
    return m && tenthPart(m, (tenth() + 0.5) / 10);
  });
  const replay = () => src.tl()?.tier === "replay";
  const index = memo(() => new Map((src.tl()?.players ?? []).map((p, i) => [slotKey(p.team, p.slot), i])));
  const features = memo(() => {
    const m = src.tl();
    return m && featuresOf(m);
  });
  /** Without sight data nobody is ever out of sight. */
  const sighted = () => features()?.sight ?? false;

  const heroes = new Map<string, HeroState>();
  const hero = (slot: string): HeroState =>
    kept(heroes, slot, () => {
      const i = memo(() => index().get(slot) ?? -1);
      const sample = () => sec()?.heroes[i()];
      const player = () => src.tl()?.players[i()];
      const sight = memo(() => ten()?.sight[i()]);
      let deathWin: Accessor<"frac" | [number, number] | null> | undefined;
      const getDeathWin = () => {
        if (!deathWin) {
          const intRespawn = memo(() => (player()?.respawn ?? []).every(([a, b]) => Number.isInteger(a) && Number.isInteger(b)));
          deathWin = memo(() => {
            const p = player();
            if (!p) return null;
            if (!intRespawn()) return "frac" as const;
            const s = second();
            return (p.respawn ?? []).find(([d, b]) => s >= d && s < b) ?? null;
          });
        }
        return deathWin();
      };
      return {
        present: field(() => i() >= 0),
        hero: field(() => sample()?.hero_id ?? null),
        name: field(() => sample()?.name ?? null),
        alive: field(() => !!sample()?.pos),
        pos: field(() => {
          const p = player();
          return p ? positionAt(p, src.t()) : null;
        }, sameValue),
        last: field(() => sample()?.last ?? null, sameValue),
        respawn: field(() => {
          const w = getDeathWin();
          if (!w) return null;
          if (w === "frac") {
            const p = player();
            return p ? respawnAt(p, src.t()) : null;
          }
          return w[1] - src.t();
        }),
        souls: field(() => sample()?.souls ?? null),
        ult: field(() => sample()?.ult ?? null),
        health: field(() => sample()?.health ?? null),
        level: field(() => sec()?.level[i()]),
        inSight: field(() => !sighted() || sight() === undefined || sight() === true),
        lastSeen: field(() => {
          const p = player(), s = sight();
          // Without sight data there is no last sight either (`s` is null).
          if (!p || s === undefined || s === true) return null;
          const seen = seenFrom(p, src.t(), s);
          return seen && !seen.seen ? { at: seen.at, ago: seen.ago } : null;
        }, sameValue),
        cc: field(() => (replay() ? ten()?.cc[i()] : undefined), sameValue),
        height: field(() => sec()?.movement[i()]?.height),
        zipline: field(() => sec()?.movement[i()]?.zipline ?? false),
      };
    });

  /** The board's rift sites: only they hold a rift. */
  const riftSites = memo(() => new Set(src.markers().filter((mk) => mk.kind === "koth").map((mk) => mk.key)));
  let activeRift: Accessor<"none" | "frac" | "active" | "waiting"> | undefined;
  const getActiveRift = () => {
    if (!activeRift) {
      const intRifts = memo(() => (src.tl()?.rifts ?? []).every((r) => Number.isInteger(r.live_s ?? r.start_s) && Number.isInteger(r.end_s)));
      activeRift = memo(() => {
        const m = src.tl();
        if (!m?.rifts) return "none" as const;
        if (!intRifts()) return "frac" as const;
        const s = second();
        return m.rifts.some((r) => s >= (r.live_s ?? r.start_s) && s < r.end_s) ? ("active" as const) : ("waiting" as const);
      });
    }
    return activeRift();
  };
  const markers = new Map<string, MarkerState>();
  const marker = (key: string): MarkerState =>
    kept(markers, key, () => ({
      status: () => undefined,
      down: field(() => sec()?.down.has(key) ?? false),
      site: field(() => sec()?.sites.get(key)),
      shopClosed: field(() => sec()?.shops.has(key) ?? false),
      camp: field(() => sec()?.camps.get(key), sameValue),
      powerup: field(() => sec()?.powerups.get(key), sameValue),
      health: field(() => sec()?.health?.get(key), sameValue),
      rift: field(() => {
        const m = src.tl();
        if (!m?.rifts || !riftSites().has(key)) return undefined;
        const state = getActiveRift();
        if (state === "none") return undefined;
        return riftAt(m, key, state === "waiting" ? second() : src.t(), src.markers());
      }, sameValue),
    }));

  const lanes = new Map<string, LaneState>();
  const lane = (key: string): LaneState =>
    kept(lanes, key, () => {
      const edges = field(() => sec()?.lanes.get(key), sameValue);
      return { edges, split: field(() => (edges() ? (edges()!.amber + edges()!.sapphire) / 2 : undefined)) };
    });

  let nearDeath: Accessor<boolean> | undefined;
  const getNearDeath = () => {
    nearDeath ??= memo(() => {
      const m = src.tl();
      if (!m) return false;
      const s = second();
      return m.players.some((p) => p.deaths.some((d) => !Number.isInteger(d) || (s + 1 >= d && s - d < SKULL_S)));
    });
    return nearDeath();
  };

  const facts: SceneFacts = {
    urn: field(() => {
      const m = src.tl();
      return m && urnOf(m, src.t(), src.markers());
    }, sameValue),
    rejuv: field(() => sec()?.rejuv, sameValue),
    bossCamp: field(() => sec()?.bossCamp, sameValue),
    deaths: field(() => {
      const m = src.tl();
      if (!m || !getNearDeath()) return [];
      const by = index();
      return skullsAt(m.players, src.t(), null).map((s) => ({ ...s, seen: deathSeen(m.players[by.get(s.slot)!]!, s.t) }));
    }, sameValue),
    doors: field(() => ten()?.doors ?? [], sameValue),
  };

  return { hero, marker, lane, scene: () => facts, has: (f) => features()?.[f] ?? false, second: sec, tenth: ten };
}

/** The urn at t with its sites by the board's marker keys (`undefined`: no urn data). */
export function urnOf(m: Timeline, t: number, markers: FrameMarkers): UrnNow | undefined {
  const u = urnAt(m, t);
  const site = (k: string | null | undefined) => (k ? (markerKey(k, markers) ?? null) : null);
  return u ? { ...u, delivery: site(u.delivery), next: u.next ? { t: u.next.t, key: site(u.next.key) ?? u.next.key } : null } : undefined;
}
