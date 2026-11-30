// A live connection to one board: authenticates, keeps the replica in step with the server,
// reconnects with backoff, and persists pending work before sending it.

import type { Entry } from "../gen/Entry";
import type { LinkRole } from "../gen/LinkRole";
import type { CloseReason } from "../gen/CloseReason";
import type { Op } from "../gen/Op";
import type { RecordId } from "../gen/RecordId";
import type { WireIn } from "../gen/WireIn";
import type { WireOut } from "../gen/WireOut";
import type { PeerPresence } from "../gen/PeerPresence";
import type { Presence } from "../gen/Presence";
import type { RoomKind } from "../gen/RoomKind";
import type { Via } from "../gen/Via";
import { BoardReplica, buildId, newClientId, newClientSecret, presenceFrameOk } from "../wasm/mapcro_wasm.js";
import { decideStep } from "../mapstate/undo";
import {
  buildLostPauseRollbackOps,
  fallbackRollbackInverseFromTxOps,
  isLiveEntityCreate,
  isLiveLayerCreate,
  pauseEditClockTag,
} from "../player/live";
import { MemoryPersist, type Persist } from "./persist";
import { pageSeat } from "./seat";
import type { SaveStatus, Update } from "./update";

/** The subset of the WebSocket API the session uses (browser WebSocket or the `ws` package). */
export interface SocketLike {
  send(data: string): void;
  close(): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export type Connection =
  | { kind: "connecting"; attempt: number }
  | { kind: "live"; role: LinkRole }
  | { kind: "waiting"; retryInMs: number }
  /** The server refused this link for good (unauthorized, revoked), or the room isn't the kind
   * the page expected (`wrong_kind`: a session's link on a board page, or the reverse). */
  | { kind: "closed"; reason: CloseReason | "wrong_kind" };

export interface SessionOptions {
  wsUrl: string;
  board: string;
  token: string;
  /** Opening `board` as a session's tab: `token` is the session's (sessions.md §3.4). */
  via?: Via;
  /**
   * What the room must be (sessions.md §3.6): the server's `Ready` says, and a room of the other
   * kind is left at once, before anything of it is kept or drawn. Default `"board"`. A server
   * from before sessions says nothing, and is taken at its word.
   */
  expect?: RoomKind;
  persist: Persist;
  openSocket: (url: string) => SocketLike;
  onChange?: (s: BoardSession) => void;
  /**
   * Exactly the records that changed (`null`: gone), or the whole board when `reset`. Lets a UI
   * touch only what changed instead of re-reading every record (perf report 2026-11-07).
   */
  onRecords?: (changed: Array<[RecordId, Entry | null]>, reset: boolean) => void;
  /** The peers in a presence batch (a `null` state: gone), or `reset` when the room restarts. */
  onPeers?: (changed: PeerPresence[], reset: boolean) => void;
  /** Backoff bounds, overridable for tests. */
  minDelayMs?: number;
  /** The protocol build sent with Auth (default: this WASM's `buildId()`). */
  build?: string;
  /**
   * This tab is from another build than the server (a deploy happened), or got a message it
   * can't read: the session has stopped; reload to get the new build. Pending work is safe
   * in storage. Without it the session just stops, closed as outdated.
   */
  onOutdated?: () => void;
  maxDelayMs?: number;
  /** How long to wait for a previous session's final saves before opening anyway (TD-64). */
  endingWaitMs?: number;
  /** The seat sent in presence (default: this page's, `pageSeat()`). */
  seat?: number;
  /**
   * The session ended (`end`: its board was left) with this many changes never handed to the
   * socket: made offline, held through a view link, or still on their way when the wait for
   * them lapsed. They stay pending in this browser's storage until the board is opened here
   * again (docs/tech-debt.md TD-101). Zero when everything went out; `undefined` when this
   * page can't say (no copy of the board loaded, or one restored that never connected and
   * holds nothing pending), so a mark made earlier is left as it is.
   */
  onEnded?: (unsent: number | undefined) => void;
  /**
   * An undo or redo step was popped but applied zero changes: either `decideStep` dropped every
   * op (TD-145) or every op in the popped step was a `SetIf` / no-op skip (TD-160).
   */
  onStepSkipped?: (which: "undo" | "redo") => void;
}

const FINAL: CloseReason[] = ["unauthorized", "revoked"];

/** How long an ended session waits for its edits in flight to go out before it closes. */
const FLUSH_MS = 2000;
/** How long a reopening board waits for its previous session's final saves before moving on (TD-64). */
export const ENDING_WAIT_MS = 5000;
/** Default reconnect backoff bounds and jitter upper multiplier (`0.5 + Math.random()` -> up to `1.5×`). */
export const DEFAULT_MIN_RECONNECT_DELAY_MS = 250;
export const MAX_RECONNECT_DELAY_MS = 10_000;
export const RECONNECT_JITTER_MAX = 1.5;
/** Longest single reconnect delay a client can draw at the default backoff cap (TD-36). */
export const MAX_RECONNECT_WAIT_MS = Math.ceil(MAX_RECONNECT_DELAY_MS * RECONNECT_JITTER_MAX);

/**
 * Presence send cadence. The server coalesces presence in 50 ms batches, the latest state per
 * peer winning. Sent every 50 ms, arrival jitter put two of one person's updates in one batch
 * often (11 to 22% of a remote drag's steps were 100 ms in the 2026-11-07 perf runs): the first
 * was dropped and others saw the drag jump. A little over the batch, no two land in one.
 */
export const PRESENCE_MS = 60;

/**
 * Reconnect resend pacing. The server allows a burst of 300 frames per socket, then 60/s
 * (crates/server/src/ws.rs), and closes a faster sender as abuse. Pending work after a long
 * offline stretch can exceed that, so the first RESEND_BURST go at once and the rest at
 * RESEND_PER_SEC, which leaves room for presence (at most 1000 / PRESENCE_MS per second) under
 * the steady rate (soak 2026-11-07, long-offline-abuse).
 */
const RESEND_BURST = 200;
const RESEND_PER_SEC = 30;

/**
 * Where a link's role is remembered, per board and per link (one device may hold several). A
 * session's tab is its token and the tab's grant: one session token opens a board through an
 * edit grant and a view grant alike (sessions.md §3.4), at two roles.
 */
async function roleKey(board: string, token: string, via?: Via): Promise<string> {
  const link = via ? `${token}\u0000${via.session}\u0000${via.grant}` : token;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(link)));
  const hex = Array.from(digest.slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
  return `${board}\u0000role\u0000${hex}`;
}

