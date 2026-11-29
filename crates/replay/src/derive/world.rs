//! Map-site matching and world-entity tracks: objectives, objective health, rifts, powerups,
//! zipline colours, jungle camps, healing pickups, tough crates, and packed lane troopers.

use super::{HealObs, ObjKind, Obs, Refused, Sample, runs, team_name};
use crate::map::{self, Map};
use crate::timeline::{
    Camp, MAX_GIVE_UP_S, MidBoss, Objective, ObjectiveHealth, Powerup, PowerupSpawn, Rift,
    Troopers, ZipTrack,
};
use std::collections::BTreeMap;

/// How far (world units) a demo entity may be from our site to take its key. Current-map
/// demos land at 0 (exploration §8); the old map's patrons and shrines are ~1280 off.
const SITE_MATCH: f64 = 400.0;
/// A zipline node further than this from its lane (map units) isn't on it. Current-map nodes
/// sit at 0.0 (exploration round 4).
const ZIP_MATCH: f64 = 5.0;
/// How far (world units) a camp timer's origin may be from our camp site. They match at 0.0;
/// some sites are only ~550 apart.
const CAMP_MATCH: f64 = 64.0;
/// How far (world units) a health pickup may come up from our healing site. They come up on the
/// spawner (within a unit); two sites are 68 apart.
pub(super) const HEAL_MATCH: f64 = 32.0;
/// A taken healing pickup is back this long after (the map's `spawn_delay_override`; 180.2 to
/// 180.5 s on 129738985): its respawn when the recording ends first.
pub const HEAL_RESPAWN_S: u32 = 180;
/// How far (world units) a tough crate may be from our crate site (they don't move; the built-in
/// sites are within a unit of the lump's; two tough crates are 248 apart).
pub(super) const CRATE_MATCH: f64 = 32.0;
/// A broken tough crate is back this long after (180.0 s each time on 129738985): its respawn when
/// the recording ends first.
pub const CRATE_RESPAWN_S: u32 = 180;
/// How often the trooper dots are sampled: 1 Hz (the 15-minute match's are ~100 KB of JSON).
pub const TROOPER_EVERY_S: usize = 1;

fn lane_number(key: &str) -> u32 {
    key.split(':')
        .nth(2)
        .and_then(|l| l.strip_prefix("lane"))
        .and_then(|n| n.parse().ok())
        .unwrap_or(0)
}

fn objective_key(m: &Map, kind: ObjKind, pos: [f32; 2]) -> Option<String> {
    if kind == ObjKind::MidBoss {
        m.keys_of("mid_boss").first().map(|k| (*k).to_owned())
    } else {
        m.nearest(
            kind.as_str(),
            f64::from(pos[0]),
            f64::from(pos[1]),
            SITE_MATCH,
        )
        .map(|site| {
            if kind == ObjKind::BaseGuardian {
                site.key
                    .rsplit_once(':')
                    .map_or(site.key.clone(), |(k, _)| k.to_owned())
            } else {
                site.key.clone()
            }
        })
    }
}

/// The map check: the objectives the demo shows alive must sit on our sites.
pub(super) fn check_map(obs: &Obs, m: &Map) -> Result<(), Refused> {
    let n = obs.seconds.len() as u32;
    let mut seen: BTreeMap<(i32, u32), (ObjKind, [f32; 2])> = BTreeMap::new();
    for o in &obs.objectives {
        for (i, &(sec, st)) in o.at.iter().enumerate() {
            if sec >= n {
                break;
            }
            let next = o.at.get(i + 1).map_or(n, |(t, _)| (*t).min(n));
            if sec >= next {
                continue;
            }
            if let Some(st) = st.filter(|s| s.health > 0) {
                seen.entry(o.ent).or_insert((o.kind, st.pos));
                break;
            }
        }
    }
    let on_site = seen
        .values()
        .filter(|(k, p)| {
            m.nearest(k.as_str(), f64::from(p[0]), f64::from(p[1]), SITE_MATCH)
                .is_some()
        })
        .count();
    if seen.len() >= 3 && on_site * 2 < seen.len() {
        return Err(Refused::OldMap);
    }
    Ok(())
}

