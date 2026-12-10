// One-click "Try it now" flow backed by the rotating public-match pool (desktop and phone):
// - one click creates a personal copy of a welcome board with a random pooled public match loaded
//   at Full replay tier (ready to scrub, play, and draw), skipping JoinCard;
// - empty pool hides the demo button cleanly;
// - rate-limit refusals show a friendly message on the landing page.

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "./fixtures";
import { range } from "./match-helpers";
import { Server, TIMELINE_FORMAT } from "./server";

/** Write a multi-match synthetic full-replay demo pool into `dataDir`. */
function seedDemoPool(dataDir: string, entries: Array<{ id: number; start_s: number }>) {
  const N = 1200;
  const dir = join(dataDir, "replays");
  mkdirSync(dir, { recursive: true });
  const pool = entries.map(({ id, start_s }) => {
    const tl = {
      match_id: id,
      start_time: 1_796_800_000,
      duration_s: N,
      source: "replay",
      tier: "replay",
      build: 6899,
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
    writeFileSync(join(dir, `${id}-cdn.json`), JSON.stringify(tl));
    return { match_id: id, start_time: 1_796_800_000, duration_s: N, build: 6899, start_s, added_at: 1_796_800_100 };
  });
  writeFileSync(join(dataDir, "demo-pool.json"), JSON.stringify(pool));
}

let server: Server;
test.beforeAll(async () => {
  const replayDir = mkdtempSync(join(tmpdir(), "mapcro-e2e-demo-replay-"));
  server = new Server(undefined, {
    REPLAY_DIR: replayDir,
    DEMO_SCAN_INTERVAL_S: "0",
    DEMO_SEED_MATCH_ID: "none",
  });
  seedDemoPool(server.dataDir, [
    { id: 501_001, start_s: 600 },
    { id: 501_002, start_s: 600 },
  ]);
  await server.start();
});
test.afterAll(() => server.stop());

test("desktop: Try it now opens a personal copy in Full replay Player, ready to play, draw, and browse Welcome scene", async ({ browser }) => {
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
  await expect(demoBtn).toHaveText("Try it now");
  const demoBox = (await demoBtn.boundingBox())!;
  const openBox = (await page.getByTestId("open-match").boundingBox())!;
  expect(demoBox.y).toBeLessThan(openBox.y);

  await demoBtn.click();
  await expect(page).toHaveURL(/\/b\/[A-Za-z0-9_-]{22}#[A-Za-z0-9_-]{43}$/);
  await expect(page.getByTestId("join-card")).toHaveCount(0);
  await expect(page.getByTestId("match-tier")).toHaveText("Full replay");
  await expect(page.getByTestId("match-clock")).toContainText("10:00 /");
  await expect(page.locator(".mm-overlay.map .tok")).toHaveCount(12);

  await page.getByTestId("match-play").click();
  await expect(page.getByTestId("match-play")).toHaveText("Pause");
  await page.getByTestId("match-play").click();
  await expect(page.getByTestId("match-play")).toHaveText("Play");

  await page.getByTestId("tool-draw").click();
  const map = (await page.locator(".mm-overlay.map").boundingBox())!;
  await page.mouse.move(map.x + map.width * 0.4, map.y + map.height * 0.4);
  await page.mouse.down();
  await page.mouse.move(map.x + map.width * 0.6, map.y + map.height * 0.5, { steps: 6 });
  await page.mouse.up();
  await expect(page.locator(".mm-overlay.map .ink")).toHaveCount(1);

  const sceneCards = page.locator('[data-testid="scene-card"]');
  await expect(sceneCards).toHaveCount(1);
  await expect(sceneCards.nth(0)).toContainText("Welcome");

  expect(errors).toEqual([]);
  await ctx.close();
});

test("phone: Try it now fits cleanly above the fold and lands in Phone Player with Full replay", async ({ browser }) => {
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
  await expect(demoBtn).toHaveText("Try it now");
  const box = (await demoBtn.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect(box.y + box.height).toBeLessThan(844);
  const landingOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(landingOverflow).toBeLessThanOrEqual(0);

  await demoBtn.tap();
  await expect(page).toHaveURL(/\/b\/[A-Za-z0-9_-]{22}#[A-Za-z0-9_-]{43}$/);
  await expect(page.getByTestId("join-card")).toHaveCount(0);
  await expect(page.getByTestId("match-tier")).toHaveText("Full replay");
  await expect(page.getByTestId("match-clock")).toContainText("10:00 /");

  const boardOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(boardOverflow).toBeLessThanOrEqual(0);

  await page.getByTestId("match-play").tap();
  await expect(page.getByTestId("match-play")).toHaveText("Pause");
  await page.getByTestId("match-play").tap();

  expect(errors).toEqual([]);
  await ctx.close();
});

test("empty pool hides the Try it now button cleanly", async ({ browser }) => {
  const replayDir = mkdtempSync(join(tmpdir(), "mapcro-e2e-demo-empty-"));
  const empty = new Server(undefined, {
    REPLAY_DIR: replayDir,
    DEMO_SCAN_INTERVAL_S: "0",
    DEMO_SEED_MATCH_ID: "none",
  });
  await empty.start();
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(empty.url);
    await expect(page.getByTestId("open-match")).toBeVisible();
    await expect(page.getByTestId("try-demo")).toHaveCount(0);
    await ctx.close();
  } finally {
    empty.stop();
  }
});

test("each visitor gets their own copy and rate-limit refusals show a friendly message", async ({ browser }) => {
  const replayDir = mkdtempSync(join(tmpdir(), "mapcro-e2e-demo-lim-"));
  const limited = new Server(undefined, {
    REPLAY_DIR: replayDir,
    DEMO_SCAN_INTERVAL_S: "0",
    DEMO_SEED_MATCH_ID: "none",
    CREATE_PER_HOUR: "2",
  });
  seedDemoPool(limited.dataDir, [{ id: 501_001, start_s: 600 }]);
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
