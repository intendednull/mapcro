//! Per-hero timeline derivation: positions, health/ult/souls/scoreboard scalars, deaths,
//! in-place revive filtering, respawns, enemy FOW `seen` intervals, and format-7 extras.

use super::{Obs, Refused, team_name};
use crate::timeline::{Player, SEEN_MERGE_DS};
use std::collections::BTreeMap;

/// Carriers / players lookup by demo controller index: `(team, slot, hero_id)`.
pub(super) type Carriers = BTreeMap<i32, (String, u32, u32)>;

/// Append observed changes, preserving gaps instead of holding an unavailable value.
pub(super) fn scalar_change(out: &mut Vec<(u32, Option<u32>)>, second: u32, value: Option<u32>) {
    if out
        .last()
        .map_or(value.is_some(), |(_, prev)| *prev != value)
    {
        out.push((second, value));
    }
}

/// A death undone in place: back alive within [`REVIVE_S`] seconds, within [`REVIVE_MATCH`] world
/// units of where the hero fell. On 129738985 four "deaths" are 3 s gaps like this; the
/// metadata doesn't count them, and real respawns take ≥ 10 s and start at the base, ≥ 10,000
/// units away (journal 2026-11-08, lane data).
const REVIVE_S: usize = 5;
const REVIVE_MATCH: f64 = 2500.0;

fn revived(p: &Player, death: u32) -> bool {
    let d = death as usize;
    let fell = (0..d).rev().find_map(|i| p.x[i].zip(p.y[i]));
    let back = (d..p.x.len().min(d + REVIVE_S + 1)).find_map(|i| p.x[i].zip(p.y[i]));
    match (fell, back) {
        (Some(a), Some(b)) => f64::from(a.0 - b.0).hypot(f64::from(a.1 - b.1)) <= REVIVE_MATCH,
        _ => false,
    }
}

/// Ult cooldown remaining, in percent: 0 ready, 100 just used.
pub fn ult_percent(trained: bool, start: f32, end: f32, now: f32) -> Option<u8> {
    if !trained {
        return None;
    }
    if !end.is_finite() || !start.is_finite() || end <= start || end <= now {
        return Some(0);
    }
    let left = ((end - now) / (end - start) * 100.0).ceil();
    Some(left.clamp(1.0, 100.0) as u8)
}

/// `[died_s, back_s]` for each death: the second the hero is next seen alive, else, when the
/// recording ends first, the pawn's own respawn timer as last seen while dead. The two agree
/// to 0.1 s on 129738985, except twice when the game cut the wait short (exploration round 5).
fn respawns(p: &Player, due: &[Option<f32>]) -> Vec<[u32; 2]> {
    let mut out = Vec::new();
    for &d in &p.deaths {
        let i = d as usize;
        let seen = (i..p.x.len()).find(|&j| p.x[j].is_some()).map(|j| j as u32);
        let timer = due[i.min(due.len())..]
            .iter()
            .take_while(|v| v.is_some())
            .flatten()
            .last()
            .map(|v| v.ceil().max(0.0) as u32);
        if let Some(back) = seen.or(timer).filter(|b| *b > d) {
            out.push([d, back]);
        }
    }
    out
}

/// A hero's `[start_ds, end_ds)` seen intervals from its visibility changes (match seconds, in
/// order), to `end_ds`: tenths of a second, rounded; a glimpse under a tenth keeps one; gaps
/// under [`SEEN_MERGE_DS`] merged; still seen at the end, it runs to the end.
pub(super) fn seen_intervals(
    changes: impl Iterator<Item = (f32, bool)>,
    end_ds: u32,
) -> Vec<[u32; 2]> {
    let mut out: Vec<[u32; 2]> = Vec::new();
    let mut push = |a: u32, b: u32| {
        let b = b.max(a + 1).min(end_ds);
        if a >= b {
            return;
        }
        match out.last_mut() {
            Some(l) if a < l[1] + SEEN_MERGE_DS => l[1] = l[1].max(b),
            _ => out.push([a, b]),
        }
    };
    let mut open = None;
    for (game, visible) in changes {
        let ds = (f64::from(game) * 10.0)
            .round()
            .clamp(0.0, f64::from(end_ds)) as u32;
        match (visible, open) {
            (true, None) => open = Some(ds),
            (false, Some(a)) => {
                push(a, ds);
                open = None;
            }
            _ => {}
        }
    }
    if let Some(a) = open {
        push(a, end_ds);
    }
    out
}

