// One board: the header (title, save status, people), the map with its layers, and the side
// panel. The map is the interface: edits happen on it directly.

import { rosterTeamName, teamName } from "../map/model";
import { type JSX, For, Show, batch, createEffect, createMemo, createResource, createSignal, on, onCleanup, onMount, untrack } from "solid-js";
import type { Callout } from "../gen/Callout";
import { cx } from "../ui/cx";
import { type Me, colorOf, commentsOpen, setCommentsOpen, hasJoined, inkOn, loadColour, loadMe, saveColour, markJoined, rememberBoard, saveMe, takeRename } from "../core/device";
import type { RecordId } from "../gen/RecordId";
import { MapView } from "../map/MapView";
import type { Art } from "../map/pack";
import type { Pt, Viewpoint } from "../map/transform";
import { Wordmark } from "../ui/Wordmark";
import { DeadLink } from "../ui/DeadLink";
import { formatClock, parseClock } from "../core/clock";
import { InlineEdit } from "../ui/InlineEdit";
import { Toast, type ToastAction, createToast } from "../ui/Toast";
import { JoinCard } from "./JoinCard";
import { SceneTree } from "./SceneTree";
import { TopBar } from "./TopBar";
import { createBoardState } from "./state";
import { resetBoardModules, resetVisit } from "./reset";
import type { ObjectiveStatus } from "../gen/ObjectiveStatus";
import type { PeerPresence } from "../gen/PeerPresence";
import {
  FIT,
  type FollowTarget,
  MAX_W,
  MIN_W,
  TRACK_DEFAULT_W,
  TRACK_ZOOM_THRESHOLD_W,
  type ViewRect,
  centerViewOnWorld,
  clampView,
  followable,
  fromViewport,
  locate,
  normalizeSlotKey,
  pickBySeat,
  presenters,
  scenePickOverrides,
  sideOf,
  startFollow,
  toViewport,
  zoomAt,
} from "./follow";
import { CloneDialog, JUST_CLONED } from "./CloneDialog";
import { type MapState, fromTimeline } from "../mapstate/state";
import { playerPlace } from "../mapstate/shown";
import { MapControls } from "../player/MapControls";
import { EventPings, Highlight, Player, PlayerSide, PlayerSwitch, TierChip, TrooperDots } from "../player/Player";
import { createPlayerHost, playbackPresence } from "../player/host";
import type { JobState } from "../player/api";
import { tierOf } from "../match/timeline";
import { ReplayPrompt } from "../player/ReplayPrompt";
import { MarkerTips, TeleporterLink, objHealthScrubLabel } from "../player/Camps";
import { markerStates } from "../player/markerStates";
import { HoverLabels, hoverFromWire, hoverWire, localHover, setRemoteHover } from "../map/HoverLabel";
import { UrnMark } from "../player/Urn";
import { DOOR_R, DoormanDoors, type DragDoor, type PlacingDoor } from "../player/Doors";
import { DeathSkulls } from "../player/Skulls";
import { SkullRecap } from "../player/SkullRecap";
import { HeroCard, type HeroCardSlot } from "../player/HeroCard";
import { beside, opening, paneOf, placeOf } from "../player/panelPlace";
import { type Place, placeToWire } from "../player/layers";
import { recapOf } from "../player/recap";
import { RiftRings } from "../player/Rift";
import { liveLayer } from "../player/layer";
import { clearPauseOverridesOps, hasMoreKeys, isBaselinePlayerState, liveEntityRecordIds, pauseClock } from "../player/live";
import { PlayerTopBar } from "../player/PlayerTopBar";
import { MoreMenu, type MoreRow } from "./MoreMenu";
import { openInAppHref } from "../core/applink";
import { WINDOWS_APP_PORTABLE_URL, appUpdate, desktopAppLinks } from "../player/desktop";
import { downloadBoard } from "../core/boardfile";
import { type DragObjHealth, Layers, calloutOrder } from "./Layers";
import { TOKEN_R, type TokenFrame } from "./Tokens";
import { FRESH_BOARD, randomRosterOps, sceneMatchName, slotPlaceholder } from "./roster";
import { modalOpen } from "../ui/modal";
import { fromScene, sceneRecords } from "../mapstate/scene";
import {
  fromPausedPlayer,
  pauseClockOps,
  pauseHeroOps,
  pauseReviveOps,
  prepareLivePauseEdit,
  preparePausedSceneState,
} from "../mapstate/paused";
import { decodeEdges } from "../mapstate/codec";
import { clearTeamDoorsOps, pickHeroOps, resolveDoorIndex } from "../mapstate/edit";
import { captured } from "../mapstate/build";
import type { More } from "../gen/More";
import type { SceneState } from "../gen/SceneState";
import { HeroPicker } from "./HeroPicker";
import { defaultSplit, project, shiftEdges } from "../map/lanes";
import { FIT_VIEW, clampToDisc, mapToView, viewToWorld, worldToMap, worldToView } from "../map/transform";
import type { WorldPos } from "../gen/WorldPos";
import { slotKey } from "../match/save";
import { newRecordId } from "../wasm/mapcro_wasm.js";
import { ShareDialog } from "./ShareDialog";
import { FeedbackButton } from "../ui/Feedback";
import { Ico } from "../ui/Ico";
import { ShareIcon } from "../ui/ShareIcon";
import { feedbackMatchOf } from "../core/feedback";
import { asksName, rejection, statusView } from "./status";
import type { Reject } from "../gen/Reject";
import { Avatar, EYE, FollowChip, PeopleList, PresentingPill, SessionPeople } from "./Presence";
import { type ClearKind, Toolbar } from "./Toolbar";
import { Palette } from "./Palette";
import { isUnnamed, sceneName } from "./scenes";
import { easedNumber, smoothed } from "./smooth";
import type { Tool } from "./tools";
import { LIMITS } from "../gen/limits";
import type { Via } from "../gen/Via";
import type { SessionFollow } from "../session/follow";
import type { UndoHistory } from "../session/history";
import { loadTabView, playerPart, saveTabView, sceneGone } from "../session/tabview";
import { timelines } from "../player/timelineCache";
import { AddGameOnBoard } from "../session/AddGame";

/** The page's title, as index.html has it: what the tab says with no board open. */
const PAGE_TITLE = "mapcro";

/** `quiet`: the desktop header's look (spec §4b): saved, or a change under 400 ms old, is a 16 px
 * box, the check alone (its word the hover); a problem is the full pill. */
function SaveStatus(p: { state: ReturnType<typeof createBoardState>; rejected: Reject | undefined; dismiss: () => void; quiet?: boolean }) {
  // "Syncing" shows only once a change has waited 400 ms, so quick saves don't flicker; until
  // then the indicator is blank, never "Saved".
  const [slow, setSlow] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  createEffect(() => {
    const syncing = p.state.status().kind === "syncing";
    clearTimeout(timer);
    if (!syncing) setSlow(false);
    else timer = setTimeout(() => setSlow(true), 400);
  });
  onCleanup(() => clearTimeout(timer));
  const v = () => statusView(p.state.status(), p.state.connection(), slow(), p.rejected);
  return (
    <span
      class={cx("save", v().kind === "connecting" ? "syncing" : v().kind === "closed" ? "rejected" : v().kind, p.quiet && (v().kind === "saved" || (v().kind === "syncing" && !v().text)) && "quiet")}
      data-tip={p.quiet && v().kind === "saved" ? v().text : undefined}
      data-testid="save-status" data-state={v().kind} data-connection={p.state.connection().kind} data-can-edit={String(p.state.canEdit())} role="status">
      <Show when={v().kind === "saved"}>
        <svg class="ico glyph" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M5 12.5l4.5 4.5L19 7.5" />
        </svg>
      </Show>
      <Show when={v().kind === "offline"}>
        <svg class="ico glyph" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 3l18 18M8.5 16.5a5 5 0 017 0M5 12.5a10 10 0 015-2.6M14.5 10a10 10 0 014.5 2.5M2 8.8a15 15 0 015.3-3.2M12 5a15 15 0 0110 3.8" />
        </svg>
      </Show>
      <Show when={v().kind === "syncing" && v().text}>
        <svg class="ico glyph spin" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M20 12a8 8 0 11-2.3-5.7M20 4v4h-4" />
        </svg>
      </Show>
      {v().text}
      <Show when={v().kind === "rejected"}>
        {" "}
        <button class="why" data-testid="dismiss-rejection" aria-label="Dismiss" data-tip="Dismiss" onClick={() => p.dismiss()}>
          ×
        </button>
      </Show>
    </span>
  );
}

const avatarLetter = (name: string) => (name.trim()[0] ?? "?").toUpperCase();
/** A hero panel's slot key ("amber-0") as HeroCard takes it. */
const heroCardSlot = (key: string): HeroCardSlot => {
  const [team, n] = key.split("-");
  return { team: team!, slot: Number(n) };
};
/** The peer id a follow has for someone not in this board's room (a session's presenter on
 * another tab, or one just followed onto this tab): no room gives it out, so they are found by
 * seat (follow.ts `locate`). */
const FAR_PEER = -1;
/** Where a hero panel sits until it is placed: the pane's top left (one opened from a token is
 * always placed: beside the token on a desktop, panelPlace.ts `beside`; a step from the last on a phone, `cascade`). */
const HERO_HOME = { left: 12, top: 44 };

/**
 * A board mounted as a session's tab (sessions.md §4.1, §8): the session's header parts and strip
 * replace the board's title and Share, and its undo is the page's one history (§7.2). With
 * `via`, the board is opened through the tab's grant; without, through this device's own link.
 */
export interface InSession {
  /** The session's id: what a tab remembers of its board is kept under it (§4.2). */
  id: string;
  /** The session's title, for a join card on a board that won't say its own. */
  name: () => string;
  via?: Via;
  history: UndoHistory;
  /** The join card shows once per session, not once per tab. */
  joinKey: string;
  title: () => JSX.Element;
  share: () => JSX.Element;
  strip: () => JSX.Element;
  /** The session's role: Share (its own) is the main action, else Clone (spec §4b). */
  canEdit: () => boolean;
  /** Whom this page follows across tabs (sessions.md §6, session/follow.ts). */
  follow: SessionFollow;
  /** Who this person is, as the join card just took it: the session's room is told too
   * (§6.1; someone who joined before is known to the session from the device). */
  me: (m: Me) => void;
  /** This tab's board answered: it opened, or the server refused it for good (§6.3). */
  opened: (ok: boolean) => void;
  /** This board was left with `unsent` changes not sent (TD-101: the strip marks the tab). */
  left: (board: string, unsent: number | undefined) => void;
  /** On a phone, the header's session title: it opens the Games sheet (sessions.md §8). */
  games: () => JSX.Element;
  /** Dismiss the phone Games sheet on mode, scene, sheet, or layout switches. */
  closeGames: () => void;
  /** What this board shows of its match, for the strip's details (§8): no request for the open tab. */
  shown: (s: { match: string | undefined; tier: "replay" | "summary" | undefined; job: JobState | undefined; duration: number | undefined }) => void;
  /** The session's "Open in app" (its mapcro:// link, on this tab), where the app's download shows. */
  appHref: () => string | undefined;
  /** TD-109: this tab mounted through the device's own link (`!via`) while following a session
   * presenter who is only followable via session role on this view-only tab; ask the session to
   * reopen this tab through its grant while following so the server stamps `session_role`. */
  needSessionGrant?: () => void;
  /** TD-109: set only on a temporary `grantFallback` mount, which unmounts immediately when a
   * follow ends so own edit access returns; hands the follow-ended toast to `SessionView` so it
   * survives the remount. */
  onFallbackFollowToast?: (text: string, seat: number | undefined, was: PeerPresence | undefined) => void;
}

