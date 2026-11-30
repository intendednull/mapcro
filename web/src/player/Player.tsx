// Player (spec §6b): the default view of a board with a match. The map shows the match at
// playback time t (the board renders the preview this produces); this draws the transport, the
// roster with ult rings, the match source controls and the events list. Labels only.

import { type JSX, For, Index, Show, createEffect, createMemo, createResource, createSignal, on, onCleanup, onMount, untrack } from "solid-js";
import type { Art } from "../map/pack";
import { Dynamic } from "solid-js/web";
import { cx } from "../ui/cx";
import { boardKeys } from "../core/keys";
import { chunkByBytes } from "../core/txChunk";
import type { BoardState } from "../board/state";
import { type SceneRow, sceneName } from "../board/scenes";
import type { RecordId } from "../gen/RecordId";
import type { Op } from "../gen/Op";
import { type MatchEvent, type Timeline, clockLabel, playersAt, tierOf } from "../match/timeline";
import type { MapState } from "../mapstate/state";
import { matchSceneOps, matchScenesOps, sourceOf } from "../match/save";
import {
  MAX_OPS_PER_TX,
  chunks,
  clearPauseOverridesOps,
  collectPauseOverrides,
  liveEntityRecordIds,
  pauseClock,
  playFromTxs,
  takeAnnotationsOps,
} from "./live";
import { FETCH_WHY, busy, jobLabel, queueLabel, staleUpload } from "./api";
import { PROMPT, noticeFor, sizeLabel } from "./notice";
import { DropOverlay, ReplayHelp, createDemDrop } from "./ReplayHelp";
import { FolderFound, FolderLink, FolderRecent, folderHas, useReplaysFolder } from "./ReplaysFolder";
import { ReplayPicker, pickerSource } from "./ReplayPicker";
import { REPARSE, isOutdated, reparseOffer } from "./reparse";
import { SPEEDS, faster, slower } from "./clock";
import { type Dot, troopersAt } from "./troopers";
import { hoverUnit, registerHover } from "../map/HoverLabel";
import { svgPoint } from "../board/Tokens";
import { easedNumber } from "../board/smooth";
import { mapToView, worldToMap, worldToView } from "../map/transform";
import { EventsList } from "./Events";
import { markerScrub } from "./scrubDrag";
import { eventKey, isUltEvent, jumpAt, jumpTarget, namesFor, placeOf, shortLabel, tierLabel } from "./events";
import type { PlayerHost } from "./host";
import { type Vision, VISIONS, hasVision, visionForCode, visionKey } from "./vision";
import { teamName } from "../map/model";

/** ← → seek this far (seconds), with Shift the further one. */
const SEEK_KEY = 5;
const SEEK_KEY_SHIFT = 30;

