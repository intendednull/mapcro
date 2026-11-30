// Sessions, the client (sessions.md §7, §8, §10 phase 2): a board becomes a session with
// "+ Add game"; boards are added from Your boards or a pasted link; tabs switch, are removed and
// brought back with Undo (the toast's, and the app's one undo), renamed, reordered; `?tab=` names
// the open tab across a reload; a second device on the session link sees the same tabs, and a
// view link can't edit them. Also `Ready.kind`: a session's link on a board page is refused.

import { expect, test } from "./fixtures";
import { dragToken, joinNew, tokenAt } from "./helpers";
import { phoneContext } from "./phone-layout";
import { Server, newBoardUrl } from "./server";
import { activeBoard, boardOf, tabNames, tabParam, tabs, threeTabs as three } from "./session-helpers";

const threeTabs = (browser: Parameters<typeof joinNew>[0]) => three(server, browser);

let server: Server;
test.beforeAll(async () => {
  server = new Server();
  await server.start();
});
test.afterAll(() => server.stop());

test("a board becomes a session; boards are added, switched, removed and undone, renamed, reordered", async ({ browser }) => {
  const { page, a, b, c } = await threeTabs(browser);
  // A pasted board this device doesn't know inherits its live title from add_grant (TD-59).
  expect(await tabNames(page)).toEqual(["Game one", "Game two", "Game three"]);

  // Switch: the board mounts, and the address names the tab.
  await tabs(page).nth(0).click();
  await expect.poll(() => activeBoard(page)).toBe(boardOf(a));
  expect(tabParam(page)).toBe(await tabs(page).nth(0).getAttribute("data-tab"));
  await expect(tabs(page).nth(0)).toHaveAttribute("aria-selected", "true");
  await expect(tabs(page).nth(0)).toHaveAttribute("aria-label", "Game tab, Game one");

  // Remove the open last tab: you move to its left neighbour (not the first); the toast's Undo
  // brings it back.
  await tabs(page).nth(2).click();
  await expect.poll(() => activeBoard(page)).toBe(boardOf(c));
  await tabs(page).nth(2).getByTestId("tab-remove").click();
  await expect(tabs(page)).toHaveCount(2);
  await expect.poll(() => activeBoard(page)).toBe(boardOf(b));
  await expect(page.getByTestId("session-toast")).toContainText("Removed Game three");
  await page.getByTestId("session-toast-undo").click();
  await expect(tabs(page)).toHaveCount(3);
  expect(await tabNames(page)).toEqual(["Game one", "Game two", "Game three"]);

  // Remove again, then the app's Undo button (one history): it re-links it too.
  await tabs(page).nth(2).getByTestId("tab-remove").click();
  await expect(tabs(page)).toHaveCount(2);
  await expect(page.getByTestId("undo")).toBeEnabled();
  await page.getByTestId("undo").click();
  await expect(tabs(page)).toHaveCount(3);
  // One history: remove a tab, then move a hero on the board; Ctrl+Z takes the move back first,
  // then re-links the tab. Redo mirrors it.
  await tabs(page).nth(2).getByTestId("tab-remove").click();
  await expect(tabs(page)).toHaveCount(2);
  const home = await tokenAt(page, "Amber-0");
  await dragToken(page, "Amber-0", 0.3, 0.3);
  await expect.poll(() => tokenAt(page, "Amber-0")).not.toEqual(home);
  const moved = await tokenAt(page, "Amber-0");
  await page.keyboard.press("Control+z");
  await expect.poll(() => tokenAt(page, "Amber-0")).toEqual(home);
  await expect(tabs(page)).toHaveCount(2);
  await page.keyboard.press("Control+z");
  await expect(tabs(page)).toHaveCount(3);
  await page.keyboard.press("Control+Shift+z");
  await expect(tabs(page)).toHaveCount(2);
  await page.keyboard.press("Control+Shift+z");
  await expect.poll(() => tokenAt(page, "Amber-0")).toEqual(moved);
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  await expect(tabs(page)).toHaveCount(3);
  await expect.poll(() => tokenAt(page, "Amber-0")).toEqual(home);

  // Rename: double-click, type, Enter. The board's own title is unchanged.
  await tabs(page).nth(2).dblclick();
  const input = page.getByTestId("tab-name-input");
  await expect(input).toBeFocused();
  await input.fill("Scrim 3");
  await input.press("Enter");
  expect(await tabNames(page)).toEqual(["Game one", "Game two", "Scrim 3"]);
  // From the menu too.
  await tabs(page).nth(0).click({ button: "right" });
  await page.getByTestId("tab-rename").click();
  await page.getByTestId("tab-name-input").fill("Scrim 1");
  await page.getByTestId("tab-name-input").press("Enter");
  expect(await tabNames(page)).toEqual(["Scrim 1", "Game two", "Scrim 3"]);

  // Reorder: drag the last tab onto the first, then Move right from the menu.
  await tabs(page).nth(2).dragTo(tabs(page).nth(0));
  await expect.poll(() => tabNames(page)).toEqual(["Scrim 3", "Scrim 1", "Game two"]);
  await tabs(page).nth(0).click({ button: "right" });
  await page.getByTestId("tab-move-right").click();
  await expect.poll(() => tabNames(page)).toEqual(["Scrim 1", "Scrim 3", "Game two"]);

  // Reload on ?tab=: the same tab opens.
  await tabs(page).nth(1).click();
  await expect.poll(() => activeBoard(page)).toBe(boardOf(c));
  const tab = tabParam(page);
  await page.reload();
  await expect.poll(() => activeBoard(page)).toBe(boardOf(c));
  expect(tabParam(page)).toBe(tab);
  expect(await tabNames(page)).toEqual(["Scrim 1", "Scrim 3", "Game two"]);
  // A tab that's gone opens the first, and the address says so.
  const url = new URL(page.url());
  url.searchParams.set("tab", "0".repeat(32));
  await page.goto(url.href);
  await expect.poll(() => activeBoard(page)).toBe(boardOf(a));
  await expect.poll(() => tabParam(page)).toBe(await tabs(page).nth(0).getAttribute("data-tab"));

  // Your boards lists the session, with its games.
  await page.goto(server.url);
  const row = page.locator('[data-testid="known-board"][data-kind="session"]');
  await expect(row.getByTestId("known-title")).toHaveText("Game one");
  await expect(row.getByTestId("known-games")).toHaveText("3 games");
  await row.getByTestId("known-title").click();
  await expect(tabs(page)).toHaveCount(3);
});

