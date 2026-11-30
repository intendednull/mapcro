// Each laser press-to-release is its own trail (operator bug, 2026-11-08): a second press while
// the first still fades starts a fresh trail, never one segment bridging the two, for you and for
// everyone who sees it: in Sandbox, from a view link, and in Player to a follower. The ping (a
// middle click) still reaches the others.

import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Page, expect, test } from "./fixtures";
import { joinNew, mapPoint, revealControls, viewLink } from "./helpers";
import { ROOT, Server, newBoardUrl } from "./server";

const ID = "130816395";
let upstream: ReturnType<typeof createServer>;
let server: Server;

test.beforeAll(async () => {
  const fixture = readFileSync(join(ROOT, `crates/server/tests/fixtures/match-${ID}-trimmed.json`));
  upstream = createServer((req, res) => {
    if (req.url?.startsWith(`/v1/matches/${ID}/metadata`)) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(fixture);
    } else {
      res.writeHead(404);
      res.end("{}");
    }
  });
  await new Promise<void>((ok) => upstream.listen(0, "127.0.0.1", ok));
  const port = (upstream.address() as { port: number }).port;
  server = new Server(undefined, { MATCH_API_BASE: `http://127.0.0.1:${port}` });
  await server.start();
});
test.afterAll(() => {
  server.stop();
  upstream.close();
});

/** Two quick gestures, one on the map's left, one on its right, precomputing the map box once so
 * there are no extra Playwright IPC round-trips between gestures (TD-92). */
async function twoGestures(p: Page) {
  const map = (await p.locator("[data-testid=map] .mm-overlay.map").boundingBox())!;
  const pt = (fx: number, fy: number) => ({ x: map.x + map.width * fx, y: map.y + map.height * fy });
  for (const pts of [
    [pt(0.3, 0.35), pt(0.36, 0.42), pt(0.42, 0.5)],
    [pt(0.6, 0.35), pt(0.65, 0.42), pt(0.7, 0.5)],
  ]) {
    await p.mouse.move(pts[0]!.x, pts[0]!.y);
    await p.mouse.down();
    for (const q of pts.slice(1)) await p.mouse.move(q.x, q.y, { steps: 2 });
    await p.mouse.up();
  }
}

interface TwoTrailObservation {
  /** True once two simultaneous trails (one wholly left, one wholly right, each with >= 1 segment)
   * were observed in the same DOM frame. */
  sawTwoSeparate: boolean;
  /** True if any single trail ever contained a segment bridging across x=500. */
  sawBridge: boolean;
}

/**
 * Synchronously watch `.mapbox` inside `p` for `who`'s laser trails so counting `<g class="laser">`
 * and reading every `<path d>` happen atomically in one turn — eliminating the race where trail 1
 * fades out between Playwright IPC calls under heavy CPU load (TD-92).
 */
async function armTwoTrailWatch(p: Page, who: string) {
  await p.evaluate((who) => {
    type State = { sawTwoSeparate: boolean; sawBridge: boolean; obs: MutationObserver; raf: number; stop: () => void };
    const w = window as unknown as { __laserWatch?: Record<string, State> };
    w.__laserWatch ??= {};
    w.__laserWatch[who]?.stop();

    const state: State = {
      sawTwoSeparate: false,
      sawBridge: false,
      obs: null as unknown as MutationObserver,
      raf: 0,
      stop: () => {
        state.obs.disconnect();
        cancelAnimationFrame(state.raf);
      },
    };
    const side = (x: number) => (x < 500 ? "left" : "right");
    const sample = () => {
      const gs = [...document.querySelectorAll(`.mapbox .laser[data-laser="${who}"]`)];
      const trails = gs.map((g) =>
        [...g.querySelectorAll("path")].map((path) => {
          const n = (path.getAttribute("d") ?? "").match(/-?[\d.]+/g)!.map(Number);
          return [n[0]!, n[2]!] as [number, number];
        }),
      );
      for (const t of trails) {
        for (const [a, b] of t) {
          if (side(a) !== side(b)) state.sawBridge = true;
        }
      }
      if (trails.length === 2 && trails.every((t) => t.length > 0)) {
        const sides = new Set(trails.map((t) => side(t[0]![0])));
        const clean = trails.every((t) => t.every(([a, b]) => side(a) === side(b)));
        if (clean && sides.size === 2) state.sawTwoSeparate = true;
      }
    };
    state.obs = new MutationObserver(sample);
    state.obs.observe(document.querySelector(".mapbox")!, { childList: true, subtree: true, attributes: true, attributeFilter: ["d"] });
    const tick = () => {
      sample();
      if (!state.sawTwoSeparate) state.raf = requestAnimationFrame(tick);
    };
    sample();
    state.raf = requestAnimationFrame(tick);
    w.__laserWatch[who] = state;
  }, who);
}

