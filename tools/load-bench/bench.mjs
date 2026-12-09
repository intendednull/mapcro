#!/usr/bin/env node
// Lean realistic load harness for mapcro scaling step 0.
// Simulates many rooms with editors + followers over WebSocket: steady edits,
// presence + follow mode, scene switches, and replay timeline fetches.

import { randomBytes } from "node:crypto";
import { appendFileSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { gzipSync } from "node:zlib";
import WebSocket from "ws";

const args = process.argv.slice(2);
const flag = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : d; };
const num = (k, d) => Number(flag(k, d));

const BASE = (flag("url", "") || "").replace(/\/+$/, "");
if (!BASE || args.includes("--help") || args.includes("-h")) {
  console.error(
    "Usage: node bench.mjs --url <http(s)://host> [--levels 32,64,128,256] [--hold 30]\n" +
    "  [--editors 2] [--followers 2] [--edit-every 3] [--presence-hz 2] [--scene-switch-every 15]\n" +
    "  [--timeline-boards 10] [--timeline-every 8] [--concurrency 16] [--metrics-url URL]\n" +
    "  [--out results.jsonl] [--stop-p95 1000] [--stop-err 0.25]"
  );
  process.exit(BASE ? 0 : 2);
}

const ORIGIN = new URL(BASE).origin;
if (new URL(BASE).hostname.toLowerCase() === "mapcro.dmgdeadlock.com") {
  console.error("REFUSED: never run load tests against production (mapcro.dmgdeadlock.com).");
  process.exit(2);
}
const WS_URL = BASE.replace(/^http/, "ws") + "/ws";
const LEVELS = flag("levels", "32,64,128,256").split(",").map(Number).filter((n) => n > 0);
const HOLD_S = num("hold", 30);
const EDITORS = num("editors", 2);
const FOLLOWERS = num("followers", 2);
const EDIT_EVERY_MS = num("edit-every", 3) * 1000;
const PRES_EVERY_MS = num("presence-hz", 2) > 0 ? 1000 / num("presence-hz", 2) : 0;
const SWITCH_EVERY_MS = num("scene-switch-every", 15) * 1000;
const TL_BOARDS = num("timeline-boards", 10);
const TL_EVERY_MS = num("timeline-every", 8) * 1000;
const CONCURRENCY = num("concurrency", 16);
const METRICS_URL = flag("metrics-url", "");
const OUT_FILE = flag("out", "");
const STOP_P95 = num("stop-p95", 1000);
const STOP_ERR = num("stop-err", 0.25);

const hex128 = () => randomBytes(16).toString("hex");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const randInt = (lo, hi) => lo + Math.floor(Math.random() * (hi - lo + 1));
const bump = (obj, k) => { obj[k] = (obj[k] || 0) + 1; };

function quantile(arr, q) {
  if (!arr.length) return null;
  const s = arr.slice().sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor(q * (s.length - 1)))] * 10) / 10;
}

// Synthetic valid format-11 replay timeline (~250 KB JSON, ~20 KB gzipped).
function makeTimelineGz(matchId) {
  const duration_s = 1200, n = duration_s + 1, players = [];
  for (const team of ["amber", "sapphire"]) {
    for (let slot = 0; slot < 6; slot++) {
      const base = (team === "amber" ? -5000 : 5000) + slot * 400;
      const x = new Array(n), y = new Array(n), health = new Array(n), ult = new Array(n);
      for (let t = 0; t < n; t++) {
        x[t] = base + ((t * 37 + slot * 113) % 2400) - 1200;
        y[t] = -base + ((t * 53 + slot * 71) % 2400) - 1200;
        health[t] = 50 + ((t + slot * 7) % 51);
        ult[t] = t < 120 ? null : (t + slot * 13) % 101;
      }
      players.push({ team, slot, hero_id: slot + 1, name: null, x, y, health, deaths: [], souls: [[0, 0], [600, 12000], [1200, 28000]], ult });
    }
  }
  return gzipSync(Buffer.from(JSON.stringify({
    match_id: matchId, start_time: 1765000000, duration_s, source: "client", tier: "replay",
    build: 6899, players, objectives: [], mid_boss: [], reanchored: 0,
    rifts: [], powerups: [], zips: [], camps: [], events: [], objective_health: [], format: 11,
  })));
}

