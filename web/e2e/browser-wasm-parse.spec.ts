// Hermetic E2E specs for the browser-side WebAssembly replay parser fallback (`crates/replay-wasm`,
// `web/src/player/{wasmWorker.ts,wasmParse.ts}`), running against the real `mapcro-server` binary
// with production CSP headers (`script-src 'self' 'wasm-unsafe-eval'`, `connect-src 'self'`).

import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, type Page, expect, test } from "./fixtures";
import { joinNew, revealControls, useSummary } from "./helpers";
import { ROOT, Server, newBoardUrl } from "./server";
import { minimal6v6DemoBytes, multiChunk6v6DemoBytes, oldMapDemoBytes } from "../test/support/minimalDemo";

test.describe.configure({ mode: "serial" });

const MATCH_IDLE = 130816501;
const MATCH_OLD_MAP = 130816502;
const MATCH_BUSY_PICK = 130816503;
const MATCH_WAITING = 130816504;
const MATCH_CANCEL = 130816505;
const BLOCKER_JOB = "199999999-0000000000000000.dem";

const queue = mkdtempSync(join(tmpdir(), "mapcro-e2e-wasm-parse-"));
let upstream: ReturnType<typeof createServer>;
let server: Server;

function meta(id: number) {
  const m = JSON.parse(readFileSync(join(ROOT, "crates/server/tests/fixtures/match-130816395-trimmed.json"), "utf8"));
  m.match_info.match_id = id;
  // `MATCH_BUSY_PICK` is recent (1 day old) so `auto_fetch` checks the full queue and reports `busy`;
  // the other matches are 30 days old (`expired`) so `auto_fetch` never contends for `j.line`.
  const ageDays = id === MATCH_BUSY_PICK ? 1 : 30;
  m.match_info.start_time = Math.floor(Date.now() / 1000) - ageDays * 86400;
  return JSON.stringify(m);
}

interface PageGuards {
  requests: string[];
  consoleErrors: string[];
  pageErrors: string[];
  assertClean(opts?: { allowReserve503?: boolean }): Promise<void>;
}

async function openGuardedBoard(browser: Browser, title: string): Promise<{ page: Page; url: string; guards: PageGuards }> {
  const requests: string[] = [];
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const url = await newBoardUrl(server, title);
  const page = await joinNew(browser, url, "Coach", (p) => {
    void p.addInitScript(() => {
      (window as unknown as { __cspViolations: string[] }).__cspViolations = [];
      window.addEventListener("securitypolicyviolation", (e) => {
        (window as unknown as { __cspViolations: string[] }).__cspViolations.push(`${e.violatedDirective}:${e.blockedURI}`);
      });
    });
    p.on("request", (req) => requests.push(`${req.method()} ${req.url()}`));
    p.on("pageerror", (err) => pageErrors.push(err.message));
    p.on("console", (msg) => {
      if (msg.type() === "error") {
        consoleErrors.push(`${msg.text()} @ ${msg.location().url}`);
      }
    });
  });
  return {
    page,
    url,
    guards: {
      requests,
      consoleErrors,
      pageErrors,
      async assertClean(opts = {}) {
        const csp = await page.evaluate(() => (window as unknown as { __cspViolations?: string[] }).__cspViolations ?? []);
        expect(csp, "CSP violations on document").toEqual([]);
        expect(pageErrors, "uncaught page errors").toEqual([]);
        const unexpected = consoleErrors.filter((line) => {
          if (line.includes("Content Security Policy")) return true;
          if (opts.allowReserve503 && line.includes("status of 503") && line.includes("/reserve")) return false;
          return true;
        });
        expect(unexpected, "unexpected console errors").toEqual([]);
      },
    },
  };
}

/** Parse `{ board, token }` out of an owner URL `${server.url}/b/${board}#${token}`. */
function parseOwnerUrl(ownerUrl: string): { board: string; token: string } {
  const m = /\/b\/([^#]+)#(.+)$/.exec(ownerUrl);
  if (!m) throw new Error(`bad owner url: ${ownerUrl}`);
  return { board: m[1]!, token: m[2]! };
}

/** Hold or release a waiting-line slot from an external board so `j.line` reaches `REPLAY_MAX_WAITING`. */
async function reserveExternalWaiter(matchId: number) {
  const ownerUrl = await newBoardUrl(server, "Waiter");
  const { board, token } = parseOwnerUrl(ownerUrl);
  const r = await fetch(`${server.url}/api/boards/${board}/replays/${matchId}/reserve`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ bytes: 1024 }),
  });
  const body = (await r.json()) as { state?: string; error?: string };
  return {
    status: r.status,
    body,
    async release() {
      await fetch(`${server.url}/api/boards/${board}/replays/${matchId}/reserve`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${token}` },
      });
    },
  };
}

test.beforeAll(async () => {
  upstream = createServer((req, res) => {
    const path = (req.url ?? "").split("?")[0]!;
    const m = /^\/v1\/matches\/(\d+)\/metadata$/.exec(path);
    if (m) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(meta(Number(m[1])));
    }
    const s = /^\/v1\/matches\/(\d+)\/salts$/.exec(path);
    if (s) {
      // Stored row with no replay_salt yet -> server records `no_replay` unless queue is full.
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ match_id: Number(s[1]), cluster_id: 1, metadata_salt: 1, replay_salt: null }));
    }
    res.writeHead(404);
    res.end("{}");
  });
  await new Promise<void>((ok) => upstream.listen(0, "127.0.0.1", ok));
  const port = (upstream.address() as { port: number }).port;
  server = new Server(undefined, {
    MATCH_API_BASE: `http://127.0.0.1:${port}`,
    REPLAY_CDN_BASE: `http://127.0.0.1:${port}/cdn`,
    REPLAY_DIR: queue,
    REPLAY_MAX_QUEUED: "1",
    REPLAY_MAX_WAITING: "1",
    REPLAY_PER_CLIENT_PER_HOUR: "100",
    REPLAY_TIMELINES_PER_CLIENT_PER_HOUR: "100",
  });
  await server.start();
  // Occupy the single queued slot on disk so transfers wait in `j.line` (capacity 1).
  writeFileSync(join(queue, "inbox", BLOCKER_JOB), Buffer.concat([Buffer.from("PBDEMS2\0", "binary"), Buffer.alloc(64, 0)]));
});