/** A document's kind by its genesis record, as the server's `Doc::kind` (sessions.md §2.2). */
export function docKind(records: Iterable<[RecordId, Entry]>): RoomKind {
  for (const [, e] of records) if ("SessionMeta" in e.record) return "session";
  return "board";
}

/**
 * A board's last writes, from a session that ended (its tab was left, sessions.md §4.1), by
 * board id. The next session of that board loads only once they're done, so its load never reads
 * storage from before them. Each entry is removed as it settles.
 */
const ending = new Map<string, Promise<unknown>>();

const isSubmit = (f: WireIn) => f.t === "msg" && "Submit" in f.msg;

/**
 * Who can be followed (spec §8, sessions.md §6.3): anyone with edit rights on the board; and,
 * among the people who opened it through one session, anyone with edit rights in that session
 * (a session's editor on a view-only tab). The server stamps both roles, the session's only
 * in the copy it sends the same session's people.
 */
export const followable = (p: PeerPresence) => p.state !== null && (p.role !== "view" || (p.session_role != null && p.session_role !== "view"));

export class BoardSession {
  readonly records = new Map<RecordId, Entry>();
  status: SaveStatus = { kind: "saved" };
  connection: Connection = { kind: "connecting", attempt: 0 };
  canUndo = false;
  canRedo = false;
  /** Local refusals and server rejections, newest last, for the UI to explain. */
  readonly problems: string[] = [];
  /** Everyone else in the room, by peer id. Roles are stamped by the server. */
  readonly peers = new Map<number, PeerPresence>();
  /** Our own peer id in this room (from Ready); others' `following` may point at it. */
  myPeer: number | undefined;

  private presence: Presence = {
    name: "", color: 0, scene: null, floor: "surface", view: null, cursor: null, laser: [], drag: null, drag_group: [], focus: null, following: null,
  };
  private presenceTimer: ReturnType<typeof setTimeout> | undefined;
  private presenceSentAt = 0;
  /** The last presence was held back as one the server would refuse (`send`). */
  private presenceRefused = false;
  /** A `Ready` was taken on some connection: what is pending is known against the server. */
  private connectedOnce = false;
  /** The cseqs of the transactions handed to the socket on this connection. */
  private readonly sent = new Set<number>();

  private replica: BoardReplica | undefined;
  /**
   * Whether this link may edit. Read-only until the role is known: remembered from an earlier
   * Ready on this device, or learned from this one. A restored view replica that accepted an edit
   * before Ready would resend it forever (soak 2026-11-07, view-edit-before-ready).
   */
  private readOnly = true;
  private roleStore: string | undefined;
  private socket: SocketLike | undefined;
  private live = false;
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private endingTimer: ReturnType<typeof setTimeout> | undefined;
  private cancelEndingWait: (() => void) | undefined;
  private stopped = false;
  /** `end` was called: the session is over for good. */
  private ended = false;
  /** `start` under way or done. */
  private starting: Promise<void> = Promise.resolve();
  /** Saves and sends run in order through this chain, so frames leave in cseq order. */
  private chain: Promise<void> = Promise.resolve();
  /** Edits on the chain not yet sent (or given up on). */
  private sending = 0;
  /** Whole-state saves, one at a time and in the order taken, so storage never goes back. */
  private saves: Promise<void> = Promise.resolve();
  /** The next cseq after every transaction journaled so far, and whose they are. */
  private journaled = 0;
  private client: string | undefined;
  /** Ready's `head`: the log length when the room took this connection. */
  private head: number | undefined;
  /** The cseqs of `ensure` transactions, while the server may still report them: a refusal
   * comes again on every reconnect until the hello's `pending_from` passes it (authority.rs),
   * so each is kept until then (`connected`), never on first receipt. */
  private readonly ensures = new Set<number>();
  /** Pending pause-edit transactions keyed by cseq -> intended `{ scene, clock, ops }` for lost-race rollback. */
  private readonly pauseEditClocks = new Map<number, { scene: RecordId; clock: number; ops: Op[] }>();
  /** Buffered server-applied inverses for lost pause-edit races, flushed LIFO once pending txs for `(scene, clock)` settle. */
  private readonly lostPauseRollbacks = new Map<string, Array<{ inv: Op[]; txOps: Op[] }>>();
  private saveSoon: ReturnType<typeof setTimeout> | undefined;
  private dirtySince: number | undefined;
  /** Local storage couldn't be opened; this session keeps everything in memory. */
  storageUnavailable = false;
  /** Called when an undo or redo step was popped but made no change (TD-160). */
  onStepSkipped: ((which: "undo" | "redo") => void) | undefined;

