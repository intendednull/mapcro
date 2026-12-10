// One-click "Try the demo" flow on the home page (desktop and phone):
// one click creates a personal copy of the curated demo board with the cached match loaded at
// Full replay tier (ready to scrub, play, and draw, with curated scenes), with no JoinCard modal
// and friendly error messages on rate-limit / unavailability refusals.

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "./fixtures";
import { range } from "./match-helpers";
import { Server, TIMELINE_FORMAT } from "./server";

const DEMO_MATCH_ID = 147_692_438;

/** Write a synthetic full-replay timeline for the demo match into `server`'s replay cache. */
function seedCachedDemoReplay(dataDir: string) {
  const N = 1200; // 20:00 — covers the 12:10 (730 s) demo start timestamp
  const dir = join(dataDir, "replays");
  mkdirSync(dir, { recursive: true });
  const tl = {
    match_id: DEMO_MATCH_ID,
    start_time: 0,
    duration_s: N,
    source: "replay",
    tier: "replay",
    build: 6895,
    reanchored: 0,
    format: TIMELINE_FORMAT,
    players: (["amber", "sapphire"] as const).flatMap((team) =>
      [0, 1, 2, 3, 4, 5].map((slot) => {
        const x = slot * 1400 - 3500;
        const y = team === "amber" ? -2400 : 2400;
        return {
          team,
          slot,
          hero_id: team === "amber" ? [86, 19, 52, 72, 11, 87][slot]! : [4, 6, 64, 69, 31, 67][slot]!,
          name: `${team === "amber" ? "A" : "S"}${slot}`,
          x: range(N, () => x),
          y: range(N, () => y),
          health: range(N, () => 100),
          deaths: [],
          respawn: [],
          souls: [[0, 10000]],
          ult: range(N, () => 0),
          seen: [],
          items: [],
          abilities: [],
          casts: [],
          charges: [],
          effects: [],
          cc: [],
          height: [],
          recaps: [],
        };
      }),
    ),
    objectives: [],
    mid_boss: [],
    rifts: [],
    powerups: [],
    events: [],
    waves: [{ lane: "lane4", t: range(N, () => 500), stale: [] }],
  };
  writeFileSync(join(dir, `${DEMO_MATCH_ID}-cdn.json`), JSON.stringify(tl));
}

let server: Server;
test.beforeAll(async () => {
  const replayDir = mkdtempSync(join(tmpdir(), "mapcro-e2e-demo-replay-"));
  server = new Server(undefined, { REPLAY_DIR: replayDir });
  seedCachedDemoReplay(server.dataDir);
  await server.start();
});
test.afterAll(() => server.stop());

test("desktop: Try the demo opens a personal copy in Full replay Player, ready to play, draw, and browse curated scenes", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));

  await page.goto(server.url);
  const demoBtn = page.getByTestId("try-demo");
  await expect(demoBtn).toBeVisible();
  const demoBox = (await demoBtn.boundingBox())!;
  const openBox = (await page.getByTestId("open-match").boundingBox())!;
  expect(demoBox.y).toBeLessThan(openBox.y);

  await demoBtn.click();
  await expect(page).toHaveURL(/\/b\/[A-Za-z0-9_-]{22}#[A-Za-z0-9_-]{43}$/);
  // First-time visitor skips the JoinCard modal.
  await expect(page.getByTestId("join-card")).toHaveCount(0);
  // Full replay loaded and positioned at the curated 12:10 moment.
  await expect(page.getByTestId("match-tier")).toHaveText("Full replay");
  await expect(page.getByTestId("match-clock")).toContainText("12:10 /");
  await expect(page.locator(".mm-overlay.map .tok")).toHaveCount(12);

  // Play / pause works.
  await page.getByTestId("match-play").click();
  await expect(page.getByTestId("match-play")).toHaveText("Pause");
  await page.getByTestId("match-play").click();
  await expect(page.getByTestId("match-play")).toHaveText("Play");

  // Can draw directly on the live map.
  await page.getByTestId("tool-draw").click();
  const map = (await page.locator(".mm-overlay.map").boundingBox())!;
  await page.mouse.move(map.x + map.width * 0.4, map.y + map.height * 0.4);
  await page.mouse.down();
  await page.mouse.move(map.x + map.width * 0.6, map.y + map.height * 0.5, { steps: 6 });
  await page.mouse.up();
  await expect(page.locator(".mm-overlay.map .ink")).toHaveCount(1);

  // Curated scenes exist with their illustrative arrows/callouts/notes.
  const sceneCards = page.locator('[data-testid="scene-card"]');
  await expect(sceneCards).toHaveCount(2);
  await expect(sceneCards.nth(0)).toContainText("Yellow Rift contest");
  await expect(sceneCards.nth(1)).toContainText("Mid-Boss setup");
  await sceneCards.nth(0).click();
  await expect(page.locator(".mm-overlay.map .arrow")).toHaveCount(2);
  await expect(page.locator(".mm-overlay.map .co")).toHaveCount(2);

  expect(errors).toEqual([]);
  await ctx.close();
});

test("phone: Try the demo fits cleanly above the fold and lands in Phone Player with Full replay", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));

  await page.goto(server.url);
  const demoBtn = page.getByTestId("try-demo");
  await expect(demoBtn).toBeVisible();
  const box = (await demoBtn.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect(box.y + box.height).toBeLessThan(844);
  const landingOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(landingOverflow).toBeLessThanOrEqual(0);

  await demoBtn.tap();
  await expect(page).toHaveURL(/\/b\/[A-Za-z0-9_-]{22}#[A-Za-z0-9_-]{43}$/);
  await expect(page.getByTestId("join-card")).toHaveCount(0);
  await expect(page.getByTestId("match-tier")).toHaveText("Full replay");
  await expect(page.getByTestId("match-clock")).toContainText("12:10 /");

  const boardOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(boardOverflow).toBeLessThanOrEqual(0);

  await page.getByTestId("match-play").tap();
  await expect(page.getByTestId("match-play")).toHaveText("Pause");
  await page.getByTestId("match-play").tap();

  expect(errors).toEqual([]);
  await ctx.close();
});

test("each visitor gets their own copy and rate-limit refusals show a friendly message", async ({ browser }) => {
  const replayDir = mkdtempSync(join(tmpdir(), "mapcro-e2e-demo-lim-"));
  const limited = new Server(undefined, { REPLAY_DIR: replayDir, CREATE_PER_HOUR: "2" });
  seedCachedDemoReplay(limited.dataDir);
  await limited.start();
  try {
    const urls: string[] = [];
    for (let i = 0; i < 2; i++) {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await ctx.newPage();
      await page.goto(limited.url);
      await page.getByTestId("try-demo").click();
      await expect(page).toHaveURL(/\/b\/[A-Za-z0-9_-]{22}#[A-Za-z0-9_-]{43}$/);
      urls.push(page.url().split("#")[0]!);
      await ctx.close();
    }
    expect(urls[0]).not.toBe(urls[1]);

    // Third click trips CREATE_PER_HOUR=2 and renders a friendly refusal on the landing page.
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(limited.url);
    await page.getByTestId("try-demo").click();
    await expect(page.getByTestId("demo-error")).toContainText("Too many boards created");
    await expect(page).toHaveURL(/\/$/);
    await ctx.close();
  } finally {
    limited.stop();
  }
});
