// Wave 7B (ux-trial-carbon-2 — Carbon UI/UX Design Trial #2):
// 1. Client-parsed credit ("Replay: parsed on your machine"), TD-41 cancelable desktop parse,
//    TD-48 pre-parse format check + clearing dismissed UpdateBanner "Later", and browser WASM
//    stale client-timeline re-parse.
// 2. Phone Player Scene Notes & Callouts sheet (`TD-71`, `FM-130` 0 px overflow across 5 viewports).
// 3. People list "No access" indicator (`backlog:118`) on desktop PeopleList, SessionPeople, and
//    phone Games sheet without breaking `.banner.no-access`.
// 4. Codepoint-aware `InlineEdit` (`TD-106`) for astral-plane scripts & emoji at 24/48/80 limits.
// 5. Map visual craft: `TD-31` stencil bump drag, tight non-overlapping fallback camp selection
//    rings (`backlog:1254`), and `RiftRings` drawn underneath hero tokens (`backlog:1267`).
//
// Synthetic replays and fallback geometry only — zero game art, zero account IDs, zero player names.

import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Page, expect, test } from "./fixtures";
import { dragToken, joinNew, mapPoint, revealControls, tokenAt } from "./helpers";
import { stillTimeline } from "./match-helpers";
import { checkPhoneLayout, phoneContext } from "./phone-layout";
import { ROOT, Server, TIMELINE_FORMAT, newBoardUrl } from "./server";
import { minimal6v6DemoBytes } from "../test/support/minimalDemo";

const queue = mkdtempSync(join(tmpdir(), "mapcro-e2e-ux-trial-carbon-2-"));
let upstream: ReturnType<typeof createServer>;
let server: Server;

function matchMetadata(id: number) {
  const m = JSON.parse(readFileSync(join(ROOT, "crates/server/tests/fixtures/match-130816395-trimmed.json"), "utf8"));
  m.match_info.match_id = id;
  m.match_info.start_time = Math.floor(Date.now() / 1000) - 30 * 86400;
  return JSON.stringify(m);
}

test.beforeAll(async () => {
  upstream = createServer((req, res) => {
    const path = (req.url ?? "").split("?")[0]!;
    const m = /^\/v1\/matches\/(\d+)\/metadata$/.exec(path);
    if (m) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(matchMetadata(Number(m[1])));
    }
    res.writeHead(404);
    res.end("{}");
  });
  await new Promise<void>((ok) => upstream.listen(0, "127.0.0.1", ok));
  const port = (upstream.address() as { port: number }).port;
  server = new Server(undefined, {
    CREATE_PER_HOUR: "1000",
    MATCH_API_BASE: `http://127.0.0.1:${port}`,
    REPLAY_CDN_BASE: `http://127.0.0.1:${port}/cdn`,
    REPLAY_DIR: queue,
    REPLAY_PER_CLIENT_PER_HOUR: "500",
  });
  await server.start();
});

test.afterAll(() => {
  server.stop();
  upstream.close();
});

test.beforeEach(({ browserName }) => test.slow(browserName === "firefox"));

const answeredJobs = new Set<string>();

function syntheticTimeline(id: number, opts: { current?: boolean; source?: string; riftContest?: boolean } = {}) {
  const current = opts.current ?? true;
  const duration = 240;
  const base = stillTimeline(id, {
    duration,
    build: 6839,
    format: current ? TIMELINE_FORMAT : null,
    named: false,
    items: false,
    xAt: (slot) => -4500 + slot * 1800,
    yAt: (team) => (team === "amber" ? -5000 : 5000),
    extra: {
      zips: [],
      camps: [],
      ...(opts.riftContest
        ? {
            rifts: [
              {
                key: "rift:neutral:lane1:1",
                start_s: 5,
                live_s: 15,
                end_s: 90,
                give_up_s: 120,
                capture: [
                  [150, 0, 0],
                  [300, 65, 45],
                  [600, 65, 45],
                ],
              },
            ],
          }
        : {}),
      ...(current
        ? {
            urn: {
              spawns: [{ t: 0, key: "urn:neutral:lane1:1" }],
              at: [{ t: 0, state: "ground", x: -6584, y: 0 }],
            },
          }
        : {}),
    },
  });
  if (opts.riftContest) {
    // Place Amber-0 directly on the west rift [-7648, 0] so its portrait overlaps the capture rings.
    const amber0 = base.players.find((p) => p.team === "amber" && p.slot === 0)!;
    amber0.x = amber0.x.map(() => -7648);
    amber0.y = amber0.y.map(() => 0);
  }
  return opts.source ? { ...base, source: opts.source } : base;
}