const api = (path, opts = {}) => fetch(BASE + path, { ...opts, headers: { Origin: ORIGIN, ...(opts.headers || {}) } });

const freshStats = () => ({
  editRtt: [], fanout: [], tlMs: [], editsSent: 0, editsAcked: 0, editsRejected: {},
  presSent: 0, presRecv: 0, tlOk: 0, tl304: 0, tlErr: 0,
  httpErr: {}, wsOpenOk: 0, wsOpenErr: {}, wsCloses: {},
});
let stats = freshStats();

function makePresence(peer, room, withLaser = false) {
  const cx = randInt(-9000, 9000), cy = randInt(-9000, 9000);
  return {
    t: "presence",
    state: {
      name: peer.label, color: peer.idx % 16, scene: room.scenes[room.activeSceneIdx] || null,
      floor: "surface", view: { center: { x: cx >> 1, y: cy >> 1 }, zoom: 1000, side: "Amber" },
      cursor: { x: cx, y: cy },
      laser: withLaser ? Array.from({ length: 6 }, (_, i) => ({ x: cx + i * 80, y: cy - i * 60 })) : [],
      drag: null, drag_group: [], picked: [], focus: null,
      following: peer.isFollower ? room.presenterPeerId : null, seat: peer.seat,
    },
  };
}

function openPeer(room, token, idx, isEditor) {
  return new Promise((resolve) => {
    const ws = new WebSocket(WS_URL, { headers: { Origin: ORIGIN }, handshakeTimeout: 15000 });
    const peer = {
      idx, isEditor, isFollower: !isEditor, label: isEditor ? `ed${idx}` : `fw${idx}`,
      client: hex128(), secret: hex128(), seat: randInt(1, 9_000_000_000),
      peerId: null, cseq: 0, pending: new Map(), ws, open: false, closedReason: null,
      nextEditAt: performance.now() + Math.random() * EDIT_EVERY_MS,
      nextPresAt: performance.now() + Math.random() * Math.max(PRES_EVERY_MS, 500),
    };
    let settled = false;
    const done = (ok) => { if (!settled) { settled = true; resolve(ok ? peer : null); } };
    const timer = setTimeout(() => { bump(stats.wsOpenErr, "timeout"); ws.terminate(); done(false); }, 15000);

    ws.on("open", () => ws.send(JSON.stringify({ t: "auth", board: room.id, token, known_seq: null })));
    ws.on("message", (buf) => {
      let msg;
      try { msg = JSON.parse(buf.toString()); } catch { return; }
      if (msg.t === "ready") {
        clearTimeout(timer);
        peer.peerId = msg.peer;
        peer.open = true;
        if (isEditor && idx === 0) room.presenterPeerId = msg.peer;
        if (msg.base?.doc && room.scenes.length === 0) {
          for (const [id, entry] of msg.base.doc) {
            if (entry.deleted) continue;
            if (entry.record.Scene) room.scenes.push(id);
            else if (entry.record.RosterSlot) room.slots.push([id, entry.record.RosterSlot]);
            else if (entry.record.PlayerState) {
              const s = entry.record.PlayerState.scene;
              (room.playersByScene.get(s) || room.playersByScene.set(s, []).get(s)).push(id);
            }
          }
        }
        ws.send(JSON.stringify({
          t: "msg",
          msg: { Hello: { client: peer.client, secret: peer.secret, last_seq: msg.base?.seq ?? 0, pending_from: 0 } },
        }));
        stats.wsOpenOk++;
        done(true);
      } else if (msg.t === "msg") {
        const inner = msg.msg;
        if (inner.Entry) {
          const { client, cseq } = inner.Entry.tx, now = performance.now();
          if (client === peer.client) {
            const sent = peer.pending.get(cseq);
            if (sent !== undefined) { peer.pending.delete(cseq); stats.editsAcked++; stats.editRtt.push(now - sent); }
          } else if (peer.isFollower) {
            const sent = room.sentTimes.get(`${client}:${cseq}`);
            if (sent !== undefined) stats.fanout.push(now - sent);
          }
        } else if (inner.Rejected) {
          peer.pending.delete(inner.Rejected.cseq);
          const r = typeof inner.Rejected.reason === "string" ? inner.Rejected.reason : JSON.stringify(inner.Rejected.reason);
          bump(stats.editsRejected, r);
        }
      } else if (msg.t === "presence") {
        stats.presRecv++;
        if (peer.isFollower && room.presenterPeerId !== null) {
          for (const p of msg.peers || []) {
            if (p.peer === room.presenterPeerId && p.state?.scene) {
              const si = room.scenes.indexOf(p.state.scene);
              if (si >= 0) room.followerSceneIdx = si;
            }
          }
        }
      } else if (msg.t === "closed") {
        peer.closedReason = msg.reason || "closed";
        bump(stats.wsCloses, peer.closedReason);
        if (!settled) { clearTimeout(timer); bump(stats.wsOpenErr, `closed:${peer.closedReason}`); done(false); }
      }
    });
    ws.on("unexpected-response", (_req, res) => { clearTimeout(timer); bump(stats.wsOpenErr, `http_${res.statusCode}`); done(false); });
    ws.on("error", (err) => { if (!settled) { clearTimeout(timer); bump(stats.wsOpenErr, err.code || "err"); done(false); } });
    ws.on("close", () => {
      if (peer.open) { peer.open = false; if (!peer.closedReason) bump(stats.wsCloses, "gone"); }
      if (!settled) { clearTimeout(timer); done(false); }
    });
  });
}

