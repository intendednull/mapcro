// Wave 7A (ux-trial-neon-2) E2E coverage for TD-46 Instant Chrome Hover Tips.
// Synthetic fixtures only: no game art, account ids, or real player names.

import { createServer } from "node:http";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, type Locator, type Page, expect, test } from "./fixtures";
import { joinNew, revealControls } from "./helpers";
import { checkPhoneLayout, phoneContext } from "./phone-layout";
import { Server, newBoardUrl } from "./server";
import { ABILITY, EXTRA_ITEM, INFUSER, ULT, pack, timeline } from "./tooltip-fixture";

const queue = mkdtempSync(join(tmpdir(), "mapcro-e2e-ux-trial-neon-2-"));
let upstream: ReturnType<typeof createServer>;
let server: Server;

test.beforeAll(async () => {
  upstream = createServer((_req, res) => {
    res.writeHead(404);
    res.end("{}");
  });
  await new Promise<void>((ok) => upstream.listen(0, "127.0.0.1", ok));
  const port = (upstream.address() as { port: number }).port;
  server = new Server(pack({ cards: true, items: 1 }), {
    MATCH_API_BASE: `http://127.0.0.1:${port}`,
    REPLAY_DIR: queue,
    REPLAY_PER_CLIENT_PER_HOUR: "100",
    CREATE_PER_HOUR: "1000",
  });
  await server.start();
});

test.afterAll(() => {
  server.stop();
  upstream.close();
});

const answered = new Set<string>();
async function openReplay(p: Page, id: string, mutate?: (tl: ReturnType<typeof timeline>) => void) {
  await p.getByTestId("mode-player").click();
  await revealControls(p, "match-id");
  await p.getByTestId("match-id").fill(id);
  await p.getByTestId("match-load").click();
  await p.getByTestId("match-file").setInputFiles({
    name: `${id}.dem`,
    mimeType: "application/octet-stream",
    buffer: Buffer.concat([Buffer.from("PBDEMS2\0", "binary"), Buffer.alloc(4096)]),
  });
  let job = "";
  await expect
    .poll(() => (job = readdirSync(join(queue, "inbox")).find((f) => f.startsWith(`${id}-`) && f.endsWith(".dem") && !answered.has(f)) ?? ""))
    .not.toBe("");
  answered.add(job);
  const tl = timeline(id);
  mutate?.(tl);
  writeFileSync(join(queue, "outbox", job.replace(/\.dem$/, ".json")), JSON.stringify(tl));
  await expect(p.getByTestId("match-tier")).toHaveText("Full replay");
}

const chromeTip = (p: Page) => p.getByTestId("chrome-tip");
const gameTip = (p: Page) => p.getByTestId("game-tooltip-float");

async function parkMouse(p: Page) {
  await p.mouse.move(4, 300);
  await expect(chromeTip(p)).toHaveCount(0);
}

/** Measure ms from pointerover reaching `target` to `[data-testid=chrome-tip]` becoming visible with `text`. */
async function msToShowChromeTip(p: Page, target: Locator, text: string): Promise<number> {
  await parkMouse(p);
  await target.evaluate((el, want) => {
    const w = window as unknown as { __ctOver: number | undefined; __ctShown: number | undefined };
    w.__ctOver = undefined;
    w.__ctShown = undefined;
    el.addEventListener("pointerover", () => { w.__ctOver ??= performance.now(); }, { once: true });
    const check = () => {
      const f = document.querySelector<HTMLElement>("[data-testid=chrome-tip]");
      if (w.__ctOver != null && w.__ctShown == null && f && f.style.visibility !== "hidden" && f.textContent?.trim() === want) {
        w.__ctShown = performance.now();
        mo.disconnect();
      }
    };
    const mo = new MutationObserver(check);
    mo.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  }, text);
  await target.hover();
  let ms: number | null = null;
  await expect
    .poll(async () => {
      ms = await p.evaluate(() => {
        const w = window as unknown as { __ctOver: number | undefined; __ctShown: number | undefined };
        return w.__ctOver != null && w.__ctShown != null ? w.__ctShown - w.__ctOver : null;
      });
      return ms;
    })
    .not.toBeNull();
  return ms!;
}

/** Assert the visible chrome-tip stays cleanly within `[8, vw - 8]` × `[8, vh - 8]`. */
async function expectClampedInViewport(p: Page, label: string) {
  const tip = chromeTip(p);
  await expect(tip, label).toBeVisible();
  const box = (await tip.boundingBox())!;
  const vp = await p.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
  expect(box.x, `${label} left`).toBeGreaterThanOrEqual(7.5);
  expect(box.y, `${label} top`).toBeGreaterThanOrEqual(7.5);
  expect(box.x + box.width, `${label} right`).toBeLessThanOrEqual(vp.w - 7.5);
  expect(box.y + box.height, `${label} bottom`).toBeLessThanOrEqual(vp.h - 7.5);
  return box;
}

