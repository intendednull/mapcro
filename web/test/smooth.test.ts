import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Browser reactive build so Solid's createComputed, batch and onCleanup track in Node.
vi.mock("solid-js", async () => await import(/* @vite-ignore */ "solid-js/dist/" + "solid.js"));

import { batch, createComputed, createRoot, createSignal } from "solid-js";
import type { WorldPos } from "../src/gen/WorldPos";
import { FLIP_MS, Glide, easedNumber, smoothed } from "../src/board/smooth";

describe("remote motion glides", () => {
  it("snaps on first sight, then eases linearly to each new target", () => {
    const g = new Glide(100);
    expect(g.set({ x: 0, y: 0 }, 0)).toBe(false);
    expect(g.at(0)).toEqual({ x: 0, y: 0 });
    expect(g.set({ x: 100, y: 0 }, 1000)).toBe(true);
    expect(g.at(1000)).toEqual({ x: 0, y: 0 });
    expect(g.at(1050)).toEqual({ x: 50, y: 0 });
    expect(g.done(1050)).toBe(false);
    expect(g.at(1100)).toEqual({ x: 100, y: 0 });
    expect(g.done(1100)).toBe(true);
  });

  it("a target mid-glide starts from where it is shown, not from the last target", () => {
    const g = new Glide(100);
    g.set({ x: 0, y: 0 }, 0);
    g.set({ x: 100, y: 0 }, 0);
    g.set({ x: 100, y: 100 }, 50); // shown at (50, 0) then
    expect(g.at(50)).toEqual({ x: 50, y: 0 });
    expect(g.at(100)).toEqual({ x: 75, y: 50 });
    expect(g.at(150)).toEqual({ x: 100, y: 100 });
  });

  it("gone is gone at once, and a return snaps instead of gliding from the old place", () => {
    const g = new Glide(100);
    g.set({ x: 0, y: 0 }, 0);
    g.set({ x: 100, y: 0 }, 0);
    expect(g.set(undefined, 20)).toBe(false);
    expect(g.at(20)).toBeUndefined();
    expect(g.set({ x: 500, y: 500 }, 30)).toBe(false);
    expect(g.at(30)).toEqual({ x: 500, y: 500 });
  });

  it("the same target again is no motion", () => {
    const g = new Glide(100);
    g.set({ x: 3, y: 4 }, 0);
    expect(g.set({ x: 3, y: 4 }, 10)).toBe(false);
    expect(g.at(10)).toEqual({ x: 3, y: 4 });
  });
});

