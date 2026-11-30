// Browser helpers shared by the e2e specs.
import { type Browser, type Page, expect } from "@playwright/test";
import { translate } from "./server";

/** A fresh browser context (a separate device: its own storage) that joins `url` as `name`. */
/** `setup` runs on the page before it opens the board (to watch its sockets, say). */
export async function joinNew(browser: Browser, url: string, name: string, setup?: (p: Page) => void): Promise<Page> {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  setup?.(page);
  await page.goto(url);
  await page.locator("#join-name").fill(name);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("join-card")).toBeHidden();
  await expect(page.getByTestId("save-status")).toHaveAttribute("data-state", "saved");
  return page;
}

export const tokenAt = async (page: Page, slot: string) => translate(await page.locator(`.tok[data-slot="${slot}"]`).getAttribute("transform"));

/** Drag a token to a fraction of the map's box with the mouse. */
export async function dragToken(page: Page, slot: string, fx: number, fy: number) {
  const box = (await page.locator(`.tok[data-slot="${slot}"]`).boundingBox())!;
  const map = (await page.locator("[data-testid=map] .mm-overlay.map").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(map.x + map.width * fx, map.y + map.height * fy, { steps: 8 });
  await page.mouse.up();
}

/** A point on the main map, as a fraction of its box, in page pixels. */
export async function mapPoint(page: Page, fx: number, fy: number) {
  const map = (await page.locator("[data-testid=map] .mm-overlay.map").boundingBox())!;
  return { x: map.x + map.width * fx, y: map.y + map.height * fy };
}

/** Press, move through the given map fractions, release. */
export async function gesture(page: Page, path: Array<[number, number]>, steps = 5) {
  const [first, ...rest] = path;
  const p0 = await mapPoint(page, ...first!);
  await page.mouse.move(p0.x, p0.y);
  await page.mouse.down();
  for (const f of rest) {
    const p = await mapPoint(page, ...f);
    await page.mouse.move(p.x, p.y, { steps });
  }
  await page.mouse.up();
}

/** A view link for a board, from its owner link. */
export async function viewLink(serverUrl: string, ownerUrl: string): Promise<string> {
  const [, board, token] = /\/b\/([^#]+)#(.+)$/.exec(ownerUrl)!;
  const r = await fetch(`${serverUrl}/api/boards/${board}/links`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ role: "view", label: "guest" }),
  });
  const { token: view } = (await r.json()) as { token: string };
  return `${serverUrl}/b/${board}#${view}`;
}

/** An edit link for a board, from its owner link. */
export async function editLink(serverUrl: string, ownerUrl: string): Promise<string> {
  const [, board, token] = /\/b\/([^#]+)#(.+)$/.exec(ownerUrl)!;
  const r = await fetch(`${serverUrl}/api/boards/${board}/links`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ role: "edit", label: "teammate" }),
  });
  const { token: edit } = (await r.json()) as { token: string };
  return `${serverUrl}/b/${board}#${edit}`;
}

/** The main map's view rectangle, "x y w" in view units. */
export const viewOf = async (page: Page) => (await page.getByTestId("map").getAttribute("data-view"))!.split(" ").map(Number) as [number, number, number];

/** Close the full-replay prompt (spec §6b) that a Load opens when Valve has no replay, as a
 * coach who goes on with the API summary does: Use API summary. */
export async function useSummary(page: Page) {
  await page.getByTestId("replay-prompt-summary").click();
  await expect(page.getByTestId("replay-prompt")).toHaveCount(0);
}

/** Pick a slot's hero from its top-bar portrait's picker (the side roster is gone). */
export async function pickHero(page: Page, slot: string, hero: string) {
  const col = page.locator(`.tb-player[data-slot="${slot}"]:visible`).first();
  await col.hover();
  await col.getByTestId("pick-hero").click();
  await page.locator(`.hero-cell[data-hero="${hero}"]`).click();
  await expect(page.getByTestId("hero-picker")).toHaveCount(0);
}

/** Controls the layout keeps out of sight until asked for, by where they live: the Player bar's
 * match source disclosure or the Map layers disclosure. The scene note is in the sidebar
 * whenever a scene shows, and never in Player (feedback #57). */
const SOURCE = ["match-id", "match-load", "match-upload", "match-fetch", "match-file", "match-status", "match-job", "mode-sandbox"];
const LAYERS = ["troopers-toggle", "health-toggle", "names-toggle", "pings-toggle", "cc-toggle", "movement-toggle", "heals-toggle", "crates-toggle"];
const NOTES = ["scene-note-edit"];

/** Reveal the control `id` as a user would: open its disclosure (each closes on a press outside
 * it). Safe to call when it is already showing. */
