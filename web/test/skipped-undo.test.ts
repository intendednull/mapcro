// Skipped undo/redo notification (TD-160): BoardSession fires `onStepSkipped` when a popped undo
// or redo step produces zero applied changes — both when `decideStep` drops every op (TD-145) and
// when every op in the popped step is a `SetIf` no-op — and stays silent for normal or empty steps.

import type { ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { Api } from "../src/core/api";
import { MemoryPersist } from "../src/core/persist";
import { BoardSession, type SocketLike } from "../src/core/session";
import type { More } from "../src/gen/More";
import type { Op } from "../src/gen/Op";
import type { PlayerState } from "../src/gen/PlayerState";
import { captureBuild, captureScene, heroBuildAt } from "../src/mapstate/build";
import { pickHeroOps } from "../src/mapstate/edit";
import { slotKey } from "../src/match/save";
import { initSync, newRecordId } from "../src/wasm/mapcro_wasm.js";
import { startServer } from "./support/server";
import { replay } from "./support/synthetic-match";

const ROOT = resolve(__dirname, "../..");
const ORIGIN = "http://localhost:5173";
initSync({ module: readFileSync(join(ROOT, "web/src/wasm/mapcro_wasm_bg.wasm")) });

const DATA = mkdtempSync(join(tmpdir(), "mapcro-skipped-undo-"));
const env = { ...process.env, DATA_DIR: DATA, PUBLIC_ORIGIN: ORIGIN, RUST_LOG: "error" };
const BIN = join(ROOT, "target/debug/mapcro-server");
let server: ChildProcess;
let port = 0;

beforeAll(async () => {
  const started = await startServer({ bin: BIN, env });
  server = started.child;
  port = started.port;
});
afterAll(() => server.kill("SIGKILL"));

const until = async (pred: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!pred() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  return pred();
};
const openSocket = (url: string) => new WebSocket(url, { origin: ORIGIN }) as unknown as SocketLike;
const settled = (...ss: BoardSession[]) => until(() => ss.every((s) => s.status.kind === "saved"));
const held = (s: BoardSession) => JSON.stringify([...s.records].sort(([x], [y]) => (x < y ? -1 : 1)));

async function pair(title = "Before") {
  const api = new Api(`http://127.0.0.1:${port}`);
  const { board, owner_token } = await api.createBoard(title);
  const skippedA: Array<"undo" | "redo"> = [];
  const skippedB: Array<"undo" | "redo"> = [];
  const persistA = new MemoryPersist();
  const persistB = new MemoryPersist();
  const open = async (out: Array<"undo" | "redo">, persist: MemoryPersist) => {
    const s = new BoardSession({
      wsUrl: `ws://127.0.0.1:${port}/ws`,
      board,
      token: owner_token,
      persist,
      openSocket,
      onStepSkipped: (which) => out.push(which),
    });
    await s.start();
    expect(await until(() => s.connection.kind === "live")).toBe(true);
    return s;
  };
  const [a, b] = [await open(skippedA, persistA), await open(skippedB, persistB)];
  const sync = async () => {
    expect(await settled(a, b)).toBe(true);
    expect(await until(() => held(a) === held(b))).toBe(true);
  };
  const metaId = [...a.records].find(([, e]) => "BoardMeta" in e.record)![0];
  return { api, board, owner_token, persistA, a, b, skippedA, skippedB, sync, metaId };
}

describe("BoardSession.onStepSkipped (TD-160)", () => {
  it("fires on a SetIf no-op undo and stays silent on normal or empty undo/redo", async () => {
    const { a, b, skippedA, sync, metaId } = await pair("Before");

    // Empty stack: refused, not skipped.
    a.undo();
    a.redo();
    expect(skippedA).toEqual([]);

    // Normal undo/redo: applies real change, never fires onStepSkipped.
    expect(a.edit([{ Set: { id: metaId, value: { Title: "Mine" } } }])).toBe(true);
    await sync();
    a.undo();
    await sync();
    a.redo();
    await sync();
    expect(skippedA).toEqual([]);

    // Another editor overwrites the title, making A's undo SetIf a no-op.
    expect(b.edit([{ Set: { id: metaId, value: { Title: "Theirs" } } }])).toBe(true);
    await sync();
    a.undo();
    await sync();
    expect(skippedA).toEqual(["undo"]);
    expect((a.records.get(metaId)!.record as { BoardMeta: { title: string } }).BoardMeta.title).toBe("Theirs");

    a.stop();
    b.stop();
  });

  it("fires on a SetIf no-op redo when another editor overwrote the restored value", async () => {
    const { a, b, skippedA, sync, metaId } = await pair("Before");

    expect(a.edit([{ Set: { id: metaId, value: { Title: "Draft" } } }])).toBe(true);
    await sync();
    a.undo();
    await sync();
    expect(skippedA).toEqual([]);

    expect(b.edit([{ Set: { id: metaId, value: { Title: "Elsewhere" } } }])).toBe(true);
    await sync();
    a.redo();
    await sync();
    expect(skippedA).toEqual(["redo"]);
    expect((a.records.get(metaId)!.record as { BoardMeta: { title: string } }).BoardMeta.title).toBe("Elsewhere");

    a.stop();
    b.stop();
  });

  it("fires when decideStep drops every op of a hero-record undo (TD-145)", async () => {
    const { a, b, skippedA, sync } = await pair("Heroes");
    const tl = replay();
    const scene = [...a.records].find(([, e]) => "Scene" in e.record)![0];
    const heroes = [...a.records]
      .filter(([, e]) => !e.deleted && "PlayerState" in e.record && e.record.PlayerState.scene === scene)
      .map(([id]) => id);
    const id = heroes[0]!;
    const heroOf = (s: BoardSession) => (s.records.get(id)!.record as { PlayerState: PlayerState }).PlayerState;
    const slotRec = (a.records.get(heroOf(a).slot)!.record as { RosterSlot: { team: "Amber" | "Sapphire"; slot: number } }).RosterSlot;
    const matchPlayer = tl.players.find((p) => slotKey(p.team, p.slot) === slotKey(slotRec.team === "Amber" ? "amber" : "sapphire", slotRec.slot))!;
    const build = captureBuild(heroBuildAt(tl, matchPlayer, 4)) as More;
    const sceneStateId = newRecordId();

    expect(
      b.edit([
        { Create: { id: sceneStateId, record: { SceneState: { scene, more: captureScene(tl, { builds: true, heroes: true }) } } } },
        ...Object.entries(build).map(([key, value]): Op => ({ Set: { id, value: { More: { key, value } } } })),
      ]),
    ).toBe(true);
    await sync();

    // A picks hero 77, B picks hero 78; A's undo no longer fits and decideStep drops every op.
    expect(a.edit(pickHeroOps(true, heroOf(a).slot, { id, more: heroOf(a).more }, 77))).toBe(true);
    await sync();
    expect(b.edit(pickHeroOps(true, heroOf(b).slot, { id, more: heroOf(b).more }, 78))).toBe(true);
    await sync();

    a.undo();
    await sync();
    expect(skippedA).toEqual(["undo"]);
    expect(heroOf(a).more?.hero).toBe(78);

    a.stop();
    b.stop();
  });

  it("persists a popped offline SetIf no-op step across reload (TD-160)", async () => {
    const { board, owner_token, persistA, a, b, skippedA, sync, metaId } = await pair("Before");

    expect(a.edit([{ Set: { id: metaId, value: { Title: "Mine" } } }])).toBe(true);
    await sync();
    expect(b.edit([{ Set: { id: metaId, value: { Title: "Theirs" } } }])).toBe(true);
    await sync();

    // Disconnect A so undo runs offline with u.frames.length === 0, then verify saveState() persists it.
    a.stop();
    expect(a.canUndo).toBe(true);
    a.undo();
    expect(skippedA).toEqual(["undo"]);
    expect(a.canUndo).toBe(false);
    await a.end();

    const skippedReload: Array<"undo" | "redo"> = [];
    const reloaded = new BoardSession({
      wsUrl: `ws://127.0.0.1:${port}/ws`,
      board,
      token: owner_token,
      persist: persistA,
      openSocket,
      onStepSkipped: (which) => skippedReload.push(which),
    });
    await reloaded.start();
    expect(await until(() => reloaded.connection.kind === "live")).toBe(true);
    expect(reloaded.canUndo).toBe(false);
    expect((reloaded.records.get(metaId)!.record as { BoardMeta: { title: string } }).BoardMeta.title).toBe("Theirs");
    reloaded.undo();
    expect(skippedReload).toEqual([]);

    reloaded.stop();
    b.stop();
  });

  it("stays silent on read-only links and locally refused undo/redo steps", async () => {
    const { api, board, owner_token, persistA, a, b, sync, metaId } = await pair("ReadOnly");
    const { token: viewToken } = await api.mintLink(board, owner_token, "view", "viewers");

    // Put a real undo step into persistA via owner A, then close A cleanly.
    expect(a.edit([{ Set: { id: metaId, value: { Title: "Edited" } } }])).toBe(true);
    await sync();
    expect(a.canUndo).toBe(true);
    await a.end();

    // Open the same stored replica through a read-only link: nextUndo() is non-null, but undo() is refused.
    const skippedView: Array<"undo" | "redo"> = [];
    const viewer = new BoardSession({
      wsUrl: `ws://127.0.0.1:${port}/ws`,
      board,
      token: viewToken,
      persist: persistA,
      openSocket,
      onStepSkipped: (which) => skippedView.push(which),
    });
    await viewer.start();
    expect(await until(() => viewer.connection.kind === "live")).toBe(true);
    viewer.undo();
    viewer.redo();
    expect(skippedView).toEqual([]);
    expect((viewer.records.get(metaId)!.record as { BoardMeta: { title: string } }).BoardMeta.title).toBe("Edited");

    viewer.stop();
    b.stop();
  });
});
