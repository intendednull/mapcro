// Shared match-open pipeline (TD-113): pins validation, lookup refusals, board creation/reuse,
// handoff vs attach, and cancellation parity between Landing (`openMatch`) and AddGame (`loadGame`).

import { describe, expect, it, vi } from "vitest";
vi.hoisted(() => {
  // src/core/nav.ts reads location.href and calls addEventListener("popstate", ...) at import time.
  if (typeof globalThis.location === "undefined") {
    Object.defineProperty(globalThis, "location", { value: { href: "http://127.0.0.1/", origin: "http://127.0.0.1" }, configurable: true });
  }
  if (typeof globalThis.addEventListener === "undefined") {
    Object.defineProperty(globalThis, "addEventListener", { value: () => {}, configurable: true });
  }
});
import { type OpenMatchDeps, openMatchBoard, validateMatchInput } from "../src/match/openMatch";
import { loadGame } from "../src/session/AddGame";
import { NOT_DEM } from "../src/player/ReplayHelp";
import { noticeFor } from "../src/player/notice";

const dem = (name: string) => new File([new Uint8Array([1, 2, 3])], name, { lastModified: 0 });

function fakeDeps(over: Partial<OpenMatchDeps> = {}) {
  const remembered: unknown[] = [];
  const marked: Array<[string, string]> = [];
  const handedOff: unknown[] = [];
  let created = 0;
  const deps: OpenMatchDeps = {
    looksLikeDemo: vi.fn(async () => true),
    lookup: vi.fn(async () => undefined),
    createBoard: vi.fn(async () => ({ board: `B${++created}`.padEnd(22, "0"), owner_token: `T${created}`.padEnd(43, "0") })),
    attachMatch: vi.fn(async () => true),
    rememberBoard: vi.fn((b) => void remembered.push(b)),
    markOpened: vi.fn((b, id) => void marked.push([b, id])),
    handOff: vi.fn((h) => void handedOff.push(h)),
    ...over,
  };
  return { deps, remembered, marked, handedOff };
}

describe("validateMatchInput + openMatchBoard parity (TD-113)", () => {
  it("validates extension, id/filename match, and numeric id shape identically", () => {
    expect(validateMatchInput({ id: "", file: dem("notes.txt") })).toEqual({ error: NOT_DEM });
    expect(validateMatchInput({ id: "52009", file: dem("52010.dem") })).toEqual({ error: "That file is match 52010, not 52009" });
    expect(validateMatchInput({ id: "00052010", file: dem("52010.dem") })).toEqual({ id: "52010", file: dem("52010.dem") });
    expect(validateMatchInput({ id: "12x" })).toEqual({ error: "Invalid id" });
    expect(validateMatchInput({ id: "0" })).toEqual({ error: "Invalid id" });
    expect(validateMatchInput({ id: " 0052001 " })).toEqual({ id: "52001", file: undefined });
    // A picked desktop replay uses its own id and ignores typed id / file.
    const picked = { id: "52011", timeline: async () => new Blob(), file: async () => dem("52011.dem") };
    expect(validateMatchInput({ id: "999", file: dem("bad.txt"), picked })).toEqual({ id: "52011", file: undefined });
  });

  it("refuses fake .dem files and non-standard game modes before creating a board", async () => {
    const f1 = fakeDeps({ looksLikeDemo: vi.fn(async () => false) });
    expect(await openMatchBoard({ id: "", file: dem("52001.dem") }, f1.deps)).toEqual({
      kind: "error",
      error: noticeFor("not_a_replay", "upload")!.text,
    });
    expect(f1.deps.createBoard).not.toHaveBeenCalled();

    // Non-standard mode (Street Brawl) is refused even when a replay file is provided.
    const f2 = fakeDeps({ lookup: vi.fn(async () => "brawl") });
    expect(await openMatchBoard({ id: "52001", file: dem("52001.dem") }, f2.deps)).toEqual({
      kind: "error",
      error: noticeFor("brawl", "load")!.text,
    });
    expect(f2.deps.createBoard).not.toHaveBeenCalled();
  });

  it("returns the shared Notice when metadata lookup fails without a replay, while a replay proceeds", async () => {
    const f1 = fakeDeps({ lookup: vi.fn(async () => "not_found") });
    const res = await openMatchBoard({ id: "52009" }, f1.deps);
    expect(res).toEqual({ kind: "notice", notice: noticeFor("not_found", "load") });
    expect(f1.deps.createBoard).not.toHaveBeenCalled();

    // With a replay file, lookup `not_found` does not block opening: replay stands alone.
    const f2 = fakeDeps({ lookup: vi.fn(async () => "not_found") });
    const withFile = await openMatchBoard({ id: "", file: dem("52009.dem"), rememberOnHandoff: false }, f2.deps);
    expect(withFile).toMatchObject({ kind: "opened", id: "52009", title: "Match 52009", handoff: true });
    expect(f2.handedOff).toHaveLength(1);
    expect(f2.remembered).toEqual([]); // Landing defers remember until opened
    expect(f2.marked).toEqual([]);
  });

  it("supports AddGame immediate remember on handoff and Landing board reuse on attach retry", async () => {
    // AddGame mode: remembers immediately on handoff.
    const add = fakeDeps();
    const aRes = await openMatchBoard({ id: "", file: dem("52012.dem"), rememberOnHandoff: true }, add.deps);
    expect(aRes).toMatchObject({ kind: "opened", id: "52012", handoff: true });
    expect(add.remembered).toHaveLength(1);

    // Landing mode: creates board, attach fails, caller caches `made` and retries without creating a second board.
    let made: { board: string; token: string; id: string } | undefined;
    let attachAttempt = 0;
    const land = fakeDeps({
      attachMatch: vi.fn(async () => ++attachAttempt > 1),
    });
    const first = await openMatchBoard(
      { id: "52015", reuse: made, onMade: (m) => (made = m), fallbackError: "Failed. Try again." },
      land.deps,
    );
    expect(first).toEqual({ kind: "error", error: "Failed. Try again." });
    expect(made).toBeDefined();
    expect(land.deps.createBoard).toHaveBeenCalledTimes(1);

    const retry = await openMatchBoard(
      { id: "52015", reuse: made, onMade: (m) => (made = m), fallbackError: "Failed. Try again." },
      land.deps,
    );
    expect(retry).toEqual({ kind: "opened", board: made!.board, token: made!.token, title: "Match 52015", id: "52015", handoff: false });
    expect(land.deps.createBoard).toHaveBeenCalledTimes(1); // reused!
    expect(land.remembered).toHaveLength(1);
    expect(land.marked).toEqual([[made!.board, "52015"]]);
  });

  it("returns cancelled if caller leaves while an async step is in flight", async () => {
    let left = false;
    const f = fakeDeps({
      lookup: vi.fn(async () => {
        left = true;
        return undefined;
      }),
    });
    expect(await openMatchBoard({ id: "52020", cancelled: () => left }, f.deps)).toEqual({ kind: "cancelled" });
    expect(f.deps.createBoard).not.toHaveBeenCalled();
  });

  it("AddGame loadGame threads cancelled so closing AddMenu aborts before creating or remembering a board (TD-113, m3)", async () => {
    let gone = false;
    const f = fakeDeps({
      lookup: vi.fn(async () => {
        gone = true;
        return undefined;
      }),
    });
    expect(await loadGame({ id: "52021", cancelled: () => gone }, f.deps)).toEqual({ cancelled: true });
    expect(f.deps.createBoard).not.toHaveBeenCalled();
    expect(f.remembered).toEqual([]);
    expect(f.handedOff).toEqual([]);
  });
});