function submitTx(room, peer, ops, track = true) {
  if (!peer.open || peer.ws.readyState !== WebSocket.OPEN) return;
  const cseq = peer.cseq++, now = performance.now();
  if (track) {
    peer.pending.set(cseq, now);
    room.sentTimes.set(`${peer.client}:${cseq}`, now);
    if (room.sentTimes.size > 64) room.sentTimes.delete(room.sentTimes.keys().next().value);
    stats.editsSent++;
  }
  peer.ws.send(JSON.stringify({ t: "msg", msg: { Submit: { client: peer.client, cseq, kind: "Edit", ops } } }));
}

async function createRoom(roomIdx, tlGz) {
  let res;
  try {
    res = await api("/api/boards", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: `bench-${roomIdx}` }) });
  } catch (e) { bump(stats.httpErr, `create_${e.code || "net"}`); return null; }
  if (!res.ok) { bump(stats.httpErr, `create_${res.status}`); return null; }
  const { board: id, owner_token } = await res.json();
  let editToken = owner_token, viewToken = owner_token;
  if (EDITORS > 1) {
    const r = await api(`/api/boards/${id}/links`, { method: "POST", headers: { authorization: `Bearer ${owner_token}`, "content-type": "application/json" }, body: '{"role":"edit","label":"ed"}' }).catch(() => null);
    if (r?.ok) editToken = (await r.json()).token; else bump(stats.httpErr, `mint_edit_${r?.status || "net"}`);
  }
  if (FOLLOWERS > 0) {
    const r = await api(`/api/boards/${id}/links`, { method: "POST", headers: { authorization: `Bearer ${owner_token}`, "content-type": "application/json" }, body: '{"role":"view","label":"vw"}' }).catch(() => null);
    if (r?.ok) viewToken = (await r.json()).token; else bump(stats.httpErr, `mint_view_${r?.status || "net"}`);
  }

  const room = {
    idx: roomIdx, id, ownerToken: owner_token, viewToken, scenes: [], slots: [],
    playersByScene: new Map(), strokes: [], peers: [], presenterPeerId: null,
    activeSceneIdx: 0, followerSceneIdx: 0, sentTimes: new Map(),
    nextSwitchAt: performance.now() + Math.random() * SWITCH_EVERY_MS,
    timelineMatchId: null, timelineValidator: null, timelineCycle: 0,
    nextTimelineAt: performance.now() + Math.random() * TL_EVERY_MS,
  };
  const ed0 = await openPeer(room, owner_token, 0, true);
  if (!ed0) return null;
  room.peers.push(ed0);

  // Seed 2 extra scenes (12 PlayerStates each) + 8 strokes for realistic board weight.
  for (let s = 1; s <= 2; s++) {
    const sid = hex128(), pIds = [];
    const ops = [{ Create: { id: sid, record: { Scene: { name: `Scene ${s + 1}`, order: `m${s}`, clock: s * 300 } } } }];
    for (const [slotId, slot] of room.slots) {
      const pid = hex128(); pIds.push(pid);
      ops.push({ Create: { id: pid, record: { PlayerState: {
        scene: sid, slot: slotId, pos: { x: -4000 + slot.slot * 1000, y: slot.team === "Amber" ? -7000 : 7000 },
        alive: true, placed: true, souls: null, ult_cooldown: null, visible: true,
      } } } });
    }
    room.scenes.push(sid); room.playersByScene.set(sid, pIds);
    submitTx(room, ed0, ops, false);
  }
  const initOps = [];
  for (let k = 0; k < 8; k++) {
    const sid = hex128(); room.strokes.push(sid);
    const pts = Array.from({ length: 12 }, (_, j) => ({ x: -4000 + k * 700 + j * 90, y: -3000 + j * 110 }));
    initOps.push({ Create: { id: sid, record: { Stroke: { scene: room.scenes[0], points: pts, color: k % 16, width: 30 } } } });
  }
  submitTx(room, ed0, initOps, false);

  const joins = [];
  for (let i = 1; i < EDITORS; i++) joins.push(openPeer(room, editToken, i, true));
  for (let i = 0; i < FOLLOWERS; i++) joins.push(openPeer(room, viewToken, EDITORS + i, false));
  for (const p of await Promise.all(joins)) if (p) room.peers.push(p);

  if (tlGz && roomIdx < TL_BOARDS) {
    const matchId = 900000001 + roomIdx;
    const up = await api(`/api/boards/${id}/replays/${matchId}/timeline`, {
      method: "POST", headers: { authorization: `Bearer ${owner_token}`, "content-type": "application/json", "content-encoding": "gzip" }, body: tlGz,
    }).catch(() => null);
    if (up?.ok) {
      room.timelineMatchId = matchId;
      await api(`/api/boards/${id}/matches/${matchId}`, { method: "PUT", headers: { authorization: `Bearer ${owner_token}` } }).catch(() => {});
    } else bump(stats.httpErr, `tl_upload_${up?.status || "net"}`);
  }
  return room;
}