test.afterAll(() => {
  server?.stop();
  upstream?.close();
  rmSync(queue, { recursive: true, force: true });
});

test("initial board and Player loads fetch zero replay_wasm or worker assets", async ({ browser }) => {
  const { page, guards } = await openGuardedBoard(browser, "Zero bundle cost");
  await page.getByTestId("mode-player").click();
  await revealControls(page, "match-id");
  await page.getByTestId("match-id").fill(String(MATCH_IDLE));
  await page.getByTestId("match-load").click();
  await expect(page.getByTestId("match-tier")).toHaveText("API summary");
  await useSummary(page);
  await revealControls(page, "match-upload");
  await expect(page.getByTestId("match-upload")).toBeVisible();

  const wasmOrWorker = guards.requests.filter((u) => /replay[_-]wasm|wasmWorker/i.test(u));
  expect(wasmOrWorker).toEqual([]);
  await guards.assertClean();
});

test("queue_full upload and busy source offer Parse in this browser, running real Worker + WASM under CSP", async ({ browser }) => {
  const waiter = await reserveExternalWaiter(130816590);
  expect(waiter.status).toBe(200);
  expect(waiter.body.state).toBe("waiting");

  try {
    // 1. Upload hits `queue_full`: `.pl-notice` offers "Parse in this browser", reuses the picked
    // pre-6712 `.dem` without re-opening a file picker, and surfaces `old_map` from real WASM.
    const { page, guards } = await openGuardedBoard(browser, "Queue full old map");
    await page.getByTestId("mode-player").click();
    await revealControls(page, "match-id");
    await page.getByTestId("match-id").fill(String(MATCH_OLD_MAP));
    await page.getByTestId("match-load").click();
    await expect(page.getByTestId("match-tier")).toHaveText("API summary");
    await useSummary(page);

    await revealControls(page, "match-file");
    await page.getByTestId("match-file").setInputFiles({
      name: `${MATCH_OLD_MAP}.dem`,
      mimeType: "application/octet-stream",
      buffer: Buffer.from(oldMapDemoBytes()),
    });

    await expect(page.getByTestId("match-notice-text")).toHaveText("Busy. Try again in a few minutes.");
    const parseBtn = page.locator('[data-testid="match-notice"] [data-testid="parse-browser"]');
    await expect(parseBtn).toBeVisible();

    let chooserOpened = false;
    page.on("filechooser", () => {
      chooserOpened = true;
    });
    await parseBtn.click();
    expect(chooserOpened).toBe(false);

    await expect(page.getByTestId("match-notice-text")).toHaveText("Old map. Only matches on the current map open.", { timeout: 15_000 });
    expect(guards.requests.some((u) => /mapcro_replay_wasm_bg.*\.wasm/.test(u))).toBe(true);
    await guards.assertClean({ allowReserve503: true });

    // 2. When `auto_fetch` saw `queue_full` (`unavailable() === "busy"`) and no file was picked yet,
    // `.pl-source` offers "Parse in this browser" and opens `parse-browser-file` to parse end-to-end.
    const second = await openGuardedBoard(browser, "Busy source picker");
    await second.page.getByTestId("mode-player").click();
    await revealControls(second.page, "match-id");
    await second.page.getByTestId("match-id").fill(String(MATCH_BUSY_PICK));
    await second.page.getByTestId("match-load").click();
    await expect(second.page.getByTestId("replay-prompt-why")).toHaveText("Replay downloads are busy right now.");
    await useSummary(second.page);

    await revealControls(second.page, "match-upload");
    const sourceParseBtn = second.page.locator('.pl-source [data-testid="parse-browser"]');
    await expect(sourceParseBtn).toBeVisible();

    const chooserPromise = second.page.waitForEvent("filechooser");
    await sourceParseBtn.click();
    const chooser = await chooserPromise;
    await chooser.setFiles({
      name: `${MATCH_BUSY_PICK}.dem`,
      mimeType: "application/octet-stream",
      buffer: Buffer.from(minimal6v6DemoBytes()),
    });

    await expect(second.page.getByTestId("match-tier")).toHaveText("Full replay", { timeout: 15_000 });
    await expect(second.page.getByTestId("match-credit")).toHaveText("Replay: parsed on your machine");
    await second.guards.assertClean();
  } finally {
    await waiter.release();
  }
});

