// Unit tests for the browser-side WebAssembly replay parser fallback:
// `wasmWorker.ts` (real `mapcro_replay_wasm_bg.wasm` streamed in <=1 MiB slices + gzip/plain fallback),
// `wasmParse.ts` (lazy worker lifecycle, immediate abort + `finally` termination),
// `api.ts::uploadTimeline` (`content-encoding: gzip` toggle), and `host.ts::parseInBrowser`.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { createRoot } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  if (typeof globalThis.location === "undefined") {
    Object.defineProperty(globalThis, "location", { value: { href: "http://127.0.0.1/", origin: "http://127.0.0.1" }, configurable: true });
  }
  if (typeof globalThis.addEventListener === "undefined") {
    Object.defineProperty(globalThis, "addEventListener", { value: () => {}, configurable: true });
  }
});

import { Api } from "../src/player/api";
import { createPlayerHost } from "../src/player/host";
import { timelines } from "../src/player/timelineCache";
import { BrowserParseError, type WorkerLike, parseDemoInBrowser } from "../src/player/wasmParse";
import { type FileReaderSyncLike, type WorkerRequest, type WorkerResponse, compressTimeline, extractErrorCode, handleWorkerRequest } from "../src/player/wasmWorker";
import { minimal6v6DemoBytes, multiChunk6v6DemoBytes, oldMapDemoBytes } from "./support/minimalDemo";

const WASM_PATH = resolve(fileURLToPath(new URL("../src/wasm-replay/mapcro_replay_wasm_bg.wasm", import.meta.url)));
const wasmBytes = readFileSync(WASM_PATH);

const BOARD = "AAAAAAAAAAAAAAAAAAAAAA";
const ID = "130816395";
const OTHER_ID = "130816396";

class MemStorage {
  private m = new Map<string, string>();
  get length() {
    return this.m.size;
  }
  key = (i: number) => [...this.m.keys()][i] ?? null;
  getItem = (k: string) => this.m.get(k) ?? null;
  setItem = (k: string, v: string) => void this.m.set(k, v);
  removeItem = (k: string) => void this.m.delete(k);
  clear = () => this.m.clear();
}

