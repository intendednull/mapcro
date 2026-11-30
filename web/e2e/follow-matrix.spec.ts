// What following does with each piece of view state (spec §8 "Follow mode"), one row per key,
// pinned in real browsers: a presenter, a follower and, for a late joiner, a third. Each row says
// how a person sets the key and how the screen shows it; its `policy` says what the follower sees
//   - when it follows a presenter who already set it, and as the presenter changes it (`mirror`);
//   - after its own change while following (`own`: following stops, or it is its own until the
//     presenter's next change, or it wins while held), and what the rest of its screen keeps
//     (`witness`: Vision and one layer, the follower's own or the presenter's);
//   - after Stop following, and after the presenter leaves (its own back, or the presenter's kept);
//   - for someone who joins the board later and follows;
//   - after the server restarts mid-follow (everyone reconnects).
// A new key is one row. docs/plans/2026-11-11-view-state-sync.md has the registry this checks.
// These are a board's keys. The session's own key, `session.tab` (the open tab), needs a
// session of several boards: its rows are session-follow.spec.ts (sessions.md §9.3).

import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, type Locator, type Page, expect, test } from "./fixtures";
import { joinNew, revealControls, setSpeed, viewOf } from "./helpers";
import { followTimeline, loadSyntheticMatch, scrubTo } from "./match-helpers";
import { Server, newBoardUrl } from "./server";

const ID = "129000101";
const ID2 = "129000102";
const queue = mkdtempSync(join(tmpdir(), "mapcro-e2e-follow-matrix-"));
let upstream: ReturnType<typeof createServer>;
let server: Server;

test.describe.configure({ mode: "parallel" });
test.beforeAll(async () => {
  upstream = createServer((_req, res) => {
    res.writeHead(404);
    res.end("{}");
  });
  await new Promise<void>((ok) => upstream.listen(0, "127.0.0.1", ok));
  const port = (upstream.address() as { port: number }).port;
  server = new Server(undefined, { MATCH_API_BASE: `http://127.0.0.1:${port}`, REPLAY_DIR: queue, REPLAY_PER_CLIENT_PER_HOUR: "200" });
  // Pre-seed the two synthetic replay timelines once per worker so boards attach them directly
  // without repeating the .dem upload/poll cycle on every scenario (TD-34).
  mkdirSync(join(server.dataDir, "replays"), { recursive: true });
  for (const id of [ID, ID2]) writeFileSync(join(server.dataDir, "replays", `${id}-cdn.json`), JSON.stringify(followTimeline(id)));
  await server.start();
});
test.afterAll(() => {
  server.stop();
  upstream.close();
});

const answered = new Set<string>();
/** Load a match as an editor does (serves immediately from pre-seeded cache, falling back to upload). */
const load = (p: Page, id: string) =>
  loadSyntheticMatch(p, queue, id, () => followTimeline(id), { answered, reuseLoaded: true, checkSummaryId: true });

