// The front page (spec §6b): open a match (a board with it attached, landing in Player), make a
// sandbox board (you get its owner link, kept on this device), or reopen one. In the Windows
// app, a replay comes from its replay picker (`ReplayPicker.tsx`), not a file dialog.

import { For, Show, createSignal, onCleanup, onMount } from "solid-js";
import { Api, createDemo, demoAvailable, sessionUrl, shareUrl } from "../core/api";
import { type KnownBoard, askRename, askStartAt, forgetBoard, knownBoards, loadMe, markJoined, markOpened, rememberBoard, restoreBoard, saveMe } from "../core/device";
import { Wordmark } from "../ui/Wordmark";
import { FRESH_BOARD } from "../board/roster";
import { openMatchBoard, validateMatchInput } from "../match/openMatch";
import type { Notice } from "../player/notice";
import { DropOverlay, ReplayHelp, createDemDrop } from "../player/ReplayHelp";
import { navigate } from "../core/nav";
import { LIMITS } from "../gen/limits";
import { feedbackEnabled } from "../core/feedback";
import { FeedbackButton } from "../ui/Feedback";
import { bridge, desktopAppLinks } from "../player/desktop";
import { AppDownload } from "../player/AppDownload";
import { OpenLinkForm, UpdateLink } from "../ui/OpenLink";
import { Toast, createToast } from "../ui/Toast";
import { importBoard, isBoardFile, isJsonFile } from "../core/boardfile";
import { type Picked, ReplayPicker, pickerSource } from "../player/ReplayPicker";

/** The source, in the footer on every system. In the app it's a plain navigation, which the app
 * sends to the system browser (desktop/README.md, Links off the site); in a browser, a new tab. */
const REPO = "https://github.com/intendednull/mapcro";

