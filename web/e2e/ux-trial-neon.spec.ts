// Wave 4B (ux-trial-neon) E2E coverage for TD-38, TD-160, TD-156, TD-157, and TD-116.
// Synthetic fixtures only: no game art, account ids, or real player names.

import { createServer } from "node:http";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, type Page, expect, test } from "./fixtures";
import { joinNew, revealControls } from "./helpers";
import { hasCdp, phoneContext } from "./phone-layout";
import { ROOT, Server, newBoardUrl } from "./server";
import { pack, timeline } from "./tooltip-fixture";

const OLD_MATCH_ID = 130816401;
const queue = mkdtempSync(join(tmpdir(), "mapcro-e2e-ux-trial-neon-"));
let upstream: ReturnType<typeof createServer>;
let server: Server;

function oldMatchMetadata(id: number) {
  const m = JSON.parse(readFileSync(join(ROOT, "crates/server/tests/fixtures/match-130816395-trimmed.json"), "utf8"));
  m.match_info.match_id = id;
  m.match_info.start_time = Math.floor(Date.now() / 1000) - 30 * 86400;
  return JSON.stringify(m);
}

test.beforeAll(async () => {
  upstream = createServer((req, res) => {
    const url = (req.url ?? "").split("?")[0]!;
    const m = /^\/v1\/matches\/(\d+)\/metadata$/.exec(url);
    if (m && Number(m[1]) === OLD_MATCH_ID) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(oldMatchMetadata(OLD_MATCH_ID));
      return;
    }
    res.writeHead(404);
    res.end("{}");
  });
  await new Promise<void>((ok) => upstream.listen(0, "127.0.0.1", ok));
  const port = (upstream.address() as { port: number }).port;
  server = new Server(pack({ cards: true, items: 6 }), {
    MATCH_API_BASE: `http://127.0.0.1:${port}`,
    REPLAY_CDN_BASE: `http://127.0.0.1:${port}/cdn`,
    REPLAY_DIR: queue,
    REPLAY_PER_CLIENT_PER_HOUR: "200",
    CREATE_PER_HOUR: "1000",
  });
  await server.start();
});

test.afterAll(() => {
  server.stop();
  upstream.close();
});

test.beforeEach(({ browserName }) => test.slow(browserName === "firefox"));

const boardOf = (url: string) => /\/b\/([^#]+)#/.exec(url)![1]!;
const mounted = (p: Page) => p.locator('[data-testid="board"]').getAttribute("data-board");
const saved = (p: Page) => expect(p.getByTestId("save-status")).toHaveAttribute("data-state", "saved");

async function renameBoard(page: Page, to: string) {
  await page.getByTestId("board-title").click();
  const input = page.getByTestId("board-title-input");
  await expect(input).toBeFocused();
  await input.fill(to);
  await input.press("Enter");
  await expect(page.getByTestId("board-title")).toHaveText(to);
}

const answered = new Set<string>();
async function uploadVisionReplay(page: Page, id: string) {
  await page.getByTestId("mode-player").click();
  await revealControls(page, "match-id");
  await page.getByTestId("match-id").fill(id);
  await page.getByTestId("match-load").click();
  await page.getByTestId("match-file").setInputFiles({
    name: `${id}.dem`,
    mimeType: "application/octet-stream",
    buffer: Buffer.concat([Buffer.from("PBDEMS2\0", "binary"), Buffer.alloc(4096)]),
  });
  let job = "";
  await expect
    .poll(() => (job = readdirSync(join(queue, "inbox")).find((f) => f.startsWith(`${id}-`) && f.endsWith(".dem") && !answered.has(f)) ?? ""))
    .not.toBe("");
  answered.add(job);
  writeFileSync(join(queue, "outbox", job.replace(/\.dem$/, ".json")), JSON.stringify(timeline(id)));
  await expect(page.getByTestId("match-tier")).toHaveText("Full replay");
}

async function joinDesktop(browser: Browser, url: string, name: string): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 768 } });
  const page = await ctx.newPage();
  await page.goto(url);
  await page.locator("#join-name").fill(name);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("join-card")).toBeHidden();
  await expect(page.getByTestId("save-status")).toHaveAttribute("data-state", "saved");
  return page;
}

