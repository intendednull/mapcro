// Shared synthetic replay timelines and upload/load helpers for Player e2e specs (TD-37, TD-40, TD-48).
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Page, expect } from "@playwright/test";
import { revealControls } from "./helpers";
import { TIMELINE_FORMAT } from "./server";

export const range = <T,>(n: number, f: (s: number) => T): T[] => Array.from({ length: n + 1 }, (_, s) => f(s));

/** Pack synthetic trooper positions `[id, x, y]` into the timeline's 6-byte-per-row base64 format. */
export function packTroopers(rows: [number, number, number][]): string {
  const b = Buffer.alloc(rows.length * 6);
  rows.forEach(([id, x, y], i) => {
    b.writeUInt16LE(id, i * 6);
    b.writeInt16LE(x, i * 6 + 2);
    b.writeInt16LE(y, i * 6 + 4);
  });
  return b.toString("base64");
}

export interface FollowTimelineOptions {
  /** Include 4 packed troopers (2 Amber, 2 Sapphire). Default: false. */
  troopers?: boolean;
  /** Include the Walker objective event at t=30. Default: true. */
  objectiveEvent?: boolean;
}

/**
 * Standard 60 s synthetic replay match shared by follow-matrix, panels, and player-follow-view:
 * - Every hero alive at 0:15 in a row per team (`A0`..`S5`), each carrying one item from t=5 s.
 * - Amber 1 dies at 20 (respawn 20–30 s), seen by Sapphire 10–19.8 s, with a death recap.
 * - Sapphire 2 dies at 40 (respawn 40–50 s), never seen by Amber, with a death recap.
 * - Sapphire 0 is stunned 10–30 s (CC) and elevated all match (height).
 */
export function followTimeline(id: string | number, opts: FollowTimelineOptions = {}) {
  const N = 60;
  const troopers = opts.troopers ?? false;
  const objectiveEvent = opts.objectiveEvent ?? true;
  const amberTroopers = troopers ? packTroopers([[0, 0, -1000], [1, 150, -1000]]) : "";
  const sapphireTroopers = troopers ? packTroopers([[10, 0, 1000], [11, 150, 1000]]) : "";
  return {
    match_id: Number(id),
    start_time: 0,
    duration_s: N,
    source: "replay",
    tier: "replay",
    build: 6839,
    reanchored: 0,
    format: TIMELINE_FORMAT,
    players: (["amber", "sapphire"] as const).flatMap((team) =>
      [0, 1, 2, 3, 4, 5].map((slot) => {
        const a1 = team === "amber" && slot === 1;
        const s2 = team === "sapphire" && slot === 2;
        const s0 = team === "sapphire" && slot === 0;
        const dead = (s: number) => (a1 && s >= 20 && s < 30) || (s2 && s >= 40 && s < 50);
        const at = { x: slot * 1500 - 4000, y: team === "amber" ? -3000 : 3000 };
        return {
          team,
          slot,
          hero_id: 1 + slot,
          name: `${team === "amber" ? "A" : "S"}${slot}`,
          x: range(N, (s) => (dead(s) ? null : at.x)),
          y: range(N, (s) => (dead(s) ? null : at.y)),
          health: range(N, (s) => (dead(s) ? 0 : 100)),
          deaths: a1 ? [20] : s2 ? [40] : [],
          respawn: a1 ? [[20, 30]] : s2 ? [[40, 50]] : [],
          souls: [[0, 500]],
          ult: range(N, () => 0),
          seen: a1 ? [[100, 198]] : [],
          items: [[50, 715_762_406, 0]],
          abilities: [],
          casts: [],
          charges: [],
          effects: [],
          cc: s0 ? [[100, 300, 20, 255, 0]] : [],
          height: s0 ? [[0, 1]] : [],
          recaps: a1
            ? [{ t: 200, damage: [[7, 0, 640], [255, 0, 120]], cc: [] }]
            : s2
              ? [{ t: 400, damage: [[1, 0, 900]], cc: [] }]
              : [],
        };
      }),
    ),
    objectives: [],
    mid_boss: [],
    rifts: [],
    powerups: [],
    events: [
      { t: 20, kind: "death", team: "amber", slot: 1, hero_id: 2, x: -2500, y: -3000 },
      ...(objectiveEvent ? [{ t: 30, kind: "objective", team: "amber", key: "walker:amber:lane1:1" }] : []),
      { t: 40, kind: "death", team: "sapphire", slot: 2, hero_id: 3, x: -1000, y: 3000 },
    ],
    waves: [{ lane: "lane4", t: range(N, () => 500), stale: [] }],
    troopers: { every_s: 1, amber: range(N, () => amberTroopers), sapphire: range(N, () => sapphireTroopers) },
  };
}

export interface StillTimelineOptions {
  /** Match duration in seconds. Default: 120. */
  duration?: number;
  /** World-unit offset applied to every hero's x and y. Default: 0. */
  shift?: number;
  /** Patch build number. Default: 6839. */
  build?: number;
  /** Timeline format stamp; pass `null` to omit `format` (simulating an older format-0 parse). Default: TIMELINE_FORMAT. */
  format?: number | null;
  /** Include a sample item per hero. Default: true. */
  items?: boolean;
  /** Include synthetic player names (`A0`..`S5`); `false` sets `name: null`. Default: true. */
  named?: boolean;
  /** Custom hero x/y layout. */
  xAt?: (slot: number, shift: number) => number;
  yAt?: (team: "amber" | "sapphire", shift: number) => number;
  /** Extra top-level timeline fields (e.g. `urn`, `zips`, `camps`). */
  extra?: Record<string, unknown>;
}