async function readTwoTrailWatch(p: Page, who: string): Promise<TwoTrailObservation> {
  return p.evaluate((who) => {
    const st = (window as unknown as { __laserWatch?: Record<string, { sawTwoSeparate: boolean; sawBridge: boolean }> }).__laserWatch?.[who];
    return st ? { sawTwoSeparate: st.sawTwoSeparate, sawBridge: st.sawBridge } : { sawTwoSeparate: false, sawBridge: false };
  }, who);
}

async function disarmTwoTrailWatch(p: Page, who: string) {
  await p.evaluate((who) => {
    const map = (window as unknown as { __laserWatch?: Record<string, { stop: () => void }> }).__laserWatch;
    map?.[who]?.stop();
    delete map?.[who];
  }, who);
}

/**
 * Draw two separate gestures on `drawer` and assert every watcher (`[page, who]`) simultaneously
 * observes two separate trails (one left, one right, never bridged). Retries once if extreme CPU
 * load stalled the two gestures past the 1.2 s laser lifetime before the second gesture landed.
 */
async function drawAndExpectTwoSeparate(drawer: Page, watchers: Array<[Page, string]>) {
  for (let attempt = 0; attempt < 2; attempt++) {
    await Promise.all(watchers.map(([p, who]) => armTwoTrailWatch(p, who)));
    await twoGestures(drawer);
    const settled = await expect
      .poll(
        async () => {
          const obs = await Promise.all(watchers.map(([p, who]) => readTwoTrailWatch(p, who)));
          if (obs.some((o) => o.sawBridge)) return "bridged";
          return obs.every((o) => o.sawTwoSeparate) ? "ok" : "waiting";
        },
        { timeout: attempt === 0 ? 2500 : 5000 },
      )
      .not.toBe("waiting")
      .then(() => true, () => false);
    const results = await Promise.all(watchers.map(([p, who]) => readTwoTrailWatch(p, who)));
    await Promise.all(watchers.map(([p, who]) => disarmTwoTrailWatch(p, who)));
    for (const r of results) expect(r.sawBridge, "no laser segment bridges two gestures").toBe(false);
    if (settled && results.every((r) => r.sawTwoSeparate)) return;
    if (attempt === 0) {
      // Wait for any stale trails to clear before retrying under load.
      await Promise.all(watchers.map(([p, who]) => expect(p.locator(`.mapbox .laser[data-laser="${who}"]`)).toHaveCount(0, { timeout: 6000 })));
    } else {
      expect(results.every((r) => r.sawTwoSeparate), `expected two separate trails on all watchers: ${JSON.stringify(results)}`).toBe(true);
    }
  }
}

