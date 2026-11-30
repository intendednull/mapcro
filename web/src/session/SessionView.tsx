// `/s/<session>?tab=<tab>#<token>` (sessions.md §4.1, §7, §8): the session's own connection, its
// tab strip, and the open tab's board, mounted afresh for each tab (keyed by board and
// credential: nothing of one board's mount reaches another's). A switch is a cold open, from
// IndexedDB where the board is stored (the pool of §5 was measured and not kept); what's kept
// across it is what the tab showed (§4.2) and the page's timeline cache (§4.3). The open tab is
// the session's view state (`session.tab`, session/follow.ts): a follower switches with its
// presenter (§6), and the session's room is told who is here and on which tab.
//
// The strip (§8): each tab's name, then its board's newest match (the winner, the length) and the
// tier chip, loaded only for tabs in view (session/details.ts); the dots of the people on it; an
// "All games (n)" list once the tabs don't fit. On a phone the strip gives way to the session
// title in the board's header, which opens the Games sheet: the tab list, Add game and the same
// tab menu.

import { modalOpen } from "../ui/modal";
import { ShareIcon } from "../ui/ShareIcon";
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount, untrack } from "solid-js";
import { newRecordId } from "../wasm/mapcro_wasm.js";
import { Board, type InSession } from "../board/Board";
import { Avatar } from "../board/Presence";
import { resetVisit } from "../board/reset";
import { ShareDialog } from "../board/ShareDialog";
import { addGrant, canOpen, parseSessionUrl, sessionUrl, withdrawGrant } from "../core/api";
import { openSessionInAppHref } from "../core/applink";
import { authHeader } from "../core/cred";
import { type Me, colorOf, createKnownBoards, hasJoined, loadMe, rememberBoard } from "../core/device";
import { href, replace } from "../core/nav";
import { IdbPersist } from "../core/persist";
import { LIMITS } from "../gen/limits";
import type { RecordId } from "../gen/RecordId";
import type { Art } from "../map/pack";
import { Api as PlayerApi } from "../player/api";
import { previews } from "../player/picker";
import { timelines } from "../player/timelineCache";
import { ContextMenu, type MenuItem } from "../ui/ContextMenu";
import { DeadLink } from "../ui/DeadLink";
import { InlineEdit } from "../ui/InlineEdit";
import { Toast, type ToastAction, createToast } from "../ui/Toast";
import { Wordmark } from "../ui/Wordmark";
import { type AddChoice, AddMenu, refusal, takeAddOnOpen } from "./AddGame";
import { createTabDetails, subLine, tierChip } from "./details";
import { canOpenRetryMs, createSessionFollow, dropAllowed, onTabs, stripHeard } from "./follow";
import { UndoHistory } from "./history";
import { SESSION_SIDE, createSessionState } from "./state";
import { type TabRow, commitGrantedTab, credentialFor, linkDead, moveOps, neighbourOf, pickTab, removeOps, renameOps } from "./tabs";
import { loadUnsent, reconcileUnsent, saveUnsent, withUnsent } from "./unsent";

const editable = (t: EventTarget | null) => t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || (t instanceof HTMLElement && t.isContentEditable);

