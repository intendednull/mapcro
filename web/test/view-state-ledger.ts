// Every signal and disclosure in Player and the board that is not a view-state registry key
// (crates/engine/src/view_state.rs), with what following does with it and why. The guard in
// view-state.test.ts fails when a `createSignal` or `<details>` in the scanned files is not
// listed here, so new state can't be added without saying whether followers get it.
//
// A new piece of "what you see" belongs in the registry, not here: add a row there and hold the
// value in the store (src/player/viewstate.ts). List it here only when it isn't view state, or
// when it is deliberately each browser's own.
//
//   registry  a <details> whose open state is a registry key, passed in as a prop.
//   wired     view state a follower mirrors through hand-written code (names the presence
//             field): the board's scene, viewport and hover, and the playback and jump, left
//             outside the registry (operator 2026-11-11; plan steps 5, and §3 for the clock).
//   unshared  view state a follower doesn't get today (docs/backlog.md "Follow: what a follower
//             still doesn't share"); each needs the operator's yes before it is shared.
//   personal  each browser's own on purpose.
//   local     not view state: data, plumbing, a gesture in progress, a dialog.

export type Policy = "registry" | "wired" | "unshared" | "personal" | "local";
type Entries = Record<string, [Policy, string]>;

/** `createSignal`s, by file (under web/src) and the getter's name. */
export const SIGNALS: Record<string, Entries> = {
  "player/host.ts": {
    matches: ["local", "the board's attached matches"],
    mode: ["wired", "playback.player"],
    held: ["local", "the playback kept while in Sandbox"],
    tabHeld: ["wired", "playback.all_builds: sent as builds.all's value while held"],
    pingable: ["local", "the events shown under the list's filters and search (registry keys events.*), from Events.tsx"],
    pings: ["local", "event pings in flight, from playback"],
    lead: ["personal", "the jump lead: a follower gets where the jump landed"],
    matchId: ["wired", "playback.match_id"],
    tl: ["local", "data"],
    status: ["local", "data"],
    job: ["local", "data"],
    problem: ["local", "data"],
    sent: ["local", "this tab's upload"],
    localFile: ["local", "this tab's picked .dem file, kept for browser parsing"],
    parsePct: ["local", "this tab's browser WASM parse progress"],
    playback: ["wired", "playback.t, playing, speed"],
    now: ["local", "the frame clock"],
    highlight: ["local", "the jump ring, from playback.jump"],
    opener: ["local", "the replay prompt"],
    armed: ["local", "the replay prompt"],
    prompted: ["local", "the replay prompt"],
    settled: ["local", "whether the initial matches lookup or timeline draw has settled"],
    pin: ["wired", "playback.jump"],
    heardJump: ["local", "a follower's side of playback.jump"],
  },
  "player/viewstate.ts": {
    own: ["local", "the registry store's cells"],
    theirs: ["local", "the registry store's cells"],
    heard: ["local", "the registry store's cells: whether one shows a presenter's value"],
  },
  "player/Events.tsx": {
    picked: ["local", "rows ticked to save as scenes"],
    follow: ["unshared", "the list's scroll: following Now or not"],
  },
  "player/Player.tsx": {
    picking: ["local", "a dialog"],
    parserFmt: ["local", "data: this desktop build's embedded parser format"],
    why: ["local", "a disclosure in the replay notice"],
    fresh: ["local", "the replay notice"],
  },
  "player/PlayerTopBar.tsx": {
    renaming: ["local", "text being typed while paused"],
    soulsEdit: ["local", "text being typed while paused"],
  },
  "player/ReplaysFolder.tsx": { state: ["local", "this device's folder"], now: ["local", "a clock"], note: ["local", "a message"] },
  "player/ReplayPrompt.tsx": { picking: ["local", "a dialog"] },
  "player/ReplayPicker.tsx": {
    list: ["local", "data"],
    missing: ["local", "data"],
    now: ["local", "a clock"],
    shown: ["local", "paging"],
    heroes: ["local", "data"],
    data: ["local", "data"],
  },
  "player/ReplayHelp.tsx": { dragged: ["local", "a file dragged over"] },
  "player/Urn.tsx": { el: ["local", "an element"] },
  "player/Doors.tsx": { el: ["local", "an element"], linkEl: ["local", "an element"] },
  "player/GameTooltip.tsx": {
    openId: ["local", "the one game tooltip open: under your pointer or finger"],
    at: ["local", "the tooltip's position"],
  },
  "map/HoverLabel.tsx": {
    version: ["local", "plumbing"],
    token: ["wired", "hover"],
    marker: ["wired", "hover (the teleporter pair's line reads the local one only: unshared)"],
    handle: ["wired", "hover"],
    unit: ["wired", "hover (a rift trooper, sent as marker:<key>)"],
    remote: ["local", "a follower's side of hover"],
  },
  "board/Board.tsx": {
    wideHeader: ["local", "the window is over 1440 px: the header shows 5 avatars, else 3 (spec §4b)"],
    renameAsked: ["local", "Rename from Your boards: open the title editor once the board can take it"],
    slow: ["local", "loading"],
    me: ["local", "name and colour: presence says who you are"],
    joined: ["local", "the join card"],
    viewpoint: ["wired", "view.side"],
    sceneId: ["wired", "scene"],
    tool: ["personal", "your tool"],
    ink: ["personal", "your colour"],
    overlay: ["local", "an element"],
    dialog: ["local", "a dialog"],
    seenProblems: ["local", "messages"],
    justCloned: ["local", "a message"],
    view: ["wired", "view"],
    trackedHero: ["wired", "view: drives the presenter's viewport, which followers mirror through view"],
    following: ["wired", "following"],
    followedNow: ["wired", "following: the presenter's presence, or the last seen while they reconnect"],
    recheck: ["local", "a timer: looks for a reconnecting presenter again"],
    followJoin: ["local", "the join a followed peer id is from"],
    focused: ["local", "a flash on a hero you clicked in the top bar"],
    selection: ["local", "your selection: presence shows it as yours (focus, drag_group)"],
    placingDoor: ["local", "a gesture in progress: manual Doorman doorway placement"],
    dragDoor: ["local", "a gesture in progress: local door drag preview (doorman-doors.md Amendment #2)"],
    erasingDoors: ["local", "a gesture in progress: doorways being scrubbed by Erase"],
    dragObjHealth: ["local", "a gesture in progress: local objective health vertical scrub preview (objective-health-edit.md §3.2)"],
    openComment: ["wired", "focus"],
    allOpen: ["personal", "the Comments toggle, per board on this device"],
    objSelection: ["local", "your selection: presence shows it as yours (picked)"],
    spaceHeld: ["local", "a key held"],
    waveDrag: ["local", "a gesture in progress"],
    heroPick: ["local", "a dialog"],
    phone: ["local", "the layout"],
    landscape: ["local", "the layout: the orientation, which picks the docked panel"],
    phoneEdit: ["personal", "your editing tools and gestures"],
    phoneSheet: ["personal", "the phone's open sheet (Events, Map layers, Notes, More): layout"],
    lastBuild: ["personal", "the build the landscape dock's Build tab reopens: layout, like phoneSheet"],
    noteDraft: ["local", "text being typed"],
    sceneDrawer: ["local", "the phone's drawer"],
    mapPx: ["local", "the layout"],
  },
  "board/Layers.tsx": {
    drawing: ["local", "a gesture in progress: freehand ink stroke"],
    arrowing: ["local", "a gesture in progress: arrow drag"],
    erasing: ["local", "a gesture in progress: erase scrub preview"],
    dragCallout: ["local", "a gesture in progress: callout drag preview"],
    editing: ["local", "text being typed: callout editor"],
    laser: ["wired", "presence: your active laser trail while held"],
    box: ["local", "a gesture in progress: marquee selection box"],
    pings: ["local", "transient map ping animations from peers"],
    movingArrow: ["local", "a gesture in progress: arrow endpoint drag"],
    movingStroke: ["local", "a gesture in progress: stroke drag preview"],
    menu: ["local", "a placed item's context menu"],
    doorMenu: ["local", "a doorway's context menu"],
    objMenu: ["local", "an objective's context menu"],
    mapMenu: ["local", "empty-map context menu"],
    laserNow: ["local", "animation clock for laser trail fade"],
    b: ["local", "per-segment laser geometry endpoint"],
    clip: ["local", "per-segment laser joint clip path"],
  },
  "board/Tokens.tsx": {
    drag: ["local", "a gesture in progress: hero token drag"],
    hovered: ["local", "the hero token under your pointer for local edit/key affordance"],
    timing: ["local", "text being typed: respawn countdown editor"],
    armed: ["local", "a gesture in progress: touch long-press state"],
    el: ["local", "an element"],
    echo: ["local", "transient last-seen ghost fade after hero reappears"],
  },
  "board/TopBar.tsx": {
    renaming: ["local", "text being typed: hero slot rename"],
  },
  "board/TopBarParts.tsx": {
    unit: ["local", "the layout: ResizeObserver scale unit"],
    preview: ["local", "a gesture in progress: ult ring drag preview"],
    menu: ["local", "a hero's context menu"],
  },
  // A session's own (sessions.md §6): the open tab is the registry's `session.tab`, held in the
  // session's store (session/follow.ts); the rest is listed here.
  "session/follow.ts": {
    seat: ["wired", "following: whom this page follows from tab to tab, by seat"],
    was: ["wired", "following: that person as last seen in the session's room, shown while they're looked for"],
    noAccess: ["local", "a follower's side of session.tab: the presenter's tab can't be opened here"],
  },
  "session/SessionView.tsx": {
    grantFallback: ["local", "temporary switch to the tab's session grant while following a session-only presenter on a view-only tab (TD-109)"],
    openable: ["local", "which tabs this page may open, as it learned (a follow asks before it moves)"],
    me: ["local", "name and colour: presence says who you are"],
    unsent: ["local", "the tabs this browser tab left with changes not sent"],
    adding: ["local", "a dialog"],
    sharing: ["local", "a dialog"],
    menu: ["local", "a tab's menu"],
    renaming: ["local", "a tab's name being typed"],
    dragging: ["local", "a gesture in progress"],
    games: ["personal", "the phone's Games sheet being open (sessions.md §8): layout, like the board's phoneSheet"],
    overflow: ["local", "the layout: whether the strip's tabs fit, for All games"],
    allGames: ["local", "a menu: All games"],
  },
  "session/state.ts": {
    records: ["local", "data"],
    connection: ["local", "data"],
    role: ["local", "data"],
    undoable: ["local", "data"],
    problems: ["local", "messages"],
    current: ["local", "data"],
    peers: ["local", "the session's room: who is in it, and on which tab (tab, seat, following)"],
    myPeer: ["local", "this connection's id in the session's room"],
  },
};

