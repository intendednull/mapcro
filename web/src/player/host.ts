// Player's state for one board (spec §6b): the attached matches, the open match's timeline and
// replay job, the playback clock, the mode (Player or Sandbox) and the jump highlight. The
// board creates one; Player renders it; following reads and writes its playback.

import type { Via } from "../gen/Via";
import { batch, createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js";
import { type MatchEvent, type Timeline, tierOf, playersAt } from "../match/timeline";
import type { Shown } from "../mapstate/frame";
import { Api, type JobState, MODE_CODES, busy } from "./api";
import { bridge, desktopParserFormat } from "./desktop";
import { markOutdated } from "./reparse";
import { freezeDeep, isFetched, timelines } from "./timelineCache";
import { type Notice, type Step, type Unavailable, idFromName, isDem, looksLikeDemo, noticeFor, unavailableFor } from "./notice";
import { NOT_DEM } from "./ReplayHelp";
import { type BrowserParseResult, parseDemoInBrowser } from "./wasmParse";
import { type Handoff, takeHandoff } from "./handoff";
import { type Playback, SPEEDS, clampT, follow, rebase, tAt } from "./clock";
import { type Pt, worldToMap } from "../map/transform";
import { type EventGroup, GROUPS, eventKey } from "./events";
import { mapCratesShown, mapHealsShown, setMapCratesShown, setMapHealsShown, chooseSummary, markOpened, openedHere, playerLastSeenShown, playerNamesShown, playerVision, setPlayerLastSeenShown, setPlayerNamesShown, setPlayerVision, summaryChosen, takeStartAt } from "../core/device";
import type { Vision } from "./vision";
import type { PlayerVision } from "../gen/PlayerVision";
import type { DeathRef } from "../gen/DeathRef";
import type { SlotRef } from "../gen/SlotRef";
import type { BuildPopover } from "../gen/BuildPopover";
import type { HeroPanel } from "../gen/HeroPanel";
import type { PanelPlace } from "../gen/PanelPlace";
import { type Death, type HeroPanelOpen, type Place, deathKey } from "./layers";
import { type BoardKey as ViewKey, type ValueOf, clipText, createViewState } from "./viewstate";
import { VIEW_STATE } from "../gen/viewState";
import { type TabOwn, tabOwn, withOwn } from "../session/tabview";

export type Mode = "player" | "sandbox";

/** Presence's `playback` (crates/engine/src/wire.rs `Playback`). */
export interface PlaybackPresence {
  player: boolean;
  match_id: number;
  t: number;
  playing: boolean;
  speed: number;
  /** The event jumped to while it's pinned: its `eventKey`, and the match time it landed at. */
  jump?: { key: string; at: number } | null;
  /** Whose vision the map draws (`null` team: All) and Show last seen location. */
  vision?: PlayerVision | null;
  /** The open panels (wire.rs `Playback`): left out when closed. */
  skull_recap?: DeathRef;
  event_recap?: DeathRef;
  inspect?: SlotRef;
  all_builds?: boolean;
  build_popover?: BuildPopover;
  event_filters?: number;
  event_search?: string;
  /** Where the map's death recap and the hero panels were moved to (#35, #37). */
  skull_place?: PanelPlace;
  hero_panels?: HeroPanel[];
}

/**
 * What a session's tab remembers of Player (sessions.md §4.2, session/tabview.ts): the match and
 * its playback as the screen showed them, the mode, and what its user set there of Vision and
 * the map layers (the rest are this browser's).
 */
export interface PlayerRemembered {
  mode?: Mode;
  match?: string;
  t?: number;
  playing?: boolean;
  speed?: number;
  layers?: Partial<Record<"troopers" | "health" | "pings" | "cc" | "movement" | "heals" | "crates", boolean>>;
  vision?: Vision;
  lastSeen?: boolean;
}

export function createPlayerHost(
  board: string,
  token: string,
  via?: Via,
  remembered?: PlayerRemembered,
  parseRunner: typeof parseDemoInBrowser = parseDemoInBrowser,
) {
  const api = new Api(board, token, via);
  const [matches, setMatches] = createSignal<number[]>([]);
  const [mode, setModeRaw] = createSignal<Mode>("sandbox");
  /**
   * Watching the match ("player") or viewing a scene ("sandbox"; spec §6b). Leaving the match
   * holds its playback where it was, paused, and coming back resumes it as it was.
   */
  const [held, setHeld] = createSignal<{ t: number; playing: boolean }>();
  /**
   * The user's own choice of mode (a scene picked, Back to the replay). Made while the tab is
   * still opening (its matches not known yet, or its match not drawn), it stands: the match that
   * opens behind it doesn't take the tab to Player, and the tab remembers it (sessions.md §4.2).
   */
  let chose: Mode | undefined;
  const setMode = (m: Mode) => {
    if (!untrack(settled)) chose = m;
    enter(m);
  };
  /** The mode changes: the user's (`setMode`), a match opening, or a presenter's while following. */
  const enter = (m: Mode) => {
    if (m === mode()) return;
    jumped();
    const n = performance.now();
    if (m === "sandbox") {
      const p = rebase(playback(), n, duration());
      setHeld({ t: p.t, playing: p.playing });
      setPlayback({ ...p, playing: false });
    } else {
      const h = held();
      if (h) setPlayback({ ...playback(), t: h.t, playing: h.playing, at: n });
      setHeld(undefined);
    }
    setModeRaw(m);
  };
  /**
   * The view state the registry holds (player/viewstate.ts; crates/engine/src/view_state.rs has
   * each key's follow policy). While you follow, a presenter's values are drawn (spec §8); a
   * change of your own to what the map draws stops following and keeps what you saw with it;
   * Stop following, or the presenter leaving, brings your own back. Map layers: troopers, health
   * and pings on by default (operator, 2026-11-08), CC and movement off; Heals and Heavy boxes
   * remembered in this browser. Vision (spec §6b): every hero, or one team's view, where an enemy
   * out of its sight isn't drawn (with Last seen, a ghost where it was last seen); remembered
   * here. Players' names (spec §6b "Names"): this browser's alone, never in presence. The panels
   * (the skull's recap, the events list's recaps, the top bar's builds and the popover open in
   * one, operator 2026-11-11) and the events list's filters and search: a follower opens,
   * closes and filters with its presenter, and may change its own without stopping; the
   * presenter's next change wins.
   */
  const REMEMBER: Partial<Record<ViewKey, (v: never) => void>> = {
    "layer.heals": setMapHealsShown,
    "layer.crates": setMapCratesShown,
    names: setPlayerNamesShown,
    "vision.team": setPlayerVision,
    "vision.last_seen": setPlayerLastSeenShown,
  };
  /** Your own change that stops following: Board says how (`onStop`). */
  let stopFollow: (() => void) | undefined;
  /**
   * The map layers, Vision and Show last seen set on this tab, here or before it was left: the
   * tab's own (sessions.md §4.2). A presenter's values are never among them, unless your own
   * change keeps them (`onOwn` is called for those too).
   */
  let own: TabOwn = tabOwn(remembered);
  const viewState = createViewState(
    {
      // A tab's own, where it remembers them (sessions.md §4.2); else this browser's.
      "layer.troopers": remembered?.layers?.troopers ?? true,
      "layer.health": remembered?.layers?.health ?? true,
      "layer.pings": remembered?.layers?.pings ?? true,
      "layer.cc": remembered?.layers?.cc ?? false,
      "layer.movement": remembered?.layers?.movement ?? false,
      "layer.heals": remembered?.layers?.heals ?? mapHealsShown(),
      "layer.crates": remembered?.layers?.crates ?? mapCratesShown(),
      "builds.all": false,
      names: playerNamesShown(),
      "vision.team": remembered?.vision ?? playerVision(),
      "vision.last_seen": remembered?.lastSeen ?? playerLastSeenShown(),
      "recap.skull": undefined,
      "recap.event": [],
      "builds.inspect": undefined,
      "builds.popover": "none",
      "recap.skull.place": undefined,
      "heroes.panels": [],
      "events.filter.death": false,
      "events.filter.ult": false,
      "events.filter.objective": false,
      "events.filter.mid_boss": false,
      "events.filter.rift": false,
      "events.filter.powerup": false,
      "events.filter.urn": false,
      "events.filter.souls": false,
      "events.filter.purchase": false,
      "events.search": "",
      "events.search.names": playerNamesShown() ? "on" : "off",
    },
    {
      onOwn: (k, v) => {
        REMEMBER[k]?.(v as never);
        own = withOwn(own, k, v);
      },
      onStop: () => stopFollow?.(),
    },
  );
  /** A key's value, and your own choice of it. */
  const showing = <K extends ViewKey>(k: K) => () => viewState.get(k);
  const choosing = <K extends ViewKey>(k: K) => (v: ValueOf<K>) => viewState.set(k, v);
  const showTroopers = showing("layer.troopers");
  const setShowTroopers = choosing("layer.troopers");
  const showHealth = showing("layer.health");
  const setShowHealth = choosing("layer.health");
  const showCC = showing("layer.cc");
  const setShowCC = choosing("layer.cc");
  const showMovement = showing("layer.movement");
  const setShowMovement = choosing("layer.movement");
  const showPings = showing("layer.pings");
  const setShowPings = choosing("layer.pings");
  const showHeals = showing("layer.heals");
  const setShowHeals = choosing("layer.heals");
  const showCrates = showing("layer.crates");
  const setShowCrates = choosing("layer.crates");
  const showNames = showing("names");
  const setShowNames = choosing("names");
  const vision = showing("vision.team") as () => Vision;
  const setVision = choosing("vision.team") as (v: Vision) => void;
  const showLastSeen = showing("vision.last_seen");
  const setShowLastSeen = choosing("vision.last_seen");
  /** What presence's `layers` says. */
  const layersWire = () => viewState.wire("layers").layers as number;
  const skullRecap = showing("recap.skull");
  const setSkullRecap = choosing("recap.skull");
  const eventRecapOpen = (d: Death) => viewState.get("recap.event").some((x) => deathKey(x) === deathKey(d));
  const setEventRecapOpen = (d: Death, open: boolean) => {
    // The details' toggle event fires for a change made here too: a repeat changes nothing.
    if (open === untrack(() => eventRecapOpen(d))) return;
    const rest = untrack(() => viewState.get("recap.event")).filter((x) => deathKey(x) !== deathKey(d));
    viewState.set("recap.event", open ? [...rest, d] : rest);
  };
  /** Where the map's death recap was moved to (#35): none, where it opens. */
  const skullPlace = showing("recap.skull.place");
  const setSkullPlace = choosing("recap.skull.place");
  /** The hero panels open from the map's tokens (#37), back to front, each where it was put. */
  const heroPanels = showing("heroes.panels");
  const setHeroPanels = (f: (list: HeroPanelOpen[]) => HeroPanelOpen[]) => viewState.set("heroes.panels", f(untrack(heroPanels)));
  /** A hero's panel: opened at `at`, or brought to the front when it is open. Past every
   * hero's, the one at the back closes. */
  const openHeroPanel = (slot: string, at: Place) =>
    setHeroPanels((list) => {
      const was = list.find((h) => h.slot === slot);
      return [...list.filter((h) => h.slot !== slot), was ?? { slot, at }].slice(-VIEW_STATE["heroes.panels"].max);
    });
  const closeHeroPanel = (slot: string) => setHeroPanels((list) => list.filter((h) => h.slot !== slot));
  const placeHeroPanel = (slot: string, at: Place) => setHeroPanels((list) => list.map((h) => (h.slot === slot ? { ...h, at } : h)));
  /** A press on a hero panel brings it to the front. */
  const raiseHeroPanel = (slot: string) => setHeroPanels((list) => (list.at(-1)?.slot === slot || !list.some((h) => h.slot === slot) ? list : [...list.filter((h) => h.slot !== slot), list.find((h) => h.slot === slot)!]));
  const openBuild = showing("builds.inspect");
  const setOpenBuild = choosing("builds.inspect");
  const allBuilds = showing("builds.all");
  const setAllBuilds = (on: boolean | ((was: boolean) => boolean)) => viewState.set("builds.all", typeof on === "function" ? on(untrack(allBuilds)) : on);
  const [tabHeld, setTabHeld] = createSignal(false);
  /** Which of Effects and Build order is open in the inspected build (BuildColumn.tsx). */
  const buildPopover = showing("builds.popover");
  const setBuildPopover = choosing("builds.popover");
  /** The events list's filter chips (events.ts `GROUPS`) and search. */
  const eventFilters = () => new Set(GROUPS.filter((g) => viewState.get(`events.filter.${g.id}`)).map((g) => g.id));
  const setEventFilter = (g: EventGroup, on: boolean) => viewState.set(`events.filter.${g}`, on);
  const eventSearch = showing("events.search");
  /** Your own search finds by name as your Names says, and says so to followers. */
  const ownSearchNames = () => (untrack(showNames) ? "on" : "off");
  const setEventSearch = (q: string) =>
    batch(() => {
      viewState.set("events.search.names", ownSearchNames());
      viewState.set("events.search", clipText(q, VIEW_STATE["events.search"].max));
    });
  // While the search's way of finding is your own, it follows your Names.
  createEffect(() => {
    if (!viewState.heard("events.search.names")) viewState.set("events.search.names", showNames() ? "on" : "off");
  });
  /** The search is a presenter's (operator 2026-11-11): it may hold a player's name, so with
   * Names off its box shows none of it. */
  const eventSearchHeard = () => viewState.heard("events.search");
  /** Whether the search finds players by name: as the presenter's Names, for theirs (an older
   * presenter's says nothing: your own Names). */
  const eventSearchByName = () => {
    const n = viewState.get("events.search.names");
    return n === "own" ? showNames() : n === "on";
  };
  /** The player's name in a slot when names are shown and the timeline has one: the top bar and
   * the events and a scene's tokens read names here, Player's tokens through their frame
   * (`playerHero`, which checks `showNames` too). */
  const playerName = (team: string | null | undefined, slot: number | null | undefined): string | undefined =>
    (showNames() && tl()?.players.find((p) => p.team === team && p.slot === slot)?.name) || undefined;
  /** The events the list shows under its filters and search (absent: every event). */
  const [pingable, setPingable] = createSignal<MatchEvent[]>();
  const [pings, setPings] = createSignal<EventPing[]>([]);
  /**
   * Bumped on every break in the playback clock (a seek, a scrub, a jump, a new match, a mode
   * switch, a presenter's jump a follower adopts): pings fire only on a continuous run.
   */
  let jumps = 0;
  const jumped = () => void jumps++;
  /** The events list's lead, shared with the arrow keys (spec §6b). */
  const [lead, setLead] = createSignal(5);
  const [matchId, setMatchId] = createSignal<string>();
  const [tl, setTl] = createSignal<Timeline>();
  const [status, setStatus] = createSignal("");
  const [job, setJob] = createSignal<JobState>();
  /** What went wrong with the open match: its metadata, its fetch, or an upload (a code). */
  const [problem, setProblem] = createSignal<{ code: string; step: Step }>();
  /** This tab's upload in flight: the match, the bytes sent and the total. */
  const [sent, setSent] = createSignal<{ id: string; loaded: number; total: number }>();
  /** The open match's `.dem` file picked in this tab, kept so browser parsing needs no re-pick. */
  const [localFile, setLocalFile] = createSignal<{ id: string; file: File }>();
  /** This tab's browser WASM parse progress (`0..=100`), while running. */
  const [parsePct, setParsePct] = createSignal<{ id: string; pct: number }>();
  type Inflight = {
    id: string;
    ctl: AbortController;
    kind: "upload" | "local" | "browser";
    superseded?: boolean;
    opts?: { attach?: boolean; opened?: () => void };
    releasing?: Promise<void>;
    done?: Promise<void>;
  };
  let inflight: Inflight | undefined;
  /** Whether this tab already holds the open match's `.dem` file. */
  const hasLocalFile = () => {
    const l = localFile();
    return !!l && l.id === matchId();
  };
  /** The browser WASM parse's percent, for this match while running. */
  const browserParsePct = () => {
    const p = parsePct();
    return p && p.id === matchId() ? p.pct : undefined;
  };
  /** The upload's percent, for this match. */
  const progress = () => {
    const s = sent();
    return s && s.id === matchId() ? Math.floor((s.loaded / Math.max(1, s.total)) * 100) : undefined;
  };
  const [playback, setPlayback] = createSignal<Playback>({ t: 0, playing: false, speed: 1, at: performance.now() });
  const [now, setNow] = createSignal(performance.now());
  const [highlight, setHighlight] = createSignal<{ event: MatchEvent; place: Pt | undefined; key: number }>();
  const duration = () => tl()?.duration_s ?? 0;
  /** Playback position now, ticking each frame while it plays. */
  // `now` isn't ticking while paused: read the wall clock afresh when the playback changes.
  const t = createMemo(() => {
    const pb = playback();
    return tAt(pb, Math.max(now(), pb.at), duration());
  });
  /** The whole second t is in: the clock for what the timeline holds per second (souls, ults,
   * objectives; TD-50). A reader of samples asks at `second()`, never at `t()`, so it runs once
   * a second while a replay plays, not once a frame. */
  const second = createMemo(() => Math.floor(t()));

  // One frame clock while playing; it stops itself at the end.
  let raf = 0;
  createEffect(() => {
    cancelAnimationFrame(raf);
    if (!playback().playing) return setNow(performance.now());
    const tick = () => {
      setNow(performance.now());
      if (playback().playing && t() >= duration()) setPlayback({ ...playback(), t: duration(), playing: false, at: performance.now() });
      else raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  });
  onCleanup(() => cancelAnimationFrame(raf));

  /**
   * Whether this moment continues the last in playback (MatchPreview `fade`): the same match,
   * view and run (no seek, scrub or jump), and under a second since the last (a tab back from
   * the background, a stalled box, snaps). A memo on t, however many read it.
   */
  let run: { jumps: number; view: Vision; ghosts: boolean; tl: Timeline | undefined; wall: number } | undefined;
  const continuous = createMemo(() => {
    t();
    const now = { jumps, view: vision(), ghosts: showLastSeen(), tl: tl(), wall: performance.now() };
    const was = run;
    run = now;
    return !!was && was.jumps === now.jumps && was.view === now.view && was.ghosts === now.ghosts && was.tl === now.tl && now.wall - was.wall < 1000;
  });

  const control = {
    seek(to: number) {
      jumped();
      // Any seek but a jump's own lets the list follow playback again (a jump re-pins after it).
      setPinned(undefined);
      const n = performance.now();
      setPlayback({ ...rebase(playback(), n, duration()), t: clampT(to, duration()), at: n });
    },
    play(on: boolean) {
      const n = performance.now();
      const p = rebase(playback(), n, duration());
      // Play at the end starts over.
      setPlayback({ ...p, t: on && p.t >= duration() ? 0 : p.t, playing: on });
    },
    speed(s: number) {
      setPlayback({ ...rebase(playback(), performance.now(), duration()), speed: s });
    },
  };

  let poll: ReturnType<typeof setTimeout> | undefined;
  // The board unmounted (sessions.md §4.1): nothing of this host runs on. The upload in flight
  // stops (waiting for its turn too: its place is given back), as a page left would stop it, and
  // no poll is set again by an answer that comes after. Every step that makes a request checks
  // `gone` first and again after each wait, so an answer that comes after the board left (its
  // matches, a timeline, an attach) starts nothing: no request, and no upload its cleanup could
  // no longer stop.
  let gone = false;
  onCleanup(() => {
    gone = true;
    clearTimeout(poll);
    setLocalFile(undefined);
    setParsePct(undefined);
    inflight?.ctl.abort();
  });
  /** Follow the replay job until it settles; a finished one swaps the replay in. */
  const watch = async (id: string) => {
    clearTimeout(poll);
    if (gone) return;
    try {
      // This tab's own upload (waiting for its turn, then sending) is the truth while it runs;
      // its end watches again.
      if (inflight?.id === id) return;
      const j = await api.job(id);
      if (gone || !j || matchId() !== id) return;
      const was = job()?.state;
      setJob(j);
      if (j.state === "done" && was !== "done") await loadTimeline(id, true);
      if (busy(j)) poll = setTimeout(() => void watch(id), 1500);
    } catch {
      poll = setTimeout(() => void watch(id), 5000);
    }
  };

  /**
   * Load the match's timeline. What this page holds of it (player/timelineCache.ts) is drawn at
   * once, and the server is asked all the same, with the validators held: it answers "the same",
   * or sends the timeline that replaced it, or refuses, and what was drawn early goes. `placed`
   * runs once, when the timeline first shows and its playback is set: where to be in it.
   */
  const loadTimeline = async (id: string, keep: boolean, placed?: () => void) => {
    if (gone) return;
    const show = (next: Timeline, keep: boolean) => {
      const had = !!tl();
      setTl(next);
      setStatus("");
      if (problem()?.step === "load") setProblem(undefined);
      if (keep && had) return;
      jumped();
      setPinned(undefined);
      setPlayback({ t: Math.min(next.duration_s, 600), playing: false, speed: playback().speed, at: performance.now() });
      // On a scene already (picked while this was on its way): the match waits behind it at its
      // place, not where the empty Player was left (0:00).
      if (mode() === "sandbox") setHeld({ t: Math.min(next.duration_s, 600), playing: false });
      placed?.();
    };
    const held = timelines.candidates(board, id);
    const asked = api.timeline(id, held.map((h) => h.etag));
    let early = !tl() ? held[0] : undefined;
    if (early) {
      // After the board's document, never before it: a timeline's first draw takes far longer
      // than the document's, and held it back (sessions.md §10 phase 3, measured).
      asked.catch(() => {});
      await documentDrawn;
      if (gone || matchId() !== id) return;
      if (tl()) early = undefined;
      else show(early.tl, keep);
    }
    // No answer (offline): what's drawn stays, and the caller says so.
    const r = await asked;
    if (gone || matchId() !== id) return;
    if ("error" in r) {
      // No answer of the server's (a 502 from the proxy mid-deploy, a 429): as none at all.
      // What's drawn stays, and what this page holds. With nothing drawn there was nothing
      // held to draw either, and the problem shows.
      if (r.unknown && tl()) return;
      // Refused: nothing this page held of it is shown, or kept for this board.
      timelines.drop(board, id);
      if (early && tl() === early.tl) setTl(undefined);
      setStatus("");
      // An upload's failure says more (a handed-off upload can fail before this answers).
      if (problem()?.step !== "upload") setProblem({ code: r.error, step: "load" });
      return;
    }
    // The answer isn't this board's own upload: one held for it is no longer what it has. The
    // summary (no validator): the server has no replay of the match, so the fetched one held
    // goes too, or every open would draw it and then swap to the summary.
    const etag = "same" in r ? r.same : r.etag;
    if (etag === undefined) timelines.forget(board, id);
    else if (isFetched(etag)) timelines.drop(board, id);
    // Every timeline shown is frozen, kept or not (the metadata summary has no validator): a
    // write to one throws wherever it came from, in the tests as in a page that holds it.
    const next = "same" in r ? timelines.confirm(board, id, r.same)?.tl : r.etag !== undefined ? timelines.put(board, id, r.etag, r.tl, r.chars) : freezeDeep(r.tl);
    // "The same" as one dropped meanwhile (the cache made room): asked again, plainly.
    if (!next) return loadTimeline(id, keep || !!early, placed);
    if (next !== tl()) return show(next, keep || !!early);
    setStatus("");
    if (problem()?.step === "load") setProblem(undefined);
  };

  // On the API summary, keep an eye out for the replay: someone else's upload or fetch upgrades
  // this view too, in place (operator, 2026-11-08).
  createEffect(() => {
    const id = matchId();
    const m = tl();
    if (!id || !m || m.tier === "replay" || busy(job())) return;
    const timer = setInterval(() => {
      void api.job(id).then((j) => {
        if (gone || !j || matchId() !== id) return;
        if (j.state === "done") void loadTimeline(id, true);
        if (j.state !== job()?.state) setJob(j);
        if (busy(j)) void watch(id);
      });
    }, 5000);
    onCleanup(() => clearInterval(timer));
  });

  /** Open a match: attach it (editors), load its timeline and its replay job's state. */
  const open = async (id: string, opts: { attach: boolean; at?: number; back?: PlayerRemembered; auto?: boolean } = { attach: false }) => {
    if (gone) return;
    if (!/^[1-9]\d{0,11}$/.test(id)) return setStatus("Invalid id");
    if (localFile()?.id !== id) setLocalFile(undefined);
    if (inflight && (inflight.kind === "local" || (inflight.id !== id && inflight.kind === "browser"))) inflight.ctl.abort();
    setMatchId(id);
    setTl(undefined);
    setJob(undefined);
    setProblem(undefined);
    setOpener(undefined);
    setPrompted(false);
    setArmed(false);
    setStatus("Loading");
    // A tab left on a scene comes back on it, its match held behind it (sessions.md §4.2). So
    // does one whose user picked a scene while the board's own match (`auto`) was on its way.
    const onScene = opts.auto && chose ? chose === "sandbox" : opts.back?.mode === "sandbox";
    if (!onScene) enter("player");
    try {
      // The timeline first: a match refused for its mode is never attached (2026-11-08).
      // A newer open() may replace this match meanwhile: it's placed only as it shows (finding 10).
      await loadTimeline(id, false, () => {
        if (opts.at !== undefined) control.seek(opts.at);
        if (opts.back) comeBack(opts.back);
        // Drawn, if only from this page's copy: what the user does from here is the tab's to
        // remember, whenever the server's answer comes.
        setSettled(true);
      });
      if (gone) return;
      let attached = false;
      if (opts.attach && matchId() === id && !MODE_CODES.has(problem()?.code ?? "") && (await api.attach(id))) {
        attached = true;
        setMatches([Number(id), ...matches().filter((m) => m !== Number(id))]);
      }
      // This tab opened the match (Load here, or the landing's Open match before the reload):
      // the prompt is its to see (spec §6b), unless this browser chose the summary already.
      if (matchId() === id && (attached || openedHere(board, id))) {
        markOpened(board, id);
        setOpener(id);
        setArmed(!summaryChosen(id));
      }
      await watch(id);
    } catch {
      setStatus("Offline");
    }
  };

  /**
   * This tab's turn to upload `bytes` (spec §6a, the queue): asked for, then asked again every
   * two seconds while waiting, which keeps it, showing how many are ahead. Resolves to `ready`,
   * `done` (the board has the match's fetched replay: nothing to send), or an error code
   * (`aborted` when cancelled meanwhile, which gives the place, or a turn just given, up). A
   * request that gets no answer is tried again a few times, further apart, before the wait
   * ends as `offline`: the place outlasts them (`REPLAY_RESERVE_TTL_S`).
   */
  const turn = async (id: string, bytes: number, signal: AbortSignal, owner?: Inflight): Promise<"ready" | "done" | { error: string }> => {
    const pause = (ms: number) =>
      new Promise<void>((done) => {
        const t = setTimeout(done, ms);
        signal.addEventListener("abort", () => (clearTimeout(t), done()), { once: true });
      });
    const giveUp = () => {
      const p = api.release(id);
      if (owner) owner.releasing = p;
    };
    let misses = 0;
    for (;;) {
      if (signal.aborted) {
        giveUp();
        return { error: "aborted" };
      }
      const r = await api.reserve(id, bytes);
      // Cancelled while it was asking: a turn it was just given goes back too.
      if (signal.aborted) {
        giveUp();
        return { error: "aborted" };
      }
      if ("error" in r && r.error === "offline" && misses < OFFLINE_RETRIES.length) {
        await pause(OFFLINE_RETRIES[misses++]!);
        continue;
      }
      if ("error" in r) return r;
      misses = 0;
      if (r.state !== "waiting") return r.state;
      if (matchId() === id) setJob({ state: "waiting", source: "upload", ahead: r.ahead });
      await pause(2000);
    }
  };

  /**
   * Upload a replay of the open match, with progress, while the board stays in use (one at a
   * time from this tab; `cancelUpload` stops it). It waits for its turn first (the file isn't
   * sent while the queue is full). With `attach`, the match is attached once the server has the
   * upload under way, so attaching doesn't also start a fetch from Valve.
   */
  const upload = async (f: Blob, opts: { attach?: boolean; opened?: () => void } = {}) => {
    const id = matchId();
    if (gone || !id || inflight) return;
    if (f instanceof File) setLocalFile({ id, file: f });
    const ctl = new AbortController();
    const me: Inflight = { id, ctl, kind: "upload", opts };
    inflight = me;
    setJob({ state: "waiting", source: "upload" });
    setStatus("");
    setProblem(undefined);
    setSent({ id, loaded: 0, total: f.size });
    const turnPromise = (async () => {
      const r = await turn(id, f.size, ctl.signal, me);
      if ((me.superseded || ctl.signal.aborted) && r === "ready") {
        const p = api.release(id);
        me.releasing = me.releasing ? me.releasing.then(() => p) : p;
      }
      return r;
    })();
    me.done = turnPromise.then(() => undefined);
    const got = await turnPromise;
    if (me.superseded || ctl.signal.aborted) {
      if (inflight === me) {
        inflight = undefined;
        setSent(undefined);
      }
      await me.releasing;
      if (gone || me.superseded || matchId() !== id) return;
      setJob(undefined);
      setProblem({ code: "aborted", step: "upload" });
      return void (await watch(id));
    }
    if (got !== "ready") {
      if (inflight === me) {
        inflight = undefined;
        setSent(undefined);
      }
      if (gone || me.superseded || matchId() !== id) return;
      if (got === "done") {
        // The match's replay came from Valve meanwhile: the board shows it, nothing to send.
        if (opts.attach && (await api.attach(id).catch(() => false))) {
          if (gone || matchId() !== id) return;
          setMatches([Number(id), ...matches().filter((m) => m !== Number(id))]);
          opts.opened?.();
        }
        setJob(undefined);
        await loadTimeline(id, true);
      } else {
        setJob(undefined);
        setProblem({ code: got.error, step: "upload" });
      }
      return void (await watch(id));
    }
    if (matchId() === id) setJob({ state: "uploading", source: "upload" });
    let ended = false;
    let failed = false;
    let attaching: Promise<void> | undefined;
    const attach = () =>
      (attaching ??= (async () => {
        for (let i = 0; i < 20 && !ended && !gone; i++) {
          const j = await api.job(id).catch(() => undefined);
          if (j?.source === "upload" && j.state !== "none") break;
          await new Promise((r) => setTimeout(r, 250));
        }
        if (gone || failed || !(await api.attach(id).catch(() => false))) return;
        setMatches([Number(id), ...matches().filter((m) => m !== Number(id))]);
        opts.opened?.();
      })());
    const e = await api.upload(
      id,
      f,
      (loaded, total) => {
        if (inflight === me) setSent({ id, loaded, total });
        // Past the first MiB the server has seen the file's header (a non-replay is refused
        // there), so a match isn't attached for a file that was never a replay.
        if (opts.attach && loaded >= Math.min(total, 1 << 20) && loaded < total) void attach();
      },
      ctl.signal,
    );
    ended = true;
    failed = !!e;
    if (inflight === me) {
      inflight = undefined;
      setSent(undefined);
    }
    if (opts.attach && !e) await attach();
    else await attaching;
    if (gone || me.superseded || matchId() !== id) return;
    if (e) {
      setJob(undefined);
      setProblem({ code: e, step: "upload" });
    } else if (problem()?.step === "load") setProblem(undefined); // the replay stands alone
    await watch(id);
  };
  /** A replay file picked or dropped for the open match (spec §6b): checked, then uploaded. */
  const take = async (f: File) => {
    const id = matchId();
    if (gone || !id) return;
    if (!isDem(f.name)) return setStatus(NOT_DEM);
    // The game names a replay after its match: refuse another match's file.
    const named = idFromName(f.name);
    if (named && named !== id) return setStatus(`That file is match ${named}, not ${id}`);
    setStatus("");
    const ok = await looksLikeDemo(f).catch(() => false);
    if (gone || matchId() !== id) return;
    if (!ok) return refuse("not_a_replay");
    setLocalFile({ id, file: f });
    void upload(f);
  };
  /**
   * Browser-side WASM fallback: parse the match's `.dem` in a dedicated Web Worker (`wasmParse.ts`)
   * and upload the compact timeline via `POST …/replays/{id}/timeline`. If an upload for this match
   * is currently waiting in line, its queue reservation is aborted and released first.
   */
  const parseInBrowser = async (f?: File) => {
    const id = matchId();
    if (gone || !id) return;
    const candidate = f ?? (localFile()?.id === id ? localFile()?.file : undefined);
    if (!candidate) return;
    if (!isDem(candidate.name)) return setStatus(NOT_DEM);
    const named = idFromName(candidate.name);
    if (named && named !== id) return setStatus(`That file is match ${named}, not ${id}`);
    let prev: Inflight | undefined;
    let inherited: { attach?: boolean; opened?: () => void } | undefined;
    if (inflight?.id === id && inflight.kind === "upload" && job()?.state === "waiting") {
      prev = inflight;
      inherited = prev.opts;
      prev.superseded = true;
      prev.ctl.abort();
    } else if (inflight) {
      return;
    }
    const ctl = new AbortController();
    const me: Inflight = { id, ctl, kind: "browser", ...(inherited ? { opts: inherited } : {}) };
    inflight = me;
    setSent(undefined);
    setStatus("");
    setProblem(undefined);
    setJob({ state: "parsing", source: "upload" });
    setParsePct({ id, pct: 0 });
    const end = (code?: string) => {
      if (inflight === me) {
        inflight = undefined;
        setParsePct(undefined);
      }
      if (code === "aborted" && localFile()?.id === id) {
        setLocalFile(undefined);
      }
      if (matchId() !== id) return;
      setJob(undefined);
      if (code === "outdated_parser") markOutdated();
      if (code && code !== "aborted") setProblem({ code, step: "upload" });
    };
    if (prev) {
      await prev.done;
      await prev.releasing;
    }
    if (gone) return end();
    if (ctl.signal.aborted || matchId() !== id) {
      end("aborted");
      return void (matchId() !== id || (await watch(id)));
    }
    let ok = false;
    let readFailed = false;
    try {
      ok = await looksLikeDemo(candidate);
    } catch {
      readFailed = true;
    }
    if (gone) return end();
    if (ctl.signal.aborted || matchId() !== id) {
      end("aborted");
      return void (matchId() !== id || (await watch(id)));
    }
    if (readFailed || !ok) {
      if (localFile()?.id === id) setLocalFile(undefined);
      end(readFailed ? "file_gone" : "not_a_replay");
      return void (await watch(id));
    }
    setLocalFile({ id, file: candidate });
    let res: BrowserParseResult;
    try {
      res = await parseRunner(candidate, id, {
        signal: ctl.signal,
        onProgress: (pct) => {
          if (!gone && inflight === me && matchId() === id) setParsePct({ id, pct });
        },
      });
    } catch (err) {
      if (gone) return end();
      const code = ctl.signal.aborted ? "aborted" : ((err as { code?: string }).code ?? "parse_failed");
      end(code);
      return void (matchId() !== id || (await watch(id)));
    }
    if (gone) return end();
    if (ctl.signal.aborted || matchId() !== id) {
      end("aborted");
      return void (matchId() !== id || (await watch(id)));
    }
    const e = await api.uploadTimeline(id, res.blob, ctl.signal, res.gzip);
    if (gone) return end();
    if (!e && localFile()?.id === id) setLocalFile(undefined);
    end(e);
    if (!e && inherited?.attach && matchId() === id && (await api.attach(id).catch(() => false))) {
      if (gone || matchId() !== id) return;
      setMatches([Number(id), ...matches().filter((m) => m !== Number(id))]);
      inherited.opened?.();
    }
    if (gone || matchId() !== id) return;
    if (!e && problem()?.step === "load") setProblem(undefined);
    await watch(id);
  };
  /**
   * The open match's replay from the Windows app (`desktop.ts`): parsed on this machine, and
   * only its timeline sent (spec §6a, Timelines parsed on the user's machine). A server without
   * the route gets the `.dem` instead, through `take`. The chip says Parsing meanwhile.
   */
  const takeLocal = async (id: string, timeline: (opts?: { signal?: AbortSignal }) => Promise<Blob>, file: () => Promise<File>, opts: { attach?: boolean; opened?: () => void } = {}) => {
    if (gone || matchId() !== id || inflight) return;
    const wantFmt = job()?.timeline_format;
    const ctl = new AbortController();
    const me: Inflight = { id, ctl, kind: "local" };
    inflight = me;
    setStatus("");
    setProblem(undefined);
    setJob({ state: "parsing", source: "upload" });
    const end = (code?: string) => {
      if (inflight === me) inflight = undefined;
      if (matchId() !== id) return;
      setJob(undefined);
      // This run's parser is older than the server's: Reparse can't help (`reparse.ts`).
      if (code === "outdated_parser") markOutdated();
      if (code && code !== "aborted" && code !== "cancelled") setProblem({ code, step: "upload" });
    };
    if (wantFmt !== undefined && bridge()) {
      const pf = await desktopParserFormat();
      if (gone || ctl.signal.aborted || matchId() !== id) {
        end("cancelled");
        return void (gone || matchId() !== id || (await watch(id)));
      }
      if (pf !== undefined && pf < wantFmt) {
        end("outdated_parser");
        return void (gone || matchId() !== id || (await watch(id)));
      }
    }
    let gz: Blob;
    try {
      gz = await timeline({ signal: ctl.signal });
    } catch (e) {
      if (gone) return end();
      // The app's `not_found`: the file left the folder (not the match's metadata).
      const code = ctl.signal.aborted ? "cancelled" : ((e as { code?: string }).code ?? "parse_failed");
      end(code === "not_found" ? "file_gone" : code);
      // The job as it stands again (the board's stale upload, say), not none: without it the
      // upload and Reparse aren't offered after a failed parse.
      return void (gone || matchId() !== id || (await watch(id)));
    }
    if (gone || ctl.signal.aborted || matchId() !== id) {
      end("cancelled");
      return void (gone || matchId() !== id || (await watch(id)));
    }
    const e = await api.uploadTimeline(id, gz, ctl.signal);
    if (gone) return end();
    if (e === "missing") {
      end();
      let f: File;
      try {
        f = await file();
      } catch {
        return setProblem({ code: "file_gone", step: "upload" });
      }
      if (gone) return;
      return void (opts.attach ? await upload(f, opts) : await take(f));
    }
    end(e);
    if (!e && opts.attach && (await api.attach(id).catch(() => false))) {
      setMatches([Number(id), ...matches().filter((m) => m !== Number(id))]);
      opts.opened?.();
    }
    if (matchId() !== id) return;
    if (!e && problem()?.step === "load") setProblem(undefined);
    await watch(id);
  };
  /**
   * A replay picked in the Windows app's picker (`ReplayPicker.tsx`): the open match's is parsed
   * and sent; another match's is opened (and attached) first, then sent if that match has no
   * full replay yet.
   */
  const pick = async (r: { id: string; timeline: (opts?: { signal?: AbortSignal }) => Promise<Blob>; file: () => Promise<File> }) => {
    if (gone) return;
    if (r.id !== matchId()) {
      await open(r.id, { attach: true });
      if (gone || matchId() !== r.id || MODE_CODES.has(problem()?.code ?? "")) return;
      const now = tl();
      // It has its replay, or Valve's is on its way.
      if ((now && tierOf(now) === "replay") || busy(job())) return;
    }
    await takeLocal(r.id, r.timeline, r.file);
  };
  const cancelUpload = () => {
    if (inflight?.kind === "browser") setLocalFile(undefined);
    inflight?.ctl.abort();
  };
  /** An upload refused before it started (the file isn't a replay). */
  const refuse = (code: string) => setProblem({ code, step: "upload" });
  /** This tab is uploading the open match. */
  const uploading = () => sent()?.id === matchId() && !!matchId();

  const fetchReplay = async () => {
    const id = matchId();
    if (gone || !id) return;
    setProblem(undefined);
    const e = await api.fetchReplay(id);
    if (gone || matchId() !== id) return;
    if (e) return setProblem({ code: e, step: "fetch" });
    setStatus("");
    await watch(id);
  };

  /**
   * The full-replay prompt (spec §6b): why the replay isn't coming from Valve, for the tab that
   * opened the match (`opener`). It opens on its own once (`armed`: on open, and after Try
   * again), when the fetch fails or the match is past Valve's three weeks; the chip reopens it.
   */
  const [opener, setOpener] = createSignal<string>();
  const [armed, setArmed] = createSignal(false);
  const [prompted, setPrompted] = createSignal(false);
  const unavailable = createMemo((): Unavailable | undefined => {
    const j = job();
    const m = tl();
    if (!m || m.tier === "replay" || uploading() || busy(j)) return undefined;
    const p = problem();
    if (p) return p.step === "fetch" ? unavailableFor(p.code) : undefined;
    return j?.state === "failed" && j.source === "cdn" && j.reason ? unavailableFor(j.reason) : undefined;
  });
  /** This tab can see the prompt: it opened the match, and the replay can't come. */
  const canPrompt = () => !!unavailable() && !!opener() && opener() === matchId();
  createEffect(() => {
    if (armed() && canPrompt()) {
      setArmed(false);
      setPrompted(true);
    }
  });
  // An upload or browser parse started (from the prompt or anywhere) answers it.
  createEffect(() => (uploading() || browserParsePct() !== undefined) && setPrompted(false));
  const prompt = {
    shown: () => prompted() && canPrompt(),
    open: () => setPrompted(true),
    /** Use API summary: closed, and not again on its own for this match in this browser. */
    dismiss: () => {
      const id = matchId();
      if (id) chooseSummary(id);
      setArmed(false);
      setPrompted(false);
    },
    /** Try again: closed, the fetch started again, and the prompt back if that fails too. */
    retry: async () => {
      const id = matchId();
      if (!id) return;
      setPrompted(false);
      setArmed(false);
      setJob({ state: "fetching", source: "cdn" });
      await fetchReplay();
      if (matchId() !== id) return;
      // Refused at once: the server's own state again, for the chip.
      if (problem()) await watch(id);
      setArmed(true);
    },
  };

  /** Try the failed step again: the match's metadata (`attach` for an editor), or the fetch. */
  const retry = (attach: boolean) => {
    const id = matchId();
    if (!id) return;
    if (problem()?.step === "load" || !tl()) return void open(id, { attach });
    return void fetchReplay();
  };

  /**
   * What to tell the user about the open match (operator, 2026-11-08): nothing while a replay
   * is on its way or shown; else an upload's or parse's failure, what failed last, or why the
   * fetch from Valve isn't coming.
   */
  const notice = createMemo((): (Notice & { step: Step }) | undefined => {
    const j = job();
    const m = tl();
    if (uploading() || busy(j) || (m && m.tier === "replay")) return undefined;
    const p = problem();
    const failedUpload = j?.state === "failed" && j.source === "upload" ? j.reason : undefined;
    const pick = failedUpload && p?.step !== "upload" ? { code: failedUpload, step: "upload" as Step } : p ?? (j?.state === "failed" && j.reason ? { code: j.reason, step: "fetch" as Step } : undefined);
    // Why Valve's replay isn't coming is the prompt's to say (and the chip's), not a notice.
    if (pick?.step === "fetch" && unavailableFor(pick.code)) return undefined;
    const n = pick && noticeFor(pick.code, pick.step);
    return n && { ...n, step: pick.step };
  });

  /** A replay the landing page handed this board: upload it in Player, then attach the match. */
  const startHandoff = async (h: Handoff) => {
    if (localFile()?.id !== h.id) setLocalFile(undefined);
    setMatchId(h.id);
    setTl(undefined);
    setJob(undefined);
    setProblem(undefined);
    setStatus("");
    enter("player");
    const opts = { attach: true, opened: h.opened };
    const up = h.local ? takeLocal(h.id, h.local.timeline, h.local.file, opts) : h.file ? upload(h.file, opts) : Promise.resolve();
    // The summary, if deadlock-api has one, to watch meanwhile.
    await loadTimeline(h.id, false).catch(() => undefined);
    await up;
  };

  /** The match just opened is the one this tab was left on: its playback as it was shown. */
  const comeBack = (back: PlayerRemembered) => {
    if (back.speed !== undefined && (SPEEDS as readonly number[]).includes(back.speed)) control.speed(back.speed);
    if (back.t !== undefined) control.seek(back.t);
    // Left on a scene: the match waits behind it, where it was (`setMode`).
    if (mode() === "sandbox") setHeld({ t: untrack(t), playing: back.playing === true });
    else if (back.playing) control.play(true);
  };

  /**
   * What this tab would remember of Player now (sessions.md §4.2): the mode and the playback
   * the screen shows (a presenter's too while following), and the map layers, Vision and Show
   * last seen set on this tab (`own`). Until its match is drawn (`open`), or its matches are
   * known and there's none to draw, the playback is what it remembered before, with the mode
   * the user chose meanwhile (`chose`).
   */
  const [settled, setSettled] = createSignal(false);
  const remember = (): PlayerRemembered => {
    if (!untrack(settled)) return { ...remembered, ...(chose ? { mode: chose } : {}), ...own };
    const out: PlayerRemembered = { mode: untrack(mode), ...own };
    const id = untrack(matchId);
    if (id === undefined) return out;
    // A match that isn't drawn (it didn't load, or the server gave no answer): the tab is still
    // on it. Left on a scene, it comes back on the scene, the match behind it; and if it is the
    // match the tab was left on before, at the playback it had then.
    if (!untrack(tl)) {
      const was = remembered?.match === id ? remembered : undefined;
      return {
        ...out,
        match: id,
        ...(was?.t !== undefined ? { t: was.t } : {}),
        ...(was?.playing !== undefined ? { playing: was.playing } : {}),
        ...(was?.speed !== undefined ? { speed: was.speed } : {}),
      };
    }
    const h = untrack(held);
    const pb = untrack(playback);
    return { ...out, match: id, t: h && out.mode === "sandbox" ? h.t : untrack(t), playing: h && out.mode === "sandbox" ? h.playing : pb.playing, speed: pb.speed };
  };

  /** The board's document is in the page (`init`): a timeline this page holds is drawn after it. */
  let documentDrawn: Promise<unknown> = Promise.resolve();

  /**
   * Load the board's matches; a board with one opens in Player, a tab on the match it was left
   * on. `drawn` settles when the board's document is in the page.
   */
  const init = async (drawn?: Promise<unknown>) => {
    if (gone) return;
    if (drawn) documentDrawn = drawn;
    const handed = takeHandoff(board);
    if (handed) return startHandoff(handed).finally(() => setSettled(true));
    const ms = await api.matches().catch(() => undefined);
    if (gone) return;
    setMatches(ms ?? []);
    // A match no longer attached is dropped with its playback, and the board opens as it would cold.
    const back = remembered?.match !== undefined && ms?.includes(Number(remembered.match)) ? remembered : undefined;
    const at = takeStartAt(board);
    if (back?.match !== undefined && !matchId()) await open(back.match, { attach: false, back, auto: true });
    else if (ms?.length && !matchId()) await open(String(ms[0]), { attach: false, ...(at !== undefined ? { at } : {}), auto: true });
    // The matches unknown (offline): what was remembered stays.
    if (ms) setSettled(true);
  };

  /**
   * What presence carries (spec §6b): the mode and, with a match, the playback re-sampled now.
   * For a board without a match in Sandbox: once initial `api.matches()` has settled (or while a
   * scene build panel is explicitly open), carry `player: false, match_id: 0` and any open scene
   * build panels (map-state spec §7, F4) so followers mirror mode and build open/close
   * consistently without a brief Sandbox flicker on mount/reload or disturbing Vision.
   */
  const presence = (): PlaybackPresence | undefined => {
    const id = matchId();
    // Without a match in Sandbox, send mode + any open scene build panels once settled (or when a panel is open).
    if (!id && mode() !== "player") {
      const w = viewWire();
      const open: Partial<PlaybackPresence> = { ...(w.inspect ? { inspect: w.inspect } : {}), ...(w.all_builds ? { all_builds: true } : {}), ...(w.build_popover ? { build_popover: w.build_popover } : {}) };
      if (!settled() && !Object.keys(open).length) return undefined;
      return { player: false, match_id: 0, t: 0, playing: false, speed: 1, ...open };
    }
    const pb = playback();
    const jumpedTo = pin();
    return {
      player: mode() === "player",
      match_id: id ? Number(id) : 0,
      t: Math.round(tAt(pb, performance.now(), duration()) * 100) / 100,
      playing: pb.playing,
      speed: pb.speed,
      jump: jumpedTo ? { key: eventKey(jumpedTo.event), at: jumpedTo.at } : null,
      // The registry's keys: Vision, and the open panels and events filters only (presence is
      // resent whole on every change, so closed ones cost nothing).
      ...viewWire(),
    };
  };
  const viewWire = (): Partial<PlaybackPresence> => {
    const out = (viewState.wire("playback").playback ?? {}) as Partial<PlaybackPresence>;
    // Tab held is sent as All builds; with every build open, none is the inspected one.
    if (tabHeld()) out.all_builds = true;
    if (out.all_builds) delete out.inspect;
    return out;
  };
  /**
   * A follower mirrors a presenter's mode, match and playback (spec §6b). Presence is resent
   * whole whenever anything in it changes, so the same playback arrives again and again with a
   * `t` that's older each time: a value is stamped when it first arrives and carried forward
   * from then; a repeat changes nothing (review 2026-11-08, finding 4).
   */
  let heard: { v: string; at: number; pb: PlaybackPresence } | undefined;
  const mirror = (s: { playback?: PlaybackPresence | null; layers?: number | null }) => {
    // Their layers and Vision, or, from an older presenter (or one without a match), your own.
    viewState.mirror(s);
    const theirs = s.playback;
    // No match and nothing open on their scene (see `presence`): the builds are closed. An
    // empty playback reads as that; the keys always sent with a match read as left alone.
    if (!theirs) return viewState.mirror({ playback: {} }, "panels");
    const v = JSON.stringify(theirs);
    if (heard?.v !== v) {
      const at = performance.now();
      // Did the presenter jump? Where their last playback would be now, against where it is: a
      // seek is ±10 s or more, network jitter a fraction of a second times the speed.
      const was = heard?.pb;
      const expect = was && tAt({ ...was, at: heard!.at }, at, duration());
      const seeked = !was || was.match_id !== theirs.match_id || Math.abs(theirs.t - expect!) > 1 + 0.25 * theirs.speed;
      if (seeked) jumped();
      // The presenter's jump (QA 2026-11-08: a follower saw no ring and marked another row): a
      // new one, or the same one again (their seek back to it), rings here and pins its row;
      // none means they seeked elsewhere, and the row unpins.
      const j = theirs.jump;
      if (!j) setPinned(undefined);
      else if (seeked || j.key !== was?.jump?.key || j.at !== was?.jump?.at) setHeardJump({ key: j.key, at: j.at, n: (untrack(heardJump)?.n ?? 0) + 1 });
      // A copy: `theirs` is the peers store's own object, which the next presence updates in
      // place, so a kept reference would read the new `t` as the old one's. Every presence
      // over ¾ s apart then looked like a jump: the follower's run broke on each heartbeat
      // (dropping an event it crossed in that frame), and a real seek right after a heartbeat
      // didn't, so the catch-up pinged what the presenter skipped.
      heard = { v, at, pb: { ...theirs, jump: theirs.jump ? { ...theirs.jump } : null } };
    }
    if (!theirs.player) {
      enter("sandbox");
      // On a scene the panels follow too (map-state spec §7): a scene's snapshot shows its
      // builds as Player does, with or without the match here.
      return viewState.mirror(s, "panels");
    }
    enter("player");
    if (theirs.match_id === 0) return;
    const id = String(theirs.match_id);
    if (id !== matchId()) {
      void open(id, { attach: false, at: theirs.t });
      return;
    }
    if (!tl()) return;
    const next = follow(playback(), { ...theirs, at: heard.at }, performance.now(), duration());
    if (next !== playback()) setPlayback(next);
    // The panels and the events list, once the match is here: each group as it changes.
    viewState.mirror(s, "panels");
    viewState.mirror(s, "events");
  };
  /**
   * Following stopped: the next presenter's values are new. `restore` (Stop following, or the
   * presenter left): your own layers and Vision come back. `keep` (your own change stopped it):
   * you keep what you were seeing. The panels stay as they are either way.
   */
  const forget = (how: "restore" | "keep") => {
    heard = undefined;
    viewState.forget(how);
  };
  // Another match: its panels are gone (they name its deaths and slots).
  createEffect(on(matchId, () => viewState.reset(), { defer: true }));

  /**
   * Event pings (spec §6b): each event the playback passes while it runs, under the list's
   * filters and search, gets its own short ring. Only a continuous forward run counts: a seek,
   * scrub or jump fires nothing for what it skipped, and nor does a step after five seconds
   * without a frame (a tab back from the background), however far it went. A follower's small
   * corrections keep a high-water mark, so stepping back a little never pings an event twice.
   * (A cap on the step in match seconds dropped real events when a busy box stalled a frame.)
   */
  let mark = { t: 0, jumps: -1, wall: 0 };
  let pingN = 0;
  createEffect(() => {
    const cur = t();
    const pb = playback();
    const wall = performance.now();
    const from = mark.t;
    const same = mark.jumps === jumps;
    if (same && pb.playing && cur <= from && from - cur < 2 * Math.max(1, pb.speed)) return;
    const stalled = wall - mark.wall > 5000;
    mark = { t: cur, jumps, wall };
    const m = untrack(tl);
    if (!same || stalled || !pb.playing || !m || !untrack(showPings) || untrack(mode) !== "player") return;
    const hit = (untrack(pingable) ?? m.events ?? []).filter((e) => e.t > from && e.t <= cur);
    if (!hit.length) return;
    const life = pingLife(pb.speed);
    const add = hit.map((event) => ({ key: ++pingN, event, life }));
    untrack(() => setPings([...pings(), ...add].slice(-MAX_PINGS)));
    setTimeout(() => setPings(pings().filter((x) => !add.includes(x))), life);
  });

  let hl = 0;
  /**
   * The event you jumped to: the list marks it, not the earlier one the lead lands after, until
   * playback passes the next listed event or you seek elsewhere (operator bug, 2026-11-08).
   * With the match time the jump landed at: presence carries both, so followers pin it too.
   */
  const [pin, setPinned] = createSignal<{ event: MatchEvent; at: number }>();
  const pinned = () => pin()?.event;
  /** A presenter's jump a follower heard, for Player to ring where it happened (`n` counts). */
  const [heardJump, setHeardJump] = createSignal<{ key: string; at: number; n: number }>();
  /**
   * Mark where an event happens (its own place, else its objective's): the ring follows the
   * event's hero until the event, then stays on the place (review: the jump lands seconds
   * early, when the hero is elsewhere). It goes a few seconds after the playback passes it.
   */
  const flash = (event: MatchEvent, place: Pt | undefined, at = untrack(t)) => {
    const key = ++hl;
    setHighlight({ event, place, key });
    setPinned({ event, at });
  };
  createEffect(() => {
    const h = highlight();
    if (h && t() > h.event.t + 4) setHighlight(undefined);
  });
  /** Where the ring is now, in map units. */
  const ring = createMemo((): Pt | undefined => {
    const h = highlight();
    const m = tl();
    if (!h || !m) return undefined;
    const e = h.event;
    if (e.team && e.slot != null && t() < e.t) {
      const p = playersAt(m, t()).find((x) => x.team === e.team && x.slot === e.slot);
      const w = p?.pos ?? p?.last;
      if (w) return worldToMap(w);
    }
    return h.place;
  });

  return {
    api,
    remember,
    matches,
    mode,
    setMode,
    held,
    showTroopers,
    setShowTroopers,
    showHealth,
    setShowHealth,
    showCC,
    setShowCC,
    showMovement,
    setShowMovement,
    showPings,
    setShowPings,
    showNames,
    setShowNames,
    vision,
    setVision,
    showLastSeen,
    setShowLastSeen,
    playerName,
    setPingable,
    pings,
    lead,
    setLead,
    matchId,
    tl,
    status,
    setStatus,
    job,
    progress,
    browserParsePct,
    hasLocalFile,
    sent,
    uploading,
    cancelUpload,
    refuse,
    problem,
    notice,
    retry,
    unavailable,
    canPrompt,
    prompt,
    playback,
    setPlayback,
    t,
    duration,
    control,
    open,
    upload,
    take,
    parseInBrowser,
    takeLocal,
    pick,
    fetchReplay,
    init,
    highlight,
    flash,
    pinned,
    heardJump,
    ring,
    presence,
    mirror,
    forget,
    /** What to do when your own change stops a follow (Board's `stopFollowing`). */
    onStop: (f: () => void) => {
      stopFollow = f;
    },
    showHeals,
    setShowHeals,
    showCrates,
    setShowCrates,
    layersWire,
    skullRecap,
    setSkullRecap,
    skullPlace,
    setSkullPlace,
    heroPanels,
    openHeroPanel,
    closeHeroPanel,
    placeHeroPanel,
    raiseHeroPanel,
    eventRecapOpen,
    setEventRecapOpen,
    openBuild,
    setOpenBuild,
    allBuilds,
    setAllBuilds,
    tabHeld,
    setTabHeld,
    buildPopover,
    setBuildPopover,
    buildInspectHeard: () => viewState.heard("builds.inspect"),
    buildAllHeard: () => viewState.heard("builds.all"),
    buildPopoverHeard: () => viewState.heard("builds.popover"),
    eventFilters,
    setEventFilter,
    eventSearch,
    setEventSearch,
    eventSearchHeard,
    eventSearchByName,
    second,
    /** The viewer's choices the frame is drawn under (mapstate/shown.ts). */
    shown: createMemo<Shown>(() => ({ health: showHealth(), names: showNames(), vision: vision(), lastSeen: showLastSeen(), movement: showMovement(), cc: showCC() })),
    /** Whether this moment continues the last in playback (`MatchPreview.fade`). */
    continuous,
  };
}

export type PlayerHost = ReturnType<typeof createPlayerHost>;

/** One event's ping on the map (spec §6b): the event, and how long its ring lasts (ms). */
export interface EventPing {
  key: number;
  event: MatchEvent;
  life: number;
}
/** Waits before asking for a turn again after a request got no answer (a blip, a restart): 14 s
 * in all, well inside the 90 s a place is kept unasked. */
const OFFLINE_RETRIES = [2000, 4000, 8000];
const MAX_PINGS = 24;
/** A ping lasts 1.5 s, shorter at 4× and 8× (1.06 s, 0.75 s), so a fast run doesn't pile up. */
export const pingLife = (speed: number) => Math.round(1500 / Math.sqrt(Math.max(1, speed / 2)));

/**
 * Send the playback in presence (spec §6b): whenever the mode, match, playback or jump changes, and
 * every two seconds while it plays, so followers can correct drift.
 */
export function playbackPresence(h: PlayerHost, send: (p: PlaybackPresence | undefined) => void) {
  createEffect(() => {
    h.mode();
    h.matchId();
    h.playback();
    h.pinned();
    // presence() reads the registry's shared keys (Vision, the panels, the events filters), so
    // a change to any of them sends.
    h.tabHeld();
    send(h.presence());
  });
  const beat = setInterval(() => {
    if (h.playback().playing) send(h.presence());
  }, 2000);
  onCleanup(() => clearInterval(beat));
}