/// Objectives and mid-boss kills: destroyed on a seen positive-to-zero change that never recovers.
/// A recording reads a zero health now and then (around full packets), and an entity can be
/// recreated under a new serial: a site is down only if nothing on it is seen alive after.
pub(super) fn objectives(obs: &Obs, m: &Map, duration_s: u32) -> (Vec<Objective>, Vec<MidBoss>) {
    let n = obs.seconds.len() as u32;
    struct Life {
        kind: ObjKind,
        pos: [f32; 2],
        positive: bool,
        last_positive: u32,
        destroyed: Option<u32>,
    }
    let mut lives: BTreeMap<(i32, u32), Life> = BTreeMap::new();
    for o in &obs.objectives {
        for (i, &(sec, st)) in o.at.iter().enumerate() {
            if sec >= n {
                break;
            }
            let end = o.at.get(i + 1).map_or(n, |(t, _)| (*t).min(n));
            if sec >= end {
                continue;
            }
            let Some(st) = st else { continue };
            let l = lives.entry(o.ent).or_insert(Life {
                kind: o.kind,
                pos: st.pos,
                positive: false,
                last_positive: 0,
                destroyed: None,
            });
            if st.health > 0 {
                if !l.positive {
                    l.pos = st.pos;
                }
                l.positive = true;
                l.last_positive = end - 1;
                l.destroyed = None;
            } else if l.positive && l.destroyed.is_none() {
                l.destroyed = Some(sec);
            }
        }
    }
    let mut objectives: Vec<Objective> = Vec::new();
    let mut mid_boss = Vec::new();
    // Per site (or base guardian pair): when it was last seen alive, and when each lifetime fell.
    struct SiteFate {
        kind: ObjKind,
        team: String,
        last_alive: u32,
        falls: Vec<Option<u32>>,
    }
    let mut sites: BTreeMap<String, SiteFate> = BTreeMap::new();
    for l in lives.values().filter(|l| l.positive) {
        if l.kind == ObjKind::MidBoss {
            if let Some(d) = l.destroyed {
                mid_boss.push(MidBoss {
                    destroyed_s: d,
                    team_killed: "unknown".into(),
                });
            }
            continue;
        }
        let Some(site) = m.nearest(
            l.kind.as_str(),
            f64::from(l.pos[0]),
            f64::from(l.pos[1]),
            SITE_MATCH,
        ) else {
            continue;
        };
        // Base guardians are one marker per pair: down when every member seen is down.
        let key = if l.kind == ObjKind::BaseGuardian {
            site.key
                .rsplit_once(':')
                .map_or(site.key.clone(), |(k, _)| k.to_owned())
        } else {
            site.key.clone()
        };
        let f = sites.entry(key).or_insert(SiteFate {
            kind: l.kind,
            team: site.team.clone(),
            last_alive: 0,
            falls: Vec::new(),
        });
        f.last_alive = f.last_alive.max(l.last_positive);
        f.falls.push(l.destroyed);
    }
    for (key, f) in sites {
        // Every lifetime fell, and the last fall came after anything was seen alive here.
        let Some(falls) = f.falls.iter().copied().collect::<Option<Vec<u32>>>() else {
            continue;
        };
        let Some(&d) = falls.iter().max() else {
            continue;
        };
        if d <= f.last_alive {
            continue;
        }
        let lane = lane_number(&format!("{key}:"));
        objectives.push(Objective {
            key,
            kind: f.kind.as_str().to_owned(),
            team: f.team,
            lane,
            destroyed_s: d,
        });
    }
    // The game ends on the loser's patron; the parse stops on the winner's tick, before the
    // patron reads 0 (129738985, journal 2026-11-08).
    let loser = matches!(obs.winner, 2 | 3)
        .then(|| (5 - obs.winner) as u8)
        .and_then(team_name);
    if let Some(loser) = loser {
        for site in m
            .sites
            .iter()
            .filter(|s| s.kind == "patron" && s.team == loser)
        {
            if !objectives.iter().any(|o| o.key == site.key) {
                let lane = lane_number(&format!("{}:", site.key));
                objectives.push(Objective {
                    key: site.key.clone(),
                    kind: "patron".into(),
                    team: loser.to_owned(),
                    lane,
                    destroyed_s: duration_s,
                });
            }
        }
    }
    objectives.sort_by(|a, b| (a.destroyed_s, &a.key).cmp(&(b.destroyed_s, &b.key)));
    mid_boss.sort_by_key(|b| b.destroyed_s);
    (objectives, mid_boss)
}

