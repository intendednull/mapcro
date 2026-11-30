// The view-state store (spec §8 "Follow mode"): one value per key of the registry
// (crates/engine/src/view_state.rs, generated into gen/viewState.ts), with what following does
// to it read from the key's row, not written per feature. A key has your own value and, while
// you follow, maybe the presenter's; `get` is what the screen shows.
//
// A store holds one room's keys (view_state.rs `Room`): the open board's (host.ts), or the
// session's own, which outlives the board mounted for a tab (session/follow.ts). It holds the
// keys it is given first values for.
//
// To add view state: add a row to the registry, run `just ts`, give it a first value where the
// store is made (host.ts), and read and write it with `get` and `set`. Presence, the follower's
// mirror, the restore on stopping, stopping the follow on your own change, and the tests
// (test/view-state.test.ts) come from the row.

import { type Accessor, type Setter, batch, createSignal, untrack } from "solid-js";
import type { BuildPopover } from "../gen/BuildPopover";
import type { DeathRef } from "../gen/DeathRef";
import type { HeroPanel } from "../gen/HeroPanel";
import type { PanelPlace } from "../gen/PanelPlace";
import type { Playback } from "../gen/Playback";
import type { PlayerVision } from "../gen/PlayerVision";
import type { Presence } from "../gen/Presence";
import type { RecordId } from "../gen/RecordId";
import type { SearchNames } from "../gen/SearchNames";
import type { SlotRef } from "../gen/SlotRef";
import type { Team } from "../gen/Team";
import { VIEW_STATE, type ViewKey } from "../gen/viewState";
import { type Death, type HeroPanelOpen, type Place, deathFromWire, deathKey, deathToWire, heroPanelsFromWire, heroPanelsToWire, placeFromWire, placeToWire, slotFromWire, slotToWire } from "./layers";

type Rows = typeof VIEW_STATE;
type Row = Rows[ViewKey];
type RoomName = Row["room"];
/** The keys one room's presence carries (view_state.rs `Room`). */
export type KeyOf<R extends RoomName> = { [K in ViewKey]: Rows[K] extends { room: R } ? K : never }[ViewKey];
/** A board's keys: the map layers, Vision, the panels, the events filters. */
export type BoardKey = KeyOf<"board">;
/** A session's own: the open tab (sessions.md §6.2). */
export type SessionKey = KeyOf<"session">;
const keysOf = <R extends RoomName>(room: R) => (Object.keys(VIEW_STATE) as ViewKey[]).filter((k) => VIEW_STATE[k].room === room) as KeyOf<R>[];
/** The board's keys, in the registry's order. */
export const VIEW_KEYS = keysOf("board");
export const SESSION_KEYS = keysOf("session");

/** What a key holds, by its kind (view_state.rs `Kind`). */
type KindValue<R> = R extends { kind: "bool" }
  ? boolean
  : R extends { kind: "choice"; options: readonly (infer O)[] }
    ? O
    : R extends { kind: "slot" }
      ? string | undefined
      : R extends { kind: "death" }
        ? Death | undefined
        : R extends { kind: "deaths" }
          ? Death[]
          : R extends { kind: "text" }
            ? string
            : R extends { kind: "place" }
              ? Place | undefined
              : R extends { kind: "heroes" }
                ? HeroPanelOpen[]
                : R extends { kind: "id" }
                  ? string | undefined
                  : never;
export type ValueOf<K extends ViewKey> = KindValue<Rows[K]>;
/** A store's values: a board's keys unless said (`Values<SessionKey>`). */
export type Values<K extends ViewKey = BoardKey> = { [P in K]: ValueOf<P> };

/** Resolve a dotted path `P` inside object type `T` (unwrapping optional/nullable intermediates).
 * Evaluates to `never` if any segment doesn't exist on `T`. */
type FieldAt<T, P extends string> = P extends `${infer Head}.${infer Rest}`
  ? Head extends keyof NonNullable<T>
    ? FieldAt<NonNullable<T>[Head], Rest>
    : never
  : P extends keyof NonNullable<T>
    ? NonNullable<T>[P]
    : never;

