import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FIT, RECONNECT_MS, REJOIN_MARGIN_MS, REJOIN_MS, clampView, followable, fromViewport, isBetterSeatPeer, locate, pickBySeat, presenters, scenePickOverrides, sideOf, startFollow, toViewport, zoomAt } from "../src/board/follow";
import { MAX_RECONNECT_DELAY_MS, MAX_RECONNECT_WAIT_MS, RECONNECT_JITTER_MAX } from "../src/core/session";
import { MAX_SEAT, newSeat, pageSeat } from "../src/core/seat";
import type { PeerPresence } from "../src/gen/PeerPresence";
import type { Presence } from "../src/gen/Presence";

const st = (following: number | null = null): Presence => ({
  name: "x", color: 0, scene: null, floor: "surface", view: null, cursor: null, laser: [], drag: null, drag_group: [], focus: null, following,
});
const peer = (id: number, role: PeerPresence["role"], following: number | null = null): PeerPresence => ({ peer: id, role, state: st(following) });

const seated = (id: number, seat: number | undefined, role: PeerPresence["role"] = "edit", session_role?: PeerPresence["role"]): PeerPresence => ({
  peer: id,
  role,
  ...(session_role !== undefined ? { session_role } : {}),
  state: seat === undefined ? st() : { ...st(), seat },
});