/// Rifts: the spawner's site, or the live cash-in's.
/// The spawner appears when the rift is announced; it spawns when the cash-in opens.
pub(super) fn rifts(obs: &Obs, m: &Map) -> Vec<Rift> {
    let n = obs.seconds.len();
    let mut rifts: Vec<Rift> = Vec::new();
    let mut open: Option<(String, u32, Option<u32>)> = None;
    for (sec, s) in obs.seconds.iter().enumerate() {
        let at = s.rift_spawner.or(s.rift_live_at);
        let key = at
            .and_then(|p| m.nearest("rift", p[0] as f64, p[1] as f64, 2000.0))
            .map(|s| s.key.clone());
        if open.as_ref().map(|o| &o.0) != key.as_ref() {
            if let Some((k, start, live)) = open.take() {
                rifts.push(Rift {
                    key: k,
                    start_s: start,
                    end_s: sec as u32,
                    live_s: live,
                    give_up_s: None,
                    capture: Vec::new(),
                });
            }
            open = key.map(|k| (k, sec as u32, None));
        }
        if let Some(o) = open
            .as_mut()
            .filter(|o| o.2.is_none() && s.rift_live_at.is_some())
        {
            o.2 = Some(sec as u32);
        }
    }
    if let Some((k, start, live)) = open {
        rifts.push(Rift {
            key: k,
            start_s: start,
            end_s: n as u32,
            live_s: live,
            give_up_s: None,
            capture: Vec::new(),
        });
    }
    for r in &mut rifts {
        rift_capture(obs, r);
    }
    rifts
}

/// A rift's give-up deadline and capture progress from the samples taken while its cash-in was
/// open (timers audit, gap 2). The deadline is the last one set in that time (it moves when the
/// cash-in restarts, as 129738985's third and fifth did).
fn rift_capture(obs: &Obs, r: &mut Rift) {
    let Some(live) = r.live_s else { return };
    // From the second before: the cash-in opens part-way into `live_s - 1`.
    let (from, to) = (live.saturating_sub(1).max(r.start_s) * 10, r.end_s * 10);
    let pct = |v: f32| (v.clamp(0.0, 1.0) * 100.0).round() as u32;
    let mut rows: Vec<[u32; 3]> = Vec::new();
    for k in &obs.koth {
        let ds = (f64::from(k.game) * 10.0).round().max(0.0) as u32;
        if ds < from || ds > to {
            continue;
        }
        if let Some(g) = k.give_up.filter(|g| *g >= live as f32) {
            r.give_up_s = Some((g.round() as u32).min(live + MAX_GIVE_UP_S));
        }
        let row = [ds, pct(k.amber), pct(k.sapphire)];
        if rows.last().is_some_and(|l| l[0] >= ds) {
            continue;
        }
        // The middle of a run of equal values says nothing the run's ends don't.
        let n = rows.len();
        if n >= 2 && rows[n - 1][1..] == row[1..] && rows[n - 2][1..] == row[1..] {
            rows[n - 1] = row;
        } else {
            rows.push(row);
        }
    }
    r.capture = rows;
}

/// Powerups per site, held through PVS gaps, refined by tick-exact pickup observations.
pub(super) fn powerups(obs: &Obs, m: &Map, duration_s: u32) -> Vec<Powerup> {
    let n = obs.seconds.len();
    let mut powerups = Vec::new();
    for key in m.keys_of("powerup") {
        let mut available = Vec::with_capacity(n);
        let mut stale = Vec::with_capacity(n);
        let mut last = 0u8;
        for s in &obs.seconds {
            let here = s.powerups.iter().find(|p| {
                m.nearest("powerup", p.pos[0] as f64, p.pos[1] as f64, 600.0)
                    .is_some_and(|q| q.key == key)
            });
            match here {
                Some(p) => {
                    last = u8::from(p.active);
                    stale.push(false);
                }
                None => stale.push(true),
            }
            available.push(last);
        }
        let spawns = powerup_spawns(obs, m, key, duration_s);
        if !spawns.is_empty() {
            // The tick-exact pickups say when it was up; a spawn taken within its second still
            // shows for that second.
            for (sec, a) in available.iter_mut().enumerate() {
                let sec = sec as u32;
                *a =
                    u8::from(spawns.iter().any(|p| {
                        p.t <= sec && sec < p.taken_s.map_or(u32::MAX, |x| x.max(p.t + 1))
                    }));
            }
        }
        powerups.push(Powerup {
            key: key.to_owned(),
            available,
            stale: runs(&stale),
            spawns,
        });
    }
    powerups
}