/** `<details>` elements (their open state lives in the DOM), by file and class. */
export const DISCLOSURES: Record<string, Entries> = {
  "player/DeathRecap.tsx": { "death-recap": ["registry", "recap.skull and recap.event: open is a prop from the host"] },
  "player/BuildOrder.tsx": { "tb-effects tb-order": ["registry", "builds.popover (the inspected build's): open is a prop from the host"] },
  "player/ActiveEffects.tsx": { "tb-effects": ["registry", "builds.popover (the inspected build's): open is a prop from the host"] },
  "player/ReplayHelp.tsx": { "replay-help": ["local", "help"] },
  "player/Player.tsx": { "pl-source": ["local", "the replay source"] },
  "player/MapControls.tsx": { "map-layers": ["personal", "the Map layers popover being open: layout (operator 2026-11-11)"] },
};

/** The files the guard reads: Player, the board's core view/chrome modules, the map's hover, and
 * the session's view and follow. A new file under player/ is covered without a change here. */
export const SCANNED = {
  dirs: ["player"],
  files: [
    "board/Board.tsx",
    "board/Layers.tsx",
    "board/PhoneBuildSheet.tsx",
    "board/Tokens.tsx",
    "board/TopBar.tsx",
    "board/TopBarParts.tsx",
    "map/HoverLabel.tsx",
    "session/SessionView.tsx",
    "session/follow.ts",
    "session/state.ts",
  ],
};