export function Board(p: { board: string; token: string; art: Art; session?: InSession }) {
  // Fixed for the mount: another tab, or another credential, is a new mount (SessionView).
  const inSession = p.session;
  const via = inSession?.via;
  const history = inSession?.history;
  const state = createBoardState(p.board, p.token, {
    ...(via ? { via } : {}),
    ...(history ? { onEdit: () => history.edited(p.board) } : {}),
    ...(inSession ? { onLeft: (unsent: number | undefined) => inSession.left(p.board, unsent) } : {}),
  });
  /** The session's follow, in a session: it outlives this mount (sessions.md §6). */
  const across = inSession?.follow;
  if (history) onCleanup(history.attach(p.board, { canUndo: () => state.canUndo(), canRedo: () => state.canRedo(), undo: () => state.undo(), redo: () => state.redo() }));
  const undo = () => (history ? void history.undo() : state.undo());
  const redo = () => (history ? void history.redo() : state.redo());
  const canUndo = () => (history ? history.canUndo() : state.canUndo());
  const canRedo = () => (history ? history.canRedo() : state.canRedo());
  const joinKey = inSession?.joinKey ?? p.board;
  // What this tab showed when it was last left (sessions.md §4.2): this board's own, or nothing.
  const remembered = inSession ? loadTabView(sessionStorage, inSession.id, p.board) : undefined;
  const [me, setMe] = createSignal<Me | undefined>(loadMe());
  const [joined, setJoined] = createSignal(hasJoined(joinKey) && !!loadMe());
  const [viewpoint, setViewpoint] = createSignal<Viewpoint>(remembered?.viewpoint ?? "amber");
  const [sceneId, setSceneId] = createSignal<RecordId | undefined>(remembered?.scene);
  const [tool, setTool] = createSignal<Tool>("select");
  // The palette colour for Draw, Arrow, Comment and Laser: per person, per board.
  const [ink, setInkSignal] = createSignal(loadColour(p.board) ?? loadMe()?.color ?? 1);
  const setInk = (i: number) => {
    setInkSignal(i);
    saveColour(p.board, i);
  };
  const toast = createToast();
  const say = (text: string, action?: ToastAction) => toast.show(text, action);
  state.session.onStepSkipped = (which) => say(`Couldn't ${which}: changed elsewhere`);
  const [overlay, setOverlay] = createSignal<SVGSVGElement>();
  const [dialog, setDialog] = createSignal<"share" | "clone">();
  // ---- Player (spec §6b): a board with a match opens on it; its preview drives the map ----
  const player = createPlayerHost(p.board, p.token, via, playerPart(remembered));
  // Player draws a match this page already holds once the board's document is on screen: in
  // the page and a frame painted (or 100 ms on, where frames don't come: a hidden tab). In the
  // same task the timeline's first render would hold that frame back (sessions.md §10 phase 3).
  const documentDrawn = new Promise<void>((ok) =>
    createEffect(() => {
      if (state.metaId() === undefined) return;
      requestAnimationFrame(() => setTimeout(ok));
      setTimeout(ok, 100);
    }),
  );
  onMount(() => void player.init(documentDrawn));
  // The link refused for good (revoked, withdrawn): nothing this page holds of the board's own
  // replays is drawn for it again. (The fetched replay is every board's, by match.)
  createEffect(() => {
    if (state.connection().kind !== "closed") return;
    timelines.dropBoard(p.board);
    resetVisit(p.board);
  });
  const inPlayer = () => player.mode() === "player";
  // Dismiss a stale "Saved scene … · Back to replay" toast once back in Player.
  createEffect(() => {
    if (inPlayer() && untrack(toast.current)?.action?.label === "Back to replay") {
      toast.clear();
    }
  });
  /** The match open in Player, or the saved scene's source in Scenes, for the feedback form (spec §11a). */
  const feedbackMatch = () => feedbackMatchOf(inPlayer(), player.matchId(), player.tl(), player.t(), scene()?.scene.source);
  // Player draws the match alone, an empty map while there's no timeline (review finding 7).
  // Player's state, on its three clocks (mapstate/state.ts; TD-50).
  const matchState = fromTimeline({ tl: player.tl, t: player.t, markers: () => p.art.model.markers });
  const liveScene = liveLayer(state, player, p.board, inPlayer);
  /** Where annotation goes: the scene, or in Player the match's live layer, never a fallback. */
  const annScene = () => (inPlayer() ? liveScene() : scene()?.id);
  // Problems the session reports: rejections show in the save status until dismissed; local
  // refusals (nothing to undo, couldn't save locally) are a toast.
  const [seenProblems, setSeenProblems] = createSignal(0);
  let toasted = 0;
  const rejected = createMemo(() => {
    const ps = state.problems().slice(seenProblems());
    for (let i = ps.length - 1; i >= 0; i--) {
      const r = rejection(ps[i]!);
      if (r) return r;
    }
    return undefined;
  });
  createEffect(() => {
    const ps = state.problems();
    for (const pr of ps.slice(toasted)) if (!rejection(pr) && !pr.startsWith("protocol error")) say(pr[0]!.toUpperCase() + pr.slice(1).split(":")[0]!);
    toasted = ps.length;
  });
  const [justCloned, setJustCloned] = createSignal(sessionStorage.getItem(JUST_CLONED) === p.board);
  if (justCloned()) sessionStorage.removeItem(JUST_CLONED);

  const scene = createMemo(() => {
    const all = state.scenes();
    return all.find((s) => s.id === sceneId()) ?? all[0];
  });

  // ---- view and follow (spec §8): following mirrors a presenter's scene and viewport; any
  // change you make to what you see stops it, and following again is one click ----
  const [view, setView] = createSignal<ViewRect>(remembered?.view ? clampView(remembered.view) : FIT);
  /** Camera-tracked hero slot key ("amber-0"), driving the presenter's viewport (spec #16). */
  const [trackedHero, setTrackedHero] = createSignal<string | undefined>();
  let trackGlide: { from: ViewRect; targetW: number; t0: number; duration: number } | undefined;
  let trackRaf = 0;
  let trackPendingZoom = false;
  let lastTrackedViewPt: Pt | undefined;
  let lastTrackedKey: string | undefined;
  let lastTrackedVp: Viewpoint | undefined;
  let localDraggingSlots: Set<string> | undefined;
  const stopTracking = () => {
    cancelAnimationFrame(trackRaf);
    trackRaf = 0;
    trackGlide = undefined;
    trackPendingZoom = false;
    lastTrackedViewPt = undefined;
    lastTrackedKey = undefined;
    lastTrackedVp = undefined;
    setTrackedHero(undefined);
  };
  onCleanup(() => cancelAnimationFrame(trackRaf));
  if (inSession) {
    // A remembered scene that's gone takes its viewport and side with it: the board opens on
    // its first scene, fitted, as it would cold (§4.2). Checked once, when the board has caught
    // up with the server, never against its stored copy: that may still hold a scene deleted
    // since, and may not yet hold one made just before the page was left (it is saved lazily).
    // Offline, what this device holds stands. A scene the user picked meanwhile is left alone,
    // with its viewport.
    let checked = remembered?.scene === undefined;
    createEffect(() => {
      const all = state.scenes();
      if (checked || !all.length || !state.current()) return;
      checked = true;
      if (!sceneGone(remembered!, (id) => all.some((x) => x.id === id), untrack(sceneId))) return;
      batch(() => {
        setSceneId(undefined);
        setView(FIT);
        setViewpoint("amber");
      });
    });
    // Remembered as the tab is left, and as the page goes (a reload keeps it). A board left
    // before it loaded keeps what it remembered before; Player's part likewise (`remember`).
    const keep = () => {
      const at = untrack(scene)?.id;
      if (at === undefined) return;
      saveTabView(sessionStorage, inSession.id, {
        ...player.remember(),
        board: p.board,
        at: Date.now(),
        scene: at,
        view: untrack(view),
        viewpoint: untrack(viewpoint),
      });
    };
    window.addEventListener("pagehide", keep);
    onCleanup(() => {
      window.removeEventListener("pagehide", keep);
      keep();
    });
  }
  const [following, setFollowing] = createSignal<number | undefined>();
  // Whom the follow is on, by seat as well as peer id: peer ids are per connection, so after a
  // reconnect (a server restart: every deploy) the presenter is found again by seat (spec §8).
  let target: FollowTarget | undefined;
  /** The seat whose follow ended with "Presenter left" (TD-36): cleared on any user follow or
   * override (`stopFollowing`); if untouched and that seat comes back, re-follows cleanly. */
  let lostSeat: { seat: number; was: PeerPresence | undefined } | undefined;
  /** The presenter's presence: live, or the last seen while waiting for them to come back. */
  const [followedNow, setFollowedNow] = createSignal<PeerPresence | undefined>();
  const followed = () => (following() === undefined ? undefined : followedNow());
  /** Looks for a presenter who's away again when its wait ends. */
  const [recheck, setRecheck] = createSignal(0);
  let recheckTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(recheckTimer));
  /** The join the followed peer id is from: on an earlier one, the id names nobody now. */
  const [followJoin, setFollowJoin] = createSignal(0);
  /** The followed peer, while its id is from this join (the people list and presenters). */
  const followingHere = () => (followJoin() === state.joined().n ? following() : undefined);
  /** What our presence last said we follow, so it's sent on change only. */
  let told: number | null = null;
  const tell = (peer: number | null) => {
    if (told === peer) return;
    told = peer;
    state.presence({ following: peer });
  };
  const nameOfPeer = (x: PeerPresence | undefined) => x?.state?.name || "them";
  /** `was`: their presence when last seen ("Follow again"), shown while they're looked for. */
  const follow = (peer: number, seat?: number, was?: PeerPresence, wasJoin?: number) => {
    lostSeat = undefined;
    stopTracking();
    const joins = state.joined().n;
    const begun = startFollow(peer, seat, state.peerList(), joins, wasJoin ?? joins, state.myPeer(), Date.now());
    target = begun.target;
    setFollowJoin(begun.seen ? joins : 0);
    setFollowedNow(begun.seen ?? was);
    setFollowing(begun.seen ? begun.seen.peer : peer);
    // Not `peer` if that id is someone else now: the effect below says whom, once found.
    tell(begun.seen ? begun.seen.peer : null);
    toast.clear();
    // In a session the follow crosses tabs, by seat (someone without one is followed here only).
    across?.begin(begun.target.seat, begun.seen ?? was);
  };
  /** `why`: your own change stopped it, and you keep what you were seeing with it (operator
   * 2026-11-11); none (the Stop button): your own layers and Vision come back. */
  const stopFollowing = (why?: string) => {
    // Any explicit stop or view override cancels post-"Presenter left" auto-reattach (TD-36).
    lostSeat = undefined;
    const was = followed();
    const wasSeat = target?.seat ?? was?.state?.seat ?? undefined;
    const wasJoin = target?.joins;
    if (following() === undefined) return;
    target = undefined;
    setFollowing(undefined);
    player.forget(why ? "keep" : "restore");
    tell(null);
    across?.end();
    if (why && was) {
      const text = `Stopped following ${nameOfPeer(was)}`;
      if (inSession?.onFallbackFollowToast) inSession.onFallbackFollowToast(text, wasSeat, was);
      else say(text, { label: "Follow again", run: () => follow(was.peer, wasSeat, was, wasJoin) });
    }
  };
  // The session follows someone who is in it (the follow crossed to this tab with them, or
  // "Follow again" after a tab was picked): this board follows them here, found in its room by
  // seat. A follow on someone who isn't in the session ends with the board's mount, as it
  // always did.
  if (across) {
    let heldSeat = untrack(() => across.seat());
    createEffect(() => {
      const seat = across.seat();
      const holds = across.holds();
      const prev = heldSeat;
      heldSeat = seat;
      if (seat !== undefined && holds && (untrack(following) === undefined || target?.seat !== seat)) {
        untrack(() => follow(FAR_PEER, seat, across.was()));
      } else if (seat === undefined && prev !== undefined && untrack(following) !== undefined && target?.seat === prev) {
        untrack(() => stopFollowing());
      }
    });
  }
  // TD-36: if "Presenter left" fired (e.g. a backgrounded presenter's reconnect exceeded REJOIN_MS)
  // and the follower hasn't explicitly stopped or overridden their view, re-attach once that seat
  // returns. Zero timers: driven purely by peer presence updates.
  createEffect(() => {
    const peers = state.peerList();
    if (!lostSeat || untrack(following) !== undefined) return;
    const back = pickBySeat(peers, lostSeat.seat, state.myPeer());
    if (!back) return;
    const { seat } = lostSeat;
    lostSeat = undefined;
    untrack(() => follow(back.peer, seat, back));
  });
  createEffect(() => {
    recheck();
    across?.seat();
    const f = following();
    if (f === undefined || !target) return;
    const now = Date.now();
    // While the session presenter is on an unavailable tab, never let an unstamped board-only
    // editor on this tab hijack the follow (TD-110).
    const at =
      across?.noAccess() && across.holds()
        ? ({ kind: "wait", until: now } as const)
        : locate(target, state.peerList(), state.myPeer(), state.joined(), now);
    if (at.kind !== "here" && across?.holds()) {
      // TD-109: when opened via own link (`!via`) on a view-only tab, the server doesn't stamp
      // `session_role` on peers here. If the followed session seat is present as a non-followable
      // viewer, ask SessionView to switch this tab to its session grant while following.
      if (
        inSession &&
        !via &&
        target.seat != null &&
        state.connection().kind === "live" &&
        state.peerList().some((p) => p.peer !== state.myPeer() && p.state?.seat === target!.seat && !followable(p))
      ) {
        inSession.needSessionGrant?.();
      }
      // Not in this board's room, but in the session's: on another tab (the session moves this
      // page there, or the chip says No access), or on their way into this one. The follow
      // holds, showing what they showed here; once the session loses them too, the wait for a
      // reconnect starts from then: no `lostAt` while held, so the wait below stamps it at the
      // moment `holds()` turns false (a stamp from here goes stale on a quiet board, and a blip
      // of the presenter's connection would end the follow at once).
      target = { peer: FAR_PEER, seat: target.seat, joins: state.joined().n };
      clearTimeout(recheckTimer);
      tell(null);
      // Who they are, as the session's room has them; nothing of what their pointer was on.
      const seen = across.was();
      if (seen) setFollowedNow(seen);
      return;
    }
    if (at.kind === "gone") {
      const lost = target.seat !== undefined ? { seat: target.seat, was: untrack(followed), wasJoin: target.joins } : undefined;
      target = undefined;
      lostSeat = lost ? { seat: lost.seat, was: lost.was } : undefined;
      setFollowing(undefined);
      player.forget("restore");
      tell(null);
      across?.end();
      if (inSession?.onFallbackFollowToast) {
        inSession.onFallbackFollowToast("Presenter left", lost?.seat, lost?.was);
      } else {
        say(
          "Presenter left",
          lost
            ? {
                label: "Follow again",
                run: () => follow(FAR_PEER, lost.seat, lost.was, lost.wasJoin),
              }
            : undefined,
        );
      }
      return;
    }
    if (at.kind === "wait") {
      // Away, maybe reconnecting: keep showing what they showed, and look again at the end.
      target.lostAt ??= now;
      // An id from an earlier join may be someone else's now: say we follow nobody meanwhile.
      if (target.joins !== state.joined().n) tell(null);
      clearTimeout(recheckTimer);
      recheckTimer = setTimeout(() => setRecheck((n) => n + 1), at.until - now + 1);
      return;
    }
    const x = at.peer;
    const joins = state.joined().n;
    target = { peer: x.peer, seat: x.state?.seat ?? target.seat, joins };
    setFollowJoin(joins);
    setFollowedNow(x);
    tell(x.peer);
    if (x.peer !== f) {
      // Found again on another connection: follow it there (the effect runs again on it).
      setFollowing(x.peer);
      return;
    }
    const s = x.state!;
    // A presenter in Player is on the live layer, which isn't a scene to flip to.
    if (s.scene && s.scene !== sceneId() && state.scenes().some((x) => x.id === s.scene)) setSceneId(s.scene);
    // The presenter's side too: their map turned the same way (older peers: Amber).
    const side = sideOf(s.view);
    if (side && side !== viewpoint()) setViewpoint(side);
    setView(fromViewport(s.view, side ?? viewpoint()));
    // Player too: the presenter's mode, match and playback (spec §6b), and the registry's view
    // state (map layers, Vision, panels, events filters).
    player.mirror(s);
  });
  // A change of your own to a view-state key that stops following (the registry's `stop`
  // keys: the map layers, Vision) stops it here.
  player.onStop(() => stopFollowing("changed map view"));
  createEffect(() => state.presence({ view: toViewport(view(), viewpoint()) }));
  createEffect(() => state.presence({ layers: player.layersWire() }));
  playbackPresence(player, (playback) => state.presence(playback ? { playback } : ({ playback: undefined } as never)));
  // The map's hover label (spec §8): yours goes out as a key alone; a presenter's shows here,
  // in their colour, worded from this board's own state (yours wins while you hover).
  createEffect(() => state.presence({ hover: hoverWire(localHover()) }));
  createEffect(() => {
    const x = followed();
    const r = hoverFromWire(x?.state?.hover);
    setRemoteHover(r && x ? { ref: r, name: x.state!.name || "them", color: colorOf(x.state!.color) } : undefined);
  });
  onCleanup(() => setRemoteHover(undefined));
  /** Your own flip changes what you see, so it stops following; you keep the side you chose. */
  const flipSide = () => {
    batch(() => {
      stopFollowing("flipped");
      setViewpoint(viewpoint() === "amber" ? "sapphire" : "amber");
    });
  };
  /** Picking a scene shows it: in Player that means Sandbox, on that scene (review: scenes
   * picked in Player never showed). Followers follow, as they follow the mode. */
  const pickScene = (id: RecordId) => {
    const overrides = scenePickOverrides(id, scene()?.id, inPlayer());
    batch(() => {
      // Also when not in Player: picked while the tab's match is still on its way, the scene stays.
      player.setMode("sandbox");
      userFlip(id, overrides);
    });
  };
  /** A scene saved from the replay: shown (its drawings moved into it), with a toast to go back. */
  const savedScene = (id: RecordId, bare?: boolean) => {
    pickScene(id);
    const n = state.scenes().findIndex((s) => s.id === id) + 1;
    say(bare ? "Saved without builds" : n ? `Saved scene ${n}` : "Scene saved", {
      label: "Back to replay",
      run: () =>
        batch(() => {
          stopFollowing("changed the playback");
          player.setMode("player");
        }),
    });
  };
  const userFlip = (id: RecordId, forceStop = false) => {
    const overrides = forceStop || scenePickOverrides(id, scene()?.id, inPlayer());
    batch(() => {
      if (overrides) stopFollowing("flipped the scene");
      setSceneId(id);
    });
  };
  const userView = (v: ViewRect, why: string) => {
    cancelAnimationFrame(gliding);
    batch(() => {
      stopFollowing(why);
      setView(clampView(v));
    });
  };
  /** Glide the view to `to` (an ease-out over GLIDE_MS); any pan or zoom of yours cuts it. */
  const GLIDE_MS = 360;
  let gliding = 0;
  const glideView = (to: ViewRect) => {
    cancelAnimationFrame(gliding);
    const from = view();
    const t0 = performance.now();
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / GLIDE_MS);
      const e = 1 - (1 - k) ** 3;
      setView(clampView({ x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, w: from.w + (to.w - from.w) * e }));
      if (k < 1) gliding = requestAnimationFrame(step);
    };
    gliding = requestAnimationFrame(step);
  };
  onCleanup(() => cancelAnimationFrame(gliding));

  // ---- hero focus (operator, 2026-11-09: "when I click on a hero, it should focus them"): a
  // click on a hero's portrait (either top bar) pans a zoomed-in view to
  // centre it, pings its spot (everyone sees the ping), and flashes its token. Following
  // someone, the view stays theirs: only the ping and the flash. A hero with nowhere on the
  // map (not placed; in Player, dead or not in the match at t) gets nothing. ----
  /** Where a roster slot's hero stands now: in Player where the viewer's frame draws it (its
   * ghost, under Last seen), else the scene's token, dead or alive, once placed. */
  const heroAt = (team: string, n: number): WorldPos | undefined => {
    const key = slotKey(team, n);
    return inPlayer() ? playerPlace(mapState(), key, player.shown()) : (sceneState.hero(key).last() ?? undefined);
  };
  let pingAt: ((w: WorldPos) => void) | undefined;
  // The top bar's hero menu, opened from a token on the map too (feedback #53); unset in Player.
  let heroMenu: ((player: RecordId, at: { x: number; y: number }, fromToken?: boolean) => void) | undefined;
  const [focused, setFocused] = createSignal<{ slot: string; n: number }>();
  let focusN = 0;
  let unflash: ReturnType<typeof setTimeout> | undefined;
  const focusHero = (team: string, n: number) => {
    const w = heroAt(team, n);
    if (!w) return;
    const v = view();
    if (following() === undefined && trackedHero() === undefined && v.w < FIT_VIEW.w - 0.5) {
      const c = worldToView(w, viewpoint());
      glideView({ x: c.x - v.w / 2, y: c.y - v.w / 2, w: v.w });
    }
    pingAt?.(w);
    setFocused({ slot: `${team}-${n}`, n: ++focusN });
    clearTimeout(unflash);
    unflash = setTimeout(() => setFocused(undefined), 1200);
  };
  onCleanup(() => clearTimeout(unflash));
  /** A build-order row: the replay to that moment, as a scrub does (following stops). */
  const seekMatch = (t: number) => {
    batch(() => {
      stopFollowing("changed the playback");
      if (inPlayer()) beforePauseSeek(player.t(), t);
      player.control.seek(t);
    });
  };
  /** The death recap opened from a skull on the map (SkullRecap.tsx): the host's, so followers
   * open it too; gone with the match. */
  const skullRecap = player.skullRecap;
  const setSkullRecap = player.setSkullRecap;
  /** The hero panels opened from tokens on the map (HeroCard.tsx, #37): the host's, so followers
   * open and place them too; gone with the match. In the page by slot, so bringing one to the
   * front (its z-index) never moves it in the DOM mid-press; back to front in the host's list. */
  // Only those with a player in the match: a slot it hasn't (a presenter's from a newer client)
  // has no panel, so it neither takes Escape nor keeps the recap from it.
  const heroesShown = createMemo(() => player.heroPanels().filter((h) => player.tl()?.players.some((q) => slotKey(q.team, q.slot) === h.slot)));
  const heroSlots = createMemo(() => heroesShown().map((h) => h.slot).sort(), undefined, { equals: (a, b) => a.join() === b.join() });
  const heroPanel = (slot: string) => player.heroPanels().find((h) => h.slot === slot);
  const heroZ = (slot: string) => 8 + Math.max(0, heroesShown().findIndex((h) => h.slot === slot));
  const openHero = (team: string, slot: number, token?: Element) => {
    // The pane the panels are placed in: the board area on a desktop (#40), the map on a phone.
    const el = boardEl?.isConnected ? boardEl : mapEl;
    const measure = () => (el && paneOf(el, el.parentElement?.querySelectorAll(".map-controls > *") ?? [])) || { w: 1, h: 1, top: 0, bottom: 0 };
    const key = slotKey(team, slot);
    // On a desktop, a new panel opens beside the token clicked (#48); on a phone (and one open
    // already, which only comes to the front), a step from the last.
    if (!token || !el || el !== boardEl || player.heroPanels().some((h) => h.slot === key)) {
      player.openHeroPanel(key, opening(player.heroPanels().map((h) => h.at), measure()));
      return;
    }
    const cards = () => [...el.querySelectorAll<HTMLElement>(".hero-panel")];
    const besideToken = (w: number, h: number) => {
      const pane = measure();
      const at = el.getBoundingClientRect();
      const t = token.getBoundingClientRect();
      const open = cards().filter((c) => c.dataset.slot !== key).map((c) => {
        const r = c.getBoundingClientRect();
        return { left: r.left - at.left, top: r.top - at.top };
      });
      return placeOf(beside({ left: t.left - at.left, top: t.top - at.top, right: t.right - at.left, bottom: t.bottom - at.top }, w, h, pane, open), w, h, pane);
    };
    // Its size is known once it is in: open it the size of another (or about a panel's), then
    // on the next frame, unless it was moved meanwhile, put it beside the token at its own size.
    const like = cards()[0]?.getBoundingClientRect();
    const first = besideToken(like?.width ?? 256, like?.height ?? 360);
    player.openHeroPanel(key, first);
    const same = (a: Place | undefined, b: Place | undefined) => JSON.stringify(placeToWire(a) ?? null) === JSON.stringify(placeToWire(b) ?? null);
    requestAnimationFrame(() => {
      const card = cards().find((c) => c.dataset.slot === key);
      if (!card || !token.isConnected || !same(player.heroPanels().find((h) => h.slot === key)?.at, first)) return;
      const r = card.getBoundingClientRect();
      const at = besideToken(r.width, r.height);
      if (!same(at, first)) player.placeHeroPanel(key, at);
    });
  };
  const hasRecap = (slot: string, t: number) => !!recapOf(player.tl()?.players.find((q) => slotKey(q.team, q.slot) === slot), t);
  /** In a scene, the open match's in-game name for a slot (spec §6b "Names"); a typed one wins. */
  const matchName = (team: string, n: number) => sceneMatchName(player.tl(), scene()?.scene.source, player.playerName, team, n);
  // The scene's state behind the interface Player's has (mapstate/scene.ts; map-state phases 4–5).
  const sceneState = fromScene(
    sceneRecords(
      state,
      () => scene()?.id,
      () => (slot) => {
        const [team, n] = slot.split("-");
        return matchName(team!, Number(n));
      },
      () => scene()?.scene.source?.tier,
      () => scene()?.scene.source?.t,
      () => p.art.model.markers,
    ),
  );
  /** Player's paused overlay: passes through `matchState` while playing, layers `liveScene` edits while paused. */
  const pausedMapState = fromPausedPlayer(
    matchState,
    state,
    liveScene,
    () => !player.playback().playing,
    () => pauseClock(player.t()),
    () => p.art.model.markers,
  );
  /** The frame the map draws (map-state spec §6): Player's (with paused overrides), or the open scene's. */
  const mapState = (): MapState => (inPlayer() ? pausedMapState : sceneState);
  /** The scene targeted by entity edits (tokens, objectives, waves, doorways): liveScene in Player, active scene in Sandbox. */
  const activeEditScene = () => (inPlayer() ? liveScene() : scene()?.id);
  const currentPauseClock = () => (inPlayer() && !player.playback().playing ? pauseClock(player.t()) : undefined);
  /** What the hero tokens draw: the frame and the viewer's choices over it. */
  const tokenFrame: TokenFrame = {
    ms: mapState,
    player: inPlayer,
    shown: player.shown,
    smooth: () => inPlayer() && player.continuous(),
    pausedEdit: () => pausedEditable(),
    pauseClock: currentPauseClock,
  };

  // ---- hero camera tracking (spec #16): smooth entry/re-sight glide + synchronous lock, free
  // zooming without breaking tracking, strict FOW anti-leak via playerPlace ----
  const remoteTrackedPos = (key: string): WorldPos | undefined => {
    const sc = activeEditScene();
    if (!sc) return undefined;
    const myClock = inPlayer() ? currentPauseClock() : undefined;
    if (inPlayer() && myClock === undefined) return undefined;
    const slot = state.roster().find((s) => slotKey(s.slot.team, s.slot.slot) === key);
    if (!slot) return undefined;
    const pl = state.playersIn(sc).find((x) => x.state.slot === slot.id);
    if (!pl) return undefined;
    for (const peer of state.peerList()) {
      const s = peer.state;
      if (!s?.drag || s.scene !== sc) continue;
      if (inPlayer()) {
        if (!s.playback || s.playback.playing || pauseClock(s.playback.t) !== myClock) continue;
      }
      if (s.drag.id === pl.id) return s.drag.pos;
      if (s.drag_group?.includes(pl.id)) {
        const lead = state.records[s.drag.id];
        const leadPs = lead && "PlayerState" in lead.record ? lead.record.PlayerState : undefined;
        let from = leadPs?.pos;
        if (inPlayer() && leadPs && !leadPs.placed) {
          const leadSlot = state.roster().find((x) => x.id === leadPs.slot);
          if (leadSlot) {
            const lh = mapState().hero(slotKey(leadSlot.slot.team, leadSlot.slot.slot));
            from = lh.pos() ?? lh.last() ?? from;
          }
        }
        const myBase = inPlayer() && !pl.state.placed ? (mapState().hero(key).pos() ?? mapState().hero(key).last() ?? pl.state.pos) : pl.state.pos;
        if (from) return clampToDisc({ x: myBase.x + (s.drag.pos.x - from.x), y: myBase.y + (s.drag.pos.y - from.y) });
      }
    }
    return undefined;
  };
  /** World position of the tracked hero. In Player, strictly from `playerPlace` (zero FOW leak). */
  const trackedWorldPos = createMemo((): WorldPos | undefined => {
    const key = trackedHero();
    if (!key) return undefined;
    if (inPlayer()) return remoteTrackedPos(key) ?? playerPlace(mapState(), key, player.shown());
    return remoteTrackedPos(key) ?? sceneState.hero(key).last() ?? undefined;
  });
  const isTrackable = (key: string): boolean => (inPlayer() ? mapState().hero(key).present() : sceneState.hero(key).last() != null);
  const stepTrackGlide = (now: number) => {
    trackRaf = 0;
    const g = trackGlide;
    const key = untrack(trackedHero);
    if (!g || !key) {
      trackGlide = undefined;
      return;
    }
    if (localDraggingSlots?.has(key)) {
      trackGlide = undefined;
      return;
    }
    const pos = untrack(trackedWorldPos);
    if (!pos) {
      trackGlide = undefined;
      return;
    }
    const vp = untrack(viewpoint);
    const k = Math.min(1, (now - g.t0) / g.duration);
    const e = 1 - (1 - k) ** 3;
    const goal = centerViewOnWorld(pos, g.targetW, vp);
    setView(
      clampView({
        x: g.from.x + (goal.x - g.from.x) * e,
        y: g.from.y + (goal.y - g.from.y) * e,
        w: g.from.w + (goal.w - g.from.w) * e,
      }),
    );
    if (k < 1) {
      trackRaf = requestAnimationFrame(stepTrackGlide);
    } else {
      trackGlide = undefined;
      setView(goal);
    }
  };
  const scheduleTrackGlide = () => {
    if (!trackRaf) trackRaf = requestAnimationFrame(stepTrackGlide);
  };
  const startTrackHero = (key: string) => {
    if (!isTrackable(key)) return;
    cancelAnimationFrame(gliding);
    batch(() => {
      stopFollowing("tracked a hero");
      const v = untrack(view);
      const vp = untrack(viewpoint);
      const pos = inPlayer()
        ? untrack(() => remoteTrackedPos(key) ?? playerPlace(mapState(), key, player.shown()))
        : untrack(() => remoteTrackedPos(key) ?? sceneState.hero(key).last() ?? undefined);
      const targetW = v.w > TRACK_ZOOM_THRESHOLD_W ? TRACK_DEFAULT_W : v.w;
      cancelAnimationFrame(trackRaf);
      trackRaf = 0;
      lastTrackedKey = key;
      lastTrackedVp = vp;
      if (pos) {
        trackPendingZoom = false;
        lastTrackedViewPt = worldToView(pos, vp);
        trackGlide = { from: v, targetW, t0: performance.now(), duration: GLIDE_MS };
      } else {
        // Armed while hidden in FOW (Last seen OFF) or dead: hold camera without leaking position.
        trackPendingZoom = v.w > TRACK_ZOOM_THRESHOLD_W;
        lastTrackedViewPt = undefined;
        trackGlide = undefined;
      }
      setTrackedHero(key);
      if (trackGlide) scheduleTrackGlide();
    });
  };
  const toggleTrackHero = (key: string) => {
    if (trackedHero() === key) stopTracking();
    else startTrackHero(key);
  };
  createEffect(() => {
    const key = trackedHero();
    if (!key) return;
    const pos = trackedWorldPos();
    const vp = viewpoint();
    if (localDraggingSlots?.has(key)) return;
    const vpChanged = lastTrackedVp !== undefined && lastTrackedVp !== vp;
    lastTrackedVp = vp;
    if (!pos) {
      if (trackGlide) {
        cancelAnimationFrame(trackRaf);
        trackRaf = 0;
        trackGlide = undefined;
      }
      if (vpChanged) {
        const cur = untrack(view);
        const mx = 1000 - (cur.x + cur.w / 2);
        const my = 1000 - (cur.y + cur.w / 2);
        setView(clampView({ x: mx - cur.w / 2, y: my - cur.w / 2, w: cur.w }));
        if (lastTrackedViewPt) {
          lastTrackedViewPt = { x: 1000 - lastTrackedViewPt.x, y: 1000 - lastTrackedViewPt.y };
        }
      }
      return;
    }
    const newC = worldToView(pos, vp);
    const prevC = lastTrackedViewPt;
    const switchedKey = lastTrackedKey !== key;
    lastTrackedKey = key;
    lastTrackedViewPt = newC;

    if (vpChanged) {
      const targetW = trackGlide ? trackGlide.targetW : untrack(view).w;
      cancelAnimationFrame(trackRaf);
      trackRaf = 0;
      trackGlide = undefined;
      setView(centerViewOnWorld(pos, targetW, vp));
      return;
    }
    if (trackGlide) {
      scheduleTrackGlide();
      return;
    }
    const cur = untrack(view);
    const curCenter = { x: cur.x + cur.w / 2, y: cur.y + cur.w / 2 };
    const jumpDist = prevC
      ? Math.hypot(newC.x - prevC.x, newC.y - prevC.y)
      : Math.hypot(newC.x - curCenter.x, newC.y - curCenter.y);
    if (switchedKey || prevC === undefined || jumpDist > 40) {
      const targetW = trackPendingZoom && cur.w > TRACK_ZOOM_THRESHOLD_W ? TRACK_DEFAULT_W : cur.w;
      trackPendingZoom = false;
      trackGlide = { from: cur, targetW, t0: performance.now(), duration: GLIDE_MS };
      scheduleTrackGlide();
      return;
    }
    setView(centerViewOnWorld(pos, cur.w, vp));
  });
  // Cancel tracking in Scenes when switching to a scene where the tracked hero is unplaced.
  createEffect(() => {
    const key = trackedHero();
    if (!key || inPlayer()) return;
    scene()?.id;
    if (!sceneState.hero(key).last()) stopTracking();
  });
  const onDragHero = (dragging: Set<string> | undefined, dropped?: Set<string>) => {
    localDraggingSlots = dragging;
    const key = untrack(trackedHero);
    if (!dragging && key && dropped?.has(key)) {
      const pos = untrack(trackedWorldPos);
      if (pos) {
        const cur = untrack(view);
        const vp = untrack(viewpoint);
        lastTrackedViewPt = worldToView(pos, vp);
        cancelAnimationFrame(trackRaf);
        trackRaf = 0;
        trackGlide = { from: cur, targetW: cur.w, t0: performance.now(), duration: 200 };
        scheduleTrackGlide();
      }
    }
  };
  const handlePan = (dx: number, dy: number, fromPinch?: boolean) => {
    if (fromPinch && untrack(trackedHero)) return;
    if (!fromPinch && untrack(trackedHero)) stopTracking();
    userView({ ...view(), x: view().x - dx, y: view().y - dy }, "panned the map");
  };
  const handleZoom = (at: Pt, factor: number) => {
    cancelAnimationFrame(gliding);
    batch(() => {
      stopFollowing("zoomed the map");
      const key = untrack(trackedHero);
      if (!key) {
        setView(zoomAt(untrack(view), at, factor));
        return;
      }
      trackPendingZoom = false;
      const cur = untrack(view);
      const nextW = Math.max(MIN_W, Math.min(MAX_W, cur.w * factor));
      // While locally dragging the tracked hero, avoid snapping back to its stale committed position.
      if (localDraggingSlots?.has(key)) {
        cancelAnimationFrame(trackRaf);
        trackRaf = 0;
        trackGlide = undefined;
        setView(zoomAt(cur, at, factor));
        return;
      }
      const pos = untrack(trackedWorldPos);
      if (pos) {
        if (trackGlide) {
          cancelAnimationFrame(trackRaf);
          trackRaf = 0;
          trackGlide = { ...trackGlide, from: { ...trackGlide.from, w: nextW }, targetW: nextW };
          stepTrackGlide(performance.now());
        } else {
          setView(centerViewOnWorld(pos, nextW, untrack(viewpoint)));
        }
      } else {
        cancelAnimationFrame(trackRaf);
        trackRaf = 0;
        trackGlide = undefined;
        setView(zoomAt(cur, { x: cur.x + cur.w / 2, y: cur.y + cur.w / 2 }, factor));
      }
    });
  };
  const trackedHeroInfo = createMemo(() => {
    const key = trackedHero();
    if (!key) return undefined;
    const team = key.startsWith("amber") ? "amber" : "sapphire";
    const slotNum = Number(key.split("-")[1]);
    const h = mapState().hero(key);
    const heroId = h.hero();
    const hero = heroId != null ? p.art.heroes.get(heroId) : undefined;
    const rosterSlot = state.roster().find((s) => slotKey(s.slot.team, s.slot.slot) === key);
    const fallbackLabel = (player.showNames() ? h.name() : null) || rosterSlot?.slot.name.trim() || slotPlaceholder(team === "amber" ? "Amber" : "Sapphire", slotNum);
    return { key, team, label: hero?.name ?? fallbackLabel };
  });
  const trackChip = () => (
    <Show when={trackedHeroInfo()}>
      {(info) => (
        <button
          type="button"
          class="btn small track-chip"
          data-testid="track-chip"
          data-slot={info().key}
          onClick={() => stopTracking()}
          aria-label={`Stop tracking ${info().label}`}
        >
          <span class="track-dot" data-team={info().team} />
          <span>Tracking {info().label}</span>
          <span aria-hidden="true">×</span>
        </button>
      )}
    </Show>
  );
  /** The presenters in this board's room; and with them the session's on other tabs, whom the
   * chip offers too (sessions.md §9.3: a late joiner follows, and lands on the presenter's tab). */
  const presentersHere = createMemo(() => presenters(state.peerList(), state.myPeer(), followingHere()));
  const presenterList = createMemo(() => {
    const here = presentersHere();
    if (!across) return here;
    const seats = new Set(state.peerList().map((x) => x.state?.seat));
    return [...here, ...across.far().filter((x) => !seats.has(x.peer.state?.seat))];
  });
  /** Follow someone the chip offers: a session's presenter on another tab by seat. */
  const followPresenter = (x: PeerPresence) => (x.peer < 0 ? follow(x.peer, x.state?.seat, x) : follow(x.peer));
  /** The followed presenter is on a tab this page can't open (sessions.md §6.3). */
  const noAccess = () => following() !== undefined && !!across?.noAccess();
  const followersOf = (peer: number | undefined) =>
    peer === undefined ? 0 : state.peerList().filter((x) => x.state?.following === peer).length;
  const sceneLabel = (id: RecordId | null | undefined) => {
    const i = state.scenes().findIndex((x) => x.id === id);
    return i < 0 ? "" : `scene ${i + 1}/${state.scenes().length}`;
  };
  onMount(() => {
    let mouseClient: { x: number; y: number } | undefined;
    const onPointerMove = (e: PointerEvent) => {
      mouseClient = { x: e.clientX, y: e.clientY };
    };
    const matchSlotEl = (el: Element | null | undefined): string | undefined => {
      if (!el) return undefined;
      const tok = el.closest?.('.tok[data-slot]:not([data-fading="out"])');
      if (tok) return normalizeSlotKey(tok.getAttribute("data-slot"));
      const portrait = el.closest?.(".tb-player[data-slot], .phone-hero[data-slot]");
      if (portrait) return normalizeSlotKey(portrait.getAttribute("data-slot"));
      return undefined;
    };
    const F_BLOCK_SEL =
      ".hero-panel, .skull-recap, .ctx-menu, .dialog, .scrim, .tb-build-column, .phone-build-sheet, .more-menu, .clear-pop, .p-sheet, .scenes, details.map-layers[open], details.pl-source[open], .map-controls, .track-chip";
    const hoveredHeroSlot = (): { kind: "slot"; key: string } | { kind: "blocked" } | { kind: "none" } => {
      if (mouseClient) {
        for (const el of document.elementsFromPoint(mouseClient.x, mouseClient.y)) {
          if (el.closest?.(F_BLOCK_SEL)) return { kind: "blocked" };
          const slot = matchSlotEl(el);
          if (slot) return { kind: "slot", key: slot };
        }
        return { kind: "none" };
      }
      if (document.querySelector(`:is(${F_BLOCK_SEL}):hover`)) return { kind: "blocked" };
      const slot = matchSlotEl(document.querySelector('.tok[data-slot]:not([data-fading="out"]):hover, .tb-player[data-slot]:hover, .phone-hero[data-slot]:hover'));
      return slot ? { kind: "slot", key: slot } : { kind: "none" };
    };
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (e.defaultPrevented || e.repeat || modalOpen()) return;
      if (e.key.toLowerCase() === "f" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        const hit = hoveredHeroSlot();
        if (hit.kind === "blocked") return;
        if (hit.kind === "slot") {
          if (isTrackable(hit.key)) {
            e.preventDefault();
            toggleTrackHero(hit.key);
          }
          return;
        }
        if (following() === undefined) {
          const lead = presenterList()[0];
          if (lead) {
            e.preventDefault();
            followPresenter(lead.peer);
          }
        }
      }
    };
    window.addEventListener("pointermove", onPointerMove, true);
    window.addEventListener("keydown", key);
    onCleanup(() => {
      window.removeEventListener("pointermove", onPointerMove, true);
      window.removeEventListener("keydown", key);
    });
  });

  onMount(() => {
    const m = me();
    if (m && joined()) state.presence({ name: m.name, color: m.color });
    void state.start();
  });
  // The session learns whether this tab's board opens for this page (sessions.md §6.3).
  if (inSession)
    createEffect(() => {
      const c = state.connection();
      if (c.kind === "live") inSession.opened(true);
      else if (c.kind === "closed" && c.reason !== "outdated") inSession.opened(false);
    });
  // The strip says what this board shows (§8): the match open here, its tier once its timeline
  // is drawn, and its job (an upload under way, say). A board with no match yet says nothing:
  // the strip asks, once.
  if (inSession)
    createEffect(() => {
      const id = player.matchId();
      if (!id) return;
      const tl = player.tl();
      const drawn = tl && String(tl.match_id) === id ? tl : undefined;
      inSession.shown({ match: id, tier: drawn ? (tierOf(drawn) === "replay" ? "replay" : "summary") : undefined, job: player.job(), duration: drawn?.duration_s });
    });
  onCleanup(() => state.stop());
  // Unmounted (another board, or back to the landing): module state goes back to its defaults.
  onCleanup(resetBoardModules);
  // A board alone that is left is left for good: its next opening is a new visit. A session's
  // tab is only switched away from; the session ends its boards' visits when it is left.
  onCleanup(() => {
    if (!inSession) resetVisit(p.board);
  });

  createEffect(() => {
    // In Player, presence is on the live layer, so cursors, lasers, pings and ink in progress
    // show to the others in Player (review finding 3).
    const s = annScene();
    state.presence({ scene: s ?? null });
  });
  // The tab's title is this board's while it's mounted: until its meta arrives, and after it
  // leaves (the landing, another board, a dead link), the page's own.
  document.title = PAGE_TITLE;
  onCleanup(() => (document.title = PAGE_TITLE));
  // "Your boards" keeps the current title (a rename here or by anyone else), the match on the
  // board, and whether this link can edit (the list's Rename).
  createEffect(() => {
    const t = state.title();
    if (t) {
      document.title = `${t} · mapcro`;
      // A tab opened through the session isn't this device's link: Your boards lists only links
      // the device holds (§7.3).
      if (via) return;
      const r = state.role();
      const m = player.matchId();
      rememberBoard({ board: p.board, token: p.token, title: t, ...(m ? { match: m } : {}), ...(r ? { edit: state.canEdit() } : {}) });
    }
  });
  // The board's title, renamed in the header by an editor: one undoable edit, synced live.
  let openTitle: (() => void) | undefined;
  const renameBoard = (text: string) => {
    const t = text.trim();
    const id = state.metaId();
    if (!t || !id || t === state.title()) return;
    state.edit([{ Set: { id, value: { Title: t } } }]);
  };

  const join = (m: Me) => {
    saveMe(m);
    markJoined(joinKey);
    setMe(m);
    setJoined(true);
    state.presence({ name: m.name, color: m.color });
    inSession?.me(m);
  };

  const people = () => state.peerList();
  // Clear acts on what's drawn: in Player, the live layer, never the hidden scene (finding 2).
  const inkIds = createMemo(() => state.inScene("Stroke", annScene()).map(([id]) => id));
  const arrowIds = createMemo(() => state.inScene("Arrow", annScene()).map(([id]) => id));
  const commentIds = createMemo(() => state.inScene("Callout", annScene()).map(([id]) => id));
  const clearIds = (what: ClearKind) =>
    what === "ink" ? inkIds() : what === "arrows" ? arrowIds() : what === "comments" ? commentIds() : [...inkIds(), ...arrowIds(), ...commentIds()];
  /** The schema's cap on ops per transaction (`LIMITS.max_ops_per_tx`). */
  const MAX_OPS_PER_TX = LIMITS.max_ops_per_tx;
  const CLEARED: Record<ClearKind, string> = { ink: "Ink cleared", arrows: "Arrows cleared", comments: "Comments cleared", all: "Scene cleared" };
  const objectives = createMemo(() => {
    const m = new Map<string, { id: RecordId; status: ObjectiveStatus }>();
    for (const [id, r] of state.inScene("ObjectiveState", activeEditScene()))
      if ("ObjectiveState" in r) m.set(r.ObjectiveState.key, { id, status: r.ObjectiveState.status });
    return m;
  });
  // ---- Select: selected heroes, Space to pan, lane splits, manual Doorman doorways ----
  const [selection, setSelection] = createSignal<Set<RecordId>>(new Set());
  const [placingDoor, setPlacingDoor] = createSignal<PlacingDoor | undefined>();
  const [dragDoor, setDragDoor] = createSignal<DragDoor | undefined>();
  const [erasingDoors, setErasingDoors] = createSignal<Set<number>>(new Set());
  const [dragObjHealth, setDragObjHealth] = createSignal<DragObjHealth | undefined>();
  const startPlaceDoorway = (team: "amber" | "sapphire", fromPos?: WorldPos) => {
    if (!state.canEdit() || !canEditEntities() || (phone() && !phoneEdit())) return;
    let door1: WorldPos | undefined;
    if (fromPos) {
      const vp = viewpoint();
      const k = Math.min(1, view().w / 1000) * (phone() ? 1.4 : 1);
      const offset = (TOKEN_R + DOOR_R + 6) * k;
      const v = worldToView(fromPos, vp);
      const right = { x: v.x + offset, y: v.y };
      const left = { x: v.x - offset, y: v.y };
      const chosen = Math.hypot(right.x - 500, right.y - 500) <= 490 ? right : left;
      door1 = clampToDisc(viewToWorld(chosen, vp));
    }
    batch(() => {
      setTool("select");
      setPlacingDoor(door1 ? { team, door1 } : { team });
    });
  };
  const clearTeamDoorways = (team: "amber" | "sapphire") => {
    const sc = activeEditScene();
    if (!sc || !state.canEdit() || !canEditEntities() || (phone() && !phoneEdit())) return;
    if (inPlayer()) {
      const clock = currentPauseClock();
      const matchId = player.matchId() ? Number(player.matchId()) : undefined;
      if (clock === undefined || matchId === undefined) return;
      // Guard no-op before clearing another timestamp's overrides.
      if (!mapState().scene().doors().some((d) => d.team === team)) return;
      prepareLivePauseEdit(state, sc, clock);
      const { state: ss, prefix } = preparePausedSceneState(state, p.board, matchId, sc);
      const seed = captured(ss.more).doors ? undefined : mapState().scene().doors();
      const ops = clearTeamDoorsOps({ scene: sc, state: ss, mint: newRecordId, ...(seed ? { seed } : {}) }, team);
      if (ops.length) {
        state.edit([...pauseClockOps(state.records as never, sc, clock), ...prefix, ...ops]);
      }
      return;
    }
    const row = state.rowsIn<SceneState>("SceneState", sc)[0];
    const ops = clearTeamDoorsOps({ scene: sc, state: row ? { id: row.id, more: row.r.more } : undefined, mint: newRecordId }, team);
    if (ops.length) state.edit(ops);
  };
  // ---- comments: bubbles by default; your open one (presence `focus`, so followers see it
  // open too), or all of them with the Comments toggle (per board, on this device) ----
  const [openComment, setOpenComment] = createSignal<RecordId>();
  const [allOpen, setAllOpen] = createSignal(commentsOpen(p.board));
  // The healing pickups (the Heals toggle): this browser's, or a followed presenter's.
  const heals = player.showHeals;
  // The tough crates, likewise (the Heavy boxes toggle).
  const crates = player.showCrates;
  createEffect(() => state.presence({ focus: openComment() ?? null }));
  const followFocus = () => followed()?.state?.focus ?? undefined;
  const isOpen = (id: RecordId) => allOpen() || openComment() === id || followFocus() === id;
  // Objectives selected as a group, by key; others see whose (presence `picked`).
  const [objSelection, setObjSelection] = createSignal<Set<string>>(new Set());
  createEffect(() => state.presence({ picked: [...objSelection()] }));
  const [spaceHeld, setSpaceHeld] = createSignal(false);
  // Selections belong to a scene: flipping clears them. (Keyed on the scene's id: the scene
  // object itself is rebuilt on every edit, which once cleared the selection after each toggle.)
  const sceneKey = createMemo(() => scene()?.id);
  const cancelObjHealthDrag = () => {
    if (!untrack(dragObjHealth)) return;
    setDragObjHealth(undefined);
    state.presence({ focus: untrack(openComment) ?? null });
  };
  createEffect(() => {
    sceneKey();
    setSelection(new Set<RecordId>());
    setObjSelection(new Set<string>());
    setPlacingDoor(undefined);
    setDragDoor(undefined);
    setErasingDoors(new Set<number>());
    cancelObjHealthDrag();
    inSession?.closeGames();
  });
  // Cancel doorway placement/drag on scene switch (remaining guards live below after `phone`/`phoneEdit`).
  /** Give up the keyboard focus a control holds, so the board's own keys work (operator,
   * 2026-11-08). The page itself, or nothing, keeps it. */
  const leaveControl = () => {
    const f = document.activeElement;
    if (f instanceof HTMLElement && f !== document.body) f.blur();
  };
  onMount(() => {
    const typing = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      return !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
    };
    const kd = (e: KeyboardEvent) => {
      // Escape leaves whatever control has the focus (a text field, the speed list, a slider, a
      // button), so the board's keys work again at once (operator, 2026-11-08).
      if (e.key === "Escape") leaveControl();
      if (typing(e)) return;
      if (e.key === "Escape") {
        const hasPopup =
          e.defaultPrevented ||
          modalOpen() ||
          !!dialog() ||
          !!heroPick() ||
          !!document.querySelector(".ctx-menu, .more-menu, .clear-pop, details.map-layers[open]:not(.p-sheet *), details.pl-source[open], [data-testid=games-sheet]");
        const hasOverlay =
          hasPopup ||
          !!placingDoor() ||
          !!skullRecap() ||
          heroesShown().length > 0 ||
          !!document.querySelector(".phone-build-sheet, [data-testid=hero-build]:not([hidden])") ||
          !!phoneSheet() ||
          sceneDrawer();
        if (!hasPopup) {
          if (sceneDrawer()) {
            e.preventDefault();
            e.stopImmediatePropagation();
            setSceneDrawer(false);
          } else if (phoneSheet()) {
            e.preventDefault();
            e.stopImmediatePropagation();
            setPhoneSheet(undefined);
          }
        }
        setOpenComment(undefined);
        setSelection(new Set<RecordId>());
        setObjSelection(new Set<string>());
        if (!hasOverlay && trackedHero() !== undefined) {
          e.preventDefault();
          stopTracking();
        }
      }
      if (e.code === "Space") {
        e.preventDefault();
        setSpaceHeld(true);
      }
    };
    const ku = (e: KeyboardEvent) => e.code === "Space" && setSpaceHeld(false);
    const blur = () => setSpaceHeld(false);
    window.addEventListener("keydown", kd);
    window.addEventListener("keyup", ku);
    window.addEventListener("blur", blur);
    onCleanup(() => {
      window.removeEventListener("keydown", kd);
      window.removeEventListener("keyup", ku);
      window.removeEventListener("blur", blur);
    });
  });
  const waves = createMemo(() => {
    const m = new Map<string, { id: RecordId; t: number; more?: More }>();
    for (const [id, r] of state.inScene("Wave", activeEditScene()))
      if ("Wave" in r) m.set(r.Wave.lane, { id, t: r.Wave.t, ...(r.Wave.more ? { more: r.Wave.more } : {}) });
    return m;
  });
  const [waveDrag, setWaveDrag] = createSignal<{ key: string; t: number; id: RecordId }>();
  /** Others' live split drags, by lane: a known wave's id, or a new one matched by position. */
  const remoteWaves = createMemo(() => {
    const m = new Map<string, number>();
    const targetScene = activeEditScene();
    const myClock = inPlayer() ? currentPauseClock() : undefined;
    if (inPlayer() && myClock === undefined) return m;
    const byId = new Map([...waves()].map(([k, w]) => [w.id, k]));
    for (const x of state.peerList()) {
      const d = x.state?.drag;
      if (!d || x.state?.scene !== targetScene) continue;
      if (inPlayer()) {
        const pb = x.state?.playback;
        if (!pb || pb.playing || pauseClock(pb.t) !== myClock) continue;
      }
      const at = worldToMap(d.pos);
      for (const l of p.art.model.lanes) {
        const q = project(l.line, at);
        const rec = state.records[d.id];
        if (byId.get(d.id) === l.key || ((!rec || rec.deleted) && q.dist < 4)) m.set(l.key, q.t);
      }
    }
    return m;
  });
  /** Others' splits, gliding between presence updates like their tokens (render only). */
  const remoteSmooth = createMemo(() => {
    const m = new Map<string, () => number | undefined>();
    for (const l of p.art.model.lanes) {
      const at = smoothed(() => {
        const t = remoteWaves().get(l.key);
        return t === undefined ? undefined : { x: t, y: 0 };
      });
      m.set(l.key, () => at()?.x);
    }
    return m;
  });
  /** Player (replay tier): each lane's zipline colours, easing to each second's edges (or shifted
   *  by paused wave drag/override while paused). Scene (when `has("lanes")`): stored raw edges
   *  shifted by the effective split (local drag, remote drag, or committed `Wave.t`, Q7). */
  const laneEdges = createMemo(() => {
    const m = new Map<string, () => { amber: number; sapphire: number } | undefined>();
    for (const l of p.art.model.lanes) {
      const playerEdges = () => (inPlayer() ? matchState.lane(l.key).edges() : undefined);
      const amber = easedNumber(() => playerEdges()?.amber);
      const sapphire = easedNumber(() => playerEdges()?.sapphire);
      m.set(l.key, () => {
        if (!inPlayer()) {
          if (!sceneState.has("lanes")) return undefined;
          const raw = decodeEdges(waves().get(l.key)?.more?.edges);
          return raw ? shiftEdges(raw, splitOf(l.key)) : undefined;
        }
        if (currentPauseClock() !== undefined) {
          const raw = playerEdges();
          if (raw && (waveDrag()?.key === l.key || remoteSmooth().get(l.key)?.() !== undefined || mapState().lane(l.key).split() !== matchState.lane(l.key).split())) {
            return shiftEdges(raw, splitOf(l.key));
          }
        }
        const a = amber();
        const s = sapphire();
        return a == null || s == null ? undefined : { amber: a, sapphire: s };
      });
    }
    return m;
  });
  const splitOf = (key: string) => {
    const mine = waveDrag();
    if (mine?.key === key) return mine.t;
    const lane = p.art.model.lanes.find((l) => l.key === key);
    // The frame's split: while playing, the match's colours' gap; while paused or in a scene,
    // another editor's drag or the effective split from mapState().
    const remote = inPlayer() && currentPauseClock() === undefined ? undefined : remoteSmooth().get(key)?.();
    const split = remote ?? mapState().lane(key).split();
    return split ?? (lane ? defaultSplit(lane.line) : 500);
  };

  // ---- a board this device just made gets twelve random heroes, once ----
  const [heroPick, setHeroPick] = createSignal<RecordId>();
  createEffect(() => {
    if (sessionStorage.getItem(FRESH_BOARD) !== p.board || state.role() !== "owner" || state.roster().length !== 12) return;
    sessionStorage.removeItem(FRESH_BOARD);
    const ops = randomRosterOps(state.roster(), [...p.art.heroes.values()]);
    if (ops.length) state.edit(ops);
  });

  const heroList = createMemo(() => [...p.art.heroes.values()].sort((a, b) => a.name.localeCompare(b.name)));
  // Whose heroes the scene draws (map-state spec D2): its own once its snapshot holds them,
  // else the board roster's. The picker reads and writes the same.
  const sceneCaptured = createMemo(() => captured(state.rowsIn<SceneState>("SceneState", scene()?.id)[0]?.r?.more));
  const ownHeroes = () => sceneCaptured().heroes;
  const sceneHasBuilds = () => sceneCaptured().builds;
  const heroIn = (s: ReturnType<typeof state.roster>[number]) =>
    inPlayer()
      ? mapState().hero(slotKey(s.slot.team, s.slot.slot)).hero()
      : scene()
        ? sceneState.hero(slotKey(s.slot.team, s.slot.slot)).hero()
        : s.slot.hero;
  const slotDisplayName = (s: ReturnType<typeof state.roster>[number]) =>
    (inPlayer() ? mapState().hero(slotKey(s.slot.team, s.slot.slot)).name() : scene() ? sceneState.hero(slotKey(s.slot.team, s.slot.slot)).name() : null) ||
    s.slot.name.trim() ||
    undefined;
  /** Heroes held by other slots than `slot`, with who holds them: a hero is unique in a match. */
  const takenBy = (slot: RecordId | undefined) =>
    new Map(
      state
        .roster()
        .filter((s) => s.id !== slot && heroIn(s) != null)
        .map((s) => [heroIn(s)!, `${rosterTeamName(s.slot.team)} ${slotDisplayName(s) || `Player ${s.slot.slot + 1}`}`] as const),
    );
  const pickedSlot = () => state.roster().find((x) => x.id === heroPick());
  const sceneIndex = () => state.scenes().findIndex((s) => s.id === scene()?.id);

  // ---- the phone layout (design/v1-board/phone-following.html) below 700 px ----
  // Phones, and touch-first tablets up to 1400 px; mouse-first screens keep the desktop layout.
  const mq = window.matchMedia("(max-width: 700px), (pointer: coarse) and (max-width: 1400px)");
  const [phoneEdit, setPhoneEdit] = createSignal(false);
  /** The phone's one open sheet besides a build (a build is the host's, and follows). */
  const [phoneSheet, setPhoneSheet] = createSignal<"events" | "layers" | "notes" | "more">();
  // Landscape docks a panel beside the map: Events, unless a build or another sheet is open.
  const wide = window.matchMedia("(orientation: landscape)");
  const [landscape, setLandscape] = createSignal(wide.matches);
  const onWide = () => setLandscape(wide.matches);
  wide.addEventListener("change", onWide);
  onCleanup(() => wide.removeEventListener("change", onWide));
  const docked = () => inPlayer() && !phoneSheet() && landscape() && !player.openBuild() && !player.allBuilds() && !player.tabHeld();
  const sheet = () => phoneSheet() ?? (docked() ? "events" : undefined);
  const openSheet = (k: "events" | "layers" | "notes" | "more") => {
    inSession?.closeGames();
    setSceneDrawer(false);
    if (phoneSheet() === k) return setPhoneSheet(undefined);
    setPhoneSheet(k);
    if (player.openBuild()) player.setOpenBuild(undefined);
    if (player.allBuilds()) player.setAllBuilds(false);
    if (player.buildPopover() !== "none") player.setBuildPopover("none");
  };
  // Landscape's Build tab reopens the last build looked at (personal layout state).
  const [lastBuild, setLastBuild] = createSignal<string>();
  createEffect(() => { const b = player.openBuild(); if (b) setLastBuild(b); });
  /** Landscape's dock tab: Events (the default), a build, or the scene list. */
  const dockEvents = () => batch(() => {
    setPhoneSheet(undefined);
    setSceneDrawer(false);
    inSession?.closeGames();
    if (player.openBuild()) player.setOpenBuild(undefined);
    if (player.allBuilds()) player.setAllBuilds(false);
  });
  const dockBuild = () => batch(() => {
    setPhoneSheet(undefined);
    setSceneDrawer(false);
    inSession?.closeGames();
    player.setAllBuilds(false);
    player.setOpenBuild(lastBuild());
  });
  // A build opened (a portrait, a token, or following) closes the other sheet: one at a time.
  createEffect(on(() => player.openBuild() || player.allBuilds() || player.tabHeld(), (b) => {
    if (b) {
      setPhoneSheet(undefined);
      setSceneDrawer(false);
      inSession?.closeGames();
      phoneEl?.querySelectorAll<HTMLDetailsElement>("details.map-layers[open]:not(.p-sheet *)").forEach((d) => {
        d.open = false;
      });
    }
  }, { defer: true }));
  createEffect(on(phoneSheet, (sh) => sh && inSession?.closeGames(), { defer: true }));
  createEffect(on(() => heroPick() || dialog(), (d) => d && inSession?.closeGames(), { defer: true }));
  createEffect(on(inPlayer, () => {
    setPhoneSheet(undefined);
    setSceneDrawer(false);
    inSession?.closeGames();
    const isFollowing = following() !== undefined;
    batch(() => {
      if (player.openBuild() && (!isFollowing || !player.buildInspectHeard())) player.setOpenBuild(undefined);
      if (player.allBuilds() && (!isFollowing || !player.buildAllHeard())) player.setAllBuilds(false);
      if (player.buildPopover() !== "none" && (!isFollowing || !player.buildPopoverHeard())) player.setBuildPopover("none");
    });
  }, { defer: true }));
  const [phone, setPhone] = createSignal(mq.matches);
  const onMq = () => setPhone(mq.matches);
  mq.addEventListener("change", onMq);
  onCleanup(() => {
    mq.removeEventListener("change", onMq);
    inSession?.closeGames();
  });
  createEffect(() => {
    if (!phone()) {
      setPhoneSheet(undefined);
      setSceneDrawer(false);
      inSession?.closeGames();
    }
  });

  // ---- Paused Player editing state & discard/reset lifecycle (spec #61) ----
  const pausedEditable = createMemo(() =>
    inPlayer() && !player.playback().playing && state.canEdit() && !!liveScene() && (!phone() || phoneEdit()),
  );
  const canEditEntities = () => !inPlayer() || pausedEditable();
  const hasPauseEntityOverrides = createMemo(() => {
    if (!inPlayer() || player.playback().playing) return false;
    const live = liveScene();
    if (!live) return false;
    const entry = state.records[live];
    if (!entry || entry.deleted || !("Scene" in entry.record)) return false;
    const liveClock = entry.record.Scene.clock ?? null;
    if (liveClock === null || liveClock !== pauseClock(player.t())) return false;
    for (const pl of state.playersIn(live)) {
      if (!isBaselinePlayerState(pl.state, liveClock)) return true;
    }
    for (const ss of state.rowsIn<SceneState>("SceneState", live)) {
      if (hasMoreKeys(ss.r.more)) return true;
    }
    if (state.inScene("Wave", live).length > 0) return true;
    if (state.inScene("ObjectiveState", live).length > 0) return true;
    return false;
  });
  const hasPauseEdits = createMemo(
    () => hasPauseEntityOverrides() || (inPlayer() && (inkIds().length > 0 || arrowIds().length > 0 || commentIds().length > 0)),
  );
  let savePauseScene: (() => void) | undefined;
  const dismissEditUi = () => {
    setSelection(new Set<RecordId>());
    setObjSelection(new Set<string>());
    setPlacingDoor(undefined);
    setDragDoor(undefined);
    setErasingDoors(new Set<number>());
    setWaveDrag(undefined);
    cancelObjHealthDrag();
  };
  const clearPausedIfMine = (prevSec = player.t()) => {
    if (!state.canEdit()) return;
    const live = liveScene();
    if (!live) return;
    const entry = state.records[live];
    const liveClock = entry && !entry.deleted && "Scene" in entry.record ? (entry.record.Scene.clock ?? null) : null;
    if (liveClock === pauseClock(prevSec)) {
      dismissEditUi();
      const txs = clearPauseOverridesOps(state.records as never, live);
      for (const tx of txs) state.editSilent(tx);
    }
    if (state.canUndo() || state.canRedo()) {
      const entityIds = liveEntityRecordIds(state.records as never, live);
      if (entityIds.length) state.dropHistoryFor(entityIds);
    }
  };
  const beforePauseSeek = (prevT: number, nextT: number) => {
    if (!player.playback().playing && pauseClock(nextT) !== pauseClock(prevT)) {
      clearPausedIfMine(prevT);
    }
  };
  const resetPauseEdits = () => {
    if (!state.canEdit()) return;
    const live = liveScene();
    if (!live) return;
    dismissEditUi();
    const txs = clearPauseOverridesOps(state.records as never, live);
    for (const tx of txs) state.edit(tx);
  };
  const dropPortrait = (slot: ReturnType<typeof state.roster>[number], pos: WorldPos) => {
    const live = liveScene();
    const clock = currentPauseClock();
    if (!live || clock === undefined || !pausedEditable()) return;
    const pl = state.playersIn(live).find((x) => x.state.slot === slot.id);
    if (!pl) return;
    prepareLivePauseEdit(state, live, clock);
    const ops = pauseReviveOps(state.records as never, live, clock, pl, pos);
    if (ops.length) state.edit(ops);
  };
  createEffect(() => {
    if (!canEditEntities()) {
      setSelection(new Set<RecordId>());
      setObjSelection(new Set<string>());
      setWaveDrag(undefined);
    }
  });
  // Root classes for touch shell guards and phone tooltip placement (avoiding document-root :has()).
  createEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    const isPhone = phone();
    const isPhonePlayer = isPhone && inPlayer();
    root.classList.toggle("phone-shell", isPhone);
    root.classList.toggle("phone-player-shell", isPhonePlayer);
    if (root.classList.length === 0) root.removeAttribute("class");
    onCleanup(() => {
      root.classList.remove("phone-shell", "phone-player-shell");
      if (root.classList.length === 0) root.removeAttribute("class");
    });
  });
  // Sheets sit on the transport (one row or two, by orientation) and stop at the roster: live.
  let phoneEl: HTMLDivElement | undefined;
  createEffect(() => {
    if (!phone() || !(inPlayer() || player.matchId())) return;
    const playing = inPlayer();
    landscape();
    let ro: ResizeObserver | undefined;
    const frame = requestAnimationFrame(() => {
      const bar = phoneEl?.querySelector<HTMLElement>(".pl-bar");
      if (!bar || !phoneEl) return;
      const root = phoneEl;
      // The sheets stop at the roster's foot, so a second portrait swaps the hero in place.
      const roster = root.querySelector<HTMLElement>(".phone-roster, .tb-host");
      const nav = root.querySelector<HTMLElement>(".p-nav");
      // On the root element: the game tooltip floats outside the board.
      const html = document.documentElement.style;
      ro = new ResizeObserver(() => {
        const navH = !playing && nav ? nav.offsetHeight : 0;
        html.setProperty("--transport-h", `${bar.offsetHeight + navH}px`);
        // Landscape: under the dock's tab row.
        const foot = root.querySelector<HTMLElement>(".p-dock-tabs") ?? roster;
        if (foot) html.setProperty("--sheet-top", `${Math.round(foot.getBoundingClientRect().bottom)}px`);
      });
      ro.observe(bar);
      if (roster) ro.observe(roster);
      if (nav) ro.observe(nav);
      const tabs = root.querySelector<HTMLElement>(".p-dock-tabs");
      if (tabs) ro.observe(tabs);
    });
    onCleanup(() => {
      cancelAnimationFrame(frame);
      ro?.disconnect();
      document.documentElement.style.removeProperty("--transport-h");
      document.documentElement.style.removeProperty("--sheet-top");
    });
  });
  createEffect(() => {
    // Viewing keeps editing gestures out of the map.
    if (phone() && !phoneEdit()) {
      if (tool() !== "select" && tool() !== "laser") setTool("select");
      setPlacingDoor(undefined);
      setDragDoor(undefined);
      setErasingDoors(new Set<number>());
      cancelObjHealthDrag();
    }
  });
  // Cancel doorway placement/drag on tool switch, playing state, phone view mode, lost edit access, or vanished/changed target.
  createEffect(() => {
    const pl = placingDoor();
    if (!pl) return;
    if (!canEditEntities() || !state.canEdit() || (phone() && !phoneEdit()) || tool() !== "select") {
      setPlacingDoor(undefined);
      return;
    }
    if (pl.linkIndex !== undefined) {
      const doors = mapState().scene().doors();
      const idx = resolveDoorIndex(doors, pl.linkIndex, pl.linkExpect);
      if (idx === undefined || doors[idx]!.partner !== null) setPlacingDoor(undefined);
    }
  });
  createEffect(() => {
    if (!canEditEntities() || !state.canEdit() || (phone() && !phoneEdit()) || tool() !== "select") {
      cancelObjHealthDrag();
    }
  });
  createEffect(() => {
    if (!canEditEntities() || !state.canEdit() || (phone() && !phoneEdit())) {
      setDragDoor(undefined);
      setErasingDoors(new Set<number>());
      return;
    }
    const dr = dragDoor();
    if (dr && resolveDoorIndex(mapState().scene().doors(), dr.index, dr.expect) === undefined) {
      setDragDoor(undefined);
    }
  });

  // Rename from "Your boards": the title's editor opens once the board can take the edit. A
  // link that turns out view-only drops the ask.
  const [renameAsked, setRenameAsked] = createSignal(takeRename(p.board));
  createEffect(() => {
    if (!renameAsked() || !state.role()) return;
    if (!state.canEdit()) return setRenameAsked(false);
    if (!joined() || !state.metaId() || phone()) return;
    setRenameAsked(false);
    queueMicrotask(() => openTitle?.());
  });

  // ---- the scene note: free text, one per scene ----
  const note = createMemo(() => {
    const n = state.inScene("Note", scene()?.id)[0];
    return n && "Note" in n[1] ? { id: n[0], text: n[1].Note.text } : undefined;
  });
  // Two people in one note: last writer wins on blur, as before, but an incoming save no longer
  // replaces what you've typed and not saved yet. Presence `focus` says who is in it: the note,
  // or the board record while the scene has no note yet.
  const noteFocus = () => note()?.id ?? state.metaId() ?? null;
  const [noteDraft, setNoteDraft] = createSignal<string>();
  const noteEditors = createMemo(() => {
    const s = scene()?.id;
    const ids = new Set([note()?.id, state.metaId()].filter(Boolean));
    return state.peerList().filter((x) => {
      const f = x.state?.focus;
      return x.state?.scene === s && f != null && ids.has(f);
    });
  });
  const saveNoteTo = (targetScene: RecordId | undefined, text: string) => {
    if (!targetScene || !state.canEdit() || !state.scenes().some((s) => s.id === targetScene)) return;
    const row = state.inScene("Note", targetScene)[0];
    const n = row && "Note" in row[1] ? { id: row[0], text: row[1].Note.text } : undefined;
    if (text === (n?.text ?? "")) return;
    if (n) state.edit([{ Set: { id: n.id, value: { NoteText: text } } }]);
    else if (text.trim()) state.edit([{ Create: { id: newRecordId(), record: { Note: { scene: targetScene, text } } } }]);
  };
  const saveNote = (text: string) => saveNoteTo(scene()?.id, text);
  /** Whether this person is in the note's field: set on focus, cleared when they leave it. */
  let inNote = false;
  // Save an unsaved draft back to the scene it was typed on before switching away (e.g. a
  // presenter flipping scenes while a follower types, or ←/→ shortcuts).
  createEffect(
    on(
      () => scene()?.id,
      (next, prev) => {
        const draft = untrack(noteDraft);
        if (prev && prev !== next && draft !== undefined) saveNoteTo(prev, draft);
        setNoteDraft(undefined);
        if (inNote && next) state.presence({ focus: untrack(noteFocus) });
      },
      { defer: true },
    ),
  );
  /** Leaving the note's field: what was typed is saved, and presence stops saying "editing". */
  const leaveNote = (text: string) => {
    inNote = false;
    state.presence({ focus: null });
    saveNote(text);
    setNoteDraft(undefined);
  };
  const calloutList = createMemo(() => calloutOrder(state.rowsIn<Callout>("Callout", scene()?.id)));
  const sceneNoteText = (sid: RecordId | undefined) => {
    const n = state.inScene("Note", sid)[0];
    return n && "Note" in n[1] ? n[1].Note.text : "";
  };
  const sceneCallouts = (sid: RecordId | undefined) => calloutOrder(state.rowsIn<Callout>("Callout", sid));
  const sceneHasNotes = (sid: RecordId | undefined) => sceneCallouts(sid).length > 0 || sceneNoteText(sid).trim().length > 0;
  /** Target scene for Phone Player's Notes sheet (`TD-71`): the selected scene, or the first scene
   * carrying callouts or a note when none was chosen yet. */
  const notesScene = createMemo(() => {
    const cur = scene();
    if (sceneId() !== undefined || sceneHasNotes(cur?.id)) return cur;
    return state.scenes().find((s) => sceneHasNotes(s.id)) ?? cur;
  });
  const notesCallouts = createMemo(() => sceneCallouts(notesScene()?.id));
  const notesText = createMemo(() => sceneNoteText(notesScene()?.id));
  const liveCalloutList = createMemo(() => {
    const lid = liveScene();
    return lid ? sceneCallouts(lid) : [];
  });
  const notesBadgeCount = createMemo(() => liveCalloutList().length + notesCallouts().length + (notesText().trim() ? 1 : 0));

  const [sceneDrawer, setSceneDrawer] = createSignal(false);
  createEffect(on(sceneDrawer, (d) => {
    if (!d) return;
    setPhoneSheet(undefined);
    inSession?.closeGames();
    if (player.openBuild()) player.setOpenBuild(undefined);
    if (player.allBuilds()) player.setAllBuilds(false);
    if (player.buildPopover() !== "none") player.setBuildPopover("none");
  }, { defer: true }));
  /** This tab is from another build than the server's (see core/reload.ts). */
  const outdated = () => {
    const c = state.connection();
    return c.kind === "closed" && c.reason === "outdated";
  };
  /** The link was refused for good (invalid, revoked, wrong room kind): unmount board content. */
  const dead = () => {
    const c = state.connection();
    return c.kind === "closed" && c.reason !== "outdated";
  };
  const revoked = () => {
    const c = state.connection();
    return c.kind === "closed" && c.reason === "revoked";
  };
  const flipBy = (d: number) => {
    const all = state.scenes();
    const next = all[sceneIndex() + d];
    if (next) pickScene(next.id);
  };
  const swipe = (e: PointerEvent) => {
    const x0 = e.clientX;
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointerup", up);
      const dx = ev.clientX - x0;
      if (Math.abs(dx) > 60) flipBy(dx < 0 ? 1 : -1);
    };
    window.addEventListener("pointerup", up);
  };

  const followChip = () => (
      <Show
      when={followed()}
      fallback={
        <Show when={presenterList()[0]}>
          {(lead) => (
            <div class="p-follow off" data-testid="follow-chip">
              <span>
                <b>{lead().peer.state?.name || "Someone"}</b> is presenting
              </span>
              <span class="where">{sceneLabel(lead().peer.state?.scene)}</span>
              <button class="go" data-testid="follow-presenter" onClick={() => followPresenter(lead().peer)}>
                Follow
              </button>
            </div>
          )}
        </Show>
      }
    >
      {(f) => (
        <div class="p-follow" data-testid="follow-chip">
          <Ico d={EYE} />
          <span>
            <b>Following {f().state?.name || "them"}</b>
          </span>
          <span class="where" classList={{ "no-access": noAccess() }} data-testid="follow-where">{noAccess() ? "No access" : sceneLabel(f().state?.scene)}</span>
          <button data-testid="stop-following" onClick={() => stopFollowing()}>
            Stop
          </button>
        </div>
      )}
    </Show>
  );
  /** Player's phone transport, row 2's end: Events, Map layers, More; or the tool rail. */
  const rail = () => inPlayer() && (phoneEdit() || tool() === "laser");
  const phoneTail = () => (
    <Show when={!rail()} fallback={
      <div class="p-rail" role="toolbar" aria-label="Tools">
        <div class="p-rail-tools">
        <button class={cx("btn ghost", tool() === "select" && "on")} data-testid="tool-select" onClick={() => setTool("select")}>Look</button>
        <button class={cx("btn ghost", tool() === "laser" && "on")} data-testid="tool-laser" onClick={() => setTool("laser")}>Laser</button>
        <Show when={state.canEdit() && phoneEdit()}>
          <For each={["draw", "arrow", "erase"] as const}>{t =>
            <button class={cx("btn ghost", tool() === t && "on")} data-testid={`tool-${t}`} onClick={() => setTool(t)}>{t === "draw" ? "Draw" : t === "arrow" ? "Arrow" : "Erase"}</button>
          }</For>
          <button class="btn ghost" data-testid="phone-undo" onClick={undo}>Undo</button>
          <button class="btn ghost" data-testid="phone-redo" onClick={redo}>Redo</button>
        </Show>
        </div>
        {/* Pinned outside the scrolling tools: the ink, pause-edit Save/Reset, and the way out are always on screen. */}
        <Show when={state.canEdit() && phoneEdit()}><Palette value={ink()} set={setInk} /></Show>
        <Show when={state.canEdit() && phoneEdit() && hasPauseEdits()}>
          <Show when={hasPauseEntityOverrides()}>
            <button class="btn ghost p-rail-reset" data-testid="match-reset" data-tip="Reset" onClick={resetPauseEdits}>Reset</button>
          </Show>
          <button
            class={cx("btn ghost p-rail-save", hasPauseEntityOverrides() && "dirty")}
            data-testid="match-save"
            aria-label="Save as scene"
            data-tip="Save as scene"
            onClick={() => savePauseScene?.()}
          >
            <Show when={hasPauseEntityOverrides()}>
              <i class="save-dirty-dot" aria-hidden="true" />
            </Show>
            Save
          </button>
        </Show>
        <button class="btn ghost" data-testid="phone-done" onClick={() => { setPhoneEdit(false); setTool("select"); }}>Done</button>
      </div>
    }>
      <div class="p-tail">
        <button class="btn ghost" data-testid="phone-events" aria-expanded={sheet() === "events"} onClick={() => openSheet("events")}>Events</button>
        <button class="btn ghost" data-testid="phone-layers" aria-expanded={phoneSheet() === "layers"} onClick={() => openSheet("layers")}>Map layers</button>
        <button class="btn ghost p-more-btn" data-testid="phone-more" aria-label="More" aria-expanded={phoneSheet() === "more"} onClick={() => openSheet("more")}>
          ⋯
          <Show when={state.canEdit() && hasPauseEntityOverrides()}>
            <i class="save-dirty-dot p-more-dot" aria-hidden="true" />
          </Show>
        </button>
      </div>
    </Show>
  );
  /** A phone sheet: edge to edge on the transport, a title and a close. */
  const PhoneSheet = (q: { title: string; testid: string; children: JSX.Element }) => {
    let el!: HTMLElement;
    const isDocked = untrack(docked);
    const opener =
      !isDocked && document.activeElement instanceof HTMLElement && document.activeElement !== document.body
        ? document.activeElement
        : undefined;
    onMount(() => {
      if (!docked()) el.focus();
    });
    onCleanup(() => {
      if (isDocked || modalOpen() || dialog() || heroPick() || sceneDrawer() || phoneSheet() || player.openBuild() || player.allBuilds() || player.tabHeld()) return;
      if (opener?.isConnected) opener.focus();
      else phoneEl?.querySelector<HTMLElement>("[data-testid=phone-more]")?.focus();
    });
    return (
      <section
        ref={el}
        class="p-sheet"
        data-testid={q.testid}
        aria-label={q.title}
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.key !== "Escape" || docked() || modalOpen()) return;
          const t = e.target as HTMLElement | null;
          if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) {
            e.preventDefault();
            e.stopPropagation();
            el.focus();
            return;
          }
          e.preventDefault();
          e.stopPropagation();
          setPhoneSheet(undefined);
        }}
      >
        <header class="p-sheet-head">
          <b>{q.title}</b>
          <Show when={!docked()}>
            <button class="btn ghost" data-testid="p-sheet-close" aria-label="Close" onClick={() => setPhoneSheet(undefined)}>×</button>
          </Show>
        </header>
        <div class="p-sheet-body">{q.children}</div>
      </section>
    );
  };
  const PlayerSheets = () => (
    <>
      <Show when={inPlayer() && landscape()}>
        <nav class="p-dock-tabs" role="tablist" aria-label="Panel">
          <button class="btn ghost" role="tab" data-testid="dock-events" aria-selected={sheet() === "events"} onClick={dockEvents}>Events</button>
          <button class="btn ghost" role="tab" data-testid="dock-build" aria-selected={!!player.openBuild()} disabled={!lastBuild()} onClick={dockBuild}>Build</button>
          <button class="btn ghost" role="tab" data-testid="dock-scenes" aria-selected={sceneDrawer()} onClick={() => { inSession?.closeGames(); setSceneDrawer(true); }}>Scenes</button>
          {/* Tab's stand-in on a tablet: the same all-builds state as the roster's toggle. */}
          <button class="btn ghost phone-all" data-testid="dock-all-builds" aria-pressed={player.allBuilds() || player.tabHeld()}
            onClick={() => batch(() => { setPhoneSheet(undefined); setSceneDrawer(false); inSession?.closeGames(); player.setOpenBuild(undefined); player.setAllBuilds(!player.allBuilds()); player.setBuildPopover("none"); })}>All builds</button>
        </nav>
      </Show>
      <Show when={sheet() === "events"}>
        <PhoneSheet title="Events" testid="phone-events-sheet">
          <PlayerSide host={player} state={state} art={p.art} scene={scene()} mint={newRecordId} onSaved={savedScene} onUserPlayback={() => stopFollowing("changed the playback")} onBeforeSeek={beforePauseSeek} />
        </PhoneSheet>
      </Show>
      <Show when={phoneSheet() === "layers"}>
        <PhoneSheet title="Map layers" testid="phone-layers-sheet">{mapControls()}</PhoneSheet>
      </Show>
      <Show when={phoneSheet() === "notes"}>
        <PhoneSheet title="Notes" testid="phone-notes-sheet">
          <div class="p-notes">
            <Show when={notesScene()}>
              {(sc) => {
                const idx = () => Math.max(0, state.scenes().findIndex((x) => x.id === sc().id));
                const chip = () => sceneChip(sc().id);
                return (
                  <div class="p-notes-bar">
                    <Show
                      when={state.scenes().length > 1}
                      fallback={
                        <span class="p-notes-scene-label" data-testid="phone-notes-scene-label">
                          {sc().scene.clock != null ? `${formatClock(sc().scene.clock)} · ` : ""}
                          {sceneName(sc().scene.name, idx())}
                        </span>
                      }
                    >
                      <select
                        class="input p-notes-scene"
                        data-testid="phone-notes-scene"
                        aria-label="Scene"
                        value={sc().id}
                        onChange={(e) => {
                          setSceneId(e.currentTarget.value);
                          e.currentTarget.blur();
                        }}
                      >
                        <For each={state.scenes()}>
                          {(s, i) => (
                            <option value={s.id}>
                              {s.scene.clock != null ? `${formatClock(s.scene.clock)} · ` : ""}
                              {sceneName(s.scene.name, i())}
                            </option>
                          )}
                        </For>
                      </select>
                    </Show>
                    <Show when={chip()}>
                      {(c) => (
                        <button
                          type="button"
                          class="btn ghost p-notes-jump"
                          data-testid="phone-notes-jump"
                          aria-label={`Jump, ${formatClock(sc().scene.source!.t)}`}
                          onClick={() => c().go()}
                        >
                          {c().label}
                        </button>
                      )}
                    </Show>
                  </div>
                );
              }}
            </Show>
            <Show when={liveCalloutList().length > 0}>
              <div class="p-notes-group">
                <h3 class="p-notes-head">Replay</h3>
                <ol class="p-callouts p-notes-callouts" data-testid="live-callout-list">
                  <For each={liveCalloutList()}>
                    {(c, i) => (
                      <li style={c.r.color != null ? { "--comment": colorOf(c.r.color), "--comment-ink": inkOn(colorOf(c.r.color)) } : {}}>
                        <b>{i() + 1}</b>
                        <span>{c.r.text}</span>
                      </li>
                    )}
                  </For>
                </ol>
              </div>
            </Show>
            <Show when={notesCallouts().length > 0}>
              <ol class="p-callouts p-notes-callouts" data-testid="callout-list">
                <For each={notesCallouts()}>
                  {(c, i) => (
                    <li style={c.r.color != null ? { "--comment": colorOf(c.r.color), "--comment-ink": inkOn(colorOf(c.r.color)) } : {}}>
                      <b>{i() + 1}</b>
                      <span>{c.r.text}</span>
                    </li>
                  )}
                </For>
              </ol>
            </Show>
            <Show when={notesText().trim().length > 0}>
              <p class="p-note p-notes-text" data-testid="scene-note">
                {notesText()}
              </p>
            </Show>
            <Show when={liveCalloutList().length === 0 && notesCallouts().length === 0 && notesText().trim().length === 0}>
              <p class="p-notes-empty muted" data-testid="phone-notes-empty">
                No notes
              </p>
            </Show>
          </div>
        </PhoneSheet>
      </Show>
      <Show when={phoneSheet() === "more"}>
        <PhoneSheet title="More" testid="phone-more-sheet">
          <div class="p-more">
            <Show when={inPlayer()}>
              <span class="viewonly" data-testid="role-chip">
                {state.canEdit() ? "Can edit" : "View only"} · {teamName(viewpoint() === "sapphire" ? "sapphire" : "amber")} side
              </span>
            </Show>
            <button class="btn ghost" data-testid="phone-match" onClick={() => {
              batch(() => {
                setPhoneSheet(undefined);
                if (!inPlayer()) {
                  stopFollowing("switched to Player");
                  player.setMode("player");
                }
              });
              const openSource = () => {
                const d = phoneEl?.querySelector<HTMLDetailsElement>(".pl-source");
                if (d) d.open = true;
              };
              openSource();
              requestAnimationFrame(openSource);
            }}>Match</button>
            <Show when={inPlayer()}>
              <button class="btn ghost" data-testid="scene-drawer" onClick={() => { setPhoneSheet(undefined); setSceneDrawer(true); }}>Scenes</button>
              <button class="btn ghost p-more-notes" data-testid="phone-notes" onClick={() => setPhoneSheet("notes")}>
                <span>Notes</span>
                <Show when={notesBadgeCount() > 0}>
                  <span class="p-more-count" data-testid="phone-notes-count">{notesBadgeCount()}</span>
                </Show>
              </button>
              <button class="btn ghost" data-testid="phone-laser" onClick={() => { setPhoneSheet(undefined); setTool("laser"); }}>Laser</button>
              <Show when={state.canEdit()}>
                <button class="btn ghost" data-testid="phone-edit" aria-pressed={phoneEdit()} onClick={() => { setPhoneSheet(undefined); setPhoneEdit(true); }}>Edit</button>
              </Show>
              <Show when={state.canEdit() && hasPauseEdits()}>
                <button class="btn ghost" data-testid="phone-match-save" onClick={() => { setPhoneSheet(undefined); savePauseScene?.(); }}>Save as scene</button>
                <Show when={hasPauseEntityOverrides()}>
                  <button class="btn ghost" data-testid="phone-match-reset" onClick={() => { setPhoneSheet(undefined); resetPauseEdits(); }}>Reset</button>
                </Show>
              </Show>
              <FeedbackButton variant="bar" match={feedbackMatch} />
            </Show>
          </div>
        </PhoneSheet>
      </Show>
    </>
  );

  const PhoneBoard = () => (
    <div
      class="phone"
      ref={phoneEl}
      classList={{ "phone-player": inPlayer(), "phone-editing": phoneEdit() }}
      data-testid="board"
      data-board={p.board}
      data-layout="phone"
      style={{ "--me": colorOf(me()?.color ?? 0) }}
    >
      <header
        class="p-top"
        onClick={(e) => {
          if ((e.target as Element | null)?.closest?.("[data-testid=games-open]")) {
            batch(() => {
              setPhoneSheet(undefined);
              setSceneDrawer(false);
              if (player.openBuild()) player.setOpenBuild(undefined);
              if (player.allBuilds()) player.setAllBuilds(false);
              if (player.buildPopover() !== "none") player.setBuildPopover("none");
            });
          }
        }}
      >
        <Wordmark />
        {/* In a session, its title: it opens the Games sheet (sessions.md §8). */}
        <Show when={inSession}>{inSession!.games()}</Show>
        <Show when={!inPlayer()}>
          <span class="viewonly" data-testid="role-chip">
            {state.canEdit() ? "Can edit" : "View only"}<span class="role-side"> · {teamName(viewpoint() === "sapphire" ? "sapphire" : "amber")} side</span>
          </span>
        </Show>
        {/* The tier left the Player bar for the header (prototype): the phone's header too. */}
        <Show when={player.matchId()}><TierChip host={player} /></Show>
        {/* Player: the status strip holds the follow pill; the rest is in More. */}
        <Show when={inPlayer()}>{followChip()}</Show>
        <div class="spacer" />
        <SaveStatus state={state} rejected={rejected()} dismiss={() => setSeenProblems(state.problems().length)} />
        <Show when={!inPlayer()}><FeedbackButton variant="bar" match={feedbackMatch} /></Show>
      </header>
      <Show when={!dead()}>
      <Show when={!inPlayer()}>{followChip()}</Show>
      <Show when={!inPlayer()}>
        <div class="p-title" onPointerDown={swipe}>
          <div class="p-title-text">
            <div class="ord">
              Scene {sceneIndex() + 1} of {state.scenes().length} · {state.title()}
            </div>
            <h1>
              <Show when={scene()?.scene.clock != null}>
                <span class="clock">{formatClock(scene()!.scene.clock)}</span>
              </Show>
              {sceneName(scene()?.scene.name ?? "", sceneIndex())}
            </h1>
          </div>
          <Show when={sceneHasBuilds()}>
            <button
              type="button"
              class="btn ghost p-scene-all-builds"
              data-testid="phone-all-builds"
              aria-pressed={player.allBuilds() || player.tabHeld()}
              aria-expanded={player.allBuilds() || player.tabHeld()}
              aria-controls="phone-all-builds-list"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() =>
                batch(() => {
                  const next = !(player.allBuilds() || player.tabHeld());
                  player.setOpenBuild(undefined);
                  player.setAllBuilds(next);
                  player.setBuildPopover("none");
                })
              }
            >
              All builds
            </button>
          </Show>
        </div>
      </Show>
      <Show when={!inPlayer()} fallback={<PlayerTopBar host={player} state={state} ms={mapState()} art={p.art} vp={viewpoint()} compact onFocus={focusHero} trackedHero={trackedHero} onTrackHero={toggleTrackHero} onSeek={seekMatch} />}>
        <TopBar state={state} host={player} art={p.art} vp={viewpoint()} scene={scene()?.id} ms={sceneState} compact readOnly following={() => following() !== undefined} onPickHero={setHeroPick} onFocus={focusHero} trackedHero={trackedHero} onTrackHero={toggleTrackHero} />
      </Show>
      <div
        class="p-map-wrap"
        ref={(el) => {
          const onToggle = (e: Event) => {
            const d = e.target;
            if (d instanceof HTMLDetailsElement && d.matches("details.map-layers") && d.open) {
              batch(() => {
                if (player.openBuild()) player.setOpenBuild(undefined);
                if (player.allBuilds()) player.setAllBuilds(false);
                if (player.buildPopover() !== "none") player.setBuildPopover("none");
              });
            }
          };
          el.addEventListener("toggle", onToggle, true);
          onCleanup(() => el.removeEventListener("toggle", onToggle, true));
        }}
      >
        <Show when={!inPlayer() && !player.matchId()}>{mapControls()}</Show>
        {mapBox(true)}
        {/* Not over the join card (it would take the focus from your name). */}
        <Show when={joined()}>
          <ReplayPrompt host={player} art={p.art} />
        </Show>
        <Show when={!inPlayer()}><div class="p-tools" role="toolbar" aria-label="Tools">
          <button class={cx("tb", tool() === "select" && "on")} data-testid="tool-select" onClick={() => setTool("select")}>
            <span>{state.canEdit() && phoneEdit() ? "Select" : "Look"}</span>
          </button>
          <button class={cx("tb", tool() === "laser" && "on")} data-testid="tool-laser" onClick={() => setTool("laser")}>
            <span>Laser</span>
          </button>
          <Show when={state.canEdit()}>
            <button class="tb" data-testid="phone-edit" aria-pressed={phoneEdit()} onClick={() => setPhoneEdit(!phoneEdit())}>Edit</button>
            <Show when={phoneEdit()}>
              <For each={["draw", "arrow", "erase"] as const}>{t =>
                <button class={cx("tb", tool() === t && "on")} data-testid={`tool-${t}`} onClick={() => setTool(t)}>{t === "draw" ? "Draw" : t === "arrow" ? "Arrow" : "Erase"}</button>
              }</For>
              <button class="tb" data-testid="phone-undo" onClick={undo}>Undo</button>
              <button class="tb" data-testid="phone-redo" onClick={redo}>Redo</button>
            </Show>
          </Show>
          <Palette value={ink()} set={setInk} />
        </div></Show>
      </div>
      <Show when={!inPlayer() && calloutList().length > 0}>
        <ol class="p-callouts" data-testid="callout-list">
          <For each={calloutList()}>
            {(c, i) => (
              <li style={c.r.color != null ? { "--comment": colorOf(c.r.color), "--comment-ink": inkOn(colorOf(c.r.color)) } : {}}>
                <b>{i() + 1}</b>
                {c.r.text}
              </li>
            )}
          </For>
        </ol>
      </Show>
      <Show when={!inPlayer() && note()?.text}>
        <p class="p-note" data-testid="scene-note">
          {note()!.text}
        </p>
      </Show>
      <Show when={inPlayer() || player.matchId()}>{playerBar(phoneTail())}</Show>
      <Show when={inPlayer() || !!player.matchId()}><PlayerSheets /></Show>
      <Show when={!inPlayer()}>
      <nav class="p-nav" onPointerDown={swipe}>
        <div class="row">
          <button class="btn" data-testid="p-prev" disabled={sceneIndex() <= 0} onClick={() => flipBy(-1)}>
            Prev
          </button>
          <div class="dots" aria-label={`Scene ${sceneIndex() + 1} of ${state.scenes().length}`}>
            <For each={state.scenes()}>{(x) => <i class={cx(x.id === scene()?.id && "on")} />}</For>
          </div>
          <button class="btn" data-testid="p-next" disabled={sceneIndex() >= state.scenes().length - 1} onClick={() => flipBy(1)}>
            Next
          </button>
          <button class="btn ghost p-scenes" data-testid="scene-drawer" onClick={() => setSceneDrawer(true)}>
            Scenes
          </button>
          <Show when={!player.matchId()}>
            <PlayerSwitch host={player} state={state} onSwitch={() => stopFollowing("switched to Player")} />
          </Show>
        </div>
      </nav>
      </Show>
      <Show when={sceneDrawer()}>
        <div class="drawer-scrim" onClick={() => setSceneDrawer(false)} />
        <SceneTree state={state} art={p.art} vp={viewpoint()} board={p.board} current={scene()?.id} onFlip={pickScene} chip={sceneChip} onFull={() => say("Board full")} keys={() => !inPlayer()} drawer onClose={() => setSceneDrawer(false)} />
      </Show>
      {toastView()}
      </Show>
    </div>
  );

  // The map's width on screen, so comments can be drawn at screen size.
  const [mapPx, setMapPx] = createSignal(500);
  /** The map pane (on a phone, the panels are placed relative to it). */
  let mapEl: HTMLDivElement | undefined;
  /** The board area round the map on a desktop: the panels are placed relative to it (#40). */
  let boardEl: HTMLDivElement | undefined;
  const measureBoard = (el: HTMLDivElement) => {
    boardEl = el;
    // A press on a panel leaves the focused control, as a press on the map does (the panels
    // were on the map before #40).
    const onPress = (e: PointerEvent) => {
      const panel = (e.target as Element | null)?.closest?.(".hero-panel, .skull-recap");
      if (panel && !panel.contains(document.activeElement)) leaveControl();
    };
    el.addEventListener("pointerdown", onPress, true);
    onCleanup(() => el.removeEventListener("pointerdown", onPress, true));
    const syncFree = () => {
      const stage = el.parentElement;
      if (!stage) return;
      const ctrl = el.querySelector<HTMLElement>(".map-controls");
      const free = ctrl && ctrl.offsetHeight > 0 ? ctrl.offsetTop : el.clientHeight - 36;
      stage.style.setProperty("--map-free-h", `${Math.max(80, free)}px`);
    };
    queueMicrotask(syncFree);
    const ro = new ResizeObserver(syncFree);
    ro.observe(el);
    const ctrl = el.querySelector<HTMLElement>(".map-controls");
    if (ctrl) ro.observe(ctrl);
    onCleanup(() => ro.disconnect());
  };
  const measureMap = (el: HTMLDivElement) => {
    mapEl = el;
    // A press on the map leaves the focused control too (operator, 2026-11-08); capture, so it
    // happens before the map's own handlers, which may stop the event. A field on the map (a
    // callout being written) keeps its focus.
    const onPress = () => {
      if (!el.contains(document.activeElement)) leaveControl();
    };
    el.addEventListener("pointerdown", onPress, true);
    onCleanup(() => el.removeEventListener("pointerdown", onPress, true));
    queueMicrotask(() => setMapPx(el.clientWidth || 500));
    const ro = new ResizeObserver(() => setMapPx(el.clientWidth || 500));
    ro.observe(el);
    onCleanup(() => ro.disconnect());
  };
  /** Player's transport (desktop and phone), or the way back to it from Sandbox. */
  // On a board with a match the bar never goes: it watches the match, or says which scene is
  // shown and how to get back (spec §6b).
  const playerBar = (tail?: JSX.Element) => (
    <Show when={inPlayer() || player.matchId()} fallback={<PlayerSwitch host={player} state={state} onSwitch={() => stopFollowing("switched to Player")} />}>
      <Player
        host={player}
        state={state}
        art={p.art}
        board={p.board}
        scene={scene()}
        mint={newRecordId}
        onSaved={savedScene}
        onView={(id) =>
          batch(() => {
            stopFollowing("viewed a scene");
            pickScene(id);
          })
        }
        onUserPlayback={() => stopFollowing("changed the playback")}
        tail={tail}
        phone={phone()}
        hasPauseOverrides={hasPauseEntityOverrides}
        onResetPause={resetPauseEdits}
        onBeforePlay={() => clearPausedIfMine(player.t())}
        onBeforeSeek={beforePauseSeek}
        isDraggingEntity={() => !!waveDrag() || !!dragDoor() || !!dragObjHealth() || !!placingDoor() || !!localDraggingSlots?.size}
        bindSave={(f) => (savePauseScene = f)}
      />
    </Show>
  );
  /** A scene saved from the open match: its tree row's chip jumps the match there. */
  const sceneChip = (id: RecordId) => {
    const sc = state.scenes().find((s) => s.id === id)?.scene;
    const src = sc?.source;
    const m = player.matchId();
    if (!src || !m || src.match_id !== Number(m)) return undefined;
    return {
      // The row shows the scene's clock already: the chip repeats the time only if it differs.
      label: sc?.clock === src.t ? "▶" : `▶ ${formatClock(src.t)}`,
      go: () =>
        batch(() => {
          stopFollowing("changed the playback");
          if (inPlayer()) beforePauseSeek(player.t(), src.t);
          player.setMode("player");
          player.control.seek(src.t);
        }),
    };
  };
  // Each marker's status, health, camp and buff: changing when one does, not with every frame
  // (#39). What they read in Player is new once a second.
  const markerKeys = createMemo(() => p.art.model.markers.map((m) => m.key));
  const marks = markerStates({ ms: mapState, player: inPlayer, health: player.showHealth }, markerKeys);
  const markerStatus = marks.status;
  const shownObjStatus = (k: string): ObjectiveStatus | undefined => {
    const d = dragObjHealth();
    if (d && d.key === k) return d.pct === 0 ? "Destroyed" : d.stage === 2 ? "Stage2" : "Active";
    return markerStatus(k);
  };
  const shownObjHealth = (k: string): number | undefined => {
    const d = dragObjHealth();
    if (d && d.key === k) return d.pct > 0 ? d.pct : undefined;
    return marks.health(k);
  };
  const scrubHover = (k: number) => {
    const d = dragObjHealth();
    if (!d) return undefined;
    const m = p.art.model.markers.find((x) => x.key === d.key);
    if (!m) return undefined;
    const at = mapToView(m.at, viewpoint());
    return {
      ref: { kind: "marker" as const, id: m.key },
      spot: { x: at.x, y: at.y, gap: 32 * k, text: objHealthScrubLabel(m.kind, d.pct, d.stage) },
    };
  };
  const mapControls = () => (<MapControls host={player} ms={mapState} heals={heals()} crates={crates()}
              toggleHeals={() => player.setShowHeals(!heals())}
              toggleCrates={() => player.setShowCrates(!crates())}
              flip={flipSide}
              trackChip={phone() ? undefined : trackChip()}
              phone={phone()} />);
  /** The death recap and the hero panels (#35, #37): placed relative to the pane they are in
   * (panelPlace.ts `movable`, their offset parent). On a desktop that is the board area round
   * the map, so they move anywhere in it (#40); on a phone, the map pane (it has no room
   * beside it). */
  const panelsView = () => (
          <>
            <Show when={inPlayer() && player.tl() && skullRecap()}>
              {(d) => <SkullRecap death={d()} timeline={player.tl()!} vision={player.vision()} art={p.art} name={player.playerName} onSeek={seekMatch} onClose={() => setSkullRecap(undefined)} place={player.skullPlace()} onPlace={player.setSkullPlace} escape={heroesShown().length === 0} />}
            </Show>
            <Show when={inPlayer() && player.tl()}>
              <For each={heroSlots()}>
                {(slot) => (
                  <HeroCard
                    open={heroCardSlot(slot)}
                    timeline={player.tl()!}
                    t={player.t()}
                    vision={player.vision()}
                    ms={mapState()}
                    art={p.art}
                    name={player.playerName}
                    onSeek={seekMatch}
                    onClose={() => player.closeHeroPanel(slot)}
                    place={heroPanel(slot)?.at}
                    home={HERO_HOME}
                    onPlace={(at) => player.placeHeroPanel(slot, at)}
                    onPress={() => player.raiseHeroPanel(slot)}
                    z={heroZ(slot)}
                    front={heroesShown().at(-1)?.slot === slot}
                    tracked={trackedHero() === slot}
                    onTrack={() => toggleTrackHero(slot)}
                    phone={phone()}
                  />
                )}
              </For>
            </Show>
          </>
  );
  const mapBox = (phone: boolean) => (
          <div
            ref={measureMap}
            class={phone ? "p-map" : "mapbox"}
            data-testid="map"
            data-view={`${Math.round(view().x)} ${Math.round(view().y)} ${Math.round(view().w)}`}
          >
            <MapView
              art={p.art}
              viewpoint={viewpoint()}
              view={view()}
              live={following() !== undefined}
              overlayRef={setOverlay}
              overlayProps={{
                "data-tool": tool(),
                "data-pan": spaceHeld() ? "on" : undefined,
                "data-placing-door": placingDoor() ? "on" : undefined,
                onContextMenu: (e: MouseEvent) => e.preventDefault(),
              } as never}
              overlayClass={!state.canEdit() && "readonly"}
              status={shownObjStatus}
              // Replay tier or scene obj_health, Health on (or live vertical scrub): each objective's icon filled to its health.
              health={shownObjHealth}
              adjusting={(k) => dragObjHealth()?.key === k}
              waveT={splitOf}
              laneEdges={(k) => laneEdges().get(k)?.()}
              camp={marks.camp}
              buff={marks.buff}
              raisedLane={waveDrag()?.key}
              picked={(k) => objSelection().has(k)}
              showHidden={state.canEdit()}
              heals={heals()}
              crates={crates()}
            >
              <Show when={inPlayer()}>
                <TrooperDots host={player} vp={viewpoint()} k={Math.min(1, view().w / 1000) * (phone ? 1.4 : 1)} />
              </Show>
              <Show when={inPlayer() || mapState().has("doors") || !!placingDoor()}>
                <DoormanDoors
                  art={p.art}
                  vp={viewpoint()}
                  frame={tokenFrame}
                  k={Math.min(1, view().w / 1000) * (phone ? 1.4 : 1)}
                  editable={() => canEditEntities() && state.canEdit() && (!phone || phoneEdit()) && !placingDoor() && (tool() === "select" || tool() === "erase" || tool() === "arrow")}
                  phone={phone}
                  unitsPerPx={() => view().w / (mapPx() * 0.9)}
                  dragDoor={dragDoor}
                  erasingDoors={erasingDoors}
                  placingDoor={placingDoor}
                />
              </Show>
              <Show when={inPlayer() || mapState().has("rifts")}>
                <RiftRings art={p.art} vp={viewpoint()} frame={tokenFrame} mk={Math.min(1, view().w / 1000)} />
              </Show>
              <Layers
                state={state}
                editing={!phone || phoneEdit()}
                art={p.art}
                vp={viewpoint()}
                // In Player, annotation and paused entity edits go to the live layer (spec §6b, #61).
                scene={annScene()}
                tokenScene={activeEditScene()}
                pauseCtx={{
                  board: p.board,
                  matchId: () => (player.matchId() ? Number(player.matchId()) : undefined),
                  tl: player.tl,
                  t: player.t,
                }}
                tool={tool()}
                ink={ink()}
                myColor={me()?.color ?? 0}
                bindPing={(f) => (pingAt = f)}
                focused={focused}
                onOpenHero={openHero}
                trackedHero={trackedHero}
                onTrackHero={toggleTrackHero}
                isCardOpen={(slot) => player.heroPanels().some((h) => h.slot === slot)}
                onCloseCard={(slot) => player.closeHeroPanel(slot)}
                onDragHero={onDragHero}
                onHeroMenu={(id, at, fromToken) => heroMenu?.(id, at, fromToken)}
                placingDoor={placingDoor}
                setPlacingDoor={setPlacingDoor}
                dragDoor={dragDoor}
                setDragDoor={setDragDoor}
                erasingDoors={erasingDoors}
                setErasingDoors={setErasingDoors}
                dragObjHealth={dragObjHealth}
                setDragObjHealth={setDragObjHealth}
                onEditObjHealth={() => {
                  if (!player.showHealth()) player.setShowHealth(true);
                }}
                svg={overlay}
                objectives={objectives}
                markerStatus={markerStatus}
                laneEdges={(k) => laneEdges().get(k)?.()}
                k={Math.min(1, view().w / 1000) * (phone ? 1.4 : 1)}
                selection={selection}
                setSelection={setSelection}
                spaceHeld={spaceHeld}
                showHidden={state.canEdit()}
                waves={waves}
                waveDrag={waveDrag}
                setWaveDrag={setWaveDrag}
                splitOf={splitOf}
                objSelection={objSelection}
                setObjSelection={setObjSelection}
                isOpen={isOpen}
                frame={tokenFrame}
                unitsPerPx={() => view().w / (mapPx() * 0.9)}
                visible={view}
                openComment={openComment}
                setOpenComment={setOpenComment}
                compactCallouts={phone}
                onPan={handlePan}
                onZoom={handleZoom}
              />
              <Show when={inPlayer() || mapState().has("urn")}>
                <UrnMark art={p.art} vp={viewpoint()} frame={tokenFrame} k={Math.min(1, view().w / 1000) * (phone ? 1.4 : 1)} mk={Math.min(1, view().w / 1000)} />
              </Show>
              <Show when={inPlayer() || mapState().has("skulls")}>
                <DeathSkulls art={p.art} vp={viewpoint()} frame={tokenFrame} k={Math.min(1, view().w / 1000) * (phone ? 1.4 : 1)} hit={phone ? 26 * view().w / mapPx() / (Math.min(1, view().w / 1000) * (phone ? 1.4 : 1)) : undefined} hasRecap={inPlayer() ? hasRecap : undefined} onOpenRecap={inPlayer() ? (slot, t) => setSkullRecap({ slot, t }) : undefined} />
              </Show>
              <TeleporterLink art={p.art} vp={viewpoint()} k={Math.min(1, view().w / 1000) * (phone ? 1.4 : 1)} />
              <MarkerTips art={p.art} vp={viewpoint()} hidden={(k) => markerStatus(k) === "Hidden"} shown={() => ({ heals: heals(), crates: crates() })} frame={tokenFrame} t={() => (inPlayer() ? player.t() : (scene()?.scene.source?.t ?? 0))} k={Math.min(1, view().w / 1000) * (phone ? 1.4 : 1)} />
              <Highlight at={inPlayer() ? player.ring() : undefined} vp={viewpoint()} />
              <Show when={inPlayer()}>
                <EventPings host={player} art={p.art} vp={viewpoint()} />
              </Show>
              <HoverLabels k={Math.min(1, view().w / 1000) * (phone ? 1.4 : 1)} override={() => scrubHover(Math.min(1, view().w / 1000) * (phone ? 1.4 : 1))} />
            </MapView>
            {phone && panelsView()}
            <Show when={phone && trackedHeroInfo()}>
              <div class="p-track-chip">{trackChip()}</div>
            </Show>
          </div>
  );
  // The desktop header's right side (spec §4b, The board header): at most 5 avatars (3 at 1440 px
  // and under) and "+N"; one main action; the rest in More.
  const wideQuery = window.matchMedia("(min-width: 1441px)");
  const [wideHeader, setWideHeader] = createSignal(wideQuery.matches);
  const onWideHeader = () => setWideHeader(wideQuery.matches);
  wideQuery.addEventListener("change", onWideHeader);
  onCleanup(() => wideQuery.removeEventListener("change", onWideHeader));
  const shownPeople = () => people().slice(0, (wideHeader() ? 5 : 3) - (me() && joined() ? 1 : 0));
  const [update] = createResource(() => appUpdate());
  const updateLink = () => update()?.kind === "link";
  const editsHere = () => (inSession ? inSession.canEdit() : state.canEdit());
  const mainClone = () => !!state.role() && !editsHere();
  const cloneIcon = () => (
    <svg class="ico" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="8" y="8" width="12" height="12" rx="2" />
      <path d="M16 8V5a1 1 0 00-1-1H5a1 1 0 00-1 1v10a1 1 0 001 1h3" />
    </svg>
  );
  const cloneButton = () => (
    <button class="btn ghost" data-testid="clone" onClick={() => setDialog("clone")}>
      {cloneIcon()}
      Clone
    </button>
  );
  const shareButton = () => (
    <button class="btn primary" data-testid="share" onClick={() => setDialog("share")}>
      <ShareIcon />
      Share
    </button>
  );
  const DOWN = '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>';
  const moreGroups = createMemo((): MoreRow[][] => {
    // A session's tab offers the session's own link (on this tab), never the board's.
    const app = inSession ? inSession.appHref() : openInAppHref({ board: p.board, token: p.token });
    return [
      updateLink() ? [{ label: "Update available", testid: "app-update", href: WINDOWS_APP_PORTABLE_URL, download: true, brass: true, icon: () => <Ico d={DOWN} /> }] : [],
      state.role()
        ? [
            ...(mainClone() ? [] : [{ label: "Clone", testid: "clone", icon: cloneIcon, run: () => setDialog("clone") }]),
            // The board as a file (spec §6): anyone who can see it, as for Clone.
            { label: "Download", testid: "download", icon: () => <Ico d={DOWN} />, run: () => void downloadBoard(p.board, p.token, state.title(), via).then((why) => why && say(why)) },
          ]
        : [],
      app
        ? [
            { label: "Open in app", testid: "open-in-app", href: app, icon: () => <Ico d={'<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h5"/>'} /> },
            { label: "Get the app", testid: "open-in-app-get", href: desktopAppLinks()?.href, download: true, icon: () => <Ico d={'<rect x="3" y="4" width="18" height="13" rx="1.5"/><path d="M8 21h8M12 17v4"/>'} /> },
          ]
        : [],
    ].filter((g) => g.length > 0);
  });
  const toastView = () => <Toast toast={toast} />;

  return (
    <>
    <Show when={!phone()} fallback={<PhoneBoard />}>
    <div class="app board-app" data-testid="board" data-board={p.board} style={{ "--me": colorOf(me()?.color ?? 0) }}>
      <header class="top">
        <Wordmark />
        <Show when={!inSession} fallback={inSession!.title()}>
        <div class="board-title">
          <b data-tip={state.title()}>
            <InlineEdit
              class="title"
              label="Board title"
              testid="board-title"
              editable={state.canEdit() && !!state.metaId()}
              value={state.title()}
              placeholder="…"
              maxLength={LIMITS.max_title}
              bindOpen={(o) => (openTitle = o)}
              onCommit={renameBoard}
            />
          </b>
          <span>
            {state.scenes().length} scene{state.scenes().length === 1 ? "" : "s"}
          </span>
        </div>
        </Show>
        <SaveStatus quiet state={state} rejected={rejected()} dismiss={() => setSeenProblems(state.problems().length)} />
        <Show when={!inSession}>
        <AddGameOnBoard board={p.board} token={p.token} title={state.title()} ready={!!state.role()} />
        </Show>
        <Show when={player.matchId()}><TierChip host={player} /></Show>
        <div class="spacer" />
        <PresentingPill followers={followersOf(state.myPeer())} />
        <FollowChip following={followed()} presenters={presenterList()} noAccess={noAccess()} sceneLabel={sceneLabel} follow={followPresenter} stop={() => stopFollowing()} />
        <div class="spacer" />
        <div class="avatars" data-testid="avatars">
          <Show when={me() && joined()}>
            <span class="av ring" style={{ background: colorOf(me()!.color) }} data-tip={me()!.name}>
              {avatarLetter(me()!.name)}
            </span>
          </Show>
          <For each={shownPeople()}>{(peer) => <Avatar name={peer.state!.name || "?"} color={peer.state!.color} title={peer.state!.name || "Joining"} />}</For>
          <Show when={people().length - shownPeople().length}>
            {(n) => <span class="av more-people" data-testid="avatars-more">+{n()}</span>}
          </Show>
        </div>
        {/* Feedback stays in sight, next to the main action (feedback #52; spec §4b). */}
        <FeedbackButton variant="bar" match={feedbackMatch} />
        {/* The main action (spec §4b): Share for anyone who can edit, Clone for a view link. */}
        <Show when={mainClone()}>{cloneButton()}</Show>
        <Show when={inSession} fallback={<Show when={state.canEdit()}>{shareButton()}</Show>}>{inSession!.share()}</Show>
        <MoreMenu groups={moreGroups()} dot={updateLink()} />
      </header>
      <Show when={inSession}>{inSession!.strip()}</Show>
      <Show when={!dead()}>
      <div class="main">
        <SceneTree
          state={state}
          art={p.art}
          vp={viewpoint()}
          board={p.board}
          current={inPlayer() ? undefined : scene()?.id}
          replay={player.matchId() ? { active: inPlayer(), label: `Match ${player.matchId()}`, go: () => batch(() => { stopFollowing("returned to replay"); player.setMode("player"); }) } : undefined}
          onFlip={pickScene}
          chip={sceneChip} onFull={() => say("Board full")}
          keys={() => !inPlayer()}
        />
        <main class="stage">
          <div class="stage-head" classList={{ "pl-hidden": inPlayer() }}>
            <div class="scene-title">
              <span class="ord">
                Scene {sceneIndex() + 1} of {state.scenes().length}
              </span>
              <h1>
                <InlineEdit
                  class="clock"
                  label="scene clock"
                  testid="scene-clock"
                  placeholder={state.canEdit() ? "–:––" : ""}
                  editable={state.canEdit()}
                  value={formatClock(scene()?.scene.clock)}
                  maxLength={8}
                  onEditing={(on) => state.presence({ focus: on ? (scene()?.id ?? null) : null })}
                  onCommit={(t) => {
                    const c = parseClock(t);
                    const s = scene();
                    if (c === undefined || !s) return false;
                    state.edit([{ Set: { id: s.id, value: { SceneClock: c } } }]);
                  }}
                />{" "}
                <InlineEdit
                  class="scene-name"
                  label="scene name"
                  testid="scene-name"
                  editable={state.canEdit()}
                  value={isUnnamed(scene()?.scene.name ?? "") ? "" : scene()!.scene.name}
                  placeholder={`Scene ${sceneIndex() + 1}`}
                  maxLength={LIMITS.max_scene_name}
                  onEditing={(on) => state.presence({ focus: on ? (scene()?.id ?? null) : null })}
                  onCommit={(t) => {
                    const s = scene();
                    const name = t.trim();
                    if (!s) return false;
                    state.edit([{ Set: { id: s.id, value: { SceneName: name } } }]);
                  }}
                />
              </h1>
            </div>
          </div>
          <Show
            when={!inPlayer()}
            fallback={
              <PlayerTopBar
                host={player}
                state={state}
                ms={mapState()}
                art={p.art}
                vp={viewpoint()}
                onFocus={focusHero}
                trackedHero={trackedHero}
                onTrackHero={toggleTrackHero}
                onSeek={seekMatch}
                pausedEdit={pausedEditable}
                liveScene={liveScene}
                svg={overlay}
                onPickHero={setHeroPick}
                bindMenu={(f) => (heroMenu = f)}
                onPlaceDoorway={startPlaceDoorway}
                onClearDoorways={clearTeamDoorways}
                onDropPortrait={dropPortrait}
              />
            }
          >
            <TopBar state={state} host={player} art={p.art} vp={viewpoint()} scene={scene()?.id} ms={sceneState} following={() => following() !== undefined} onPickHero={setHeroPick} onFocus={focusHero} trackedHero={trackedHero} onTrackHero={toggleTrackHero} bindMenu={(f) => (heroMenu = f)} onPlaceDoorway={startPlaceDoorway} onClearDoorways={clearTeamDoorways} />
          </Show>
          {/* The map takes all the room left, as the largest square that fits. */}
          <div class="mapfit" ref={measureBoard} data-testid="board-area">
            {mapBox(false)}
            {mapControls()}
            {panelsView()}
            <Show when={joined()}>
              <ReplayPrompt host={player} art={p.art} />
            </Show>
          </div>
          {/* One dock under the map, in the page's flow: the tools, then Player's bar. They can't
              overlap whatever their heights; the map shrinks to leave them room. */}
          <div class="dock" data-testid="dock">
          <Toolbar
            tool={tool()}
            setTool={setTool}
            editor={state.canEdit()}
            ink={ink()}
            setInk={setInk}
            canUndo={canUndo()}
            canRedo={canRedo()}
            undo={undo}
            redo={redo}
            undoKeysElsewhere={!!inSession}
            counts={{ ink: inkIds().length, arrows: arrowIds().length, comments: commentIds().length, all: clearIds("all").length }}
            commentsOpen={allOpen()}
            toggleComments={() => {
              setAllOpen(!allOpen());
              setCommentsOpen(p.board, allOpen());
            }}
            clear={(what) => {
              // In transactions that each fit the cap (one undo step each); the toast speaks for
              // what committed, and its Undo takes back exactly those steps.
              const ids = clearIds(what);
              let done = 0;
              let steps = 0;
              for (let i = 0; i < ids.length; i += MAX_OPS_PER_TX) {
                const part = ids.slice(i, i + MAX_OPS_PER_TX);
                if (!state.edit(part.map((id) => ({ Delete: { id } })))) break;
                done += part.length;
                steps += 1;
              }
              if (!steps) return; // refused: the problem toast says why
              const text = done < ids.length ? `${CLEARED[what]}: ${done} of ${ids.length}` : CLEARED[what];
              // In a session, the one history: its Undo is for these steps alone, and goes once
              // anything else is done (review 2026-11-12, finding 3).
              const at = history?.at();
              if (history && at !== undefined) say(text, { label: "Undo", run: () => void history.undoSince(at, p.board, steps), live: () => history.live(at) });
              else say(text, { label: "Undo", run: () => Array.from({ length: steps }).forEach(() => undo()) });
            }}
          />
          {playerBar()}
          </div>
          {toastView()}
        </main>
        <aside class="side">
          {/* Player: the events list. A scene: its note (feedback #57). */}
          <Show when={inPlayer()}>
          <Show when={player.tl()} fallback={<section class="side-empty">Load a match to browse its events.</section>}>
            <PlayerSide host={player} state={state} art={p.art} scene={scene()} mint={newRecordId} onSaved={savedScene} onUserPlayback={() => stopFollowing("changed the playback")} onBeforeSeek={beforePauseSeek} />
          </Show>
          </Show>
          <section class="people-section">
            <h2>
              People here <small>{people().length + (joined() ? 1 : 0)} online{presentersHere().length ? ` · ${presentersHere().length} presenting` : ""}</small>
            </h2>
            <PeopleList
              me={joined() ? me() : undefined}
              myRole={state.role()}
              myPeer={state.myPeer()}
              peers={people()}
              following={followingHere() ?? (following() !== undefined && across?.holds() ? FAR_PEER : undefined)}
              followingName={followed()?.state?.name}
              noAccess={noAccess()}
              followersOf={followersOf}
              sceneLabel={sceneLabel}
              follow={follow}
              stop={() => stopFollowing()}
              rename={() => setJoined(false)}
            />
            {/* The session's people on other tabs (sessions.md §8), each with Follow. */}
            <Show when={across && across.elsewhere().length > 0}>
              <h3 class="people-group">
                Session <small>{across!.elsewhere().length}</small>
              </h3>
              <SessionPeople
                list={across!.elsewhere()}
                followingSeat={following() !== undefined ? across!.seat() : undefined}
                noAccess={noAccess()}
                follow={(x) => follow(x.peer, x.state?.seat ?? undefined, x)}
                stop={() => stopFollowing()}
              />
            </Show>
          </section>
          <Show when={!inPlayer()}>
          <section class="note-section">
            <h2>
              Scene note
              <For each={noteEditors()}>
                {(x) => (
                  <span class="note-tag" data-testid="note-editing" style={{ background: colorOf(x.state!.color) }}>
                    {x.state!.name || "Someone"} · editing
                  </span>
                )}
              </For>
            </h2>
            <Show when={state.canEdit()} fallback={<div class="note">{note()?.text}</div>}>
              <textarea
                class="note note-edit"
                data-testid="scene-note-edit"
                aria-label="Scene note"
                maxLength={LIMITS.max_note}
                value={noteDraft() ?? note()?.text ?? ""}
                // The field leaves the page when Player opens (feedback #57), and a field removed
                // while it has the focus gets no blur: a follower typing here when their
                // presenter enters Player would lose the text and stay "editing" for everyone.
                // So leaving the page is leaving the field.
                ref={(el) => onCleanup(() => inNote && leaveNote(el.value))}
                onFocus={() => {
                  inNote = true;
                  state.presence({ focus: noteFocus() });
                }}
                onInput={(e) => setNoteDraft(e.currentTarget.value)}
                onBlur={(e) => leaveNote(e.currentTarget.value)}
              />
            </Show>
          </section>
          </Show>
        </aside>
      </div>
      </Show>
    </div>
    </Show>
    <Show when={dialog() === "share" && state.canEdit() && !inSession}>
      <ShareDialog
        board={p.board}
        token={p.token}
        role={state.role() === "owner" ? "owner" : "edit"}
        onClose={() => setDialog(undefined)}
        onClone={() => setDialog("clone")}
      />
    </Show>
    <Show when={heroPick() && state.canEdit()}>
      <HeroPicker
        heroes={heroList().filter((h) => h.playable)}
        slot={pickedSlot()}
        name={pickedSlot() ? slotDisplayName(pickedSlot()!) : undefined}
        current={pickedSlot() ? heroIn(pickedSlot()!) : null}
        clearable={!inPlayer() && !ownHeroes()}
        takenBy={takenBy(heroPick())}
        onPick={(hero) => {
          const id = heroPick();
          setHeroPick(undefined);
          if (!id) return;
          if (inPlayer()) {
            const live = liveScene();
            const clock = currentPauseClock();
            if (!live || clock === undefined || hero == null || !pausedEditable()) return;
            const slot = state.roster().find((s) => s.id === id);
            const curHero = slot ? mapState().hero(slotKey(slot.slot.team, slot.slot.slot)).hero() : null;
            if (hero === curHero) return;
            const pl = state.playersIn(live).find((x) => x.state.slot === id);
            if (!pl) return;
            prepareLivePauseEdit(state, live, clock);
            const ops = pauseHeroOps(state.records as never, live, clock, pl, hero);
            if (ops.length) state.edit(ops);
            return;
          }
          // In a scene that holds its heroes the pick is the scene's; else the board's.
          const pl = state.playersIn(scene()?.id).find((x) => x.state.slot === id);
          const ops = pickHeroOps(ownHeroes(), id, pl && { id: pl.id, more: pl.state.more }, hero);
          if (ops.length) state.edit(ops);
        }}
        onClose={() => setHeroPick(undefined)}
      />
    </Show>
    <Show when={dialog() === "clone" && !dead()}>
      <CloneDialog board={p.board} token={p.token} {...(via ? { via } : {})} title={state.title()} onClose={() => setDialog(undefined)} />
    </Show>
    <Show when={justCloned() && state.role() === "owner" && joined() && !dialog()}>
      <div class="owner-note landed-note" data-testid="owner-note">
        <svg class="ico" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 3l7 4v5c0 4.5-3 8-7 9-4-1-7-4.5-7-9V7z" />
        </svg>
        <div>
          <b>You own this copy</b>
        </div>
        <button class="btn primary small" onClick={() => (setJustCloned(false), setDialog("share"))}>
          Share
        </button>
        <button class="btn ghost small" aria-label="Dismiss" onClick={() => setJustCloned(false)}>
          Later
        </button>
      </div>
    </Show>
    <Show when={dead()}>
      <Show when={inSession} fallback={<DeadLink revoked={revoked()} />}>
        <div class="banner revoked no-access" role="alert" data-testid="no-access">
          <b>No access</b>
        </div>
      </Show>
    </Show>
    <Show when={outdated()}>
      <div class="update-banner" role="alert" data-testid="update-available">
        Update available
        <button class="btn small" data-testid="update-reload" onClick={() => location.reload()}>
          Reload
        </button>
      </div>
    </Show>
    <Show when={asksName(joined(), state.connection(), !!inSession)}>
      <JoinCard title={state.title() || (inSession?.name() ?? "")} others={people().map((x) => x.state!.name).filter(Boolean)} initial={me()} onJoin={join} />
    </Show>
    </>
  );
}