/// A powerup site's spawns from its pickup's tick-exact changes (exploration round 7): it turning
/// active is a spawn, with the buff it was armed with; turning inactive is the pick-up.
fn powerup_spawns(obs: &Obs, m: &Map, key: &str, duration_s: u32) -> Vec<PowerupSpawn> {
    let mut out: Vec<PowerupSpawn> = Vec::new();
    let mut up = false;
    for b in obs.buffs.iter().filter(|b| {
        m.nearest("powerup", f64::from(b.pos[0]), f64::from(b.pos[1]), 600.0)
            .is_some_and(|q| q.key == key)
    }) {
        let t = (b.game.max(0.0) as u32).min(duration_s);
        if b.active && !up {
            if out.last().is_some_and(|l| l.t >= t) {
                out.pop();
            }
            out.push(PowerupSpawn {
                t,
                buff: b.buff.to_owned(),
                taken_s: None,
            });
        } else if !b.active
            && up
            && let Some(l) = out.last_mut()
        {
            l.taken_s = Some(t);
        }
        up = b.active;
    }
    out
}

/// Each lane's zipline colours (exploration round 4): every node's `t` along our lane, then each
/// second Amber's edge, the furthest Amber node (0 if none), and Sapphire's, the nearest Sapphire
/// node (1000 if none), written where either moves. The colours are always one run per team
/// along a lane; were they ever to cross, both edges meet at their midpoint.
pub(super) fn zips(obs: &Obs, m: &Map) -> Vec<ZipTrack> {
    let placed: Vec<Option<(usize, u16)>> = obs
        .zip_nodes
        .iter()
        .map(|z| {
            let key = format!("lane{}", z.lane);
            let li = m.lanes.iter().position(|l| l.key == key)?;
            let (t, d) =
                m.lanes[li].project(map::world_to_map(f64::from(z.pos[0]), f64::from(z.pos[1])));
            (d <= ZIP_MATCH).then_some((li, t))
        })
        .collect();
    let mut out = Vec::new();
    for (li, lane) in m.lanes.iter().enumerate() {
        if !placed.iter().flatten().any(|(l, _)| *l == li) {
            continue;
        }
        let mut at: Vec<[u32; 3]> = Vec::new();
        for (sec, s) in obs.seconds.iter().enumerate() {
            if s.zip_teams.len() != placed.len() {
                continue;
            }
            let (mut amber, mut sapphire) = (0u32, 1000u32);
            for (node, team) in placed.iter().zip(&s.zip_teams) {
                let Some((l, t)) = node else { continue };
                if *l != li {
                    continue;
                }
                match team {
                    2 => amber = amber.max(u32::from(*t)),
                    3 => sapphire = sapphire.min(u32::from(*t)),
                    _ => {}
                }
            }
            if amber > sapphire {
                let mid = (amber + sapphire) / 2;
                (amber, sapphire) = (mid, mid);
            }
            if at.last().is_none_or(|l| l[1] != amber || l[2] != sapphire) {
                at.push([sec as u32, amber, sapphire]);
            }
        }
        if !at.is_empty() {
            out.push(ZipTrack {
                lane: lane.key.to_owned(),
                at,
            });
        }
    }
    out.sort_by(|a, b| a.lane.cmp(&b.lane));
    out
}

