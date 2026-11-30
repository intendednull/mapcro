// Wave 4A (ux-trial-carbon): Scene builds on the phone (`TopBar compact` + `PhoneBuildSheet`).
// Synthetic replay and tooltip assets only: no game art, account ids, or real player names.

import { createServer } from "node:http";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, type Page, expect, test } from "./fixtures";
import { joinNew, revealControls, viewLink } from "./helpers";
import { checkPhoneLayout, phoneContext } from "./phone-layout";
import { Server, newBoardUrl } from "./server";
import { ABILITY, EXTRA_ITEM, INFUSER, LIFESTEAL, pack, timeline } from "./tooltip-fixture";

const queue = mkdtempSync(join(tmpdir(), "mapcro-e2e-ux-trial-carbon-"));
let upstream: ReturnType<typeof createServer>;
let server: Server;

function buildTestPack(): string {
  const root = pack({ cards: true, items: 12 });
  const manifestPath = join(root, "synthetic", "pack.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    heroes: Array<Record<string, unknown>>;
  };
  // Add two extra heroes (7, 8) so `Change hero…` on a 12-player board has unassigned choices.
  for (const id of [7, 8]) {
    manifest.heroes.push({
      hero_id: id,
      class_name: `hero_t${id}`,
      name: `Testhero ${id}`,
      minimap_blob: "heroes/1",
      topbar_blob: "topbar/heroes/1",
      card_blob: "cards/heroes/1",
      abilities: [ABILITY, 202, 203, 204],
    });
  }
  writeFileSync(manifestPath, JSON.stringify(manifest));
  return root;
}

test.beforeAll(async () => {
  upstream = createServer((_req, res) => {
    res.writeHead(404);
    res.end("{}");
  });
  await new Promise<void>((ok) => upstream.listen(0, "127.0.0.1", ok));
  const port = (upstream.address() as { port: number }).port;
  writeFileSync(join(queue, "feedback-token"), "synthetic-test-only", { mode: 0o600 });
  server = new Server(buildTestPack(), {
    CREATE_PER_HOUR: "200",
    FEEDBACK_GITHUB_TOKEN_FILE: join(queue, "feedback-token"),
    FEEDBACK_GITHUB_API: `http://127.0.0.1:${port}`,
    MATCH_API_BASE: `http://127.0.0.1:${port}`,
    REPLAY_DIR: queue,
    REPLAY_PER_CLIENT_PER_HOUR: "200",
  });
  await server.start();
});

test.afterAll(() => {
  server.stop();
  upstream.close();
});

test.beforeEach(({ browserName }) => test.slow(browserName === "firefox"));

const answered = new Set<string>();

function richTimeline(id: string) {
  const tl = timeline(id);
  return {
    ...tl,
    players: tl.players.map((q, idx) => {
      // Sapphire-5 holds a full 12-item late-game inventory; everyone else has Lifesteal -> Infuser.
      const full = q.team === "sapphire" && q.slot === 5;
      return {
        ...q,
        souls: [[0, 1200 + idx * 150]],
        kills: [[0, q.slot + 1]],
        assists: [[0, (q.slot * 2) % 7]],
        ...(full
          ? {
              items: Array.from({ length: 12 }, (_, i) => [50 + i * 10, EXTRA_ITEM + i, 0]),
              casts: [],
            }
          : {}),
      };
    }),
  };
}

async function openAndSaveScene(desktop: Page, matchId: string, atSec = 32) {
  await desktop.getByTestId("mode-player").click();
  await revealControls(desktop, "match-id");
  await desktop.getByTestId("match-id").fill(matchId);
  await desktop.getByTestId("match-load").click();
  await desktop.getByTestId("match-file").setInputFiles({
    name: `${matchId}.dem`,
    mimeType: "application/octet-stream",
    buffer: Buffer.concat([Buffer.from("PBDEMS2\0", "binary"), Buffer.alloc(4096)]),
  });
  let job = "";
  await expect
    .poll(() => (job = readdirSync(join(queue, "inbox")).find((f) => f.startsWith(`${matchId}-`) && f.endsWith(".dem") && !answered.has(f)) ?? ""))
    .not.toBe("");
  answered.add(job);
  writeFileSync(join(queue, "outbox", job.replace(/\.dem$/, ".json")), JSON.stringify(richTimeline(matchId)));
  await expect(desktop.getByTestId("match-tier")).toHaveText("Full replay");
  await desktop.getByTestId("match-time").evaluate((el, t) => {
    (el as HTMLInputElement).value = String(t);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, atSec);
  await expect(desktop.getByTestId("match-clock")).toContainText(`0:${String(atSec).padStart(2, "0")} /`);
  await desktop.getByTestId("match-save").click();
  await expect(desktop.getByTestId("topbar")).not.toHaveAttribute("data-mode", "player");
  await expect(desktop.getByTestId("save-status")).toHaveAttribute("data-state", "saved");
}

async function joinPhone(browser: Browser, url: string, viewport: { width: number; height: number }, name = "PhoneCoach") {
  const ctx = await phoneContext(browser, viewport);
  const phone = await ctx.newPage();
  await phone.goto(url);
  await phone.locator("#join-name").fill(name);
  await phone.keyboard.press("Enter");
  await expect(phone.getByTestId("board")).toHaveAttribute("data-layout", "phone");
  await expect(phone.getByTestId("save-status")).toHaveAttribute("data-state", "saved");
  return phone;
}

async function openSceneOnPhone(phone: Page, index: number) {
  if (await phone.locator(".phone-player").count()) {
    const vp = phone.viewportSize()!;
    if (vp.width > vp.height) {
      await phone.getByTestId("dock-scenes").tap();
    } else {
      await phone.getByTestId("phone-more").tap();
      await phone.getByTestId("phone-more-sheet").getByTestId("scene-drawer").tap();
    }
    await phone.getByTestId("scene-card").nth(index).tap();
  } else {
    await phone.getByTestId("scene-drawer").tap();
    await phone.getByTestId("scene-card").nth(index).tap();
  }
  await expect(phone.locator(".phone-player")).toHaveCount(0);
  await expect(phone.locator(".p-title .ord")).toContainText(`Scene ${index + 1} of`);
}

async function seedBoard(file: unknown): Promise<string> {
  const r = await fetch(`${server.url}/api/boards/import`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(file),
  });
  expect(r.status).toBe(201);
  const { board, owner_token } = (await r.json()) as { board: string; owner_token: string };
  return `${server.url}/b/${board}#${owner_token}`;
}