function buildEdit(room) {
  const scene = room.scenes[room.activeSceneIdx] || room.scenes[0];
  const players = room.playersByScene.get(scene) || [];
  const r = Math.random();
  if (r < 0.65 && players.length) {
    const pid = players[randInt(0, players.length - 1)];
    return [{ Set: { id: pid, value: { PlayerPos: { x: randInt(-12000, 12000), y: randInt(-12000, 12000) } } } }];
  }
  if (r < 0.85) {
    if (room.strokes.length > 24 && Math.random() < 0.5) return [{ Delete: { id: room.strokes.shift() } }];
    const sid = hex128(); room.strokes.push(sid);
    const x0 = randInt(-9000, 9000), y0 = randInt(-9000, 9000);
    return [{ Create: { id: sid, record: { Stroke: { scene, points: Array.from({ length: 10 }, (_, j) => ({ x: x0 + j * 120, y: y0 + j * 80 })), color: randInt(0, 15), width: 35 } } } }];
  }
  return [{ Set: { id: scene, value: { SceneClock: randInt(0, 3600) } } }];
}

async function fetchTimeline(room) {
  const t0 = performance.now();
  const headers = { authorization: `Bearer ${room.viewToken}`, "accept-encoding": "gzip" };
  if (room.timelineValidator && room.timelineCycle++ % 2 === 1) headers["x-mapcro-held"] = room.timelineValidator;
  try {
    const res = await api(`/api/boards/${room.id}/matches/${room.timelineMatchId}`, { headers });
    const dt = performance.now() - t0;
    if (res.status === 200) {
      await res.arrayBuffer();
      const v = res.headers.get("x-mapcro-timeline"); if (v) room.timelineValidator = v;
      stats.tlOk++; stats.tlMs.push(dt);
    } else if (res.status === 304) { stats.tl304++; stats.tlMs.push(dt); }
    else { stats.tlErr++; bump(stats.httpErr, `tl_get_${res.status}`); }
  } catch { stats.tlErr++; }
}