type ExpectedWireType<R> = R extends { mask: number }
  ? number
  : R extends { kind: "bool" }
    ? boolean
    : R extends { kind: "choice"; omit: true; wires: readonly (infer W)[] }
      ? Exclude<W, null>
      : R extends { kind: "choice"; omit: false; wires: readonly (infer W)[] }
        ? W
        : R extends { kind: "slot" }
          ? SlotRef
          : R extends { kind: "death" | "deaths" }
            ? DeathRef
            : R extends { kind: "text" }
              ? string
              : R extends { kind: "place" }
                ? PanelPlace
                : R extends { kind: "heroes" }
                  ? Array<HeroPanel>
                  : R extends { kind: "id" }
                    ? RecordId | null
                    : never;

/** Compile-time check (TD-34): every shared `VIEW_STATE` field path exists on generated `Presence`
 * (and nested `Playback` / `PlayerVision`) with a matching wire type. A renamed or mismatched
 * presence field fails `tsc --noEmit` directly here. */
type AssertRegistryMatchesPresence = {
  [K in ViewKey as Rows[K]["field"] extends string ? K : never]: [FieldAt<Presence, Exclude<Rows[K]["field"], null>>] extends [never]
    ? ["MISSING_PRESENCE_FIELD", Exclude<Rows[K]["field"], null>]
    : ExpectedWireType<Rows[K]> extends Exclude<FieldAt<Presence, Exclude<Rows[K]["field"], null>>, undefined>
      ? true
      : ["MISMATCHED_PRESENCE_TYPE", Exclude<Rows[K]["field"], null>, ExpectedWireType<Rows[K]>, FieldAt<Presence, Exclude<Rows[K]["field"], null>>];
};
type _AssertAllTrue<T extends Record<string, true>> = T;
export type _PresenceWireCheck = _AssertAllTrue<AssertRegistryMatchesPresence>;

type RegistryField = Exclude<Row["field"], null>;
type HeadOf<F> = F extends `${infer Head}.${string}` ? Head : Exclude<F, null>;
type TopField<K extends ViewKey> = HeadOf<Rows[K]["field"]>;
type PlaybackKey = {
  [K in ViewKey]: Rows[K]["field"] extends `playback.${infer Leaf}` ? (Leaf extends `${infer Sub}.${string}` ? Sub : Leaf) : never;
}[ViewKey];

/** The slice of generated `Playback` owned by the view-state registry. */
export type PlaybackWire = Pick<Playback, PlaybackKey>;
/** Typed presence wire payload produced by a board view-state store. */
export type BoardWire = {
  layers?: NonNullable<Presence["layers"]>;
  playback?: PlaybackWire;
};
/** Typed presence wire payload produced by a session view-state store. */
export type SessionWire = {
  tab?: Presence["tab"];
};
/** Typed presence wire payload produced by `wire()` for a store's room keys. */
export type Wire<K extends ViewKey = BoardKey> = K extends SessionKey ? SessionWire : BoardWire;
/** Filtered wire payload when `wire(under)` requests one top-level section. */
export type WireSection<K extends ViewKey, U extends TopField<K>> = Pick<Wire<K>, Extract<U, keyof Wire<K>>>;
/** Inbound presence read by `mirror()`: accepts typed `Presence` slices as well as
 * untrusted/older/newer client frames whose unknown fields are ignored. */
export type WireInput =
  | (Partial<Pick<Presence, "layers" | "tab">> & { playback?: Partial<Playback> | Record<string, unknown> | null })
  | Record<string, unknown>;

const row = (k: ViewKey): Row => VIEW_STATE[k];
type Extra = { options?: readonly string[]; wires?: readonly (string | null)[]; max?: number };
const extra = (r: Row) => r as Row & Extra;

/** Whether two values of a key are the same (a death by its slot and second). */
function same(r: Row, a: unknown, b: unknown): boolean {
  if (r.kind === "death") return deathKey(a as Death | undefined) === deathKey(b as Death | undefined);
  if (r.kind === "deaths") return (a as Death[]).map(deathKey).join() === (b as Death[]).map(deathKey).join();
  // A place and the hero panels by what presence would carry for them.
  if (r.kind === "place" || r.kind === "heroes") return JSON.stringify(toWire(r, a) ?? null) === JSON.stringify(toWire(r, b) ?? null);
  return a === b;
}