async function createSession(browser: Browser, titles: string[]) {
  const links: string[] = [];
  for (const title of titles) links.push(await newBoardUrl(server, title));
  const [, firstBoard, firstToken] = /\/b\/([^#]+)#(.+)$/.exec(links[0]!)!;
  const res = await fetch(`${server.url}/api/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Trial Session", board: firstBoard, board_token: firstToken }),
  });
  const s = (await res.json()) as { session: string; owner_token: string };
  const url = `${server.url}/s/${s.session}#${s.owner_token}`;
  const coach = await joinDesktop(browser, url, "Coach");
  for (let i = 1; i < links.length; i++) {
    await coach.getByTestId("add-game").click();
    await coach.getByTestId("add-paste").fill(links[i]!);
    await coach.getByTestId("add-paste-go").click();
    await expect(coach.getByTestId("game-tab")).toHaveCount(i + 1);
    await expect.poll(() => mounted(coach)).toBe(boardOf(links[i]!));
    await saved(coach);
  }
  await coach.getByTestId("game-tab").nth(0).click();
  await expect.poll(() => mounted(coach)).toBe(boardOf(links[0]!));
  await saved(coach);
  return { session: s.session, ownerToken: s.owner_token, url, links, boards: links.map(boardOf), coach };
}

test("TD-38: shared Toast exposes status/aria-live semantics and preserves action testids on Landing and Board", async ({ browser }) => {
  test.skip(!hasCdp(browser), "desktop toast spec runs in Chromium");
  const url = await newBoardUrl(server, "Toast board");
  const page = await joinNew(browser, url, "Coach");

  // Board toast: draw a stroke, clear ink, verify toast a11y & Undo restores stroke.
  await page.getByTestId("tool-draw").click();
  const map = (await page.locator("svg.map").boundingBox())!;
  await page.mouse.move(map.x + map.width * 0.4, map.y + map.height * 0.4);
  await page.mouse.down();
  await page.mouse.move(map.x + map.width * 0.55, map.y + map.height * 0.55, { steps: 6 });
  await page.mouse.up();
  const strokes = page.locator(".mapbox [data-stroke]");
  await expect(strokes).toHaveCount(1);

  await page.getByTestId("clear-menu").click();
  await page.getByTestId("clear-ink").click();
  await expect(strokes).toHaveCount(0);

  const boardToast = page.getByTestId("toast");
  await expect(boardToast).toBeVisible();
  await expect(boardToast).toHaveAttribute("role", "status");
  await expect(boardToast).toHaveAttribute("aria-live", "polite");
  await expect(boardToast).toContainText("Ink cleared");
  await page.getByTestId("toast-action").click();
  await expect(boardToast).toHaveCount(0);
  await expect(strokes).toHaveCount(1);

  // Landing toast: remove board from Your boards, verify role/aria-live and Undo restore.
  await page.goto(server.url);
  const row = page.locator(`[data-testid="known-board"][data-board="${boardOf(url)}"]`);
  await expect(row).toBeVisible();
  await row.getByTestId("known-remove").click();
  await expect(row).toHaveCount(0);
  const landingToast = page.getByTestId("toast");
  await expect(landingToast).toHaveAttribute("role", "status");
  await expect(landingToast).toHaveAttribute("aria-live", "polite");
  await expect(landingToast).toContainText("Removed Toast board");
  await page.getByTestId("toast-action").click();
  await expect(landingToast).toHaveCount(0);
  await expect(row).toHaveCount(1);

  await page.context().close();
});

test("TD-160: skipped undo and redo show a toast in two-editor board and session editing", async ({ browser }) => {
  test.skip(!hasCdp(browser), "desktop two-editor undo spec runs in Chromium");
  const url = await newBoardUrl(server, "Before");
  const a = await joinNew(browser, url, "Coach");
  const b = await joinNew(browser, url, "Marrow");

  // Skipped undo: A renames, B overwrites, A clicks Undo -> toast instead of silent no-op.
  await renameBoard(a, "Coach edit");
  await expect(b.getByTestId("board-title")).toHaveText("Coach edit");
  await renameBoard(b, "Marrow edit");
  await expect(a.getByTestId("board-title")).toHaveText("Marrow edit");

  await a.getByTestId("undo").click();
  const toastA = a.getByTestId("toast");
  await expect(toastA).toBeVisible();
  await expect(toastA).toHaveAttribute("role", "status");
  await expect(toastA).toHaveAttribute("aria-live", "polite");
  await expect(toastA).toContainText("Couldn't undo: changed elsewhere");
  await expect(a.getByTestId("board-title")).toHaveText("Marrow edit");

  // Skipped redo: A renames -> undoes cleanly -> B overwrites -> A clicks Redo -> skipped-redo toast.
  await renameBoard(a, "Draft");
  await expect(b.getByTestId("board-title")).toHaveText("Draft");
  await a.getByTestId("undo").click();
  await expect(a.getByTestId("board-title")).toHaveText("Marrow edit");
  await expect(b.getByTestId("board-title")).toHaveText("Marrow edit");
  await renameBoard(b, "Final");
  await expect(a.getByTestId("board-title")).toHaveText("Final");

  await a.getByTestId("redo").click();
  await expect(toastA).toContainText("Couldn't redo: changed elsewhere");
  await expect(a.getByTestId("board-title")).toHaveText("Final");

  await a.context().close();
  await b.context().close();

  // Unified session history: skipped session-strip undo also notifies via session-toast.
  const sess = await createSession(browser, ["Strip A", "Strip B"]);
  const peer = await joinNew(browser, sess.url, "Marrow");
  await expect(peer.getByTestId("game-tab")).toHaveCount(2);

  await sess.coach.getByTestId("game-tab").nth(0).dblclick();
  const coachInput = sess.coach.getByTestId("tab-name-input");
  await expect(coachInput).toBeFocused();
  await coachInput.fill("Coach tab");
  await coachInput.press("Enter");
  await expect(peer.getByTestId("game-tab").nth(0).getByTestId("tab-name")).toHaveText("Coach tab");

  await peer.getByTestId("game-tab").nth(0).dblclick();
  const peerInput = peer.getByTestId("tab-name-input");
  await expect(peerInput).toBeFocused();
  await peerInput.fill("Marrow tab");
  await peerInput.press("Enter");
  await expect(sess.coach.getByTestId("game-tab").nth(0).getByTestId("tab-name")).toHaveText("Marrow tab");

  await sess.coach.keyboard.press("Control+z");
  const sessionToast = sess.coach.getByTestId("session-toast");
  await expect(sessionToast).toBeVisible();
  await expect(sessionToast).toHaveAttribute("role", "status");
  await expect(sessionToast).toHaveAttribute("aria-live", "polite");
  await expect(sessionToast).toContainText("Couldn't undo: changed elsewhere");
  await expect(sess.coach.getByTestId("game-tab").nth(0).getByTestId("tab-name")).toHaveText("Marrow tab");

  await peer.context().close();
  await sess.coach.context().close();
});

test("TD-156: Vision select shrinks cleanly inside map-controls with 0 px clipping at 720×768 and 740×800", async ({ browser }) => {
  test.skip(!hasCdp(browser), "narrow desktop spec runs in Chromium");
  const url = await newBoardUrl(server, "Vision narrow");
  const ctx = await browser.newContext({ viewport: { width: 720, height: 768 } });
  const page = await ctx.newPage();
  await page.goto(url);
  await page.locator("#join-name").fill("Coach");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("join-card")).toBeHidden();
  await uploadVisionReplay(page, "129041561");

  for (const vp of [
    { width: 720, height: 768 },
    { width: 740, height: 800 },
  ]) {
    await page.setViewportSize(vp);
    for (const [mode, lastSeen] of [
      ["all", false],
      ["sapphire", false],
      ["sapphire", true],
    ] as const) {
      await page.getByTestId("vision-select").selectOption(mode);
      if (mode !== "all") {
        const ls = page.getByTestId("last-seen-toggle");
        const cur = (await ls.getAttribute("aria-pressed")) === "true";
        if (cur !== lastSeen) await ls.click();
        await expect(ls).toHaveAttribute("aria-pressed", String(lastSeen));
      }
      await page.getByTestId("vision-select").focus();
      const metrics = await page.evaluate(() => {
        const stage = document.querySelector<HTMLElement>(".stage")!;
        const controls = document.querySelector<HTMLElement>(".map-controls")!;
        const vision = document.querySelector<HTMLElement>('[data-testid="vision-select"]')!;
        const dot = document.querySelector<HTMLElement>('[data-testid="vision-mark"] > i');
        const stageR = stage.getBoundingClientRect();
        const ctrlR = controls.getBoundingClientRect();
        const visR = vision.getBoundingClientRect();
        const dotR = dot?.getBoundingClientRect();
        const childOverflow = [...controls.children]
          .filter((el) => el.getBoundingClientRect().width > 0)
          .map((el) => {
            const r = el.getBoundingClientRect();
            return {
              tag: el.className || el.tagName,
              leftClip: Math.max(0, stageR.left - r.left),
              rightClip: Math.max(0, r.right - stageR.right),
              ctrlRightClip: Math.max(0, r.right - ctrlR.right),
            };
          });
        return {
          docOverflow: document.documentElement.scrollWidth - innerWidth,
          stageScrollLeft: stage.scrollLeft,
          visWidth: visR.width,
          visHeight: visR.height,
          visLeftClip: Math.max(0, ctrlR.left - visR.left),
          visRightClip: Math.max(0, visR.right - ctrlR.right),
          visStageRightClip: Math.max(0, visR.right - stageR.right),
          dotWidth: dotR?.width ?? null,
          dotHeight: dotR?.height ?? null,
          childOverflow,
        };
      });

      const tag = `${vp.width}×${vp.height} (${mode}${lastSeen ? "+last-seen" : ""})`;
      expect(metrics.docOverflow, `${tag} doc overflow`).toBeLessThanOrEqual(0);
      expect(metrics.stageScrollLeft, `${tag} stage scrollLeft`).toBe(0);
      expect(metrics.visWidth, `${tag} vision legible width`).toBeGreaterThanOrEqual(80);
      expect(metrics.visHeight, `${tag} vision legible height`).toBeGreaterThanOrEqual(24);
      expect(metrics.visLeftClip, `${tag} vision left clip`).toBeLessThanOrEqual(0.5);
      expect(metrics.visRightClip, `${tag} vision right clip inside map-controls`).toBeLessThanOrEqual(0.5);
      expect(metrics.visStageRightClip, `${tag} vision right clip inside stage`).toBeLessThanOrEqual(0.5);
      if (mode !== "all") {
        expect(metrics.dotWidth, `${tag} vision-mark dot width un-squashed`).toBeGreaterThanOrEqual(7.5);
        expect(metrics.dotHeight, `${tag} vision-mark dot height un-squashed`).toBeGreaterThanOrEqual(7.5);
      }
      for (const c of metrics.childOverflow) {
        expect(c.leftClip, `${tag} ${c.tag} left clip`).toBeLessThanOrEqual(0.5);
        expect(c.rightClip, `${tag} ${c.tag} stage right clip`).toBeLessThanOrEqual(0.5);
        expect(c.ctrlRightClip, `${tag} ${c.tag} controls right clip`).toBeLessThanOrEqual(0.5);
      }
    }
  }

  await ctx.close();
});

test("TD-157: Replay unavailable prompt stays bounded inside map pane and scrolls cleanly at 800×768 and 800×600", async ({ browser }) => {
  test.skip(!hasCdp(browser), "narrow desktop prompt spec runs in Chromium");
  const ctx = await browser.newContext({ viewport: { width: 800, height: 768 } });
  const page = await ctx.newPage();
  await page.goto(`${server.url}/`);
  await page.getByTestId("open-match-id").fill(String(OLD_MATCH_ID));
  await page.getByTestId("open-match-go").click();
  await page.waitForURL(/\/b\//);
  await page.locator("#join-name").fill("Coach");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("join-card")).toBeHidden();

  const prompt = page.getByTestId("replay-prompt");
  await expect(prompt).toBeVisible({ timeout: 15_000 });

  for (const vp of [
    { width: 800, height: 768 },
    { width: 800, height: 600 },
  ]) {
    await page.setViewportSize(vp);
    await expect(prompt).toBeVisible();

    const checkBounds = async (label: string) => {
      const m = await page.evaluate(() => {
        const header = document.querySelector<HTMLElement>("header.top")!.getBoundingClientRect();
        const pane = document.querySelector<HTMLElement>('[data-testid="board-area"]')!.getBoundingClientRect();
        const dialog = document.querySelector<HTMLElement>('[data-testid="replay-prompt"]')!;
        const d = dialog.getBoundingClientRect();
        const st = getComputedStyle(dialog);
        return {
          headerBottom: header.bottom,
          paneTop: pane.top,
          paneBottom: pane.bottom,
          dialogTop: d.top,
          dialogBottom: d.bottom,
          overflowY: st.overflowY,
          scrollHeight: dialog.scrollHeight,
          clientHeight: dialog.clientHeight,
          docOverflow: document.documentElement.scrollWidth - innerWidth,
        };
      });
      expect(m.docOverflow, `${vp.width}×${vp.height} ${label} doc overflow`).toBeLessThanOrEqual(0);
      expect(m.dialogTop, `${vp.width}×${vp.height} ${label} clears header`).toBeGreaterThanOrEqual(m.headerBottom + 1);
      expect(m.dialogTop, `${vp.width}×${vp.height} ${label} inside map pane top`).toBeGreaterThanOrEqual(m.paneTop - 0.5);
      expect(m.dialogBottom, `${vp.width}×${vp.height} ${label} inside map pane bottom`).toBeLessThanOrEqual(m.paneBottom + 0.5);
      expect(["auto", "scroll"]).toContain(m.overflowY);
      return m;
    };

    await checkBounds("collapsed");

    // Expand "Where's my replay?" to guarantee tall content scrolls inside the bounded dialog.
    const help = prompt.locator("details.replay-help");
    await help.locator("summary").click();
    await expect(help).toHaveAttribute("open", "");
    const expanded = await checkBounds("expanded");
    expect(expanded.scrollHeight, `${vp.width}×${vp.height} expanded scrolls internally`).toBeGreaterThan(expanded.clientHeight);

    // Every action button stays reachable by scrolling inside the dialog.
    for (const id of ["replay-prompt-upload", "replay-prompt-summary"]) {
      const btn = page.getByTestId(id);
      await btn.scrollIntoViewIfNeeded();
      await expect(btn).toBeVisible();
      const b = (await btn.boundingBox())!;
      const p = (await prompt.boundingBox())!;
      expect(b.y, `${vp.width}×${vp.height} ${id} reachable top`).toBeGreaterThanOrEqual(p.y - 1);
      expect(b.y + b.height, `${vp.width}×${vp.height} ${id} reachable bottom`).toBeLessThanOrEqual(p.y + p.height + 1);
    }

    await help.locator("summary").click();
  }

  // Dismiss via Use API summary works cleanly.
  await page.getByTestId("replay-prompt-summary").scrollIntoViewIfNeeded();
  await page.getByTestId("replay-prompt-summary").click();
  await expect(prompt).toHaveCount(0);

  await ctx.close();
});

test("TD-116: phone Games sheet follows peers on other tabs across edge viewports and stops cleanly", async ({ browser }) => {
  const sess = await createSession(browser, ["Game 1", "Game 2", "Game 3"]);
  // Move Coach (unfollowed!) onto Game 2 so Phone must be the first person to follow Coach.
  await sess.coach.getByTestId("game-tab").nth(1).click();
  await expect.poll(() => mounted(sess.coach)).toBe(sess.boards[1]);
  await saved(sess.coach);

  // Add a view-only guest on Game 2 to verify non-followable peers show "View only" with no Follow button.
  const viewLinkRes = await fetch(`${server.url}/api/sessions/${sess.session}/links`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${sess.ownerToken}` },
    body: JSON.stringify({ role: "view", label: "viewers" }),
  });
  expect(viewLinkRes.ok).toBe(true);
  const { token: viewToken } = (await viewLinkRes.json()) as { token: string };
  const sessViewUrl = `${server.url}/s/${sess.session}#${viewToken}`;
  const viewer = await joinDesktop(browser, sessViewUrl, "Guest");
  await viewer.getByTestId("game-tab").nth(1).click();
  await expect.poll(() => mounted(viewer)).toBe(sess.boards[1]);

  // Phone member joins through the session view link, landing on Game 1.
  const ctx = await phoneContext(browser, { width: 390, height: 844 });
  const phone = await ctx.newPage();
  await phone.goto(sessViewUrl);
  await phone.locator("#join-name").fill("Mobile");
  await phone.keyboard.press("Enter");
  await expect(phone.getByTestId("join-card")).toBeHidden();
  await expect(phone.getByTestId("board")).toHaveAttribute("data-layout", "phone");
  await expect.poll(() => mounted(phone)).toBe(sess.boards[0]);

  // Nobody follows Coach yet, so no follow chip offers Coach on the phone header.
  await expect(phone.getByTestId("follow-presenter")).toHaveCount(0);

  const viewports = [
    { width: 360, height: 800 },
    { width: 390, height: 844 },
    { width: 768, height: 1024 },
    { width: 615, height: 344 },
  ] as const;

  const sheet = phone.getByTestId("games-sheet");
  for (const vp of viewports) {
    await phone.setViewportSize(vp);
    await phone.getByTestId("games-open").tap();
    await expect(sheet).toBeVisible();
    expect(await sheet.evaluate((el) => el.contains(document.activeElement)), `${vp.width}×${vp.height} focus on open`).toBe(true);

    const people = sheet.getByTestId("games-people");
    await expect(people).toBeVisible();
    const coachRow = people.locator('[data-testid="games-person"][data-person="Coach"]');
    const guestRow = people.locator('[data-testid="games-person"][data-person="Guest"]');
    await expect(coachRow).toBeVisible();
    await expect(coachRow.getByTestId("games-person-tab")).toHaveText("Game 2");
    const followBtn = coachRow.getByTestId("games-follow-Coach");
    await expect(followBtn).toHaveText("Follow");
    await expect(followBtn).toHaveAttribute("aria-pressed", "false");
    await expect(followBtn).toHaveAttribute("aria-label", "Follow Coach");
    await expect(guestRow).toBeVisible();
    await expect(guestRow.getByText("View only")).toBeVisible();
    await expect(guestRow.locator("button")).toHaveCount(0);

    await followBtn.scrollIntoViewIfNeeded();
    const m = await phone.evaluate(() => {
      const sh = document.querySelector<HTMLElement>('[data-testid="games-sheet"]')!;
      const body = sh.querySelector<HTMLElement>(".games-sheet-body")!;
      const btn = sh.querySelector<HTMLElement>('[data-testid="games-follow-Coach"]')!.getBoundingClientRect();
      const shR = sh.getBoundingClientRect();
      return {
        docOverflow: document.documentElement.scrollWidth - innerWidth,
        sheetOverflowX: sh.scrollWidth - sh.clientWidth,
        bodyOverflowX: body.scrollWidth - body.clientWidth,
        btnWidth: btn.width,
        btnHeight: btn.height,
        btnLeft: btn.left,
        btnRight: btn.right,
        sheetLeft: shR.left,
        sheetRight: shR.right,
      };
    });
    expect(m.docOverflow, `${vp.width}×${vp.height} doc overflow`).toBeLessThanOrEqual(0);
    expect(m.sheetOverflowX, `${vp.width}×${vp.height} sheet overflowX`).toBeLessThanOrEqual(0);
    expect(m.bodyOverflowX, `${vp.width}×${vp.height} body overflowX`).toBeLessThanOrEqual(0);
    expect(Math.min(m.btnWidth, m.btnHeight), `${vp.width}×${vp.height} >= 44×44 touch target`).toBeGreaterThanOrEqual(43.9);
    expect(m.btnLeft, `${vp.width}×${vp.height} follow btn inside sheet left`).toBeGreaterThanOrEqual(m.sheetLeft - 0.5);
    expect(m.btnRight, `${vp.width}×${vp.height} follow btn inside sheet right`).toBeLessThanOrEqual(m.sheetRight + 0.5);

    // Escape closes the sheet and restores focus to games-open.
    await phone.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    expect(await phone.evaluate(() => document.activeElement?.getAttribute("data-testid")), `${vp.width}×${vp.height} focus restore`).toBe("games-open");
  }
  await viewer.context().close();

  // Initiate follow on Coach from Games sheet -> sheet closes, Phone lands on Game 2 following Coach.
  await phone.setViewportSize({ width: 390, height: 844 });
  await phone.getByTestId("games-open").tap();
  await expect(sheet).toBeVisible();
  await sheet.getByTestId("games-follow-Coach").tap();
  await expect(sheet).toHaveCount(0);
  await expect.poll(() => mounted(phone)).toBe(sess.boards[1]);
  await expect(phone.getByTestId("follow-chip")).toContainText("Following Coach");

  // Coach moves to Game 3 -> Phone follows Coach onto Game 3 automatically.
  await sess.coach.getByTestId("game-tab").nth(2).click();
  await expect.poll(() => mounted(sess.coach)).toBe(sess.boards[2]);
  await expect.poll(() => mounted(phone)).toBe(sess.boards[2]);
  await expect(phone.getByTestId("follow-chip")).toContainText("Following Coach");

  // Revoke Game 1's grant from Board 0's side so Game 1 triggers No access on Phone.
  const [, b0, tok0] = /\/b\/([^#]+)#(.+)$/.exec(sess.links[0]!)!;
  const auth = { authorization: `Bearer ${tok0}` };
  const boardLinks = (await (await fetch(`${server.url}/api/boards/${b0}/links`, { headers: auth })).json()) as Array<{ link_id: string; label: string }>;
  const grantLink = boardLinks.find((l) => l.label.startsWith("Session: "));
  expect(grantLink, "Game 1 session grant link").toBeTruthy();
  const del = await fetch(`${server.url}/api/boards/${b0}/links/${grantLink!.link_id}`, { method: "DELETE", headers: auth });
  expect(del.status).toBe(204);

  // Coach moves onto Game 1 after its grant was revoked; Coach's session presence reports tab 0
  // while Phone stays on Game 3 with "No access", showing Coach in Games sheet as "Following".
  await sess.coach.getByTestId("game-tab").nth(0).click();
  await expect(phone.getByTestId("follow-where")).toHaveText("No access");
  await expect.poll(() => mounted(phone)).toBe(sess.boards[2]);

  // Stopping follow inside Games sheet keeps the exact button DOM node mounted and preserves keyboard focus (m2).
  await phone.getByTestId("games-open").tap();
  await expect(sheet).toBeVisible();
  const stopBtn = sheet.getByTestId("games-follow-Coach");
  await expect(stopBtn).toHaveText("Following");
  await expect(stopBtn).toHaveAttribute("aria-pressed", "true");
  await expect(stopBtn).toHaveAttribute("aria-label", "Follow Coach");
  await stopBtn.focus();
  await stopBtn.evaluate((el) => {
    (window as unknown as { __gamesFollowBtn?: Element }).__gamesFollowBtn = el;
  });
  await phone.keyboard.press("Enter");
  await expect(stopBtn).toHaveText("Follow");
  await expect(stopBtn).toHaveAttribute("aria-pressed", "false");
  await expect(stopBtn).toHaveAttribute("aria-label", "Follow Coach");
  const focusPreserved = await stopBtn.evaluate((el) => {
    const saved = (window as unknown as { __gamesFollowBtn?: Element }).__gamesFollowBtn;
    return { sameNode: saved === el, focused: document.activeElement === el };
  });
  expect(focusPreserved, "Games follow button stays mounted and focused on toggle").toEqual({ sameNode: true, focused: true });
  await phone.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(phone.getByTestId("follow-chip")).toHaveCount(0);
  await expect(phone.getByTestId("toast")).toHaveCount(0);

  // Direct S_A -> S_B presenter switch without unmounting Board (M1):
  // Phone follows Coach (S_A) on Game 2, then switches directly to Marrow (S_B) on revoked Game 1 ("No access").
  const game2Tab = (await sess.coach.getByTestId("game-tab").nth(1).getAttribute("data-tab"))!;
  await sess.coach.getByTestId("game-tab").nth(1).click();
  await expect.poll(() => mounted(sess.coach)).toBe(sess.boards[1]);
  await phone.getByTestId("games-open").tap();
  await expect(sheet).toBeVisible();
  await sheet.getByTestId("games-follow-Coach").tap();
  await expect(sheet).toHaveCount(0);
  await expect.poll(() => mounted(phone)).toBe(sess.boards[1]);
  await expect(phone.getByTestId("follow-chip")).toContainText("Following Coach");

  const marrow = await joinDesktop(browser, `${server.url}/s/${sess.session}?tab=${game2Tab}#${sess.ownerToken}`, "Marrow");
  await marrow.getByTestId("game-tab").nth(0).click();

  await phone.getByTestId("games-open").tap();
  await expect(sheet).toBeVisible();
  const marrowBtn = sheet.getByTestId("games-follow-Marrow");
  await expect(marrowBtn).toHaveText("Follow");
  await marrowBtn.tap();
  await expect(sheet).toHaveCount(0);

  // Board did not unmount (still on Game 2), yet follow-chip immediately switches to Marrow · No access.
  await expect.poll(() => mounted(phone)).toBe(sess.boards[1]);
  await expect(phone.getByTestId("follow-chip")).toContainText("Following Marrow");
  await expect(phone.getByTestId("follow-where")).toHaveText("No access");
  // Regression (Pass 009 Finding #2): `.where.no-access` must stay inline inside `.p-follow`/`.follow-chip`
  // (never detached to `position: fixed; top: 120px` by `.banner.no-access`).
  const noAccessGeom = await phone.evaluate(() => {
    const chip = document.querySelector<HTMLElement>('[data-testid="follow-chip"]');
    const where = document.querySelector<HTMLElement>('[data-testid="follow-where"]');
    if (!chip || !where) return null;
    const cs = getComputedStyle(where);
    const cr = chip.getBoundingClientRect();
    const wr = where.getBoundingClientRect();
    return {
      position: cs.position,
      inside: wr.left >= cr.left - 1 && wr.right <= cr.right + 1 && wr.top >= cr.top - 1 && wr.bottom <= cr.bottom + 1,
      w: wr.width,
      h: wr.height,
    };
  });
  expect(noAccessGeom, "follow-where geometry").not.toBeNull();
  expect(noAccessGeom!.position, "follow-where must not use fixed positioning").not.toBe("fixed");
  expect(noAccessGeom!.inside, "follow-where must stay inside follow-chip").toBe(true);
  expect(noAccessGeom!.w, "follow-where must have visible width").toBeGreaterThan(20);
  expect(noAccessGeom!.h, "follow-where must have visible height").toBeGreaterThan(8);

  // Presenter A (Coach) leaving must NOT kill Presenter B's (Marrow's) follow or toast "Presenter left".
  await sess.coach.context().close();
  await expect(phone.getByTestId("follow-chip")).toContainText("Following Marrow");
  await expect(phone.getByTestId("follow-where")).toHaveText("No access");
  await expect(phone.getByTestId("toast")).toHaveCount(0);

  // When Marrow moves to accessible Game 3, Phone follows Marrow onto Game 3 cleanly.
  await marrow.getByTestId("game-tab").nth(2).click();
  await expect.poll(() => mounted(marrow)).toBe(sess.boards[2]);
  await expect.poll(() => mounted(phone)).toBe(sess.boards[2]);
  await expect(phone.getByTestId("follow-chip")).toContainText("Following Marrow");
  await expect(phone.getByTestId("follow-where")).not.toHaveText("No access");

  await ctx.close();
  await marrow.context().close();
});
