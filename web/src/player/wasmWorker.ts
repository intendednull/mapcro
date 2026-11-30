// Dedicated Web Worker for browser-side `.dem` replay parsing (`crates/replay-wasm`).
// Streams 1 MiB slices via `FileReaderSync`, runs `parse_demo`, and compresses the resulting
// timeline JSON with `CompressionStream("gzip")` when available.

import init, { type InitInput, parse_demo } from "../wasm-replay/mapcro_replay_wasm.js";

export type WorkerRequest = {
  file: File;
  matchId: number;
};

export type WorkerResponse =
  | { kind: "progress"; pct: number }
  | { kind: "done"; bytes: ArrayBuffer; gzip: boolean }
  | { kind: "error"; code: string };

export interface FileReaderSyncLike {
  readAsArrayBuffer(blob: Blob): ArrayBuffer;
}

export interface WorkerScopeLike {
  onmessage: ((ev: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void;
  FileReaderSync?: (new () => FileReaderSyncLike) | undefined;
}

const CHUNK_BYTES = 1024 * 1024;
const CODE_RE = /^[a-z_]{1,32}$/;

function standaloneBuffer(raw: Uint8Array): ArrayBuffer {
  if (raw.byteOffset === 0 && raw.byteLength === raw.buffer.byteLength && raw.buffer instanceof ArrayBuffer) {
    return raw.buffer;
  }
  return raw.slice().buffer;
}

export function extractErrorCode(err: unknown): string {
  if (typeof err === "string" && CODE_RE.test(err)) return err;
  if (err instanceof Error && CODE_RE.test(err.message)) return err.message;
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code === "string" && CODE_RE.test(code)) return code;
  return "parse_failed";
}

/** Compress `raw` JSON bytes with `CompressionStream("gzip")` when supported, else plain JSON. */
export async function compressTimeline(
  raw: Uint8Array,
  ...ctorArg: [typeof CompressionStream | undefined] | []
): Promise<{ bytes: ArrayBuffer; gzip: boolean }> {
  const CompressionCtor = ctorArg.length > 0 ? ctorArg[0] : globalThis.CompressionStream;
  if (typeof CompressionCtor !== "function") {
    return { bytes: standaloneBuffer(raw), gzip: false };
  }
  try {
    const cs = new CompressionCtor("gzip");
    const writer = cs.writable.getWriter();
    // Copy into an ArrayBuffer-backed view so BufferSource typing is strict across TS libs.
    const view = new Uint8Array(standaloneBuffer(raw));
    const writeDone = writer.write(view).then(() => writer.close());
    // Prevent an unhandled rejection if the stream errors while `reader.read()` is awaiting.
    writeDone.catch(() => {});
    const reader = cs.readable.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
    await writeDone;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.byteLength;
    }
    return { bytes: out.buffer, gzip: true };
  } catch {
    return { bytes: standaloneBuffer(raw), gzip: false };
  }
}

export async function handleWorkerRequest(
  req: WorkerRequest,
  scope: Pick<WorkerScopeLike, "postMessage" | "FileReaderSync">,
  opts: {
    wasmInput?: InitInput;
    CompressionCtor?: typeof CompressionStream | undefined;
  } = {},
): Promise<void> {
  const ReaderCtor = scope.FileReaderSync;
  if (typeof ReaderCtor !== "function") {
    scope.postMessage({ kind: "error", code: "parse_failed" });
    return;
  }
  try {
    await init(opts.wasmInput !== undefined ? { module_or_path: opts.wasmInput } : undefined);
    const reader = new ReaderCtor();
    const { file, matchId } = req;
    const readChunk = (offset: number, len: number): Uint8Array => {
      const cap = Math.min(len, CHUNK_BYTES);
      if (cap <= 0 || offset >= file.size) return new Uint8Array(0);
      const end = Math.min(file.size, offset + cap);
      return new Uint8Array(reader.readAsArrayBuffer(file.slice(offset, end)));
    };
    const onProgress = (pct: number): void => {
      scope.postMessage({ kind: "progress", pct });
    };
    const jsonBytes = parse_demo(file.size, matchId, readChunk, onProgress);
    const { bytes, gzip } = await compressTimeline(
      jsonBytes,
      "CompressionCtor" in opts ? opts.CompressionCtor : globalThis.CompressionStream,
    );
    scope.postMessage({ kind: "done", bytes, gzip }, [bytes]);
  } catch (err) {
    scope.postMessage({ kind: "error", code: extractErrorCode(err) });
  }
}

const workerGlobalCtor = (globalThis as { WorkerGlobalScope?: new () => object }).WorkerGlobalScope;
if (typeof workerGlobalCtor === "function" && globalThis instanceof workerGlobalCtor) {
  const scope = globalThis as unknown as WorkerScopeLike;
  scope.onmessage = (ev: MessageEvent<WorkerRequest>) => {
    void handleWorkerRequest(ev.data, scope);
  };
}
