// The Windows app's bridge (desktop/README.md): found only when the app's IPC is there; the
// app's replays folder as a ReplaySource; its parse uploaded as a timeline, falling back to the
// `.dem` when the server has no timeline route; and the download link, gated.
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api } from "../src/player/api";
import { DesktopError, type Invoke, bridge, desktopSource, isLocal } from "../src/player/desktop";
import { folderSource } from "../src/player/folder";
import { noticeFor } from "../src/player/notice";
import { matchCredit } from "../src/player/Player";
import type { Timeline } from "../src/match/timeline";

describe("bridge", () => {
  it("is the app's invoke, called on its own object", async () => {
    const internals = {
      tag: "app",
      invoke(this: { tag: string }, cmd: string, args?: Record<string, unknown>) {
        return Promise.resolve([this.tag, cmd, args]);
      },
    };
    const b = bridge({ __TAURI_INTERNALS__: internals });
    expect(b).toBeTypeOf("function");
    expect(await b!("replays_list", { a: 1 })).toEqual(["app", "replays_list", { a: 1 }]);
  });
  it("is nothing in a browser", () => {
    expect(bridge({})).toBeUndefined();
    expect(bridge({ __TAURI_INTERNALS__: {} })).toBeUndefined();
    expect(bridge({ __TAURI_INTERNALS__: { invoke: "no" } })).toBeUndefined();
    expect(bridge(undefined)).toBeUndefined();
    expect(bridge()).toBeUndefined();
  });
});

/** A stand-in for the app: answers per command, and records the calls. */
function app(answers: Record<string, (args?: Record<string, unknown>) => unknown>) {
  const calls: [string, Record<string, unknown> | undefined][] = [];
  const invoke: Invoke = async (cmd, args) => {
    calls.push([cmd, args]);
    const a = answers[cmd];
    if (!a) throw "unknown_command";
    return a(args);
  };
  return { invoke, calls };
}