test("waiting bar offers Parse in this browser beside Cancel, releases reservation, and upgrades to Full replay", async ({ browser }) => {
  const { page, guards } = await openGuardedBoard(browser, "Waiting bar fallback");
  await page.getByTestId("mode-player").click();
  await revealControls(page, "match-id");
  await page.getByTestId("match-id").fill(String(MATCH_WAITING));
  await page.getByTestId("match-load").click();
  await expect(page.getByTestId("match-tier")).toHaveText("API summary");
  await useSummary(page);

  let releaseCalls = 0;
  let timelineEncoding: string | undefined;
  page.on("request", (req) => {
    if (req.method() === "DELETE" && req.url().endsWith(`/replays/${MATCH_WAITING}/reserve`)) {
      releaseCalls += 1;
    }
    if (req.method() === "POST" && req.url().endsWith(`/replays/${MATCH_WAITING}/timeline`)) {
      timelineEncoding = req.headers()["content-encoding"];
    }
  });

  await revealControls(page, "match-file");
  await page.getByTestId("match-file").setInputFiles({
    name: `${MATCH_WAITING}.dem`,
    mimeType: "application/octet-stream",
    buffer: Buffer.from(minimal6v6DemoBytes()),
  });

  await expect(page.getByTestId("upload-waiting")).toBeVisible();
  const waitingParseBtn = page.locator('[data-testid="upload-progress"] [data-testid="parse-browser"]');
  await expect(waitingParseBtn).toBeVisible();
  await expect(page.getByTestId("upload-cancel")).toBeVisible();

  await waitingParseBtn.click();
  await expect(page.getByTestId("match-tier")).toHaveText("Full replay", { timeout: 15_000 });
  await expect(page.getByTestId("upload-progress")).toHaveCount(0);
  await expect(page.getByTestId("match-credit")).toHaveText("Replay: parsed on your machine");
  expect(releaseCalls).toBe(1);
  expect(timelineEncoding).toBe("gzip");

  // Confirm the waiting line slot was genuinely released on the server.
  const probe = await reserveExternalWaiter(130816591);
  try {
    expect(probe.status).toBe(200);
    expect(probe.body.state).toBe("waiting");
  } finally {
    await probe.release();
  }
  await guards.assertClean();
});

test("mid-parse Cancel terminates the worker immediately and restores idle state", async ({ browser }) => {
  const { page, guards } = await openGuardedBoard(browser, "Mid-parse cancel");
  await page.getByTestId("mode-player").click();
  await revealControls(page, "match-id");
  await page.getByTestId("match-id").fill(String(MATCH_CANCEL));
  await page.getByTestId("match-load").click();
  await expect(page.getByTestId("match-tier")).toHaveText("API summary");
  await useSummary(page);

  let releaseWasmFetch!: () => void;
  const wasmHeld = new Promise<void>((r) => {
    releaseWasmFetch = r;
  });
  let hitWasm = false;
  await page.route("**/mapcro_replay_wasm_bg*.wasm", async (route) => {
    hitWasm = true;
    await wasmHeld;
    await route.continue().catch(() => {});
  });

  // Trigger browser parse directly via the hidden input (`parse-browser-file`) with a multi-chunk demo.
  await page.getByTestId("parse-browser-file").setInputFiles({
    name: `${MATCH_CANCEL}.dem`,
    mimeType: "application/octet-stream",
    buffer: Buffer.from(multiChunk6v6DemoBytes(2, 600 * 1024)),
  });

  await expect.poll(() => hitWasm).toBe(true);
  await expect(page.getByTestId("upload-progress")).toContainText("Parsing");
  await expect(page.getByTestId("match-tier")).toHaveText("Parsing replay…");
  await expect(page.getByTestId("upload-cancel")).toBeVisible();

  await page.getByTestId("upload-cancel").click();
  releaseWasmFetch();
  await page.unroute("**/mapcro_replay_wasm_bg*.wasm");

  await expect(page.getByTestId("upload-progress")).toHaveCount(0);
  await expect(page.getByTestId("match-notice")).toHaveCount(0);
  await expect(page.getByTestId("match-tier")).toHaveText("API summary");

  // Starting a fresh browser parse right after Cancel succeeds cleanly.
  await page.getByTestId("parse-browser-file").setInputFiles({
    name: `${MATCH_CANCEL}.dem`,
    mimeType: "application/octet-stream",
    buffer: Buffer.from(minimal6v6DemoBytes()),
  });
  await expect(page.getByTestId("match-tier")).toHaveText("Full replay", { timeout: 15_000 });
  await guards.assertClean();
});