  constructor(private o: SessionOptions) {
    this.presence.seat = o.seat ?? pageSeat();
    this.onStepSkipped = o.onStepSkipped;
  }

  start(): Promise<void> {
    return (this.starting = this.begin());
  }

  private async waitForEnding(): Promise<boolean> {
    const prev = ending.get(this.o.board);
    if (!prev || this.stopped || this.ended) return false;
    const waitMs = this.o.endingWaitMs ?? ENDING_WAIT_MS;
    let timedOut = false;
    let cancelled = false;
    try {
      await Promise.race([
        prev,
        new Promise<void>((resolve) => {
          this.cancelEndingWait = () => {
            cancelled = true;
            clearTimeout(this.endingTimer);
            this.endingTimer = undefined;
            resolve();
          };
          this.endingTimer = setTimeout(() => {
            this.endingTimer = undefined;
            timedOut = true;
            resolve();
          }, waitMs);
        }),
      ]);
    } finally {
      clearTimeout(this.endingTimer);
      this.endingTimer = undefined;
      this.cancelEndingWait = undefined;
    }
    if (timedOut && !cancelled && !this.stopped && !this.ended) {
      this.problems.push("previous session's local save timed out");
    }
    return cancelled;
  }

  private async begin(): Promise<void> {
    // The writes of this board's last session (left just now) land first, bounded so a hung
    // storage write never blocks reopening indefinitely (TD-64).
    if (await this.waitForEnding()) return;
    this.roleStore = await roleKey(this.o.board, this.o.token, this.o.via);
    let saved: string | undefined;
    let role: string | undefined;
    try {
      saved = await this.o.persist.load(this.o.board);
      role = await this.o.persist.load(this.roleStore);
    } catch (e) {
      // Local storage can't be opened (another tab holds an older version open, private mode,
      // quota). Connect anyway on memory only, and say so: edits still sync, but a reload before
      // they're acked would lose them.
      this.problems.push(`local storage unavailable: ${e instanceof Error ? e.message : e}`);
      this.storageUnavailable = true;
      // What did open (the database, before a read failed) is let go now: `end` closes only the
      // memory that replaces it.
      this.o.persist.close?.();
      this.o = { ...this.o, persist: new MemoryPersist() };
    }
    if (saved !== undefined) {
      const r = BoardReplica.restore(saved);
      const all = JSON.parse(r.view()) as Array<[RecordId, Entry]>;
      // A stored copy of the other kind (sessions.md §3.6) is never drawn: the server is asked
      // afresh, and its Ready decides.
      if (docKind(all) === (this.o.expect ?? "board")) {
        this.replica = r;
        this.resetRecords(all);
      } else r.free();
    }
    this.readOnly = role !== "owner" && role !== "edit";
    this.open();
  }