/** Attach a pre-seeded match to `url`'s board via the server API so browsers open straight into Player. */
async function attachMatch(url: string, id = ID) {
  const [, boardId, token] = /\/b\/([^#]+)#(.+)$/.exec(url)!;
  const r = await fetch(`${server.url}/api/boards/${boardId}/matches/${id}`, {
    method: "PUT",
    headers: { authorization: `Bearer ${token}` },
  });
  expect(r.ok, `attach match ${id} on ${boardId}`).toBe(true);
}

/** Create a board with `ID` already attached (and optional extra matches). */
async function boardWithMatch(title: string, extraMatches: string[] = []): Promise<string> {
  const url = await newBoardUrl(server, title);
  for (const id of extraMatches) await attachMatch(url, id);
  await attachMatch(url, ID);
  return url;
}

const clock = async (p: Page) => ((await p.getByTestId("match-clock").textContent()) ?? "").split(" / ")[0]!.trim();
const pressed = async (p: Page, id: string) => (await p.getByTestId(id).getAttribute("aria-pressed")) === "true";
const onOff = (b: boolean) => (b ? "on" : "off");

type V = string;
interface Row {
  key: string;
  /** Sets the key to `v` as a person does (nothing when it already shows `v`). */
  set: (p: Page, v: V) => Promise<void>;
  /** What the screen shows. */
  read: (p: Page) => Promise<V>;
  /** The follower's own value before it follows, and the presenter's. They differ. */
  own: V;
  theirs: V;
  /** What a follower reads when it shows the presenter's `v` (default `v`). */
  seen?: (v: V) => V;
  /** Before the row's test: in Sandbox; or both at a moment; or a state both need. */
  prep?: (a: Page, b: Page) => Promise<void>;
  /** The witnesses this row can't change without changing itself (its own key, or a needed state). */
  noWitness?: Array<"vision" | "cc">;
  /** The follower's own change while following, when it isn't `own` (default: `own`). */
  mine?: V;
  /** Scenarios that don't apply (said why at the row). */
  skip?: Array<"own">;
  policy: Policy;
}
type Side = "own" | "theirs";
interface Policy {
  /** The follower shows the presenter's value, on following and live. */
  mirror: boolean;
  /** A follower's own change: stops following, is its own until the presenter's next change
   * (following goes on), or wins only while held. */
  own: "stops" | "local" | "held";
  /** After an own change that stops: what Vision and Crowd control show. */
  witness?: Partial<Record<"vision" | "cc", Side>>;
  /** After Stop following, and after the presenter leaves. */
  stop: Side;
  leave: Side;
  /** After a server restart mid-follow: still following the presenter (found again by its
   * seat, spec §8), or the follow ends (as when the presenter leaves). */
  reconnect: "follows" | "drops";
}

// ---- the keys ----

const layer = (k: string, d: boolean): Row => ({
  key: `layer.${k}`,
  read: async (p) => {
    await revealControls(p, `${k}-toggle`);
    return onOff(await pressed(p, `${k}-toggle`));
  },
  set: async (p, v) => {
    await revealControls(p, `${k}-toggle`);
    if (onOff(await pressed(p, `${k}-toggle`)) !== v) await p.getByTestId(`${k}-toggle`).click();
  },
  own: onOff(!d),
  theirs: onOff(d),
  noWitness: k === "cc" ? ["cc"] : [],
  policy: { mirror: true, own: "stops", witness: { vision: "theirs", cc: "theirs" }, stop: "own", leave: "own", reconnect: "follows" },
});

const VISION: Row = {
  key: "vision.team",
  read: (p) => p.getByTestId("vision-select").inputValue(),
  set: async (p, v) => {
    if ((await p.getByTestId("vision-select").inputValue()) !== v) await p.getByTestId("vision-select").selectOption(v);
  },
  own: "sapphire",
  theirs: "all",
  noWitness: ["vision"],
  policy: { mirror: true, own: "stops", witness: { cc: "theirs" }, stop: "own", leave: "own", reconnect: "follows" },
};
const CC = layer("cc", false);
const WITNESS = { vision: VISION, cc: CC } as const;

/** Stopping the follow by a change to the board, not the store (Board.tsx `stopFollowing(why)`). */
const boardStop: Policy = { mirror: true, own: "stops", witness: { vision: "theirs", cc: "theirs" }, stop: "theirs", leave: "theirs", reconnect: "follows" };
/** The panels (spec §8): a follower's own is its own until the presenter's next change. */
const panel: Policy = { mirror: true, own: "local", stop: "theirs", leave: "theirs", reconnect: "follows" };
/** The top bar's builds: Stop following is a press outside the top bar, which closes them
 * (PlayerTopBar.tsx `outside`), so after it they read as closed; the presenter leaving keeps them. */
const buildsPanel: Policy = { ...panel, stop: "own" };
/** Each browser's own (not shared, or not yet). */
const personal: Policy = { mirror: false, own: "local", stop: "own", leave: "own", reconnect: "follows" };

const skull = (p: Page) => p.locator('[data-testid=death-skull][data-slot="sapphire-2"]');
const recapRow = (p: Page) => p.locator('[data-testid=event][data-kind=death][data-t="20"] [data-testid=death-recap]');
const inspected = (p: Page, slot = "Amber-0") => p.locator(`.tb-player[data-slot="${slot}"] [data-testid=hero-build]`);
const at41 = async (a: Page, b: Page) => {
  await scrubTo(a, 41);
  await scrubTo(b, 41);
  await expect(b.getByTestId("match-clock")).toContainText("0:41 /");
};
const openInspect = async (p: Page) => {
  if ((await inspected(p).count()) === 0) await p.locator('.tb-player[data-slot="Amber-0"] [data-testid=souls-banner]').click();
  await expect(inspected(p)).toHaveCount(1);
};
/** A hero's token on the map, by its panel's slot key ("amber-0"). */
const token = (p: Page, slot: string) => p.locator(`.mapbox .tok[data-slot="${slot.replace(/^./, (c) => c.toUpperCase())}"]`);
const heroPanel = (p: Page, slot: string) => p.locator(`[data-testid=hero-card][data-slot="${slot}"]`);
/** The hero panels open, back to front, or "none". */
const heroPanels = async (p: Page) => (await p.getByTestId("hero-card").evaluateAll((els) => els.map((e) => e.getAttribute("data-slot")).join(" "))) || "none";
const scenes = (p: Page) => p.getByTestId("scene-card");
const inSandbox = async (a: Page, b: Page) => {
  for (const p of [a, b]) await MODE.set(p, "scene");
  if ((await scenes(a).count()) < 2) await a.getByTestId("scene-add").click();
  await expect(scenes(a)).toHaveCount(2);
  await expect(scenes(b)).toHaveCount(2);
};
// A read is polled (`shows`, `put`), so it looks once and never waits: a count and then an
// auto-waiting call on what it counted hangs when the presenter's next change removes it in
// between, and expect.poll can't retry a predicate that never returns. Each reads the DOM in one go.
const popover = (p: Page) =>
  inspected(p).evaluateAll((els) => {
    const open = (id: string) => (els[0]?.querySelector(`[data-testid=${id}]`) as HTMLDetailsElement | null)?.open;
    return open("active-effects") ? "effects" : open("build-order") ? "order" : "none";
  });
const hoverOf = (p: Page) =>
  p.getByTestId("hover-label").evaluateAll((els) => {
    const l = els[0];
    if (!l) return "none";
    const by = l.getAttribute("data-by");
    return `${l.getAttribute("data-key")}${by ? `@${by}` : ""}`;
  });

const SKULL: Row = {
  key: "skull_recap",
  read: (p) => p.getByTestId("skull-recap").evaluateAll((els) => (els[0] ? (els[0].getAttribute("data-slot") ?? "") : "none")),
  set: async (p, v) => {
    const open = (await p.getByTestId("skull-recap").count()) > 0;
    if (v === "none" && open) await p.getByTestId("skull-recap-close").click();
    if (v !== "none" && !open) await skull(p).click();
  },
  own: "sapphire-2",
  theirs: "none",
  prep: at41,
  policy: panel,
};
/** The half of the board pane a panel's centre is in. */
/** The half of the pane a panel's centre is in, or "none" with it closed: one DOM read (above). */
const halfOrNone = (panel: Locator) =>
  panel.evaluateAll((els) => {
    const el = els[0];
    if (!el) return "none";
    const pane = document.querySelector("[data-testid=map]")!.getBoundingClientRect();
    const b = el.getBoundingClientRect();
    return b.left + b.width / 2 < pane.left + pane.width / 2 ? "left" : "right";
  });
const half = async (p: Page, panel: Locator) => {
  const pane = (await p.getByTestId("map").boundingBox())!;
  const b = (await panel.boundingBox())!;
  return b.x + b.width / 2 < pane.x + pane.width / 2 ? "left" : "right";
};
/** Drag a panel by its top to the pane's left or right edge, as a person does. */
async function moveTo(p: Page, panel: Locator, head: string, v: V) {
  if ((await half(p, panel)) === v) return;
  const pane = (await p.getByTestId("map").boundingBox())!;
  const h = (await panel.locator(head).boundingBox())!;
  const x = h.x + 40;
  const y = h.y + h.height / 2;
  await p.mouse.move(x, y);
  await p.mouse.down();
  await p.mouse.move(v === "right" ? pane.x + pane.width + 40 : pane.x - 300, y, { steps: 6 });
  await p.mouse.up();
}

const MODE: Row = {
    key: "mode",
    read: async (p) => (await p.getByTestId("player").getAttribute("data-state")) ?? "",
    set: async (p, v) => {
      if ((await p.getByTestId("player").getAttribute("data-state")) === v) return;
      if (v === "scene") await revealControls(p, "mode-sandbox");
      await (v === "scene" ? p.getByTestId("mode-sandbox") : p.getByTestId("mode-player").first()).click();
    },
    own: "scene",
    theirs: "match",
    noWitness: ["vision", "cc"],
    policy: { ...boardStop, witness: {} },
  };

const ROWS: Row[] = [
  {
    key: "time",
    read: clock,
    set: async (p, v) => scrubTo(p, Number(v.split(":")[1])),
    own: "0:05",
    theirs: "0:15",
    policy: boardStop,
  },
  {
    key: "playing",
    read: async (p) => ((await p.getByTestId("match-play").getAttribute("aria-label")) === "Pause" ? "playing" : "paused"),
    set: async (p, v) => {
      const now = (await p.getByTestId("match-play").getAttribute("aria-label")) === "Pause" ? "playing" : "paused";
      if (now !== v) await p.getByTestId("match-play").click();
    },
    own: "playing",
    theirs: "paused",
    policy: boardStop,
  },
  {
    key: "speed",
    read: async (p) => (await p.getByTestId("match-speed").getAttribute("data-speed")) ?? "",
    set: (p, v) => setSpeed(p, v),
    own: "4",
    theirs: "1",
    policy: boardStop,
  },
  MODE,
  {
    key: "match",
    read: async (p) => (await p.getByTestId("match-tier").textContent()) === "Full replay" ? ((await p.locator(".pl-source summary").textContent()) ?? "").replace(/\D/g, "") : "",
    set: async (p, v) => {
      if (!((await p.locator(".pl-source summary").textContent()) ?? "").includes(v)) await load(p, v);
    },
    own: ID2,
    theirs: ID,
    prep: async (a) => {
      await load(a, ID2);
      await load(a, ID);
    },
    policy: boardStop,
  },
  {
    key: "jump",
    read: (p) => p.locator("body").evaluate((b) => (b.querySelector("[data-testid=event-highlight]") ? (b.querySelector("[data-testid=event][data-current=true]")?.getAttribute("data-t") ?? "") : "none")),
    set: async (p, v) => {
      await p.locator(`[data-testid=event][data-t="${v}"] [data-testid=event-jump]`).click();
    },
    own: "30",
    theirs: "40",
    policy: boardStop,
  },
  VISION,
  {
    key: "vision.last_seen",
    read: async (p) => ((await p.getByTestId("last-seen-toggle").count()) ? onOff(await pressed(p, "last-seen-toggle")) : "hidden"),
    set: async (p, v) => {
      if (onOff(await pressed(p, "last-seen-toggle")) !== v) await p.getByTestId("last-seen-toggle").click();
    },
    own: "on",
    theirs: "off",
    prep: async (a, b) => {
      await VISION.set(a, "amber");
      await VISION.set(b, "amber");
    },
    noWitness: ["vision"],
    policy: { mirror: true, own: "stops", witness: { cc: "theirs" }, stop: "own", leave: "own", reconnect: "follows" },
  },
  {
    key: "scene",
    read: async (p) => String(await scenes(p).evaluateAll((els) => els.findIndex((e) => e.getAttribute("aria-current") === "true"))),
    set: async (p, v) => {
      await scenes(p).nth(Number(v)).click();
    },
    own: "0",
    theirs: "1",
    prep: inSandbox,
    noWitness: ["vision", "cc"],
    policy: { ...boardStop, witness: {} },
  },
  {
    key: "viewport",
    read: async (p) => ((await viewOf(p))[2] > 990 ? "fit" : "zoomed"),
    set: async (p, v) => {
      if (((await viewOf(p))[2] > 990 ? "fit" : "zoomed") === v) return;
      const box = (await p.locator("[data-testid=map] .mm-overlay.map").boundingBox())!;
      await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await p.mouse.wheel(0, v === "zoomed" ? -300 : 2000);
      await expect.poll(async () => ((await viewOf(p))[2] > 990 ? "fit" : "zoomed")).toBe(v);
    },
    own: "zoomed",
    theirs: "fit",
    policy: boardStop,
  },
  {
    key: "side",
    read: async (p) => ((await p.locator(".mapbox .mm-host").getAttribute("class"))?.includes("vp-sapphire") ? "sapphire" : "amber"),
    set: async (p, v) => {
      if (((await p.locator(".mapbox .mm-host").getAttribute("class"))?.includes("vp-sapphire") ? "sapphire" : "amber") !== v) await p.getByTestId("viewpoint-flip").click();
    },
    own: "sapphire",
    theirs: "amber",
    policy: boardStop,
  },
  {
    key: "hover",
    read: hoverOf,
    set: async (p, v) => {
      if (v === "none") return p.mouse.move(2, 2);
      const box = (await p.locator(`.mapbox .tok[data-slot="${v.split(":")[0]}"]`).boundingBox())!;
      await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    },
    own: "none",
    theirs: "Amber-0",
    mine: "Amber-3",
    seen: (v) => (v === "none" ? v : `${v}@Coach`),
    // Your own hover wins while you hover; the presenter's shows again when you stop.
    policy: { mirror: true, own: "held", stop: "own", leave: "own", reconnect: "follows" },
  },
  layer("troopers", true),
  layer("health", true),
  layer("pings", true),
  CC,
  layer("movement", false),
  layer("heals", false),
  layer("crates", false),
  SKULL,
  {
    // The hero panels opened from tokens on the map (HeroCard.tsx; #37: several at once, shared).
    // Characterised as each browser's own before #37 (personal); a panel since.
    key: "hero_panel",
    read: heroPanels,
    set: async (p, v) => {
      for (const slot of (await heroPanels(p)).split(" ")) if (slot !== "none" && !v.split(" ").includes(slot)) await heroPanel(p, slot).getByTestId("hero-card-close").click();
      for (const slot of v.split(" ")) if (slot !== "none" && (await heroPanel(p, slot).count()) === 0) await token(p, slot).click();
    },
    own: "sapphire-1",
    theirs: "amber-5 sapphire-4",
    policy: panel,
  },
  {
    // Where the map's death recap sits (#35): the half of the pane its centre is in.
    key: "skull_place",
    read: (p) => halfOrNone(p.getByTestId("skull-recap")),
    set: async (p, v) => moveTo(p, p.getByTestId("skull-recap"), ".skull-recap-head", v),
    own: "left",
    theirs: "right",
    prep: async (a, b) => {
      await at41(a, b);
      for (const p of [a, b]) await SKULL.set(p, "sapphire-2");
    },
    policy: panel,
  },
  {
    // Where a hero panel sits (#37).
    key: "hero_place",
    read: (p) => halfOrNone(heroPanel(p, "amber-0")),
    set: async (p, v) => moveTo(p, heroPanel(p, "amber-0"), ".hero-panel-head", v),
    own: "left",
    theirs: "right",
    prep: async (a, b) => {
      for (const p of [a, b]) await token(p, "amber-0").click();
    },
    policy: panel,
  },
  {
    key: "event_recap",
    read: async (p) => ((await recapRow(p).getAttribute("open")) !== null ? "open" : "closed"),
    set: async (p, v) => {
      if (((await recapRow(p).getAttribute("open")) !== null ? "open" : "closed") !== v) await recapRow(p).locator("summary").click();
    },
    // A follower's own open recaps stay open: the presenter's open and close only theirs.
    own: "closed",
    theirs: "open",
    policy: panel,
  },
  {
    key: "inspect",
    read: (p) => p.locator(".tb-player:has([data-testid=hero-build])").evaluateAll((els) => (els.length === 1 ? (els[0]!.getAttribute("data-slot") ?? "") : "none")),
    set: async (p, v) => {
      if (v !== "none") return openInspect(p);
      if ((await inspected(p).count()) > 0) await p.locator('.tb-player[data-slot="Amber-0"] [data-testid=souls-banner]').click();
    },
    own: "none",
    theirs: "Amber-0",
    policy: buildsPanel,
  },
  {
    key: "builds.all",
    read: async (p) => ((await p.locator("[data-testid=hero-build]:visible").count()) === 12 ? "on" : "off"),
    set: async (p, v) => {
      if (((await p.locator("[data-testid=hero-build]:visible").count()) === 12 ? "on" : "off") !== v) await p.locator(".tb-all-builds").click();
    },
    own: "off",
    theirs: "on",
    policy: buildsPanel,
  },
  {
    key: "builds.tab",
    read: async (p) => ((await p.locator("[data-testid=hero-build]:visible").count()) === 12 ? "on" : "off"),
    set: async (p, v) => {
      await p.locator("[data-testid=map]").hover();
      await (v === "on" ? p.keyboard.down("Tab") : p.keyboard.up("Tab"));
    },
    own: "off",
    theirs: "on",
    noWitness: ["vision", "cc"],
    // Holding Tab shows every build on your own screen whatever the presenter does.
    skip: ["own"],
    policy: buildsPanel,
  },
  {
    key: "names",
    read: async (p) => ((await p.getByTestId("tb-name").count()) > 0 ? "on" : "off"),
    set: async (p, v) => {
      await revealControls(p, "names-toggle");
      if (onOff(await pressed(p, "names-toggle")) !== v) await p.getByTestId("names-toggle").click();
    },
    own: "off",
    theirs: "on",
    policy: personal,
  },
  {
    key: "builds.popover",
    read: popover,
    set: async (p, v) => {
      await openInspect(p);
      const now = await popover(p);
      if (now === v) return;
      const which = v === "none" ? now : v;
      await inspected(p).getByTestId(which === "effects" ? "active-effects" : "build-order").locator(":scope > summary").click();
    },
    own: "none",
    theirs: "effects",
    prep: async (a, b) => {
      await openInspect(a);
      await openInspect(b);
    },
    noWitness: ["vision", "cc"],
    policy: buildsPanel,
  },
  {
    key: "events.filters",
    read: async (p) => (await pressed(p, "chip-death")) ? "death" : "",
    set: async (p, v) => {
      if (((await pressed(p, "chip-death")) ? "death" : "") !== v) await p.getByTestId("chip-death").click();
    },
    own: "death",
    theirs: "",
    policy: panel,
  },
  {
    key: "events.search",
    read: (p) => p.getByTestId("events-search").inputValue(),
    set: (p, v) => p.getByTestId("events-search").fill(v),
    own: "walker",
    theirs: "",
    policy: panel,
  },
  {
    key: "layers.popover",
    read: async (p) => ((await p.locator(".map-layers").evaluate((el) => (el as HTMLDetailsElement).open)) ? "open" : "closed"),
    set: async (p, v) => {
      if (((await p.locator(".map-layers").evaluate((el) => (el as HTMLDetailsElement).open)) ? "open" : "closed") !== v) await p.getByTestId("map-layers-toggle").click();
    },
    own: "closed",
    theirs: "open",
    noWitness: ["cc"],
    policy: personal,
  },
];
// Not a row: the floor. Presence carries `floor`, but no client control changes it (always
// "surface"), so there is nothing a person can set to follow.

// ---- scene column: panel group on a saved match scene ----
// Map-state phase 2 (docs/specs/map-state.md): a scene saved from a match holds builds in
// TopBar (shared `buildPanels`) and mirrors the panel group (`host.ts` `mirror`). Skull/event
// recaps and hero panels live in Player only (Board.tsx `<Show when={inPlayer() ...}>`), so
// the panel-group keys that apply on a scene are `inspect`, `builds.all`, `builds.tab`, and
// `builds.popover` (with `build-order`; active effects aren't in a scene snapshot).

const lastPortraitClick = new WeakMap<Page, number>();
/** Click a scene portrait's focus button without tripping TopBar's 350 ms double-click tracking. */
async function clickScenePortrait(p: Page, slot = "Amber-0") {
  const prev = lastPortraitClick.get(p) ?? 0;
  const wait = 380 - (Date.now() - prev);
  if (wait > 0) await p.waitForTimeout(wait);
  await p.locator(`.tb-player[data-slot="${slot}"] [data-testid=focus-hero]`).click();
  lastPortraitClick.set(p, Date.now());
}
const sceneInspected = (p: Page, slot = "Amber-0") => p.locator(`.tb-player[data-slot="${slot}"] [data-testid=hero-build]:not([hidden])`);
const openSceneInspect = async (p: Page) => {
  if ((await sceneInspected(p).count()) === 0) await clickScenePortrait(p);
  await expect(sceneInspected(p)).toHaveCount(1);
};
/** Save a scene from the loaded match (at t=15, with builds) once per board and put both pages on that scene. */
const onSavedScene = async (a: Page, b: Page) => {
  if ((await scenes(a).count()) < 2) {
    await a.getByTestId("match-save").click();
  } else {
    await scenes(a).nth(1).click();
  }
  await expect(a.getByTestId("topbar")).not.toHaveAttribute("data-mode", "player");
  await expect(a.getByTestId("save-status")).toHaveAttribute("data-state", "saved");
  await expect(a.getByTestId("all-builds")).toBeVisible();
  await expect(scenes(b)).toHaveCount(2);
  await scenes(b).nth(1).click();
  await expect(b.getByTestId("topbar")).not.toHaveAttribute("data-mode", "player");
  await expect(b.getByTestId("all-builds")).toBeVisible();
};

const SCENE_PANEL_ROWS: Row[] = [
  {
    key: "inspect",
    read: (p) => p.locator(".tb-player:has([data-testid=hero-build]:not([hidden]))").evaluateAll((els) => (els.length === 1 ? (els[0]!.getAttribute("data-slot") ?? "") : "none")),
    set: async (p, v) => {
      if (v !== "none") return openSceneInspect(p);
      if ((await sceneInspected(p).count()) > 0) await clickScenePortrait(p);
    },
    own: "none",
    theirs: "Amber-0",
    prep: onSavedScene,
    policy: buildsPanel,
  },
  {
    key: "builds.all",
    read: async (p) => ((await p.locator("[data-testid=hero-build]:visible").count()) === 12 ? "on" : "off"),
    set: async (p, v) => {
      if (((await p.locator("[data-testid=hero-build]:visible").count()) === 12 ? "on" : "off") !== v) await p.getByTestId("all-builds").click();
    },
    own: "off",
    theirs: "on",
    prep: onSavedScene,
    policy: buildsPanel,
  },
  {
    key: "builds.tab",
    read: async (p) => ((await p.locator("[data-testid=hero-build]:visible").count()) === 12 ? "on" : "off"),
    set: async (p, v) => {
      await p.locator("[data-testid=map]").hover();
      await (v === "on" ? p.keyboard.down("Tab") : p.keyboard.up("Tab"));
    },
    own: "off",
    theirs: "on",
    prep: onSavedScene,
    noWitness: ["vision", "cc"],
    // Holding Tab shows every build on your own screen whatever the presenter does.
    skip: ["own"],
    policy: buildsPanel,
  },
  {
    key: "builds.popover",
    read: (p) =>
      sceneInspected(p).evaluateAll((els) => {
        const open = (id: string) => (els[0]?.querySelector(`[data-testid=${id}]`) as HTMLDetailsElement | null)?.open;
        return open("active-effects") ? "effects" : open("build-order") ? "order" : "none";
      }),
    set: async (p, v) => {
      await openSceneInspect(p);
      const now = await sceneInspected(p).evaluateAll((els) => {
        const open = (id: string) => (els[0]?.querySelector(`[data-testid=${id}]`) as HTMLDetailsElement | null)?.open;
        return open("active-effects") ? "effects" : open("build-order") ? "order" : "none";
      });
      if (now === v) return;
      const which = v === "none" ? now : v;
      await sceneInspected(p).getByTestId(which === "effects" ? "active-effects" : "build-order").locator(":scope > summary").click();
    },
    own: "none",
    theirs: "order",
    prep: async (a, b) => {
      await onSavedScene(a, b);
      await openSceneInspect(a);
      await openSceneInspect(b);
    },
    noWitness: ["vision", "cc"],
    policy: buildsPanel,
  },
];

// ---- the scenarios ----

const following = (p: Page) => p.getByTestId("stop-following");
async function follow(b: Page) {
  await b.getByTestId("follow-Coach").click();
  await expect(following(b)).toHaveCount(1);
}
/** Set a key as a person does, and see the screen show it. */
async function put(r: Row, p: Page, v: V) {
  await r.set(p, v);
  await expect.poll(() => r.read(p), { message: `${r.key}: set ${v}` }).toBe(v);
}
const flip = (r: Row, v: V) => (v === r.own ? r.theirs : r.own);
const shows = (r: Row, p: Page, v: V) => expect.poll(() => r.read(p), { message: r.key }).toBe(v);

/** Refusals each page's socket received (`Rejected` frames), whether shown or not. */
const refusals = new WeakMap<Page, string[]>();
const watchRefusals = (p: Page) => {
  const got: string[] = [];
  refusals.set(p, got);
  p.on("websocket", (ws) => ws.on("framereceived", (f) => {
    if (typeof f.payload === "string" && f.payload.includes('"Rejected"')) got.push(f.payload);
  }));
};

/** Per-row shared board cache for non-restart scenarios (fresh browser contexts per scenario; TD-34). */
const sharedBoards = new Map<string, Promise<string>>();
/** Boards whose initial live layer has already been created and saved by a first client. */
const initializedBoards = new Set<string>();
function sharedBoardFor(key: string, title: string, extraMatches: string[] = []): Promise<string> {
  let p = sharedBoards.get(key);
  if (!p) {
    p = boardWithMatch(title, extraMatches);
    sharedBoards.set(key, p);
  }
  return p;
}

async function openBoard(browser: Browser, r: Row, url: string) {
  let a: Page;
  let b: Page;
  if (initializedBoards.has(url)) {
    [a, b] = await Promise.all([
      joinNew(browser, url, "Coach", watchRefusals),
      joinNew(browser, url, "Second", watchRefusals),
    ]);
    await Promise.all([
      expect(a.getByTestId("match-tier")).toHaveText("Full replay"),
      expect(b.getByTestId("match-tier")).toHaveText("Full replay"),
      // Wait for any lagging peer teardown from the previous scenario on this shared board so
      // `follow-Coach` always resolves to a single peer.
      expect(a.locator('[data-person="Coach"]')).toHaveCount(0),
      expect(b.locator('[data-person="Second"]')).toHaveCount(0),
    ]);
  } else {
    // First client on a fresh board creates and saves the initial live layer before `b` joins
    // so both clients never race to create `cseq: 0` (`IdTaken`).
    a = await joinNew(browser, url, "Coach", watchRefusals);
    await expect(a.getByTestId("match-tier")).toHaveText("Full replay");
    await expect(a.getByTestId("save-status")).toHaveAttribute("data-state", "saved");
    initializedBoards.add(url);
    b = await joinNew(browser, url, "Second", watchRefusals);
    await expect(b.getByTestId("match-tier")).toHaveText("Full replay");
  }
  await scrubTo(a, 15);
  await r.prep?.(a, b);
  return { url, a, b };
}

async function board(browser: Browser, r: Row, sharedKey?: string) {
  const extraMatches = r.key === "match" ? [ID2] : [];
  const url = sharedKey
    ? await sharedBoardFor(sharedKey, `Follow ${r.key}`, extraMatches)
    : await boardWithMatch(`Follow ${r.key}`, extraMatches);
  return openBoard(browser, r, url);
}
/** The witnesses: the follower's own Vision and Crowd control differ from the presenter's. */
async function witnessesOwn(r: Row, b: Page) {
  for (const [k, w] of Object.entries(WITNESS)) if (!r.noWitness?.includes(k as "cc")) await put(w, b, w.own);
}

function registerRow(r: Row, opts: { onScene?: boolean } = {}) {
  const P = r.policy;
  const seen = (v: V) => (r.seen ? r.seen(v) : v);
  const expectOnScene = async (p: Page) => {
    if (opts.onScene) await expect(p.getByTestId("topbar")).not.toHaveAttribute("data-mode", "player");
  };
  const sharedKey = `${opts.onScene ? "scene:" : ""}${r.key}`;
  test.describe(r.key, () => {
    // Non-restart scenarios share one board per row (fresh browser contexts each for clean isolation, TD-34).
    test(`mirrors ${P.mirror}; Stop following: ${P.stop}; late joiner`, async ({ browser }) => {
      const { url, a, b } = await board(browser, r, sharedKey);
      try {
        await put(r, b, r.own);
        await put(r, a, r.theirs);
        await follow(b);
        await expectOnScene(b);
        const want = (v: V) => (P.mirror ? seen(v) : r.own);
        await shows(r, b, want(r.theirs));
        // Live: the presenter changes it and back.
        await put(r, a, r.own);
        await shows(r, b, want(r.own));
        await put(r, a, r.theirs);
        await shows(r, b, want(r.theirs));
        await expect(following(b)).toHaveCount(1);
        // A late joiner who follows gets what the presenter shows now.
        const c = await joinNew(browser, url, "Third");
        try {
          await expect(c.getByTestId("match-tier")).toHaveText("Full replay");
          const first = await r.read(c);
          await follow(c);
          await expectOnScene(c);
          await shows(r, c, P.mirror ? seen(r.theirs) : first);
        } finally {
          await c.context().close();
        }
        // Stop following.
        await following(b).click();
        await expect(following(b)).toHaveCount(0);
        await shows(r, b, P.stop === "own" || !P.mirror ? r.own : r.theirs);
      } finally {
        await Promise.all([a.context().close(), b.context().close()]);
      }
    });

    if (!r.skip?.includes("own")) test(`a follower's own change: ${P.own}${P.witness ? `, Vision ${P.witness.vision ?? "-"}, CC ${P.witness.cc ?? "-"}` : ""}`, async ({ browser }) => {
      const { a, b } = await board(browser, r, sharedKey);
      try {
        const witnesses = P.own === "stops";
        if (witnesses) await witnessesOwn(r, b);
        await put(r, b, r.own);
        await put(r, a, r.theirs);
        await follow(b);
        await expectOnScene(b);
        if (witnesses) for (const [k, w] of Object.entries(WITNESS)) if (!r.noWitness?.includes(k as "cc")) await shows(w, b, w.theirs);
        await shows(r, b, P.mirror ? seen(r.theirs) : r.own);
        const mine = r.mine ?? (P.mirror ? r.own : flip(r, r.own));
        await put(r, b, mine);
        await shows(r, b, mine);
        if (P.own === "stops") {
          await expect(following(b)).toHaveCount(0);
          for (const [k, side] of Object.entries(P.witness ?? {})) {
            if (r.noWitness?.includes(k as "cc")) continue;
            const w = WITNESS[k as "vision" | "cc"];
            await shows(w, b, side === "own" ? w.own : w.theirs);
          }
          return;
        }
        await expect(following(b)).toHaveCount(1);
        if (P.own === "held") {
          // Letting go of your own shows the presenter's again.
          await r.set(b, "none");
          await shows(r, b, seen(r.theirs));
          return;
        }
        if (!P.mirror) {
          await put(r, a, flip(r, r.theirs));
          await b.waitForTimeout(300);
          await shows(r, b, mine);
          return;
        }
        // The presenter's next change wins.
        await put(r, a, r.own);
        await put(r, a, r.theirs);
        await shows(r, b, seen(r.theirs));
        await expect(following(b)).toHaveCount(1);
      } finally {
        await Promise.all([a.context().close(), b.context().close()]);
      }
    });

    // Restart scenarios always get their own isolated board (never shared).
    test(`the presenter leaves: ${P.leave}; a restart mid-follow: ${P.reconnect}`, async ({ browser }) => {
      const { a, b } = await board(browser, r);
      try {
        await put(r, b, r.own);
        await put(r, a, r.theirs);
        await follow(b);
        await expectOnScene(b);
        await shows(r, b, P.mirror ? seen(r.theirs) : r.own);
        // The server restarts: everyone reconnects.
        await server.kill();
        await Promise.all([
          expect(a.getByTestId("save-status")).not.toHaveAttribute("data-connection", "live"),
          expect(b.getByTestId("save-status")).not.toHaveAttribute("data-connection", "live"),
        ]);
        await server.start();
        for (const p of [a, b]) await expect(p.getByTestId("save-status")).toHaveAttribute("data-connection", "live", { timeout: 20_000 });
        // Neither made an edit: no save status says Conflict (backlog: the follower that joined
        // just before the restart showed a refused `IdTaken`, its own copy of the live layer).
        for (const p of [a, b]) await expect(p.getByTestId("save-status")).toHaveAttribute("data-state", "saved");
        // Nor did the server refuse anything: the joiner waited for its copy to be current before
        // making the live layer (spec §5), so it never sent one the server already had.
        for (const p of [a, b]) expect(refusals.get(p)).toEqual([]);
        if (P.reconnect === "follows") {
          // Found again by seat on its new connection: still following, and live.
          await expect(following(b)).toHaveCount(1);
          await expectOnScene(b);
          await shows(r, b, P.mirror ? seen(r.theirs) : r.own);
          await put(r, a, r.own);
          await shows(r, b, P.mirror ? seen(r.own) : r.own);
          await put(r, a, r.theirs);
          await shows(r, b, P.mirror ? seen(r.theirs) : r.own);
          await expect(following(b)).toHaveCount(1);
          // And says so: the presenter sees its follower on the new connection.
          await expect(a.getByTestId("presenting")).toContainText("1 following");
        } else {
          await expect(following(b)).toHaveCount(0);
          await shows(r, b, P.leave === "own" || !P.mirror ? r.own : r.theirs);
        }
        if ((await following(b).count()) === 0) await follow(b);
        await shows(r, b, P.mirror ? seen(r.theirs) : r.own);
        await a.context().close();
        await expect(following(b)).toHaveCount(0, { timeout: 40_000 });
        await shows(r, b, P.leave === "own" || !P.mirror ? r.own : r.theirs);
      } finally {
        await Promise.all([a.context().close().catch(() => {}), b.context().close().catch(() => {})]);
      }
    });
  });
}

for (const r of ROWS) registerRow(r);

test.describe("scene panels", () => {
  for (const r of SCENE_PANEL_ROWS) registerRow(r, { onScene: true });
});

// The presenter's connection alone drops and comes back (its own reconnect, the server up):
// the follower waits for its seat and follows it on the new connection. A presenter that
// doesn't come back is gone after the wait (spec §8).
test("the presenter's own reconnect keeps the follow", async ({ browser }) => {
  const r = ROWS.find((x) => x.key === "vision.team")!;
  const url = await boardWithMatch("Presenter reconnects");
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const sockets: Array<{ close: () => Promise<void> }> = [];
  await ctx.routeWebSocket(/\/ws$/, (ws) => {
    ws.connectToServer();
    sockets.push(ws);
  });
  const a = await ctx.newPage();
  await a.goto(url);
  await a.locator("#join-name").fill("Coach");
  await a.keyboard.press("Enter");
  await expect(a.getByTestId("save-status")).toHaveAttribute("data-state", "saved");
  await expect(a.getByTestId("match-tier")).toHaveText("Full replay");
  const b = await joinNew(browser, url, "Second");
  try {
    await expect(b.getByTestId("match-tier")).toHaveText("Full replay");
    await put(r, b, r.own);
    await put(r, a, r.theirs);
    await follow(b);
    await shows(r, b, r.theirs);
    // Drop the presenter's socket: the server sees it leave, and the page reconnects.
    const before = sockets.length;
    await sockets.at(-1)!.close();
    await expect.poll(() => sockets.length).toBeGreaterThan(before);
    await expect(a.getByTestId("save-status")).toHaveAttribute("data-connection", "live", { timeout: 20_000 });
    await expect(following(b)).toHaveCount(1);
    await put(r, a, r.own);
    await shows(r, b, r.own);
    await expect(following(b)).toHaveCount(1);
    await expect(b.getByTestId("save-status")).toHaveAttribute("data-state", "saved");
  } finally {
    await Promise.all([ctx.close(), b.context().close()]);
  }
});

// A restart where the presenter is back well after its follower (its reconnect backoff has
// grown): the follower waits for it longer than for a presenter's own blip (spec §8).
//
// The presenter's reconnect is held, not refused: its first attempt after the restart stays
// connecting until the test lets it through, so it lands 9 s after the follower's. Refusing
// each attempt instead left the return to the backoff, whose next try after the unblock came
// up to 15 s later, which is past the follower's 20 s wait (REJOIN_MS) in a few runs in a
// hundred, more under load.
test("after a restart, a presenter back 9 s after its follower is still followed", async ({ browser }) => {
  const r = ROWS.find((x) => x.key === "vision.team")!;
  const url = await boardWithMatch("Presenter back late");
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  let held: Promise<void> | undefined;
  let release = () => {};
  await ctx.routeWebSocket(/\/ws$/, async (ws) => {
    // The page's socket opens only once this returns: until then, the attempt is connecting.
    await held;
    ws.connectToServer();
  });
  const a = await ctx.newPage();
  await a.goto(url);
  await a.locator("#join-name").fill("Coach");
  await a.keyboard.press("Enter");
  await expect(a.getByTestId("save-status")).toHaveAttribute("data-state", "saved");
  await expect(a.getByTestId("match-tier")).toHaveText("Full replay");
  const b = await joinNew(browser, url, "Second");
  try {
    await expect(b.getByTestId("match-tier")).toHaveText("Full replay");
    await put(r, b, r.own);
    await put(r, a, r.theirs);
    await follow(b);
    await shows(r, b, r.theirs);
    held = new Promise<void>((done) => (release = done));
    await server.kill();
    await expect(b.getByTestId("save-status")).not.toHaveAttribute("data-connection", "live");
    await server.start();
    await expect(b.getByTestId("save-status")).toHaveAttribute("data-connection", "live", { timeout: 20_000 });
    // The time under test: the presenter away 9 s past its follower's return, inside the 20 s wait.
    await b.waitForTimeout(9000);
    // Still waiting for it, showing what it showed.
    await expect(following(b)).toHaveCount(1);
    await shows(r, b, r.theirs);
    release();
    await expect(a.getByTestId("save-status")).toHaveAttribute("data-connection", "live", { timeout: 20_000 });
    await put(r, a, r.own);
    await shows(r, b, r.own);
    await expect(following(b)).toHaveCount(1);
    await expect(a.getByTestId("presenting")).toContainText("1 following");
  } finally {
    await Promise.all([ctx.close(), b.context().close()]);
  }
});

/** A follow through a restart whose presenter isn't back yet: the follower is live again and
 * waiting for it (spec §8). `back()` lets the presenter reconnect. */
async function presenterAway(browser: Browser, title: string) {
  const r = ROWS.find((x) => x.key === "vision.team")!;
  const url = await boardWithMatch(title);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  let blocked = false;
  await ctx.routeWebSocket(/\/ws$/, (ws) => {
    if (blocked) void ws.close();
    else ws.connectToServer();
  });
  const a = await ctx.newPage();
  await a.goto(url);
  await a.locator("#join-name").fill("Coach");
  await a.keyboard.press("Enter");
  await expect(a.getByTestId("save-status")).toHaveAttribute("data-state", "saved");
  await expect(a.getByTestId("match-tier")).toHaveText("Full replay");
  const b = await joinNew(browser, url, "Second");
  await expect(b.getByTestId("match-tier")).toHaveText("Full replay");
  await put(r, b, r.own);
  await put(r, a, r.theirs);
  await follow(b);
  await shows(r, b, r.theirs);
  blocked = true;
  await server.kill();
  await expect(b.getByTestId("save-status")).not.toHaveAttribute("data-connection", "live");
  await server.start();
  await expect(b.getByTestId("save-status")).toHaveAttribute("data-connection", "live", { timeout: 20_000 });
  await expect(following(b)).toHaveCount(1); // waiting for it
  const back = async () => {
    blocked = false;
    await expect(a.getByTestId("save-status")).toHaveAttribute("data-connection", "live", { timeout: 20_000 });
  };
  return { r, a, b, ctx, back };
}

test("stopped while waiting for a presenter after a restart, the follow stays stopped when it's back", async ({ browser }) => {
  const { r, a, b, ctx, back } = await presenterAway(browser, "Stop while waiting");
  try {
    await following(b).click();
    await expect(following(b)).toHaveCount(0);
    await shows(r, b, r.own); // Stop: its own back
    await back();
    // The wait's recheck finds the presenter, but nobody follows it now.
    await b.waitForTimeout(1500);
    await expect(following(b)).toHaveCount(0);
    await put(r, a, r.own);
    await put(r, a, r.theirs);
    await b.waitForTimeout(500);
    await shows(r, b, r.own);
    await expect(a.getByTestId("presenting")).toHaveCount(0);
  } finally {
    await Promise.all([ctx.close(), b.context().close()]);
  }
});

test("a presenter not back within the wait after a restart: Presenter left", async ({ browser }) => {
  const { r, b, ctx } = await presenterAway(browser, "Presenter never back");
  try {
    await expect(b.getByTestId("toast")).toContainText("Presenter left", { timeout: 30_000 });
    await expect(following(b)).toHaveCount(0);
    await shows(r, b, r.own); // the presenter left: its own back (policy "leave: own")
  } finally {
    await Promise.all([ctx.close(), b.context().close()]);
  }
});

// Not a follow scenario, but the popover's state moved from the DOM into the store: a build you
// open yourself opens with neither popover open, as a fresh <details> did.
test("a build opened again opens with Effects and Build order closed", async ({ browser }) => {
  const a = await joinNew(browser, await boardWithMatch("Popover reset"), "Coach");
  try {
    await expect(a.getByTestId("match-tier")).toHaveText("Full replay");
    await openInspect(a);
    await inspected(a).getByTestId("active-effects").locator(":scope > summary").click();
    await expect.poll(() => popover(a)).toBe("effects");
    await a.locator('.tb-player[data-slot="Amber-0"] [data-testid=souls-banner]').click();
    await expect(inspected(a)).toHaveCount(0);
    await openInspect(a);
    await expect.poll(() => popover(a)).toBe("none");
  } finally {
    await a.context().close();
  }
});

// The search keeps at most its bytes, while the box's maxLength counts UTF-16 units: the box
// shows what was kept, so what you see is what a follower sees (review 2026-11-11).
test("the events search shows exactly what it keeps, and a follower sees the same", async ({ browser }) => {
  const { a, b } = await board(browser, ROWS.find((r) => r.key === "events.search")!, "events.search");
  try {
    const box = (p: Page) => p.getByTestId("events-search");
    await follow(b);
    // Typed one key at a time: the 33rd two-byte letter doesn't go in.
    await box(a).pressSequentially("ж".repeat(40));
    await expect(box(a)).toHaveValue("ж".repeat(32));
    await expect(box(b)).toHaveValue("ж".repeat(32));
    // Pasted whole, ending in an emoji that doesn't fit: cut before it, never through it.
    await box(a).fill(`${"x".repeat(61)}😀`);
    await expect(box(a)).toHaveValue("x".repeat(61));
    await expect(box(b)).toHaveValue("x".repeat(61));
    await expect(a.getByTestId("save-status")).toHaveAttribute("data-connection", "live");
  } finally {
    await Promise.all([a.context().close(), b.context().close()]);
  }
});

// A presenter's search may hold a player's name (operator 2026-11-11): a follower with Player
// names off sees none of its text ("Filtered", and a Clear), but its list is the presenter's,
// which finds by name as the presenter's Names says; Names on shows the text. The fixture's
// players are "A0".."S5": "A1" finds Amber 1's death only, and only by name.
const searchBox = (p: Page) => p.getByTestId("events-search");
const searchClear = (p: Page) => p.getByTestId("events-search-clear");
const searchText = (p: Page) => searchBox(p).inputValue();
/** The box as it shows: its text, else its placeholder in brackets; and whether Clear is there. */
const searchShown = (p: Page) =>
  p.locator(".pl-events-head").evaluate((h) => {
    const box = h.querySelector<HTMLInputElement>("[data-testid=events-search]")!;
    return `${box.value || `[${box.placeholder}]`}${h.querySelector("[data-testid=events-search-clear]") ? " ×" : ""}`;
  });
const listed = (p: Page) => p.getByTestId("event").evaluateAll((els) => els.map((e) => e.getAttribute("data-t")).join(" "));
const namesRow = () => ROWS.find((r) => r.key === "names")!;
async function nameSearch(browser: Browser, names: "on" | "off", presenter: "on" | "off" = "on") {
  const { a, b } = await board(browser, ROWS.find((r) => r.key === "events.search")!, "events.search");
  await put(namesRow(), b, names);
  await put(namesRow(), a, presenter);
  await follow(b);
  await searchBox(a).fill("A1");
  await expect.poll(() => searchText(a)).toBe("A1");
  await expect.poll(() => listed(a)).toBe(presenter === "on" ? "20" : "");
  return { a, b, close: () => Promise.all([a.context().close(), b.context().close()]) };
}
test("a follower with Names off sees a blank search, but the presenter's list", async ({ browser }) => {
  const { b, close } = await nameSearch(browser, "off");
  try {
    await expect.poll(() => listed(b)).toBe("20");
    await expect.poll(() => searchShown(b)).toBe("[Filtered] ×");
    await expect(searchClear(b)).toHaveAttribute("data-tip", "Clear");
    // Stopping keeps the presenter's search, still unseen; Clear clears it.
    await following(b).click();
    await expect.poll(() => listed(b)).toBe("20");
    await expect.poll(() => searchShown(b)).toBe("[Filtered] ×");
    await searchClear(b).click();
    await expect.poll(() => searchShown(b)).toBe("[Search]");
    await expect.poll(() => listed(b)).toBe("20 30 40");
    await searchBox(b).fill("walker");
    await expect.poll(() => searchShown(b)).toBe("walker");
    await expect.poll(() => listed(b)).toBe("30");
  } finally {
    await close();
  }
});
test("a follower with Names on sees the presenter's search", async ({ browser }) => {
  const { b, close } = await nameSearch(browser, "on");
  try {
    await expect.poll(() => listed(b)).toBe("20");
    await expect.poll(() => searchShown(b)).toBe("A1");
  } finally {
    await close();
  }
});
test("a follower turning Names on and off shows and hides the presenter's search", async ({ browser }) => {
  const { b, close } = await nameSearch(browser, "off");
  try {
    await expect.poll(() => searchShown(b)).toBe("[Filtered] ×");
    await put(namesRow(), b, "on");
    await expect.poll(() => searchShown(b)).toBe("A1");
    await put(namesRow(), b, "off");
    await expect.poll(() => searchShown(b)).toBe("[Filtered] ×");
    await expect.poll(() => listed(b)).toBe("20");
    await expect(following(b)).toHaveCount(1);
  } finally {
    await close();
  }
});
test("a presenter with Names off: its search finds no one by name, for its followers too", async ({ browser }) => {
  const { b, close } = await nameSearch(browser, "off", "off");
  try {
    await expect.poll(() => searchShown(b)).toBe("[Filtered] ×");
    await expect.poll(() => listed(b)).toBe("");
    // The follower's own Names on shows the text; the list is still the presenter's.
    await put(namesRow(), b, "on");
    await expect.poll(() => searchShown(b)).toBe("A1");
    await expect.poll(() => listed(b)).toBe("");
  } finally {
    await close();
  }
});
test("a follower with Names off typing the same text makes it its own: shown, and no name found", async ({ browser }) => {
  const { b, close } = await nameSearch(browser, "off");
  try {
    await expect.poll(() => searchShown(b)).toBe("[Filtered] ×");
    await searchBox(b).fill("A1");
    await expect.poll(() => searchShown(b)).toBe("A1");
    await expect.poll(() => listed(b)).toBe("");
    await expect(following(b)).toHaveCount(1);
  } finally {
    await close();
  }
});
test("the presenter's next search hides it again over the follower's own", async ({ browser }) => {
  const { a, b, close } = await nameSearch(browser, "off");
  try {
    await searchBox(b).fill("walker");
    await expect.poll(() => searchShown(b)).toBe("walker");
    await expect.poll(() => listed(b)).toBe("30");
    await searchBox(a).fill("A1 ");
    await expect.poll(() => searchShown(b)).toBe("[Filtered] ×");
    await expect.poll(() => listed(b)).toBe("20");
  } finally {
    await close();
  }
});

// Map-state phase 5 R2 (plan §7): in a saved scene holding sight, CC, movement, and health, a
// follower mirrors Vision, Show last seen, and those layers (and sees the same map DOM).
test("in a saved R2 scene holding sight, CC, movement and health, a follower mirrors Vision, Show last seen and those layers", async ({ browser }) => {
  const url = await boardWithMatch("Follow R2 scene");
  const a = await joinNew(browser, url, "Coach", watchRefusals);
  await expect(a.getByTestId("match-tier")).toHaveText("Full replay");
  // At t=15: Amber-1 is seen by Sapphire, Amber-0 is unseen, Sapphire-0 is stunned and elevated,
  // all 12 heroes are alive with health.
  await scrubTo(a, 15);
  await a.getByTestId("match-save").click();
  await expect(a.getByTestId("topbar")).not.toHaveAttribute("data-mode", "player");
  await expect(a.getByTestId("save-status")).toHaveAttribute("data-state", "saved");

  const b = await joinNew(browser, url, "Second", watchRefusals);
  try {
    await expect(b.getByTestId("scene-card")).toHaveCount(2);
    await follow(b);
    await expect(b.getByTestId("topbar")).not.toHaveAttribute("data-mode", "player");
    await expect(b.locator("[data-testid=map] [data-testid=tok-health]")).toHaveCount(12);

    // Vision & Show last seen in the scene: presenter switches to Sapphire vision, unseen Amber-0 fades
    // on both while seen Amber-1 stays unfaded; Show last seen mirrors with zero ghosts.
    await VISION.set(a, "sapphire");
    await shows(VISION, b, "sapphire");
    await expect(b.locator('[data-testid=map] .tok[data-slot="Amber-0"]')).toHaveAttribute("data-visible", "false");
    await expect(b.locator('[data-testid=map] .tok[data-slot="Amber-1"]')).toHaveAttribute("data-visible", "true");
    await expect(b.locator("[data-testid=map] .tok[data-echo]")).toHaveCount(0);

    const lastSeen = ROWS.find((x) => x.key === "vision.last_seen")!;
    await put(lastSeen, a, "on");
    await shows(lastSeen, b, "on");
    await expect(b.locator("[data-testid=map] .tok[data-echo]")).toHaveCount(0);
    await put(lastSeen, a, "off");
    await shows(lastSeen, b, "off");

    // Layers (Health, CC, Movement) mirror in the scene and update the follower's map tokens.
    const health = ROWS.find((x) => x.key === "layer.health")!;
    await put(health, a, "off");
    await shows(health, b, "off");
    await expect(b.locator("[data-testid=map] [data-testid=tok-health]")).toHaveCount(0);
    await put(health, a, "on");
    await shows(health, b, "on");
    // Under Sapphire vision Amber-0..5 except Amber-1 are unseen (5 unseen enemies), so 7 living seen tokens show health arcs.
    await expect(b.locator("[data-testid=map] [data-testid=tok-health]")).toHaveCount(7);

    // Back to All vision so Sapphire-0 is seen and shows CC + height when toggled.
    await VISION.set(a, "all");
    await shows(VISION, b, "all");
    await expect(b.locator("[data-testid=map] [data-testid=tok-health]")).toHaveCount(12);

    await put(CC, a, "on");
    await shows(CC, b, "on");
    await expect(b.locator('[data-testid=map] .tok[data-slot="Sapphire-0"] [data-testid=tok-cc]')).toHaveCount(1);

    const movement = ROWS.find((x) => x.key === "layer.movement")!;
    await put(movement, a, "on");
    await shows(movement, b, "on");
    await expect(b.locator('[data-testid=map] .tok[data-slot="Sapphire-0"] [data-testid=tok-height]')).toHaveCount(1);

    // Late joiner following in the scene gets Vision and all three layers at once.
    const c = await joinNew(browser, url, "Third");
    try {
      await expect(c.getByTestId("scene-card")).toHaveCount(2);
      await follow(c);
      await shows(CC, c, "on");
      await shows(movement, c, "on");
      await shows(health, c, "on");
      await expect(c.locator('[data-testid=map] .tok[data-slot="Sapphire-0"] [data-testid=tok-cc]')).toHaveCount(1);
      await expect(c.locator('[data-testid=map] .tok[data-slot="Sapphire-0"] [data-testid=tok-height]')).toHaveCount(1);
    } finally {
      await c.context().close();
    }

    // Stop following: b returns to its own defaults (CC off, Movement off).
    await following(b).click();
    await expect(following(b)).toHaveCount(0);
    await shows(CC, b, "off");
    await shows(movement, b, "off");
  } finally {
    await Promise.all([a.context().close(), b.context().close()]);
  }
});