async function createTwoTabSession(browser: Browser) {
  const first = await newBoardUrl(server, "Game 1");
  const second = await newBoardUrl(server, "Game 2");
  const [, boardId, boardToken] = /\/b\/([^#]+)#(.+)$/.exec(first)!;
  const res = await fetch(`${server.url}/api/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Hover Trial", board: boardId, board_token: boardToken }),
  });
  const s = (await res.json()) as { session: string; owner_token: string };
  const url = `${server.url}/s/${s.session}#${s.owner_token}`;
  const page = await joinNew(browser, url, "Coach");
  await page.getByTestId("add-game").click();
  await page.getByTestId("add-paste").fill(second);
  await page.getByTestId("add-paste-go").click();
  await expect(page.getByTestId("game-tab")).toHaveCount(2);
  await page.getByTestId("game-tab").nth(0).click();
  await expect(page.getByTestId("save-status")).toHaveAttribute("data-state", "saved");
  return { page, url };
}

test("instant chrome tips appear across Toolbar, Header, TopBar, Session tabs, Player transport and MapControls with zero native title attrs", async ({ browser }) => {
  const { page } = await createTwoTabSession(browser);
  await openReplay(page, "129000201");

  // Zero native HTML `title` attributes anywhere on the rendered document.
  const nativeTitles = await page.evaluate(() =>
    [...document.querySelectorAll("[title]")].map((el) => `${el.tagName}:${el.getAttribute("data-testid") ?? el.className}`),
  );
  expect(nativeTitles).toEqual([]);

  // Toolbar: instant appearance + formatted keycap badge while textContent stays exact.
  const drawMs = await msToShowChromeTip(page, page.getByTestId("tool-draw"), "Draw [E]");
  expect(drawMs).toBeLessThan(80);
  await expect(chromeTip(page)).toHaveAttribute("role", "tooltip");
  await expect(chromeTip(page).locator(".chrome-tip-key")).toHaveText(["E"]);

  await page.getByTestId("comments-toggle").hover();
  await expect(chromeTip(page)).toHaveText("Comments");

  // Header controls: Home (top-left) flips below cleanly; Saved status & avatar show instant tips.
  await page.getByTestId("home").hover();
  await expect(chromeTip(page)).toHaveText("Home");
  await expect(chromeTip(page)).toHaveAttribute("data-placement", "bottom");
  await expectClampedInViewport(page, "header home");

  await page.getByTestId("save-status").hover();
  await expect(chromeTip(page)).toHaveText("Saved");

  await page.locator('[data-testid="avatars"] .av').first().hover();
  await expect(chromeTip(page)).toHaveText("Coach");

  // Session strip tabs & remove button.
  await page.getByTestId("game-tab").nth(1).hover();
  await expect(chromeTip(page)).toHaveText("Game 2");

  // TopBar: portrait focus & All builds.
  await page.locator('.tb-player[data-slot="Amber-0"] [data-testid="focus-hero"]').hover();
  await expect(chromeTip(page)).toHaveText(/^Inspect /);
  await page.locator(".tb-all-builds").hover();
  await expect(chromeTip(page)).toHaveText("All builds");

  // Player transport controls.
  await page.getByTestId("speed-down").hover();
  await expect(chromeTip(page)).toHaveText("Slower");
  await page.getByTestId("match-back").hover();
  await expect(chromeTip(page)).toHaveText("Back 10 s");
  await page.getByTestId("match-play").hover();
  await expect(chromeTip(page)).toHaveText("Play");
  await page.getByTestId("match-forward").hover();
  await expect(chromeTip(page)).toHaveText("Forward 10 s");
  await page.getByTestId("speed-up").hover();
  await expect(chromeTip(page)).toHaveText("Faster");

  // MapControls: Vision [1 2 3] renders three crisp keycaps + Flip map.
  await page.getByTestId("vision-select").hover();
  await expect(chromeTip(page)).toHaveText("Vision [1 2 3]");
  await expect(chromeTip(page).locator(".chrome-tip-key")).toHaveText(["1", "2", "3"]);

  await page.getByTestId("viewpoint-flip").hover();
  await expect(chromeTip(page)).toHaveText("Flip map");

  await parkMouse(page);
});

test("live tip text updates while hovered (Play/Pause and Hide/Show scenes) and never sticks after mouse click", async ({ browser }) => {
  const page = await joinNew(browser, await newBoardUrl(server, "Live tip"), "Coach");
  await openReplay(page, "129000202");

  // Clicking Play while hovered updates the visible ChromeTip live from "Play" -> "Pause" -> "Play".
  const play = page.getByTestId("match-play");
  await play.hover();
  await expect(chromeTip(page)).toHaveText("Play");
  await play.click();
  await expect(play).toHaveAttribute("data-playing", "true");
  await expect(chromeTip(page)).toHaveText("Pause");
  await play.click();
  await expect(play).toHaveAttribute("data-playing", "false");
  await expect(chromeTip(page)).toHaveText("Play");

  // Pressing Space while hovered (blurring first so Space toggles playback) updates tip live too.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await play.hover();
  await expect(chromeTip(page)).toHaveText("Play");
  await page.keyboard.press("Space");
  await expect(play).toHaveAttribute("data-playing", "true");
  await expect(chromeTip(page)).toHaveText("Pause");
  await page.keyboard.press("Space");
  await expect(play).toHaveAttribute("data-playing", "false");
  await expect(chromeTip(page)).toHaveText("Play");
  await parkMouse(page);

  // Scene tree fold moves out from under the cursor on click (never sticks at the old spot), and
  // shows the updated "Show scenes" tip at its new collapsed position.
  const fold = page.getByTestId("scene-tree-fold");
  await fold.hover();
  await expect(chromeTip(page)).toHaveText("Hide scenes");
  await fold.click();
  await expect(chromeTip(page)).toHaveCount(0);
  await fold.hover();
  await expect(chromeTip(page)).toHaveText("Show scenes");
  await fold.click();
  await parkMouse(page);

  // Clicking a non-toggle button (Draw tool) hides the tip immediately and never leaves it stuck open.
  const draw = page.getByTestId("tool-draw");
  await draw.hover();
  await expect(chromeTip(page)).toHaveText("Draw [E]");
  await draw.click();
  await expect(chromeTip(page)).toHaveCount(0);
  await parkMouse(page);
  await expect(chromeTip(page)).toHaveCount(0);
});

test("viewport edge clamping across all four corners and narrow 800×600 desktop", async ({ browser }) => {
  const page = await joinNew(browser, await newBoardUrl(server, "Clamp"), "Coach");
  await openReplay(page, "129000203");

  for (const vp of [
    { width: 1280, height: 720 },
    { width: 800, height: 600 },
  ]) {
    await page.setViewportSize(vp);
    await parkMouse(page);

    // Top-left (header home)
    await page.getByTestId("home").hover();
    await expectClampedInViewport(page, `${vp.width}x${vp.height} home`);

    // Top-right (rightmost avatar / feedback in header)
    await page.locator('[data-testid="avatars"] .av').last().hover();
    await expectClampedInViewport(page, `${vp.width}x${vp.height} header right`);

    // Bottom-left (speed-down in transport)
    await page.getByTestId("speed-down").hover();
    await expectClampedInViewport(page, `${vp.width}x${vp.height} bottom-left speed-down`);

    // Bottom-right / right-side toolbar & map controls
    await page.getByTestId("viewpoint-flip").hover();
    await expectClampedInViewport(page, `${vp.width}x${vp.height} viewpoint-flip`);

    await page.getByTestId("tool-select").hover();
    await expectClampedInViewport(page, `${vp.width}x${vp.height} tool-select`);
  }
});

test("keyboard :focus-visible shows tip, Escape dismisses cleanly without blocking dialogs", async ({ browser }) => {
  const page = await joinNew(browser, await newBoardUrl(server, "Keyboard tips"), "Coach");

  // Tab from header home link to focus a control with keyboard (:focus-visible).
  await page.getByTestId("home").focus();
  await page.keyboard.press("Tab");
  // Tab to Add game button or another focusable [data-tip] element.
  let foundTip = false;
  for (let i = 0; i < 12; i++) {
    const count = await chromeTip(page).count();
    if (count > 0) {
      foundTip = true;
      break;
    }
    await page.keyboard.press("Tab");
  }
  expect(foundTip).toBe(true);
  await expect(chromeTip(page)).toBeVisible();

  // Escape dismisses the focus tip immediately.
  await page.keyboard.press("Escape");
  await expect(chromeTip(page)).toHaveCount(0);

  // Escape inside a dialog still closes the dialog cleanly on a single press even if a ChromeTip is open.
  await page.getByTestId("share").click();
  const dlg = page.getByTestId("share-dialog");
  await expect(dlg).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dlg).toHaveCount(0);
  await expect(chromeTip(page)).toHaveCount(0);
});

test("touch tap on phone (390×844) never sticks hover tips open and preserves 0 px overflow (FM-130)", async ({ browser }) => {
  const url = await newBoardUrl(server, "Phone touch");
  const desktop = await joinNew(browser, url, "Coach");
  await openReplay(desktop, "129000204");
  await desktop.close();

  const ctx = await phoneContext(browser, { width: 390, height: 844 });
  const phone = await ctx.newPage();
  await phone.goto(url);
  await phone.locator("#join-name").fill("Mobile");
  await phone.keyboard.press("Enter");
  await expect(phone.getByTestId("join-card")).toBeHidden();
  await expect(phone.getByTestId("match-play")).toBeVisible();

  // Tap transport Play/Pause, Map layers, Flip map, and close sheet: zero ChromeTips appear.
  await phone.getByTestId("match-play").tap();
  await expect(chromeTip(phone)).toHaveCount(0);
  await phone.getByTestId("match-play").tap();
  await expect(chromeTip(phone)).toHaveCount(0);

  await phone.getByTestId("phone-layers").tap();
  await expect(phone.getByTestId("viewpoint-flip")).toBeVisible();
  await phone.getByTestId("viewpoint-flip").tap();
  await expect(chromeTip(phone)).toHaveCount(0);
  await phone.getByTestId("p-sheet-close").tap();
  await expect(chromeTip(phone)).toHaveCount(0);

  // FM-130: zero horizontal overflow on 390px phone viewport.
  const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await checkPhoneLayout(phone);
  await ctx.close();
});

test("coexists cleanly with GameTooltip: never overlaps rich item/ability/ult tooltips or leaks ancestor tips into BuildColumn", async ({ browser }) => {
  const page = await joinNew(browser, await newBoardUrl(server, "Coexist"), "Coach");
  await openReplay(page, "129000205", (tl) => {
    const amber1 = tl.players.find((pl) => pl.team === "amber" && pl.slot === 1)!;
    amber1.recaps[0]!.damage.push([6, EXTRA_ITEM, 150]);
  });
  await page.getByTestId("match-time").evaluate((el) => {
    (el as HTMLInputElement).value = "20";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await expect(page.getByTestId("match-clock")).toContainText("0:20 /");

  // Hovering an ult with a rich GameTooltip shows ONLY game-tooltip-float, never ChromeTip.
  const ult = page.locator('.tb-player[data-slot="Sapphire-2"] [data-testid="ult"]');
  await ult.hover();
  await expect(gameTip(page).getByTestId("game-tooltip")).toHaveAttribute("data-tip-id", String(ULT));
  await expect(chromeTip(page)).toHaveCount(0);

  // Open All builds: hovering an item or ability shows ONLY game-tooltip-float, never ChromeTip.
  await page.locator(".tb-all-builds").click();
  const col = page.locator('.tb-player[data-slot="Amber-0"] [data-testid="hero-build"]');
  await expect(col).toBeVisible();

  await col.locator(`[data-item-id="${INFUSER}"]`).hover();
  await expect(gameTip(page).getByTestId("game-tooltip-name")).toHaveText("Test Infuser");
  await expect(chromeTip(page)).toHaveCount(0);

  await col.locator(`[data-ability-id="${ABILITY}"]`).hover();
  await expect(gameTip(page).getByTestId("game-tooltip-name")).toHaveText("Test Mark");
  await expect(chromeTip(page)).toHaveCount(0);

  // Hovering empty space inside BuildColumn does NOT leak the parent portrait's data-tip.
  await col.locator(".tb-build-hero").hover();
  await expect(gameTip(page)).toHaveCount(0);
  await expect(chromeTip(page)).toHaveCount(0);

  // Moving to a chrome control immediately restores ChromeTip cleanly.
  await page.locator(".tb-all-builds").hover();
  await expect(gameTip(page)).toHaveCount(0);
  await expect(chromeTip(page)).toHaveText("All builds");

  // Close All builds, seek to Amber 1's death (31s), open DeathRecap from Events, and verify [M2]:
  // - hit with rich GameTooltip (ABILITY): hovering its icon shows only GameTooltip
  // - hit without rich GameTooltip (EXTRA_ITEM): hovering its icon shows .recap-hit's fallback ChromeTip
  await page.locator(".tb-all-builds").click();
  await page.getByTestId("match-time").evaluate((el) => {
    (el as HTMLInputElement).value = "31";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await expect(page.getByTestId("match-clock")).toContainText("0:31 /");
  const death = page.locator("[data-testid=event][data-kind=death]");
  await death.getByTestId("death-recap").locator("summary").click();
  const hits = death.getByTestId("recap-hit");
  await expect(hits).toHaveCount(2);

  await hits.nth(0).getByTestId("recap-icon").hover();
  await expect(gameTip(page).getByTestId("game-tooltip-name")).toHaveText("Test Mark");
  await expect(chromeTip(page)).toHaveCount(0);

  await hits.nth(1).getByTestId("recap-icon").hover();
  await expect(gameTip(page)).toHaveCount(0);
  await expect(chromeTip(page)).toHaveText("Testhero 1 · Test Extra 0");
});
