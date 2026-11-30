// Panels a person moves on the board pane (#35, #37; player/panelPlace.ts): a place relative to
// the pane, read back on a pane of another size, clamped into it and off its controls; and the
// hero panels and the recap's place as presence carries them, within what the server takes.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { initSync, presenceFrameOk } from "../src/wasm/mapcro_wasm.js";
import { VIEW_STATE } from "../src/gen/viewState";
import { PLACE_SCALE, type HeroPanelOpen, heroPanelsFromWire, heroPanelsToWire, placeFromWire, placeToWire } from "../src/player/layers";
import { BESIDE_GAP, PANE_CONTROL_SELECTOR, type Pane, beside, cascade, clampSpot, opening, paneControls, paneOf, placeOf, spotOf } from "../src/player/panelPlace";
import { createViewState, type Values, VIEW_KEYS } from "../src/player/viewstate";

initSync({ module: readFileSync(join(resolve(__dirname, "../.."), "web/src/wasm/mapcro_wasm_bg.wasm")) });

const pane = (w: number, h: number, top = 0, bottom = 0): Pane => ({ w, h, top, bottom });
const MAX = VIEW_STATE["heroes.panels"].max;

describe("a panel's place in the pane", () => {
  it("is measured from the nearer edge on each axis, and reads back where it was", () => {
    const p = pane(800, 600);
    expect(placeOf({ left: 40, top: 60 }, 200, 100, p)).toEqual({ x: 500, y: 1000, right: false, bottom: false });
    // Right of centre and below it: from the right and bottom edges, to the panel's own.
    expect(placeOf({ left: 560, top: 440 }, 200, 100, p)).toEqual({ x: 500, y: 1000, right: true, bottom: true });
    // By the panel's centre, not its corner: left of centre at its corner, right of it at its centre.
    expect(placeOf({ left: 350, top: 260 }, 200, 100, p)).toMatchObject({ right: true, bottom: true });
    expect(placeOf({ left: 250, top: 240 }, 200, 100, p)).toMatchObject({ right: false, bottom: false });
    for (const at of [{ left: 40, top: 60 }, { left: 560, top: 440 }, { left: 299, top: 251 }, { left: 301, top: 249 }]) {
      // To a tenth of a pixel on this pane (a place is in ten-thousandths of it).
      const back = spotOf(placeOf(at, 200, 100, p), 200, 100, p);
      expect(Math.abs(back.left - at.left) + Math.abs(back.top - at.top)).toBeLessThan(0.1);
    }
  });
  it("keeps the layout on a pane of another size: the same share of it from the same edge", () => {
    const big = pane(1000, 1000);
    const small = pane(500, 400);
    // A panel near the right edge stays that near it, as a share of the width, whatever its size there.
    const right = placeOf({ left: 700, top: 100 }, 250, 300, big);
    expect(right).toMatchObject({ right: true, bottom: false });
    expect(spotOf(right, 250, 300, small)).toEqual({ left: 500 - 25 - 250, top: 40 });
    // One at the bottom left keeps its gap to the bottom.
    const low = placeOf({ left: 20, top: 650 }, 250, 300, big);
    expect(spotOf(low, 200, 200, small)).toEqual({ left: 10, top: 400 - 20 - 200 });
  });
  it("is clamped into the pane and off its controls' bands, on every screen", () => {
    const p = pane(500, 400, 36, 30);
    // Off every side.
    expect(clampSpot({ left: -50, top: -50 }, 200, 100, p)).toEqual({ left: 0, top: 36 });
    expect(clampSpot({ left: 900, top: 900 }, 200, 100, p)).toEqual({ left: 300, top: 400 - 30 - 100 });
    // Too tall for the room between the bands: at its top (its height is capped to the room).
    expect(clampSpot({ left: 10, top: 200 }, 200, 390, p)).toEqual({ left: 10, top: 36 });
    // A place from a bigger screen lands inside a small one.
    const far = placeOf({ left: 1500, top: 1500 }, 250, 300, pane(1800, 1800));
    const at = spotOf(far, 250, 300, p);
    expect(at.left).toBeGreaterThanOrEqual(0);
    expect(at.left + 250).toBeLessThanOrEqual(500);
    expect(at.top).toBeGreaterThanOrEqual(36);
    expect(at.top + 300).toBeLessThanOrEqual(400 - 30);
  });
  it("in a board area wider than the map (#40): beside the map stays beside it, the same share of the area from the same edges", () => {
    // A desktop's area round a 620 px map, its controls a band at the bottom; a follower's smaller one.
    const area = pane(1100, 620, 0, 40);
    const theirs = pane(900, 540, 0, 40);
    // Left of the map (it spans 240..860), half way down: from the left and the top.
    const left = placeOf({ left: 20, top: 250 }, 200, 100, area);
    expect(left).toEqual({ x: Math.round((20 / 1100) * PLACE_SCALE), y: Math.round((250 / 620) * PLACE_SCALE), right: false, bottom: false });
    expect(spotOf(left, 200, 100, theirs)).toEqual({ left: (left.x / PLACE_SCALE) * 900, top: (left.y / PLACE_SCALE) * 540 });
    // Right of the map, low: from the right and the bottom, clear of the controls' band on both.
    const right = placeOf({ left: 1100 - 200 - 10, top: 620 - 40 - 100 }, 200, 100, area);
    expect(right).toMatchObject({ right: true, bottom: true });
    const there = spotOf(right, 200, 100, theirs);
    expect(there.left + 200).toBeCloseTo(900 - (right.x / PLACE_SCALE) * 900, 6);
    expect(there.top + 100).toBeLessThanOrEqual(540 - 40);
    // Clamped to the area's edges, not the map's: hard left is the area's 0, hard right its width.
    expect(clampSpot({ left: -500, top: -500 }, 200, 100, area)).toEqual({ left: 0, top: 0 });
    expect(clampSpot({ left: 5000, top: 5000 }, 200, 100, area)).toEqual({ left: 900, top: 620 - 40 - 100 });
  });
  it("opens a step down and right of the last, below the controls, starting over after eight", () => {
    const p = pane(1000, 1000, 50, 0);
    const spots = [0, 1, 7, 8].map((n) => spotOf(cascade(n, p), 0, 0, p));
    expect(spots).toEqual([{ left: 12, top: 50 }, { left: 36, top: 74 }, { left: 180, top: 218 }, { left: 12, top: 50 }]);
  });
});