async function scrapeMetrics() {
  if (!METRICS_URL) return null;
  try {
    const txt = await (await fetch(METRICS_URL)).text();
    const g = (re) => { const m = txt.match(re); return m ? Number(m[1]) : null; };
    const hist = (name) => {
      const buckets = [];
      for (const m of txt.matchAll(new RegExp(`^${name}_bucket\\{le="([^"]+)"\\}\\s+([0-9.eE+-]+)$`, "gm"))) {
        buckets.push([m[1] === "+Inf" ? Infinity : Number(m[1]), Number(m[2])]);
      }
      return buckets;
    };
    return {
      rooms_open: g(/^mapcro_rooms_open\s+([0-9.eE+-]+)$/m),
      conns_open: g(/^mapcro_connections_open\s+([0-9.eE+-]+)$/m),
      rss_mb: (() => { const v = g(/^mapcro_unit_memory_bytes\{unit="mapcro"\}\s+([0-9.eE+-]+)$/m); return v != null ? Math.round(v / 104857.6) / 10 : null; })(),
      anon_mb: (() => { const v = g(/^mapcro_unit_memory_anon_bytes\{unit="mapcro"\}\s+([0-9.eE+-]+)$/m); return v != null ? Math.round(v / 104857.6) / 10 : null; })(),
      rss_peak_mb: (() => { const v = g(/^mapcro_server_rss_peak_bytes\s+([0-9.eE+-]+)$/m); return v != null ? Math.round(v / 104857.6) / 10 : null; })(),
      cpu_cores: (() => { const v = g(/^mapcro_unit_cpu_cores\{unit="mapcro"\}\s+([0-9.eE+-]+)$/m); return v != null ? Math.round(v * 1000) / 1000 : null; })(),
      db_mb: (() => { const v = g(/^mapcro_db_bytes\s+([0-9.eE+-]+)$/m); return v != null ? Math.round(v / 104857.6) / 10 : null; })(),
      commitBuckets: hist("mapcro_commit_ms"),
      ackBuckets: hist("mapcro_op_ack_ms"),
    };
  } catch { return null; }
}

function histDeltaP95(before, after) {
  if (!before?.length || !after?.length || before.length !== after.length) return null;
  const delta = after.map(([le, c], i) => [le, Math.max(0, c - before[i][1])]);
  const total = delta[delta.length - 1][1];
  if (!total) return null;
  const target = total * 0.95;
  let prevLe = 0, prevC = 0;
  for (const [le, c] of delta) {
    if (c >= target) {
      if (!Number.isFinite(le)) return prevLe;
      const frac = c > prevC ? (target - prevC) / (c - prevC) : 0;
      return Math.round((prevLe + (le - prevLe) * frac) * 10) / 10;
    }
    prevLe = le; prevC = c;
  }
  return null;
}

const rooms = [], tlCache = new Map();
const getTlGz = (idx) => {
  if (idx >= TL_BOARDS) return null;
  const id = 900000001 + idx;
  if (!tlCache.has(id)) tlCache.set(id, makeTimelineGz(id));
  return tlCache.get(id);
};