describe("shared rAF scheduler (smoothed & easedNumber)", () => {
  let now = 0;
  let nextHandle = 1;
  let pending = new Map<number, FrameRequestCallback>();
  let cancelled: number[] = [];
  const origRaf = globalThis.requestAnimationFrame;
  const origCancel = globalThis.cancelAnimationFrame;

  const stepFrame = (dt: number) => {
    now += dt;
    const entries = [...pending.entries()];
    pending.clear();
    for (const [, cb] of entries) cb(now);
  };

  beforeEach(() => {
    now = 1000;
    nextHandle = 1;
    pending = new Map();
    cancelled = [];
    vi.spyOn(performance, "now").mockImplementation(() => now);
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      const id = nextHandle++;
      pending.set(id, cb);
      return id;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = ((id: number) => {
      cancelled.push(id);
      pending.delete(id);
    }) as typeof cancelAnimationFrame;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancel;
  });

  it("shares a single rAF handle across simultaneous smoothed and easedNumber instances and batches updates", () => {
    const [targetPos, setTargetPos] = createSignal<WorldPos | undefined>({ x: 0, y: 0 });
    const [targetNum, setTargetNum] = createSignal<number | null>(100);
    let combinedRuns = 0;

    const dispose = createRoot((d) => {
      const pos = smoothed(targetPos, 100);
      const num = easedNumber(targetNum, 100);
      createComputed(() => {
        pos();
        num();
        combinedRuns++;
      });
      return d;
    });

    expect(pending.size).toBe(0);
    const runsBeforeMove = combinedRuns;

    setTargetPos({ x: 100, y: 0 });
    setTargetNum(200);
    // Both active animations share exactly one scheduled rAF handle.
    expect(pending.size).toBe(1);

    const runsBeforeTick = combinedRuns;
    stepFrame(50);
    // Both signals updated inside one Solid batch(): downstream reader ran once for the frame.
    expect(combinedRuns - runsBeforeTick).toBe(1);
    expect(pending.size).toBe(1);

    stepFrame(60);
    // Both reached their targets at +110 ms: no further rAF scheduled.
    expect(pending.size).toBe(0);
    expect(combinedRuns).toBeGreaterThan(runsBeforeMove);
    dispose();
  });

  it("never orphans a duplicate rAF handle when batch() synchronously triggers a re-entrant scheduleStep", () => {
    const [upstream, setUpstream] = createSignal<WorldPos | undefined>({ x: 0, y: 0 });
    const [scene, setScene] = createSignal<string | undefined>("s1");
    const [chainedNum, setChainedNum] = createSignal<number | null>(10);

    const dispose = createRoot((d) => {
      const remoteAt = smoothed(upstream, 100);
      // Downstream smoothed + easedNumber driven synchronously when remoteAt ticks inside flushShared's batch().
      const flipped = smoothed(() => remoteAt() ?? { x: 0, y: 0 }, FLIP_MS, scene);
      createComputed(() => {
        const p = remoteAt();
        if (p && p.x > 0) {
          setScene("s2");
          setChainedNum(50 + p.x);
        }
      });
      const num = easedNumber(chainedNum, 200);
      return () => {
        void flipped();
        void num();
        d();
      };
    });

    expect(pending.size).toBe(0);
    setUpstream({ x: 100, y: 0 });
    expect(pending.size).toBe(1);
    expect(nextHandle).toBe(2);

    // First frame tick updates remoteAt(50, 0) inside batch(), synchronously firing createComputed
    // which updates chainedNum, calling scheduleStep() re-entrantly while sharedRaf === 0 before
    // flushShared() finishes. Only ONE handle (#2) may be scheduled for frame 2.
    stepFrame(50);
    expect(pending.size).toBe(1);
    expect(nextHandle).toBe(3);

    // Disposing the root must cancel the single active rAF handle with zero orphaned callbacks left.
    dispose();
    expect(pending.size).toBe(0);
    expect(cancelled).toEqual([2]);
  });

  it("cancels sharedRaf only when the last active animation stops or cleans up", () => {
    const [a, setA] = createSignal<WorldPos | undefined>({ x: 0, y: 0 });
    const [b, setB] = createSignal<number | null>(0);

    const disposeA = createRoot((d) => {
      smoothed(a, 100);
      return d;
    });
    const disposeB = createRoot((d) => {
      easedNumber(b, 200);
      return d;
    });

    setA({ x: 50, y: 0 });
    setB(100);
    expect(pending.size).toBe(1);

    // Disposing A leaves B active, so the shared rAF remains scheduled.
    disposeA();
    expect(pending.size).toBe(1);

    // Disposing B empties the active set and cancels the shared rAF immediately.
    disposeB();
    expect(pending.size).toBe(0);
    expect(cancelled).toHaveLength(1);
  });

  it("scene-flip smoothed glides only across defined scene keys and snaps across undefined", () => {
    const [pos, setPos] = createSignal<WorldPos | undefined>({ x: 10, y: 20 });
    const [scene, setScene] = createSignal<string | undefined>("s1");
    let shown!: () => WorldPos | undefined;

    const dispose = createRoot((d) => {
      shown = smoothed(pos, FLIP_MS, scene);
      return d;
    });

    // Moving within the same scene snaps with zero rAF scheduled.
    setPos({ x: 30, y: 40 });
    expect(shown()).toEqual({ x: 30, y: 40 });
    expect(pending.size).toBe(0);

    // Entering Player (scene -> undefined) and leaving Player (undefined -> scene) snap with zero rAF.
    batch(() => {
      setScene(undefined);
      setPos({ x: 200, y: 300 });
    });
    expect(shown()).toEqual({ x: 200, y: 300 });
    expect(pending.size).toBe(0);

    batch(() => {
      setScene("s1");
      setPos({ x: 30, y: 40 });
    });
    expect(shown()).toEqual({ x: 30, y: 40 });
    expect(pending.size).toBe(0);

    // Flipping between two defined scenes ("s1" -> "s2") glides over FLIP_MS.
    batch(() => {
      setScene("s2");
      setPos({ x: 130, y: 40 });
    });
    expect(pending.size).toBe(1);
    stepFrame(FLIP_MS / 2);
    expect(shown()!.x).toBeCloseTo(80, 5);
    stepFrame(FLIP_MS);
    expect(shown()).toEqual({ x: 130, y: 40 });
    expect(pending.size).toBe(0);

    dispose();
  });
});
