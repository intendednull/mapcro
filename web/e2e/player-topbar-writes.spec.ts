// While a replay plays, the top bar, hero tokens, troopers and scrubber write only what changed
// (#39, TD-53). Setting `class` or unchanged attributes again on every frame or sample restyled
// tokens/troopers and re-checked ancestor `:has()` rules across the document. This counts DOM
// mutations directly on a synthetic replay with a synthetic pack (no game art).

import { createServer } from "node:http";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "./fixtures";
import { joinNew, revealControls, setSpeed } from "./helpers";
import { Server, TIMELINE_FORMAT, newBoardUrl } from "./server";
import { heroPack } from "./synthetic";

const ID = "129700001";
const N = 120;
const RIFT = 0x8000;
const queue = mkdtempSync(join(tmpdir(), "mapcro-e2e-topbar-writes-"));
let upstream: ReturnType<typeof createServer>;
let server: Server;

test.beforeAll(async () => {
  upstream = createServer((_req, res) => {
    res.writeHead(404);
    res.end("{}");
  });
  await new Promise<void>((ok) => upstream.listen(0, "127.0.0.1", ok));
  const port = (upstream.address() as { port: number }).port;
  server = new Server(heroPack(6), { MATCH_API_BASE: `http://127.0.0.1:${port}`, REPLAY_DIR: queue });
  await server.start();
});
test.afterAll(() => {
  server.stop();
  upstream.close();
});

const packTroopers = (list: Array<[number, number, number]>) => {
  const b = Buffer.alloc(list.length * 6);
  list.forEach(([id, x, y], i) => {
    b.writeUInt16LE(id, i * 6);
    b.writeInt16LE(x, i * 6 + 2);
    b.writeInt16LE(y, i * 6 + 4);
  });
  return b.toString("base64");
};

const range = <T,>(f: (s: number) => T) => Array.from({ length: N + 1 }, (_, s) => f(s));

/** Twelve heroes walking, eight lane troopers marching, one stationary rift trooper, souls rising. */
function timeline() {
  const side = (team: "amber" | "sapphire") =>
    range((s) =>
      packTroopers([
        ...[0, 1, 2, 3].map((i) => [i + (team === "amber" ? 0 : 10), (i - 1.5) * 150, team === "amber" ? -6000 + s * 40 : 6000 - s * 40] as [number, number, number]),
        ...(team === "sapphire" ? [[RIFT | 20, -3000, 0] as [number, number, number]] : []),
      ]),
    );
  return {
    match_id: Number(ID), start_time: 0, duration_s: N, source: "replay", tier: "replay", build: 6860, reanchored: 0, format: TIMELINE_FORMAT,
    players: (["amber", "sapphire"] as const).flatMap((team) =>
      [0, 1, 2, 3, 4, 5].map((slot) => ({
        team, slot, hero_id: 1 + slot, name: null,
        x: range((s) => slot * 1500 - 4000 + s * 20), y: range(() => (team === "amber" ? -3000 : 3000)),
        health: range(() => 100), deaths: [], souls: range((s) => [s, 500 + s * 37 + slot]), ult: range(() => 0),
      })),
    ),
    objectives: [], mid_boss: [], rifts: [], powerups: [], events: [],
    troopers: { every_s: 1, amber: side("amber"), sapphire: side("sapphire") },
  };
}