describe("where a hero panel opens", () => {
  const p = pane(1000, 1000, 50, 0);
  it("never exactly over an open one: the first step none still sits on", () => {
    // Open A, open B, close A, open C: C takes A's step, not B's.
    expect(opening([], p)).toEqual(cascade(0, p));
    expect(opening([cascade(0, p)], p)).toEqual(cascade(1, p));
    expect(opening([cascade(1, p)], p)).toEqual(cascade(0, p));
    // A moved one frees its step.
    expect(opening([{ x: 5000, y: 5000, right: false, bottom: false }, cascade(0, p)], p)).toEqual(cascade(1, p));
    // Every step taken: the next after the open ones.
    const all = [...Array(8).keys()].map((k) => cascade(k, p));
    expect(opening([...all, undefined], p)).toEqual(cascade(9, p));
  });
});

describe("a hero panel opened from its token (#48)", () => {
  // A desktop's board area, the controls a band at its top and bottom; a 256 × 300 panel.
  const p = pane(1200, 800, 40, 30);
  const tok = (x: number, y: number, r = 14) => ({ left: x - r, top: y - r, right: x + r, bottom: y + r });
  const covers = (at: { left: number; top: number }, t: ReturnType<typeof tok>) =>
    at.left < t.right && at.left + 256 > t.left && at.top < t.bottom && at.top + 300 > t.top;
  it("opens to the token's right, its middle level with the token's", () => {
    const t = tok(400, 400);
    expect(beside(t, 256, 300, p)).toEqual({ left: 414 + BESIDE_GAP, top: 250 });
  });
  it("opens to the token's left when it doesn't fit to its right", () => {
    const t = tok(1100, 400);
    expect(beside(t, 256, 300, p)).toEqual({ left: 1086 - BESIDE_GAP - 256, top: 250 });
    expect(covers(beside(t, 256, 300, p), t)).toBe(false);
  });
  it("is clamped into the area and clear of its controls, still off the token", () => {
    // By the top: below the controls' band. By the bottom: above the bottom band.
    const high = tok(300, 30);
    expect(beside(high, 256, 300, p)).toEqual({ left: 314 + BESIDE_GAP, top: 40 });
    const low = tok(300, 790);
    expect(beside(low, 256, 300, p)).toEqual({ left: 314 + BESIDE_GAP, top: 800 - 30 - 300 });
    // The left edge of a narrow area with the token at it: to its right still, off it.
    const edge = tok(10, 400);
    expect(beside(edge, 256, 300, pane(400, 800))).toEqual({ left: 24 + BESIDE_GAP, top: 250 });
    for (const t of [high, low, edge]) expect(covers(beside(t, 256, 300, p), t)).toBe(false);
  });
  it("is never exactly over an open one: it steps down (or up, at the bottom) off it", () => {
    const t = tok(400, 400);
    const first = beside(t, 256, 300, p);
    const second = beside(t, 256, 300, p, [first]);
    expect(second.left).toBe(first.left);
    expect(second.top).toBeGreaterThan(first.top + 12);
    const third = beside(t, 256, 300, p, [first, second]);
    expect(new Set([first.top, second.top, third.top]).size).toBe(3);
    // At the bottom band there is no room down: up instead.
    const low = tok(300, 790);
    const a = beside(low, 256, 300, p);
    expect(beside(low, 256, 300, p, [a]).top).toBeLessThan(a.top - 12);
  });
});