test("two laser gestures are two trails, locally and for a peer and from a view link; the ping still goes", async ({ browser }) => {
  const url = await newBoardUrl(server, "Laser");
  const a = await joinNew(browser, url, "Coach");
  const b = await joinNew(browser, url, "Marrow");
  await a.keyboard.press("w");
  await expect(a.getByTestId("tool-laser")).toHaveAttribute("aria-pressed", "true");
  await drawAndExpectTwoSeparate(a, [[a, "mine"], [b, "Coach"]]);
  // Both fade on their own.
  await expect(b.locator('.mapbox .laser[data-laser="Coach"]')).toHaveCount(0, { timeout: 8000 });
  await expect(a.locator('.mapbox .laser[data-laser="mine"]')).toHaveCount(0, { timeout: 8000 });

  // A view link's laser, the same.
  const v = await joinNew(browser, await viewLink(server.url, url), "Guest");
  await v.keyboard.press("w");
  await expect(v.getByTestId("tool-laser")).toHaveAttribute("aria-pressed", "true");
  await drawAndExpectTwoSeparate(v, [[v, "mine"], [a, "Guest"]]);

  // The middle-click ping reaches the others.
  const at = await mapPoint(a, 0.5, 0.7);
  await a.mouse.click(at.x, at.y, { button: "middle" });
  await expect(b.locator('.mapbox .ping[data-ping="Coach"]')).toHaveCount(1);
});

interface FadeObservation {
  seen: boolean;
  maxOpacity: number;
  minOpacity: number;
  gone: boolean;
}

/** Watch `who`'s newest laser segment opacity in-page on every frame/mutation while fading so the
 * check never races past the 1.2 s trail lifetime into `null` under CPU load (TD-92). */
async function armFadeWatch(p: Page, who: string) {
  await p.evaluate((who) => {
    type State = { seen: boolean; maxOpacity: number; minOpacity: number; gone: boolean; obs: MutationObserver; raf: number; stop: () => void };
    const w = window as unknown as { __laserFade?: Record<string, State> };
    w.__laserFade ??= {};
    w.__laserFade[who]?.stop();

    const state: State = {
      seen: false,
      maxOpacity: 0,
      minOpacity: 1,
      gone: false,
      obs: null as unknown as MutationObserver,
      raf: 0,
      stop: () => {
        state.obs.disconnect();
        cancelAnimationFrame(state.raf);
      },
    };
    const sample = () => {
      const paths = [...document.querySelectorAll(`.mapbox .laser[data-laser="${who}"] path`)];
      const last = paths.at(-1);
      if (last) {
        const op = Number(getComputedStyle(last).opacity);
        state.seen = true;
        if (op > state.maxOpacity) state.maxOpacity = op;
        if (op < state.minOpacity) state.minOpacity = op;
      } else if (state.seen) {
        state.gone = true;
      }
    };
    state.obs = new MutationObserver(sample);
    state.obs.observe(document.querySelector(".mapbox")!, { childList: true, subtree: true, attributes: true, attributeFilter: ["style"] });
    const tick = () => {
      sample();
      if (!state.gone) state.raf = requestAnimationFrame(tick);
    };
    sample();
    state.raf = requestAnimationFrame(tick);
    w.__laserFade[who] = state;
  }, who);
}

async function readFadeWatch(p: Page, who: string): Promise<FadeObservation> {
  return p.evaluate((who) => {
    const st = (window as unknown as { __laserFade?: Record<string, { seen: boolean; maxOpacity: number; minOpacity: number; gone: boolean }> }).__laserFade?.[who];
    return st ? { seen: st.seen, maxOpacity: st.maxOpacity, minOpacity: st.minOpacity, gone: st.gone } : { seen: false, maxOpacity: 0, minOpacity: 1, gone: false };
  }, who);
}

async function disarmFadeWatch(p: Page, who: string) {
  await p.evaluate((who) => {
    const map = (window as unknown as { __laserFade?: Record<string, { stop: () => void }> }).__laserFade;
    map?.[who]?.stop();
    delete map?.[who];
  }, who);
}