export function SessionView(p: { session: string; token: string; tab: string | undefined; art: Art }) {
  const history = new UndoHistory();
  const s = createSessionState(p.session, p.token, history);
  onMount(() => void s.start());
  onCleanup(() => s.stop());
  // The session is left: its boards' visits are over (a tab switch alone keeps them).
  onCleanup(() => resetVisit());
  const loaded = () => s.settled();
  // Reactive device board links (TD-152): updates on same-tab writes and cross-tab `storage` events.
  const known = createKnownBoards();
  // TD-109: when a device holds its own edit link for a view-only tab, following a session-only
  // presenter there temporarily mounts through the tab's session grant so the server stamps
  // `session_role`. Cleared once unfollowed or switched away so own edit access returns.
  const [grantFallback, setGrantFallback] = createSignal<{ tab: RecordId; board: string; grant: string }>();
  const grantFailed = new Set<string>();
  const grantChecking = new Set<string>();
  const useGrantFor = (t: TabRow) => {
    const fb = grantFallback();
    return fb !== undefined && fb.tab === t.id && fb.board === t.board && fb.grant === t.grant;
  };
  // ---- what this page may open (§6.3), as far as it knows: refusals are kept until cleared
  // (so the strip dims dead tabs and a follow says No access at once); a yes is never cached
  // past the follow move it authorised (TD-153), so a follow always checks `canOpen` before
  // switching to another tab. ----
  const [openable, setOpenable] = createSignal<ReadonlyMap<string, boolean>>(new Map());
  const credential = (t: TabRow, preferGrant = false) => credentialFor(t, p.session, p.token, known(), preferGrant);
  const openKey = (board: string, grant: string | undefined) => `${board} ${grant ?? ""}`;
  const noteOpen = (key: string, ok: boolean) => setOpenable((m) => (m.get(key) === ok ? m : new Map(m).set(key, ok)));
  const asking = new Set<string>();
  let gone = false;
  let askRetryTimer: ReturnType<typeof setTimeout> | undefined;
  const askMisses = new Map<string, number>();
  const clearAskRetry = () => {
    clearTimeout(askRetryTimer);
    askRetryTimer = undefined;
  };
  onCleanup(() => {
    gone = true;
    clearAskRetry();
    askMisses.clear();
  });
  const askTab = (t: TabRow) => {
    const c = credential(t);
    const key = openKey(t.board, c.via?.grant);
    if (asking.has(key)) return;
    asking.add(key);
    void canOpen(t.board, c.token, c.via).then((res) => {
      asking.delete(key);
      if (gone) return;
      if (res === "no") {
        askMisses.delete(key);
        clearAskRetry();
        return noteOpen(key, false);
      }
      if (res === "yes") {
        askMisses.delete(key);
        clearAskRetry();
        // Only grant a one-shot move if the presenter is still asking for this live tab; `went`
        // clears it in the same batch as the switch (TD-153).
        if (untrack(() => follow.presenter()?.state?.tab === t.id && active() !== t.id && s.tabs().some((x) => x.id === t.id))) noteOpen(key, true);
        else setOpenable((m) => stripHeard(m, key, true));
        return;
      }
      // "unknown" (network error, 5xx, 429): fail closed (TD-112) — hold the follow on the
      // current tab and retry with backoff while the presenter still wants this live tab.
      if (!untrack(() => follow.presenter()?.state?.tab === t.id && active() !== t.id && s.tabs().some((x) => x.id === t.id))) return;
      const misses = (askMisses.get(key) ?? 0) + 1;
      askMisses.set(key, misses);
      clearAskRetry();
      askRetryTimer = setTimeout(() => {
        askRetryTimer = undefined;
        if (gone) return;
        const row = untrack(() => {
          const want = follow.presenter()?.state?.tab;
          return want === t.id && active() !== t.id ? s.tabs().find((x) => x.id === t.id) : undefined;
        });
        if (row) askTab(row);
      }, canOpenRetryMs(misses));
    });
  };
  const follow = createSessionFollow({
    first: p.tab,
    peers: s.peers,
    myPeer: s.myPeer,
    tabs: s.tabs,
    access: (t) => openable().get(openKey(t.board, credential(t).via?.grant)),
    ask: askTab,
    went: () => {
      clearAskRetry();
      askMisses.clear();
      setOpenable(dropAllowed);
    },
    onPicked: (was, seat) =>
      say(
        `Stopped following ${was?.state?.name || "them"}`,
        seat === undefined ? undefined : { label: "Follow again", testid: "session-follow-again", run: () => follow.again(seat, was) },
      ),
  });
  const active = follow.tab;
  createEffect(() => {
    const want = follow.presenter()?.state?.tab;
    const cur = active();
    if (!want || want === cur) {
      clearAskRetry();
      askMisses.clear();
    }
  });
  createEffect(() => {
    const fb = grantFallback();
    if (!fb) return;
    if (follow.board.seat() === undefined || active() !== fb.tab) setGrantFallback(undefined);
  });
  // ---- the strip's details (§8): asked for only for tabs in view, with the credential each
  // opens with; the open tab's from its board. ----
  const keyOf = (t: TabRow) => openKey(t.board, credential(t).via?.grant);
  // By the key each tab has now: a tab's credential can change while the page is open.
  const tabOf = (key: string) => untrack(s.tabs).find((t) => keyOf(t) === key);
  const details = createTabDetails({
    matches: async (key) => {
      const t = tabOf(key);
      if (!t) return undefined;
      const c = credential(t);
      const r = await fetch(`/api/boards/${t.board}/matches`, { headers: { authorization: authHeader(c.token, c.via) } }).catch(() => undefined);
      if (r?.ok) return (((await r.json().catch(() => ({}))) as { matches?: number[] }).matches ?? []).filter((n) => Number.isSafeInteger(n));
      return r && (r.status === 401 || r.status === 403 || r.status === 404) ? "refused" : undefined;
    },
    job: async (key, match) => {
      const t = tabOf(key);
      if (!t) return undefined;
      const c = credential(t);
      return new PlayerApi(t.board, c.token, c.via).job(match).catch(() => undefined);
    },
    preview: (match) => previews.ask(match),
    held: (key, match) => {
      const t = tabOf(key);
      return t ? timelines.candidates(t.board, match)[0]?.tl.duration_s : undefined;
    },
    // A refusal the strip hears, a follow knows too (§6.3); a yes isn't trusted for a follow.
    opened: (key, ok) => setOpenable((m) => stripHeard(m, key, ok)),
  });
  // The session's room is back, so the server is: the tabs that had no answer stop waiting,
  // and a follow held on a transient `canOpen` failure retries immediately (TD-112).
  createEffect(() => {
    if (s.connection().kind !== "live") return;
    details.wake();
    grantFailed.clear();
    if (askMisses.size > 0 || askRetryTimer !== undefined) {
      askMisses.clear();
      clearAskRetry();
      const row = untrack(() => {
        const want = follow.presenter()?.state?.tab;
        return want && want !== active() ? s.tabs().find((x) => x.id === want) : undefined;
      });
      if (row) askTab(row);
    }
  });
  /** Each watched tab's key as it is now (its credential can change: its owner link opened
   * elsewhere), and the tabs in view, as the strip and the Games sheet see them. */
  const keys = new Map<Element, () => string>();
  const inView = new Set<Element>();
  const observer =
    typeof IntersectionObserver === "undefined"
      ? undefined
      : new IntersectionObserver((entries) => {
          for (const e of entries) {
            const key = keys.get(e.target)?.();
            if (!key) continue;
            if (e.isIntersecting) {
              inView.add(e.target);
              details.seen(key);
            } else inView.delete(e.target);
          }
        });
  /** Watch a tab's element: its details load once it's in view. */
  const watch = (el: HTMLElement, t: TabRow) => {
    keys.set(el, () => keyOf(t));
    if (observer) observer.observe(el);
    else details.seen(keyOf(t));
    onCleanup(() => {
      observer?.unobserve(el);
      inView.delete(el);
      keys.delete(el);
    });
  };
  // When this device's known boards change (e.g. an owner link opened or forgotten in another
  // tab, TD-152), ask for any newly keyed in-view tabs immediately rather than waiting for a tick.
  createEffect(
    on(
      known,
      () => {
        for (const el of inView) {
          const key = keys.get(el)?.();
          if (key) details.seen(key);
        }
      },
      { defer: true },
    ),
  );
  // A tab someone is on may change (they load a match there): asked again now and then.
  const occupied = () => new Set(s.tabs().filter((t) => people().has(t.id)).map(keyOf));
  // Not while the page is hidden: nobody sees the strip.
  const againTimer = setInterval(() => {
    if (!document.hidden) details.again(new Set([...inView].map((el) => keys.get(el)!())), untrack(occupied));
  }, 5000);
  onCleanup(() => {
    clearInterval(againTimer);
    observer?.disconnect();
  });
  /** A tab this page can't open (§8: dimmed, "No access" on hover). */
  const unavailable = (t: TabRow) => details.get(keyOf(t))?.kind === "refused" || openable().get(keyOf(t)) === false;
  /** Who is on each tab, by the session's presence (§8: the tabs' dots). */
  const people = createMemo(() => onTabs(s.peers(), s.myPeer()));
  // Stable peer-id list and lookup for the phone Games sheet's Session people rows so presence
  // ticks or Follow/Following toggles update in place without remounting buttons or dropping focus.
  const elsewhereIds = createMemo(
    () => follow.board.elsewhere().map((x) => x.peer.peer),
    undefined,
    { equals: (a, b) => a.length === b.length && a.every((id, i) => id === b[i]) },
  );
  const elsewhereById = createMemo(() => new Map(follow.board.elsewhere().map((x) => [x.peer.peer, x] as const)));
  // Who this person is, for the session's room (§6.1): the name and colour the boards show,
  // once given (the join card asks once per session).
  const [me, setMe] = createSignal<Me | undefined>(hasJoined(p.session) ? loadMe() : undefined);
  createEffect(() => {
    const m = me();
    s.presence({ name: m?.name ?? "", color: m?.color ?? 0, ...follow.wire(), following: follow.presenter()?.peer ?? null });
  });
  // ---- tabs left with changes not sent (TD-101, TD-111): marked on the strip until that board is
  // opened here again and they go, or another tab of this browser empties its stored pending queue.
  // Kept for this browser tab, as what a tab showed is. ----
  const [unsent, setUnsent] = createSignal<ReadonlySet<string>>(loadUnsent(sessionStorage, p.session));
  let unsentRev = 0;
  const left = (board: string, n: number | undefined) => {
    unsentRev++;
    const next = withUnsent(unsent(), board, n);
    if (next === unsent()) return;
    setUnsent(next);
    saveUnsent(sessionStorage, p.session, next);
  };
  /** The open tab's board: its own save status says what it hasn't sent, on any tab of it. */
  const openBoard = () => s.tabs().find((t) => t.id === active())?.board;
  onMount(() => {
    let gone = false;
    let checking = false;
    const recheck = async () => {
      if (gone || checking || document.hidden) return;
      const open = untrack(openBoard);
      const targets = new Set([...untrack(unsent)].filter((b) => b !== open));
      if (targets.size === 0 || typeof indexedDB === "undefined") return;
      const rev = unsentRev;
      checking = true;
      let store: IdbPersist | undefined;
      try {
        store = new IdbPersist(indexedDB);
        const kept = await reconcileUnsent(targets, (b) => store!.pendingCount(b));
        if (gone || rev !== unsentRev) return;
        let next = untrack(unsent);
        for (const b of targets) if (!kept.has(b)) next = withUnsent(next, b, 0);
        if (next === untrack(unsent)) return;
        setUnsent(next);
        saveUnsent(sessionStorage, p.session, next);
      } catch {
        // storage refused or blocked: keep the current marks
      } finally {
        store?.close();
        checking = false;
      }
    };
    const onFocus = () => void recheck();
    const onVis = () => !document.hidden && void recheck();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVis);
    onCleanup(() => {
      gone = true;
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVis);
    });
  });
  const [adding, setAdding] = createSignal(takeAddOnOpen(p.session));
  const [sharing, setSharing] = createSignal(false);
  const [menu, setMenu] = createSignal<{ at: { x: number; y: number }; tab: TabRow }>();
  const [games, setGames] = createSignal(false);
  let gamesOpenEl: HTMLButtonElement | undefined;
  let gamesSheetEl: HTMLElement | undefined;
  let restoreGamesFocus = true;
  const closeGames = (restore = false) => {
    restoreGamesFocus = restore;
    setGames(false);
  };
  const [overflow, setOverflow] = createSignal(false);
  const [allGames, setAllGames] = createSignal<{ x: number; y: number }>();
  const [renaming, setRenaming] = createSignal<RecordId>();
  const opens = new Map<RecordId, () => void>();
  const [dragging, setDragging] = createSignal<RecordId>();

  // Close the phone Games sheet automatically on tab switches or when leaving touch sheet layout.
  createEffect(on(active, () => closeGames(false), { defer: true }));
  onMount(() => {
    const mq = window.matchMedia("(max-width: 700px), (pointer: coarse) and (max-width: 1400px)");
    const onMq = () => {
      if (!mq.matches) closeGames(false);
    };
    mq.addEventListener("change", onMq);
    onCleanup(() => mq.removeEventListener("change", onMq));
  });

  // The open tab: the one asked for while it's live; once it goes (removed here or by a peer),
  // its left neighbour as the strip stood (§7.2); with none asked or live, the first.
  let before: RecordId[] = [];
  createEffect(() => {
    const tabs = s.tabs();
    if (!loaded()) return;
    const cur = active();
    const live = cur !== undefined && tabs.some((t) => t.id === cur);
    const next = live ? cur : cur !== undefined && before.includes(cur) ? neighbourOf(before, cur, tabs) : pickTab(tabs, cur);
    before = tabs.map((t) => t.id);
    // The session's doing, not the user's: a follow goes on (§6.3: both move left).
    if (next !== cur) follow.place(next);
  });
  // The address names the tab being looked at, without adding history (§7.1).
  createEffect(() => {
    if (!loaded()) return;
    const want = sessionUrl(location.origin, p.session, p.token, active());
    if (location.href !== want) replace(want);
  });
  // The address was changed to another tab of this session (a link opened in the page): the
  // user's pick, as from the strip (§6.2). One that isn't a tab leaves the address as it was.
  createEffect(
    on(
      href,
      (h) => {
        const u = parseSessionUrl(h);
        if (!loaded() || u?.session !== p.session || u.token !== p.token || u.tab === untrack(active)) return;
        if (u.tab !== undefined && s.tabs().some((t) => t.id === u.tab)) pick(u.tab);
        else replace(sessionUrl(location.origin, p.session, p.token, untrack(active)));
      },
      { defer: true },
    ),
  );
  // Your boards keeps this session (§7.3): its title and how many games.
  createEffect(() => {
    const t = s.title();
    const r = s.role();
    if (t && r) rememberBoard({ board: p.session, token: p.token, title: t, kind: "session", games: s.tabs().length, edit: s.canEdit() });
  });
  createEffect(() => {
    const t = s.title();
    if (t && !active()) document.title = `${t} · mapcro`;
  });

  const tab = createMemo(() => s.tabs().find((t) => t.id === active()));
  // What the board mounts with. Another board or another credential is a new mount; a rename or
  // reorder of the open tab is not. Reads `known()` reactively (TD-152) and switches to the
  // session grant when needed for following a session-only presenter on a view-only tab (TD-109).
  const mount = createMemo(
    () => {
      const t = tab();
      return t ? { board: t.board, ...credential(t, useGrantFor(t)) } : undefined;
    },
    undefined,
    { equals: (a, b) => a?.board === b?.board && a?.token === b?.token && a?.via?.grant === b?.via?.grant },
  );
  const needSessionGrant = () => {
    const row = untrack(tab);
    if (!row || untrack(follow.board.seat) === undefined || !untrack(follow.board.holds)) return;
    if (untrack(mount)?.via !== undefined) return;
    const failKey = `${row.id} ${row.grant}`;
    if (grantFailed.has(failKey) || grantChecking.has(failKey)) return;
    const grantVia = { session: p.session, grant: row.grant };
    const gKey = openKey(row.board, row.grant);
    if (untrack(openable).get(gKey) === false) {
      grantFailed.add(failKey);
      return;
    }
    grantChecking.add(failKey);
    void canOpen(row.board, p.token, grantVia).then((res) => {
      grantChecking.delete(failKey);
      if (gone) return;
      if (res === "no") {
        grantFailed.add(failKey);
        setOpenable((m) => stripHeard(m, gKey, false));
        return;
      }
      if (res !== "yes") return;
      if (untrack(active) !== row.id || untrack(follow.board.seat) === undefined || !untrack(follow.board.holds)) return;
      setGrantFallback({ tab: row.id, board: row.board, grant: row.grant });
    });
  };

  // ---- the toast (§7.2: "Removed <name>", Undo) ----
  // Its Undo is for the step it names: it keeps where the history was just after that step, and
  // goes once anything else is edited, undone or redone (review 2026-11-12, finding 3).
  // A follow that the user's own pick of a tab stopped offers the way back, as a board's own
  // toast does.
  const toast = createToast();
  const say = (text: string, action?: ToastAction) => toast.show(text, action);
  s.session.onStepSkipped = (which) => say(`Couldn't ${which}: changed elsewhere`);

  // ---- strip edits: each one step in the page's one undo (§7.2) ----
  // A switch waits for the pointer gesture in progress to end (§4.1): a drag released during it
  // lands on the board it began on, which unmounts after.
  // A pointerup can be lost (released outside the window, a focus change): the press then ends
  // when the window loses focus, or when the pointer moves with no button down, so a held switch
  // never waits for some later, unrelated pointerup (review 2026-11-12, finding 5).
  let pressed = false;
  let queued: RecordId | undefined;
  let queuedTimer: ReturnType<typeof setTimeout> | undefined;
  onMount(() => {
    const down = (e: PointerEvent) => (pressed = e.buttons !== 0);
    const up = () => {
      pressed = false;
      const q = queued;
      queued = undefined;
      // After the board's own pointerup handlers have run.
      if (q !== undefined) queuedTimer = setTimeout(() => follow.pick(q), 0);
    };
    const move = (e: PointerEvent) => pressed && e.buttons === 0 && up();
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    window.addEventListener("pointermove", move, true);
    window.addEventListener("blur", up);
    onCleanup(() => {
      clearTimeout(queuedTimer);
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("blur", up);
    });
  });
  const pick = (id: RecordId) => {
    setMenu(undefined);
    // Switching closes the Games sheet and returns to the map (§8).
    closeGames(false);
    if (pressed) return void (queued = id);
    // A switch picked now wins over one held for a press that just ended.
    queued = undefined;
    clearTimeout(queuedTimer);
    follow.pick(id);
  };
  const remove = (t: TabRow) => {
    setMenu(undefined);
    if (s.edit(removeOps(t.id))) {
      const at = history.at();
      say(`Removed ${t.name}`, {
        label: "Undo",
        testid: "session-toast-undo",
        live: () => history.live(at),
        run: () => void history.undoSince(at, SESSION_SIDE),
      });
    }
  };
  // Remove and revoke (§3.7): the grant is withdrawn first, and the tab removed only once that's
  // done (204). The removal is no step in the history: undo would bring back a tab whose grant is
  // gone. Refused, the tab stays and the toast says why (review 2026-11-12, finding 4).
  const revoke = (t: TabRow) => {
    setMenu(undefined);
    withdrawGrant(p.session, p.token, t.grant).then(
      () => {
        s.removeUnmarked(removeOps(t.id));
        say(`Removed ${t.name}`);
      },
      (e) => say(refusal(e)),
    );
  };
  const rename = (t: TabRow, name: string) => void s.edit(renameOps(t, name));
  const move = (t: TabRow, by: number) => {
    setMenu(undefined);
    const i = s.tabs().findIndex((x) => x.id === t.id);
    s.edit(moveOps(s.tabs(), t.id, i + by));
  };
  const dropOn = (target: TabRow) => {
    const id = dragging();
    setDragging(undefined);
    if (!id || id === target.id) return;
    const tabs = s.tabs();
    const from = tabs.findIndex((x) => x.id === id);
    const at = tabs.filter((x) => x.id !== id).findIndex((x) => x.id === target.id);
    s.edit(moveOps(tabs, id, from < tabs.findIndex((x) => x.id === target.id) ? at + 1 : at));
  };
  const add = async (c: AddChoice): Promise<string | undefined> => {
    try {
      const g = await addGrant(p.session, p.token, c.board, c.token, c.view ? "view" : undefined);
      const id = newRecordId();
      const ok = commitGrantedTab({
        id,
        tabs: s.tabs(),
        grant: g,
        localTitle: c.title,
        edit: s.edit,
        withdraw: (grantId) => void withdrawGrant(p.session, p.token, grantId).catch(() => {}),
      });
      if (!ok) return "Failed";
      follow.pick(id);
      return undefined;
    } catch (e) {
      return refusal(e);
    }
  };
  const menuItems = (t: TabRow): MenuItem[] => {
    const i = s.tabs().findIndex((x) => x.id === t.id);
    const items: MenuItem[] = [{ label: "Rename", testid: "tab-rename", run: () => (setMenu(undefined), setRenaming(t.id), opens.get(t.id)?.()) }];
    if (i > 0) items.push({ label: "Move left", testid: "tab-move-left", run: () => move(t, -1) });
    if (i < s.tabs().length - 1) items.push({ label: "Move right", testid: "tab-move-right", run: () => move(t, 1) });
    items.push({ label: "Remove", testid: "tab-remove-menu", run: () => remove(t) });
    items.push({ label: "Remove and revoke", testid: "tab-revoke", run: () => revoke(t) });
    return items;
  };

  // Ctrl+PageUp / Ctrl+PageDown switch tabs, outside fields (§8). Ctrl+Z, Ctrl+Shift+Z and
  // Ctrl+Y walk the one history here, whatever the open tab can do or with none open (§7.2:
  // undo re-links a removed tab wherever focus is); the board leaves them to this.
  onMount(() => {
    const key = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (mod && (k === "z" || k === "y") && !editable(e.target) && !(e.target instanceof HTMLSelectElement)) {
        e.preventDefault();
        if (k === "y" || e.shiftKey) history.redo();
        else history.undo();
        return;
      }
      if (!e.ctrlKey || (e.key !== "PageUp" && e.key !== "PageDown") || editable(e.target)) return;
      const tabs = s.tabs();
      const i = tabs.findIndex((t) => t.id === active());
      const next = tabs[i + (e.key === "PageDown" ? 1 : -1)];
      e.preventDefault();
      if (next) pick(next.id);
    };
    window.addEventListener("keydown", key);
    onCleanup(() => window.removeEventListener("keydown", key));
  });

  const title = () => (
    <div class="board-title session-title">
      <b>
        <InlineEdit
          class="title"
          label="Session title"
          testid="session-title"
          editable={s.canEdit() && !!s.metaId()}
          value={s.title()}
          placeholder="…"
          maxLength={LIMITS.max_title}
          onCommit={(text) => {
            const t = text.trim();
            const id = s.metaId();
            if (t && id && t !== s.title()) s.edit([{ Set: { id, value: { SessionTitle: t } } }]);
          }}
        />
      </b>
      <span data-testid="session-games">
        {s.tabs().length} game{s.tabs().length === 1 ? "" : "s"}
      </span>
    </div>
  );
  const share = () => (
    <Show when={s.canEdit()}>
      <button class="btn primary" data-testid="session-share" onClick={() => setSharing(true)}>
        <ShareIcon />
        Share
      </button>
    </Show>
  );
  /** Under a tab's name: its board's newest match and the tier chip (§8), or "Sandbox". */
  const sub = (t: TabRow) => {
    const d = () => details.get(keyOf(t));
    return (
      <Show when={subLine(d()) || tierChip(d())}>
        <span class="game-sub" data-testid="tab-sub">
          <Show when={subLine(d())}>
            {(l) => (
              <span class="game-line" data-testid="tab-line" data-winner={l().winner ?? ""}>
                <Show when={l().winner}>{(w) => <span class={`game-win ${w()}`} />}</Show>
                {l().text}
              </span>
            )}
          </Show>
          <Show when={tierChip(d())}>
            {(c) => (
              <span class="game-tier" classList={{ replay: c().tier === "replay", busy: c().busy }} data-testid="tab-tier" data-tier={c().tier}>
                {c().text}
              </span>
            )}
          </Show>
        </span>
      </Show>
    );
  };
  /** The dots of the people on a tab (§8), each in their colour, their name on hover. */
  const dots = (t: TabRow) => {
    const on = () => people().get(t.id) ?? [];
    return (
      <Show when={on().length > 0}>
        <span class="game-people" data-testid="tab-people" data-count={on().length}>
          <For each={on().slice(0, 3)}>{(x) => <span class="game-dot" style={{ background: colorOf(x.state!.color) }} title={x.state!.name || "Joining"} />}</For>
          <Show when={on().length > 3}>
            <span class="game-more">+{on().length - 3}</span>
          </Show>
        </span>
      </Show>
    );
  };
  /** A tab's hover text: its name, and "No access" when it can't be opened (§8). */
  const hover = (t: TabRow) => (unavailable(t) ? `${t.name} · No access` : t.name);
  const openMenu = (e: MouseEvent, t: TabRow) => {
    e.preventDefault();
    e.stopPropagation();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setMenu({ at: e.type === "contextmenu" ? { x: e.clientX, y: e.clientY } : { x: r.left, y: r.bottom }, tab: t });
  };
  const nameEdit = (t: TabRow) => (
    <InlineEdit
      class="game-name"
      label="Tab name"
      testid="tab-name"
      editable={renaming() === t.id}
      value={t.name}
      maxLength={LIMITS.max_name}
      bindOpen={(o) => opens.set(t.id, o)}
      onEditing={(on) => {
        if (!on) {
          setRenaming(undefined);
          queueMicrotask(() => {
            if (games() && gamesSheetEl?.isConnected && (!document.activeElement || document.activeElement === document.body)) {
              gamesSheetEl.focus();
            }
          });
        }
      }}
      onCommit={(text) => rename(t, text)}
    />
  );
  // The strip scrolls when its tabs don't fit; "All games (n)" then lists them all (§8).
  let tabsEl: HTMLDivElement | undefined;
  const measure = () => tabsEl && setOverflow(tabsEl.scrollWidth > tabsEl.clientWidth + 1);
  createEffect(() => {
    s.tabs();
    queueMicrotask(measure);
  });
  let allGamesClosed = -Infinity;
  let allGamesPressed = -Infinity;
  const allGamesItems = (): MenuItem[] => s.tabs().map((t) => ({ label: t.name, testid: "all-games-tab", checked: t.id === active(), run: () => pick(t.id) }));
  const strip = () => (
    <nav class="game-strip" data-testid="game-strip" aria-label="Games" data-can-edit={String(s.canEdit())}>
      <div
        class="game-tabs"
        role="tablist"
        ref={(el) => {
          tabsEl = el;
          const ro = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
          ro?.observe(el);
          onCleanup(() => ro?.disconnect());
        }}
      >
        <For each={s.tabs()}>
          {(t) => (
            <div
              class="game-tab"
              classList={{ on: t.id === active(), dragging: dragging() === t.id, unavailable: unavailable(t) }}
              role="tab"
              tabIndex={0}
              aria-selected={t.id === active()}
              aria-label={`Game tab, ${t.name}`}
              title={hover(t)}
              data-testid="game-tab"
              data-tab={t.id}
              data-board={t.board}
              data-key={keyOf(t)}
              ref={(el) => {
                watch(el, t);
                // The open tab is scrolled into view (a switch by key, by a follow, by the list).
                createEffect(() => t.id === active() && el.scrollIntoView?.({ block: "nearest", inline: "nearest" }));
              }}
              draggable={s.canEdit() && renaming() !== t.id}
              onClick={() => renaming() !== t.id && pick(t.id)}
              onKeyDown={(e) => e.key === "Enter" && e.target === e.currentTarget && pick(t.id)}
              onDblClick={() => {
                if (!s.canEdit()) return;
                setRenaming(t.id);
                opens.get(t.id)?.();
              }}
              onContextMenu={(e) => {
                if (!s.canEdit()) return;
                openMenu(e, t);
              }}
              onDragStart={(e) => {
                setDragging(t.id);
                e.dataTransfer?.setData("text/plain", t.id);
              }}
              onDragEnd={() => setDragging(undefined)}
              onDragOver={(e) => dragging() && e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                dropOn(t);
              }}
            >
              <span class="game-main">
                {nameEdit(t)}
                {sub(t)}
              </span>
              {dots(t)}
              <Show when={unsent().has(t.board) && t.board !== openBoard()}>
                <span class="game-unsent" role="img" data-testid="tab-unsent" title="Not sent" aria-label="Not sent" />
              </Show>
              <Show when={s.canEdit()}>
                <button
                  class="game-x"
                  data-testid="tab-remove"
                  aria-label="Remove"
                  title="Remove"
                  onClick={(e) => {
                    e.stopPropagation();
                    remove(t);
                  }}
                >
                  ×
                </button>
              </Show>
            </div>
          )}
        </For>
      </div>
      <Show when={overflow()}>
        <button
          class="btn ghost small all-games"
          data-testid="all-games"
          aria-haspopup="menu"
          aria-expanded={!!allGames()}
          onPointerDown={() => (allGamesPressed = performance.now())}
          onClick={(e) => {
            // This press closed the open list (a press outside it closes it first): it stays closed.
            if (allGamesPressed - allGamesClosed >= 0 && allGamesPressed - allGamesClosed < 100) return;
            const r = e.currentTarget.getBoundingClientRect();
            setAllGames({ x: r.left, y: r.bottom });
          }}
        >
          All games ({s.tabs().length})
        </button>
      </Show>
      <Show when={s.canEdit()}>
        <button class="btn ghost small add-game" data-testid="add-game" onClick={() => setAdding(true)}>
          + Add game
        </button>
      </Show>
    </nav>
  );
  /** On a phone, the header's session title (§8): it opens the Games sheet. */
  const gamesButton = () => (
    <button
      ref={(el) => (gamesOpenEl = el)}
      class="games-open"
      data-testid="games-open"
      aria-haspopup="dialog"
      aria-expanded={games()}
      onClick={() => (games() ? closeGames(true) : (restoreGamesFocus = true, setGames(true)))}
    >
      <span class="games-title">{s.title() || "Games"}</span>
      <span class="games-count">{s.tabs().length}</span>
    </button>
  );
  /** The phone's Games sheet (§8): the tab list, Add game, and each tab's menu. No gesture: a
   * tab is moved with Move left and Move right. */
  const gamesSheet = () => {
    const opener =
      document.activeElement instanceof HTMLElement && document.activeElement !== document.body
        ? document.activeElement
        : gamesOpenEl;
    let sheetEl!: HTMLElement;
    onMount(() => {
      gamesSheetEl = sheetEl;
      sheetEl.focus();
      const onKey = (e: KeyboardEvent) => {
        if (
          e.key !== "Escape" ||
          e.defaultPrevented ||
          renaming() ||
          menu() ||
          modalOpen() ||
          document.querySelector(
            ".ctx-menu, .more-menu, .clear-pop, details.map-layers[open]:not(.p-sheet *), details.pl-source[open], [data-testid=skull-recap]",
          )
        )
          return;
        const t = e.target as HTMLElement | null;
        if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
        e.preventDefault();
        e.stopPropagation();
        closeGames(true);
      };
      window.addEventListener("keydown", onKey);
      onCleanup(() => window.removeEventListener("keydown", onKey));
    });
    onCleanup(() => {
      if (gamesSheetEl === sheetEl) gamesSheetEl = undefined;
      if (!restoreGamesFocus || adding() || sharing() || modalOpen()) return;
      const back = opener?.isConnected ? opener : gamesOpenEl?.isConnected ? gamesOpenEl : undefined;
      back?.focus();
    });
    return (
      <section
        ref={sheetEl}
        class="games-sheet"
        data-testid="games-sheet"
        role="dialog"
        aria-label="Games"
        tabIndex={-1}
      >
        <header class="games-sheet-head">
          <b>Games</b>
          <button class="btn ghost" data-testid="games-close" aria-label="Close" onClick={() => closeGames(true)}>
            ×
          </button>
        </header>
        <div class="games-sheet-body">
          <ul class="games-list" role="tablist">
            <For each={s.tabs()}>
              {(t) => (
                <li
                  class="games-row"
                  classList={{ on: t.id === active(), unavailable: unavailable(t) }}
                  data-testid="games-row"
                  data-tab={t.id}
                  data-key={keyOf(t)}
                  ref={(el) => watch(el, t)}
                >
                  <div
                    class="games-pick"
                    role="tab"
                    tabIndex={0}
                    aria-selected={t.id === active()}
                    aria-label={`Game tab, ${t.name}`}
                    title={hover(t)}
                    data-testid="games-pick"
                    onClick={() => renaming() !== t.id && pick(t.id)}
                    onKeyDown={(e) => e.key === "Enter" && e.target === e.currentTarget && pick(t.id)}
                  >
                    <span class="game-main">
                      {nameEdit(t)}
                      {sub(t)}
                    </span>
                    {dots(t)}
                    <Show when={unsent().has(t.board) && t.board !== openBoard()}>
                      <span class="game-unsent" role="img" data-testid="tab-unsent" title="Not sent" aria-label="Not sent" />
                    </Show>
                  </div>
                  <Show when={s.canEdit()}>
                    <button class="btn ghost games-menu" data-testid="games-menu" aria-label="More" aria-haspopup="menu" onClick={(e) => openMenu(e, t)}>
                      ⋯
                    </button>
                  </Show>
                </li>
              )}
            </For>
          </ul>
          <Show when={!s.tabs().length}>
            <div class="session-empty muted">No games</div>
          </Show>
          <Show when={elsewhereIds().length > 0}>
            <div class="games-people" data-testid="games-people">
              <h3 class="games-people-head">
                Session <small>{elsewhereIds().length}</small>
              </h3>
              <div class="games-people-list">
                <For each={elsewhereIds()}>
                  {(peerId) => {
                    const x = () => elsewhereById().get(peerId);
                    const name = () => x()?.peer.state?.name || "Joining";
                    const color = () => x()?.peer.state?.color ?? 0;
                    const seat = () => x()?.peer.state?.seat ?? undefined;
                    const on = () => seat() !== undefined && follow.board.seat() === seat();
                    return (
                      <Show when={Boolean(x())}>
                        <div class="games-person" data-testid="games-person" data-person={name()} data-tab={x()?.tab.id}>
                          <Avatar name={name()} color={color()} />
                          <span class="games-person-meta">
                            <b class="games-person-name">{name()}</b>
                            <span class="games-person-tab" classList={{ presenting: (x()?.followers ?? 0) > 0 }} data-testid="games-person-tab">
                              {x()?.tab.name}
                              {(x()?.followers ?? 0) > 0 ? " · presenting" : ""}
                            </span>
                          </span>
                          <Show when={x()?.canFollow} fallback={<span class="nofollow">View only</span>}>
                            <button
                              type="button"
                              class="pf-btn games-follow"
                              classList={{ on: on() }}
                              data-testid={`games-follow-${name()}`}
                              aria-pressed={on()}
                              aria-label={`Follow ${name()}`}
                              onClick={() => {
                                const cur = x();
                                const sId = seat();
                                if (on()) {
                                  follow.board.end();
                                } else if (cur && sId !== undefined) {
                                  closeGames(false);
                                  follow.board.begin(sId, cur.peer);
                                }
                              }}
                            >
                              {on() ? "Following" : "Follow"}
                            </button>
                          </Show>
                        </div>
                      </Show>
                    );
                  }}
                </For>
              </div>
            </div>
          </Show>
        </div>
        <Show when={s.canEdit()}>
          <button
            class="btn games-add"
            data-testid="games-add"
            onClick={() => {
              closeGames(false);
              setAdding(true);
            }}
          >
            + Add game
          </button>
        </Show>
      </section>
    );
  };
  const inSession = (): Omit<InSession, "via" | "opened" | "left" | "shown"> => ({
    id: p.session,
    name: () => s.title(),
    history,
    joinKey: p.session,
    title,
    share,
    strip,
    games: gamesButton,
    closeGames: () => closeGames(false),
    canEdit: () => s.canEdit(),
    follow: follow.board,
    me: setMe,
    // The session's own link in the app, on the open tab (§7.1).
    appHref: () => openSessionInAppHref({ session: p.session, token: p.token, ...(active() ? { tab: active()! } : {}) }),
    needSessionGrant,
  });
  // A dead link, not an outdated build: that one reloads, or says Update available, as a board does.
  const closed = () => linkDead(s.connection());
  const revoked = () => {
    const c = s.connection();
    return c.kind === "closed" && c.reason === "revoked";
  };
  const outdated = () => {
    const c = s.connection();
    return c.kind === "closed" && c.reason === "outdated";
  };

  return (
    <>
      <Show
        when={!closed() && mount()}
        keyed
        fallback={
          <div class="app board-app session-app" data-testid="session" data-session={p.session}>
            <header class="top">
              <Wordmark />
              {title()}
              <div class="spacer" />
              {share()}
            </header>
            {strip()}
            <Show when={loaded() && !s.tabs().length}>
              <div class="session-empty muted" data-testid="session-empty">
                No games
              </div>
            </Show>
          </div>
        }
      >
        {(m) => {
          // The strip reads a tab by the key it has now, which can move on from this mount's
          // credential (its owner link opened elsewhere, TD-152, or a TD-109 grant fallback).
          // Track keys this mount wrote `own` details to so leaving releases every stale `own`
          // without clobbering a replacement mount on the same tab.
          const row = untrack(tab);
          const mountKey = openKey(m.board, m.via?.grant);
          const shownKeys = new Set<string>();
          const stripKey = () => (row ? keyOf(row) : mountKey);
          return (
            <div class="session-board" data-testid="session" data-session={p.session}>
              <Board
                board={m.board}
                token={m.token}
                art={p.art}
                session={{
                  ...inSession(),
                  ...(m.via ? { via: m.via } : {}),
                  // Whether this mount's own credential opens: records a refusal or clears a prior
                  // one without caching a stale yes for future follow moves (TD-153). If a TD-109
                  // grant fallback is refused, fall back to the own link without looping.
                  opened: (ok) => {
                    setOpenable((prev) => stripHeard(prev, mountKey, ok));
                    if (!ok && m.via && row && untrack(grantFallback)?.tab === row.id) {
                      grantFailed.add(`${row.id} ${m.via.grant}`);
                      setGrantFallback(undefined);
                    }
                  },
                  // Left: release stale `own` on any previous credential key (TD-152), and ask
                  // about the tab again only when leaving the tab (not when remounting in place).
                  left: (board, n) => {
                    left(board, n);
                    const cur = untrack(stripKey);
                    const stillOnTab = row !== undefined && untrack(active) === row.id;
                    for (const k of new Set([...shownKeys, mountKey])) {
                      if (k !== cur) details.left(k, false);
                    }
                    if (!stillOnTab) details.left(cur, true);
                  },
                  shown: (x) => {
                    const k = untrack(stripKey);
                    shownKeys.add(k);
                    details.shown(k, x);
                  },
                }}
              />
            </div>
          );
        }}
      </Show>
      <Show when={closed()}>
        <DeadLink revoked={revoked()} />
      </Show>
      <Show when={outdated()}>
        <div class="update-banner" role="alert" data-testid="update-available">
          Update available
          <button class="btn small" data-testid="update-reload" onClick={() => location.reload()}>
            Reload
          </button>
        </div>
      </Show>
      <Show when={adding() && s.canEdit()}>
        <AddMenu onAdd={add} onClose={() => setAdding(false)} />
      </Show>
      <Show when={sharing() && s.canEdit()}>
        <ShareDialog board={p.session} token={p.token} role={s.role() === "owner" ? "owner" : "edit"} session onClose={() => setSharing(false)} />
      </Show>
      <Show when={menu()}>
        {(m) => <ContextMenu at={m().at} label={`Game tab, ${m().tab.name}`} testid="tab-menu" items={menuItems(m().tab)} onClose={() => setMenu(undefined)} />}
      </Show>
      <Show when={allGames()}>
        {(at) => <ContextMenu at={at()} label="All games" testid="all-games-list" items={allGamesItems()} onClose={() => ((allGamesClosed = performance.now()), setAllGames(undefined))} />}
      </Show>
      <Show when={games()}>{gamesSheet()}</Show>
      <Toast toast={toast} class="session-toast" testid="session-toast" />
    </>
  );
}

