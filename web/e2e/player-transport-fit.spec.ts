// Every transport control fits in the bar and nothing covers it (QA 2026-11-08: at 1280×768 the
// clock read "11:" and Save scene sat under the right panel; at 1440×900 the row ran 8 px over
// with "Pause" or at 2× and up). At a phone's width and three desktop sizes, paused, playing at
// 8×, and viewing a scene; a replay-tier match with player names (every toggle, Names too) of 44
// minutes (the widest clock).

import { createServer } from "node:http";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Page, expect, test } from "./fixtures";
import { Server, newBoardUrl, TIMELINE_FORMAT } from "./server";
import { revealControls, setSpeed } from "./helpers";
import { followTimeline } from "./match-helpers";

const ID = "129000011";
const N = 2640;
const queue = mkdtempSync(join(tmpdir(), "mapcro-e2e-fit-"));
let upstream: ReturnType<typeof createServer>;
let server: Server;

test.beforeAll(async () => {
  upstream = createServer((_req, res) => {
    res.writeHead(404);
    res.end("{}");
  });
  await new Promise<void>((ok) => upstream.listen(0, "127.0.0.1", ok));
  const port = (upstream.address() as { port: number }).port;
  server = new Server(process.env.MAPCRO_SHOT_PACKS, { MATCH_API_BASE: `http://127.0.0.1:${port}`, REPLAY_DIR: queue });
  await server.start();
});
test.afterAll(() => {
  server.stop();
  upstream.close();
});

const range = <T,>(f: (s: number) => T) => Array.from({ length: N + 1 }, (_, s) => f(s));
const ev = (t: number) => ({ t, kind: "death", team: "amber", slot: t % 6, hero_id: 1 + (t % 6), by: null, key: null, x: 0, y: 0, amount: null, ability: null });
function timeline() {
  return {
    match_id: Number(ID), start_time: 0, duration_s: N, source: "replay", tier: "replay", build: 6813, reanchored: 0, format: TIMELINE_FORMAT,
    players: (["amber", "sapphire"] as const).flatMap((team) =>
      [0, 1, 2, 3, 4, 5].map((slot) => ({ team, slot, hero_id: 1 + slot, name: `Player ${team} ${slot}`, x: range(() => slot * 300), y: range(() => (team === "amber" ? -8000 : 8000)), health: range(() => 100), deaths: [], souls: [[0, 500]], ult: range(() => 0) })),
    ),
    objectives: [], mid_boss: [], rifts: [], powerups: [], waves: [],
    events: [60, 300, 900, 1500, 2400].map(ev),
    troopers: { every_s: 1, amber: range(() => ""), sapphire: range(() => "") },
  };
}

/** Each control in the bar that isn't inside its box, or whose centre something else covers. The
 * scrubber's scene marks and event ticks are marks on it, not controls. */
const misfits = (p: Page) =>
  p.getByTestId("player").evaluate((bar) => {
    const b = bar.getBoundingClientRect();
    const out: string[] = [];
    const controls = [...bar.querySelectorAll<HTMLElement>("button:not(.pl-mark, .pl-tick), select, input:not([type=file]), .match-clock, .match-tier, .pl-scene-label")].filter((el) => el.checkVisibility());
    for (const el of controls) {
      const r = el.getBoundingClientRect();
      const name = el.dataset.testid ?? el.className;
      if (r.left < b.left - 0.5 || r.right > b.right + 0.5 || r.top < b.top - 0.5 || r.bottom > b.bottom + 0.5) out.push(`${name} outside the bar`);
      if (r.right > window.innerWidth + 0.5 || r.bottom > window.innerHeight + 0.5) out.push(`${name} off screen`);
      // Clipped text: a control narrower than its content.
      if (el.scrollWidth > el.clientWidth + 1 && el.tagName !== "SELECT" && el.tagName !== "INPUT") out.push(`${name} clipped (${el.scrollWidth} > ${el.clientWidth})`);
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (!hit || !(el === hit || el.contains(hit))) out.push(`${name} covered by ${hit?.className || hit?.tagName}`);
    }
    // The scrubber's scene marks overlap nothing but the scrubber (QA: they sat on the tier chip).
    for (const m of bar.querySelectorAll<HTMLElement>(".pl-mark")) {
      const r = m.getBoundingClientRect();
      for (const el of controls) {
        if (el.dataset.testid === "match-time") continue;
        const o = el.getBoundingClientRect();
        if (r.left < o.right && o.left < r.right && r.top < o.bottom && o.top < r.bottom) out.push(`a scene mark overlaps ${el.dataset.testid ?? el.className}`);
      }
    }
    return { out, n: controls.length };
  });