describe("desktopSource", () => {
  it("asks the app for a card's preview by match id, and passes its reason on", async () => {
    const { invoke, calls } = app({ replay_preview: (a) => (a?.id === "7" ? { match_id: 7 } : Promise.reject("corrupt")) });
    const src = desktopSource(invoke);
    expect(await src.preview("7")).toEqual({ match_id: 7 });
    await expect(src.preview("8")).rejects.toEqual(new DesktopError("corrupt"));
    expect(calls).toEqual([["replay_preview", { id: "7" }], ["replay_preview", { id: "8" }]]);
  });

  it("changes the folder through the app's chooser, and says only whether one was chosen", async () => {
    let answer: unknown = "chosen";
    const { invoke, calls } = app({ replays_choose_folder: () => answer });
    const src = desktopSource(invoke);
    expect(await src.chooseFolder()).toBe("chosen");
    answer = "cancelled";
    expect(await src.chooseFolder()).toBe("cancelled");
    answer = "C:\\somewhere";
    expect(await src.chooseFolder()).toBe("cancelled");
    expect(calls).toEqual([["replays_choose_folder", undefined], ["replays_choose_folder", undefined], ["replays_choose_folder", undefined]]);
  });

  it("lists the app's replays newest first, dropping anything that isn't one", async () => {
    const { invoke } = app({
      replays_list: () => [
        { id: "100", lastModified: 1, size: 5 },
        { id: "300", lastModified: 3, size: 7, path: "C:\\never\\used" },
        { id: "../x", lastModified: 9, size: 1 },
        { id: "0123", lastModified: 9, size: 1 },
        { id: "200", lastModified: "soon", size: 1 },
        null,
      ],
    });
    const list = await desktopSource(invoke).list();
    expect(list).toEqual([
      { id: "300", lastModified: 3, size: 7 },
      { id: "100", lastModified: 1, size: 5 },
    ]);
  });
  it("throws the app's reason code", async () => {
    const { invoke } = app({ replays_list: () => Promise.reject("not_found"), replay_timeline: () => Promise.reject("brawl") });
    const s = desktopSource(invoke);
    await expect(s.list()).rejects.toMatchObject({ name: "DesktopError", code: "not_found" });
    await expect(s.timeline("5")).rejects.toMatchObject({ code: "brawl" });
    // Anything that isn't a plain code is just "failed" (nothing from the app is shown raw).
    const odd = desktopSource(app({ replays_list: () => Promise.reject(new Error("C:\\Users\\someone")) }).invoke);
    await expect(odd.list()).rejects.toMatchObject({ code: "failed" });
    const notList = desktopSource(app({ replays_list: () => ({}) }).invoke);
    await expect(notList.list()).rejects.toBeInstanceOf(DesktopError);
  });
  it("reads a replay and its timeline by match id only, as bytes", async () => {
    const { invoke, calls } = app({
      replay_read: () => new TextEncoder().encode("PBDEMS2\0").buffer,
      replay_timeline: () => new Uint8Array([0x1f, 0x8b, 8]),
    });
    const s = desktopSource(invoke);
    const f = await s.read("130816395");
    expect(f.name).toBe("130816395.dem");
    expect(new TextDecoder().decode(await f.arrayBuffer())).toBe("PBDEMS2\0");
    const t = await s.timeline("130816395");
    expect([...new Uint8Array(await t.arrayBuffer())]).toEqual([0x1f, 0x8b, 8]);
    expect(calls).toEqual([
      ["replay_read", { id: "130816395" }],
      ["replay_timeline", { id: "130816395" }],
    ]);
  });
  it("takes a number array too (an IPC that answers JSON)", async () => {
    const s = desktopSource(app({ replay_timeline: () => [1, 2, 3] }).invoke);
    expect([...new Uint8Array(await (await s.timeline("1")).arrayBuffer())]).toEqual([1, 2, 3]);
    const bad = desktopSource(app({ replay_timeline: () => "text" }).invoke);
    await expect(bad.timeline("1")).rejects.toMatchObject({ code: "failed" });
  });
  it("is a local source; the linked folder isn't", () => {
    expect(isLocal(desktopSource(app({}).invoke))).toBe(true);
    const dir = { kind: "directory" as const, name: "replays", values: async function* () {}, getFileHandle: () => Promise.reject(new Error()) };
    expect(isLocal(folderSource(dir))).toBe(false);
    expect(isLocal(undefined)).toBe(false);
  });
  it("passes parseId when given a signal, and invokes replay_cancel on abort (TD-41)", async () => {
    let settleParse: ((v: unknown) => void) | undefined;
    const { invoke, calls } = app({
      replay_timeline: () => new Promise((ok) => void (settleParse = ok)),
      replay_cancel: () => null,
    });
    const s = desktopSource(invoke);
    const ctl = new AbortController();
    const pending = s.timeline("129738985", { signal: ctl.signal });
    expect(calls).toHaveLength(1);
    const [cmd, args] = calls[0]!;
    expect(cmd).toBe("replay_timeline");
    expect(args?.id).toBe("129738985");
    expect(args?.parseId).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    ctl.abort();
    await expect(pending).rejects.toEqual(new DesktopError("cancelled"));
    expect(calls[1]).toEqual(["replay_cancel", { parseId: args?.parseId }]);
    // Late IPC resolution after abort is ignored cleanly.
    settleParse?.([1, 2, 3]);

    // Pre-aborted signal never starts a native parse.
    await expect(s.timeline("129738985", { signal: ctl.signal })).rejects.toEqual(new DesktopError("cancelled"));
    expect(calls).toHaveLength(2);
  });
});