/** Text as presence may carry it (wire.rs `text_ok`): no control characters, at most `max` bytes. */
export function clipText(s: string, max: number): string {
  // eslint-disable-next-line no-control-regex
  const clean = s.replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
  // By code point, so a cut never splits a surrogate pair: a lone half isn't UTF-8, the
  // server can't parse the frame and closes the socket (review 2026-11-11). A lone half the
  // input already had becomes U+FFFD, as TextEncoder would send it.
  let out = "";
  let bytes = 0;
  for (const ch of clean) {
    const c = ch.codePointAt(0)!;
    const ok = c < 0xd800 || c > 0xdfff ? ch : "\ufffd";
    const n = c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
    if (bytes + n > max) break;
    out += ok;
    bytes += n;
  }
  return out;
}

/** A presenter sent nothing for a key: an older client, or nothing at its place (no match). */
const ABSENT = Symbol("absent");

/** A value as presence carries it (`undefined`: left out). */
function toWire(r: Row, v: unknown): unknown {
  switch (r.kind) {
    case "bool":
      return r.omit && !v ? undefined : v === true;
    case "choice": {
      const x = extra(r);
      const w = x.wires![Math.max(0, x.options!.indexOf(v as string))] ?? null;
      return r.omit && w === null ? undefined : w;
    }
    case "slot":
      return slotToWire((v as string | undefined) ?? "");
    case "death":
      return deathToWire(v as Death | undefined);
    case "deaths":
      return deathToWire((v as Death[]).at(-1));
    case "text": {
      const s = clipText(v as string, extra(r).max!);
      return r.omit && !s ? undefined : s;
    }
    case "place":
      return placeToWire(v as Place | undefined);
    case "heroes": {
      const list = heroPanelsToWire(v as HeroPanelOpen[], extra(r).max!);
      return r.omit && !list.length ? undefined : list;
    }
    case "id":
      return (v as string | undefined) ?? null;
  }
}
/** A value presence carried (its parent is there: a missing value is the default). */
function fromWire(r: Row, w: unknown): unknown {
  switch (r.kind) {
    case "bool":
      return w === true;
    case "choice": {
      const x = extra(r);
      return x.options![Math.max(0, x.wires!.indexOf((w ?? null) as string | null))];
    }
    case "slot":
      return slotFromWire(w as never);
    case "death":
    case "deaths":
      return deathFromWire(w as never);
    case "text":
      return typeof w === "string" ? clipText(w, extra(r).max!) : "";
    case "place":
      return placeFromWire(w);
    case "heroes":
      // Always sent with playback (`[]` for none): left out is an older presenter's, which
      // leaves the follower's own (review 2026-11-11).
      return Array.isArray(w) ? heroPanelsFromWire(w, extra(r).max!) : ABSENT;
    case "id":
      // A record id as written (wire.rs `lenient_id`). None, or anything else, says nothing:
      // the follower stays where it is.
      return typeof w === "string" && ID.test(w) ? w : ABSENT;
  }
}
const ID = /^[0-9a-f]{32}$/;

/** A heard value of a group's key, to tell a change. */
function heardAs(r: Row, w: unknown): string {
  if (w === ABSENT) return "absent";
  return JSON.stringify(r.kind === "death" || r.kind === "deaths" ? deathKey(w as Death | undefined) : (w ?? null));
}
/** What a heard value opens: where panels sit and their order aren't part of it (a place is
 * none; the hero panels are their set of slots). */
function opensOf(r: Row, w: unknown): string {
  if (w === ABSENT) return "absent";
  if (r.kind === "place") return "";
  if (r.kind === "heroes") return (w as HeroPanelOpen[]).map((h) => h.slot).sort().join(" ");
  return heardAs(r, w);
}

