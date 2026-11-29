//! Match event feed (deaths, objectives, mid-boss, rifts, powerups, ult casts, souls swings),
//! Soul Urn states/events, and Rejuvenator tracking/events.

use super::heroes::Carriers;
use super::{AbilityObs, Obs, RejuvCount, RejuvWhat, UrnObs, site_xy, team_name};
use crate::map::Map;
use crate::timeline::{
    Event, MAX_REJUV, MidBoss, Objective, Player, Powerup, REJUV_S, Rejuv, Rift, Urn, UrnAt,
    UrnSpawn, event, souls_swings,
};

/// How far (world units) an urn spawn or delivery point may be from our urn site. The return
/// triggers sit on them exactly; the urn spawns 11 units off (exploration round 6).
const URN_MATCH: f64 = 400.0;

/// Each Rejuvenator a team held, and its events (timers audit, gap 1), from the game's
/// `RejuvStatus` messages and charges: taken with its first shard, a revive each time one is
/// used, expired when the game says so (else 180 s on, past the recording). Revives left come
/// from the charges, the game's own count.
pub(super) fn rejuvs(
    obs: &Obs,
    m: &Map,
    players: &[Player],
    carriers: &Carriers,
    duration_s: u32,
) -> (Vec<Rejuv>, Vec<Event>) {
    let sec = |g: f32| (g.max(0.0) as u32).min(duration_s);
    // Its shards drop where the mid boss fell.
    let mid = m.keys_of("mid_boss").first().map(|k| (*k).to_owned());
    let (mx, my) = mid.as_deref().map_or((None, None), |k| site_xy(m, k));
    let (mut out, mut events) = (Vec::new(), Vec::new());
    for team in [2u8, 3] {
        let Some(name) = team_name(team) else {
            continue;
        };
        let mut open: Option<Rejuv> = None;
        let close = |r: Rejuv, out: &mut Vec<Rejuv>| {
            let mut r = r;
            r.left = rejuv_left(obs, team, r.taken_s, r.ends_s, duration_s);
            out.push(r);
        };
        for m in obs.rejuv.iter().filter(|m| m.team == team) {
            let t = sec(m.game);
            match m.what {
                RejuvWhat::Taken if open.is_none() => {
                    open = Some(Rejuv {
                        team: name.into(),
                        taken_s: t,
                        ends_s: t + REJUV_S,
                        left: Vec::new(),
                    });
                    events.push(Event {
                        team: Some(name.into()),
                        key: mid.clone(),
                        x: mx,
                        y: my,
                        ..event(t, "rejuv_taken")
                    });
                }
                RejuvWhat::Revive if open.is_some() => {
                    let who = m
                        .player
                        .and_then(|id| carriers.get(&id))
                        .filter(|w| w.0 == name);
                    let p =
                        who.and_then(|w| players.iter().find(|p| p.team == w.0 && p.slot == w.1));
                    let at = |v: &[Option<i32>]| {
                        v.get(t as usize).copied().flatten().or_else(|| {
                            v[..(t as usize).min(v.len())].iter().rev().find_map(|x| *x)
                        })
                    };
                    events.push(Event {
                        team: Some(name.into()),
                        slot: who.map(|w| w.1),
                        hero_id: who.map(|w| w.2),
                        x: p.and_then(|p| at(&p.x)),
                        y: p.and_then(|p| at(&p.y)),
                        ..event(t, "rejuv_revive")
                    });
                }
                RejuvWhat::Expired => {
                    if let Some(mut r) = open.take() {
                        r.ends_s = t.max(r.taken_s + 1);
                        events.push(Event {
                            team: Some(name.into()),
                            ..event(t, "rejuv_expired")
                        });
                        close(r, &mut out);
                    }
                }
                _ => {}
            }
        }
        if let Some(r) = open {
            close(r, &mut out);
        }
    }
    out.sort_by(|a, b| (a.taken_s, &a.team).cmp(&(b.taken_s, &b.team)));
    (out, events)
}