pub(super) fn players(obs: &Obs, duration_s: u32) -> Result<(Vec<Player>, Carriers), Refused> {
    let n = obs.seconds.len();
    let mut ids: BTreeMap<i32, u8> = BTreeMap::new();
    for s in &obs.seconds {
        for h in &s.heroes {
            if team_name(h.team).is_some() && h.hero_id != 0 {
                ids.insert(h.id, h.team);
            }
        }
    }
    if ids.is_empty() {
        return Err(Refused::Empty);
    }
    let mut players = Vec::new();
    let mut ids_by_slot: BTreeMap<(String, u32), i32> = BTreeMap::new();
    for team in [2u8, 3] {
        for (slot, (&id, _)) in ids.iter().filter(|(_, t)| **t == team).enumerate() {
            ids_by_slot.insert(
                (team_name(team).unwrap_or("amber").to_owned(), slot as u32),
                id,
            );
            let mut p = Player {
                team: team_name(team).unwrap_or("amber").to_owned(),
                slot: slot as u32,
                hero_id: 0,
                name: obs
                    .player_names
                    .get(&id)
                    .and_then(|s| crate::timeline::clean_name(s)),
                x: Vec::with_capacity(n),
                y: Vec::with_capacity(n),
                health: Vec::with_capacity(n),
                deaths: Vec::new(),
                souls: Vec::new(),
                ult: Vec::with_capacity(n),
                respawn: Vec::new(),
                seen: seen_intervals(
                    obs.vision
                        .iter()
                        .filter(|v| v.player == id)
                        .map(|v| (v.game, v.visible)),
                    duration_s * 10,
                ),
                ..Player::default()
            };
            // While dead: the second the game says the hero comes back (the pawn's timer).
            let mut due: Vec<Option<f32>> = Vec::with_capacity(n);
            let mut was_alive = None;
            // A cooldown that reads 0/0 is a gap in the recording (it reads so for tens of
            // seconds around full packets, then resumes): hold the last one seen.
            let mut cooldown = (0.0f32, 0.0f32);
            for (sec, s) in obs.seconds.iter().enumerate() {
                let h = s.heroes.iter().find(|h| h.id == id);
                let alive = h.is_some_and(|h| h.alive);
                let pos = h.and_then(|h| h.pos).filter(|_| alive);
                p.x.push(pos.map(|q| q[0].round() as i32));
                p.y.push(pos.map(|q| q[1].round() as i32));
                // Dead (or out of the recording): empty. A dead pawn can keep a stale health.
                scalar_change(
                    &mut p.kills,
                    sec as u32,
                    h.and_then(|h| h.kills).map(u32::from),
                );
                scalar_change(
                    &mut p.assists,
                    sec as u32,
                    h.and_then(|h| h.assists).map(u32::from),
                );
                scalar_change(
                    &mut p.level,
                    sec as u32,
                    h.and_then(|h| h.level).map(u32::from),
                );
                scalar_change(
                    &mut p.max_health,
                    sec as u32,
                    h.and_then(|h| u32::try_from(h.max_health).ok())
                        .filter(|v| *v > 0),
                );
                if let Some(now) = h.and_then(|h| h.pickups)
                    && p.pickups.last().map_or([0.0; 5], |(_, v)| *v) != now
                {
                    p.pickups.push((sec as u32, now));
                }
                p.health.push(h.filter(|h| h.alive).map_or(0, |h| {
                    if h.max_health > 0 {
                        (i64::from(h.health.max(0)) * 100 / i64::from(h.max_health)).clamp(0, 100)
                            as u8
                    } else {
                        0
                    }
                }));
                if let Some(h) = h
                    && (h.ult_start != 0.0 || h.ult_end != 0.0)
                {
                    cooldown = (h.ult_start, h.ult_end);
                }
                p.ult.push(
                    h.and_then(|h| ult_percent(h.ult_trained, cooldown.0, cooldown.1, s.now)),
                );
                if let Some(h) = h {
                    if h.hero_id != 0 {
                        p.hero_id = h.hero_id;
                    }
                    if p.souls.last().is_none_or(|l| l[1] != h.net_worth) {
                        p.souls.push([sec as u32, h.net_worth]);
                    }
                }
                due.push(
                    h.filter(|h| !h.alive && h.respawn_at > 0.0)
                        .map(|h| sec as f32 + (h.respawn_at - s.now)),
                );
                if was_alive == Some(true) && !alive && h.is_some() {
                    p.deaths.push(sec as u32);
                }
                if h.is_some() {
                    was_alive = Some(alive);
                }
            }
            let deaths = std::mem::take(&mut p.deaths);
            p.deaths = deaths.into_iter().filter(|&d| !revived(&p, d)).collect();
            p.respawn = respawns(&p, &due);
            players.push(p);
        }
    }
    // Format 7: builds, abilities, casts, CC, effects, recaps, height and zipline rides.
    let player_ids: Vec<i32> = players
        .iter()
        .map(|p| {
            ids_by_slot
                .get(&(p.team.clone(), p.slot))
                .copied()
                .unwrap_or(-1)
        })
        .collect();
    crate::hero_data::fill(&mut players, &player_ids, &obs.hero_data, duration_s);

    let carriers = players
        .iter()
        .filter_map(|p| {
            Some((
                *ids_by_slot.get(&(p.team.clone(), p.slot))?,
                (p.team.clone(), p.slot, p.hero_id),
            ))
        })
        .collect();
    Ok((players, carriers))
}