// #42: the tail fades on the clock, every point by its own age: holding the pointer still mid-draw,
// the trail keeps fading for you and for a peer (it used to sit solid until points were dropped).
test("a laser held still mid-draw keeps fading, for you and for a peer", async ({ browser }) => {
  const url = await newBoardUrl(server, "Laser fade");
  const a = await joinNew(browser, url, "Coach");
  const b = await joinNew(browser, url, "Marrow");
  await a.keyboard.press("w");
  await expect(a.getByTestId("tool-laser")).toHaveAttribute("aria-pressed", "true");
  const from = await mapPoint(a, 0.3, 0.4);
  const to = await mapPoint(a, 0.6, 0.5);
  await Promise.all([armFadeWatch(a, "mine"), armFadeWatch(b, "Coach")]);
  await a.mouse.move(from.x, from.y);
  await a.mouse.down();
  await a.mouse.move(to.x, to.y, { steps: 4 });
  // Held: no more moves. The newest segment, solid as drawn, fades smoothly down and vanishes while still held.
  try {
    await expect
      .poll(
        async () => {
          const [ra, rb] = await Promise.all([readFadeWatch(a, "mine"), readFadeWatch(b, "Coach")]);
          return ra.seen && ra.gone && rb.seen && rb.gone;
        },
        { timeout: 10_000 },
      )
      .toBe(true);
    const [ra, rb] = await Promise.all([readFadeWatch(a, "mine"), readFadeWatch(b, "Coach")]);
    expect(ra.maxOpacity, "local trail started bright").toBeGreaterThan(0.7);
    expect(ra.minOpacity, "local trail faded below 0.6 before vanishing").toBeLessThan(0.6);
    expect(rb.maxOpacity, "peer trail started bright").toBeGreaterThan(0.7);
    expect(rb.minOpacity, "peer trail faded below 0.6 before vanishing").toBeLessThan(0.6);
    await expect(a.locator('.mapbox .laser[data-laser="mine"]')).toHaveCount(0);
    await expect(b.locator('.mapbox .laser[data-laser="Coach"]')).toHaveCount(0);
  } finally {
    await a.mouse.up();
    await Promise.all([disarmFadeWatch(a, "mine"), disarmFadeWatch(b, "Coach")]);
  }
});

test("in Player, a follower sees two laser gestures as two trails", async ({ browser }) => {
  const url = await newBoardUrl(server, "Laser Player");
  const a = await joinNew(browser, url, "Coach");
  await a.getByTestId("mode-player").click();
  await revealControls(a, "match-id");
  await a.getByTestId("match-id").fill(ID);
  await a.getByTestId("match-load").click();
  await expect(a.getByTestId("match-tier")).toHaveText("API summary");
  const b = await joinNew(browser, url, "Marrow");
  await b.getByTestId("follow-Coach").click();
  await expect(b.getByTestId("follow-chip")).toContainText("Following Coach");
  await expect(b.getByTestId("player")).toHaveAttribute("data-state", "match");

  // By its key: the match source's panel, still open after Load, lies over the toolbar's left end.
  await a.keyboard.press("w");
  await expect(a.getByTestId("tool-laser")).toHaveAttribute("aria-pressed", "true");
  await drawAndExpectTwoSeparate(a, [[a, "mine"], [b, "Coach"]]);
  await b.screenshot({ path: "shots/laser-two-gestures-follower.png" });
});

/**
 * How the trail's segments paint the pixels of its box, in view units: a segment's painted shape
 * is its stroke, cut by its clip polygon, as the DOM declares them. A pixel painted twice has
 * twice the alpha there, which is the seam (#46).
 */