/// A team's revives left over `[from, to)`, as `[second, n]` where it changes (the last value in
/// each second), starting at `from`.
fn rejuv_left(obs: &Obs, team: u8, from: u32, to: u32, duration_s: u32) -> Vec<[u32; 2]> {
    let of =
        |c: &RejuvCount| u32::from(if team == 2 { c.amber } else { c.sapphire }).min(MAX_REJUV);
    let mut out: Vec<[u32; 2]> = Vec::new();
    let mut now = obs
        .rejuv_counts
        .iter()
        .take_while(|c| (c.game.max(0.0) as u32) < from)
        .last()
        .map_or(0, of);
    out.push([from, now]);
    for c in obs.rejuv_counts.iter().filter(|c| {
        let s = c.game.max(0.0) as u32;
        from <= s && s < to && s <= duration_s
    }) {
        let (s, n) = (c.game.max(0.0) as u32, of(c));
        if n == now {
            continue;
        }
        now = n;
        match out.last_mut() {
            Some(l) if l[0] == s => l[1] = n,
            _ => out.push([s, n]),
        }
    }
    // A second whose last value is the one before it says nothing.
    out.dedup_by(|b, a| a[1] == b[1]);
    out
}

/// The urn's spawns, states and events (exploration round 6) from its tick-exact changes:
/// nothing → on the ground with no delivery point open is a spawn; on the ground → carried a
/// pickup; carried → on the ground a drop; carried → nothing as the point closes a delivery.
pub(super) fn urn(
    obs: &Obs,
    m: &Map,
    carriers: &Carriers,
    duration_s: u32,
) -> (Option<Urn>, Vec<Event>) {
    if obs.urn.is_empty() {
        return (None, Vec::new());
    }
    let site = |p: [f32; 2]| {
        m.nearest("urn", f64::from(p[0]), f64::from(p[1]), URN_MATCH)
            .map(|s| s.key.clone())
    };
    let xy = |p: Option<[f32; 2]>| {
        (
            p.map(|q| q[0].round() as i32),
            p.map(|q| q[1].round() as i32),
        )
    };
    let who = |c: &UrnObs| {
        c.carrier
            .and_then(|id| carriers.get(&id))
            .filter(|w| team_name(c.carrier_team) == Some(w.0.as_str()))
    };
    let state = |c: &UrnObs| {
        if c.ground.is_some() {
            "ground"
        } else if team_name(c.carrier_team).is_some() {
            "carried"
        } else {
            "none"
        }
    };
    let (mut spawns, mut at, mut events) =
        (Vec::<UrnSpawn>::new(), Vec::<UrnAt>::new(), Vec::new());
    let mut prev = UrnObs::default();
    for c in &obs.urn {
        let t = (c.game.max(0.0) as u32).min(duration_s);
        let (was, now) = (state(&prev), state(c));
        let holder = who(&prev);
        let team_of = |w: Option<&(String, u32, u32)>, team: u8| {
            w.map(|w| w.0.clone())
                .or(team_name(team).map(str::to_owned))
        };
        match (was, now) {
            ("none", "ground") if c.delivery.is_none() && prev.delivery.is_none() => {
                if let Some(key) = c.ground.and_then(site)
                    && spawns.last().is_none_or(|l| l.t < t)
                {
                    spawns.push(UrnSpawn { t, key });
                }
            }
            ("ground", "carried") => {
                let w = who(c);
                let (x, y) = xy(prev.ground);
                events.push(Event {
                    team: team_of(w, c.carrier_team),
                    slot: w.map(|w| w.1),
                    hero_id: w.map(|w| w.2),
                    x,
                    y,
                    ..event(t, "urn_pickup")
                });
            }
            ("carried", "ground") | ("none", "ground") => {
                let (x, y) = xy(c.ground);
                events.push(Event {
                    team: team_of(holder, prev.carrier_team),
                    slot: holder.map(|w| w.1),
                    hero_id: holder.map(|w| w.2),
                    x,
                    y,
                    ..event(t, "urn_drop")
                });
            }
            ("carried", "none") if prev.delivery.is_some() && c.delivery.is_none() => {
                let key = prev.delivery.and_then(site);
                let (x, y) = key.as_deref().map_or((None, None), |k| site_xy(m, k));
                events.push(Event {
                    team: team_of(holder, prev.carrier_team),
                    slot: holder.map(|w| w.1),
                    hero_id: holder.map(|w| w.2),
                    key,
                    x,
                    y,
                    ..event(t, "urn_delivered")
                });
            }
            _ => {}
        }
        let w = who(c);
        let (x, y) = xy(c.ground);
        let entry = UrnAt {
            t,
            state: now.to_owned(),
            x,
            y,
            // Carried: the carrier's team; on the ground after a drop, the dropper's.
            team: if now == "carried" {
                team_of(w, c.carrier_team)
            } else if now == "ground" && c.delivery.is_some() {
                team_of(holder, prev.carrier_team).or(at.last().and_then(|l| l.team.clone()))
            } else {
                None
            },
            slot: if now == "carried" {
                w.map(|w| w.1)
            } else {
                None
            },
            delivery: c.delivery.and_then(site),
        };
        // One entry per second: the last state in it.
        if at.last().is_some_and(|l| l.t == t) {
            at.pop();
        }
        if at.last().is_none_or(|l| {
            (&l.state, l.x, l.y, &l.team, l.slot, &l.delivery)
                != (
                    &entry.state,
                    entry.x,
                    entry.y,
                    &entry.team,
                    entry.slot,
                    &entry.delivery,
                )
        }) {
            at.push(entry);
        }
        prev = c.clone();
    }
    // Nothing before the first spawn: the urn starts as "none".
    let first = at
        .iter()
        .position(|a| a.state != "none")
        .unwrap_or(at.len());
    at.drain(..first);
    if spawns.is_empty() && at.is_empty() {
        return (None, events);
    }
    (Some(Urn { spawns, at }), events)
}