const portrait = (p: Page, slot: string) => p.locator(`.tb-host .tb-player[data-slot="${slot}"]`);
const sheet = (p: Page) => p.locator(".phone-build-sheet");
const column = (p: Page) => p.locator(".phone-build-sheet [data-testid=hero-build]");
const float = (p: Page) => p.getByTestId("game-tooltip-float");

test("phone Scene single-hero build inspect, tooltips, Build order, focus/Escape, and double-tap tracking on match-loaded and matchless scenes", async ({ browser }) => {
  const url = await newBoardUrl(server, "Phone scene builds");
  const coach = await joinNew(browser, url, "Coach");
  await openAndSaveScene(coach, "129700101", 32);

  const phone = await joinPhone(browser, url, { width: 390, height: 844 });
  await openSceneOnPhone(phone, 1);

  // Compact bar hides desktop-only All builds / Retake, and exposes touch `phone-all-builds`.
  await expect(phone.getByTestId("all-builds")).toHaveCount(0);
  await expect(phone.getByTestId("retake")).toHaveCount(0);
  await expect(phone.getByTestId("phone-all-builds")).toBeVisible();
  await expect(sheet(phone)).toHaveCount(0);

  // Tapping Amber-0 portrait opens `.phone-build-sheet` with hero name, items, abilities, stats/KDA, and Build order.
  const amber0Btn = portrait(phone, "Amber-0").getByTestId("focus-hero");
  await amber0Btn.tap();
  await expect(sheet(phone)).toBeVisible();
  await expect(sheet(phone).locator(".p-sheet-head b")).toHaveText("Testhero 1");
  await expect(portrait(phone, "Amber-0")).toHaveClass(/\bbuild-open\b/);
  await expect(amber0Btn).toHaveAttribute("aria-expanded", "true");
  await expect(amber0Btn).toHaveAttribute("aria-controls", "phone-build-amber-0");
  expect(await phone.evaluate(() => !!document.querySelector(".phone-build-sheet")?.contains(document.activeElement))).toBe(true);

  await expect(column(phone).locator(`.tb-build-item[data-item-id="${INFUSER}"]`)).toBeVisible();
  await expect(column(phone).locator(".tb-build-ability")).toHaveCount(4);
  await expect(column(phone).getByTestId("stat-max-health")).toHaveClass(/\bcalc\b/);
  await expect(column(phone).getByTestId("stat-max-health")).toContainText("1232");
  await expect(column(phone).getByTestId("kda-kills")).toContainText("1");
  await expect(column(phone).getByTestId("active-effects")).toHaveCount(0);

  // Build order popover opens with readable item labels and timestamps up to t=32s (Lifesteal merged into Infuser).
  const order = column(phone).getByTestId("build-order");
  await order.locator("summary").tap();
  await expect(order).toHaveAttribute("open", "");
  await expect(order.getByTestId("build-order-row")).toHaveCount(2);
  await expect(order.locator(".tb-order-name").first()).toBeVisible();
  await expect(order).toContainText("Test Lifesteal");
  await expect(order).toContainText("Test Infuser");
  expect(await order.getByTestId("build-order-row").evaluateAll((els) => els.map((e) => `${e.getAttribute("data-kind")}:${e.getAttribute("data-item-id")}`))).toEqual([
    `bought:${LIFESTEAL}`,
    `bought:${INFUSER}`,
  ]);

  // Tapping an item opens a bounded `.gt-float` tooltip without closing the build sheet, and tapping `.gt-float` keeps the sheet open.
  await column(phone).locator(`.tb-build-item[data-item-id="${INFUSER}"]`).tap();
  await expect(float(phone)).toBeVisible();
  await expect(float(phone)).toHaveClass(/\bgt-phone-scene\b/);
  await expect(float(phone).getByTestId("game-tooltip")).toHaveAttribute("data-kind", "item");
  const tipBox1 = (await float(phone).boundingBox())!;
  const rosterBox = (await phone.locator(".tb-host").boundingBox())!;
  const barBox = (await phone.getByTestId("player").boundingBox())!;
  expect(tipBox1.x).toBeGreaterThanOrEqual(0);
  expect(tipBox1.x + tipBox1.width).toBeLessThanOrEqual(390 + 1);
  expect(tipBox1.y).toBeGreaterThanOrEqual(rosterBox.y + rosterBox.height - 1);
  expect(tipBox1.y + tipBox1.height).toBeLessThanOrEqual(barBox.y + 1);

  // Tapping inside `.gt-float` does NOT accidentally close `.phone-build-sheet`.
  await float(phone).tap({ position: { x: 20, y: 20 } });
  await expect(sheet(phone)).toBeVisible();

  // Tapping an ability switches `.gt-float` to the ability tooltip, bounded inside the viewport.
  await column(phone).locator(`[data-ability-id="${ABILITY}"]`).tap();
  await expect(float(phone)).toBeVisible();
  await expect(float(phone).getByTestId("game-tooltip")).toHaveAttribute("data-kind", "ability");
  const tipBox2 = (await float(phone).boundingBox())!;
  expect(tipBox2.x).toBeGreaterThanOrEqual(0);
  expect(tipBox2.x + tipBox2.width).toBeLessThanOrEqual(390 + 1);
  expect(tipBox2.y).toBeGreaterThanOrEqual(rosterBox.y + rosterBox.height - 1);
  expect(tipBox2.y + tipBox2.height).toBeLessThanOrEqual(barBox.y + 1);

  // Single-layer Escape: first Escape dismisses tooltip only; second Escape dismisses sheet and restores focus to opener.
  await phone.keyboard.press("Escape");
  await expect(float(phone)).toHaveCount(0);
  await expect(sheet(phone)).toBeVisible();
  await phone.keyboard.press("Escape");
  await expect(sheet(phone)).toHaveCount(0);
  await expect(amber0Btn).toBeFocused();

  // Switching between portraits (hero 6 is omitted from `cards: true` pack -> falls back cleanly to "Archmother 6").
  await amber0Btn.tap();
  await expect(sheet(phone).locator(".p-sheet-head b")).toHaveText("Testhero 1");
  const sapph5Btn = portrait(phone, "Sapphire-5").getByTestId("focus-hero");
  await sapph5Btn.tap();
  await expect(sheet(phone).locator(".p-sheet-head b")).toHaveText("Archmother 6");
  await expect(column(phone).locator(".tb-build-item")).toHaveCount(12);
  await expect(portrait(phone, "Amber-0")).not.toHaveClass(/\bbuild-open\b/);
  await expect(portrait(phone, "Sapphire-5")).toHaveClass(/\bbuild-open\b/);

  // Tapping same portrait (> 350ms after opening, so it's a single tap rather than double-tap track) toggles closed.
  await phone.waitForTimeout(400);
  await sapph5Btn.tap();
  await expect(sheet(phone)).toHaveCount(0);
  await expect(sapph5Btn).toHaveAttribute("aria-expanded", "false");
  await expect(phone.getByTestId("track-chip")).toHaveCount(0);

  // Close button (`×`) closes and restores focus.
  await amber0Btn.tap();
  await expect(sheet(phone)).toBeVisible();
  await phone.getByTestId("p-build-close").tap();
  await expect(sheet(phone)).toHaveCount(0);
  await expect(amber0Btn).toBeFocused();

  // Tap outside (on the map) closes the sheet cleanly.
  await amber0Btn.tap();
  await expect(sheet(phone)).toBeVisible();
  await phone.locator(".p-map").tap({ position: { x: 40, y: 40 } });
  await expect(sheet(phone)).toHaveCount(0);

  // Double-tapping a portrait toggles camera tracking cleanly without leaving `.phone-build-sheet` stuck open.
  await amber0Btn.dblclick();
  await expect(phone.getByTestId("track-chip")).toBeVisible();
  await expect(sheet(phone)).toHaveCount(0);
  // Opening the sheet while tracking, then pressing Escape, dismisses ONLY the sheet (not tracking), then next Escape stops tracking.
  await amber0Btn.tap();
  await expect(sheet(phone)).toBeVisible();
  await phone.keyboard.press("Escape");
  await expect(sheet(phone)).toHaveCount(0);
  await expect(phone.getByTestId("track-chip")).toBeVisible();
  await phone.keyboard.press("Escape");
  await expect(phone.getByTestId("track-chip")).toHaveCount(0);

  // Export and re-import as a matchless `.mapcro` board (`matches = []`): works identically above `.p-nav` with no `.pl-bar`.
  const [, boardId, ownerToken] = /\/b\/([^#]+)#(.+)$/.exec(url)!;
  const exported = (await (
    await fetch(`${server.url}/api/boards/${boardId}/export`, { headers: { authorization: `Bearer ${ownerToken}` } })
  ).json()) as { matches: number[] };
  exported.matches = [];
  const matchlessUrl = await seedBoard(exported);
  const matchlessPhone = await joinPhone(browser, matchlessUrl, { width: 390, height: 844 }, "ImportedReader");
  await matchlessPhone.getByTestId("p-next").tap();
  await expect(matchlessPhone.getByTestId("player")).toHaveCount(0);
  await expect(matchlessPhone.getByTestId("phone-all-builds")).toBeVisible();
  await checkPhoneLayout(matchlessPhone);

  await portrait(matchlessPhone, "Amber-0").getByTestId("focus-hero").tap();
  await expect(sheet(matchlessPhone)).toBeVisible();
  const shBox = (await sheet(matchlessPhone).boundingBox())!;
  const navBox = (await matchlessPhone.locator(".p-nav").boundingBox())!;
  const mRoster = (await matchlessPhone.locator(".tb-host").boundingBox())!;
  expect(shBox.y).toBeGreaterThanOrEqual(mRoster.y + mRoster.height - 1);
  expect(shBox.y + shBox.height).toBeLessThanOrEqual(navBox.y + 1);
  await column(matchlessPhone).locator(`.tb-build-item[data-item-id="${INFUSER}"]`).tap();
  await expect(float(matchlessPhone)).toBeVisible();
  const mTip = (await float(matchlessPhone).boundingBox())!;
  expect(mTip.y).toBeGreaterThanOrEqual(mRoster.y + mRoster.height - 1);
  expect(mTip.y + mTip.height).toBeLessThanOrEqual(navBox.y + 1);
  await checkPhoneLayout(matchlessPhone);
  await matchlessPhone.keyboard.press("Escape");
  await expect(float(matchlessPhone)).toHaveCount(0);

  // Matchless `details.map-layers[open]` <-> `PhoneBuildSheet` mutual exclusion (both directions).
  const matchlessLayers = matchlessPhone.locator("details.map-layers");
  await matchlessPhone.getByTestId("map-layers-toggle").tap();
  await expect(matchlessLayers).toHaveAttribute("open", "");
  await expect(sheet(matchlessPhone)).toHaveCount(0);
  await matchlessPhone.getByTestId("phone-all-builds").tap();
  await expect(sheet(matchlessPhone)).toBeVisible();
  await expect(matchlessLayers).not.toHaveAttribute("open", "");
  await matchlessPhone.getByTestId("map-layers-toggle").tap();
  await expect(matchlessLayers).toHaveAttribute("open", "");
  await expect(sheet(matchlessPhone)).toHaveCount(0);
  await portrait(matchlessPhone, "Amber-0").getByTestId("focus-hero").tap();
  await expect(sheet(matchlessPhone)).toBeVisible();
  await expect(matchlessLayers).not.toHaveAttribute("open", "");

  await matchlessPhone.context().close();
  await phone.context().close();
  await coach.context().close();
});

test("All builds 12-row sheet, row-to-hero selection, and hero-swap (!holdsBuild) invalidation", async ({ browser }) => {
  const url = await newBoardUrl(server, "All builds phone");
  const coach = await joinNew(browser, url, "Coach");
  await openAndSaveScene(coach, "129700102", 32);

  const phone = await joinPhone(browser, url, { width: 390, height: 844 });
  await openSceneOnPhone(phone, 1);

  const allBtn = phone.getByTestId("phone-all-builds");
  await expect(allBtn).toHaveAttribute("aria-controls", "phone-all-builds-list");
  await allBtn.tap();
  await expect(allBtn).toHaveAttribute("aria-expanded", "true");
  await expect(allBtn).toHaveAttribute("aria-pressed", "true");
  await expect(sheet(phone)).toBeVisible();
  await expect(sheet(phone).locator(".p-sheet-head b")).toHaveText("All builds");
  await expect(phone.getByTestId("all-builds-list")).toBeVisible();
  await expect(phone.getByTestId("all-builds-head")).toContainText("K / D / A");
  await expect(phone.getByTestId("all-builds-head")).toContainText("Souls");

  const rows = phone.getByTestId("all-builds-row");
  await expect(rows).toHaveCount(12);
  // Amber-1 died at 30s and is still dead at 32s: dead badge + 1 death in K/D/A, formatted souls, and item icon.
  const amber1Row = phone.locator('[data-testid=all-builds-row][data-slot="Amber-1"]');
  await expect(amber1Row.locator(".tb-player")).toHaveClass(/\bdead\b/);
  await expect(amber1Row.locator(".phone-row-kda")).toHaveText("2 / 1 / 2");
  await expect(amber1Row.locator(".phone-row-souls")).toHaveText("1,350");
  await expect(amber1Row.locator(".phone-row-items img")).toHaveCount(1);
  // Regression (Pass 009 Finding #1): `.phone-build-sheet.pack-art` must inherit `artCss()`
  // `--tb-display: block` and `mask-image: url(tb-mask)` so hero card portraits render visibly.
  await expect(sheet(phone)).toHaveClass(/\bpack-art\b/);
  const portraitArt = await amber1Row.locator(".tb-img.hero-card").evaluate((el) => {
    const cs = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return {
      display: cs.display,
      mask: cs.maskImage !== "none" || cs.webkitMaskImage !== "none",
      bg: cs.backgroundImage !== "none",
      w: rect.width,
      h: rect.height,
    };
  });
  expect(portraitArt.display, "All builds portrait card must be displayed when pack has tb-mask").toBe("block");
  expect(portraitArt.mask, "All builds portrait card must receive tb-mask").toBe(true);
  expect(portraitArt.bg, "All builds portrait card must receive hero card background").toBe(true);
  expect(portraitArt.w, "All builds portrait card must have non-zero width").toBeGreaterThan(20);
  expect(portraitArt.h, "All builds portrait card must have non-zero height").toBeGreaterThan(20);

  // Sapphire-5 holds 12 item icons in the All builds row.
  const sapph5Row = phone.locator('[data-testid=all-builds-row][data-slot="Sapphire-5"]');
  await expect(sapph5Row.locator(".phone-row-items img")).toHaveCount(12);
  await checkPhoneLayout(phone);

  // Tapping a row switches straight to that hero's single-hero BuildColumn and focuses the hero.
  const sapph2Row = phone.locator('[data-testid=all-builds-row][data-slot="Sapphire-2"]');
  await sapph2Row.scrollIntoViewIfNeeded();
  await sapph2Row.tap();
  await expect(allBtn).toHaveAttribute("aria-expanded", "false");
  await expect(sheet(phone).locator(".p-sheet-head b")).toHaveText("Testhero 3");
  await expect(column(phone)).toBeVisible();
  await expect(portrait(phone, "Sapphire-2")).toHaveClass(/\bbuild-open\b/);

  // Start camera tracking on Amber-0, then inspect Sapphire-2 so tracking is active when Sapphire-2 is invalidated.
  await portrait(phone, "Amber-0").getByTestId("focus-hero").dblclick();
  await expect(phone.getByTestId("track-chip")).toBeVisible();
  await portrait(phone, "Sapphire-2").getByTestId("focus-hero").tap();
  await expect(sheet(phone).locator(".p-sheet-head b")).toHaveText("Testhero 3");
  await expect(portrait(phone, "Sapphire-2")).toHaveClass(/\bbuild-open\b/);

  // Hero-swap invalidation (`!holdsBuild`): Coach swaps Sapphire-2's hero on Scene 2 -> phone's open build closes cleanly!
  await coach.locator('.tb-player[data-slot="Sapphire-2"]').click({ button: "right", position: { x: 20, y: 30 } });
  await coach.getByTestId("hero-menu").getByRole("menuitem", { name: "Change hero…" }).click();
  await coach.locator('.hero-cell[data-hero="Testhero 7"]').click();
  await expect(coach.getByTestId("save-status")).toHaveAttribute("data-state", "saved");

  await expect(sheet(phone)).toHaveCount(0);
  // Regression (a): a single Escape immediately stops camera tracking after `!holdsBuild` swap (never swallowed by stale openBuild).
  await phone.keyboard.press("Escape");
  await expect(phone.getByTestId("track-chip")).toHaveCount(0);

  // Regression (b): tapping `match-play` after `!holdsBuild` invalidation does not ghost-reopen a build sheet in Player.
  await phone.getByTestId("match-play").tap();
  await expect(phone.locator(".phone-player")).toHaveCount(1);
  await expect(sheet(phone)).toHaveCount(0);
  await openSceneOnPhone(phone, 1);

  // Tapping Sapphire-2's portrait focuses the hero without opening an empty sheet.
  await portrait(phone, "Sapphire-2").getByTestId("focus-hero").tap();
  await expect(sheet(phone)).toHaveCount(0);
  // If another hero's build is open, tapping `!holdsBuild` Sapphire-2 closes the open sheet cleanly.
  await portrait(phone, "Amber-0").getByTestId("focus-hero").tap();
  await expect(sheet(phone)).toBeVisible();
  await portrait(phone, "Sapphire-2").getByTestId("focus-hero").tap();
  await expect(sheet(phone)).toHaveCount(0);

  // In All builds, the swapped hero's row is cleanly disabled with "—" K/D/A and zero stale item icons, while the other 11 work.
  await allBtn.tap();
  await expect(rows).toHaveCount(12);
  await expect(sapph2Row).toBeDisabled();
  await expect(sapph2Row.locator(".phone-row-kda")).toHaveText("—");
  await expect(sapph2Row.locator(".phone-row-items img")).toHaveCount(0);
  await expect(phone.locator("[data-testid=all-builds-row]:not(:disabled)")).toHaveCount(11);
  await checkPhoneLayout(phone);

  await phone.context().close();
  await coach.context().close();
});

const VIEWPORTS = [
  { width: 344, height: 615 },
  { width: 360, height: 800 },
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 615, height: 344 },
  { width: 844, height: 390 },
] as const;

test("multi-viewport layout, FM-130 zero-overflow, sheet bounds, internal scroll, and >= 44×44 touch targets across phones and tablets", async ({ browser }) => {
  const boardLink = await newBoardUrl(server, "Viewport audit");
  const [, boardId, ownerToken] = /\/b\/([^#]+)#(.+)$/.exec(boardLink)!;
  // Mount inside a Session (with Feedback enabled too) so `.p-top` carries maximum real-world chrome (`Games` + `Can edit` + `Feedback`).
  const res = await fetch(`${server.url}/api/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Playoffs Prep", board: boardId, board_token: ownerToken }),
  });
  expect(res.status).toBe(201);
  const sess = (await res.json()) as { session: string; owner_token: string };
  const sessionUrl = `${server.url}/s/${sess.session}#${sess.owner_token}`;

  const coach = await joinNew(browser, sessionUrl, "Coach");
  await openAndSaveScene(coach, "129700103", 32);
  await coach.getByTestId("scene-name").click();
  await coach.getByTestId("scene-name-input").fill("Mid-Boss contest rotation and split push setup across Sapphire");
  await coach.getByTestId("scene-name-input").press("Enter");
  await expect(coach.getByTestId("save-status")).toHaveAttribute("data-state", "saved");

  for (const vp of VIEWPORTS) {
    const phone = await joinPhone(browser, sessionUrl, vp, `V${vp.width}x${vp.height}`);
    await openSceneOnPhone(phone, 1);

    // 1. Initial phone Scene load: 0 px horizontal overflow, FM-130 0 px vertical overflow on upright phones/tablets, >= 44×44 targets.
    await checkPhoneLayout(phone);
    expect(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${vp.width}×${vp.height} scrollWidth`).toBe(true);
    // Measure title, first portrait disc, and All builds trigger atomically in one layout frame
    // so Firefox's async post-tap smooth scroll cannot skew separate boundingBox() IPC calls.
    const headGeom = await phone.evaluate(() => {
      const h1 = document.querySelector<HTMLElement>(".p-title h1")!;
      const disc = document.querySelector<HTMLElement>(".tb-host .tb-disc")!;
      const allBtn = document.querySelector<HTMLElement>("[data-testid=phone-all-builds]")!;
      const hr = h1.getBoundingClientRect();
      const dr = disc.getBoundingClientRect();
      const ar = allBtn.getBoundingClientRect();
      return {
        h1: { x: hr.left, y: hr.top, width: hr.width, height: hr.height, bottom: hr.bottom, right: hr.right },
        disc: { y: dr.top },
        allBtn: { x: ar.left, y: ar.top, width: ar.width, height: ar.height, right: ar.right },
        truncated: h1.scrollWidth > h1.clientWidth,
      };
    });
    expect(headGeom.h1.bottom, `${vp.width}×${vp.height} h1 clear of portraits`).toBeLessThanOrEqual(headGeom.disc.y + 0.5);
    expect(headGeom.h1.height, `${vp.width}×${vp.height} h1 single-line truncated`).toBeLessThanOrEqual(26);
    expect(headGeom.h1.right, `${vp.width}×${vp.height} h1 clear of All builds`).toBeLessThanOrEqual(headGeom.allBtn.x + 0.5);
    if (vp.width <= 390) {
      expect(headGeom.truncated, `${vp.width}×${vp.height} long title ellipsis`).toBe(true);
    }
    expect(headGeom.allBtn.width, `${vp.width}×${vp.height} All builds width`).toBeGreaterThanOrEqual(43.9);
    expect(headGeom.allBtn.height, `${vp.width}×${vp.height} All builds height`).toBeGreaterThanOrEqual(43.9);
    expect(headGeom.allBtn.right, `${vp.width}×${vp.height} All builds right`).toBeLessThanOrEqual(vp.width + 1);

    if (vp.height >= 800 && vp.width < vp.height) {
      expect(await phone.evaluate(() => document.documentElement.scrollHeight <= innerHeight), `${vp.width}×${vp.height} FM-130 vertical overflow`).toBe(true);
      const navBox = (await phone.locator(".p-nav").boundingBox())!;
      expect(navBox.y + navBox.height, `${vp.width}×${vp.height} p-nav above fold`).toBeLessThanOrEqual(vp.height + 1);
    }

    // 2. Single-hero 12-item build (`Sapphire-5`) + `Build order` open: sheet bounded inside viewport with internal scroll.
    await portrait(phone, "Sapphire-5").getByTestId("focus-hero").tap();
    await expect(sheet(phone)).toBeVisible();
    await checkPhoneLayout(phone);

    // Also test tooltip bounds on Amber-0 (`INFUSER` has a rich multi-section tooltip).
    await portrait(phone, "Amber-0").getByTestId("focus-hero").tap();
    await column(phone).locator(`.tb-build-item[data-item-id="${INFUSER}"]`).tap();
    await expect(float(phone)).toBeVisible();
    const tipBox = (await float(phone).boundingBox())!;
    expect(tipBox.x, `${vp.width}×${vp.height} tip left`).toBeGreaterThanOrEqual(0);
    expect(tipBox.x + tipBox.width, `${vp.width}×${vp.height} tip right`).toBeLessThanOrEqual(vp.width + 1);
    expect(tipBox.y, `${vp.width}×${vp.height} tip top`).toBeGreaterThanOrEqual(0);
    expect(tipBox.y + tipBox.height, `${vp.width}×${vp.height} tip bottom`).toBeLessThanOrEqual(vp.height + 1);
    await phone.keyboard.press("Escape");
    await expect(float(phone)).toHaveCount(0);

    // Open Build order so content overflows on short viewports and verifies internal scrolling + bounds.
    await column(phone).getByTestId("build-order").locator("summary").tap();
    const bounds = await phone.evaluate(() => {
      const sh = document.querySelector<HTMLElement>(".phone-build-sheet")!;
      const scroller = sh.querySelector<HTMLElement>(".phone-build-content")!;
      const roster = document.querySelector<HTMLElement>(".phone .tb-host")!;
      const bottom = document.querySelector<HTMLElement>(".phone .pl-bar") ?? document.querySelector<HTMLElement>(".phone .p-nav")!;
      const sr = sh.getBoundingClientRect();
      const rr = roster.getBoundingClientRect();
      const br = bottom.getBoundingClientRect();
      const bottomLimit = br.top < innerHeight ? br.top : innerHeight;
      return {
        left: sr.left,
        right: sr.right,
        top: sr.top,
        bottom: sr.bottom,
        rosterBottom: rr.bottom,
        bottomLimit,
        vw: innerWidth,
        vh: innerHeight,
        overflowY: getComputedStyle(scroller).overflowY,
      };
    });
    expect(bounds.left, `${vp.width}×${vp.height} sheet left`).toBeGreaterThanOrEqual(-1);
    expect(bounds.right, `${vp.width}×${vp.height} sheet right`).toBeLessThanOrEqual(bounds.vw + 1);
    expect(bounds.top, `${vp.width}×${vp.height} sheet below roster`).toBeGreaterThanOrEqual(Math.min(bounds.rosterBottom - 1, bounds.bottomLimit - 97));
    expect(bounds.bottom, `${vp.width}×${vp.height} sheet above bottom chrome`).toBeLessThanOrEqual(bounds.bottomLimit + 1);
    expect(bounds.overflowY).toBe("auto");
    await checkPhoneLayout(phone);

    // 3. `All builds` 12-row list: bounded inside viewport, scrolls internally, all controls >= 44×44.
    await phone.getByTestId("phone-all-builds").tap();
    await expect(phone.getByTestId("all-builds-list")).toBeVisible();
    await checkPhoneLayout(phone);
    const listScroll = await phone.getByTestId("all-builds-list").evaluate((el) => {
      el.scrollTo(0, el.scrollHeight);
      return { scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, scrollTop: el.scrollTop };
    });
    expect(listScroll.scrollHeight).toBeGreaterThan(0);
    if (listScroll.scrollHeight > listScroll.clientHeight + 2) {
      expect(listScroll.scrollTop, `${vp.width}×${vp.height} internal scroll moves`).toBeGreaterThan(0);
    }
    if (vp.width === 615 && vp.height === 344) {
      // Scrolling `.pl-bar` into view on 344 px-tall landscape clamps `--scene-sheet-bottom` so usable sheet height stays >= 118 px.
      await phone.evaluate(() => window.scrollTo(0, 120));
      await expect
        .poll(() =>
          phone.evaluate(() => {
            const sh = document.querySelector<HTMLElement>(".phone-build-sheet")!;
            const rr = document.querySelector<HTMLElement>(".phone .tb-host")!.getBoundingClientRect();
            const sr = sh.getBoundingClientRect();
            return sr.height >= 118 && sr.top >= Math.max(7, rr.bottom - 1);
          }),
        )
        .toBe(true);
      await phone.evaluate(() => window.scrollTo(0, 0));
    }
    await phone.getByTestId("p-build-close").tap();
    await expect(sheet(phone)).toHaveCount(0);

    await phone.context().close();
  }

  await coach.context().close();
});

test("sheet mutual exclusion, scene/mode transitions, and presenter -> phone follower live build mirroring", async ({ browser }) => {
  const boardLink = await newBoardUrl(server, "Sheet coordination");
  const [, boardId, ownerToken] = /\/b\/([^#]+)#(.+)$/.exec(boardLink)!;
  const res = await fetch(`${server.url}/api/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Coordination Session", board: boardId, board_token: ownerToken }),
  });
  const sess = (await res.json()) as { session: string; owner_token: string };
  const sessionUrl = `${server.url}/s/${sess.session}#${sess.owner_token}`;

  const coach = await joinNew(browser, sessionUrl, "Coach");
  await openAndSaveScene(coach, "129700104", 32);

  const phone = await joinPhone(browser, sessionUrl, { width: 390, height: 844 }, "CoordPhone");
  await openSceneOnPhone(phone, 1);

  // 1. Build sheet <-> Map layers sheet mutual exclusion.
  await portrait(phone, "Amber-0").getByTestId("focus-hero").tap();
  await expect(sheet(phone)).toBeVisible();
  await phone.getByTestId("phone-layers").tap();
  await expect(phone.getByTestId("phone-layers-sheet")).toBeVisible();
  await expect(sheet(phone)).toHaveCount(0);
  // Reverse: tapping portrait while Map layers is open closes Map layers and focuses build sheet.
  await portrait(phone, "Amber-0").getByTestId("focus-hero").tap();
  await expect(sheet(phone)).toBeVisible();
  await expect(phone.getByTestId("phone-layers-sheet")).toHaveCount(0);
  expect(await phone.evaluate(() => !!document.querySelector(".phone-build-sheet")?.contains(document.activeElement))).toBe(true);

  // 2. Build sheet <-> More sheet mutual exclusion.
  await phone.getByTestId("phone-more").tap();
  await expect(phone.getByTestId("phone-more-sheet")).toBeVisible();
  await expect(sheet(phone)).toHaveCount(0);
  await phone.getByTestId("phone-all-builds").tap();
  await expect(phone.getByTestId("all-builds-list")).toBeVisible();
  await expect(phone.getByTestId("phone-more-sheet")).toHaveCount(0);

  // 3. Build sheet <-> Scenes drawer mutual exclusion.
  await phone.getByTestId("scene-drawer").tap();
  await expect(phone.getByTestId("scene-tree")).toBeVisible();
  await expect(sheet(phone)).toHaveCount(0);
  await phone.getByTestId("scene-drawer-close").tap();
  await expect(phone.getByTestId("scene-tree")).toHaveCount(0);

  // 4. Build sheet <-> Session Games sheet mutual exclusion.
  await phone.getByTestId("phone-all-builds").tap();
  await expect(sheet(phone)).toBeVisible();
  await phone.getByTestId("games-open").tap();
  await expect(phone.getByTestId("games-sheet")).toBeVisible();
  await expect(sheet(phone)).toHaveCount(0);
  await phone.keyboard.press("Escape");
  await expect(phone.getByTestId("games-sheet")).toHaveCount(0);

  // 5. Switching to Scene 1 (`!snap().builds`) clears stale build view-state; flipping back to Scene 2 or into Player never ghost-reopens.
  await portrait(phone, "Amber-0").getByTestId("focus-hero").tap();
  await expect(sheet(phone)).toBeVisible();
  await phone.getByTestId("p-prev").tap();
  await expect(phone.getByTestId("phone-all-builds")).toHaveCount(0);
  await expect(sheet(phone)).toHaveCount(0);
  await phone.getByTestId("p-next").tap();
  await expect(phone.getByTestId("phone-all-builds")).toBeVisible();
  await expect(sheet(phone)).toHaveCount(0);
  await phone.getByTestId("match-play").tap();
  await expect(phone.locator(".phone-player")).toHaveCount(1);
  await expect(sheet(phone)).toHaveCount(0);
  await phone.context().close();

  // 6. Presenter -> Phone Follower live build mirroring, local override + re-sync, and stop-on-navigation.
  const desktopViewer = await joinNew(browser, boardLink, "Helper");
  await desktopViewer.getByTestId("follow-Coach").click();

  const follower = await joinPhone(browser, await viewLink(server.url, boardLink), { width: 390, height: 844 }, "Follower");
  await follower.getByTestId("follow-presenter").tap();
  await expect(follower.getByTestId("follow-chip")).toContainText("Following Coach");
  await expect(follower.locator(".p-title .ord")).toContainText("Scene 2 of 2");
  await expect(sheet(follower)).toHaveCount(0);

  // Presenter opens Amber-3 -> phone follower opens `.phone-build-sheet` for Amber-3 (`Testhero 4`).
  await coach.locator('.tb-player[data-slot="Amber-3"] [data-testid=focus-hero]').click();
  await expect(sheet(follower)).toBeVisible();
  await expect(sheet(follower).locator(".p-sheet-head b")).toHaveText("Testhero 4");
  await expect(portrait(follower, "Amber-3")).toHaveClass(/\bbuild-open\b/);

  // Presenter opens Build order -> phone follower mirrors Build order open!
  await coach.getByTestId("build-order").locator("summary").click();
  await expect(column(follower).getByTestId("build-order")).toHaveAttribute("open", "");

  // Presenter switches to All builds -> phone follower mirrors 12-row `all-builds-list`!
  await coach.getByTestId("all-builds").click();
  await expect(follower.getByTestId("all-builds-list")).toBeVisible();
  await expect(follower.getByTestId("phone-all-builds")).toHaveAttribute("aria-expanded", "true");

  // Presenter closes builds -> phone follower closes `.phone-build-sheet`.
  await coach.keyboard.press("Escape");
  await expect(sheet(follower)).toHaveCount(0);

  // Follower local build peek (`Override::Local` per spec §8) stays local until presenter's next panel change, while a `stop` action (`p-prev`) stops following cleanly.
  await portrait(follower, "Amber-0").getByTestId("focus-hero").tap();
  await expect(sheet(follower).locator(".p-sheet-head b")).toHaveText("Testhero 1");
  await expect(follower.getByTestId("stop-following")).toHaveCount(1);
  await coach.locator('.tb-player[data-slot="Sapphire-1"] [data-testid=focus-hero]').click();
  await expect(sheet(follower).locator(".p-sheet-head b")).toHaveText("Testhero 2");

  // With a modal open on the follower (`Feedback`), a remote presenter switching builds must never steal focus from the modal (`!modalOpen()`).
  await follower.getByTestId("feedback-open").tap();
  const feedbackInput = follower.getByTestId("feedback-title");
  await expect(feedbackInput).toBeFocused();
  await coach.locator('.tb-player[data-slot="Amber-4"] [data-testid=focus-hero]').click();
  await expect(sheet(follower).locator(".p-sheet-head b")).toHaveText("Testhero 5");
  await expect(feedbackInput).toBeFocused();
  await follower.keyboard.press("Escape");
  await expect(feedbackInput).toHaveCount(0);

  // Dynamic `.p-follow` mount & unmount while `PhoneBuildSheet` stays open: `MutationObserver` updates `--scene-sheet-top` so sheet never overlaps portraits.
  await desktopViewer.getByTestId("stop-following").click();
  await follower.getByTestId("stop-following").tap();
  await expect(follower.locator(".p-follow")).toHaveCount(0);
  await portrait(follower, "Amber-0").getByTestId("focus-hero").tap();
  await expect(sheet(follower)).toBeVisible();
  // `desktopViewer` follows Coach -> `.p-follow` mounts above `.p-title` / `.tb-host` on `follower` while `sheet(follower)` stays open!
  await desktopViewer.getByTestId("follow-Coach").click();
  await expect(follower.locator(".p-follow")).toBeVisible();
  await expect
    .poll(() =>
      follower.evaluate(() => {
        const sh = document.querySelector<HTMLElement>(".phone-build-sheet");
        const rr = document.querySelector<HTMLElement>(".phone .tb-host")?.getBoundingClientRect();
        return !!sh && !!rr && sh.getBoundingClientRect().top >= rr.bottom - 1;
      }),
    )
    .toBe(true);
  // `desktopViewer` stops following -> `.p-follow` unmounts while `sheet(follower)` stays open!
  await desktopViewer.getByTestId("stop-following").click();
  await expect(follower.locator(".p-follow")).toHaveCount(0);
  await expect
    .poll(() =>
      follower.evaluate(() => {
        const sh = document.querySelector<HTMLElement>(".phone-build-sheet");
        const rr = document.querySelector<HTMLElement>(".phone .tb-host")?.getBoundingClientRect();
        return !!sh && !!rr && sh.getBoundingClientRect().top >= rr.bottom - 1;
      }),
    )
    .toBe(true);
  await follower.getByTestId("p-build-close").tap();
  await expect(sheet(follower)).toHaveCount(0);

  await desktopViewer.getByTestId("follow-Coach").click();
  await follower.getByTestId("follow-presenter").tap();
  await expect(follower.getByTestId("follow-chip")).toContainText("Following Coach");
  await follower.getByTestId("p-prev").tap();
  await expect(follower.getByTestId("toast")).toContainText("Stopped following Coach");

  await follower.context().close();
  await desktopViewer.context().close();
  await coach.context().close();
});