// The phone's transport (no Save scene, no marks) has its own checks: phone-layout.ts.
for (const [w, h] of [[1280, 768], [1440, 900], [1920, 1080]] as const) {
  test(`at ${w}×${h} every transport control fits, paused, at 8× playing, and on a scene`, async ({ browser }) => {
    const a = await (await browser.newContext({ viewport: { width: w, height: h } })).newPage();
    await a.goto(await newBoardUrl(server, "Transport"));
    await a.locator("#join-name").fill("Coach");
    await a.keyboard.press("Enter");
    await expect(a.getByTestId("join-card")).toBeHidden();
    await a.getByTestId("mode-player").click();
    await revealControls(a, "match-id");
    await a.getByTestId("match-id").fill(ID);
    await a.getByTestId("match-load").click();
    await a.getByTestId("match-file").setInputFiles({ name: `${ID}.dem`, mimeType: "application/octet-stream", buffer: Buffer.concat([Buffer.from("PBDEMS2\0", "binary"), Buffer.alloc(4096)]) });
    let job = "";
    await expect.poll(() => (job = readdirSync(join(queue, "inbox")).find((f) => f.startsWith(`${ID}-`) && f.endsWith(".dem")) ?? "")).not.toBe("");
    writeFileSync(join(queue, "outbox", job.replace(/\.dem$/, ".json")), JSON.stringify(timeline()));
    await expect(a.getByTestId("match-tier")).toHaveText("Full replay");
    await revealControls(a, "troopers-toggle");
    await expect(a.getByTestId("troopers-toggle")).toBeVisible();
    await revealControls(a, "names-toggle");
    await expect(a.getByTestId("names-toggle")).toBeVisible();
    await expect(a.getByTestId("match-clock")).toHaveText("10:00 / 44:00");

    const check = async (state: string) => {
      const { out, n } = await misfits(a);
      // Watching: −10, play, +10, speed, the scrubber, the clock and Save scene. The match
      // source's controls wait in their closed disclosure (laid out, not shown: hence
      // checkVisibility), the tier in the header.
      expect(n, state).toBeGreaterThan(state === "scene" ? 2 : 6);
      expect(out, `${w}×${h} ${state}`).toEqual([]);
      await a.screenshot({ path: `shots/transport-${state}-${w}x${h}.png` });
    };
    await check("paused");
    await setSpeed(a, "8");
    await a.getByTestId("match-play").click();
    await expect(a.getByTestId("match-play")).toHaveText("Pause");
    await check("playing-8x");
    await a.getByTestId("match-play").click();
    // Scenes saved early in the match put their marks under the head row's tier chip.
    for (const t of [60, 300, 540]) {
      await a.getByTestId("match-time").evaluate((el, t) => {
        (el as HTMLInputElement).value = String(t);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }, t);
      await a.getByTestId("match-save").click();
    }
    await expect(a.getByTestId("scene-mark")).toHaveCount(3);
    await check("marks");
    await a.getByTestId("scene-mark").first().click();
    await expect(a.getByTestId("player")).toHaveAttribute("data-state", "scene");
    await check("scene");
  });
}

