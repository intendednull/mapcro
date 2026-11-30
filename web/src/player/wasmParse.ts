// Lazy Web Worker launcher for browser-side `.dem` replay parsing.
// Spawns a fresh module Worker on demand and terminates it in `finally` (and immediately on
// `AbortSignal` abort) so the ~25–30 MiB WASM linear memory is reclaimed right after each parse.

import type { WorkerRequest, WorkerResponse } from "./wasmWorker";

export interface BrowserParseResult {
  blob: Blob;
  gzip: boolean;
}

export class BrowserParseError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "BrowserParseError";
  }
}

export interface WorkerLike {
  onmessage: ((ev: MessageEvent<WorkerResponse>) => void) | null;
  onmessageerror?: ((ev: MessageEvent) => void) | null | undefined;
  onerror: ((ev: ErrorEvent) => void) | null;
  postMessage(message: WorkerRequest): void;
  terminate(): void;
}

export interface BrowserParseOptions {
  signal?: AbortSignal | undefined;
  onProgress?: ((pct: number) => void) | undefined;
  createWorker?: (() => WorkerLike) | undefined;
}

export function parseDemoInBrowser(
  file: File,
  matchId: string,
  opts: BrowserParseOptions = {},
): Promise<BrowserParseResult> {
  if (opts.signal?.aborted) {
    return Promise.reject(new BrowserParseError("aborted"));
  }
  const id = Number(matchId);
  if (!Number.isSafeInteger(id) || id <= 0) {
    return Promise.reject(new BrowserParseError("bad_id"));
  }
  let worker: WorkerLike;
  try {
    worker = opts.createWorker
      ? opts.createWorker()
      : (new Worker(new URL("./wasmWorker.ts", import.meta.url), { type: "module" }) as WorkerLike);
  } catch {
    return Promise.reject(new BrowserParseError("parse_failed"));
  }

  return new Promise<BrowserParseResult>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      opts.signal?.removeEventListener("abort", onAbort);
      fn();
    };
    const onAbort = () => {
      worker.terminate();
      finish(() => reject(new BrowserParseError("aborted")));
    };
    if (opts.signal?.aborted) {
      onAbort();
      return;
    }
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
      const msg = ev.data;
      if (!msg) return;
      if (msg.kind === "progress") {
        opts.onProgress?.(msg.pct);
      } else if (msg.kind === "done") {
        finish(() => resolve({ blob: new Blob([msg.bytes], { type: "application/json" }), gzip: msg.gzip }));
      } else if (msg.kind === "error") {
        finish(() => reject(new BrowserParseError(msg.code || "parse_failed")));
      }
    };
    worker.onmessageerror = () => {
      finish(() => reject(new BrowserParseError("parse_failed")));
    };
    worker.onerror = () => {
      finish(() => reject(new BrowserParseError("parse_failed")));
    };
    try {
      worker.postMessage({ file, matchId: id });
    } catch {
      finish(() => reject(new BrowserParseError("parse_failed")));
    }
  }).finally(() => {
    worker.terminate();
  });
}