function read(src: WireInput | null | undefined, r: Row): unknown {
  if (!r.field) return ABSENT;
  const parts = r.field.split(".");
  let at: unknown = src;
  for (const p of parts.slice(0, -1)) at = at != null && typeof at === "object" ? (at as Record<string, unknown>)[p] : undefined;
  if (at == null || typeof at !== "object") return ABSENT;
  const w = (at as Record<string, unknown>)[parts.at(-1)!];
  if (r.mask !== null) return typeof w === "number" ? (w & r.mask) !== 0 : r.omit ? false : ABSENT;
  return fromWire(r, w);
}

type WireBag = {
  layers?: NonNullable<Presence["layers"]>;
  playback?: PlaybackWire;
  tab?: Presence["tab"];
};

function writeBit(out: WireBag, field: "layers" | "playback.event_filters", mask: number, on: boolean, omit: boolean): void {
  if (field === "layers") {
    const n = (out.layers ?? 0) | (on ? mask : 0);
    if (n || !omit) out.layers = n;
    return;
  }
  const pb = (out.playback ??= {});
  const n = (pb.event_filters ?? 0) | (on ? mask : 0);
  if (n || !omit) pb.event_filters = n;
}

function writeValue(out: WireBag, field: Exclude<RegistryField, "layers" | "playback.event_filters">, w: unknown): void {
  if (w === undefined) return;
  if (field === "tab") {
    out.tab = w as RecordId | null;
    return;
  }
  const pb = (out.playback ??= {});
  switch (field) {
    case "playback.all_builds":
      pb.all_builds = w as boolean;
      return;
    case "playback.vision.team": {
      const vision: PlayerVision = (pb.vision ??= { team: null, last_seen: false });
      vision.team = w as Team | null;
      return;
    }
    case "playback.vision.last_seen": {
      const vision: PlayerVision = (pb.vision ??= { team: null, last_seen: false });
      vision.last_seen = w as boolean;
      return;
    }
    case "playback.skull_recap":
      pb.skull_recap = w as DeathRef;
      return;
    case "playback.event_recap":
      pb.event_recap = w as DeathRef;
      return;
    case "playback.inspect":
      pb.inspect = w as SlotRef;
      return;
    case "playback.build_popover":
      pb.build_popover = w as BuildPopover;
      return;
    case "playback.skull_place":
      pb.skull_place = w as PanelPlace;
      return;
    case "playback.hero_panels":
      pb.hero_panels = w as Array<HeroPanel>;
      return;
    case "playback.event_search":
      pb.event_search = w as string;
      return;
    case "playback.event_search_names":
      pb.event_search_names = w as SearchNames;
      return;
    default: {
      const exhaustive: never = field;
      throw new Error(`unhandled view-state field: ${String(exhaustive)}`);
    }
  }
}

export interface ViewState<K extends ViewKey = BoardKey> {
  /** What the screen shows: the presenter's while you follow one who sends it, else your own. */
  get<P extends K>(k: P): ValueOf<P>;
  /**
   * Your own choice. A `stop` key is a change to what you see: you keep everything the screen
   * shows now (a presenter's, while following) with this one change, and following stops
   * (`onStop`). A `local` key is yours until the presenter's next change to its group.
   */
  set<P extends K>(k: P, v: ValueOf<P>): void;
  /**
   * A value the app gives, not a choice of yours (the tab you were on was removed, so you are
   * on its neighbour): your own from now on, and no change to what you chose to see, so
   * following goes on.
   */
  put<P extends K>(k: P, v: ValueOf<P>): void;
  /**
   * Whether what `get` shows came from a presenter: heard while following, and still so once
   * stopping keeps it, until your own change or another match's reset (a follower with Player
   * names off doesn't see a presenter's search, spec §8).
   */
  heard(k: K): boolean;
  /** What presence carries for the shared keys, at their fields' paths: the shown values.
   * `under`: only the keys in that top-level field (`layers`, `playback`). */
  wire(): Wire<K>;
  wire<U extends TopField<K>>(under: U): WireSection<K, U>;
  /**
   * A followed presenter's presence. With no `group`: the keys outside a group (the map layers,
   * Vision), on every frame. With one: that group's keys, only when the presenter's values for
   * it changed since last heard, so a follower's own stays until then: a change to what is
   * open applies the whole group; one only to where panels sit, or their order, moves those of
   * the follower's own that are the presenter's too, and opens or closes nothing. A key whose
   * place isn't in `src` (an older client, no match) leaves the follower on its own; unknown
   * bits and choices are ignored.
   */
  mirror(src: WireInput | null | undefined, group?: string): void;
  /**
   * Following stopped. `restore` (Stop following, or the presenter left): `restore` keys show
   * your own again. `keep` (your own change stopped it): you keep what the screen shows.
   * `keep` keys stay as they are either way.
   */
  forget(how: "restore" | "keep"): void;
  /** Another match: keys that name its deaths or slots go back to their first values. */
  reset(): void;
}