test("narrow desktop All builds columns never overlap each other or map controls, and tablet Scenes drawer ▶ stays inside its row", async ({ browser }) => {
  type Box = { x: number; y: number; width: number; height: number };
  const box = async (l: import("./fixtures").Locator) => (await l.boundingBox())!;
  const overlap = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  const rid = "129000099";

  const url = await newBoardUrl(server, "Responsive builds and scenes");
  const a = await (await browser.newContext({ viewport: { width: 1024, height: 600 } })).newPage();
  await a.goto(url);
  await a.locator("#join-name").fill("Coach");
  await a.keyboard.press("Enter");
  await expect(a.getByTestId("join-card")).toBeHidden();
  await a.getByTestId("mode-player").click();
  await revealControls(a, "match-id");
  await a.getByTestId("match-id").fill(rid);
  await a.getByTestId("match-load").click();
  await a.getByTestId("match-file").setInputFiles({ name: `${rid}.dem`, mimeType: "application/octet-stream", buffer: Buffer.concat([Buffer.from("PBDEMS2\0", "binary"), Buffer.alloc(4096)]) });
  let job = "";
  await expect.poll(() => (job = readdirSync(join(queue, "inbox")).find((f) => f.startsWith(`${rid}-`) && f.endsWith(".dem")) ?? "")).not.toBe("");
  writeFileSync(join(queue, "outbox", job.replace(/\.dem$/, ".json")), JSON.stringify({ ...timeline(), match_id: Number(rid) }));
  await expect(a.getByTestId("match-tier")).toHaveText("Full replay");

  for (const [w, h] of [[1024, 600], [800, 600]] as const) {
    await a.setViewportSize({ width: w, height: h });
    await a.locator(".tb-all-builds").click();
    const cols = a.locator(".tb-host [data-testid=hero-build]:visible");
    await expect(cols).toHaveCount(12);
    const colBoxes = (await Promise.all(Array.from({ length: 12 }, (_, i) => box(cols.nth(i))))).sort((p, q) => p.x - q.x);
    const controls = await box(a.locator(".map-controls"));
    const allBtn = await box(a.locator(".tb-all-builds"));
    for (let i = 0; i < colBoxes.length; i++) {
      const c = colBoxes[i]!;
      expect(c.y + c.height, `${w}×${h} col ${i} above map-controls`).toBeLessThanOrEqual(controls.y + 0.5);
      expect(overlap(c, allBtn), `${w}×${h} col ${i} clear of All builds button`).toBe(false);
      if (i > 0) expect(colBoxes[i - 1]!.x + colBoxes[i - 1]!.width, `${w}×${h} col ${i - 1}..${i} no horizontal overlap`).toBeLessThanOrEqual(c.x + 0.5);
    }
    await a.locator(".tb-all-builds").click();
  }

  // Save a scene from the match so the Scenes drawer has a Play from here (▶) chip on row 2.
  await a.getByTestId("match-save").click();
  await a.getByTestId("replay-entry").click();

  const tabletCtx = await browser.newContext({ viewport: { width: 1024, height: 768 }, hasTouch: true, isMobile: true });
  const tablet = await tabletCtx.newPage();
  await tablet.goto(url);
  await tablet.locator("#join-name").fill("Tablet");
  await tablet.keyboard.press("Enter");
  await expect(tablet.getByTestId("join-card")).toBeHidden();
  await tablet.getByTestId("dock-scenes").tap();
  const rows = tablet.locator(".scenes.drawer [data-testid=scene-card]");
  await expect(rows).toHaveCount(2);
  const row0 = await box(rows.nth(0));
  const row1 = await box(rows.nth(1));
  const chip = await box(rows.nth(1).getByTestId("scene-chip"));
  const cloneBtn = await box(rows.nth(1).getByTestId("scene-clone"));
  expect(row1.y).toBeGreaterThanOrEqual(row0.y + row0.height - 0.5);
  expect(chip.y).toBeGreaterThanOrEqual(row1.y - 0.5);
  expect(chip.y + chip.height).toBeLessThanOrEqual(row1.y + row1.height + 0.5);
  expect(overlap(chip, row0)).toBe(false);
  expect(overlap(chip, cloneBtn)).toBe(false);

  await tabletCtx.close();
  await a.context().close();
});