test("a second device on the session link sees the same tabs, live; a view link can't edit them", async ({ browser }) => {
  const { page, a, b } = await threeTabs(browser);
  const sessionLink = page.url();
  const [, session, owner] = /\/s\/([^?#]+)\?[^#]*#(.+)$/.exec(sessionLink)!;
  const other = await joinNew(browser, sessionLink, "Peer");
  expect(await tabNames(other)).toEqual(await tabNames(page));
  // It opens the tab its link names, through the session (no board link on this device).
  await expect.poll(() => activeBoard(other)).toBe(await activeBoard(page));
  await expect(other.getByTestId("save-status")).toHaveAttribute("data-can-edit", "true");
  // No board link leaks to it: no Share or Open in app for the board, and Your boards on its
  // landing holds only the session.
  await expect(other.getByTestId("share")).toHaveCount(0);
  // Live: a rename and a removal on one show on the other.
  await tabs(page).nth(0).dblclick();
  await page.getByTestId("tab-name-input").fill("Renamed");
  await page.getByTestId("tab-name-input").press("Enter");
  await expect.poll(() => tabNames(other)).toEqual(["Renamed", "Game two", "Game three"]);
  // A peer removes the tab the other is on: it moves to the left neighbour.
  await tabs(other).nth(1).click();
  await expect.poll(() => activeBoard(other)).toBe(boardOf(b));
  await tabs(page).nth(1).getByTestId("tab-remove").click();
  await expect.poll(() => tabNames(other)).toEqual(["Renamed", "Game three"]);
  await expect.poll(() => activeBoard(other)).toBe(boardOf(a));
  await page.getByTestId("session-toast-undo").click();
  await expect.poll(() => tabNames(other)).toEqual(["Renamed", "Game two", "Game three"]);
  await other.goto(server.url);
  await expect(other.locator('[data-testid="known-board"]')).toHaveCount(1);
  await expect(other.locator('[data-testid="known-board"]')).toHaveAttribute("data-kind", "session");

  // A view link: the tabs, read only.
  const r = await fetch(`${server.url}/api/sessions/${session}/links`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${owner}` },
    body: JSON.stringify({ role: "view", label: "guest" }),
  });
  const { token } = (await r.json()) as { token: string };
  const viewer = await joinNew(browser, `${server.url}/s/${session}#${token}`, "Viewer");
  await expect(viewer.getByTestId("game-strip")).toHaveAttribute("data-can-edit", "false");
  expect(await tabNames(viewer)).toEqual(["Renamed", "Game two", "Game three"]);
  await expect(viewer.getByTestId("tab-remove")).toHaveCount(0);
  await expect(viewer.getByTestId("add-game")).toHaveCount(0);
  await expect(viewer.getByTestId("session-share")).toHaveCount(0);
  await tabs(viewer).nth(0).dblclick();
  await expect(viewer.getByTestId("tab-name-input")).toHaveCount(0);
  await tabs(viewer).nth(0).click({ button: "right" });
  await expect(viewer.getByTestId("tab-menu")).toHaveCount(0);
  await expect(viewer.getByTestId("session-title")).not.toHaveAttribute("role", "button");
  // It can switch tabs, and each board is view only for it.
  await tabs(viewer).nth(1).click();
  await expect.poll(() => activeBoard(viewer)).toBe(boardOf(b));
  await expect(viewer.getByTestId("save-status")).toHaveAttribute("data-can-edit", "false");
  expect(await tabNames(page)).toEqual(["Renamed", "Game two", "Game three"]);
});

test("the same board twice, once with Can view: each tab opens it at its own grant", async ({ browser }) => {
  const { page, b } = await threeTabs(browser);
  // On a fresh device, so the tabs open through their grants (not this device's own link).
  const other = await joinNew(browser, page.url(), "Peer");
  await page.getByTestId("add-game").click();
  await page.getByTestId("add-view").check();
  await page.getByTestId("add-paste").fill(b);
  await page.getByTestId("add-paste-go").click();
  await expect(tabs(page)).toHaveCount(4);
  await expect(tabs(other)).toHaveCount(4);
  await tabs(other).nth(1).click();
  await expect.poll(() => activeBoard(other)).toBe(boardOf(b));
  await expect(other.getByTestId("save-status")).toHaveAttribute("data-can-edit", "true");
  await tabs(other).nth(3).click();
  await expect(other.getByTestId("save-status")).toHaveAttribute("data-can-edit", "false");
  await expect(other.getByTestId("save-status")).toHaveAttribute("data-state", "saved");
  await tabs(other).nth(1).click();
  await expect(other.getByTestId("save-status")).toHaveAttribute("data-can-edit", "true");
});

test("the session's Share mints session links; a board's own link still opens it alone", async ({ browser }) => {
  const { page, b } = await threeTabs(browser);
  await page.getByTestId("session-share").click();
  await expect(page.getByTestId("share-dialog")).toBeVisible();
  await expect(page.getByTestId("share-clone")).toHaveCount(0);
  await page.locator("#mint-label").fill("Team");
  await page.locator("#mint-label").press("Enter");
  await expect(page.getByTestId("minted-url")).toContainText(`/s/${new URL(page.url()).pathname.split("/")[2]}#`);
  await page.keyboard.press("Escape");
  // The board alone, by its own link: no strip, its own title and Share.
  const alone = await joinNew(browser, b, "Alone");
  await expect(alone.getByTestId("game-strip")).toHaveCount(0);
  await expect(alone.getByTestId("board-title")).toHaveText("Game two");
  await expect(alone.getByTestId("share")).toBeVisible();
  await expect(alone.getByTestId("add-game")).toBeVisible();
});

test("Ready.kind: a session's token on a board page, or a board's on a session page, opens nothing", async ({ browser }) => {
  const a = await newBoardUrl(server, "Kind check");
  const [, board, token] = /\/b\/([^#]+)#(.+)$/.exec(a)!;
  const r = await fetch(`${server.url}/api/sessions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Kinds" }) });
  const s = (await r.json()) as { session: string; owner_token: string };
  const page = await (await browser.newContext()).newPage();
  await page.goto(`${server.url}/b/${s.session}#${s.owner_token}`);
  await expect(page.getByTestId("dead-link")).toBeVisible();
  await expect(page.getByTestId("save-status")).toHaveAttribute("data-connection", "closed");
  await page.goto(`${server.url}/s/${board}#${token}`);
  await expect(page.getByTestId("dead-link")).toBeVisible();
  await expect(page.getByTestId("game-tab")).toHaveCount(0);
  // An empty session opens on its strip alone.
  await page.goto(`${server.url}/s/${s.session}#${s.owner_token}`);
  await expect(page.getByTestId("session-empty")).toHaveText("No games");
  await expect(page.getByTestId("add-game")).toBeVisible();
});

test("touch Games sheet focuses on open, closes on Escape, and auto-closes across tab, mode, and layout switches (Pass 007 #2)", async ({ browser }) => {
  const { page, a, b } = await threeTabs(browser);
  const url = page.url();
  const ctx = await phoneContext(browser, { width: 390, height: 844 });
  const phone = await ctx.newPage();
  await phone.goto(url);
  await phone.locator("#join-name").fill("Mobile");
  await phone.keyboard.press("Enter");
  await expect(phone.getByTestId("board")).toHaveAttribute("data-layout", "phone");

  const openBtn = phone.getByTestId("games-open");
  const sheet = phone.getByTestId("games-sheet");

  // Opening games-sheet moves focus inside the dialog so immediate Escape dismisses it and restores focus.
  await openBtn.tap();
  await expect(sheet).toBeVisible();
  expect(await sheet.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await phone.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  expect(await phone.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe("games-open");

  // Switching board/tab (picking a row or peer removing the active tab) closes games-sheet.
  await openBtn.tap();
  await expect(sheet).toBeVisible();
  await sheet.getByTestId("games-row").nth(0).getByTestId("games-pick").tap();
  await expect(sheet).toHaveCount(0);
  await expect.poll(() => activeBoard(phone)).toBe(boardOf(a));

  await openBtn.tap();
  await expect(sheet).toBeVisible();
  await tabs(page).nth(0).getByTestId("tab-remove").click();
  await expect.poll(() => activeBoard(phone)).toBe(boardOf(b));
  await expect(sheet).toHaveCount(0);

  // Switching mode (Scene -> Player via followed presenter) auto-closes games-sheet.
  await tabs(page).nth(0).click();
  await expect.poll(() => activeBoard(page)).toBe(boardOf(b));
  const witness = await joinNew(browser, page.url(), "Witness");
  await witness.getByTestId("follow-Coach").click();
  await phone.getByTestId("follow-presenter").tap();
  await openBtn.tap();
  await expect(sheet).toBeVisible();
  await page.getByTestId("mode-player").click();
  await expect(phone.locator(".phone.phone-player")).toBeVisible();
  await expect(sheet).toHaveCount(0);

  // Leaving touch sheet layout (resizing above the touch sheet breakpoint) auto-closes games-sheet.
  await openBtn.tap();
  await expect(sheet).toBeVisible();
  await phone.setViewportSize({ width: 1500, height: 900 });
  await expect(phone.getByTestId("game-strip")).toBeVisible();
  await expect(sheet).toHaveCount(0);

  await ctx.close();
});

test("opening or forgetting a tab's own owner link in another tab reactively updates data-key and open board role (TD-152)", async ({ browser }) => {
  const { page: owner, b } = await threeTabs(browser);
  // Add board B a second time with Can view so the grant is view-only.
  await owner.getByTestId("add-game").click();
  await owner.getByTestId("add-view").check();
  await owner.getByTestId("add-paste").fill(b);
  await owner.getByTestId("add-paste-go").click();
  await expect(tabs(owner)).toHaveCount(4);

  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const sess = await ctx.newPage();
  await sess.goto(owner.url());
  await sess.locator("#join-name").fill("Peer");
  await sess.keyboard.press("Enter");
  await expect(sess.getByTestId("join-card")).toBeHidden();
  await expect(tabs(sess)).toHaveCount(4);

  // Open the 4th tab (view-only grant for board B): data-key has the grant, board is view-only.
  const viewTab = tabs(sess).nth(3);
  await viewTab.click();
  await expect.poll(() => activeBoard(sess)).toBe(boardOf(b));
  await expect(sess.getByTestId("save-status")).toHaveAttribute("data-can-edit", "false");
  const grantKey = (await viewTab.getAttribute("data-key"))!;
  expect(grantKey).toMatch(new RegExp(`^${boardOf(b)} [A-Za-z0-9_-]{22}$`));

  // Open board B's own owner link in another tab of the same browser context: storage event
  // reactively updates data-key and upgrades the already-open tab to edit access without reload.
  const other = await ctx.newPage();
  await other.goto(b);
  await other.locator("#join-name").press("Enter");
  await expect(other.getByTestId("save-status")).toHaveAttribute("data-state", "saved");

  await expect(viewTab).toHaveAttribute("data-key", `${boardOf(b)} `);
  await expect(sess.getByTestId("save-status")).toHaveAttribute("data-can-edit", "true", { timeout: 15_000 });
  await expect(sess.getByTestId("save-status")).toHaveAttribute("data-state", "saved");

  // Forgetting board B from Your boards in the other tab reactively reverts data-key and role.
  await other.goto(server.url);
  await other.locator(`[data-testid="known-board"][data-board="${boardOf(b)}"]`).getByTestId("known-remove").click();
  await expect(viewTab).toHaveAttribute("data-key", grantKey);
  await expect(sess.getByTestId("save-status")).toHaveAttribute("data-can-edit", "false", { timeout: 15_000 });

  await ctx.close();
});