describe("the pane's own controls", () => {
  const rect = (left: number, top: number, width: number, height: number) => ({ getBoundingClientRect: () => ({ left, top, width, height, right: left + width, bottom: top + height }) }) as unknown as HTMLElement;
  it("take a band from the nearer edge past them, with a gap; ones off the pane or hidden take none", () => {
    const paneEl = rect(100, 50, 500, 400);
    // A row at the top (Map layers), one at the bottom (#33 moves them there), one hidden, one beside the pane.
    const got = paneOf(paneEl, [rect(104, 54, 120, 28), rect(110, 410, 200, 30), rect(300, 200, 0, 0), rect(620, 60, 40, 40)]);
    expect(got).toEqual({ w: 500, h: 400, top: 82 - 50 + 4, bottom: 450 - 410 + 4 });
    expect(paneOf(paneEl, [])).toEqual({ w: 500, h: 400, top: 0, bottom: 0 });
  });
  it("picks up [data-pane-control] alongside .map-controls > * and deduplicates shared elements (TD-37)", () => {
    const topBar = rect(110, 56, 180, 24);
    const sharedCtrl = rect(110, 412, 160, 26); // matches both .map-controls > * and [data-pane-control]
    const extraBottom = rect(300, 396, 120, 44); // only carries [data-pane-control], taller than sharedCtrl
    const offPane = rect(700, 60, 80, 30);
    const parent = {
      querySelectorAll(sel: string) {
        if (sel === PANE_CONTROL_SELECTOR) return [sharedCtrl, topBar, sharedCtrl, extraBottom, offPane];
        if (sel === "[data-pane-control]") return [sharedCtrl, extraBottom, offPane];
        if (sel === ".map-controls > *") return [topBar, sharedCtrl];
        return [];
      },
    };
    const paneEl = {
      getBoundingClientRect: () => ({ left: 100, top: 50, width: 500, height: 400, right: 600, bottom: 450 }),
      parentElement: parent,
    } as unknown as HTMLElement;

    // paneControls deduplicates an element matching both selectors.
    expect(paneControls(paneEl)).toEqual([sharedCtrl, topBar, extraBottom, offPane]);

    // Omitting explicit controls discovers both .map-controls > * and [data-pane-control].
    expect(paneOf(paneEl)).toEqual({
      w: 500,
      h: 400,
      top: 56 + 24 - 50 + 4,
      bottom: 450 - 396 + 4,
    });

    // Even when a caller passes only .map-controls > * (as Board.tsx does), [data-pane-control]
    // controls in the pane container are still cleared and deduplicated.
    expect(paneOf(paneEl, [topBar, sharedCtrl])).toEqual({
      w: 500,
      h: 400,
      top: 56 + 24 - 50 + 4,
      bottom: 450 - 396 + 4,
    });
  });
});

describe("the store's hero panels", () => {
  it("an equal list is no change: nothing remembered, nothing re-sent", () => {
    const first = Object.fromEntries(VIEW_KEYS.map((k) => [k, undefined])) as unknown as Values;
    const own: unknown[] = [];
    const s = createViewState({ ...first, "recap.event": [], "events.search": "", "heroes.panels": [] } as Values, { onOwn: (k, v) => k === "heroes.panels" || k === "recap.skull.place" ? own.push(v) : undefined });
    const list = () => [{ slot: "amber-0", at: { x: 1, y: 2, right: false, bottom: false } }];
    s.set("heroes.panels", list());
    s.set("heroes.panels", list());
    s.set("recap.skull.place", { x: 3, y: 4, right: true, bottom: false });
    s.set("recap.skull.place", { x: 3, y: 4, right: true, bottom: false });
    expect(own).toHaveLength(2);
  });
});