export async function revealControls(page: Page, id: string) {
  if (NOTES.includes(id)) {
    await expect(page.getByTestId(id)).toBeVisible();
    return;
  }
  const where = SOURCE.includes(id) ? ".pl-source" : LAYERS.includes(id) ? ".map-layers" : undefined;
  if (!where) throw new Error(`revealControls: no known place for ${id}`);
  const details = page.locator(where);
  // Player on a phone: the match source opens from More; Map layers opens from the transport's sheet button.
  if (where === ".pl-source" && (await page.locator(".phone-player").count()) && !(await details.evaluate(el => (el as HTMLDetailsElement).open))) {
    await page.getByTestId("phone-more").click();
    await page.getByTestId("phone-match").click();
    return;
  }
  if (where === ".map-layers" && !(await details.count()) && (await page.getByTestId("phone-layers").count())) {
    await page.getByTestId("phone-layers").click();
    return;
  }
  if (!(await details.evaluate(el => (el as HTMLDetailsElement).open))) await details.locator(":scope > summary").click();
}

/** In a browser, no link on the page names the portable zip or the .deb: a browser is offered
 * only the builds that update themselves (operator, 2026-11-11; app-download.spec.ts). Not for
 * the app's window: the portable app's Update available links its zip. */
export async function noSecondary(page: Page) {
  const hrefs = await page.locator("a[href]").evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href));
  expect(hrefs.length).toBeGreaterThan(0);
  for (const h of hrefs) expect(h).not.toMatch(/\.(zip|deb)([?#]|$)/i);
}

/** Open the desktop board header's More menu (spec §4b, The board header), where Clone (for an
 * editor), Download, Open in app, Get the app and Update available live. Safe to call
 * when it is open. */
export async function openMore(page: Page) {
  const more = page.getByTestId("more");
  if ((await more.getAttribute("aria-expanded")) !== "true") await more.click();
  await expect(page.getByTestId("more-menu")).toBeVisible();
}

/** Step Player's speed to `speed` ("0.5", "1", "2", "4" or "8") with its − and + buttons
 * (feedback #58). */
export async function setSpeed(page: Page, speed: string) {
  const group = page.getByTestId("match-speed");
  for (let i = 0; i < 5; i++) {
    const now = Number(await group.getAttribute("data-speed"));
    if (now === Number(speed)) break;
    await page.getByTestId(now < Number(speed) ? "speed-up" : "speed-down").click();
  }
  await expect(group).toHaveAttribute("data-speed", String(Number(speed)));
}

// ---- page leak-detection instrument (TD-40, lifted from board-unmount.spec.ts) ----

export interface Running {
  intervals: string[];
  /** Timeouts set, rAF callbacks asked for and requests made (method and path) during the quiet
   * window. */
  timeoutsSet: string[];
  rafs: string[];
  requests: string[];
  /** One-shot timeouts set and not yet run or cleared (where each was set). */
  pending: string[];
  /** Uploads (XHR) not yet ended. */
  xhrs: number;
  /** Body children left inert (a modal's). */
  inert: number;
  /** IndexedDB connections open. */
  idb: number;
  /** Listeners on window and document, as `target type` (a `once` one until it runs). */
  listeners: string[];
  /** Observers observing something (made and not disconnected). */
  observers: string[];
  sockets: number;
}

/** Timeouts set, rAFs asked for and requests made since `__mark()` (or page load). */
export interface Since {
  timeouts: string[];
  rafs: string[];
  requests: string[];
}

/** Baseline captured on a fresh landing page: what it runs, and what it set going as it loaded. */
export interface Fresh {
  running: Running;
  since: Since;
}

/**
 * Init script (`ctx.addInitScript(watch)` / `page.addInitScript(watch)`) that instruments timers,
 * rAF, window/document listeners, observers, fetch/XHR, IndexedDB connections, and WebSockets
 * before the app loads. Exposes `window.__mark`, `window.__since`, `window.__running`, and
 * `window.__idb` for leak checks across board/session unmounts.
 */
export function watch() {
  type Site = string;
  // Where a call came from, in the app's own code: the first two frames of the app's bundle.
  // Playwright's own (its injected script, anonymous) are left out of every count.
  const site = (): Site | undefined => {
    const lines = (new Error().stack ?? "").split("\n").filter((l) => l.includes("/assets/"));
    return lines.length ? lines.slice(0, 2).map((l) => l.trim().replace(/^at /, "").replace(/https?:\/\/[^/]+\//, "")).join(" < ") : undefined;
  };
  const intervals = new Map<number, Site>();
  /** One-shot timeouts set and not yet run or cleared. */
  const pending = new Map<number, Site>();
  type Log = { timeouts: Site[]; rafs: Site[]; requests: string[] };
  const log = (): Log => ({ timeouts: [], rafs: [], requests: [] });
  let quiet: Log | undefined;
  /** What was set or asked for since `__mark` (the board being left), or since the page loaded:
   * a long one-shot timer set as the board goes (a 5 s retry, a reconnect's backoff) shows here
   * even if it fires after the quiet window, and in `pending` while it waits. */
  let since = log();
  const request = (what: string) => {
    quiet?.requests.push(what);
    since.requests.push(what);
  };
  const w = window as unknown as Record<string, unknown>;
  const si = window.setInterval.bind(window);
  const ci = window.clearInterval.bind(window);
  const st = window.setTimeout.bind(window);
  const ct = window.clearTimeout.bind(window);
  const ra = window.requestAnimationFrame.bind(window);
  w.setInterval = (fn: TimerHandler, ms?: number, ...a: unknown[]) => {
    const id = si(fn, ms, ...a);
    const at = site();
    if (at) intervals.set(id, at);
    return id;
  };
  w.setTimeout = (fn: TimerHandler, ms?: number, ...a: unknown[]) => {
    const at = site();
    if (!at || typeof fn !== "function") return st(fn, ms, ...a);
    quiet?.timeouts.push(at);
    since.timeouts.push(at);
    const id: number = st((...b: unknown[]) => {
      pending.delete(id);
      (fn as (...b: unknown[]) => void)(...b);
    }, ms, ...a);
    pending.set(id, at);
    return id;
  };
  // A timeout and an interval share ids: either clear stops either.
  w.clearTimeout = (id?: number) => {
    if (id !== undefined) {
      intervals.delete(id);
      pending.delete(id);
    }
    ct(id);
  };
  w.clearInterval = (id?: number) => {
    if (id !== undefined) {
      intervals.delete(id);
      pending.delete(id);
    }
    ci(id);
  };
  w.requestAnimationFrame = (fn: FrameRequestCallback) => {
    const at = site();
    if (at) {
      quiet?.rafs.push(at);
      since.rafs.push(at);
    }
    return ra(fn);
  };
  // Listeners on window and document (an element's go with it).
  const listening = new Map<string, number>();
  const key = (t: EventTarget, type: string, o?: boolean | AddEventListenerOptions) => `${t === window ? "window" : "document"} ${type}${(typeof o === "boolean" ? o : !!o?.capture) ? " capture" : ""}`;
  const handlers = new WeakMap<object, Set<string>>();
  // A `once` listener is counted until it runs: it's added as a wrapper that uncounts itself
  // first (and is what a removeEventListener of the original removes).
  const wrappers = new WeakMap<object, Map<string, EventListener>>();
  const add = EventTarget.prototype.addEventListener;
  const remove = EventTarget.prototype.removeEventListener;
  const uncount = (fn: object, k: string) => {
    if (handlers.get(fn)?.delete(k)) listening.set(k, listening.get(k)! - 1);
  };
  EventTarget.prototype.addEventListener = function (this: EventTarget, type: string, fn: EventListenerOrEventListenerObject | null, o?: boolean | AddEventListenerOptions) {
    if ((this === window || this === document) && fn && site()) {
      const k = key(this, type, o);
      const seen = handlers.get(fn) ?? new Set();
      if (!seen.has(k)) {
        seen.add(k);
        handlers.set(fn, seen);
        listening.set(k, (listening.get(k) ?? 0) + 1);
        // A listener given an AbortSignal goes when it aborts, with no remove.
        if (typeof o === "object" && o.signal) o.signal.addEventListener("abort", () => uncount(fn, k), { once: true });
        if (typeof o === "object" && o.once) {
          const run: EventListener = (e) => {
            uncount(fn, k);
            wrappers.get(fn)?.delete(k);
            return typeof fn === "function" ? fn.call(this, e) : fn.handleEvent(e);
          };
          const ws = wrappers.get(fn) ?? new Map<string, EventListener>();
          ws.set(k, run);
          wrappers.set(fn, ws);
          return add.call(this, type, run, o);
        }
      }
    }
    return add.call(this, type, fn, o);
  };
  EventTarget.prototype.removeEventListener = function (this: EventTarget, type: string, fn: EventListenerOrEventListenerObject | null, o?: boolean | AddEventListenerOptions) {
    if ((this === window || this === document) && fn) {
      const k = key(this, type, o);
      uncount(fn, k);
      const run = wrappers.get(fn)?.get(k);
      if (run) {
        wrappers.get(fn)!.delete(k);
        return remove.call(this, type, run, o);
      }
    }
    return remove.call(this, type, fn, o);
  };
  // Observers, and sockets.
  const observing = new Map<object, string>();
  for (const name of ["ResizeObserver", "IntersectionObserver", "MutationObserver"] as const) {
    const Base = w[name] as { new (...a: never[]): { observe(...a: unknown[]): void; disconnect(): void } };
    w[name] = class extends Base {
      override observe(...a: unknown[]) {
        const at = site();
        if (at) observing.set(this, `${name} ${at}`);
        return super.observe(...a);
      }
      override disconnect() {
        observing.delete(this);
        return super.disconnect();
      }
    };
  }
  // Requests: fetch and XHR.
  const path = (u: unknown) => new URL(String(u instanceof Request ? u.url : u), location.href).pathname.replace(/[A-Za-z0-9_-]{22}/, "<board>").replace(/\d{6,}/, "<match>");
  const f = window.fetch.bind(window);
  w.fetch = (u: RequestInfo | URL, init?: RequestInit) => {
    if (site()) request(`${init?.method ?? "GET"} ${path(u)}`);
    return f(u, init);
  };
  let xhrs = 0;
  const open = XMLHttpRequest.prototype.open;
  const send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, m: string, u: string | URL, ...a: unknown[]) {
    request(`${m} ${path(u)}`);
    return (open as (...a: unknown[]) => void).call(this, m, u, ...a);
  };
  XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
    xhrs++;
    this.addEventListener("loadend", () => xhrs--, { once: true });
    return send.call(this, body);
  };
  // IndexedDB connections: opened, and not closed (by us or a version change).
  let idb = 0;
  const idbOpen = IDBFactory.prototype.open;
  IDBFactory.prototype.open = function (this: IDBFactory, name: string, version?: number) {
    const req = idbOpen.call(this, name, version);
    req.addEventListener("success", () => {
      idb++;
      let closed = false;
      const db = req.result;
      const close = db.close.bind(db);
      db.close = () => {
        if (!closed) idb--;
        closed = true;
        close();
      };
      db.addEventListener("close", () => {
        if (!closed) idb--;
        closed = true;
      });
    });
    return req;
  };
  const sockets: WebSocket[] = [];
  const WS = window.WebSocket;
  w.WebSocket = class extends WS {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      sockets.push(this);
    }
  };
  w.__idb = () => idb;
  w.__mark = () => void (since = log());
  w.__since = () => ({ timeouts: [...since.timeouts].sort(), rafs: [...since.rafs].sort(), requests: [...since.requests].sort() });
  w.__running = async (ms: number) => {
    quiet = log();
    await new Promise((r) => st(r, ms));
    const q = quiet;
    quiet = undefined;
    return {
      intervals: [...intervals.values()].sort(),
      timeoutsSet: q.timeouts.sort(),
      rafs: q.rafs.sort(),
      requests: q.requests.sort(),
      pending: [...pending.values()].sort(),
      xhrs,
      idb,
      inert: [...document.body.children].filter((c) => (c as HTMLElement).inert).length,
      listeners: [...listening].flatMap(([k, n]) => Array<string>(Math.max(0, n)).fill(k)).sort(),
      observers: [...observing.values()].sort(),
      sockets: sockets.filter((s) => s.readyState === WebSocket.CONNECTING || s.readyState === WebSocket.OPEN).length,
    } satisfies Running;
  };
}

/** What the page runs over a quiet window (default 2.5 s: longer than the board's polls). */
export const running = (p: Page, ms = 2500): Promise<Running> =>
  p.evaluate((d) => (window as unknown as { __running: (ms: number) => Promise<Running> }).__running(d), ms);

/** Timeouts set, rAFs asked for and requests made since `__mark()` (or page load). */
export const sinceOf = (p: Page): Promise<Since> =>
  p.evaluate(() => (window as unknown as { __since: () => Since }).__since());

/** Current count of open IndexedDB connections tracked by `watch`. */
export const idbCount = (p: Page): Promise<number> =>
  p.evaluate(() => (window as unknown as { __idb: () => number }).__idb());

/** Reset the `__since` counters in a `watch`-instrumented page. */
export const markWatch = (p: Page): Promise<void> =>
  p.evaluate(() => (window as unknown as { __mark: () => void }).__mark());

/** Atomically reset `__since` and traverse history back by `steps` in one `evaluate` turn so live
 * rAF/timers cannot fire in a CDP gap before navigation begins. */
export const markAndGo = (p: Page, steps: number): Promise<void> =>
  p.evaluate((n) => {
    (window as unknown as { __mark: () => void }).__mark();
    history.go(-n);
  }, steps);

/** The places in `now` that `base` never set from. */
export const beyond = (now: string[], base: string[]) => [...new Set(now)].filter((at) => !base.includes(at));

/** Open the landing page on a `watch`-instrumented page and capture its clean baseline. */
export async function freshLanding(p: Page, serverUrl: string): Promise<Fresh> {
  await p.goto(`${serverUrl}/`);
  await expect(p.getByTestId("open-match")).toBeVisible();
  const r = await running(p);
  expect(r.sockets).toBe(0);
  return { running: r, since: await sinceOf(p) };
}