describe("wasmWorker helpers and real WASM streaming", () => {
  it("extractErrorCode preserves notice reason codes and sanitizes arbitrary errors", () => {
    expect(extractErrorCode("old_map")).toBe("old_map");
    expect(extractErrorCode(new Error("brawl"))).toBe("brawl");
    expect(extractErrorCode({ code: "corrupt" })).toBe("corrupt");
    expect(extractErrorCode(new TypeError("Cannot read properties of null"))).toBe("parse_failed");
    expect(extractErrorCode("Unexpected Failure!")).toBe("parse_failed");
    expect(extractErrorCode(null)).toBe("parse_failed");
  });

  it("compressTimeline gzips with CompressionStream and falls back cleanly to plain JSON", async () => {
    const outer = new Uint8Array([99, ...new TextEncoder().encode('{"match_id":123,"ok":true}'), 88]);
    const sub = outer.subarray(1, outer.byteLength - 1);

    const gz = await compressTimeline(sub);
    expect(gz.gzip).toBe(true);
    expect(new TextDecoder().decode(gunzipSync(Buffer.from(gz.bytes)))).toBe('{"match_id":123,"ok":true}');

    const plain = await compressTimeline(sub, undefined);
    expect(plain.gzip).toBe(false);
    expect(new TextDecoder().decode(plain.bytes)).toBe('{"match_id":123,"ok":true}');

    const brokenCtor = function () {
      throw new Error("unsupported");
    } as unknown as typeof CompressionStream;
    const fallback = await compressTimeline(sub, brokenCtor);
    expect(fallback.gzip).toBe(false);
    expect(new TextDecoder().decode(fallback.bytes)).toBe('{"match_id":123,"ok":true}');

    // Mid-stream error where both `readable.read()` and `writable.write()/close()` reject:
    // must fall back cleanly to plain JSON with zero unhandled promise rejections.
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const midStreamFailCtor = function () {
        return {
          writable: {
            getWriter: () => ({
              write: () => Promise.reject(new Error("write stream aborted")),
              close: () => Promise.reject(new Error("close stream aborted")),
            }),
          },
          readable: {
            getReader: () => ({
              read: () => Promise.reject(new Error("read stream aborted")),
            }),
          },
        };
      } as unknown as typeof CompressionStream;
      const midFallback = await compressTimeline(sub, midStreamFailCtor);
      await new Promise((r) => setTimeout(r, 10));
      expect(midFallback.gzip).toBe(false);
      expect(new TextDecoder().decode(midFallback.bytes)).toBe('{"match_id":123,"ok":true}');
      expect(unhandled).toEqual([]);

      // Close-only error after `readable.read()` finishes (`done: true`): `await writeDone` still catches it.
      const closeFailCtor = function () {
        return {
          writable: {
            getWriter: () => ({
              write: () => Promise.resolve(),
              close: () => Promise.reject(new Error("close failed")),
            }),
          },
          readable: {
            getReader: () => ({
              read: () => Promise.resolve({ done: true, value: undefined }),
            }),
          },
        };
      } as unknown as typeof CompressionStream;
      const closeFallback = await compressTimeline(sub, closeFailCtor);
      await new Promise((r) => setTimeout(r, 10));
      expect(closeFallback.gzip).toBe(false);
      expect(new TextDecoder().decode(closeFallback.bytes)).toBe('{"match_id":123,"ok":true}');
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("streams slices <= 1 MiB through real WASM, emits monotonic progress, and gzips the timeline", async () => {
    const demo = multiChunk6v6DemoBytes(4, 600 * 1024); // ~2.4 MiB across 3 slices
    expect(demo.byteLength).toBeGreaterThan(2 * 1024 * 1024);
    const file = new File([demo], `${ID}.dem`);

    const sliceSizes: number[] = [];
    const messages: WorkerResponse[] = [];
    let transferred: Transferable[] | undefined;

    // Wrap `file.slice` so our synchronous Node test reader returns the exact sliced `ArrayBuffer`
    // while recording every `(start, end)` requested by `wasmWorker.ts`.
    const slices: Array<[number, number]> = [];
    const slicedBlobs = new WeakMap<Blob, Uint8Array>();
    const origSlice = file.slice.bind(file);
    file.slice = ((start = 0, end = file.size) => {
      slices.push([start, end]);
      const b = origSlice(start, end);
      slicedBlobs.set(b, demo.subarray(start, end));
      return b;
    }) as typeof file.slice;

    class SyncReader implements FileReaderSyncLike {
      readAsArrayBuffer(blob: Blob): ArrayBuffer {
        const view = slicedBlobs.get(blob);
        if (!view) throw new Error("read outside file.slice()");
        sliceSizes.push(view.byteLength);
        return view.slice().buffer;
      }
    }

    await handleWorkerRequest(
      { file, matchId: Number(ID) },
      {
        FileReaderSync: SyncReader,
        postMessage: (msg, transfer) => {
          messages.push(msg);
          if (transfer) transferred = transfer;
        },
      },
      { wasmInput: wasmBytes },
    );

    expect(sliceSizes.length).toBe(3);
    expect(sliceSizes.every((n) => n > 0 && n <= 1024 * 1024)).toBe(true);
    expect(slices[0]).toEqual([0, 1024 * 1024]);

    const done = messages.at(-1);
    expect(done?.kind).toBe("done");
    if (done?.kind !== "done") throw new Error("expected done");
    expect(done.gzip).toBe(true);
    expect(transferred).toEqual([done.bytes]);

    const pcts = messages.filter((m): m is { kind: "progress"; pct: number } => m.kind === "progress").map((m) => m.pct);
    expect(pcts[0]).toBe(0);
    expect(pcts.at(-1)).toBe(100);
    for (let i = 1; i < pcts.length; i++) {
      expect(pcts[i]!).toBeGreaterThan(pcts[i - 1]!);
    }

    const parsed = JSON.parse(gunzipSync(Buffer.from(done.bytes)).toString("utf8")) as {
      match_id: number;
      build: number;
      duration_s: number;
      tier: string;
      players: unknown[];
    };
    expect(parsed.match_id).toBe(Number(ID));
    expect(parsed.build).toBe(6839);
    expect(parsed.duration_s).toBe(2);
    expect(parsed.players).toHaveLength(2);
  });

  it("maps old_map, missing FileReaderSync, and mid-read FileReaderSync errors cleanly", async () => {
    const oldBytes = oldMapDemoBytes();
    const oldFile = new File([oldBytes], `${ID}.dem`);
    const blobMap = new WeakMap<Blob, Uint8Array>();
    const origSlice = oldFile.slice.bind(oldFile);
    oldFile.slice = ((start = 0, end = oldFile.size) => {
      const b = origSlice(start, end);
      blobMap.set(b, oldBytes.subarray(start, end));
      return b;
    }) as typeof oldFile.slice;

    const oldMsgs: WorkerResponse[] = [];
    await handleWorkerRequest(
      { file: oldFile, matchId: Number(ID) },
      {
        FileReaderSync: class {
          readAsArrayBuffer(blob: Blob): ArrayBuffer {
            return blobMap.get(blob)!.slice().buffer;
          }
        },
        postMessage: (m) => oldMsgs.push(m),
      },
      { wasmInput: wasmBytes },
    );
    expect(oldMsgs.at(-1)).toEqual({ kind: "error", code: "old_map" });

    const noReaderMsgs: WorkerResponse[] = [];
    await handleWorkerRequest(
      { file: oldFile, matchId: Number(ID) },
      { FileReaderSync: undefined, postMessage: (m) => noReaderMsgs.push(m) },
      { wasmInput: wasmBytes },
    );
    expect(noReaderMsgs).toEqual([{ kind: "error", code: "parse_failed" }]);

    const corruptMsgs: WorkerResponse[] = [];
    await handleWorkerRequest(
      { file: oldFile, matchId: Number(ID) },
      {
        FileReaderSync: class {
          readAsArrayBuffer(): ArrayBuffer {
            throw new DOMException("NotReadableError");
          }
        },
        postMessage: (m) => corruptMsgs.push(m),
      },
      { wasmInput: wasmBytes },
    );
    expect(corruptMsgs.at(-1)).toEqual({ kind: "error", code: "corrupt" });
  });
});

describe("parseDemoInBrowser worker lifecycle", () => {
  const file = new File([minimal6v6DemoBytes()], `${ID}.dem`);

  it("rejects bad match IDs and pre-aborted signals without spawning a worker", async () => {
    const createWorker = vi.fn();
    await expect(parseDemoInBrowser(file, "abc", { createWorker })).rejects.toEqual(new BrowserParseError("bad_id"));
    const ctl = new AbortController();
    ctl.abort();
    await expect(parseDemoInBrowser(file, ID, { signal: ctl.signal, createWorker })).rejects.toEqual(new BrowserParseError("aborted"));
    expect(createWorker).not.toHaveBeenCalled();
  });

  it("forwards progress, resolves blob + gzip, and always terminates the worker in finally", async () => {
    let terminated = 0;
    let posted: WorkerRequest | undefined;
    const pcts: number[] = [];
    const fakeWorker: WorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage(msg) {
        posted = msg;
        queueMicrotask(() => {
          fakeWorker.onmessage?.({ data: { kind: "progress", pct: 42 } } as MessageEvent<WorkerResponse>);
          const payload = new TextEncoder().encode('{"ok":true}').buffer;
          fakeWorker.onmessage?.({ data: { kind: "done", bytes: payload, gzip: false } } as MessageEvent<WorkerResponse>);
        });
      },
      terminate() {
        terminated += 1;
      },
    };

    const res = await parseDemoInBrowser(file, ID, {
      createWorker: () => fakeWorker,
      onProgress: (p) => pcts.push(p),
    });
    expect(posted).toEqual({ file, matchId: Number(ID) });
    expect(pcts).toEqual([42]);
    expect(res.gzip).toBe(false);
    expect(await res.blob.text()).toBe('{"ok":true}');
    expect(terminated).toBeGreaterThanOrEqual(1);
  });

  it("terminates the worker immediately on AbortSignal abort and on worker error", async () => {
    let terminated = 0;
    const ctl = new AbortController();
    const hangingWorker: WorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage() {},
      terminate() {
        terminated += 1;
      },
    };
    const running = parseDemoInBrowser(file, ID, { signal: ctl.signal, createWorker: () => hangingWorker });
    expect(terminated).toBe(0);
    ctl.abort();
    expect(terminated).toBe(1);
    await expect(running).rejects.toEqual(new BrowserParseError("aborted"));

    let errTerminated = 0;
    const errWorker: WorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage() {
        queueMicrotask(() => errWorker.onmessage?.({ data: { kind: "error", code: "brawl" } } as MessageEvent<WorkerResponse>));
      },
      terminate() {
        errTerminated += 1;
      },
    };
    await expect(parseDemoInBrowser(file, ID, { createWorker: () => errWorker })).rejects.toEqual(new BrowserParseError("brawl"));
    expect(errTerminated).toBe(1);

    // `worker.onmessageerror` settles as `parse_failed`, removes abort listener, and terminates worker.
    let msgErrTerminated = 0;
    const msgErrCtl = new AbortController();
    const removeSpy1 = vi.spyOn(msgErrCtl.signal, "removeEventListener");
    const msgErrWorker: WorkerLike = {
      onmessage: null,
      onmessageerror: null,
      onerror: null,
      postMessage() {
        queueMicrotask(() => msgErrWorker.onmessageerror?.({} as MessageEvent));
      },
      terminate() {
        msgErrTerminated += 1;
      },
    };
    await expect(parseDemoInBrowser(file, ID, { signal: msgErrCtl.signal, createWorker: () => msgErrWorker })).rejects.toEqual(
      new BrowserParseError("parse_failed"),
    );
    expect(removeSpy1).toHaveBeenCalledWith("abort", expect.any(Function));
    expect(msgErrTerminated).toBe(1);

    // Synchronous `worker.postMessage` throw settles as `parse_failed`, removes abort listener, and terminates worker.
    let postThrowTerminated = 0;
    const postThrowCtl = new AbortController();
    const removeSpy2 = vi.spyOn(postThrowCtl.signal, "removeEventListener");
    const postThrowWorker: WorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage() {
        throw new DOMException("Failed to clone File", "DataCloneError");
      },
      terminate() {
        postThrowTerminated += 1;
      },
    };
    await expect(parseDemoInBrowser(file, ID, { signal: postThrowCtl.signal, createWorker: () => postThrowWorker })).rejects.toEqual(
      new BrowserParseError("parse_failed"),
    );
    expect(removeSpy2).toHaveBeenCalledWith("abort", expect.any(Function));
    expect(postThrowTerminated).toBe(1);
  });
});