/// Camps and the mid boss from the game rules' timers (exploration round 3), each matched to our
/// site by its origin, never by its slot. A timer reads −1 while the camp is up and T > 0 while
/// it waits to (re)spawn at match-clock T; 0 means nothing.
pub(super) fn camps(obs: &Obs, m: &Map) -> Vec<Camp> {
    let mut out: Vec<Camp> = Vec::new();
    let sec = |v: f32| v.max(0.0).round() as u32;
    for slot in &obs.camp_slots {
        let kind = if slot.mid_boss { "mid_boss" } else { "camp" };
        let Some(site) = m.nearest(
            kind,
            f64::from(slot.origin[0]),
            f64::from(slot.origin[1]),
            CAMP_MATCH,
        ) else {
            continue;
        };
        if out.iter().any(|c| c.key == site.key) {
            continue;
        }
        let (mut first, mut due, mut alive, mut since) = (None::<u32>, None::<u32>, false, 0.0f32);
        let mut cleared: Vec<[u32; 2]> = Vec::new();
        for &(g, v) in &slot.changes {
            if v < 0.0 {
                if !alive {
                    since = g;
                }
                if first.is_none() {
                    // The spawn time it was waiting for, else when it was first seen up.
                    first = Some(due.unwrap_or(sec(g)).min(sec(g)));
                }
                alive = true;
            } else if v > 0.0 {
                if alive && g - since < 1.0 && cleared.is_empty() {
                    // Every timer reads −1 for the first tick of the recording, then its first
                    // spawn time: no camp is up and cleared within a second.
                    (first, alive) = (None, false);
                }
                if first.is_none() {
                    due = Some(sec(v));
                } else if alive {
                    let at = sec(g).max(first.unwrap_or(0));
                    // Seconds are rounded: a respawn and the next clear can share one.
                    if let Some(l) = cleared.last_mut() {
                        l[1] = l[1].min(at).max(l[0] + 1);
                    }
                    if cleared.last().is_none_or(|l| l[1] <= at) {
                        cleared.push([at, sec(v).max(at + 1)]);
                    }
                    alive = false;
                } else if let Some(l) = cleared.last_mut() {
                    // Still down, and its respawn moved.
                    l[1] = sec(v).max(l[0] + 1);
                }
            }
        }
        // A camp that never came up in the recording still says when it would.
        let Some(first_s) = first.or(due) else {
            continue;
        };
        out.push(Camp {
            key: site.key.clone(),
            first_s,
            cleared,
        });
    }
    out.sort_by(|a, b| a.key.cmp(&b.key));
    out
}

/// The map's healing pickups or tough crates (`kind`): when each first comes up, and each
/// `[taken, back]`. A site takes the entities that only ever come up on it, so a dropped pickup
/// that lands on a site once (the pool's entities come up all over the map) isn't mistaken for
/// it. One down when the recording ends is back `respawn_s` later.
pub(super) fn up_down_sites(
    seen: &[HealObs],
    m: &Map,
    kind: &str,
    reach: f64,
    respawn_s: u32,
) -> Vec<Camp> {
    let sec = |v: f32| v.max(0.0).round() as u32;
    let site = |p: [f32; 2]| {
        m.nearest(kind, f64::from(p[0]), f64::from(p[1]), reach)
            .map(|s| s.key.as_str())
    };
    // Each entity's one site, or none if it ever came up off a site or on two.
    let mut home: BTreeMap<(i32, u32), Option<&str>> = BTreeMap::new();
    for h in seen.iter().filter(|h| h.active) {
        let here = site(h.pos);
        let e = home.entry(h.ent).or_insert(here);
        if *e != here {
            *e = None;
        }
    }
    let mut out: BTreeMap<&str, Camp> = BTreeMap::new();
    let mut down: BTreeMap<&str, u32> = BTreeMap::new();
    for h in seen {
        let Some(Some(key)) = home.get(&h.ent).copied() else {
            continue;
        };
        let at = sec(h.game);
        let c = out.entry(key).or_insert_with(|| Camp {
            key: key.to_owned(),
            first_s: at,
            cleared: Vec::new(),
        });
        if h.active {
            if let Some(from) = down.remove(key) {
                // Seconds are rounded: a pickup back and taken again can share one.
                let back = at.max(from + 1);
                if c.cleared.last().is_none_or(|l| l[1] <= from) {
                    c.cleared.push([from, back]);
                }
            }
        } else {
            down.entry(key).or_insert(at.max(c.first_s));
        }
    }
    // Taken and not back before the recording ends: back on the map's own delay.
    for (key, from) in down {
        if let Some(c) = out.get_mut(key)
            && c.cleared.last().is_none_or(|l| l[1] <= from)
        {
            c.cleared.push([from, from + respawn_s]);
        }
    }
    out.into_values().collect()
}