  /** Disconnect and stay so (offline: edits are kept locally, and sent if started again). */
  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.endingTimer);
    this.endingTimer = undefined;
    this.cancelEndingWait?.();
    this.dropSocket();
    // The save indicator must say "offline", never "syncing", once nothing is connected.
    this.markOffline();
  }

  /**
   * End the session for good: its board was left (unmounted, sessions.md §4.1). As `stop`, and
   * no timer of its own runs on: the presence send is dropped, and a lazy save due is made now,
   * once. The journal holds the edits that save would have, but not their undo entries, so
   * without it the board's undo after a quick switch back would take back an older edit (review
   * 2026-11-12, finding 1). It's queued here, in order behind earlier saves, and the board's next
   * session loads only after it (`ending`), so it never lands over a newer load. No edit is taken
   * after. Once the writes in flight are done, its storage is let go and the replica freed.
   */
  end(): void {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.presenceTimer);
    clearTimeout(this.saveSoon);
    this.saveSoon = undefined;
    if (this.dirtySince !== undefined) this.saveState().catch(() => {});
    if (this.replica !== undefined) {
      // Only a session that loaded a replica can have storage writes in flight; an unstarted or
      // cancelled session must not clobber an earlier session's still-pending `ending` entry.
      const board = this.o.board;
      const last: Promise<unknown> = Promise.allSettled([this.saves, this.chain]).finally(() => {
        if (ending.get(board) === last) ending.delete(board);
      });
      ending.set(board, last);
    }
    // No reconnect from here on.
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.endingTimer);
    this.endingTimer = undefined;
    this.cancelEndingWait?.();
    // An edit made just before (a drag released as a tab switches, sessions.md §4.1) is still on
    // its way through the save chain: it goes out on this socket, to this board, before the
    // socket closes. Bounded, so a stuck write never holds the socket open.
    const close = () => {
      // Counted before the socket goes: what was never handed to it.
      const unsent = this.unsent();
      this.dropSocket();
      this.markOffline();
      this.o.onEnded?.(unsent);
    };
    let flushed: Promise<unknown> = Promise.resolve();
    if (this.live && this.sending > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      flushed = Promise.race([this.chain, new Promise<void>((r) => (timer = setTimeout(r, FLUSH_MS)))]).then(() => {
        clearTimeout(timer);
        close();
      });
    } else close(); // nothing on its way: closed at once, as a page left
    void flushed
      .then(() => Promise.allSettled([this.starting, this.chain, this.saves]))
      .then(() => {
        this.o.persist.close?.();
        this.replica?.free();
        this.replica = undefined;
      });
  }

  /**
   * The pending transactions never handed to this connection's socket: all of them while not
   * connected. Pending ones are the newest cseqs, with no gap (the server answers in order).
   * One handed to the socket and not yet acknowledged isn't counted: the socket sends what it
   * was given before it closes. Read from the replica, not from `status` (which is the default
   * "saved" until a call says otherwise). `undefined`, not known: no replica, or one that has
   * never connected and holds nothing pending.
   */
  private unsent(): number | undefined {
    const r = this.replica;
    if (!r) return undefined;
    const pending = r.pendingCount();
    if (!this.connectedOnce) return pending > 0 ? pending : undefined;
    if (!pending) return 0;
    if (!this.live) return pending;
    const next = r.nextCseq();
    let n = 0;
    for (let c = next - pending; c < next; c++) if (!this.sent.has(c)) n += 1;
    return n;
  }

  /** Apply an edit; false if it was refused locally (the server may still refuse it later). */
  edit(ops: Op[]): boolean {
    const r = this.replica;
    const cseq = r?.nextCseq();
    const ok = this.local((r) => r.edit(JSON.stringify(ops)));
    if (ok && r && cseq !== undefined && r.nextCseq() === cseq + 1) {
      if (isLiveEntityCreate(this.o.board, this.records, { kind: "Edit", ops })) {
        this.ensures.add(cseq);
      }
      const tag = pauseEditClockTag(ops);
      if (tag) this.pauseEditClocks.set(cseq, { ...tag, ops });
    }
    return ok;
  }

  /** Strip local undo and redo entries touching `ids` (e.g. cleared live-scene entity overrides). */
  dropHistoryFor(ids: RecordId[]): void {
    if (!this.replica || this.ended || !ids.length) return;
    this.apply(this.replica.dropHistoryFor(JSON.stringify(ids)));
    this.saveState().catch((e) => this.problems.push(`could not save locally: ${e}`));
  }

  /** An edit that isn't the user's to undo (spec §6b: Player's live layer); redo is kept. */
  editSilent(ops: Op[]): boolean {
    return this.local((r) => r.edit_silent(JSON.stringify(ops)));
  }

  /**
   * A silent edit that makes records whose ids anyone would derive the same (Player's live
   * layer, player/live.ts). Two editors can both make them; the server keeps the first, and
   * refuses the other `IdTaken`. For an ensure that refusal is the outcome wanted, the same
   * records made by someone else, so it is not reported as a problem.
   */
  ensure(ops: Op[]): boolean {
    const r = this.replica;
    const cseq = r?.nextCseq();
    const ok = this.local((r) => r.edit_silent(JSON.stringify(ops)));
    if (ok && r && cseq !== undefined && r.nextCseq() === cseq + 1) this.ensures.add(cseq);
    return ok;
  }

  /**
   * Whether this copy has everything logged before this connection joined (Ready's `head`).
   * A fresh copy starts from a snapshot that may be older, and until its catch-up lands its
   * view can lack what others made: an ensure made from it would make them again. False while
   * not connected; an older server, which sends no head, counts as current once live.
   */
  current(): boolean {
    return this.live && this.replica !== undefined && this.replica.lastSeq() >= (this.head ?? 0);
  }

  /** The hello just made: recognise any restored live-layer ensure still pending across a reload
   * (TD-35), and forget ensures below `pending_from` (the server no longer reports them). */
  private connected(frames: WireIn[]) {
    for (const f of frames) {
      if (f.t === "msg" && "Submit" in f.msg) {
        if (isLiveLayerCreate(this.o.board, f.msg.Submit) || isLiveEntityCreate(this.o.board, this.records, f.msg.Submit)) {
          this.ensures.add(f.msg.Submit.cseq);
        }
        // Only user pause edits ever emit a non-null SceneClock SetIf (editSilent cleanups always
        // clear to null), so this includes journal-restored user edits and excludes all cleanups.
        const tag = pauseEditClockTag(f.msg.Submit.ops);
        if (tag) {
          this.pauseEditClocks.set(f.msg.Submit.cseq, { ...tag, ops: f.msg.Submit.ops });
        }
      }
    }
    const hello = frames[0];
    if (hello?.t === "msg" && "Hello" in hello.msg) {
      this.client = hello.msg.Hello.client;
      for (const c of this.ensures) if (c < hello.msg.Hello.pending_from) this.ensures.delete(c);
      for (const c of this.pauseEditClocks.keys()) if (c < hello.msg.Hello.pending_from) this.pauseEditClocks.delete(c);
    }
  }

  private syncHistory(): void {
    const r = this.replica;
    if (!r) return;
    this.canUndo = r.canUndo();
    this.canRedo = r.canRedo();
    this.o.onChange?.(this);
  }

  private hasPendingPauseClock(scene: RecordId, clock: number): boolean {
    for (const t of this.pauseEditClocks.values()) {
      if (t.scene === scene && t.clock === clock) return true;
    }
    return false;
  }

  private flushLostPauseRollback(key: string): boolean {
    const items = this.lostPauseRollbacks.get(key);
    if (!items?.length) return false;
    this.lostPauseRollbacks.delete(key);
    const inv: Op[] = [];
    const txOps: Op[] = [];
    for (let i = items.length - 1; i >= 0; i--) {
      inv.push(...items[i]!.inv);
    }
    // Keep `txOps` chronological so final `WavePos`/`ObjectiveStatus` writes reflect the latest tx.
    for (let i = 0; i < items.length; i++) {
      txOps.push(...items[i]!.txOps);
    }
    const txs = buildLostPauseRollbackOps(inv, txOps, this.records);
    let sent = false;
    for (const tx of txs) {
      if (this.editSilent(tx)) sent = true;
    }
    return sent;
  }

  /** Update what others see of us. Sent at most every PRESENCE_MS; the latest state always wins. */
  setPresence(patch: Partial<Presence>): void {
    this.presence = { ...this.presence, ...patch };
    if (this.presenceTimer !== undefined) return;
    const wait = Math.max(0, this.presenceSentAt + PRESENCE_MS - Date.now());
    this.presenceTimer = setTimeout(() => {
      this.presenceTimer = undefined;
      this.presenceSentAt = Date.now();
      if (this.live) this.send({ t: "presence", state: this.presence });
    }, wait);
  }

  /** People this session may follow (spec §8; `followable`). */
  followable(): PeerPresence[] {
    return [...this.peers.values()].filter(followable);
  }

  undo(): void {
    this.step("undo");
  }

  redo(): void {
    this.step("redo");
  }

  /**
   * Undo or redo the next step, re-decided from the view where it writes a hero's record in a
   * scene that holds its heroes (TD-145, `mapstate/undo.ts`); any other step goes as recorded.
   * A step that no longer fits anywhere is dropped, and nothing is sent.
   */
  private step(which: "undo" | "redo"): void {
    let popped = false;
    let dropped = false;
    const u = this.localUpdate((r) => {
      const next = JSON.parse(which === "undo" ? r.nextUndo() : r.nextRedo()) as Op[] | null;
      popped = next !== null;
      const d = next ? decideStep(next, this.records) : undefined;
      if (!d?.changed) return which === "undo" ? r.undo() : r.redo();
      dropped = d.ops.length === 0;
      const [ops, carry] = [JSON.stringify(d.ops), JSON.stringify(d.carry)];
      return which === "undo" ? r.undoAs(ops, carry) : r.redoAs(ops, carry);
    });
    const skipped = popped && u !== undefined && !u.refused && (dropped || u.changed.length === 0);
    // Nothing sent, but the step is gone: kept so, across a reload.
    if (dropped || (skipped && u.frames.length === 0)) {
      this.saveState().catch((e) => this.problems.push(`could not save locally: ${e}`));
    }
    if (skipped) this.onStepSkipped?.(which);
  }

  private local(call: (r: BoardReplica) => string): boolean {
    const u = this.localUpdate(call);
    return u !== undefined && !u.refused;
  }

  private localUpdate(call: (r: BoardReplica) => string): Update | undefined {
    const r = this.replica;
    if (!r) return undefined; // not loaded yet: the UI is read-only until the first Ready
    if (this.ended) return undefined;
    if (this.readOnly) {
      // View links never edit; the server would treat it as abuse and drop the connection.
      this.problems.push("this link is view-only");
      return undefined;
    }
    const u = this.apply(call(r));
    if (u.refused) this.problems.push(u.refused);
    if (u.frames.length === 0) {
      // Offline (or refused): nothing to send. An offline edit is saved whole, and the
      // reconnect's resend waits for it (the save queue runs in order).
      if (u.changed.length) this.saveState().catch((e) => this.problems.push(`could not save locally: ${e}`));
      return u;
    }
    const sock = this.socket;
    const txs = u.frames.flatMap((f) => (f.t === "msg" && "Submit" in f.msg ? [f.msg.Submit] : []));
    const journal = this.o.persist.savePending;
    // Durable first, then send. Frames go only on the socket that is live now; if it drops,
    // the next `connect()` resends all pending work anyway. With a journal, the durable part is
    // the transaction alone, and its write starts now; the whole state follows lazily.
    let durable: Promise<void>;
    if (journal && txs.length === u.frames.length) {
      durable = journal.call(this.o.persist, this.o.board, txs).catch(async (e) => {
        // Never send past a hole in the journal: save everything whole first.
        this.problems.push(`could not journal locally: ${e}`);
        await this.saveState();
      });
      for (const tx of txs) {
        this.journaled = Math.max(this.journaled, tx.cseq + 1);
        this.client = tx.client;
      }
      this.persistSoon();
    } else durable = this.saveState();
    this.sending += 1;
    this.chain = this.chain
      .then(() => durable)
      .then(() => {
        if (sock === this.socket && this.live) for (const f of u.frames) this.send(f);
      })
      .catch((e) => {
        this.problems.push(`could not save locally, reconnecting: ${e}`);
        if (sock === this.socket) this.retry();
      })
      .finally(() => (this.sending -= 1));
    return u;
  }

  /**
   * Save the whole replica state as it is now, behind any earlier whole save, then drop the
   * journal entries it holds. Resolves once the state is durable.
   */
  private saveState(): Promise<void> {
    const r = this.replica;
    if (!r) return Promise.resolve();
    const state = r.state();
    const below = this.journaled;
    const client = this.client;
    this.dirtySince = undefined;
    const saved = this.saves.then(() => this.o.persist.save(this.o.board, state));
    this.saves = saved
      .then(() => (client !== undefined && below > 0 ? this.o.persist.dropPending?.(this.o.board, client, below) : undefined))
      .catch(() => {});
    return saved;
  }

  private apply(json: string): Update {
    const u = JSON.parse(json) as Update;
    for (const [id, entry] of u.changed) {
      if (entry) this.records.set(id, entry);
      else this.records.delete(id);
    }
    if (u.changed.length) this.o.onRecords?.(u.changed, false);
    this.status = u.status;
    this.canUndo = u.canUndo;
    this.canRedo = u.canRedo;
    this.o.onChange?.(this);
    return u;
  }

  private resetRecords(all: Array<[RecordId, Entry]>) {
    this.records.clear();
    for (const [id, entry] of all) this.records.set(id, entry);
    this.o.onRecords?.(all, true);
  }

  private send(frame: WireIn) {
    if (!this.socket) return;
    const json = JSON.stringify(frame);
    // A presence the server can't take closes the socket as abuse, and every reconnect would
    // resend it: a loop. Hold it back instead (others keep the last one sent) and say so once,
    // until one goes through (review 2026-11-11).
    if (frame.t === "presence") {
      if (!presenceFrameOk(json)) {
        if (!this.presenceRefused) this.problems.push("presence not sent: the server would refuse it");
        this.presenceRefused = true;
        return;
      }
      this.presenceRefused = false;
    }
    this.socket.send(json);
    if (frame.t === "msg" && "Submit" in frame.msg) this.sent.add(frame.msg.Submit.cseq);
  }

  private open() {
    if (this.stopped) return;
    this.connection = { kind: "connecting", attempt: this.attempt };
    this.o.onChange?.(this);
    const sock = this.o.openSocket(this.o.wsUrl);
    this.socket = sock;
    this.live = false;
    sock.onopen = () => {
      const known_seq = this.replica ? this.replica.lastSeq() : null;
      const via = this.o.via ? { via: this.o.via } : {};
      sock.send(JSON.stringify({ t: "auth", board: this.o.board, token: this.o.token, known_seq, build: this.o.build ?? buildId(), ...via } satisfies WireIn));
    };
    sock.onmessage = (ev) => {
      if (sock !== this.socket) return;
      try {
        this.onFrame(JSON.parse(String(ev.data)) as WireOut);
      } catch (e) {
        // A message this build can't read comes from a newer server: retrying would read the
        // same entry again, for ever. Stop and reload instead (review 2026-11-07).
        if (e instanceof SyntaxError || String(e).includes("unreadable:")) {
          this.problems.push(`can't read the server's messages: ${e}`);
          this.outdated();
          return;
        }
        // A protocol error (gap, ack mismatch): start over on a fresh connection. Pending work
        // is untouched, so nothing is lost.
        this.problems.push(`protocol error, reconnecting: ${e}`);
        this.retry();
      }
    };
    sock.onclose = () => {
      if (sock === this.socket) this.retry();
    };
    sock.onerror = () => {};
  }

  private onFrame(frame: WireOut) {
    switch (frame.t) {
      case "ready": {
        if (frame.kind !== undefined && frame.kind !== (this.o.expect ?? "board")) {
          // Another kind of room than this page shows: nothing of it is kept (no base, no
          // replica, no role remembered), and it isn't retried.
          this.stopped = true;
          clearTimeout(this.timer);
          this.connection = { kind: "closed", reason: "wrong_kind" };
          this.dropSocket();
          this.o.onChange?.(this);
          return;
        }
        if (!this.replica) {
          if (!frame.base) throw new Error("server sent no base for a new replica");
          this.replica = new BoardReplica(newClientId(), newClientSecret(), JSON.stringify(frame.base));
          this.resetRecords(JSON.parse(this.replica.view()) as Array<[RecordId, Entry]>);
        }
        const u = this.apply(this.replica.connect());
        this.connectedOnce = true;
        this.connected(u.frames);
        // Edits made through another link (an edit grant, or this board's own link) are pending
        // in the copy this one shares by board id. Through a view link the server would take
        // them as abuse and drop the socket, on every reconnect: they're held instead, and go
        // the next time this board opens through a link that can edit (review 2026-11-12, 6).
        let frames = u.frames;
        if (frame.role === "view" && frames.some(isSubmit)) {
          frames = frames.filter((f) => !isSubmit(f));
          this.problems.push("edits not sent: this link is view-only");
        }
        // The hello resends every pending transaction, so it goes through the save chain like any
        // edit: an edit made offline may not be durable yet, and the server must never ack what a
        // reload would forget (soak 2026-11-07, resend-before-durable). Later edits queue behind
        // this on the chain, so frames still leave in cseq order.
        const sock = this.socket;
        const saved = this.saveState();
        const role = frame.role;
        this.chain = this.chain
          .then(() => saved)
          .then(() => (this.roleStore ? this.o.persist.save(this.roleStore, role) : undefined))
          .then(async () => {
            for (let i = 0; i < frames.length; i++) {
              if (sock !== this.socket) return;
              if (i >= RESEND_BURST) await new Promise((r) => setTimeout(r, 1000 / RESEND_PER_SEC));
              if (sock !== this.socket) return;
              this.send(frames[i]!);
              if (i === 0) this.send({ t: "presence", state: this.presence });
            }
          })
          .catch((e) => {
            this.problems.push(`could not save locally, reconnecting: ${e}`);
            if (sock === this.socket) this.retry();
          });
        this.live = true;
        this.sent.clear();
        this.head = frame.head;
        this.readOnly = frame.role === "view";
        this.peers.clear(); // the room sends everyone present right after Ready
        this.o.onPeers?.([], true);
        this.myPeer = frame.peer;
        this.attempt = 0;
        this.connection = { kind: "live", role: frame.role };
        this.o.onChange?.(this);
        return;
      }
      case "msg": {
        const r = this.replica;
        if (!r) throw new Error("message before ready");
        const m = frame.msg;
        // Decided before the change callback runs, so the UI never sees an ensure's refusal.
        const lost = typeof m === "object" && "Rejected" in m && this.ensures.has(m.Rejected.cseq) && m.Rejected.reason === "IdTaken";
        let rejectedPauseTag: { scene: RecordId; clock: number } | undefined;
        let ownPauseTag: { scene: RecordId; clock: number } | undefined;
        let rebasedPauseTags: Array<{ cseq: number; scene: RecordId; clock: number; ops: Op[] }> | undefined;
        if (typeof m === "object" && "Rejected" in m) {
          rejectedPauseTag = this.pauseEditClocks.get(m.Rejected.cseq);
          this.pauseEditClocks.delete(m.Rejected.cseq);
          if (!lost) {
            this.ensures.delete(m.Rejected.cseq);
            this.problems.push(`rejected: ${JSON.stringify(m.Rejected.reason)}`);
          }
        } else if (typeof m === "object" && "Entry" in m && m.Entry.tx.client === this.client) {
          // Accepted in the log: the server will never reject this cseq again.
          this.ensures.delete(m.Entry.tx.cseq);
          ownPauseTag = this.pauseEditClocks.get(m.Entry.tx.cseq);
          this.pauseEditClocks.delete(m.Entry.tx.cseq);
        } else if (typeof m === "object" && "Rebase" in m) {
          const decided: Array<{ cseq: number; scene: RecordId; clock: number; ops: Op[] }> = [];
          for (const [c, tag] of this.pauseEditClocks) {
            if (c < m.Rebase.decided_below) {
              decided.push({ cseq: c, ...tag });
              this.pauseEditClocks.delete(c);
            }
          }
          if (decided.length) {
            decided.sort((a, b) => a.cseq - b.cseq);
            rebasedPauseTags = decided;
          }
        }
        this.apply(r.receive(JSON.stringify(frame)));
        if (typeof m === "object" && "Entry" in m && m.Entry.tx.client === this.client) {
          const cseq = m.Entry.tx.cseq;
          const confirmedInv = JSON.parse(r.takeConfirmedInverse(cseq)) as Op[] | null;
          if (ownPauseTag) {
            const confirmedClock = r.confirmedSceneClock(ownPauseTag.scene) ?? null;
            if (confirmedClock !== ownPauseTag.clock) {
              const localInv = JSON.parse(r.takeUndoFor(cseq)) as Op[] | null;
              const baseInv = confirmedInv ?? localInv ?? [];
              const key = `${ownPauseTag.scene}:${ownPauseTag.clock}`;
              if (baseInv.length) {
                const list = this.lostPauseRollbacks.get(key) ?? [];
                list.push({ inv: baseInv, txOps: m.Entry.tx.ops });
                this.lostPauseRollbacks.set(key, list);
              }
              const flushed = !this.hasPendingPauseClock(ownPauseTag.scene, ownPauseTag.clock)
                ? this.flushLostPauseRollback(key)
                : false;
              if (localInv !== null && !flushed) {
                this.syncHistory();
              }
            }
          }
        } else if (rejectedPauseTag) {
          if (!this.hasPendingPauseClock(rejectedPauseTag.scene, rejectedPauseTag.clock)) {
            this.flushLostPauseRollback(`${rejectedPauseTag.scene}:${rejectedPauseTag.clock}`);
          }
        } else if (typeof m === "object" && "Rebase" in m) {
          let droppedAnyUndo = false;
          let flushedAny = false;
          if (rebasedPauseTags) {
            for (const item of rebasedPauseTags) {
              const confirmedClock = r.confirmedSceneClock(item.scene) ?? null;
              if (confirmedClock !== item.clock) {
                const localInv = JSON.parse(r.takeUndoFor(item.cseq)) as Op[] | null;
                if (localInv !== null) droppedAnyUndo = true;
                const inv = localInv ?? fallbackRollbackInverseFromTxOps(item.ops);
                if (inv.length) {
                  const key = `${item.scene}:${item.clock}`;
                  const list = this.lostPauseRollbacks.get(key) ?? [];
                  list.push({ inv, txOps: item.ops });
                  this.lostPauseRollbacks.set(key, list);
                }
              }
            }
          }
          for (const key of [...this.lostPauseRollbacks.keys()]) {
            const sep = key.lastIndexOf(":");
            const scene = key.slice(0, sep);
            const clock = Number(key.slice(sep + 1));
            if (!this.hasPendingPauseClock(scene, clock)) {
              if (this.flushLostPauseRollback(key)) flushedAny = true;
            }
          }
          if (droppedAnyUndo && !flushedAny) {
            this.syncHistory();
          }
        }
        this.persistSoon();
        return;
      }
      case "presence": {
        for (const p of frame.peers) {
          if (p.state) this.peers.set(p.peer, p);
          else this.peers.delete(p.peer);
        }
        if (this.o.onPeers) this.o.onPeers(frame.peers, false);
        else this.o.onChange?.(this);
        return;
      }
      case "closed": {
        if (frame.reason === "outdated") {
          this.outdated();
          return;
        }
        if (FINAL.includes(frame.reason)) {
          this.stopped = true;
          this.connection = { kind: "closed", reason: frame.reason };
          this.dropSocket();
          this.markOffline();
          this.o.onChange?.(this);
        } else {
          this.retry();
        }
        return;
      }
    }
  }

  /**
   * Save the whole state lazily: 300 ms after things go quiet, and at least every 2 s while they
   * don't. Confirmed progress means less catch-up after a reload; after journaled edits it keeps
   * the journal short.
   */
  private persistSoon() {
    // Ended: its one last save was made in `end`.
    if (this.ended) return;
    const now = Date.now();
    this.dirtySince ??= now;
    clearTimeout(this.saveSoon);
    this.saveSoon = setTimeout(
      () => {
        this.saveSoon = undefined;
        this.saveState().catch(() => {});
      },
      Math.max(0, Math.min(300, this.dirtySince + 2000 - now)),
    );
  }

  private markOffline() {
    if (this.replica) this.apply(this.replica.disconnect());
  }

  private dropSocket() {
    const s = this.socket;
    this.socket = undefined;
    this.live = false;
    if (s) {
      s.onclose = null;
      s.onmessage = null;
      s.close();
    }
  }

  /** Another build than the server's: stop for good, and say so (the app reloads). */
  private outdated() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.connection = { kind: "closed", reason: "outdated" };
    this.dropSocket();
    this.markOffline();
    this.o.onChange?.(this);
    this.o.onOutdated?.();
  }

  private retry() {
    this.dropSocket();
    this.markOffline();
    if (this.stopped) return;
    const min = this.o.minDelayMs ?? DEFAULT_MIN_RECONNECT_DELAY_MS;
    const max = this.o.maxDelayMs ?? MAX_RECONNECT_DELAY_MS;
    const base = Math.min(max, min * 2 ** this.attempt);
    const delay = Math.round(base * (0.5 + Math.random() * (RECONNECT_JITTER_MAX - 0.5)));
    this.attempt += 1;
    this.connection = { kind: "waiting", retryInMs: delay };
    this.o.onChange?.(this);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.open(), delay);
  }
}