describe("panels as presence carries them", () => {
  it("is the scale and cap wire.rs checks", () => {
    expect(PLACE_SCALE).toBe(VIEW_STATE["recap.skull.place"].scale);
    expect(PLACE_SCALE).toBe(VIEW_STATE["heroes.panels"].scale);
    expect(MAX).toBe(12);
  });
  it("a place: whole units in the pane, the edges left out when left and top; anything else is none", () => {
    expect(placeToWire({ x: 120.4, y: 400, right: false, bottom: false })).toEqual({ x: 120, y: 400 });
    expect(placeToWire({ x: 0, y: 10_000, right: true, bottom: true })).toEqual({ x: 0, y: 10_000, right: true, bottom: true });
    expect(placeToWire({ x: 10_001, y: 0, right: false, bottom: false })).toBeUndefined();
    expect(placeFromWire({ x: 5, y: 6, bottom: true })).toEqual({ x: 5, y: 6, right: false, bottom: true });
    for (const w of [null, 3, "a", { x: -1, y: 0 }, { x: 1 }, { x: 1.5, y: 2 }, { x: 1, y: 10_001 }]) expect(placeFromWire(w)).toBeUndefined();
  });
  it("hero panels: back to front, each hero once, at most every hero's (the front ones)", () => {
    const list: HeroPanelOpen[] = [...Array(14)].map((_, i) => ({ slot: `${i % 2 ? "sapphire" : "amber"}-${i >> 1}` }));
    const wire = heroPanelsToWire([{ slot: "amber-0" }, ...list], MAX);
    expect(wire).toHaveLength(MAX);
    expect(wire.at(-1)).toEqual({ team: "Sapphire", slot: 6 });
    expect(heroPanelsToWire([{ slot: "amber-1" }, { slot: "amber-1", at: { x: 1, y: 1, right: false, bottom: false } }, { slot: "nobody" }], MAX)).toEqual([{ team: "Amber", slot: 1 }]);
    expect(heroPanelsFromWire([{ team: "Amber", slot: 2, at: { x: 1, y: 2 } }, { team: "Purple", slot: 1 }, { team: "Amber", slot: 2 }, { team: "Sapphire", slot: 16 }, 7], MAX)).toEqual([{ slot: "amber-2", at: { x: 1, y: 2, right: false, bottom: false } }]);
    expect(heroPanelsFromWire({ team: "Amber" }, MAX)).toEqual([]);
    // Slots as wire.rs bounds them (`slot < MAX_SLOT`): one past is never sent.
    expect(heroPanelsToWire([{ slot: "amber-16" }, { slot: "amber-15" }, { slot: "sapphire-99" }], MAX)).toEqual([{ team: "Amber", slot: 15 }]);
  });
  it("every hero's panel moved, and the recap moved, is a presence the server takes", () => {
    const first = Object.fromEntries(VIEW_KEYS.map((k) => [k, undefined])) as unknown as Values;
    const s = createViewState({
      ...first,
      "recap.event": [],
      "events.search": "x".repeat(VIEW_STATE["events.search"].max),
      "builds.popover": "order",
      "vision.team": "amber",
      "recap.skull": { slot: "amber-1", t: 86_400 },
      "recap.skull.place": { x: 10_000, y: 10_000, right: true, bottom: true },
      "heroes.panels": ["amber", "sapphire"].flatMap((team) => [0, 1, 2, 3, 4, 5].map((n) => ({ slot: `${team}-${n}`, at: { x: 10_000, y: 10_000, right: true, bottom: true } }))),
    } as Values);
    const pbWire = s.wire("playback").playback!;
    const playback = { player: true, match_id: 999_999_999_999, t: 86_400, playing: true, speed: 16, ...pbWire };
    expect(playback.hero_panels).toHaveLength(MAX);
    const frame = (pb: object) => JSON.stringify({ t: "presence", state: { name: "n", color: 1, cursor: null, laser: [], laser_starts: [], drag: null, drag_group: [], picked: [], focus: null, following: null, ink: null, ping: null, laser_color: null, scene: null, floor: "surface", view: null, hover: null, layers: 127, playback: pb } });
    expect(presenceFrameOk(frame(playback))).toBe(true);
    // One past the cap, the same hero twice, a slot or a place past the bounds (a newer
    // client's): the presence is still taken, those entries dropped or clipped (wire.rs
    // `lenient_panels`, which its tests pin). What isn't a list is left out.
    const panels = playback.hero_panels!;
    expect(presenceFrameOk(frame({ ...playback, hero_panels: [...panels, { team: "Amber", slot: 6 }] }))).toBe(true);
    expect(presenceFrameOk(frame({ ...playback, hero_panels: [panels[0], panels[0], { team: "Amber", slot: 16 }] }))).toBe(true);
    expect(presenceFrameOk(frame({ ...playback, skull_place: { x: 10_001, y: 0 }, hero_panels: [{ team: "Amber", slot: 1, at: { x: 0, y: 20_000 } }] }))).toBe(true);
    expect(presenceFrameOk(frame({ ...playback, hero_panels: 3 }))).toBe(true);
  });
});
