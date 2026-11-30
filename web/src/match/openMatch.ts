// Shared match-open pipeline (TD-113): called by both the landing's "Open match" (`Landing.tsx`)
// and a session's "Load a game" (`AddGame.tsx`) so validation, lookup, refusal wording, board
// creation, and handoff/attach stay identical.

import { Api } from "../core/api";
import { markOpened, rememberBoard } from "../core/device";
import { MODE_CODES, lookup } from "../player/api";
import { handOff } from "../player/handoff";
import { type Notice, idFromName, isDem, looksLikeDemo, noticeFor } from "../player/notice";
import { NOT_DEM } from "../player/ReplayHelp";
import type { Picked } from "../player/ReplayPicker";

/** A board made (or reused on retry) for a match, with its owner link and title. */
export interface MadeMatchBoard {
  board: string;
  token: string;
  title: string;
  id: string;
  /** True when a replay file/pick was handed off to the board to upload as it opens. */
  handoff: boolean;
}

export type OpenMatchResult =
  | ({ kind: "opened" } & MadeMatchBoard)
  /** Refused by validation, mode check, or a failed request (short error text). */
  | { kind: "error"; error: string }
  /** Metadata lookup failed without a replay: carries the full `Notice` so Landing shows its
   * notice card (Retry / Upload) and AddGame shows its inline text + Upload button. */
  | { kind: "notice"; notice: Notice }
  /** The caller left mid-flight (`cancelled()` returned true): do nothing. */
  | { kind: "cancelled" };

export interface OpenMatchInput {
  id: string;
  file?: File | undefined;
  picked?: Picked | undefined;
  /** Reuse a board made by an earlier attempt for the same match id (Landing's retry-on-attach). */
  reuse?: { board: string; token: string; id: string } | undefined;
  onMade?: (made: { board: string; token: string; id: string }) => void;
  /** When true (`AddGame`), remember the board's owner link immediately even on replay handoff;
   * when false (`Landing`), only remember once the board actually opens the replay (QA item 8). */
  rememberOnHandoff?: boolean;
  /** Checked after each async boundary; returns true if the caller unmounted. */
  cancelled?: () => boolean;
  /** Fallback text on unexpected network/server errors (default: `"Failed"`). */
  fallbackError?: string;
}

/** Injectable side effects for deterministic unit testing. */
export interface OpenMatchDeps {
  looksLikeDemo: (f: File) => Promise<boolean>;
  lookup: (id: string) => Promise<string | undefined>;
  createBoard: (title: string) => Promise<{ board: string; owner_token: string }>;
  attachMatch: (board: string, token: string, id: string) => Promise<boolean>;
  rememberBoard: typeof rememberBoard;
  markOpened: typeof markOpened;
  handOff: typeof handOff;
}

const DEFAULT_DEPS: OpenMatchDeps = {
  looksLikeDemo,
  lookup,
  createBoard: (title) => new Api("").createBoard(title),
  attachMatch: async (board, token, id) => {
    const r = await fetch(`/api/boards/${board}/matches/${id}`, {
      method: "PUT",
      headers: { authorization: `Bearer ${token}` },
    });
    return r.ok;
  },
  rememberBoard,
  markOpened,
  handOff,
};

/**
 * Pure synchronous input validation (file extension, typed id vs filename mismatch, id shape
 * when no file is attached). Exported so callers can fail synchronously before entering busy
 * UI state, and shared directly with `openMatchBoard`.
 */
export function validateMatchInput(o: { id: string; file?: File | undefined; picked?: Picked | undefined }): { id: string; file: File | undefined } | { error: string } {
  const file = o.picked ? undefined : o.file;
  if (file && !isDem(file.name)) return { error: NOT_DEM };
  const fromFile = o.picked?.id ?? (file ? idFromName(file.name) : undefined);
  const typed = o.picked ? "" : o.id.trim().replace(/^0+/, "");
  if (typed && fromFile && typed !== fromFile) return { error: `That file is match ${fromFile}, not ${typed}` };
  const id = typed || fromFile || "";
  if (!file && !/^[1-9]\d{0,11}$/.test(id)) return { error: "Invalid id" };
  return { id, file };
}

/**
 * Validate, look up, create (or reuse) a board, and hand off or attach a match. Shared by both
 * `Landing.tsx` (`openMatch`) and `AddGame.tsx` (`loadGame`).
 */
export async function openMatchBoard(o: OpenMatchInput, deps: OpenMatchDeps = DEFAULT_DEPS): Promise<OpenMatchResult> {
  const checked = validateMatchInput(o);
  if ("error" in checked) return { kind: "error", error: checked.error };
  const { id, file: f } = checked;
  const fallback = o.fallbackError ?? "Failed";
  try {
    if (o.cancelled?.()) return { kind: "cancelled" };
    if (f && !(await deps.looksLikeDemo(f))) return { kind: "error", error: noticeFor("not_a_replay", "upload")!.text };
    if (o.cancelled?.()) return { kind: "cancelled" };
    if (!/^[1-9]\d{0,11}$/.test(id)) return { kind: "error", error: "Invalid id" };
    // A Brawl (or other non-standard) match gets no board (2026-11-08).
    const code = await deps.lookup(id);
    if (o.cancelled?.()) return { kind: "cancelled" };
    if (code && MODE_CODES.has(code)) return { kind: "error", error: noticeFor(code, "load")!.text };
    // Without its replay, a match needs deadlock-api's metadata to open; a replay stands alone (spec §6a).
    if (code && !f && !o.picked) {
      const n = noticeFor(code, "load");
      return n ? { kind: "notice", notice: n } : { kind: "error", error: fallback };
    }
    const title = `Match ${id}`;
    let m = o.reuse?.id === id ? o.reuse : undefined;
    if (!m) {
      const { board, owner_token: token } = await deps.createBoard(title);
      if (o.cancelled?.()) return { kind: "cancelled" };
      m = { board, token, id };
      o.onMade?.(m);
    }
    const remember = () => deps.rememberBoard({ board: m.board, token: m.token, title, match: id, edit: true });
    if (f || o.picked) {
      // The board uploads it as it opens, with progress; it attaches the match once the upload
      // is under way, so no fetch from Valve starts. A pick in the app is parsed there and only
      // its timeline sent.
      deps.handOff({ board: m.board, id, file: f, local: o.picked, opened: remember });
      if (o.rememberOnHandoff) remember();
      return { kind: "opened", board: m.board, token: m.token, title, id, handoff: true };
    }
    const ok = await deps.attachMatch(m.board, m.token, id);
    if (o.cancelled?.()) return { kind: "cancelled" };
    if (!ok) return { kind: "error", error: fallback };
    remember();
    // This tab opened it: if the full replay can't come, the board asks it (spec §6b).
    deps.markOpened(m.board, id);
    return { kind: "opened", board: m.board, token: m.token, title, id, handoff: false };
  } catch {
    if (o.cancelled?.()) return { kind: "cancelled" };
    return { kind: "error", error: fallback };
  }
}