export function Landing() {
  const [title, setTitle] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const [boards, setBoards] = createSignal(knownBoards());
  // The bin takes a board off this device's list only; the toast's Undo puts it back.
  const toast = createToast();
  // The landing was left (back or forward onto a board, an opened link) while a board was being
  // made: an answer that comes after takes no one anywhere (sessions.md §4.1).
  let left = false;
  onCleanup(() => {
    left = true;
  });
  const undoRemove = (k: KnownBoard) => {
    restoreBoard(k);
    setBoards(knownBoards());
  };
  const remove = (b: KnownBoard) => {
    const gone = forgetBoard(b.board);
    setBoards(knownBoards());
    if (!gone) return;
    toast.show(`Removed ${gone.title}`, { label: "Undo", run: () => undoRemove(gone) });
  };
  // Rename from the list: the board opens with its title's editor open (Board.tsx).
  const rename = (b: KnownBoard) => {
    askRename(b.board);
    location.assign(shareUrl(location.origin, b.board, b.token));
  };
  const create = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const t = title().trim() || "Untitled board";
      const { board, owner_token } = await new Api("").createBoard(t);
      if (left) return;
      rememberBoard({ board, token: owner_token, title: t, edit: true });
      sessionStorage.setItem(FRESH_BOARD, board); // its first load rolls twelve random heroes
      location.assign(shareUrl(location.origin, board, owner_token));
    } catch (err) {
      setError("Failed");
      setBusy(false);
    }
  };
  // ---- Open match: a match id, or a replay (its file is named after the match) ----
  const [matchId, setMatchId] = createSignal("");
  const [file, setFile] = createSignal<File>();
  const [opening, setOpening] = createSignal("");
  const [matchError, setMatchError] = createSignal("");
  /** Why the match didn't open, and what to do (spec §6b). */
  const [notice, setNotice] = createSignal<Notice>();
  let pick!: HTMLInputElement;
  // A board made by an attempt that failed later (a lookup refused) is reused on retry.
  let made: { board: string; token: string; id: string } | undefined;
  const app = pickerSource();
  const [picking, setPicking] = createSignal(false);
  const fail = (text: string) => {
    setOpening("");
    setNotice(undefined);
    setMatchError(text);
  };
  const openMatch = async (e?: Event, picked?: Picked) => {
    e?.preventDefault();
    if (opening()) return;
    const sync = validateMatchInput({ id: matchId(), file: file(), picked });
    if ("error" in sync) return fail(sync.error);
    setMatchError("");
    setNotice(undefined);
    setOpening("Opening");
    const res = await openMatchBoard({
      id: matchId(),
      file: file(),
      picked,
      reuse: made,
      onMade: (m) => (made = m),
      rememberOnHandoff: false,
      cancelled: () => left,
      fallbackError: "Failed. Try again.",
    });
    if (res.kind === "cancelled") return;
    if (res.kind === "error") return fail(res.error);
    if (res.kind === "notice") {
      setOpening("");
      return setNotice(res.notice);
    }
    const url = shareUrl(location.origin, res.board, res.token);
    if (res.handoff) return navigate(url);
    location.assign(url);
  };
  const dropped = (f: File) => {
    setFile(f);
    void openMatch();
  };
  // ---- Import board: a `.mapcro.json` makes a new board, yours (spec §6) ----
  const [importing, setImporting] = createSignal(false);
  const [importError, setImportError] = createSignal("");
  let importPick!: HTMLInputElement;
  const importFile = async (f: File) => {
    if (importing()) return;
    setImporting(true);
    setImportError("");
    const r = await importBoard(f);
    if ("error" in r) {
      setImporting(false);
      return setImportError(r.error);
    }
    const match = r.matches[0] === undefined ? undefined : String(r.matches[0]);
    rememberBoard({ board: r.board, token: r.owner_token, title: r.title, ...(match ? { match } : {}), edit: true });
    // This tab opened the board's match: if its full replay can't come, it's asked (spec §6b).
    if (match) markOpened(r.board, match);
    location.assign(shareUrl(location.origin, r.board, r.owner_token));
  };
  // ---- Try the demo: personal copy of a recent public match from the server's rotating pool ----
  const [demoReady, setDemoReady] = createSignal(true);
  const [demoing, setDemoing] = createSignal(false);
  const [demoError, setDemoError] = createSignal("");
  onMount(() => {
    void demoAvailable().then((ok) => {
      if (!left) setDemoReady(ok);
    });
  });
  const tryDemo = async () => {
    if (demoing()) return;
    setDemoing(true);
    setDemoError("");
    const r = await createDemo();
    if (left) return;
    if ("error" in r) {
      setDemoing(false);
      return setDemoError(r.error);
    }
    const match = String(r.match_id);
    rememberBoard({ board: r.board, token: r.owner_token, title: r.title, match, edit: true });
    if (!loadMe()) saveMe({ name: "Guest", color: 0 });
    markJoined(r.board);
    askStartAt(r.board, r.t);
    location.assign(shareUrl(location.origin, r.board, r.owner_token));
  };
  const dragging = createDemDrop({
    enabled: () => !opening() && !importing() && !demoing(),
    onFile: dropped,
    onRefuse: fail,
    // A dropped JSON file is taken as a board file; only a board's own download is sent.
    onOther: (f) => isJsonFile(f.name) && (isBoardFile(f.name) ? void importFile(f) : setImportError("Not a board"), true),
  });

  return (
    <div class="landing">
      <header class="top">
        <Wordmark />
        <div class="spacer" />
      </header>
      <main class="landing-body">
        <h1>A shared minimap for macro coaching.</h1>
        <Show when={demoReady()}>
          <div class="landing-demo" data-testid="demo-cta">
            <button class="btn accent demo-btn" type="button" data-testid="try-demo" disabled={demoing()} onClick={() => void tryDemo()}>
              <svg class="ico demo-play" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M8 5.5v13l11-6.5-11-6.5z" fill="currentColor" stroke="none" />
              </svg>
              {demoing() ? "Opening…" : "Try the demo"}
            </button>
            <span class="muted demo-hint">Jump into a recent public Deadlock match</span>
          </div>
        </Show>
        <Show when={demoError()}>
          <p class="error demo-error" data-testid="demo-error">
            {demoError()}
          </p>
        </Show>
        <p class="entry-label">Load a game</p>
        <form class="new-board open-match" onSubmit={openMatch} data-testid="open-match">
          <input
            class="input big"
            data-testid="open-match-id"
            inputMode="numeric"
            placeholder="Match id"
            value={matchId()}
            onInput={(e) => setMatchId(e.currentTarget.value)}
            aria-label="Match id"
          />
          <Show
            when={app}
            fallback={
              <label class="btn ghost" data-tip="Replay file (.dem)">
                {file() ? file()!.name : "Select replay file"}
                <input type="file" accept=".dem" hidden data-testid="open-match-file" onChange={(e) => setFile(e.currentTarget.files?.[0])} />
              </label>
            }
          >
            <button class="btn" type="button" data-testid="open-match-pick" onClick={() => setPicking(true)}>
              Select replay
            </button>
          </Show>
          <button class="btn primary" type="submit" data-testid="open-match-go" disabled={!!opening()}>
            {opening() || "Open match"}
          </button>
        </form>
        <input
          ref={pick}
          type="file"
          accept=".dem"
          hidden
          data-testid="open-match-upload-file"
          onChange={(e) => {
            const f = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (f) dropped(f);
          }}
        />
        <Show when={matchError()}>
          <p class="error" data-testid="open-match-error">
            {matchError()}
          </p>
        </Show>
        <Show when={notice()}>
          {(n) => (
            <div class="entry-notice" data-testid="open-match-notice" role="status">
              <b data-testid="open-match-notice-text">{n().text}</b>
              <Show when={n().line}>
                <span class="entry-notice-line" data-testid="open-match-notice-line">
                  {n().line}
                </span>
              </Show>
              <div class="entry-notice-actions">
                <Show when={n().actions.includes("retry")}>
                  <button class="btn" type="button" data-testid="open-match-retry" onClick={() => void openMatch()}>
                    Try again
                  </button>
                </Show>
                <Show when={n().actions.includes("upload")}>
                  <button class="btn primary" type="button" data-testid="open-match-upload" onClick={() => (app ? setPicking(true) : pick.click())}>
                    {app ? "Upload replay" : "Upload replay file"}
                  </button>
                </Show>
              </div>
            </div>
          )}
        </Show>
        <ReplayHelp class="inline" id={/^[1-9]\d{0,11}$/.test(matchId().trim()) ? matchId().trim() : undefined} />
        <Show when={desktopAppLinks()}>
          {(l) => (
            <p class="landing-app" data-testid="app-home">
              <AppDownload links={l()} where="home" />
            </p>
          )}
        </Show>
        <DropOverlay over={dragging()} id={matchId().trim() || undefined} board />
        <Show when={app && picking()}>
          <ReplayPicker
            source={app!}
            current={/^[1-9]\d{0,11}$/.test(matchId().trim()) ? matchId().trim() : undefined}
            onClose={() => setPicking(false)}
            onPick={(r) => {
              setPicking(false);
              setFile(undefined);
              setMatchId(r.id);
              void openMatch(undefined, r);
            }}
          />
        </Show>
        <p class="entry-or">or</p>
        <p class="entry-label">Start fresh</p>
        <form class="new-board" onSubmit={create} data-testid="new-board">
          <input
            class="input big"
            placeholder="Board title"
            maxLength={LIMITS.max_title}
            value={title()}
            onInput={(e) => setTitle(e.currentTarget.value)}
            aria-label="Board title"
          />
          <button class="btn primary" type="submit" disabled={busy()}>
            {busy() ? "Creating…" : "New board"}
          </button>
          <button class="btn ghost" type="button" data-testid="import-board" disabled={importing()} onClick={() => importPick.click()}>
            {importing() ? "Importing…" : "Import board"}
          </button>
        </form>
        <input
          ref={importPick}
          type="file"
          accept=".json,application/json"
          hidden
          data-testid="import-board-file"
          onChange={(e) => {
            const f = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (f) void importFile(f);
          }}
        />
        <Show when={error()}>
          <p class="error">{error()}</p>
        </Show>
        <Show when={importError()}>
          <p class="error" data-testid="import-error">
            {importError()}
          </p>
        </Show>
        {/* The app has no address bar: a shared board link is pasted here (or Ctrl+L). */}
        <Show when={bridge()}>
          <p class="entry-or">or</p>
          <p class="entry-label">Open link</p>
          <OpenLinkForm />
        </Show>
        <Show when={boards().length > 0}>
          <h2>Your boards</h2>
          <ul class="known" data-testid="known-boards">
            <For each={boards()}>
              {(b) => (
                <li data-testid="known-board" data-board={b.board} data-kind={b.kind ?? "board"}>
                  <a href={b.kind === "session" ? sessionUrl(location.origin, b.board, b.token) : shareUrl(location.origin, b.board, b.token)} data-testid="known-title">
                    {b.title}
                  </a>
                  <Show when={b.kind === "session"}>
                    <span class="muted known-match" data-testid="known-games">
                      {b.games ?? 0} game{b.games === 1 ? "" : "s"}
                    </span>
                  </Show>
                  <Show when={b.match && b.title !== `Match ${b.match}`}>
                    <span class="muted known-match" data-testid="known-match">
                      {b.match}
                    </span>
                  </Show>
                  <span class="muted known-seen">{new Date(b.seen).toLocaleDateString()}</span>
                  <Show when={b.edit && b.kind !== "session"}>
                    <button class="known-act" type="button" data-testid="known-rename" data-tip="Rename" aria-label="Rename" onClick={() => rename(b)}>
                      <svg class="ico" viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4" />
                      </svg>
                    </button>
                  </Show>
                  <button class="known-act" type="button" data-testid="known-remove" data-tip="Remove" aria-label="Remove" onClick={() => remove(b)}>
                    <svg class="ico" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6" />
                    </svg>
                  </button>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <Toast toast={toast} />
        <footer class="legal muted">
          MIT · Not affiliated with Valve
          {" · "}
          <a href={REPO} target={bridge() ? undefined : "_blank"} rel="noopener" data-testid="github-landing">
            GitHub
          </a>
          <Show when={desktopAppLinks()}>
            {(l) => (
              <>
                {" · "}
                <AppDownload links={l()} where="landing" />
              </>
            )}
          </Show>
          <Show when={feedbackEnabled()}>
            {" · "}
            <FeedbackButton variant="link" />
          </Show>
          <UpdateLink class="" sep=" · " />
        </footer>
      </main>
    </div>
  );
}