/**
 * Static-heroes synthetic replay timeline shared by board-unmount, session-isolation, and
 * desktop-reparse: 12 living heroes standing still at configurable positions and duration.
 */
export function stillTimeline(id: string | number, opts: StillTimelineOptions = {}) {
  const N = opts.duration ?? 120;
  const shift = opts.shift ?? 0;
  const named = opts.named ?? true;
  const withItems = opts.items ?? true;
  const xAt = opts.xAt ?? ((slot: number, s: number) => slot * 1500 - 4000 + s);
  const yAt = opts.yAt ?? ((team: "amber" | "sapphire", s: number) => (team === "amber" ? -3000 : 3000) + s);
  const format = opts.format === undefined ? TIMELINE_FORMAT : opts.format;
  return {
    match_id: Number(id),
    start_time: 0,
    duration_s: N,
    source: "replay",
    tier: "replay",
    build: opts.build ?? 6839,
    reanchored: 0,
    ...(format !== null ? { format } : {}),
    players: (["amber", "sapphire"] as const).flatMap((team) =>
      [0, 1, 2, 3, 4, 5].map((slot) => ({
        team,
        slot,
        hero_id: 1 + slot,
        name: named ? `${team === "amber" ? "A" : "S"}${slot}` : null,
        x: range(N, () => xAt(slot, shift)),
        y: range(N, () => yAt(team, shift)),
        health: range(N, () => 100),
        deaths: [],
        respawn: [],
        souls: [[0, 500]],
        ult: range(N, () => 0),
        seen: [],
        items: withItems ? [[50, 715_762_406, 0]] : [],
        abilities: [],
        casts: [],
        charges: [],
        effects: [],
        cc: [],
        height: [],
        recaps: [],
      })),
    ),
    objectives: [],
    mid_boss: [],
    rifts: [],
    powerups: [],
    events: [],
    waves: [{ lane: "lane4", t: range(N, () => 500), stale: [] }],
    troopers: { every_s: 1, amber: range(N, () => ""), sapphire: range(N, () => "") },
    ...opts.extra,
  };
}

export interface LoadMatchOptions {
  /** Shared set of inbox filenames already answered in this worker (needed when reloading the same match id). */
  answered?: Set<string>;
  /** Check if `id` is already loaded as `Full replay` before uploading a `.dem`. Default: false. */
  reuseLoaded?: boolean;
  /** Require `.pl-source summary` to contain `id` when checking `reuseLoaded` and after load. Default: false. */
  checkSummaryId?: boolean;
  /** Wait for `[data-testid=match-clock]` to be visible after load. Default: true. */
  waitClock?: boolean;
  /** Optional hook run after the upload job lands in `inbox` and before writing the outbox JSON. */
  beforeAnswer?: () => Promise<void>;
}

/**
 * Load a synthetic match as an editor does: enters Player if needed, loads `id`, uploads a minimal
 * valid-header `.dem`, waits for the server's inbox job, and writes the worker's JSON answer to
 * `outbox`.
 */
export async function loadSyntheticMatch(
  p: Page,
  queue: string,
  id: string,
  makeTimeline: () => unknown,
  opts: LoadMatchOptions = {},
): Promise<void> {
  const bar = p.getByTestId("player");
  if (!(await bar.count()) || (await bar.getAttribute("data-state")) !== "match") {
    await p.getByTestId("mode-player").first().click();
  }
  await revealControls(p, "match-id");
  await p.getByTestId("match-id").fill(id);
  await p.getByTestId("match-load").click();
  const tier = p.getByTestId("match-tier");
  let straight = false;
  if (opts.reuseLoaded) {
    straight = await expect
      .poll(
        async () => {
          const isFull = (await tier.textContent().catch(() => "")) === "Full replay";
          if (!isFull) return false;
          if (!opts.checkSummaryId) return true;
          return ((await p.locator(".pl-source summary").textContent()) ?? "").includes(id);
        },
        { timeout: 3000 },
      )
      .toBe(true)
      .then(
        () => true,
        () => false,
      );
  }
  if (!straight) {
    await p.getByTestId("match-file").setInputFiles({
      name: `${id}.dem`,
      mimeType: "application/octet-stream",
      buffer: Buffer.concat([Buffer.from("PBDEMS2\0", "binary"), Buffer.alloc(4096)]),
    });
    let job = "";
    await expect
      .poll(
        () =>
          (job =
            readdirSync(join(queue, "inbox")).find(
              (f) => f.startsWith(`${id}-`) && f.endsWith(".dem") && !(opts.answered?.has(f) ?? false),
            ) ?? ""),
      )
      .not.toBe("");
    opts.answered?.add(job);
    await opts.beforeAnswer?.();
    writeFileSync(join(queue, "outbox", job.replace(/\.dem$/, ".json")), JSON.stringify(makeTimeline()));
  }
  if (opts.checkSummaryId) await expect(p.locator(".pl-source summary")).toContainText(id);
  await expect(tier).toHaveText("Full replay");
  if (opts.waitClock ?? true) await expect(p.getByTestId("match-clock")).toBeVisible();
}

/** Scrub Player's timeline range input to `t` seconds (optionally waiting for the clock readout). */
export async function scrubTo(p: Page, t: number, waitClock = false): Promise<void> {
  await p.getByTestId("match-time").evaluate((el, sec) => {
    (el as HTMLInputElement).value = String(sec);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, t);
  if (waitClock) {
    const m = Math.floor(t / 60);
    const s = String(t % 60).padStart(2, "0");
    await expect(p.getByTestId("match-clock")).toContainText(`${m}:${s} /`);
  }
}