/// The events list (spec §6a): deaths where the hero last stood, objectives and the mid boss
/// at their sites, rifts coming up and being captured, powerups spawning and taken (only on
/// seconds the spawner is in the recording), and big souls swings.
#[allow(clippy::too_many_arguments)]
pub(super) fn events(
    obs: &Obs,
    m: &Map,
    players: &[Player],
    objectives: &[Objective],
    mid_boss: &[MidBoss],
    rifts: &[Rift],
    powerups: &[Powerup],
    duration_s: u32,
) -> Vec<Event> {
    let mut out = Vec::new();
    for p in players {
        for &d in &p.deaths {
            let i = (d as usize).saturating_sub(1);
            out.push(Event {
                team: Some(p.team.clone()),
                slot: Some(p.slot),
                hero_id: Some(p.hero_id),
                x: p.x.get(i).copied().flatten(),
                y: p.y.get(i).copied().flatten(),
                ..event(d, "death")
            });
        }
    }
    for o in objectives {
        let (x, y) = site_xy(m, &o.key);
        out.push(Event {
            team: Some(o.team.clone()),
            key: Some(o.key.clone()),
            x,
            y,
            ..event(o.destroyed_s, "objective")
        });
    }
    let mid = m.keys_of("mid_boss").first().map(|k| (*k).to_owned());
    for b in mid_boss {
        let (x, y) = mid.as_deref().map_or((None, None), |k| site_xy(m, k));
        out.push(Event {
            key: mid.clone(),
            x,
            y,
            ..event(b.destroyed_s, "mid_boss")
        });
    }
    for r in rifts {
        let (x, y) = site_xy(m, &r.key);
        out.push(Event {
            key: Some(r.key.clone()),
            x,
            y,
            ..event(r.start_s, "rift_up")
        });
    }
    let mut held = 0i8;
    for (sec, s) in obs.seconds.iter().enumerate() {
        let scoring = if s.rift_live_at.is_some() {
            s.rift_scoring
        } else {
            0
        };
        if scoring > 0 && held <= 0 {
            let key = s
                .rift_live_at
                .and_then(|p| m.nearest("rift", f64::from(p[0]), f64::from(p[1]), 2000.0))
                .map(|q| q.key.clone());
            let (x, y) = key.as_deref().map_or((None, None), |k| site_xy(m, k));
            out.push(Event {
                team: u8::try_from(scoring)
                    .ok()
                    .and_then(team_name)
                    .map(str::to_owned),
                key,
                x,
                y,
                ..event(sec as u32, "rift_capture")
            });
        }
        held = scoring;
    }
    for p in powerups.iter().filter(|p| !p.spawns.is_empty()) {
        let (x, y) = site_xy(m, &p.key);
        for sp in &p.spawns {
            let buff = Some(sp.buff.clone());
            out.push(Event {
                key: Some(p.key.clone()),
                x,
                y,
                buff: buff.clone(),
                ..event(sp.t, "powerup_spawn")
            });
            if let Some(t) = sp.taken_s {
                out.push(Event {
                    key: Some(p.key.clone()),
                    x,
                    y,
                    buff,
                    ..event(t, "powerup_taken")
                });
            }
        }
    }
    for p in powerups.iter().filter(|p| p.spawns.is_empty()) {
        let seen = |i: usize| {
            !p.stale
                .iter()
                .any(|[a, b]| (*a as usize) <= i && i < (*b as usize))
        };
        let (x, y) = site_xy(m, &p.key);
        for i in 1..p.available.len() {
            if p.available[i] != p.available[i - 1] && seen(i) && seen(i - 1) {
                let kind = if p.available[i] == 1 {
                    "powerup_spawn"
                } else {
                    "powerup_taken"
                };
                out.push(Event {
                    key: Some(p.key.clone()),
                    x,
                    y,
                    ..event(i as u32, kind)
                });
            }
        }
    }
    // Ult casts: the game's ImportantAbilityUsed messages cover every ability, so a cast counts
    // as the ult when the hero's ult cooldown starts with it (within two seconds); its name
    // comes from the message. A cooldown starting with no message seen is still a cast.
    let casts: Vec<(usize, &AbilityObs)> = obs
        .seconds
        .iter()
        .enumerate()
        .flat_map(|(sec, s)| s.abilities.iter().map(move |a| (sec, a)))
        .collect();
    for p in players {
        for sec in 1..p.ult.len() {
            let (before, now) = (p.ult[sec - 1], p.ult[sec]);
            // A rise seen from a known cooldown: a hero reappearing after a gap (or turning
            // up mid-cooldown) isn't a cast (review 2026-11-08, finding 14).
            if !(now.is_some_and(|u| u >= 90) && before.is_some_and(|b| b < 90)) {
                continue;
            }
            // Of the casts in the window, one that names itself the ult ("…_ult…", "…ultimate…")
            // wins; else the latest.
            let cast = casts
                .iter()
                .filter(|(s, a)| {
                    a.hero_id == p.hero_id
                        && team_name(a.team) == Some(p.team.as_str())
                        && *s + 2 >= sec
                        && *s <= sec
                })
                .min_by_key(|(s, a)| (!a.name.to_ascii_lowercase().contains("ult"), sec - *s));
            let t = cast.map_or(sec, |(s, _)| *s);
            let name = cast
                .map(|(_, a)| {
                    a.name
                        .to_ascii_lowercase()
                        .chars()
                        .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
                        .take(64)
                        .collect::<String>()
                })
                .filter(|n| !n.is_empty());
            let pos = cast.and_then(|(_, a)| a.pos);
            out.push(Event {
                team: Some(p.team.clone()),
                slot: Some(p.slot),
                hero_id: Some(p.hero_id),
                x: pos
                    .map(|q| q[0].round() as i32)
                    .or(p.x.get(t).copied().flatten()),
                y: pos
                    .map(|q| q[1].round() as i32)
                    .or(p.y.get(t).copied().flatten()),
                ability: name,
                ..event(t as u32, "ult")
            });
        }
    }
    let souls: Vec<(String, Vec<[u32; 2]>)> = players
        .iter()
        .map(|p| (p.team.clone(), p.souls.clone()))
        .collect();
    out.extend(souls_swings(&souls, duration_s));
    out.sort_by(|a, b| (a.t, &a.kind).cmp(&(b.t, &b.kind)));
    out
}