let running = true;
const tickTimer = setInterval(() => {
  if (!running) return;
  const now = performance.now();
  for (const room of rooms) {
    if (SWITCH_EVERY_MS > 0 && now >= room.nextSwitchAt && room.scenes.length > 1) {
      room.nextSwitchAt = now + SWITCH_EVERY_MS * (0.7 + Math.random() * 0.6);
      room.activeSceneIdx = (room.activeSceneIdx + 1) % room.scenes.length;
    }
    if (room.timelineMatchId && TL_EVERY_MS > 0 && now >= room.nextTimelineAt) {
      room.nextTimelineAt = now + TL_EVERY_MS * (0.7 + Math.random() * 0.6);
      fetchTimeline(room);
    }
    for (const peer of room.peers) {
      if (!peer.open || peer.ws.readyState !== WebSocket.OPEN) continue;
      if (peer.isEditor && EDIT_EVERY_MS > 0 && now >= peer.nextEditAt) {
        peer.nextEditAt = now + EDIT_EVERY_MS * (0.5 + Math.random());
        submitTx(room, peer, buildEdit(room), true);
      }
      if (PRES_EVERY_MS > 0 && now >= peer.nextPresAt) {
        const iv = peer.isFollower ? 2000 : peer.idx === 0 ? PRES_EVERY_MS : PRES_EVERY_MS * 2;
        peer.nextPresAt = now + iv * (0.8 + Math.random() * 0.4);
        peer.ws.send(JSON.stringify(makePresence(peer, room, peer.idx === 0 && Math.random() < 0.25)));
        stats.presSent++;
      }
    }
  }
}, 50);

async function rampTo(targetRooms) {
  let nextIdx = rooms.length;
  if (targetRooms <= nextIdx) return;
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, targetRooms - nextIdx) }, async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= targetRooms) break;
      const r = await createRoom(idx, getTlGz(idx));
      if (r) rooms.push(r);
    }
  }));
}

if (OUT_FILE) writeFileSync(OUT_FILE, "");
console.log(
  `# mapcro load-bench url=${BASE} levels=${LEVELS.join(",")} hold=${HOLD_S}s ` +
  `peers/room=${EDITORS}ed+${FOLLOWERS}fw edit=${EDIT_EVERY_MS / 1000}s pres=${PRES_EVERY_MS ? (1000 / PRES_EVERY_MS).toFixed(1) : 0}Hz tlBoards=${TL_BOARDS}`
);