describe("matchCredit", () => {
  const tl = (over: Partial<Timeline> = {}): Timeline => ({
    match_id: 129738985,
    start_time: 1,
    duration_s: 600,
    source: "replay",
    players: [],
    objectives: [],
    mid_boss: [],
    reanchored: 0,
    tier: "replay",
    ...over,
  });
  it("labels client-parsed timelines as parsed on your machine", () => {
    expect(matchCredit(tl({ source: "client" }), undefined)).toBe("Replay: parsed on your machine");
    expect(matchCredit(tl({ source: "replay" }), { state: "done", source: "upload", client: true })).toBe("Replay: parsed on your machine");
    expect(matchCredit(tl({ source: "replay" }), { state: "done", source: "upload" })).toBe("Replay: uploaded");
    expect(matchCredit(tl({ source: "replay" }), { state: "done", source: "cdn" })).toBe("Replay: Valve, via deadlock-api.com");
    const meta = tl({ source: "metadata" });
    delete meta.tier;
    expect(matchCredit(meta, undefined)).toBe("Match data: deadlock-api.com");
  });
});

describe("Api.uploadTimeline", () => {
  afterEach(() => vi.unstubAllGlobals());
  const answer = (status: number, body?: unknown) =>
    vi.fn(async () => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: body === undefined ? {} : { "content-type": "application/json" } }));

  it("posts the gzip to the board's timeline route with the board's token", async () => {
    const f = answer(200, { state: "done", source: "upload", client: true });
    vi.stubGlobal("fetch", f);
    const gz = new Blob([new Uint8Array([0x1f, 0x8b])]);
    expect(await new Api("b1", "tok").uploadTimeline("130816395", gz)).toBeUndefined();
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/boards/b1/replays/130816395/timeline");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({ authorization: "Bearer tok", "content-encoding": "gzip", "content-type": "application/json" });
    expect(init.body).toBe(gz);
  });
  it("is `missing` only for a 404 without an error body: a server without the route", async () => {
    vi.stubGlobal("fetch", answer(404));
    expect(await new Api("b", "t").uploadTimeline("1", new Blob())).toBe("missing");
    // The route's own 404 (the board is gone) is an error, not a reason to send the file.
    vi.stubGlobal("fetch", answer(404, { error: "no_board" }));
    expect(await new Api("b", "t").uploadTimeline("1", new Blob())).toBe("no_board");
  });
  it("gives the server's code, or offline", async () => {
    for (const [status, code] of [
      [422, "outdated_parser"],
      [422, "brawl"],
      [409, "in_progress"],
      [429, "rate_limited"],
      [403, "view_only"],
    ] as const) {
      vi.stubGlobal("fetch", answer(status, { error: code, message: "x" }));
      expect(await new Api("b", "t").uploadTimeline("1", new Blob())).toBe(code);
    }
    vi.stubGlobal("fetch", answer(500));
    expect(await new Api("b", "t").uploadTimeline("1", new Blob())).toBe("failed");
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("network"))));
    expect(await new Api("b", "t").uploadTimeline("1", new Blob())).toBe("offline");
  });
  it("is cancelled by its signal: the request is given it, and an abort is `aborted`", async () => {
    let given: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((_u: string, init: RequestInit) => {
        given = init.signal ?? undefined;
        return new Promise((_ok, fail) => given?.addEventListener("abort", () => fail(new DOMException("aborted", "AbortError"))));
      }),
    );
    const ctl = new AbortController();
    const sent = new Api("b", "t").uploadTimeline("1", new Blob(), ctl.signal);
    expect(given).toBe(ctl.signal);
    ctl.abort();
    expect(await sent).toBe("aborted");
  });
});

describe("the timeline route's refusals", () => {
  it("each says what to do, not just Failed", () => {
    for (const c of ["outdated_parser", "newer_parser", "wrong_match", "not_a_timeline", "file_gone"]) {
      expect(noticeFor(c, "upload")?.text, c).not.toBe("Failed. Try again.");
    }
    expect(noticeFor("outdated_parser", "upload")?.text).toMatch(/Update the mapcro app/);
  });
});