export function Player(p: {
  host: PlayerHost;
  state: BoardState;
  art: Art;
  board: string;
  /** The scene the board shows (the one viewed, when not watching). */
  scene: SceneRow | undefined;
  /** View a scene (spec §6b: the map shows it, the bar stays). */
  onView: (id: RecordId) => void;
  mint: () => RecordId;
  /** A saved scene to show (the first, for several). */
  /** `bare`: a scene was saved without its builds (they were over a transaction). */
  onSaved: (id: RecordId, bare?: boolean) => void;
  /** You changed the playback yourself (following stops). */
  onUserPlayback: () => void;
  /** The phone's own transport buttons (Events, Map layers, More, or its tool rail). */
  tail?: JSX.Element | undefined;
  /** True in phone layout (Save/Reset live in `.p-rail` / `.p-more` instead of `.pl-tail`). */
  phone?: boolean;
  /** Whether active pause-edit entity overrides exist at the current paused second. */
  hasPauseOverrides?: () => boolean;
  /** Explicit undoable Reset while paused. */
  onResetPause?: () => void;
  /** Called right before transitioning `playing: false -> true`. */
  onBeforePlay?: () => void;
  /** Called right before seeking from `prevT` to `nextT`. */
  onBeforeSeek?: (prevT: number, nextT: number) => void;
  /** True while a hero/wave/door/health drag is active (guards Space from unpausing mid-drag). */
  isDraggingEntity?: () => boolean;
  /** Hands Board the `saveOne` handler for phone `.p-rail` / `.p-more` Save buttons. */
  bindSave?: (save: (() => void) | undefined) => void;
}) {
  const h = p.host;
  let idInput!: HTMLInputElement;
  let file!: HTMLInputElement;
  let browserFile!: HTMLInputElement;
  const canEdit = () => p.state.canEdit();
  const markers = () => p.art.model.markers;
  const lanes = () => p.art.model.lanes.map((l) => l.key);
  let source: HTMLDetailsElement | undefined;
  onMount(() => dismissDisclosure(() => source ?? null));
  // Once the match this user's own Load asked for is in (loaded, or its replay parsed) and the
  // panel has nothing more to offer for it, its work is done: it closes, as a menu does after
  // its choice, so it no longer covers the tools under it (the bar's left end). Only then: not
  // on a match a presenter opened, nor one open on page load, nor a slow Load's answer once
  // another id is being typed (review 2026-11-11). Decided once the match's replay state is
  // known (the job settled, not fetching or parsing) too: a match with only the API summary, or a
  // stale parse, keeps it open on its upload
  // (the next step). A refused id or a failed load keeps it open, its status saying why.
  /** The id this user's own Load asked for, until the panel closes for it. */
  let loading: string | undefined;
  const ownLoad = (id: string) => {
    loading = id;
    void h.open(id, { attach: canEdit() });
  };
  createEffect(
    on(
      () => {
        const m = h.tl();
        // Decided once the job has settled: a fetch from Valve under way (the server starts one
        // on attach) offers no upload yet, but may end in one (review 2026-11-11: the panel
        // closed on "fetching" and its upload was hidden when the fetch failed).
        return m && h.job() && !busy(h.job()) ? `${m.match_id}:${tierOf(m)}` : "";
      },
      (now, was) => {
        if (!now || now === was || !source?.open) return;
        const id = String(untrack(h.tl)!.match_id);
        if (loading !== id || (idInput && idInput.value.trim() !== id)) return;
        if (untrack(() => canUpload() && !h.notice())) return;
        source.open = false;
        loading = undefined;
      },
      { defer: true },
    ),
  );

  const user = (f: () => void) => {
    p.onUserPlayback();
    f();
  };
  const rows = (kind: string, scene: RecordId) => p.state.inScene(kind, scene) as never;

  /**
   * One scene at t: the timeline's state and its source, then the live annotations moved into
   * it, in transactions within the op cap (review 2026-11-08, finding 6).
   */
  const saveOne = () => {
    const m = h.tl();
    if (!m) return;
    const live = p.state.liveScene(m.match_id);
    const overrides = live ? collectPauseOverrides(p.state.records as never, live, h.playback().playing, h.t()) : undefined;
    const { id, ops, builds } = matchSceneOps(p.state.roster(), p.state.scenes(), p.scene, m, h.t(), markers(), p.mint, lanes(), {
      source: sourceOf(m),
      ...(overrides ? { overrides } : {}),
    });
    if (!ops.length || !p.state.edit(ops)) return h.setStatus("Not saved");
    if (live) {
      const moves = takeAnnotationsOps(rows, live, id, p.mint);
      const pairs: Op[][] = [];
      for (let i = 0; i < moves.length; i += 2) pairs.push(moves.slice(i, i + 2));
      const txs = chunks(pairs, MAX_OPS_PER_TX);
      const kept = txs.filter((tx) => p.state.edit(tx)).length;
      if (kept < txs.length) h.setStatus("Some ink not moved");
      if (overrides) {
        for (const tx of clearPauseOverridesOps(p.state.records as never, live)) p.state.editSilent(tx);
        p.state.dropHistoryFor(liveEntityRecordIds(p.state.records as never, live));
      }
    }
    p.onSaved(id, !builds);
  };
  if (p.bindSave) {
    const bind = p.bindSave;
    bind(saveOne);
    onCleanup(() => bind(undefined));
  }
  const watching = () => h.mode() === "player";
  /** The viewed scene's moment in this match, if it has one. */
  const sourceHere = () => {
    const src = p.scene?.scene.source;
    const m = h.tl();
    return src && m && src.match_id === m.match_id ? src : undefined;
  };
  const transportTime = () => !watching() && sourceHere() ? sourceHere()!.t : h.t();
  const wholeTime = createMemo(() => Math.floor(transportTime()));
  const clockNow = createMemo(() => clockLabel(transportTime()));
  const seekReplay = (t: number) => user(() => {
    const prev = h.t();
    const scene = !watching();
    if (!scene) p.onBeforeSeek?.(prev, t);
    h.setMode("player");
    if (scene) h.control.play(false);
    h.control.seek(t);
  });
  const toggleReplay = () => user(() => {
    if (!watching()) {
      const t = transportTime();
      h.setMode("player"); h.control.seek(t); h.control.play(true);
    } else {
      const nextPlaying = !h.playback().playing;
      if (nextPlaying) p.onBeforePlay?.();
      h.control.play(nextPlaying);
    }
  });
  /** One step slower or faster. At the end the button disables, and a disabled button can't
   * hold the focus: it goes to the other speed button, so a keyboard user keeps their place
   * (Space still plays there, and ← → seek). */
  const stepSpeed = (next: (speed: number) => number | undefined, button: HTMLButtonElement) => {
    const s = next(h.playback().speed);
    if (s === undefined) return;
    if (next(s) === undefined && document.activeElement === button) {
      button.parentElement?.querySelector<HTMLButtonElement>(`.pl-step:not([data-testid="${button.dataset.testid}"])`)?.focus();
    }
    user(() => h.control.speed(s));
  };
  let ticksRow: HTMLDivElement | undefined;
  const scrubFromMarks = markerScrub({
    track: () => ticksRow,
    duration: () => h.tl()?.duration_s ?? 0,
    marker: (el) => !!el.closest(".pl-tick, .pl-mark"),
    seek: seekReplay,
  });
  /** Scenes saved from this match: markers on the scrubber. */
  const marks = createMemo(() => {
    const m = h.tl();
    return m ? p.state.scenes().flatMap((s) => (s.scene.source?.match_id === m.match_id ? [{ id: s.id, t: s.scene.source.t, name: s.scene.name }] : [])) : [];
  });
  /**
   * Play from here (spec §6b): the scene's drawings, copied (new ids, silent edits) over
   * whatever was in the match's live layer, then the match from the scene's moment, playing.
   * The heroes, objectives and waves are the match's: the plan over what happened.
   */
  const playFrom = () => {
    const src = sourceHere();
    const s = p.scene;
    if (!src || !s) return;
    if (canEdit() && p.state.roster().length === 12) {
      const { ensure, copies } = playFromTxs(
        p.state.records as never,
        rows,
        p.board,
        src.match_id,
        p.state.roster(),
        s.id,
        p.state.liveScene(src.match_id),
        p.mint,
      );
      if (ensure.length) p.state.ensure(ensure);
      const liveId = p.state.liveScene(src.match_id);
      if (liveId) {
        const sc = p.state.records[liveId];
        const liveClock = sc && !sc.deleted && "Scene" in sc.record ? (sc.record.Scene.clock ?? null) : null;
        if (liveClock === pauseClock(src.t)) {
          const clearTxs = clearPauseOverridesOps(p.state.records as never, liveId);
          for (const tx of clearTxs) p.state.editSilent(tx);
          if (clearTxs.length || p.state.canUndo() || p.state.canRedo()) {
            p.state.dropHistoryFor(liveEntityRecordIds(p.state.records as never, liveId));
          }
        }
      }
      for (const tx of copies) p.state.editSilent(tx);
    }
    user(() => {
      h.setMode("player");
      h.control.seek(src.t);
      h.control.play(true);
    });
  };
  const back = () => user(() => h.setMode("player"));

  // ---- the replay file: picked or dropped (spec §6b) ----
  /** An editor can give this match a replay: it has none, and nothing's on its way. */
  // A stale upload (an older parse) is upgraded by uploading the file again.
  const canUpload = () => canEdit() && !!h.matchId() && (!h.tl() || tierOf(h.tl()!) !== "replay" || staleUpload(h.job())) && !!h.job() && h.job()!.state !== "off" && !busy(h.job()) && !h.uploading();
  const take = (f: File) => h.take(f);
  // The linked replays folder (spec §6b): its file for this match, offered first when it's there.
  const folder = useReplaysFolder();
  const inFolder = () => !!folderHas(folder, h.matchId());
  // In the Windows app, the upload is its replay picker (spec §6b, The Windows app).
  const app = pickerSource();
  const [picking, setPicking] = createSignal(false);
  /** Upload replay: the app's picker, or the file dialog in a browser. */
  const UploadButton = () => (
    <Show
      when={app}
      fallback={
        <button class={cx("btn small", !inFolder() && "primary")} type="button" data-testid="match-upload" onClick={() => file.click()}>
          Upload replay file
        </button>
      }
    >
      <button class="btn small primary" type="button" data-testid="match-upload" onClick={() => setPicking(true)}>
        Upload replay
      </button>
    </Show>
  );
  const startBrowserParse = () => (h.hasLocalFile() ? void h.parseInBrowser() : browserFile.click());
  const ParseBrowserButton = () => (
    <button class="btn small" type="button" data-testid="parse-browser" onClick={startBrowserParse}>
      Parse in this browser
    </button>
  );
  // In the app, a stale upload whose demo is still in the replays folder is parsed again on one
  // click (`reparse.ts`): the folder is asked when one shows, and again when the window regains
  // focus (a replay downloaded meanwhile).
  const stale = () => !!app && canUpload() && staleUpload(h.job());
  const [hasDemo, { refetch: recheckDemo }] = createResource(
    () => (stale() ? h.matchId() : undefined),
    async (id) => ({ id, has: (await app!.list().catch(() => [])).some((r) => r.id === id) }),
  );
  onMount(() => {
    const focus = () => stale() && void recheckDemo();
    window.addEventListener("focus", focus);
    onCleanup(() => window.removeEventListener("focus", focus));
  });
  const reparse = () =>
    // A refusal sets the problem, so this is read again then (the outdated mark is storage).
    (h.problem(), reparseOffer({ app: !!app, stale: stale(), canUpload: canUpload(), inFolder: !!hasDemo.latest?.has && hasDemo.latest.id === h.matchId(), outdated: isOutdated() }));
  // Notices stay quiet while a replay shows, so the alert says how its parse failed (the
  // pick's words), Reparse still offered.
  const reparseFailed = () => {
    const pr = h.problem();
    return pr?.step === "upload" && pr.code !== "outdated_parser" ? noticeFor(pr.code, "upload")?.text : undefined;
  };
  const reparseNow = () => {
    const id = h.matchId();
    if (!app || !id) return;
    void h.takeLocal(id, () => app.timeline(id), () => app.read(id));
  };

  // Dropped anywhere on the board while Player shows a match without its replay.
  const dragging = createDemDrop({ enabled: () => watching() && canUpload(), onFile: (f) => void take(f), onRefuse: (t) => h.setStatus(t) });

  // Keys while watching (spec §6b; the scene tree has ← → while viewing a scene): ↑ ↓ step
  // through events, ← → seek SEEK_KEY s (Shift: SEEK_KEY_SHIFT s), a Space tap plays or pauses.
  const events = createMemo(() => [...(h.tl()?.events ?? []).filter((e) => isUltEvent(e, p.art))].sort((a, b) => a.t - b.t));
  /** The scrubber ticks' tags (shortLabel), with names as the events list has them. */
  const tickNames = createMemo(() => (h.tl() ? (h.showNames(), namesFor(h.tl()!, (id) => p.art.heroes.get(id)?.name ?? `Hero ${id}`, h.playerName, p.art)) : undefined));
  onMount(() => {
    const typing = (el: HTMLElement | null) => !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
    const plain = (e: KeyboardEvent) => watching() && !!h.tl() && !e.altKey && !e.ctrlKey && !e.metaKey;
    const live = (e: KeyboardEvent) => plain(e) && !typing(e.target as HTMLElement | null);
    /** A Space tap so far: down, then nothing but up (no autorepeat, no pointer press: a
     * Space-drag pans the map, Board.tsx `spaceHeld`, and doesn't play). */
    let tap = false;
    /** Space plays or pauses wherever the focus is, but in a text field, a dialog or a menu
     * (#11, #3): a focused button, the scrubber, the speed or Vision list or a checkbox doesn't
     * take it. Enter still presses a focused button, for keyboard-only use (spec §6b). Captured,
     * so no control's own handler sees it first. */
    const space = (e: KeyboardEvent) => e.code === "Space" && plain(e) && boardKeys(e.target as Element | null);
    const spaceDown = (e: KeyboardEvent) => {
      if (e.code !== "Space") return;
      tap = space(e) && !e.repeat && !p.isDraggingEntity?.();
      if (space(e)) e.preventDefault();
    };
    const key = (e: KeyboardEvent) => {
      // Arrows another handler took (the hero picker's grid) aren't ours.
      if (e.code === "Space" || e.defaultPrevented || !live(e)) return;
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        const step = (e.shiftKey ? SEEK_KEY_SHIFT : SEEK_KEY) * (e.key === "ArrowLeft" ? -1 : 1);
        user(() => {
          const prev = h.t();
          const next = prev + step;
          p.onBeforeSeek?.(prev, next);
          h.control.seek(next);
        });
      } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        e.preventDefault();
        const t = h.t();
        const lead = h.lead();
        const tl = h.tl();
        if (!tl) return;
        const list = events();
        // After a jump, step from the event it pinned: a start can lie before earlier rows, so
        // comparing jump targets with the clock would step backwards through the list.
        const pin = h.pinned();
        const at = pin ? list.findIndex((x) => eventKey(x) === eventKey(pin)) : -1;
        const next = at >= 0 ? list[e.key === "ArrowDown" ? at + 1 : at - 1] : e.key === "ArrowDown" ? list.find((x) => jumpTarget(tl, x, lead) > t + 0.5) : [...list].reverse().find((x) => jumpTarget(tl, x, lead) < t - 0.5);
        if (next) jumpTo(next, lead);
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code !== "Space" || !space(e)) return;
      // A focused button or summary takes Space as its click on keyup: never here.
      e.preventDefault();
      if (!tap) return;
      tap = false;
      user(() => {
        const nextPlaying = !h.playback().playing;
        if (nextPlaying) p.onBeforePlay?.();
        h.control.play(nextPlaying);
      });
    };
    const cancel = () => (tap = false);
    window.addEventListener("keydown", spaceDown, true);
    window.addEventListener("keydown", key);
    window.addEventListener("keyup", up, true);
    window.addEventListener("pointerdown", cancel, true);
    window.addEventListener("blur", cancel);
    onCleanup(() => {
      window.removeEventListener("keydown", spaceDown, true);
      window.removeEventListener("keydown", key);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("pointerdown", cancel, true);
      window.removeEventListener("blur", cancel);
    });
  });
  const jumpTo = (e: MatchEvent, lead: number) => {
    const tl = h.tl();
    user(() => {
      const prev = h.t();
      const next = tl ? jumpTarget(tl, e, lead) : jumpAt(e.t, lead);
      p.onBeforeSeek?.(prev, next);
      h.control.play(false);
      h.control.seek(next);
    });
    h.flash(e, placeOf(e, markers()));
  };
  // A presenter's jump, heard while following: the same ring at the same place, and the same
  // row pinned (QA 2026-11-08). Once its timeline is here (a new match loads first).
  let rung = 0;
  createEffect(() => {
    const j = h.heardJump();
    const e = j && j.n !== rung ? events().find((x) => eventKey(x) === j.key) : undefined;
    if (!j || !e) return;
    rung = j.n;
    untrack(() => h.flash(e, placeOf(e, markers()), j.at));
  });

  return (
    <>
      <div class={cx("pl-bar", !watching() && "scene")} data-testid="player" data-state={watching() ? "match" : "scene"} role="region" aria-label="Player">
        <Show when={!watching()}>
          <div class="pl-scene-row">
            <span class="pl-scene-label" data-testid="pl-scene">
              Scene “{(() => {
                const s = p.scene;
                if (!s) return "";
                const idx = p.state.scenes().findIndex((x) => x.id === s.id);
                return sceneName(s.scene.name, idx < 0 ? 0 : idx);
              })()}”
              <Show when={sourceHere()}>{(src) => <> · {clockLabel(src().t)}</>}</Show>
            </span>
            <span class="spacer" />
            <Show when={sourceHere() && h.tl()}>
              <button class="btn primary small" type="button" data-testid="play-from-here" onClick={playFrom}>
                ▶ Play with scene plan
              </button>
            </Show>
            <Show when={h.tl()}>
              <button class="btn small" type="button" data-testid="mode-player" onClick={back}>
                ↩ Back to {clockLabel(h.held()?.t ?? h.t())}
              </button>
            </Show>
          </div>
        </Show>
        <details ref={source} class="pl-source" classList={{ "pl-hidden": !watching() }}>
          <summary class="btn ghost small"><span class="pl-source-word">Match </span>{h.matchId() || "source"} <span aria-hidden="true">▴</span></summary>
        <form
          class="pl-head"
          classList={{ "pl-hidden": !watching() }}
          onSubmit={(e) => {
            e.preventDefault();
            p.onUserPlayback();
            ownLoad(idInput.value.trim());
          }}
        >
          <button class="btn ghost small" type="button" data-testid="mode-sandbox" onClick={() => user(() => { const s = p.scene; h.setMode("sandbox"); if (s) p.onView(s.id); })} title="Current scene">
            Scenes
          </button>
          <Show when={canEdit()} fallback={<span class="pl-match">{h.matchId() ? `Match ${h.matchId()}` : ""}</span>}>
            <input ref={idInput} class="input pl-id" data-testid="match-id" inputMode="numeric" placeholder="Match id" aria-label="Match id" value={h.matchId() ?? ""} />
            <button class="btn small" type="submit" data-testid="match-load">
              Load
            </button>
          </Show>
          <span class="match-status" data-testid="match-status">
            {h.status()}
          </span>

          <span class="match-job pl-hidden" data-testid="match-job">
            {jobLabel(h.job(), h.progress())}
          </span>
          <Show when={canEdit() && !h.matchId()}>
            <FolderRecent onOpen={(id) => { p.onUserPlayback(); ownLoad(id); }} />
            <Show when={app}>
              <button class="btn small primary" type="button" data-testid="match-pick" onClick={() => setPicking(true)}>
                Select replay
              </button>
            </Show>
          </Show>
          <Show when={canUpload() && !h.notice()}>
            <FolderFound id={h.matchId()} onFile={(f) => void take(f)} />
            <UploadButton />
            <Show when={!app && h.unavailable() === "busy"}>
              <ParseBrowserButton />
            </Show>
            <button class="btn ghost small" type="button" data-testid="match-fetch" onClick={() => void h.fetchReplay()} title="Fetch replay">
              Fetch replay
            </button>
            <ReplayHelp id={h.matchId()} />
            <FolderLink id={h.matchId()} />
          </Show>
          <span class="spacer" />
          <input
            ref={file}
            type="file"
            accept=".dem"
            hidden
            data-testid="match-file"
            onChange={(e) => {
              const f = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              if (f) void take(f);
            }}
          />
          <input
            ref={browserFile}
            type="file"
            accept=".dem"
            hidden
            data-testid="parse-browser-file"
            onChange={(e) => {
              const f = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              if (f) void h.parseInBrowser(f);
            }}
          />
        </form>
        {/* The phone's credit: here with the source, not in the Events sheet. */}
        <Show when={h.tl()}>{(m) => (
          <span class="match-credit p-credit" data-testid="match-credit-source">
            {tierOf(m()) === "replay" ? (h.job()?.source === "cdn" ? "Replay: Valve, via deadlock-api.com" : "Replay: uploaded") : "Match data: deadlock-api.com"}
          </span>
        )}</Show>
        </details>
        <Show when={watching() && h.uploading() && h.sent()}>
          {(u) => {
            // Changing values ease (spec §4a): the bar and its percent run to each progress event.
            const loaded = easedNumber(() => u().loaded);
            const pct = () => Math.floor(((loaded() ?? 0) / Math.max(1, u().total)) * 100);
            return (
              <div class="pl-upload" data-testid="upload-progress">
                {/* Before it's sent, the file waits for its turn (spec §6a, the queue). */}
                <Show
                  when={h.job()?.state !== "waiting"}
                  fallback={
                    <span class="pl-upload-label" data-testid="upload-waiting">
                      {queueLabel(h.job())}
                    </span>
                  }
                >
                  <span class="pl-upload-label">Uploading</span>
                  <progress class="pl-upload-bar" data-testid="upload-bar" max={u().total} value={loaded() ?? 0} data-loaded={u().loaded} />
                  <span class="pl-upload-size" data-testid="upload-size">
                    {pct()}% · {sizeLabel(u().loaded, u().total)}
                  </span>
                </Show>
                <Show when={!app && h.job()?.state === "waiting" && h.hasLocalFile()}>
                  <ParseBrowserButton />
                </Show>
                <button class="btn ghost small" type="button" data-testid="upload-cancel" onClick={() => h.cancelUpload()}>
                  Cancel
                </button>
              </div>
            );
          }}
        </Show>
        <Show when={watching() && h.browserParsePct() !== undefined}>
          <div class="pl-upload" data-testid="upload-progress">
            <span class="pl-upload-label">Parsing</span>
            <progress class="pl-upload-bar" data-testid="upload-bar" max={100} value={h.browserParsePct() ?? 0} />
            <span class="pl-upload-size" data-testid="upload-size">
              {h.browserParsePct() ?? 0}%
            </span>
            <button class="btn ghost small" type="button" data-testid="upload-cancel" onClick={() => h.cancelUpload()}>
              Cancel
            </button>
          </div>
        </Show>
        <Show when={watching() && h.notice()}>
          {(n) => (
            <div class="pl-notice" data-testid="match-notice" role="status">
              <span class="pl-notice-text">
                <b data-testid="match-notice-text">{n().text}</b>
                <Show when={n().line}>
                  <span class="pl-notice-line" data-testid="match-notice-line">
                    {n().line}
                  </span>
                </Show>
              </span>
              <Show when={n().actions.includes("retry") && (canEdit() || n().step === "load")}>
                <button class="btn small" type="button" data-testid="match-retry" onClick={() => h.retry(canEdit())}>
                  Try again
                </button>
              </Show>
              <Show when={n().actions.includes("upload") && canUpload()}>
                <FolderFound id={h.matchId()} onFile={(f) => void take(f)} />
                <UploadButton />
                <Show when={!app && n().actions.includes("browser")}>
                  <ParseBrowserButton />
                </Show>
                <ReplayHelp id={h.matchId()} />
                <FolderLink id={h.matchId()} />
              </Show>
              <Show when={!app && n().actions.includes("browser") && !n().actions.includes("upload") && canUpload()}>
                <ParseBrowserButton />
              </Show>
            </div>
          )}
        </Show>
        <Show when={watching() && !h.notice() && reparse()}>
          {(r) => (
            <div class="pl-notice" data-testid="match-reparse" data-offer={r()} role="status">
              <span class="pl-notice-text">
                <b data-testid="match-reparse-text">{r() === "reparse" ? (reparseFailed() ?? REPARSE.text) : REPARSE.update}</b>
              </span>
              <Show when={r() === "reparse"}>
                <button class="btn small primary" type="button" data-testid="match-reparse-go" title={REPARSE.title} onClick={reparseNow}>
                  {REPARSE.button}
                </button>
              </Show>
            </div>
          )}
        </Show>
        <DropOverlay over={dragging()} id={h.matchId()} />
        <Show when={app && picking()}>
          <ReplayPicker
            source={app!}
            art={p.art}
            current={h.matchId()}
            onClose={() => setPicking(false)}
            onPick={(r) => {
              setPicking(false);
              p.onUserPlayback();
              void h.pick(r);
            }}
          />
        </Show>
        <Show when={(watching() || sourceHere()) && h.tl()}>
          {(m) => (
            <div class="pl-transport">
              {/* The keys, mirrored around Play: slower, Back, Play, Forward, faster. The words stay
                  in the buttons' text (the specs read them); the icons are drawn beside them. */}
              <div class="pl-keys" role="group" aria-label="Playback">
                <button class="btn small pl-step" type="button" data-testid="speed-down" aria-label="Slower" title="Slower" disabled={slower(h.playback().speed) === undefined} onClick={(e) => stepSpeed(slower, e.currentTarget)}>
                  −
                </button>
                <button class="btn small pl-skip" type="button" data-testid="match-back" aria-label="Back 10 s" title="Back 10 s" onClick={() => seekReplay(transportTime() - 10)}>
                  <SkipIcon back /><span class="pl-skip-n">10</span>
                </button>
                <button class={cx("btn small pl-play", !watching() && "resume")} type="button" data-testid="match-play" data-playing={String(watching() && h.playback().playing)} aria-label={!watching() ? "Resume replay" : h.playback().playing ? "Pause" : "Play"} title={!watching() ? "Resume replay" : h.playback().playing ? "Pause" : "Play"} onClick={toggleReplay}>
                  <PlayIcon playing={watching() && h.playback().playing} /><span class="pl-play-word">{!watching() ? "Resume" : h.playback().playing ? "Pause" : "Play"}</span>
                </button>
                <button class="btn small pl-skip" type="button" data-testid="match-forward" aria-label="Forward 10 s" title="Forward 10 s" onClick={() => seekReplay(transportTime() + 10)}>
                  <SkipIcon /><span class="pl-skip-n">10</span>
                </button>
                <button class="btn small pl-step" type="button" data-testid="speed-up" aria-label="Faster" title="Faster" disabled={faster(h.playback().speed) === undefined} onClick={(e) => stepSpeed(faster, e.currentTarget)}>
                  +
                </button>
                <span class="pl-speed" data-testid="match-speed" data-speed={String(h.playback().speed)}>
                  <output class="pl-speed-now" data-testid="speed-now" aria-label={`Speed ${h.playback().speed}×`}>{h.playback().speed}×</output>
                </span>
              </div>
              {/* A phone held upright (480 px or less) picks the speed from this list, by CSS (#58). */}
              <select class="input pl-speed-list" data-testid="match-speed-list" aria-label="Speed" value={String(h.playback().speed)} onChange={(e) => {
                  user(() => h.control.speed(Number(e.currentTarget.value)));
                  e.currentTarget.blur();
                }}>
                <For each={SPEEDS}>{(s) => <option value={String(s)}>{s}×</option>}</For>
              </select>
              {/* The marker space above the bar scrubs too (#45): a press and drag there scrubs as
                  the bar does, a plain press on a marker still does the marker's thing. */}
              <div class="pl-scrub" onPointerDown={(e) => { if (!(e.target as Element).closest(".match-range")) scrubFromMarks(e); }}>
                {/* Events (#6): a hover grows the tick and shows its tag; a press jumps there, as
                    ↑ ↓ do (which is the keyboard's way: the ticks aren't in the tab order). */}
                <div class="pl-ticks" ref={ticksRow}>
                  <For each={events()}>{(e) => (
                    <button type="button" tabindex="-1" class={cx("pl-tick", e.kind, edge(e.t / Math.max(1, m().duration_s)))} data-testid="scrub-tick" data-t={e.t} data-kind={e.kind}
                      style={{ left: `${(e.t / Math.max(1, m().duration_s)) * 100}%` }}
                      aria-label={`${tickNames() ? shortLabel(e, tickNames()!) : e.kind}, ${clockLabel(e.t)}`}
                      onClick={() => jumpTo(e, h.lead())}>
                      <span class="pl-tick-tag" aria-hidden="true">{tickNames() ? shortLabel(e, tickNames()!) : ""}</span>
                    </button>
                  )}</For>
                </div>
                <div class="pl-marks">
                  <For each={marks()}>
                    {(k) => (
                      <button
                        type="button"
                        class={cx("pl-mark", !watching() && p.scene?.id === k.id && "current")}
                        data-testid="scene-mark"
                        data-t={k.t}
                        title={k.name}
                        aria-label={`Scene ${k.name}`}
                        style={{ left: `${(k.t / Math.max(1, m().duration_s)) * 100}%` }}
                        onClick={() => {
                          p.onUserPlayback();
                          p.onView(k.id);
                        }}
                      />
                    )}
                  </For>
                </div>
                <input
                  class="match-range"
                  data-testid="match-time"
                  type="range"
                  min="0"
                  max={m().duration_s}
                  step="1"
                  value={wholeTime()}
                  style={{ "--p": `${(Math.min(m().duration_s, Math.max(0, transportTime())) / Math.max(1, m().duration_s)) * 100}%` }}
                  aria-label="Match time"
                  onInput={(e) => seekReplay(Number(e.currentTarget.value))}
                />
              </div>
              {/* The toggles, the clock and Save scene go to a row of their own, as one, when the
                  bar is too narrow for them beside the scrubber (QA 2026-11-08). */}
              <div class="pl-tail">
              <span class="match-clock" data-testid="match-clock">
                {/* Two parts, so the phone shell can stack them where one line doesn't fit. */}
                <span class="clock-now">{clockNow()}</span><span class="clock-of"> / {clockLabel(m().duration_s)}</span>
              </span>
              <Show when={!p.phone && canEdit() && watching()}>
                <div class="pl-save-group">
                  <Show when={p.hasPauseOverrides?.()}>
                    <button
                      class="btn small ghost"
                      type="button"
                      data-testid="match-reset"
                      title="Reset"
                      onClick={() => p.onResetPause?.()}
                    >
                      Reset
                    </button>
                  </Show>
                  <button
                    class={cx("btn primary small", p.hasPauseOverrides?.() && "dirty")}
                    type="button"
                    data-testid="match-save"
                    onClick={saveOne}
                  >
                    <Show when={p.hasPauseOverrides?.()}>
                      <i class="save-dirty-dot" aria-hidden="true" />
                    </Show>
                    {p.hasPauseOverrides?.() ? "Save as scene" : "Save scene"}
                  </button>
                </div>
              </Show>
              </div>
            </div>
          )}
        </Show>
        {p.tail}
      </div>
    </>
  );
}