/// Each objective's health in percent, by board key, as `[second, pct]` whenever it moves by
/// a point or more (and when it's first seen). Seconds out of the recording hold. A base
/// guardian pair is the mean of the members seen. The patron also gets its stage (1, then 2 in
/// its final phase) where it changes.
pub(super) fn objective_health(obs: &Obs, m: &Map) -> Vec<ObjectiveHealth> {
    if obs.objectives.is_empty() {
        return Vec::new();
    }
    struct Cursor<'a> {
        obs: &'a super::ObjObs,
        idx: Option<usize>,
        cached_pos: Option<[u32; 2]>,
        cached_key: Option<String>,
    }
    let mut cursors: Vec<Cursor<'_>> = obs
        .objectives
        .iter()
        .filter(|o| !o.at.is_empty())
        .map(|o| Cursor {
            obs: o,
            idx: None,
            cached_pos: None,
            cached_key: None,
        })
        .collect();
    let mut tracks: BTreeMap<String, Vec<[u32; 2]>> = BTreeMap::new();
    let mut stages: BTreeMap<String, Vec<[u32; 2]>> = BTreeMap::new();
    let mut now: BTreeMap<String, (i64, i64)> = BTreeMap::new();
    for sec in 0..obs.seconds.len() {
        let sec = sec as u32;
        now.clear();
        for c in &mut cursors {
            let mut next = c.idx.map_or(0, |i| i + 1);
            while c.obs.at.get(next).is_some_and(|(t, _)| *t <= sec) {
                c.idx = Some(next);
                next += 1;
            }
            let Some(st) = c
                .idx
                .and_then(|i| c.obs.at[i].1)
                .filter(|s| s.max_health > 0)
            else {
                continue;
            };
            let pos_bits = st.pos.map(f32::to_bits);
            if c.cached_pos != Some(pos_bits) {
                c.cached_pos = Some(pos_bits);
                c.cached_key = objective_key(m, c.obs.kind, st.pos);
            }
            let Some(key) = c.cached_key.as_ref() else {
                continue;
            };
            if c.obs.kind == ObjKind::Patron {
                let stage = if st.phase == 1 { 2 } else { 1 };
                let track = stages.entry(key.clone()).or_default();
                if track.last().is_none_or(|l| l[1] != stage) {
                    track.push([sec, stage]);
                }
            }
            let e = now.entry(key.clone()).or_insert((0, 0));
            e.0 += i64::from(st.health.clamp(0, st.max_health));
            e.1 += i64::from(st.max_health);
        }
        for (key, &(h, max)) in &now {
            let pct = (h * 100 / max.max(1)).clamp(0, 100) as u32;
            let track = tracks.entry(key.clone()).or_default();
            if track.last().is_none_or(|l| l[1] != pct) {
                track.push([sec, pct]);
            }
        }
    }
    tracks
        .into_iter()
        .map(|(key, at)| ObjectiveHealth {
            stage: stages.remove(&key).unwrap_or_default(),
            key,
            at,
        })
        .collect()
}

/// The lane troopers in the recording every `every` seconds, per team (timeline.rs `Troopers`).
pub fn troopers_at(obs: &Obs, every: usize) -> Troopers {
    use crate::timeline::{MAX_TROOPERS, RIFT_TROOPER, encode_troopers};
    let q = |v: f32| v.round().clamp(-16384.0, 16384.0) as i16;
    let pack = |team: u8, s: &Sample| {
        let list: Vec<(u16, i16, i16)> = s
            .troopers
            .iter()
            .filter(|t| t.team == team)
            .take(MAX_TROOPERS)
            .map(|t| {
                (
                    (t.id as u16 & !RIFT_TROOPER) | if t.rift { RIFT_TROOPER } else { 0 },
                    q(t.pos[0]),
                    q(t.pos[1]),
                )
            })
            .collect();
        encode_troopers(&list)
    };
    let picked: Vec<&Sample> = obs.seconds.iter().step_by(every.max(1)).collect();
    Troopers {
        every_s: every.max(1) as u32,
        amber: picked.iter().map(|s| pack(2, s)).collect(),
        sapphire: picked.iter().map(|s| pack(3, s)).collect(),
    }
}