async function paintedTwice(p: Page) {
  return p.evaluate(() => {
    const g = document.querySelector('.mapbox .laser[data-laser="mine"]')!;
    const shapes = [...g.querySelectorAll("path")].map((el) => {
      const clip = /url\(#(.+)\)/.exec(el.getAttribute("clip-path") ?? "")?.[1];
      return {
        d: el.getAttribute("d") ?? "",
        w: parseFloat(getComputedStyle(el).strokeWidth),
        clip: clip ? (document.getElementById(clip)?.querySelector("polygon")?.getAttribute("points") ?? "") : "",
      };
    });
    const at = (d: string) => (d.match(/-?[\d.]+/g) ?? []).map(Number);
    const ends = shapes.map((s) => at(s.d));
    const xs = ends.flatMap((n) => [n[0]!, n[2]!]);
    const ys = ends.flatMap((n) => [n[1]!, n[3]!]);
    const pad = 14;
    const [x0, y0] = [Math.min(...xs) - pad, Math.min(...ys) - pad];
    const [w, h] = [Math.max(...xs) + pad - x0, Math.max(...ys) + pad - y0];
    const scale = 3; // px per view unit: the cut's antialiasing stays under one pixel a side
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(w * scale);
    canvas.height = Math.ceil(h * scale);
    const ctx = canvas.getContext("2d")!;
    const count = new Uint8Array(canvas.width * canvas.height);
    const cover = new Float32Array(canvas.width * canvas.height);
    for (const s of shapes) {
      ctx.setTransform(scale, 0, 0, scale, -x0 * scale, -y0 * scale);
      ctx.clearRect(x0, y0, w, h);
      ctx.save();
      if (s.clip) {
        const q = s.clip.split(" ").map((t) => t.split(",").map(Number) as [number, number]);
        const cut = new Path2D();
        cut.moveTo(q[0]![0], q[0]![1]);
        for (const [x, y] of q.slice(1)) cut.lineTo(x, y);
        cut.closePath();
        ctx.clip(cut);
      }
      ctx.lineWidth = s.w;
      ctx.lineCap = "round";
      ctx.strokeStyle = "#000";
      ctx.stroke(new Path2D(s.d));
      ctx.restore();
      const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      for (let i = 0; i < count.length; i++) {
        const a = px[i * 4 + 3]! / 255;
        if (a >= 0.75) count[i] = (count[i] ?? 0) + 1;
        cover[i] = (cover[i] ?? 0) + a;
      }
    }
    // At a joint, where one segment ends and the next begins, the two halves of the cap add up to
    // one stroke: not two (a doubled alpha) and not less (a gap).
    const joints = ends.slice(1).map((n) => {
      const x = Math.round((n[0]! - x0) * scale);
      const y = Math.round((n[1]! - y0) * scale);
      return cover[y * canvas.width + x] ?? 0;
    });
    let twice = 0;
    for (const c of count) if (c > 1) twice++;
    return { segments: shapes.length, joints, twice };
  });
}

test("no joint of the laser trail is painted twice: the fade has no brighter seams", async ({ browser }) => {
  const a = await joinNew(browser, await newBoardUrl(server, "Laser seams"), "Coach");
  await a.keyboard.press("w");
  await expect(a.getByTestId("tool-laser")).toHaveAttribute("aria-pressed", "true");
  // Slow enough that each move keeps its own point (a point every LASER_STEP_MS), so there are
  // several joints to check.
  const at: Array<{ x: number; y: number }> = [];
  for (const q of [[0.3, 0.35], [0.34, 0.4], [0.38, 0.45], [0.42, 0.5]] as Array<[number, number]>) at.push(await mapPoint(a, ...q));
  await a.mouse.move(at[0]!.x, at[0]!.y);
  await a.mouse.down();
  for (const q of at.slice(1)) {
    await a.mouse.move(q.x, q.y, { steps: 4 });
    await a.waitForTimeout(80);
  }
  const r = await paintedTwice(a);
  await a.mouse.up();
  expect(r.segments).toBeGreaterThan(2);
  // Antialiasing along a cut may touch a pixel or two; a doubled alpha covers the cap's disc.
  expect(r.twice).toBeLessThanOrEqual(2);
  for (const n of r.joints) {
    expect(n).toBeGreaterThan(0.6);
    expect(n).toBeLessThan(1.3);
  }
});

/**
 * A segment's clip polygon is an SVG resource its path references, so writing its `points` again
 * invalidates it (TD-53: a dynamic attribute writes on every effect run). Drawing must not rewrite
 * every segment's cut per new point: a cut depends on its own four points only, and a segment that
 * merely shifted along the trail keeps its cut.
 */
test("a laser's clip polygons are written per changed cut, not per segment per point", async ({ browser }) => {
  const a = await joinNew(browser, await newBoardUrl(server, "Laser clip writes"), "Coach");
  await a.keyboard.press("w");
  await expect(a.getByTestId("tool-laser")).toHaveAttribute("aria-pressed", "true");
  await a.evaluate(() => {
    const w = window as unknown as { writes: number; points: number; obs: MutationObserver };
    w.writes = 0;
    w.points = 0;
    w.obs = new MutationObserver((records) => {
      for (const r of records) {
        const el = r.target as Element;
        // Arrowheads carry `points` too; only the trail's cuts are watched.
        if (r.type === "attributes" && r.attributeName === "points" && el.tagName.toLowerCase() === "polygon" && el.closest(".laser")) w.writes++;
        // A path per new point (the first point draws none): the trail's own count of points added.
        else if (r.type === "childList") for (const n of r.addedNodes) if (n.nodeType === 1 && (n as Element).tagName.toLowerCase() === "path" && (n as Element).closest(".laser")) w.points++;
      }
    });
    w.obs.observe(document.querySelector(".mapbox")!, { attributes: true, subtree: true, attributeFilter: ["points"], childList: true });
  });
  // A steady stroke for about a second: a point every ~30 ms, so ~30 points and as many segments.
  const from = await mapPoint(a, 0.3, 0.3);
  const to = await mapPoint(a, 0.55, 0.55);
  await a.mouse.move(from.x, from.y);
  await a.mouse.down();
  for (let i = 1; i <= 30; i++) {
    await a.mouse.move(from.x + ((to.x - from.x) * i) / 30, from.y + ((to.y - from.y) * i) / 30);
    await a.waitForTimeout(30);
  }
  const r = await a.evaluate(() => {
    const w = window as unknown as { writes: number; points: number; obs: MutationObserver };
    w.obs.disconnect();
    return { writes: w.writes, points: w.points, segments: document.querySelectorAll('.mapbox .laser[data-laser="mine"] path').length };
  });
  await a.mouse.up();
  expect(r.points).toBeGreaterThan(8);
  // A point touches the cut of the segment before it (and the head's own, as it moves): about two
  // writes per point. Rewriting every segment's cut per point would be ~10 here, rising with the
  // trail's length.
  expect(r.writes / r.points).toBeLessThanOrEqual(3);
});

test("the laser keeps its size on screen when the map is zoomed in", async ({ browser }) => {
  const a = await joinNew(browser, await newBoardUrl(server, "Laser zoom"), "Coach");
  // The trail's width on screen: its stroke in the overlay's units times the overlay's scale.
  const onScreen = () =>
    a.locator('[data-laser="mine"] path').last().evaluate((el) => {
      const svg = (el as SVGGraphicsElement).ownerSVGElement!;
      return parseFloat(getComputedStyle(el).strokeWidth) * svg.getScreenCTM()!.a;
    });
  const sweep = async () => {
    await a.keyboard.press("w");
    const from = await mapPoint(a, 0.4, 0.45);
    const to = await mapPoint(a, 0.6, 0.55);
    await a.mouse.move(from.x, from.y);
    await a.mouse.down();
    await a.mouse.move(to.x, to.y, { steps: 6 });
    const w = await onScreen();
    await a.mouse.up();
    return w;
  };
  const before = await sweep();
  const mid = await mapPoint(a, 0.5, 0.5);
  await a.mouse.move(mid.x, mid.y);
  await a.mouse.wheel(0, -600);
  await expect.poll(async () => (await a.getByTestId("map").getAttribute("data-view"))!.split(" ").map(Number)[2]).toBeLessThan(600);
  const zoomed = await sweep();
  expect(zoomed / before).toBeGreaterThan(0.8);
  expect(zoomed / before).toBeLessThan(1.25);
});