describe("Api.uploadTimeline and PlayerHost.parseInBrowser", () => {
  beforeEach(() => {
    timelines.clear();
    vi.stubGlobal("localStorage", new MemStorage());
    vi.stubGlobal("sessionStorage", new MemStorage());
    vi.stubGlobal("requestAnimationFrame", () => 0);
    vi.stubGlobal("cancelAnimationFrame", () => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("Api.uploadTimeline sets content-encoding: gzip only when gzip is true", async () => {
    const headersSeen: Array<Record<string, string>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        headersSeen.push((init?.headers ?? {}) as Record<string, string>);
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
      }),
    );
    const api = new Api(BOARD, "tok");
    expect(await api.uploadTimeline(ID, new Blob(["gz"]))).toBeUndefined();
    expect(await api.uploadTimeline(ID, new Blob(["plain"]), undefined, false)).toBeUndefined();
    expect(headersSeen[0]?.["content-encoding"]).toBe("gzip");
    expect(headersSeen[0]?.["content-type"]).toBe("application/json");
    expect(headersSeen[1]?.["content-encoding"]).toBeUndefined();
    expect(headersSeen[1]?.["content-type"]).toBe("application/json");
  });

  it("remembers localFile per match, releases a waiting upload before browser parse, and cancels cleanly", async () => {
    const calls: string[] = [];
    let replayReady = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const method = init?.method ?? "GET";
        calls.push(`${method} ${url}`);
        if (url.endsWith("/reserve") && method === "POST") {
          return new Response(JSON.stringify({ state: "waiting", ahead: 2 }), { status: 200, headers: { "content-type": "application/json" } });
        }
        if (url.endsWith("/reserve") && method === "DELETE") {
          return new Response(null, { status: 204 });
        }
        if (url.endsWith("/timeline") && method === "POST") {
          replayReady = true;
          return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
        }
        if (url.includes("/matches/")) {
          if (method === "PUT") return new Response(null, { status: 204 });
          const tier = replayReady ? "replay" : "summary";
          return new Response(JSON.stringify({ match_id: Number(url.split("/").pop()), duration_s: 120, tier, players: [], events: [] }), {
            status: 200,
            headers: { "content-type": "application/json", ...(replayReady ? { "x-mapcro-timeline": "client-v1" } : {}) },
          });
        }
        if (url.includes("/replays/")) {
          return new Response(JSON.stringify(replayReady ? { state: "done", source: "client" } : { state: "none" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response("{}", { status: 404 });
      }),
    );

    const parseStub = vi.fn<typeof parseDemoInBrowser>(async (_file, _id, opts) => {
      opts?.onProgress?.(55);
      if (opts?.signal?.aborted) throw new BrowserParseError("aborted");
      return { blob: new Blob(['{"ok":true}']), gzip: true };
    });

    const { h, end } = createRoot((dispose) => ({
      h: createPlayerHost(BOARD, "tok", undefined, undefined, parseStub),
      end: dispose,
    }));
    try {
      await h.open(ID, { attach: false });
      expect(h.hasLocalFile()).toBe(false);

      // Start an upload that lands in the waiting queue.
      const dem = new File([minimal6v6DemoBytes()], `${ID}.dem`);
      await h.take(dem);
      await vi.waitFor(() => expect(h.job()?.state).toBe("waiting"));
      expect(h.hasLocalFile()).toBe(true);

      // Switch to browser parse while waiting: releases reservation first, runs parse, posts timeline, upgrades tier, clears localFile.
      await h.parseInBrowser();
      const releaseIdx = calls.findIndex((c) => c.startsWith("DELETE ") && c.endsWith("/reserve"));
      const postTimelineIdx = calls.findIndex((c) => c.startsWith("POST ") && c.endsWith("/timeline"));
      expect(releaseIdx).toBeGreaterThanOrEqual(0);
      expect(postTimelineIdx).toBeGreaterThan(releaseIdx);
      expect(h.tl()?.tier).toBe("replay");
      expect(h.hasLocalFile()).toBe(false);
      expect(h.problem()).toBeUndefined();
      expect(h.browserParsePct()).toBeUndefined();

      // Switching to another match clears `hasLocalFile()` for the new match.
      replayReady = false;
      await h.open(OTHER_ID, { attach: false });
      expect(h.hasLocalFile()).toBe(false);

      // Mid-parse cancel aborts the runner's signal, clears `localFile`, and leaves no problem.
      let seenSignal: AbortSignal | undefined;
      let releaseHang!: () => void;
      parseStub.mockImplementationOnce(
        (_f, _id, opts) =>
          new Promise((_resolve, reject) => {
            seenSignal = opts?.signal;
            opts?.onProgress?.(25);
            releaseHang = () => reject(new BrowserParseError("aborted"));
            opts?.signal?.addEventListener("abort", () => releaseHang(), { once: true });
          }),
      );
      const otherDem = new File([minimal6v6DemoBytes()], `${OTHER_ID}.dem`);
      const inflightParse = h.parseInBrowser(otherDem);
      await vi.waitFor(() => expect(h.browserParsePct()).toBe(25));
      expect(h.hasLocalFile()).toBe(true);
      expect(h.job()?.state).toBe("parsing");
      h.cancelUpload();
      expect(h.hasLocalFile()).toBe(false);
      await inflightParse;
      expect(seenSignal?.aborted).toBe(true);
      expect(h.hasLocalFile()).toBe(false);
      expect(h.browserParsePct()).toBeUndefined();
      expect(h.job()?.state).not.toBe("parsing");
      expect(h.problem()).toBeUndefined();
    } finally {
      end();
    }
    expect(h.hasLocalFile()).toBe(false);
  });

  it("guards double-clicks, releases ready-race turns, recovers from looksLikeDemo failures without wedging, and guards attach on match switch", async () => {
    const calls: string[] = [];
    let reserveMode: "waiting" | "ready-race" = "ready-race";
    let releaseReserveGate: (() => void) | undefined;
    let replayReady = false;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const method = init?.method ?? "GET";
        calls.push(`${method} ${url}`);
        if (url.endsWith("/reserve") && method === "POST") {
          if (reserveMode === "ready-race") {
            await new Promise<void>((r) => {
              releaseReserveGate = r;
            });
            return new Response(JSON.stringify({ state: "ready", source: "upload" }), { status: 200, headers: { "content-type": "application/json" } });
          }
          return new Response(JSON.stringify({ state: "waiting", ahead: 1 }), { status: 200, headers: { "content-type": "application/json" } });
        }
        if (url.endsWith("/reserve") && method === "DELETE") {
          return new Response(null, { status: 204 });
        }
        if (url.endsWith("/timeline") && method === "POST") {
          replayReady = true;
          return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
        }
        if (url.includes("/matches/")) {
          if (method === "PUT") return new Response(null, { status: 204 });
          const tier = replayReady ? "replay" : "summary";
          return new Response(JSON.stringify({ match_id: Number(url.split("/").pop()), duration_s: 120, tier, players: [], events: [] }), {
            status: 200,
            headers: { "content-type": "application/json", ...(replayReady ? { "x-mapcro-timeline": "client-v2" } : {}) },
          });
        }
        if (url.includes("/replays/")) {
          return new Response(JSON.stringify(replayReady ? { state: "done", source: "client" } : { state: "none" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response("{}", { status: 404 });
      }),
    );

    const parseStub = vi.fn<typeof parseDemoInBrowser>(async () => ({ blob: new Blob(['{"ok":true}']), gzip: true }));
    const { h, end } = createRoot((dispose) => ({
      h: createPlayerHost(BOARD, "tok", undefined, undefined, parseStub),
      end: dispose,
    }));

    try {
      await h.open(ID, { attach: false });

      // 1. Start `upload(..., { attach: true, opened })` whose `POST .../reserve` resolves `"ready"`
      // right as `parseInBrowser()` supersedes it; also fire a second `parseInBrowser()` click synchronously.
      let openedCount = 0;
      const dem = new File([minimal6v6DemoBytes()], `${ID}.dem`);
      const uploadDone = h.upload(dem, { attach: true, opened: () => (openedCount += 1) });
      await vi.waitFor(() => expect(releaseReserveGate).toBeTypeOf("function"));
      expect(h.job()?.state).toBe("waiting");

      // Double-click `parseInBrowser()` before `releaseReserveGate` resolves: synchronous `inflight` claim
      // must block the second call and preserve `inherited.attach` / `opened`.
      const p1 = h.parseInBrowser();
      const p2 = h.parseInBrowser();
      releaseReserveGate!();
      await Promise.all([uploadDone, p1, p2]);

      expect(parseStub).toHaveBeenCalledTimes(1);
      expect(calls.filter((c) => c === `DELETE /api/boards/${BOARD}/replays/${ID}/reserve`)).toHaveLength(1);
      expect(calls.some((c) => c.endsWith("/upload"))).toBe(false);
      expect(openedCount).toBe(1);
      expect(h.matches()).toContain(Number(ID));
      expect(h.sent()).toBeUndefined();

      // 2. Superseding a waiting upload with an unreadable `File` (`looksLikeDemo` throws -> `file_gone`)
      // and a bad-magic `File` (`not_a_replay`) must NOT leave `job()` wedged at `"waiting"` or `"parsing"`.
      replayReady = false;
      reserveMode = "waiting";
      await h.open(OTHER_ID, { attach: false });
      const validOther = new File([minimal6v6DemoBytes()], `${OTHER_ID}.dem`);
      await h.take(validOther);
      await vi.waitFor(() => expect(h.job()?.state).toBe("waiting"));

      const unreadableFile = new File([minimal6v6DemoBytes()], `${OTHER_ID}.dem`);
      unreadableFile.slice = () =>
        ({
          arrayBuffer: () => Promise.reject(new DOMException("The requested file could not be read", "NotReadableError")),
        }) as Blob;
      await h.parseInBrowser(unreadableFile);
      expect(h.job()?.state).toBe("none");
      expect(h.problem()).toEqual({ code: "file_gone", step: "upload" });
      expect(h.hasLocalFile()).toBe(false);

      const badMagicFile = new File([new TextEncoder().encode("NOT_A_DEM_FILE")], `${OTHER_ID}.dem`);
      await h.parseInBrowser(badMagicFile);
      expect(h.job()?.state).toBe("none");
      expect(h.problem()).toEqual({ code: "not_a_replay", step: "upload" });
      expect(h.hasLocalFile()).toBe(false);

      // 3. Switching matches while `api.attach` is in flight must not invoke `inherited.opened` or mutate `matches` for the old match.
      const THIRD_ID = "130816397";
      await h.open(THIRD_ID, { attach: false });
      let thirdOpened = 0;
      let releaseAttach!: () => void;
      const origFetch = globalThis.fetch;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          if (url.endsWith(`/matches/${THIRD_ID}`) && init?.method === "PUT") {
            await new Promise<void>((r) => {
              releaseAttach = r;
            });
            return new Response(null, { status: 204 });
          }
          return origFetch(input, init);
        }),
      );
      const thirdDem = new File([minimal6v6DemoBytes()], `${THIRD_ID}.dem`);
      void h.upload(thirdDem, { attach: true, opened: () => (thirdOpened += 1) });
      await vi.waitFor(() => expect(h.job()?.state).toBe("waiting"));
      const thirdParse = h.parseInBrowser();
      await vi.waitFor(() => expect(releaseAttach).toBeTypeOf("function"));
      await h.open(OTHER_ID, { attach: false });
      releaseAttach();
      await thirdParse;
      expect(thirdOpened).toBe(0);
      expect(h.matches()).not.toContain(Number(THIRD_ID));
    } finally {
      end();
    }
  });
});