async function uploadSyntheticReplay(page: Page, matchId: number, tlObj: Record<string, unknown>) {
  const bar = page.getByTestId("player");
  if (!(await bar.count()) || (await bar.getAttribute("data-state")) !== "match") {
    await page.getByTestId("mode-player").first().click();
  }
  await revealControls(page, "match-id");
  await page.getByTestId("match-id").fill(String(matchId));
  await page.getByTestId("match-load").click();
  await page.getByTestId("match-file").setInputFiles({
    name: `${matchId}.dem`,
    mimeType: "application/octet-stream",
    buffer: Buffer.concat([Buffer.from("PBDEMS2\0", "binary"), Buffer.alloc(4096)]),
  });
  let job = "";
  await expect
    .poll(() => (job = readdirSync(join(queue, "inbox")).find((f) => f.startsWith(`${matchId}-`) && f.endsWith(".dem") && !answeredJobs.has(f)) ?? ""))
    .not.toBe("");
  answeredJobs.add(job);
  writeFileSync(join(queue, "outbox", job.replace(/\.dem$/, ".json")), JSON.stringify(tlObj));
  await expect(page.getByTestId("match-tier")).toHaveText("Full replay");
}

function writeScopedBoardTimeline(boardUrl: string, matchId: number, tlObj: Record<string, unknown>) {
  const board = /\/b\/([^/#?]+)/.exec(boardUrl)![1]!;
  const scope = createHash("sha256").update(board).digest("hex").slice(0, 16);
  const dir = join(server.dataDir, "replays");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${matchId}-${scope}.json`), JSON.stringify(tlObj));
}

test("Phone Player Notes sheet (TD-71): callouts, full scene note, scene switch, replay jump, Escape focus, and FM-130 0 px overflow across 5 viewports", async ({ browser }) => {
  const matchId = 130816701;
  const url = await newBoardUrl(server, "Phone Player Notes");
  const coach = await joinNew(browser, url, "Coach");

  await uploadSyntheticReplay(coach, matchId, syntheticTimeline(matchId));

  // Scrub to 0:32 and save a replay scene (`scenes[1]`), leaving `scenes[0]` empty so `notesScene`
  // exercises smart selection on fresh Phone Player open as well as explicit scene switching.
  await coach.getByTestId("match-time").evaluate((el) => {
    (el as HTMLInputElement).value = "32";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await expect(coach.getByTestId("match-clock")).toContainText("0:32 /");
  await coach.getByTestId("match-save").click();
  await expect(coach.getByTestId("save-status")).toHaveAttribute("data-state", "saved");

  // Name the saved scene, place two numbered callouts, and write a multi-line coaching note (> 3 lines).
  await coach.getByTestId("scene-name").click();
  await coach.getByTestId("scene-name-input").fill("Mid bridge contest");
  await coach.keyboard.press("Enter");

  await coach.keyboard.press("s");
  for (const [fx, text] of [
    [0.42, "Hold bridge high ground"],
    [0.58, "Collapse after parry"],
  ] as const) {
    const pt = await mapPoint(coach, fx, 0.48);
    await coach.mouse.click(pt.x, pt.y);
    await coach.getByTestId("comment-input").fill(text);
    await coach.keyboard.press("Enter");
  }

  const longNote = [
    "Line 1: Force cooldowns before committing to pit.",
    "Line 2: Keep west lane pushed past walker.",
    "Line 3: Anchor soul urn spawn on east side.",
    "Line 4: Peel flanker off backline immediately.",
    "Line 5: Reset for mid-boss once two pickoffs land.",
  ].join("\n");
  await revealControls(coach, "scene-note-edit");
  await coach.getByTestId("scene-note-edit").fill(longNote);
  await coach.getByTestId("scene-note-edit").blur();
  await expect(coach.getByTestId("save-status")).toHaveAttribute("data-state", "saved");

  // Return to Player and add a live replay callout while paused so both live + scene notes coexist.
  await coach.getByTestId("mode-player").first().click();
  await coach.keyboard.press("s");
  const livePt = await mapPoint(coach, 0.5, 0.35);
  await coach.mouse.click(livePt.x, livePt.y);
  await coach.getByTestId("comment-input").fill("Live replay callout");
  await coach.keyboard.press("Enter");
  await expect(coach.getByTestId("save-status")).toHaveAttribute("data-state", "saved");

  const viewports = [
    { width: 344, height: 615 },
    { width: 360, height: 800 },
    { width: 390, height: 844 },
    { width: 768, height: 1024 },
    { width: 615, height: 344 },
  ];

  const ctx = await phoneContext(browser, viewports[0]!);
  const phone = await ctx.newPage();
  await phone.goto(url);
  await phone.locator("#join-name").fill("MobileCoach");
  await phone.keyboard.press("Enter");
  await expect(phone.getByTestId("join-card")).toBeHidden();
  await expect(phone.locator(".phone.phone-player")).toBeVisible();
  await expect(phone.getByTestId("match-tier")).toHaveText("Full replay");

  for (const vp of viewports) {
    await phone.setViewportSize(vp);
    await phone.evaluate(() => new Promise<void>((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok()))));
    await checkPhoneLayout(phone);

    // Open More -> verify Notes row + badge count -> open Notes sheet while staying in Player!
    await phone.getByTestId("phone-more").click();
    await expect(phone.getByTestId("phone-more-sheet")).toBeVisible();
    await expect(phone.getByTestId("phone-notes-count")).toHaveText("4");
    await checkPhoneLayout(phone);

    await phone.getByTestId("phone-notes").click();
    const sheet = phone.getByTestId("phone-notes-sheet");
    await expect(sheet).toBeVisible();
    // Still in Phone Player mode!
    await expect(phone.locator(".phone.phone-player")).toBeVisible();
    await checkPhoneLayout(phone);

    await expect(sheet.getByTestId("live-callout-list")).toContainText("Live replay callout");
    await expect(sheet.getByTestId("callout-list")).toContainText("Hold bridge high ground");
    await expect(sheet.getByTestId("callout-list")).toContainText("Collapse after parry");
    await expect(sheet.getByTestId("scene-note")).toContainText("Line 5: Reset for mid-boss once two pickoffs land.");

    // Close before resizing to next viewport.
    if (vp.width > vp.height) {
      await phone.getByTestId("dock-events").click();
      await expect(sheet).toHaveCount(0);
    } else {
      await phone.keyboard.press("Escape");
      await expect(sheet).toHaveCount(0);
      // Focus restored cleanly to `phone-more` even though `phone-notes` inside `phone-more-sheet` unmounted!
      await expect(phone.getByTestId("phone-more")).toBeFocused();
    }
  }

  // Verify scene selector switching + replay jump button inside Notes without leaving Player.
  await phone.setViewportSize({ width: 390, height: 844 });
  await phone.getByTestId("phone-more").click();
  await phone.getByTestId("phone-notes").click();
  const sheet = phone.getByTestId("phone-notes-sheet");
  await expect(sheet).toBeVisible();

  // Scrub away from 0:32, then use `phone-notes-jump` to seek right back to 0:32 while Notes stays open.
  await phone.getByTestId("match-time").evaluate((el) => {
    (el as HTMLInputElement).value = "90";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await expect(phone.getByTestId("match-clock")).toContainText("1:30 /");
  await sheet.getByTestId("phone-notes-jump").click();
  await expect(phone.getByTestId("match-clock")).toContainText("0:32 /");
  await expect(sheet).toBeVisible();
  await expect(phone.locator(".phone.phone-player")).toBeVisible();

  // Switch to empty Scene 1 via `phone-notes-scene` -> scene callouts & note hide while live callout remains.
  const select = sheet.getByTestId("phone-notes-scene");
  const firstVal = await select.locator("option").first().getAttribute("value");
  await select.selectOption(firstVal!);
  await expect(sheet.getByTestId("callout-list")).toHaveCount(0);
  await expect(sheet.getByTestId("scene-note")).toHaveCount(0);
  await expect(sheet.getByTestId("live-callout-list")).toContainText("Live replay callout");

  await ctx.close();
  await coach.context().close();
});

test("People list No access indicator (backlog:118): desktop PeopleList, SessionPeople, and phone Games sheet show warn No access without breaking .banner.no-access", async ({ browser }) => {
  const links = [
    await newBoardUrl(server, "Board A"),
    await newBoardUrl(server, "Board B"),
    await newBoardUrl(server, "Board C"),
  ];
  const boardOf = (u: string) => /\/b\/([^#]+)#/.exec(u)![1]!;
  const [, firstBoard, firstToken] = /\/b\/([^#]+)#(.+)$/.exec(links[0]!)!;
  const created = await fetch(`${server.url}/api/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Series Review", board: firstBoard, board_token: firstToken }),
  });
  const s = (await created.json()) as { session: string; owner_token: string };
  const sessionUrl = `${server.url}/s/${s.session}#${s.owner_token}`;

  const coach = await joinNew(browser, sessionUrl, "Coach");
  for (let i = 1; i < 3; i++) {
    await coach.getByTestId("add-game").click();
    await coach.getByTestId("add-paste").fill(links[i]!);
    await coach.getByTestId("add-paste-go").click();
    await expect(coach.getByTestId("game-tab")).toHaveCount(i + 1);
    await expect.poll(() => coach.getByTestId("board").getAttribute("data-board")).toBe(boardOf(links[i]!));
  }
  await coach.getByTestId("game-tab").nth(0).click();
  await expect.poll(() => coach.getByTestId("board").getAttribute("data-board")).toBe(boardOf(links[0]!));

  // Revoke session grant on Board C (`links[2]`).
  const [, cBoard, cToken] = /\/b\/([^#]+)#(.+)$/.exec(links[2]!)!;
  const cAuth = { authorization: `Bearer ${cToken}` };
  const cLinks = (await (await fetch(`${server.url}/api/boards/${cBoard}/links`, { headers: cAuth })).json()) as Array<{ link_id: string; label: string }>;
  const cGrant = cLinks.find((l) => l.label.startsWith("Session: "))!;
  expect((await fetch(`${server.url}/api/boards/${cBoard}/links/${cGrant.link_id}`, { method: "DELETE", headers: cAuth })).status).toBe(204);

  // Desktop follower joins and follows Coach on Board A.
  const desktopFollower = await joinNew(browser, sessionUrl, "Student");
  await desktopFollower.getByTestId("follow-Coach").click();

  // Phone follower joins at 390×844 and follows Coach on Board A.
  const phoneCtx = await phoneContext(browser, { width: 390, height: 844 });
  const phoneFollower = await phoneCtx.newPage();
  await phoneFollower.goto(sessionUrl);
  await phoneFollower.locator("#join-name").fill("MobileStudent");
  await phoneFollower.keyboard.press("Enter");
  await expect(phoneFollower.getByTestId("join-card")).toBeHidden();
  await phoneFollower.getByTestId("follow-presenter").click();

  // Coach opens revoked Board C.
  await coach.getByTestId("game-tab").nth(2).click();
  const deadBanner = coach.getByTestId("no-access");
  await expect(deadBanner).toBeVisible();
  // `.banner.no-access` fixed positioning is completely untouched.
  await expect(deadBanner).toHaveCSS("position", "fixed");

  // Desktop follower stays on Board A and shows "No access" in follow-chip, PeopleList `me`, AND SessionPeople!
  await expect(desktopFollower.getByTestId("follow-where")).toHaveText("No access");
  const warnColor = await desktopFollower.getByTestId("follow-where").evaluate((el) => getComputedStyle(el).color);
  await expect(desktopFollower.getByTestId("people-no-access")).toHaveText("No access");
  await expect(desktopFollower.getByTestId("people-no-access")).toHaveCSS("color", warnColor);
  await expect(desktopFollower.locator('.person[data-person="me"] .state')).toContainText("following Coach · No access");
  await expect(desktopFollower.getByTestId("session-person-no-access")).toHaveText("No access");
  await expect(desktopFollower.getByTestId("session-person-no-access")).toHaveCSS("color", warnColor);

  // Late desktop joiner who clicks Follow directly from SessionPeople while Coach is ALREADY on Board C
  // also gets `following Coach · No access` in PeopleList `me` and SessionPeople!
  const lateDesktop = await joinNew(browser, sessionUrl, "LateJoiner");
  await lateDesktop.getByTestId("session-follow-Coach").click();
  await expect(lateDesktop.getByTestId("people-no-access")).toHaveText("No access");
  await expect(lateDesktop.locator('.person[data-person="me"] .state')).toContainText("following Coach · No access");
  await expect(lateDesktop.getByTestId("session-person-no-access")).toHaveText("No access");

  // Phone follower opens Games sheet and sees `No access` in `games-people` with 0 px overflow!
  await expect(phoneFollower.getByTestId("follow-where")).toHaveText("No access");
  await phoneFollower.getByTestId("games-open").click();
  await expect(phoneFollower.getByTestId("games-sheet")).toBeVisible();
  await expect(phoneFollower.getByTestId("games-person-no-access")).toHaveText("No access");
  await expect(phoneFollower.getByTestId("games-person-no-access")).toHaveCSS("color", warnColor);
  expect(await phoneFollower.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await phoneFollower.keyboard.press("Escape");

  // Coach moves to accessible Board B -> followers move to Board B and all "No access" indicators clear!
  await coach.getByTestId("game-tab").nth(1).click();
  await expect.poll(() => desktopFollower.getByTestId("board").getAttribute("data-board")).toBe(boardOf(links[1]!));
  await expect(desktopFollower.getByTestId("people-no-access")).toHaveCount(0);
  await expect(desktopFollower.getByTestId("session-person-no-access")).toHaveCount(0);
  await expect.poll(() => phoneFollower.getByTestId("board").getAttribute("data-board")).toBe(boardOf(links[1]!));
  await expect(phoneFollower.getByTestId("follow-where")).not.toHaveText("No access");

  await phoneCtx.close();
  await lateDesktop.context().close();
  await desktopFollower.context().close();
  await coach.context().close();
});

test("Codepoint-aware InlineEdit (TD-106): 48-codepoint astral scene name and 24-codepoint emoji roster/tab names round-trip cleanly", async ({ browser }) => {
  const url = await newBoardUrl(server, "Astral InlineEdit");
  const [, board, token] = /\/b\/([^#]+)#(.+)$/.exec(url)!;
  const created = await fetch(`${server.url}/api/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Astral Session", board, board_token: token }),
  });
  const s = (await created.json()) as { session: string; owner_token: string };
  const page = await joinNew(browser, `${server.url}/s/${s.session}#${s.owner_token}`, "Coach");

  // 1. Scene name: 48 astral codepoints (96 UTF-16 units), plus 3 overflow emoji clipped live to 48!
  const scene48 = "𝐀𝐁𝐂🔥".repeat(12);
  expect([...scene48]).toHaveLength(48);
  expect(scene48.length).toBe(96);

  await page.getByTestId("scene-name").click();
  await page.getByTestId("scene-name-input").fill(`${scene48}🎯🎯🎯`);
  await expect(page.getByTestId("scene-name-input")).toHaveValue(scene48);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("save-status")).toHaveAttribute("data-state", "saved");
  await expect(page.getByTestId("scene-name")).toHaveText(scene48);

  // 2. Roster slot name: 24 emoji (48 UTF-16 units) via context menu -> Rename…
  const roster24 = "🔥🎯".repeat(12);
  expect([...roster24]).toHaveLength(24);
  expect(roster24.length).toBe(48);

  await page.locator('.tb-player[data-slot="Amber-0"]:visible').first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename…" }).click();
  await page.getByTestId("tb-name-input").fill(`${roster24}🌊`);
  await expect(page.getByTestId("tb-name-input")).toHaveValue(roster24);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("save-status")).toHaveAttribute("data-state", "saved");
  await expect(page.getByTestId("tb-name").first()).toHaveText(roster24);

  // 3. Session tab name: 24 astral codepoints (48 UTF-16 units) via double-click on game-tab.
  const tab24 = "𝐆𝐚𝐦𝐞🔥🎯".repeat(4);
  expect([...tab24]).toHaveLength(24);
  await page.getByTestId("game-tab").first().dblclick();
  await page.getByTestId("tab-name-input").fill(`${tab24}extra`);
  await expect(page.getByTestId("tab-name-input")).toHaveValue(tab24);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("game-tab").first().getByTestId("tab-name")).toHaveText(tab24);

  // Reload to prove the server accepted and persisted every astral scalar value without rejection!
  await page.reload();
  await expect(page.getByTestId("save-status")).toHaveAttribute("data-state", "saved");
  await expect(page.getByTestId("scene-name")).toHaveText(scene48);
  await expect(page.getByTestId("tb-name").first()).toHaveText(roster24);
  await expect(page.getByTestId("game-tab").first().getByTestId("tab-name")).toHaveText(tab24);

  await page.context().close();
});

test("TD-41 cancelable desktop parse: match-switch and board unmount invoke replay_cancel immediately without error notices", async ({ browser }) => {
  const MATCH_A = 130816711;
  const MATCH_B = 130816712;

  const cancelCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await cancelCtx.addInitScript(
    ({ mA, mB }) => {
      const w = window as unknown as {
        __started: Array<{ id: string; parseId?: string }>;
        __cancelled: string[];
        __TAURI_INTERNALS__: unknown;
      };
      w.__started = [];
      w.__cancelled = [];
      w.__TAURI_INTERNALS__ = {
        invoke: (cmd: string, args?: { id?: string; parseId?: string }) => {
          if (cmd === "replays_list") {
            return Promise.resolve([
              { id: String(mA), lastModified: Date.now() - 10_000, size: 50_000_000 },
              { id: String(mB), lastModified: Date.now() - 20_000, size: 50_000_000 },
            ]);
          }
          if (cmd === "replay_timeline") {
            w.__started.push({ id: String(args?.id), ...(args?.parseId ? { parseId: args.parseId } : {}) });
            // Never resolves on its own: simulates a 15 s native parse in flight.
            return new Promise(() => {});
          }
          if (cmd === "replay_cancel") {
            if (args?.parseId) w.__cancelled.push(args.parseId);
            return Promise.resolve(null);
          }
          if (cmd === "app_update") return Promise.resolve(null);
          return Promise.reject("unknown_command");
        },
      };
    },
    { mA: MATCH_A, mB: MATCH_B },
  );
  const cancelPage = await cancelCtx.newPage();
  const cancelUrl = await newBoardUrl(server, "TD-41 Cancel");
  await cancelPage.goto(cancelUrl);
  await cancelPage.locator("#join-name").fill("Coach");
  await cancelPage.keyboard.press("Enter");
  await expect(cancelPage.getByTestId("join-card")).toBeHidden();
  await expect(cancelPage.getByTestId("save-status")).toHaveAttribute("data-state", "saved");

  await cancelPage.getByTestId("mode-player").click();
  await revealControls(cancelPage, "match-id");
  await cancelPage.getByTestId("match-pick").click();
  await cancelPage.locator(`[data-testid="picker-card"][data-match="${MATCH_A}"]`).click();

  await expect
    .poll(() => cancelPage.evaluate(() => (window as unknown as { __started: Array<{ id: string; parseId?: string }> }).__started.length))
    .toBe(1);
  const firstStart = await cancelPage.evaluate(
    () => (window as unknown as { __started: Array<{ id: string; parseId?: string }> }).__started[0]!,
  );
  expect(firstStart.id).toBe(String(MATCH_A));
  expect(firstStart.parseId).toBeTruthy();

  // Switch to MATCH_B mid-parse -> immediately cancels firstStart.parseId with zero error notice!
  await revealControls(cancelPage, "match-id");
  await cancelPage.getByTestId("match-id").fill(String(MATCH_B));
  await cancelPage.getByTestId("match-load").click();
  await expect
    .poll(() => cancelPage.evaluate(() => (window as unknown as { __cancelled: string[] }).__cancelled))
    .toEqual([firstStart.parseId]);
  await expect(cancelPage.getByTestId("match-notice")).toHaveCount(0);

  // Start local parse on MATCH_B via upload picker, then leave the board -> unmount cancels too!
  await cancelPage.getByTestId("replay-prompt-summary").click();
  await revealControls(cancelPage, "match-upload");
  await cancelPage.getByTestId("match-upload").click();
  await cancelPage.locator(`[data-testid="picker-card"][data-match="${MATCH_B}"]`).click();
  await expect
    .poll(() => cancelPage.evaluate(() => (window as unknown as { __started: Array<{ id: string; parseId?: string }> }).__started.length))
    .toBe(2);
  const secondStart = await cancelPage.evaluate(
    () => (window as unknown as { __started: Array<{ id: string; parseId?: string }> }).__started[1]!,
  );
  await cancelPage.evaluate(() => history.pushState(null, "", "/"));
  await cancelPage.evaluate(() => window.dispatchEvent(new PopStateEvent("popstate")));
  await expect
    .poll(() => cancelPage.evaluate(() => (window as unknown as { __cancelled: string[] }).__cancelled))
    .toEqual([firstStart.parseId, secondStart.parseId]);
  await cancelCtx.close();
});

test("TD-48 desktop pre-parse format check and browser stale client WASM re-parse with local credit label", async ({ browser }) => {
  const MATCH_STALE = 130816713;
  const MATCH_BROWSER = 130816714;

  // --- Part A: Desktop TD-48 pre-parse format check + clearing UpdateBanner "Later" ---
  const precheckUrl = await newBoardUrl(server, "TD-48 Precheck");
  writeScopedBoardTimeline(precheckUrl, MATCH_STALE, syntheticTimeline(MATCH_STALE, { current: false, source: "client" }));

  const preCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await preCtx.addInitScript(
    ({ mStale }) => {
      const w = window as unknown as { __timelineCalls: number; __TAURI_INTERNALS__: unknown };
      w.__timelineCalls = 0;
      w.__TAURI_INTERNALS__ = {
        invoke: (cmd: string) => {
          if (cmd === "app_update") return Promise.resolve({ version: "0.9.0", kind: "install", parser_format: 1 });
          if (cmd === "parser_info") return Promise.resolve({ parser_format: 1 });
          if (cmd === "replays_list") return Promise.resolve([{ id: String(mStale), lastModified: Date.now() - 5000, size: 40_000_000 }]);
          if (cmd === "replay_timeline") {
            w.__timelineCalls += 1;
            return Promise.resolve([]);
          }
          return Promise.reject("unknown_command");
        },
      };
    },
    { mStale: MATCH_STALE },
  );
  const prePage = await preCtx.newPage();
  await prePage.goto(precheckUrl);
  await prePage.locator("#join-name").fill("Coach");
  await prePage.keyboard.press("Enter");
  await expect(prePage.getByTestId("join-card")).toBeHidden();
  await expect(prePage.getByTestId("save-status")).toHaveAttribute("data-state", "saved");

  // UpdateBanner appears on mount; user dismisses it with "Later".
  await expect(prePage.getByTestId("app-update-banner")).toBeVisible();
  await prePage.getByTestId("app-update-later").click();
  await expect(prePage.getByTestId("app-update-banner")).toHaveCount(0);

  // Load the stale match -> `parser_info` (1) < `timeline_format` (TIMELINE_FORMAT):
  // 1) Immediately offers "update" ("Update the mapcro app") WITHOUT calling `replay_timeline`!
  // 2) Clears "Later" and immediately brings back `app-update-banner` with "Install"!
  await prePage.getByTestId("mode-player").click();
  await revealControls(prePage, "match-id");
  await prePage.getByTestId("match-id").fill(String(MATCH_STALE));
  await prePage.getByTestId("match-load").click();

  await expect(prePage.getByTestId("match-tier")).toHaveAttribute("data-stale", "true", { timeout: 5000 });
  await expect(prePage.getByTestId("match-reparse")).toHaveAttribute("data-offer", "update", { timeout: 5000 });
  await expect(prePage.getByTestId("match-reparse-text")).toHaveText("Update the mapcro app");
  await expect(prePage.getByTestId("match-reparse-go")).toHaveCount(0);
  await expect(prePage.getByTestId("app-update-banner")).toBeVisible();
  await expect(prePage.getByTestId("app-update-install")).toBeVisible();
  expect(await prePage.evaluate(() => (window as unknown as { __timelineCalls: number }).__timelineCalls)).toBe(0);
  await preCtx.close();

  // --- Part C: Browser stale client-parsed timeline -> credit label + 1-click WASM re-parse ---
  const browserUrl = await newBoardUrl(server, "Browser Stale Client");
  writeScopedBoardTimeline(browserUrl, MATCH_BROWSER, syntheticTimeline(MATCH_BROWSER, { current: false, source: "client" }));
  const bPage = await joinNew(browser, browserUrl, "Coach");
  await bPage.getByTestId("mode-player").click();
  await revealControls(bPage, "match-id");
  await bPage.getByTestId("match-id").fill(String(MATCH_BROWSER));
  await bPage.getByTestId("match-load").click();

  await expect(bPage.getByTestId("match-tier")).toHaveAttribute("data-stale", "true");
  await expect(bPage.getByTestId("match-credit")).toHaveText("Replay: parsed on your machine");
  await expect(bPage.getByTestId("match-credit-source")).toHaveText("Replay: parsed on your machine");

  const staleBar = bPage.getByTestId("match-client-stale");
  await expect(staleBar).toBeVisible();
  await expect(bPage.getByTestId("match-client-stale-text")).toHaveText("Outdated");
  await expect(bPage.getByTestId("parse-browser")).toHaveCount(1);

  const chooserPromise = bPage.waitForEvent("filechooser");
  await staleBar.getByTestId("parse-browser").click();
  const chooser = await chooserPromise;
  await chooser.setFiles({
    name: `${MATCH_BROWSER}.dem`,
    mimeType: "application/octet-stream",
    buffer: Buffer.from(minimal6v6DemoBytes()),
  });

  await expect(bPage.getByTestId("match-tier")).not.toHaveAttribute("data-stale", "true", { timeout: 15_000 });
  await expect(bPage.getByTestId("match-tier")).toHaveText("Full replay");
  await expect(bPage.getByTestId("match-client-stale")).toHaveCount(0);
  await expect(bPage.getByTestId("match-credit")).toHaveText("Replay: parsed on your machine");

  await bPage.context().close();
});

test("Map visual craft: TD-31 stencil bump hero drags, tight non-overlapping fallback camp rings, and RiftRings under hero tokens", async ({ browser }) => {
  const url = await newBoardUrl(server, "Map Visual Craft");
  const a = await joinNew(browser, url, "Coach");
  const b = await joinNew(browser, url, "Analyst");

  await expect(a.locator(".mapbox .mm-host")).toHaveAttribute("data-pack", "none");

  // 1. TD-31: Drag Sapphire-0 into the top stencil bump (`fx ≈ 0.56, fy ≈ -0.04`) and Amber-0 into
  //    the bottom stencil bump (`fx ≈ 0.44, fy ≈ 1.04`), well past the old 43/45 inner disc (`y = 44..956`).
  await dragToken(a, "Sapphire-0", 0.56, -0.05);
  await dragToken(a, "Amber-0", 0.44, 1.05);
  await expect(a.getByTestId("save-status")).toHaveAttribute("data-state", "saved");

  const topAt = await tokenAt(a, "Sapphire-0");
  const botAt = await tokenAt(a, "Amber-0");
  // Old radius-43 disc capped view y to [44.4, 955.6]; bumps reach beyond [0, 1000]!
  expect(topAt.y).toBeLessThan(20);
  expect(botAt.y).toBeGreaterThan(980);

  // 2. Fallback camp selection rings (`backlog:1254`): marquee-select east-of-mid camp cluster and
  //    verify zero ring overlap on both local `.mk.camp.picked::after` and peer `.picks .pick-ring`!
  const p0 = await mapPoint(a, 0.655, 0.355);
  const p1 = await mapPoint(a, 0.728, 0.468);
  await a.mouse.move(p0.x, p0.y);
  await a.mouse.down();
  await a.mouse.move(p1.x, p1.y, { steps: 6 });
  await a.mouse.up();

  const pickedCamps = a.locator(".mapbox .mk.camp.picked");
  await expect.poll(() => pickedCamps.count()).toBeGreaterThanOrEqual(4);

  const localRings = await pickedCamps.evaluateAll((els) =>
    els.map((el) => {
      const box = el.getBoundingClientRect();
      const after = getComputedStyle(el, "::after");
      const insetPx = parseFloat(after.top) || 0;
      return {
        key: el.getAttribute("data-key") ?? "",
        cx: box.left + box.width / 2,
        cy: box.top + box.height / 2,
        r: box.width / 2 - insetPx,
      };
    }),
  );
  for (let i = 0; i < localRings.length; i++) {
    for (let j = i + 1; j < localRings.length; j++) {
      const d = Math.hypot(localRings[i]!.cx - localRings[j]!.cx, localRings[i]!.cy - localRings[j]!.cy);
      expect(d, `${localRings[i]!.key} vs ${localRings[j]!.key}`).toBeGreaterThan(localRings[i]!.r + localRings[j]!.r);
    }
  }

  const peerRings = b.locator('.picks[data-picks="Coach"] .pick-ring');
  await expect.poll(() => peerRings.count()).toBe(localRings.length);
  const peerBoxes = await peerRings.evaluateAll((els) =>
    els.map((el) => {
      const box = el.getBoundingClientRect();
      return { cx: box.left + box.width / 2, cy: box.top + box.height / 2, r: box.width / 2 };
    }),
  );
  for (let i = 0; i < peerBoxes.length; i++) {
    for (let j = i + 1; j < peerBoxes.length; j++) {
      const d = Math.hypot(peerBoxes[i]!.cx - peerBoxes[j]!.cx, peerBoxes[i]!.cy - peerBoxes[j]!.cy);
      expect(d).toBeGreaterThan(peerBoxes[i]!.r + peerBoxes[j]!.r);
    }
  }
  await a.keyboard.press("Escape");

  // 3. Rift capture rings under hero tokens (`backlog:1267`): load a contested rift replay where
  //    Amber-0 stands right on the west rift, and verify `rift-rings` paints BEFORE `.tokens`!
  const riftMatch = 130816715;
  await uploadSyntheticReplay(a, riftMatch, syntheticTimeline(riftMatch, { riftContest: true }));
  await a.getByTestId("match-time").evaluate((el) => {
    (el as HTMLInputElement).value = "35";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const rings = a.getByTestId("rift-rings");
  await expect(rings).toBeVisible();
  await expect(rings).toHaveAttribute("data-amber", "65");
  await expect(rings).toHaveAttribute("data-sapphire", "45");

  const zOrder = await a.evaluate(() => {
    const riftEl = document.querySelector('[data-testid="rift-rings"]');
    const tokensEl = document.querySelector(".mm-overlay.map > .tokens");
    const heroTok = document.querySelector('.mm-overlay.map .tok[data-slot="Amber-0"]');
    if (!riftEl || !tokensEl || !heroTok) return { beforeTokens: false, heroAboveRift: false };
    const beforeTokens = Boolean(riftEl.compareDocumentPosition(tokensEl) & Node.DOCUMENT_POSITION_FOLLOWING);
    const r = heroTok.getBoundingClientRect();
    // Sample along the outer capture ring (radius ≈ 0.47 * box) where hero token & rift ring intersect,
    // plus stack order at center (`elementsFromPoint` returns topmost first).
    const stack = document.elementsFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    const heroIdx = stack.findIndex((el) => Boolean(el.closest('.tok[data-slot="Amber-0"]')));
    const riftIdx = stack.findIndex((el) => Boolean(el.closest('[data-testid="rift-rings"]')));
    return {
      beforeTokens,
      heroAboveRift: heroIdx >= 0 && (riftIdx === -1 || heroIdx < riftIdx),
    };
  });
  expect(zOrder).toEqual({ beforeTokens: true, heroAboveRift: true });

  await b.context().close();
  await a.context().close();
});