for (const target of LEVELS) {
  stats = freshStats();
  const rampStart = performance.now();
  await rampTo(target);
  const rampSec = Math.round((performance.now() - rampStart) / 100) / 10;
  await sleep(2000);
  const rampErrors = { httpErr: stats.httpErr, wsOpenErr: stats.wsOpenErr, wsCloses: stats.wsCloses, rejected: stats.editsRejected };

  const srvBefore = await scrapeMetrics();
  stats = freshStats();
  const holdStartUtc = new Date().toISOString();
  const holdStart = performance.now();
  await sleep(HOLD_S * 1000);
  const elapsed = (performance.now() - holdStart) / 1000;
  const holdEndUtc = new Date().toISOString();
  const srvAfter = await scrapeMetrics();

  const openRooms = rooms.filter((r) => r.peers.some((p) => p.open)).length;
  const openSockets = rooms.reduce((a, r) => a + r.peers.filter((p) => p.open).length, 0);
  const expectedSockets = target * (EDITORS + FOLLOWERS);
  const missingSockets = Math.max(0, expectedSockets - openSockets);
  const totalCloses = Object.values(stats.wsCloses).reduce((a, b) => a + b, 0);
  const totalOpenErr = Object.values(rampErrors.wsOpenErr).reduce((a, b) => a + b, 0);
  const totalHttpErr = Object.values(rampErrors.httpErr).reduce((a, b) => a + b, 0);
  const errRate = Math.max(missingSockets, totalOpenErr + totalCloses + totalHttpErr) / Math.max(1, expectedSockets);
  const ackRate = stats.editsSent ? Math.round((stats.editsAcked / stats.editsSent) * 1000) / 1000 : 1;
  const p50 = quantile(stats.editRtt, 0.5), p95 = quantile(stats.editRtt, 0.95), p99 = quantile(stats.editRtt, 0.99);
  const maxRtt = stats.editRtt.length ? Math.round(Math.max(...stats.editRtt) * 10) / 10 : null;
  const fanP95 = quantile(stats.fanout, 0.95), tlP95 = quantile(stats.tlMs, 0.95);
  const srv = srvAfter ? {
    rooms_open: srvAfter.rooms_open, conns_open: srvAfter.conns_open,
    rss_mb: srvAfter.rss_mb, anon_mb: srvAfter.anon_mb, rss_peak_mb: srvAfter.rss_peak_mb,
    cpu_cores: srvAfter.cpu_cores, db_mb: srvAfter.db_mb,
    commit_p95_ms: histDeltaP95(srvBefore?.commitBuckets, srvAfter.commitBuckets),
    ack_p95_ms: histDeltaP95(srvBefore?.ackBuckets, srvAfter.ackBuckets),
  } : null;

  const row = {
    startUtc: holdStartUtc, endUtc: holdEndUtc, targetRooms: target, openRooms, openSockets, rampSec,
    holdSec: Math.round(elapsed * 10) / 10, editsSent: stats.editsSent, editsAcked: stats.editsAcked,
    ackRate, editsPerSec: Math.round((stats.editsAcked / elapsed) * 10) / 10,
    editP50Ms: p50, editP95Ms: p95, editP99Ms: p99, editMaxMs: maxRtt, fanoutP95Ms: fanP95,
    presPerSec: Math.round((stats.presSent / elapsed) * 10) / 10,
    tlOk: stats.tlOk, tl304: stats.tl304, tlErr: stats.tlErr, tlP95Ms: tlP95,
    errRate: Math.round(errRate * 1000) / 1000, rampErrors, holdCloses: stats.wsCloses,
    editsRejected: stats.editsRejected, server: srv,
  };
  if (OUT_FILE) appendFileSync(OUT_FILE, JSON.stringify(row) + "\n");
  console.log(
    `[${holdStartUtc.slice(11, 19)}..${holdEndUtc.slice(11, 19)}] level=${target} rooms=${openRooms} socks=${openSockets}/${expectedSockets} (ramp ${rampSec}s) | ` +
    `edits=${row.editsPerSec}/s(${Math.round(ackRate * 100)}%) rtt p50=${p50} p95=${p95} p99=${p99} max=${maxRtt}ms fan95=${fanP95}ms | ` +
    `pres=${row.presPerSec}/s tl=${stats.tlOk}/${stats.tl304}e${stats.tlErr}(p95=${tlP95}ms) | ` +
    `err=${(errRate * 100).toFixed(1)}% httpErr=${JSON.stringify(rampErrors.httpErr)} openErr=${JSON.stringify(rampErrors.wsOpenErr)} closes=${JSON.stringify(stats.wsCloses)} rej=${JSON.stringify(stats.editsRejected)}` +
    (srv ? ` | srv rooms=${srv.rooms_open} conns=${srv.conns_open} rss=${srv.rss_mb}MB anon=${srv.anon_mb}MB cpu=${srv.cpu_cores}c commit95=${srv.commit_p95_ms}ms ack95=${srv.ack_p95_ms}ms` : "")
  );

  if ((p95 !== null && p95 > STOP_P95) || errRate > STOP_ERR || openSockets === 0) {
    console.log(`# stopping ramp early: p95=${p95}ms (limit ${STOP_P95}) errRate=${errRate.toFixed(3)} (limit ${STOP_ERR})`);
    break;
  }
}

running = false;
clearInterval(tickTimer);
for (const r of rooms) for (const p of r.peers) p.ws.close();
await sleep(500);
process.exit(0);