/** The deck's play key: a triangle, or two bars while playing. Drawn, so the text stays the word. */
function PlayIcon(q: { playing: boolean }) {
  return (
    <svg class="pl-ico" viewBox="0 0 24 24" aria-hidden="true">
      <Show when={q.playing} fallback={<path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.4-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" />}>
        <rect x="6.5" y="5" width="4" height="14" rx="1" /><rect x="13.5" y="5" width="4" height="14" rx="1" />
      </Show>
    </svg>
  );
}

/** A skip key's arc: anticlockwise for Back, clockwise for Forward (the 10 sits inside it). */
function SkipIcon(q: { back?: boolean }) {
  return (
    <svg class="pl-ico pl-skip-arc" viewBox="0 0 24 24" aria-hidden="true" style={q.back ? undefined : { transform: "scaleX(-1)" }}>
      <path d="M12 3.5a8.5 8.5 0 1 1-8.36 10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
      <path d="M12 0.5v6l-4.5-3z" />
    </svg>
  );
}

function dismissDisclosure(element: () => HTMLDetailsElement | null) {
  const close = (e: Event) => {
    const box = element();
    if (!box?.open) return;
    if (e instanceof KeyboardEvent) {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      box.open = false;
      box.querySelector("summary")?.focus();
    } else if (!box.contains(e.target as Node)) box.open = false;
  };
  window.addEventListener("pointerdown", close, true);
  window.addEventListener("keydown", close);
  onCleanup(() => { window.removeEventListener("pointerdown", close, true); window.removeEventListener("keydown", close); });
}

/** Which replay/scene map controls are active (TD-162): shown when either the open timeline
 * or the active frame's `MapState` holds the feature (for Health: hero `health` or `obj_health`). */
export function mapControlFeatures(
  tl: Pick<Timeline, "tier" | "players"> | undefined,
  ms?: Pick<MapState, "has">,
): { health: boolean; cc: boolean; movement: boolean; vision: boolean } {
  return {
    health: tl?.tier === "replay" || !!ms?.has("health") || !!ms?.has("obj_health"),
    cc: !!tl?.players.some((player) => player.cc?.length) || !!ms?.has("cc"),
    movement: !!tl?.players.some((player) => player.height?.length || player.zipline?.length) || !!ms?.has("movement"),
    vision: (!!tl && hasVision(tl as Timeline)) || !!ms?.has("sight"),
  };
}

/** What Vision a keypress picks (TD-162): active whenever Vision is available (in Player or on
 * a scene holding `has_sight`), outside typing, dialogs and menus. */
export function visionKeyChoice(
  e: Pick<KeyboardEvent, "altKey" | "ctrlKey" | "metaKey" | "repeat" | "defaultPrevented" | "code" | "target">,
  canVision: boolean,
): Vision | undefined {
  if (e.altKey || e.ctrlKey || e.metaKey || e.repeat || e.defaultPrevented || !canVision) return undefined;
  const v = visionForCode(e.code);
  return v && boardKeys(e.target as Element | null) ? v : undefined;
}

/** Display preferences live beside the canvas, separate from annotation tools and transport. */
export function MapControls(p: {
  host: PlayerHost;
  ms?: () => MapState;
  heals: boolean; crates: boolean;
  toggleHeals: () => void; toggleCrates: () => void;
  flip: () => void;
  trackChip?: JSX.Element;
  phone?: boolean;
}) {
  const h = p.host;
  const feat = () => mapControlFeatures(h.tl(), p.ms?.());
  let layers: HTMLDetailsElement | undefined;
  const sizePop = () => {
    if (!layers?.open || layers.closest(".p-sheet")) return;
    const r = layers.getBoundingClientRect();
    const stageTop = layers.closest(".stage")?.getBoundingClientRect().top ?? 0;
    layers.style.setProperty("--pop-max", `${Math.max(120, Math.floor(r.top - stageTop - 12))}px`);
  };
  onMount(() => {
    // In a phone sheet the list is the sheet's body: open for as long as the sheet is. (CSS alone
    // showed a closed one's content in Chromium; Firefox kept it hidden and the sheet cut short.)
    if (layers?.closest(".p-sheet")) layers.open = true;
    else {
      dismissDisclosure(() => layers ?? null);
      window.addEventListener("resize", sizePop);
      onCleanup(() => window.removeEventListener("resize", sizePop));
    }
  });
  // A change to what the map draws is your own: the view-state store stops following, and you
  // keep what you were seeing with that one change (spec §8). Player names are this browser's
  // alone, never followed.
  useVisionKeys(h, () => feat().vision);
  return <div class="map-controls" role="group" aria-label="Map view">
    <details class="map-layers" ref={layers} onToggle={sizePop}>
      <summary class="btn small" data-testid="map-layers-toggle">Map layers ▾</summary>
      <div class="map-layers-pop">
        <Show when={h.tl() || feat().health || feat().cc || feat().movement}>
          <h3>Replay layers</h3>
        </Show>
        <Show when={h.tl()?.troopers}>
          <button
            type="button"
            class={cx("btn ghost small", h.showTroopers() && "on")}
            data-testid="troopers-toggle"
            aria-pressed={h.showTroopers()}
            onClick={() => h.setShowTroopers(!h.showTroopers())}
          >
            Lane troopers
          </button>
        </Show>
        <Show when={feat().health}>
          <button
            type="button"
            class={cx("btn ghost small", h.showHealth() && "on")}
            data-testid="health-toggle"
            aria-pressed={h.showHealth()}
            onClick={() => h.setShowHealth(!h.showHealth())}
          >
            Health bars & arcs
          </button>
        </Show>
        <Show when={h.tl()?.players.some((x) => x.name)}>
          <button
            type="button"
            class={cx("btn ghost small", h.showNames() && "on")}
            data-testid="names-toggle"
            aria-pressed={h.showNames()}
            onClick={() => h.setShowNames(!h.showNames())}
          >
            Player names
          </button>
        </Show>
        <Show when={h.tl()}>
          <button
            type="button"
            class={cx("btn ghost small", h.showPings() && "on")}
            data-testid="pings-toggle"
            aria-pressed={h.showPings()}
            onClick={() => h.setShowPings(!h.showPings())}
          >
            Event pings
          </button>
        </Show>
        <Show when={feat().cc}><button class="btn ghost small" data-testid="cc-toggle" aria-pressed={h.showCC()} onClick={() => h.setShowCC(!h.showCC())}>Crowd control</button></Show>
        <Show when={feat().movement}><button class="btn ghost small" data-testid="movement-toggle" aria-pressed={h.showMovement()} onClick={() => h.setShowMovement(!h.showMovement())}>Elevation & ziplines</button></Show>
        <h3>Map pickups</h3>
        <button class="btn ghost small" data-testid="heals-toggle" aria-pressed={p.heals} onClick={p.toggleHeals}>Healing pickups</button>
        <button class="btn ghost small" data-testid="crates-toggle" aria-pressed={p.crates} onClick={p.toggleCrates}>Heavy boxes</button>
      </div>
    </details>
    <Show when={feat().vision}>
      <>
        <select
          class="input pl-vision"
          data-testid="vision-select"
          aria-label="Vision"
          aria-keyshortcuts={p.phone ? undefined : "1 2 3"}
          title={p.phone ? undefined : "Vision [1 2 3]"}
          value={h.vision()}
          onChange={(e) => h.setVision(e.currentTarget.value as Vision)}
        >
          <For each={VISIONS}>{(v) => <option value={v} aria-keyshortcuts={p.phone ? undefined : visionKey(v)}>Vision: {v === "all" ? "All" : teamName(v)}{p.phone ? "" : ` [${visionKey(v)}]`}</option>}</For>
        </select>
        <Show when={h.vision() !== "all"}>
          <button
            type="button"
            class={cx("btn ghost small", h.showLastSeen() && "on")}
            data-testid="last-seen-toggle"
            aria-pressed={h.showLastSeen()}
            onClick={() => h.setShowLastSeen(!h.showLastSeen())}
          >
            Last seen
          </button>
        </Show>
      </>
    </Show>
    <button class="btn small map-flip" data-testid="viewpoint-flip" title="Flip map" aria-label="Flip map" onClick={p.flip}>
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 2v11M2 10l3 3 3-3M11 14V3M8 6l3-3 3 3" /></svg>
      Flip map
    </button>
    {p.trackChip}
    <VisionMark host={h} canVision={() => feat().vision} />
  </div>;
}

/** The Vision in force, in its team's colour, and whether ghosts show (#12): a follower sees
 * the presenter's at a glance. Nothing under "All". */
function VisionMark(p: { host: PlayerHost; canVision: () => boolean }) {
  const h = p.host;
  return <Show when={p.canVision() && h.vision() !== "all" ? (h.vision() as "amber" | "sapphire") : undefined}>{team =>
    <span class={cx("vision-mark", team())} data-testid="vision-mark" data-team={team()} data-ghosts={h.showLastSeen() ? "on" : "off"} role="status" aria-label={`${teamName(team())} vision${h.showLastSeen() ? ", Last seen" : ""}`}>
      <i aria-hidden="true" />{teamName(team())}
      <Show when={h.showLastSeen()}><small>Last seen</small></Show>
    </span>
  }</Show>;
}

/** Vision's keys (#10, #32, TD-162): 1 Hidden King, 2 Archmother, 3 All, as the list orders them;
 * off while typing, in a dialog or a menu. Changing it is your own view, so following stops. */
function useVisionKeys(h: PlayerHost, canVision: () => boolean) {
  onMount(() => {
    const key = (e: KeyboardEvent) => {
      const v = visionKeyChoice(e, canVision());
      if (!v) return;
      e.preventDefault();
      if (v !== h.vision()) h.setVision(v);
    };
    window.addEventListener("keydown", key);
    onCleanup(() => window.removeEventListener("keydown", key));
  });
}

/**
 * Which tier the match is loaded at, in words (operator, 2026-11-08): "Full replay" or "API
 * summary", or the upgrade under way. Tap or hover the summary for what it lacks.
 */
export function TierChip(p: { host: PlayerHost }) {
  const h = p.host;
  const [why, setWhy] = createSignal(false);
  const [fresh, setFresh] = createSignal(false);
  const replay = () => (h.tl() ? tierOf(h.tl()!) === "replay" : false);
  let was: boolean | undefined;
  createEffect(() => {
    const r = replay();
    if (was === false && r) {
      setFresh(true);
      setTimeout(() => setFresh(false), 2500);
    }
    was = r;
  });
  const text = () => {
    const j = h.job();
    if (j?.state === "uploading") return h.progress() === undefined ? "Uploading…" : `Uploading ${h.progress()}%`;
    // A stale fetched replay being fetched again in the newer format: shown meanwhile.
    if (j?.state === "fetching") return replay() ? "Updating replay…" : "Fetching replay…";
    // Where it is in the queue (spec §6a): "Queued · 3 ahead · ~1 min", "Waiting for a slot · 2 ahead".
    const q = queueLabel(j);
    if (q) return q;
    if (j?.state === "parsing") return "Parsing replay…";
    return replay() ? "Full replay" : "API summary";
  };
  /** Why the full replay isn't coming, when the fetch said (a label). */
  const fetchWhy = () => {
    const j = h.job();
    return !replay() && j?.state === "failed" && j.source === "cdn" ? FETCH_WHY[j.reason ?? ""] : undefined;
  };
  const hint = () => (replay() ? (staleUpload(h.job()) ? "Older parse" : undefined) : fetchWhy() ?? "Summary details");
  // A button only where a press opens something (#36): the tab that opened the match gets its
  // prompt back (spec §6b), and at the API summary everyone else gets the "why". At the full
  // replay it's a tag with its hover hint.
  const opens = () => h.canPrompt() || !replay();
  return (
    <span class="pl-tier-wrap">
      <Dynamic
        component={opens() ? "button" : "span"}
        type={opens() ? "button" : undefined}
        class={cx("pl-tier", replay() ? "replay" : "summary", busy(h.job()) && "busy", fresh() && "fresh", !opens() && "tag")}
        data-testid="match-tier"
        data-tier={replay() ? "replay" : "metadata"}
        data-why={fetchWhy() ?? ""}
        data-stale={staleUpload(h.job()) ? "true" : undefined}
        title={h.canPrompt() ? PROMPT.chip : hint()}
        onClick={opens() ? () => (h.canPrompt() ? h.prompt.open() : setWhy(!why())) : undefined}
      >
        {text()}
      </Dynamic>
      <Show when={why() && !replay()}>
        <span class="pl-tier-why" data-testid="tier-why">
          <Show when={fetchWhy()}>
            {(w) => (
              <b class="pl-tier-reason" data-testid="tier-reason">
                {w()}
              </b>
            )}
          </Show>
          {WHAT_SUMMARY_LACKS}
        </span>
      </Show>
    </span>
  );
}

/** A tick near the scrubber's ends: its tag opens inward, so it stays on screen. */
const edge = (at: number) => (at < 0.1 ? "near-start" : at > 0.9 ? "near-end" : undefined);

const WHAT_SUMMARY_LACKS = "No health, ult timers, zipline colours, camps, rifts or powerups";

/** Where a jump landed: a ring that pulses there for a few seconds (map → view units). */
export function Highlight(p: { at: { x: number; y: number } | undefined; vp: "amber" | "sapphire" | "neutral" }) {
  const v = () => (p.at ? (p.vp === "sapphire" ? { x: 1000 - p.at.x, y: 1000 - p.at.y } : p.at) : undefined);
  return (
    <Show when={v()}>
      {(c) => (
        <g class="pl-highlight" data-testid="event-highlight" transform={`translate(${c().x} ${c().y})`}>
          <circle r="22" />
          <circle r="10" />
        </g>
      )}
    </Show>
  );
}

/**
 * Event pings (spec §6b): a short ring where each event the playback passes happened, one per
 * event so overlapping ones all show. Deaths at the victim's place (the event's own, else where
 * the hero was then), objectives on their icon; an event with no place has no ring.
 */
export function EventPings(p: { host: PlayerHost; art: Art; vp: "amber" | "sapphire" | "neutral" }) {
  const placeFor = (e: MatchEvent) => {
    const own = placeOf(e, p.art.model.markers);
    if (own) return own;
    const m = p.host.tl();
    if (!m || !e.team || e.slot == null) return undefined;
    const x = playersAt(m, e.t).find((q) => q.team === e.team && q.slot === e.slot);
    const w = x?.pos ?? x?.last;
    return w ? worldToMap(w) : undefined;
  };
  return (
    <g class="pl-pings" data-testid="event-pings">
      <For each={p.host.showPings() ? p.host.pings() : []}>
        {(q) => {
          const at = placeFor(q.event);
          if (!at) return null;
          const v = () => mapToView(at, p.vp);
          return (
            <g
              class={cx("pl-ping", q.event.team ?? "neutral")}
              data-testid="event-ping"
              data-kind={q.event.kind}
              data-t={q.event.t}
              transform={`translate(${v().x} ${v().y})`}
              style={{ "--life": `${q.life}ms` }}
            >
              <circle class="halo" r="20" />
              <circle r="20" />
            </g>
          );
        }}
      </For>
    </g>
  );
}

/**
 * In Sandbox, the way back to Player: for this board's match, or one someone here is playing
 * (the board learned of it after you opened it).
 */
export function PlayerSwitch(p: { host: PlayerHost; state: BoardState; onSwitch: () => void }) {
  // A peer's match, not the 0 of one with none (in Player before a match, or on a scene with a build open).
  const peerMatch = () => p.state.peerList().find((x) => x.state?.playback?.match_id)?.state?.playback?.match_id;
  const target = () => p.host.matchId() ?? (peerMatch() !== undefined ? String(peerMatch()) : undefined);
  return (
    <Show when={target() || p.state.canEdit()}>
      <button
        class="btn small pl-switch"
        data-testid="mode-player"
        onClick={() => {
          p.onSwitch();
          // No match yet: an editor gets Player with the match-id prompt.
          if (p.host.matchId() || !target()) p.host.setMode("player");
          else void p.host.open(target()!, { attach: false });
        }}
      >
        Player
      </button>
    </Show>
  );
}

type Props = {
  host: PlayerHost;
  state: BoardState;
  art: Art;
  scene: SceneRow | undefined;
  mint: () => RecordId;
  /** `bare`: a scene was saved without its builds (they were over a transaction). */
  onSaved: (id: RecordId, bare?: boolean) => void;
  onUserPlayback: () => void;
  onBeforeSeek?: (prevT: number, nextT: number) => void;
};

/** Player's sidebar: the roster with ult rings, the events list and the credit line. The board
 * puts it in its right column, above the people list. */
export function PlayerSide(p: Props) {
  const h = p.host;
  const canEdit = () => p.state.canEdit();
  const markers = () => p.art.model.markers;
  const lanes = () => p.art.model.lanes.map((l) => l.key);
  const heroName = (id: number) => p.art.heroes.get(id)?.name ?? `Hero ${id}`;
  // Re-made when Names flips, so the list's labels and search follow it.
  const names = createMemo(() => (h.tl() ? (h.showNames(), namesFor(h.tl()!, heroName, h.playerName, p.art)) : undefined));
  // The search finds by player name as its maker's Names says (a presenter's: theirs), so a
  // follower's list is the presenter's whatever Names is here.
  const searchNames = createMemo(() => (h.tl() ? namesFor(h.tl()!, heroName, h.eventSearchByName() ? undefined : () => undefined, p.art) : undefined));
  const user = (f: () => void) => {
    p.onUserPlayback();
    f();
  };
  /**
   * One scene per event, in transactions within the op cap (one undo each; review 2026-11-08,
   * finding 6). Scenes in a refused transaction aren't made; the rest stand, and it says so.
   */
  const saveMany = (events: MatchEvent[], lead: number): Set<string> => {
    const m = h.tl();
    const n = names();
    const saved = new Set<string>();
    if (!m || !n || !events.length) return saved;
    const sorted = [...events].sort((a, b) => a.t - b.t);
    const moments = sorted.map((e) => ({ t: jumpTarget(m, e, lead), name: shortLabel(e, n) }));
    // `of`: each scene's moment (one that can't be saved whole has no scene, and isn't saved).
    const { ids, groups, builds, of } = matchScenesOps(p.state.roster(), p.state.scenes(), p.scene, m, moments, markers(), p.mint, lanes());
    // Chunk whole scenes, remembering which events each transaction carries.
    let i = 0;
    let first: RecordId | undefined;
    let bare = false;
    // By bytes as well as ops: a scene with its snapshot is most of a transaction (map-state §4.4).
    for (const tx of chunkByBytes(groups)) {
      const inTx: number[] = [];
      let count = 0;
      while (i < groups.length && count + groups[i]!.length <= tx.length) {
        count += groups[i]!.length;
        inTx.push(i++);
      }
      if (p.state.edit(tx)) {
        for (const k of inTx) saved.add(eventKey(sorted[of[k]!]!));
        first ??= ids[inTx[0] ?? 0];
        bare ||= inTx.some((k) => !builds[k]);
      }
    }
    if (saved.size < events.length) h.setStatus(`Saved ${saved.size} of ${events.length}`);
    if (first) p.onSaved(first, bare);
    return saved;
  };
  const jump = (e: MatchEvent, lead: number) => {
    const m = h.tl();
    user(() => {
      const prev = h.t();
      const next = m ? jumpTarget(m, e, lead) : jumpAt(e.t, lead);
      if (h.mode() === "player") p.onBeforeSeek?.(prev, next);
      h.setMode("player");
      h.control.play(false);
      h.control.seek(next);
    });
    h.flash(e, placeOf(e, markers()));
  };

  return (
    <>
      <section class="pl-side" data-testid="player-side">
        <Show when={h.tl()}>
          {(m) => (
            <>
              <EventsList art={p.art} tl={m()} names={names()!} tier={tierLabel(m())} canSave={canEdit()} onJump={jump} onSave={saveMany} lead={h.lead} setLead={h.setLead} t={h.t} playing={() => h.playback().playing} onShown={h.setPingable} pinned={h.pinned} recapOpen={h.eventRecapOpen} onRecap={h.setEventRecapOpen} filters={h.eventFilters} setFilter={h.setEventFilter} query={h.eventSearch} setQuery={h.setEventSearch} queryHidden={() => h.eventSearchHeard() && !h.showNames()} searchNames={searchNames()} />
              <span class="match-credit" data-testid="match-credit">
                {tierOf(m()) === "replay" ? (h.job()?.source === "cdn" ? "Replay: Valve, via deadlock-api.com" : "Replay: uploaded") : "Match data: deadlock-api.com"}
              </span>
            </>
          )}
        </Show>
      </section>
    </>
  );
}

/**
 * The replay's lane troopers, as the in-game minimap draws them: small dots in the team's colour
 * with a dark rim, under the heroes, sliding between samples and gone when they die (spec §6b).
 * A captured rift's troopers are bigger and darker, as in game (feedback #5), and say so on hover
 * (a follower resolves the presenter's hover from its key). Like the map's icons they keep their
 * size on screen as you zoom (`k`). Drawn with `Index`, so a frame moves the same circles rather
 * than making new ones (100+ at 8×).
 */
export function TrooperDots(p: { host: PlayerHost; vp: "amber" | "sapphire" | "neutral"; k?: number }) {
  const dots = createMemo(() => {
    const m = p.host.tl();
    return m && p.host.showTroopers() ? troopersAt(m, p.host.t()) : [];
  });
  const r = () => TROOPER_R * (p.k ?? 1);
  const rifts = createMemo(() => dots().filter((d) => d.rift));
  const key = (d: Dot) => `${RIFT_HOVER}${d.team}:${d.id}`;
  const spot = (d: Dot) => worldToView(d, p.vp);
  // The rift troopers drawn now can say what they are, from this browser's own playback.
  const keys = createMemo(() => rifts().map(key).join(" "), "", { equals: (a, b) => a === b });
  createMemo(() => {
    const offs = keys()
      .split(" ")
      .filter(Boolean)
      .map((k) =>
        registerHover("marker", k, () => {
          const d = rifts().find((x) => key(x) === k);
          return d ? { x: spot(d).x, y: spot(d).y, gap: r() * RIFT_SCALE + 8 * (p.k ?? 1), text: "Rift trooper" } : undefined;
        }),
      );
    onCleanup(() => offs.forEach((f) => f()));
  });
  let g!: SVGGElement;
  onMount(() => {
    // Hit-tested on the overlay, never intercepting: drawing and the tools work over a dot.
    const svg = g.ownerSVGElement;
    if (!svg) return;
    const near = (at: { x: number; y: number }) => {
      let best: { k: string; d: number } | undefined;
      for (const d of rifts()) {
        const v = spot(d);
        const dist = Math.hypot(v.x - at.x, v.y - at.y);
        if (dist <= r() * RIFT_SCALE + 3 * (p.k ?? 1) && (!best || dist < best.d)) best = { k: key(d), d: dist };
      }
      return best?.k;
    };
    const set = (k: string | undefined) => hoverUnit(k ? { kind: "marker", id: k } : undefined);
    const move = (e: PointerEvent) => {
      if (e.pointerType === "mouse" || e.pointerType === "pen") set(near(svgPoint(svg, e)));
    };
    const leave = () => set(undefined);
    svg.addEventListener("pointermove", move, { passive: true });
    svg.addEventListener("pointerleave", leave, { passive: true });
    onCleanup(() => {
      svg.removeEventListener("pointermove", move);
      svg.removeEventListener("pointerleave", leave);
      set(undefined);
    });
  });
  return (
    <g ref={g} class="pl-troopers" data-testid="troopers">
      <Index each={dots()}>
        {(d) => {
          const team = createMemo(() => d().team);
          const rift = createMemo(() => d().rift);
          const cls = createMemo(() => cx("pl-trooper", team(), rift() && "rift"));
          const riftAttr = createMemo(() => (rift() ? "" : undefined));
          const rad = createMemo(() => (rift() ? r() * RIFT_SCALE : r()));
          const at = createMemo(() => worldToView(d(), p.vp), undefined, {
            equals: (a, b) => !!a && a.x === b.x && a.y === b.y,
          });
          const cxVal = createMemo(() => at().x);
          const cyVal = createMemo(() => at().y);
          return <circle class={cls()} data-testid="trooper" data-rift={riftAttr()} cx={cxVal()} cy={cyVal()} r={rad()} />;
        }}
      </Index>
    </g>
  );
}
/** A trooper's radius in map units at the default view: about a third of a hero token's. */
const TROOPER_R = 5;
/** A rift trooper's dot against a lane trooper's: the game draws the unit at 1.57 to 1.66 times
 * the scale (docs/research/replay-parsing-exploration.md round 8). */
const RIFT_SCALE = 1.6;
/** A rift trooper's hover key: `rift-trooper:<team>:<id>`. */
const RIFT_HOVER = "rift-trooper:";