test("playing rewrites no static classes or attributes on portraits, tokens, troopers or scrubber", async ({ browser }) => {
  const url = await newBoardUrl(server, "Bar writes");
  const a = await joinNew(browser, url, "Coach");
  await a.getByTestId("mode-player").click();
  await revealControls(a, "match-id");
  await a.getByTestId("match-id").fill(ID);
  await a.getByTestId("match-load").click();
  await a.getByTestId("match-file").setInputFiles({ name: `${ID}.dem`, mimeType: "application/octet-stream", buffer: Buffer.concat([Buffer.from("PBDEMS2\0", "binary"), Buffer.alloc(4096)]) });
  let job = "";
  await expect.poll(() => (job = readdirSync(join(queue, "inbox")).find((f) => f.startsWith(`${ID}-`) && f.endsWith(".dem")) ?? "")).not.toBe("");
  writeFileSync(join(queue, "outbox", job.replace(/\.dem$/, ".json")), JSON.stringify(timeline()));
  await expect(a.getByTestId("match-tier")).toHaveText("Full replay");
  await expect(a.locator("[data-testid=topbar] .tb-badge")).toHaveCount(12);
  await expect(a.locator("[data-testid=map] g.tok")).toHaveCount(12);
  await expect(a.locator("[data-testid=map] circle.pl-trooper")).toHaveCount(9);
  await expect(a.locator("[data-testid=map] circle.pl-trooper[data-rift]")).toHaveCount(1);
  await setSpeed(a, "4");
  await a.getByTestId("match-play").click();
  const work = await a.evaluate(async () => {
    const bar = document.querySelector("[data-testid=topbar]")!;
    const map = document.querySelector("[data-testid=map]")!;
    const transport = document.querySelector("[data-testid=player]")!;
    const n = {
      badgeClass: 0,
      playerClass: 0,
      barOther: 0,
      tokClass: 0,
      tokStaticAttr: 0,
      tokChildAttr: 0,
      tokTransform: 0,
      trooperClass: 0,
      trooperStaticAttr: 0,
      riftTrooperMove: 0,
      trooperMove: 0,
      scrubStyle: 0,
      rangeStyle: 0,
    };
    const mo = new MutationObserver((ms) => {
      for (const m of ms) {
        const el = m.target instanceof Element ? m.target : null;
        if (bar.contains(m.target)) {
          if (m.type === "attributes" && m.attributeName === "class" && el?.classList.contains("tb-badge")) n.badgeClass++;
          else if (m.type === "attributes" && m.attributeName === "class" && el?.classList.contains("tb-player")) n.playerClass++;
          else n.barOther++;
          continue;
        }
        if (m.type !== "attributes" || !el) continue;
        if (el.classList.contains("tok")) {
          if (m.attributeName === "transform") n.tokTransform++;
          else if (m.attributeName === "class") n.tokClass++;
          else n.tokStaticAttr++;
        } else if (el.closest("g.tok")) {
          n.tokChildAttr++;
        } else if (el.classList.contains("pl-trooper")) {
          if (m.attributeName === "cx" || m.attributeName === "cy") {
            if (el.hasAttribute("data-rift")) n.riftTrooperMove++;
            else n.trooperMove++;
          } else if (m.attributeName === "class") {
            n.trooperClass++;
          } else {
            n.trooperStaticAttr++;
          }
        } else if (el.classList.contains("pl-scrub") && m.attributeName === "style") {
          n.scrubStyle++;
        } else if (el.classList.contains("match-range") && m.attributeName === "style") {
          n.rangeStyle++;
        }
      }
    });
    const opts = { subtree: true, attributes: true, childList: true, characterData: true };
    mo.observe(bar, opts);
    mo.observe(map, opts);
    mo.observe(transport, opts);
    await new Promise((r) => setTimeout(r, 2000));
    mo.disconnect();
    return n;
  });
  await a.getByTestId("match-play").click();
  // Playback genuinely ran: souls/clock updated, tokens glided, marching troopers moved, range progressed.
  expect(work.barOther).toBeGreaterThan(12);
  expect(work.tokTransform).toBeGreaterThan(24);
  expect(work.trooperMove).toBeGreaterThan(16);
  expect(work.rangeStyle).toBeGreaterThan(10);
  // Zero redundant class or static-attribute writes across topbar, tokens, troopers and scrubber.
  expect(work.badgeClass).toBe(0);
  expect(work.playerClass).toBe(0);
  expect(work.tokClass).toBe(0);
  expect(work.tokStaticAttr).toBe(0);
  expect(work.tokChildAttr).toBe(0);
  expect(work.trooperClass).toBe(0);
  expect(work.trooperStaticAttr).toBe(0);
  expect(work.riftTrooperMove).toBe(0);
  expect(work.scrubStyle).toBe(0);
});