describe("re-finding a presenter (spec §8: a seat survives a reconnect)", () => {
  const J = { n: 1, at: 1000 };
  const later = { n: 2, at: 5000 };
  it("on the same join, the peer itself", () => {
    expect(locate({ peer: 3, seat: 77, joins: 1 }, [seated(3, 77)], 9, J, 1000)).toEqual({ kind: "here", peer: seated(3, 77) });
    // An older presenter, without a seat: by peer, as before.
    expect(locate({ peer: 3, joins: 1 }, [seated(3, undefined)], 9, J, 1000)).toEqual({ kind: "here", peer: seated(3, undefined) });
  });
  it("after this page's own reconnect, by seat only: old peer ids name someone else now", () => {
    // The server restarted: ids start again, and 3 is now another person.
    const peers = [seated(3, 12), seated(5, 77)];
    expect(locate({ peer: 3, seat: 77, joins: 1 }, peers, 9, later, 5000)).toEqual({ kind: "here", peer: seated(5, 77) });
    // Without a seat there is no telling: the follow ends, as it did.
    expect(locate({ peer: 3, joins: 1 }, peers, 9, later, 5000)).toEqual({ kind: "gone" });
  });
  it("on the same join, a peer id with another seat is someone else", () => {
    expect(locate({ peer: 3, seat: 77, joins: 1 }, [seated(3, 12), seated(4, 77)], 9, J, 1000)).toEqual({ kind: "here", peer: seated(4, 77) });
  });
  it("the newest editor with the seat, never me or a viewer", () => {
    const peers = [seated(4, 77), seated(8, 77), seated(9, 77), seated(10, 77, "view")];
    expect(locate({ peer: 1, seat: 77, joins: 1 }, peers, 9, J, 1000)).toEqual({ kind: "here", peer: seated(8, 77) });
  });
  it("away after this page's reconnect: waits REJOIN_MS from the join, then gone", () => {
    const t = { peer: 3, seat: 77, joins: 1 };
    expect(locate(t, [], 9, later, 5000)).toEqual({ kind: "wait", until: 5000 + REJOIN_MS });
    expect(locate(t, [], 9, later, 5000 + REJOIN_MS - 1)).toEqual({ kind: "wait", until: 5000 + REJOIN_MS });
    expect(locate(t, [], 9, later, 5000 + REJOIN_MS)).toEqual({ kind: "gone" });
  });
  it("the presenter alone gone: waits RECONNECT_MS from when it was missed, then gone", () => {
    expect(locate({ peer: 3, seat: 77, joins: 1 }, [], 9, J, 2000)).toEqual({ kind: "wait", until: 2000 + RECONNECT_MS });
    const t = { peer: 3, seat: 77, joins: 1, lostAt: 2000 };
    expect(locate(t, [], 9, J, 2000 + RECONNECT_MS - 1)).toEqual({ kind: "wait", until: 2000 + RECONNECT_MS });
    expect(locate(t, [], 9, J, 2000 + RECONNECT_MS)).toEqual({ kind: "gone" });
    // An older presenter, without a seat, can't be found again: gone at once, as before.
    expect(locate({ peer: 3, joins: 1 }, [], 9, J, 2000)).toEqual({ kind: "gone" });
  });
  it("on the same join, a peer without a seat is still the one followed (an older client)", () => {
    // The follow knows a seat (from a newer page of theirs, say); the id's presence has none.
    expect(locate({ peer: 3, seat: 77, joins: 1 }, [seated(3, undefined), seated(5, 12)], 9, J, 1000)).toEqual({ kind: "here", peer: seated(3, undefined) });
    // But not on another join: that id is anyone's now.
    expect(locate({ peer: 3, seat: 77, joins: 1 }, [seated(3, undefined)], 9, later, 5000)).toEqual({ kind: "wait", until: 5000 + REJOIN_MS });
  });
  it("Follow again keeps its seat: the id it carries may be someone else's now", () => {
    // Followed P (peer 3, seat 77); the server restarted; Q came back as peer 3.
    const q = seated(3, 12);
    const again = startFollow(3, 77, [q], 2);
    expect(again.target).toEqual({ peer: 3, seat: 77, joins: 2 });
    expect(again.seen).toBeUndefined(); // not Q
    // So the follow looks for seat 77, and finds P on its new id, never Q.
    expect(locate(again.target, [q, seated(6, 77)], 9, { n: 2, at: 0 }, 10)).toEqual({ kind: "here", peer: seated(6, 77) });
    expect(locate(again.target, [q], 9, { n: 2, at: 0 }, 10)).toEqual({ kind: "wait", until: 10 + RECONNECT_MS });
    // A click on someone in the list: their seat, and them.
    expect(startFollow(3, undefined, [q], 2)).toEqual({ target: { peer: 3, seat: 12, joins: 2 }, seen: q });
    // The same person still there, or one without a seat (an older client): them.
    expect(startFollow(3, 77, [seated(3, 77)], 2).seen).toEqual(seated(3, 77));
    expect(startFollow(3, 77, [seated(3, undefined)], 2).seen).toEqual(seated(3, undefined));
    expect(startFollow(4, 77, [q], 2)).toEqual({ target: { peer: 4, seat: 77, joins: 2 }, seen: undefined });
    // Follow again after a restart (wasJoin 1 !== current join 2): never mistakes a reused peer id
    // (even without a seat) for the presenter, keeps wasJoin so `locate` waits the rest of REJOIN_MS
    // and at least RECONNECT_MS from the click, and locks immediately onto the presenter's new peer id if already back.
    const postRestart = startFollow(3, 77, [seated(3, undefined)], 2, 1, 9, 5010);
    expect(postRestart).toEqual({ target: { peer: 3, seat: 77, joins: 1, lostAt: 5010 }, seen: undefined });
    expect(locate(postRestart.target, [seated(3, undefined)], 9, { n: 2, at: 5000 }, 5010)).toEqual({ kind: "wait", until: 5000 + REJOIN_MS });
    // Late inside the 20 s rejoin window (only 3 s left): still waits a full RECONNECT_MS (5 s) from the click.
    const lateClick = 5000 + REJOIN_MS - 3000;
    const late = startFollow(3, 77, [], 2, 1, 9, lateClick);
    expect(locate(late.target, [], 9, { n: 2, at: 5000 }, lateClick)).toEqual({ kind: "wait", until: lateClick + RECONNECT_MS });
    expect(locate(late.target, [], 9, { n: 2, at: 5000 }, lateClick + RECONNECT_MS - 1)).toEqual({ kind: "wait", until: lateClick + RECONNECT_MS });
    expect(locate(late.target, [], 9, { n: 2, at: 5000 }, lateClick + RECONNECT_MS)).toEqual({ kind: "gone" });
    // After the 20 s rejoin window has already elapsed: still gets a full RECONNECT_MS wait from the click.
    const afterWindow = 5000 + REJOIN_MS + 1000;
    const past = startFollow(3, 77, [], 2, 1, 9, afterWindow);
    expect(locate(past.target, [], 9, { n: 2, at: 5000 }, afterWindow)).toEqual({ kind: "wait", until: afterWindow + RECONNECT_MS });
    expect(startFollow(3, 77, [q, seated(6, 77)], 2, 1, 9, 5010)).toEqual({ target: { peer: 6, seat: 77, joins: 2 }, seen: seated(6, 77) });
  });
  it("a seat is random, a JavaScript integer, and one per page", () => {
    const seats = new Set(Array.from({ length: 1000 }, newSeat));
    expect(seats.size).toBe(1000);
    for (const s of seats) expect(Number.isSafeInteger(s) && s >= 1 && s <= MAX_SEAT).toBe(true);
    expect(Math.max(...seats)).toBeGreaterThan(2 ** 52); // the top bits are used
    expect(pageSeat()).toBe(pageSeat());
  });
  it("REJOIN_MS derives from BoardSession's reconnect backoff cap and jitter (TD-36)", () => {
    expect(MAX_RECONNECT_WAIT_MS).toBe(Math.ceil(MAX_RECONNECT_DELAY_MS * RECONNECT_JITTER_MAX));
    expect(REJOIN_MS).toBe(MAX_RECONNECT_WAIT_MS + REJOIN_MARGIN_MS);
    expect(REJOIN_MS).toBeGreaterThan(MAX_RECONNECT_WAIT_MS);
  });
  it("half-open presenter: switches immediately to a newer followable peer with the same seat on the same join (TD-36)", () => {
    const stale = seated(3, 77);
    const fresh = seated(5, 77);
    const viewer = seated(8, 77, "view");
    // While stale half-open peer 3 is still present awaiting presence timeout, peer 5 joins: switch immediately.
    expect(locate({ peer: 3, seat: 77, joins: 1 }, [stale, fresh, viewer], 9, J, 1000)).toEqual({ kind: "here", peer: fresh });
    // Never switches to an older peer or to a non-followable viewer or to self.
    expect(locate({ peer: 5, seat: 77, joins: 1 }, [stale, fresh, viewer, seated(9, 77)], 9, J, 1000)).toEqual({ kind: "here", peer: fresh });
    // Starting a follow (or "Follow again") on the same join with a stale peer id picks the newer peer immediately.
    expect(startFollow(3, 77, [stale, fresh], 1, 1, 9)).toEqual({ target: { peer: 5, seat: 77, joins: 1 }, seen: fresh });
    // Post-"Presenter left" Follow again with FAR_PEER (-1) and seat locks on if back, or waits RECONNECT_MS if away.
    expect(startFollow(-1, 77, [fresh], 1, 1, 9, 2000)).toEqual({ target: { peer: 5, seat: 77, joins: 1 }, seen: fresh });
    const waiting = startFollow(-1, 77, [], 1, 1, 9, 2000);
    expect(waiting).toEqual({ target: { peer: -1, seat: 77, joins: 1 }, seen: undefined });
    expect(locate(waiting.target, [], 9, J, 2000)).toEqual({ kind: "wait", until: 2000 + RECONNECT_MS });
  });
  it("session-stamped peers beat unstamped board-only peers sharing a seat (TD-110)", () => {
    const coach = seated(3, 77, "edit", "owner");
    const coachViewTab = seated(3, 77, "view", "owner");
    const coachReconnected = seated(8, 77, "edit", "owner");
    const spoofer = seated(12, 77, "edit"); // board-only editor not in the session, higher peer id
    expect(isBetterSeatPeer(coach, spoofer)).toBe(true);
    expect(isBetterSeatPeer(spoofer, coach)).toBe(false);
    expect(isBetterSeatPeer(coachReconnected, coach)).toBe(true);
    // An outside board editor joining later with the same seat cannot hijack a session follower.
    expect(locate({ peer: 3, seat: 77, joins: 1 }, [coach, spoofer], 9, J, 1000)).toEqual({ kind: "here", peer: coach });
    expect(locate({ peer: 3, seat: 77, joins: 1 }, [coachViewTab, spoofer], 9, J, 1000)).toEqual({ kind: "here", peer: coachViewTab });
    // Even if the follower temporarily matched an unstamped peer, the session-stamped peer takes over immediately.
    expect(locate({ peer: 12, seat: 77, joins: 1 }, [spoofer, coach], 9, J, 1000)).toEqual({ kind: "here", peer: coach });
    // A newer session-stamped peer supersedes an older half-open session-stamped peer, still ignoring the spoofer.
    expect(locate({ peer: 3, seat: 77, joins: 1 }, [coach, coachReconnected, spoofer], 9, J, 1000)).toEqual({ kind: "here", peer: coachReconnected });
    // Starting a follow by seat (same join or across reconnect) prefers the session-stamped peer.
    expect(startFollow(-1, 77, [spoofer, coach], 1, 1, 9)).toEqual({ target: { peer: 3, seat: 77, joins: 1 }, seen: coach });
    expect(startFollow(3, 77, [spoofer, coach], 2, 1, 9, 5000)).toEqual({ target: { peer: 3, seat: 77, joins: 2 }, seen: coach });
    expect(pickBySeat([spoofer, coachViewTab], 77, 9)).toEqual(coachViewTab);
    // Non-session boards (no session_role on anyone) still pick the newest followable peer.
    expect(pickBySeat([seated(3, 77), spoofer], 77, 9)).toEqual(spoofer);
  });
  it("scenePickOverrides treats clicking the already-selected background scene from Player as an override (TD-36, m1)", () => {
    expect(scenePickOverrides("s1", "s1", false)).toBe(false);
    expect(scenePickOverrides("s2", "s1", false)).toBe(true);
    expect(scenePickOverrides("s1", "s1", true)).toBe(true);
    expect(scenePickOverrides("s2", "s1", true)).toBe(true);
    expect(scenePickOverrides("s1", undefined, false)).toBe(true);
    // Guard that Board.tsx calls stopFollowing unconditionally in startTrackHero (clearing lostSeat
    // even when following() is undefined) and checks scenePickOverrides before leaving Player.
    const boardSrc = readFileSync(new URL("../src/board/Board.tsx", import.meta.url), "utf8");
    const trackFn = /const startTrackHero =[\s\S]*?setTrackedHero\(key\);/.exec(boardSrc)?.[0] ?? "";
    expect(trackFn).toContain('stopFollowing("tracked a hero")');
    expect(trackFn).not.toMatch(/if\s*\(\s*following\(\)\s*!==\s*undefined\s*\)\s*stopFollowing/);
    const pickFn = /const pickScene =[\s\S]*?userFlip\(id,/.exec(boardSrc)?.[0] ?? "";
    expect(pickFn.indexOf("scenePickOverrides")).toBeGreaterThan(-1);
    expect(pickFn.indexOf("scenePickOverrides")).toBeLessThan(pickFn.indexOf('player.setMode("sandbox")'));
  });
});

describe("follow", () => {
  it("nobody follows a viewer", () => {
    expect(followable(peer(1, "edit"))).toBe(true);
    expect(followable(peer(1, "owner"))).toBe(true);
    expect(followable(peer(1, "view"))).toBe(false);
  });
  it("presenters are followed editors, counted", () => {
    const peers = [peer(1, "owner"), peer(2, "edit", 1), peer(3, "view", 1), peer(4, "view", 3), peer(5, "edit")];
    const ps = presenters(peers, 9, 5);
    expect(ps.map((p) => [p.peer.peer, p.followers])).toEqual([[1, 2], [5, 1]]);
  });
  it("a viewport survives the trip through presence, in either viewpoint", () => {
    const v = { x: 200, y: 300, w: 400 };
    const back = fromViewport(toViewport(v, "amber"), "amber");
    for (const k of ["x", "y", "w"] as const) expect(back[k]).toBeCloseTo(v[k], 0);
    // A Sapphire viewer sees the same world area, mirrored.
    const s = fromViewport(toViewport(v, "amber"), "sapphire");
    expect(s.w).toBeCloseTo(400);
    expect(s.x).toBeCloseTo(1000 - 200 - 400, 0);
    expect(fromViewport(null, "amber")).toEqual(FIT);
  });
  it("zooms about the pointer and stays on the map and its notes margin", () => {
    const z = zoomAt({ x: 0, y: 0, w: 1000 }, { x: 250, y: 250 }, 0.5);
    expect(z).toEqual({ w: 500, x: 125, y: 125 });
    // Out past fit to the whole board: the map and a quarter of it all round.
    expect(zoomAt(z, { x: 0, y: 0 }, 10)).toEqual({ w: 1500, x: -250, y: -250 });
    expect(clampView({ x: 900, y: -50, w: 300 })).toEqual({ x: 900, y: -50, w: 300 });
    expect(clampView({ x: 1100, y: -400, w: 300 })).toEqual({ x: 950, y: -250, w: 300 });
    expect(clampView({ x: 0, y: 0, w: 4000 })).toEqual({ x: -250, y: -250, w: 1500 });
  });
  it("carries the presenter's side, and older peers without one are Amber", () => {
    expect(toViewport(FIT, "sapphire").side).toBe("Sapphire");
    expect(toViewport(FIT, "amber").side).toBe("Amber");
    expect(sideOf(toViewport(FIT, "sapphire"))).toBe("sapphire");
    expect(sideOf({ center: { x: 0, y: 0 }, zoom: 1000 } as never)).toBe("amber");
    expect(sideOf(null)).toBeUndefined();
  });
});