export interface Options<K extends ViewKey = BoardKey> {
  /** Your own value of a key changed (to remember it); not called for a presenter's. */
  onOwn?: (k: K, v: unknown) => void;
  /** Your own change to a `stop` key: stop following (spec §8). */
  onStop?: () => void;
}

/** `first`: each key's value to start with (a default, or what this browser remembers). The
 * store holds those keys: one room's, all of them. */
export function createViewState<K extends ViewKey = BoardKey>(first: Values<K>, o: Options<K> = {}): ViewState<K> {
  type Cell = { own: Accessor<unknown>; setOwn: Setter<unknown>; theirs: Accessor<unknown>; setTheirs: Setter<unknown>; heard: Accessor<boolean>; setHeard: Setter<boolean> };
  const KEYS = (Object.keys(VIEW_STATE) as ViewKey[]).filter((k) => k in first) as K[];
  const room = KEYS[0] && row(KEYS[0]).room;
  if (!KEYS.length || KEYS.length !== (Object.keys(VIEW_STATE) as ViewKey[]).filter((k) => row(k).room === room).length || KEYS.some((k) => row(k).room !== room))
    throw new Error("a view-state store holds one room's keys, all of them");
  const cells = {} as Record<K, Cell>;
  for (const k of KEYS) {
    const equals = (a: unknown, b: unknown) => (a === ABSENT || b === ABSENT ? a === b : same(row(k), a, b));
    const [own, setOwn] = createSignal<unknown>(first[k], { equals });
    const [theirs, setTheirs] = createSignal<unknown>(ABSENT, { equals });
    // Whether `own` holds a presenter's value (a key that isn't `restore` takes it there).
    const [heard, setHeard] = createSignal(false);
    cells[k] = { own, setOwn, theirs, setTheirs, heard, setHeard };
  }
  const get = (k: K) => {
    const t = cells[k].theirs();
    return t === ABSENT ? cells[k].own() : t;
  };
  const setOwn = (k: K, v: unknown) => {
    if (same(row(k), untrack(cells[k].own), v)) return;
    cells[k].setOwn(() => v);
    o.onOwn?.(k, v);
  };
  /** Each `restore` key showing a presenter's value takes it as your own (and remembers it). */
  const adopt = () =>
    KEYS.forEach((k) => {
      const t = untrack(cells[k].theirs);
      if (t === ABSENT) return;
      setOwn(k, t);
      cells[k].setHeard(true);
      cells[k].setTheirs(() => ABSENT);
    });
  /** The presenter's values for each group, as last heard: what they open (a change applies
   * the group), and each key's whole value (a change to where a panel sits moves it alone). */
  let heard: Record<string, { opens: string; each: string[] }> = {};
  /** The death a `deaths` key last heard: the presenter's next change closes it. */
  let lastDeath: Partial<Record<K, Death | undefined>> = {};
  const apply = (k: K, w: unknown) => {
    const r = row(k);
    if (r.unfollow === "restore") return cells[k].setTheirs(() => w);
    if (w === ABSENT) return;
    cells[k].setHeard(true);
    if (r.kind !== "deaths") return cells[k].setOwn(() => w);
    // The presenter's last one closes as theirs does (or another opens); your own stay.
    const now = w as Death | undefined;
    const was = lastDeath[k];
    let list = untrack(cells[k].own) as Death[];
    if (was && deathKey(was) !== deathKey(now)) list = list.filter((d) => deathKey(d) !== deathKey(was));
    if (now && !list.some((d) => deathKey(d) === deathKey(now))) list = [...list, now];
    lastDeath[k] = now;
    cells[k].setOwn(() => list);
  };
  /**
   * The presenter only moved panels or brought one to the front: the follower's own panels that
   * are also the presenter's take its places and order; nothing opens or closes (lead
   * 2026-11-11: a drag, at pointer rate, mustn't undo the follower's own panels).
   */
  const arrange = (k: K, w: unknown) => {
    const r = row(k);
    if (w === ABSENT || r.kind !== "heroes") return apply(k, w);
    const theirs = w as HeroPanelOpen[];
    const own = untrack(cells[k].own) as HeroPanelOpen[];
    const both = theirs.filter((t) => own.some((o) => o.slot === t.slot));
    let i = 0;
    cells[k].setOwn(() => own.map((o) => (both.some((t) => t.slot === o.slot) ? both[i++]! : o)));
  };
  const shared = (group: string | undefined) => KEYS.filter((k) => row(k).sync === "shared" && (row(k).group ?? undefined) === group);
  return {
    get: get as ViewState<K>["get"],
    heard: (k) => cells[k].theirs() !== ABSENT || cells[k].heard(),
    set: (k, v) =>
      batch(() => {
        const stop = row(k).override === "stop";
        if (stop) adopt();
        setOwn(k, v);
        cells[k].setHeard(false);
        if (stop) o.onStop?.();
      }),
    put: (k, v) =>
      batch(() => {
        setOwn(k, v);
        cells[k].setHeard(false);
      }),
    wire: ((under?: TopField<K>) => {
      const out: WireBag = {};
      for (const k of KEYS) {
        const r = row(k);
        if (r.sync !== "shared" || !r.field || (under !== undefined && r.field.split(".")[0] !== under)) continue;
        if (r.mask !== null) {
          writeBit(out, r.field as "layers" | "playback.event_filters", r.mask, Boolean(get(k)), r.omit);
          continue;
        }
        writeValue(out, r.field as Exclude<RegistryField, "layers" | "playback.event_filters">, toWire(r, get(k)));
      }
      return out as Wire<K>;
    }) as ViewState<K>["wire"],
    mirror: (src, group) => {
      // Read where the caller tracks (presence is a store: an effect mirroring it re-runs on
      // what it read); apply untracked.
      const keys = shared(group);
      const heardNow = keys.map((k) => read(src, row(k)));
      untrack(() =>
        batch(() => {
          if (group === undefined) return keys.forEach((k, i) => apply(k, heardNow[i]));
          const each = heardNow.map((w, i) => heardAs(row(keys[i]!), w));
          const opens = JSON.stringify(heardNow.map((w, i) => opensOf(row(keys[i]!), w)));
          const was = heard[group];
          heard[group] = { opens, each };
          // What is open changed: the group applies whole (spec §8).
          if (was?.opens !== opens) return keys.forEach((k, i) => apply(k, heardNow[i]));
          // Only where panels sit or their order: those keys alone.
          keys.forEach((k, i) => {
            if (each[i] !== was.each[i]) arrange(k, heardNow[i]);
          });
        }),
      );
    },
    forget: (how) =>
      batch(() => {
        heard = {};
        lastDeath = {};
        if (how === "keep") adopt();
        else KEYS.forEach((k) => cells[k].setTheirs(() => ABSENT));
      }),
    reset: () =>
      batch(() => {
        // Only what goes back to its first value is heard afresh: a group with no such key
        // (the events filters and search) keeps the follower's own until the presenter's next
        // change to it (review 2026-11-11).
        for (const k of KEYS) {
          const r = row(k);
          if (!r.reset) continue;
          if (r.group !== null) delete heard[r.group];
          delete lastDeath[k];
          setOwn(k, first[k]);
          cells[k].setHeard(false);
        }
      }),
  };
}