test("TD-158: at 720 px desktop width .board-app .stage keeps overflow: clip and never scrolls horizontally on keyboard focus", async ({ browser }) => {
  const rid = "129000158";
  const ctx = await browser.newContext({ viewport: { width: 720, height: 768 } });
  const p = await ctx.newPage();
  try {
    await p.goto(await newBoardUrl(server, "Stage overflow clip"));
    await p.locator("#join-name").fill("Coach");
    await p.keyboard.press("Enter");
    await expect(p.getByTestId("join-card")).toBeHidden();
    await p.getByTestId("mode-player").click();
    await revealControls(p, "match-id");
    await p.getByTestId("match-id").fill(rid);
    await p.getByTestId("match-load").click();
    await p.getByTestId("match-file").setInputFiles({
      name: `${rid}.dem`,
      mimeType: "application/octet-stream",
      buffer: Buffer.concat([Buffer.from("PBDEMS2\0", "binary"), Buffer.alloc(4096)]),
    });
    let job = "";
    await expect.poll(() => (job = readdirSync(join(queue, "inbox")).find((f) => f.startsWith(`${rid}-`) && f.endsWith(".dem")) ?? "")).not.toBe("");
    writeFileSync(join(queue, "outbox", job.replace(/\.dem$/, ".json")), JSON.stringify(followTimeline(rid)));
    await expect(p.getByTestId("match-tier")).toHaveText("Full replay");

    const stage = p.locator(".board-app .stage");
    await expect(stage).toBeVisible();

    // 1. Computed style is `overflow: clip` on both axes (never `hidden`, which still permits
    //    programmatic/focus scrolling of overflowing descendants).
    const style = await stage.evaluate((el) => {
      const s = getComputedStyle(el);
      return { overflowX: s.overflowX, overflowY: s.overflowY, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth };
    });
    expect(style.overflowX, ".board-app .stage overflow-x").toBe("clip");
    expect(style.overflowY, ".board-app .stage overflow-y").toBe("clip");

    // 2. Open All builds and Vision: Amber (adding .vision-mark) at 720×768, plus focus every
    //    visible control inside `.stage` and Tab backward through edge controls: `scrollLeft` must
    //    stay strictly 0 under `overflow: clip`.
    await p.getByTestId("vision-select").selectOption("amber");
    await p.locator(".tb-all-builds").click();
    await expect(p.locator(".tb-host [data-testid=hero-build]:visible")).toHaveCount(12);

    const sweepFocus = () =>
      stage.evaluate((el) => {
        const focusables = [...el.querySelectorAll<HTMLElement>("button, select, input, summary, [tabindex]")]
          .filter((c) => c.offsetWidth > 0 && c.offsetHeight > 0 && !(c as HTMLButtonElement).disabled);
        let maxScroll = 0;
        let culprit = "";
        for (const c of focusables) {
          c.focus();
          if (el.scrollLeft > maxScroll) {
            maxScroll = el.scrollLeft;
            culprit = c.dataset.testid ?? c.className ?? c.tagName;
          }
        }
        return { count: focusables.length, maxScroll, culprit, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth };
      });

    const withClip = await sweepFocus();
    expect(withClip.count).toBeGreaterThan(10);
    expect(withClip.maxScroll, "stage.scrollLeft stays 0 with overflow: clip").toBe(0);

    // Also exercise real keyboard Shift+Tab traversal from the right edge of `.stage`
    // (plain Tab is bound to All builds in Player, TD-155).
    await p.locator(".board-app .stage .tb-player").last().locator("button").first().focus();
    expect(await stage.evaluate((el) => el.scrollLeft)).toBe(0);
    for (let i = 0; i < 6; i++) {
      await p.keyboard.press("Shift+Tab");
      expect(await stage.evaluate((el) => el.scrollLeft)).toBe(0);
    }

    // 3. Pin the exact behavioral distinction between `overflow: clip` and `overflow: hidden`
    //    (TD-158): when a focusable edge control extends past `.stage`'s right edge, focusing it
    //    must keep `stage.scrollLeft === 0` under `overflow: clip` (forbidding programmatic/focus
    //    scroll), whereas switching `.stage` to `overflow: hidden` scrolls `stage.scrollLeft > 0`.
    const clipVsHidden = await stage.evaluate((el) => {
      const h = el as HTMLElement;
      const runSweep = () => {
        const focusables = [...el.querySelectorAll<HTMLElement>("button, select, input, summary, [tabindex]")]
          .filter((c) => c.offsetWidth > 0 && c.offsetHeight > 0 && !(c as HTMLButtonElement).disabled);
        let maxScroll = 0;
        for (const c of focusables) {
          c.focus();
          if (el.scrollLeft > maxScroll) maxScroll = el.scrollLeft;
        }
        return maxScroll;
      };
      // First check whether any existing focusable control already protrudes past `.stage`'s right
      // border at 720 px; if TD-156 keeps every focusable inside `.stage`, attach a temporary edge
      // button protruding past `.stage`'s right border to exercise the focus-scroll boundary directly.
      const stageRect = el.getBoundingClientRect();
      const hasOverflowingFocusable = [...el.querySelectorAll<HTMLElement>("button, select, input, summary, [tabindex]")]
        .filter((c) => c.offsetWidth > 0 && c.offsetHeight > 0 && !(c as HTMLButtonElement).disabled)
        .some((c) => c.getBoundingClientRect().right > stageRect.right + 1);
      let probe: HTMLButtonElement | undefined;
      if (!hasOverflowingFocusable) {
        probe = document.createElement("button");
        probe.type = "button";
        probe.textContent = "Edge";
        probe.style.cssText = "position:absolute;top:8px;left:calc(100% + 40px);width:80px;height:28px;";
        el.appendChild(probe);
      }
      try {
        const scrollWithClip = runSweep();
        const prev = h.style.overflow;
        h.style.overflow = "hidden";
        const scrollWithHidden = runSweep();
        el.scrollLeft = 0;
        h.style.overflow = prev;
        return { scrollWithClip, scrollWithHidden, usedProbe: !!probe, sw: el.scrollWidth, cw: el.clientWidth };
      } finally {
        probe?.remove();
      }
    });
    expect(clipVsHidden.scrollWithClip, "overflow: clip never scrolls .stage on edge focus").toBe(0);
    expect(clipVsHidden.scrollWithHidden, `overflow: hidden scrolls .stage sideways on edge focus (${JSON.stringify(clipVsHidden)})`).toBeGreaterThan(0);
  } finally {
    await ctx.close();
  }
});
