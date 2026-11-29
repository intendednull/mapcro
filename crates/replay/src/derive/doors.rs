//! Doorman doorway derivation (format 11): dense sequential IDs, symmetric linked pairs,
//! degenerate/dangling-partner cleanup, and enemy FOW `seen` intervals.

use super::{Obs, team_name};
use crate::timeline::{Doorway, SEEN_MERGE_DS};
use std::collections::BTreeMap;

/// Enemy FOW visibility intervals for one doorway, clamped to `[start_ds, end_ds)` with the same
/// [`SEEN_MERGE_DS`] smoothing as [`super::heroes::seen_intervals`].
fn door_seen_intervals(
    changes: impl Iterator<Item = (f32, bool)>,
    start_ds: u32,
    end_ds: u32,
) -> Vec<[u32; 2]> {
    if start_ds >= end_ds {
        return Vec::new();
    }
    let mut out: Vec<[u32; 2]> = Vec::new();
    let mut push = |a: u32, b: u32| {
        let a = a.max(start_ds);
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
            .clamp(f64::from(start_ds), f64::from(end_ds)) as u32;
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

/// Derive Doorman's placed doorways (format 11) with dense sequential IDs, symmetric linked pairs,
/// degenerate/dangling-partner cleanup so `timeline::validate` always passes, and enemy FOW `seen`.
pub(super) fn doors(obs: &Obs, duration_s: u32) -> Vec<Doorway> {
    if obs.doors.is_empty() {
        return Vec::new();
    }
    const MAX_DOORS: usize = 256;
    let max_ds = duration_s.saturating_mul(10);
    struct Cand {
        raw: usize,
        team: &'static str,
        x: i32,
        y: i32,
        start_ds: u32,
        link_ds: Option<u32>,
        end_ds: u32,
        partner_raw: Option<usize>,
    }
    let mut cands: Vec<Option<Cand>> = Vec::with_capacity(obs.doors.len());
    for (raw, d) in obs.doors.iter().enumerate() {
        let Some(team) = team_name(d.team) else {
            cands.push(None);
            continue;
        };
        if !d.pos[0].is_finite() || !d.pos[1].is_finite() {
            cands.push(None);
            continue;
        }
        let x = d.pos[0].round().clamp(-32768.0, 32768.0) as i32;
        let y = d.pos[1].round().clamp(-32768.0, 32768.0) as i32;
        let start_s = d.start_s.max(0.0);
        let start_ds = (f64::from(start_s) * 10.0 + 1e-4)
            .floor()
            .clamp(0.0, f64::from(max_ds)) as u32;
        let end_s = d.end_s.unwrap_or(duration_s as f32).max(start_s);
        let mut end_ds = (f64::from(end_s) * 10.0 - 1e-4)
            .ceil()
            .clamp(0.0, f64::from(max_ds)) as u32;
        if start_ds < max_ds {
            end_ds = end_ds.max(start_ds + 1);
        }
        let link_ds = d.link_s.map(|l| {
            (f64::from(l.max(0.0)) * 10.0 + 1e-4)
                .floor()
                .clamp(f64::from(start_ds), f64::from(end_ds)) as u32
        });
        cands.push(Some(Cand {
            raw,
            team,
            x,
            y,
            start_ds,
            link_ds,
            end_ds,
            partner_raw: d.partner,
        }));
    }
    // Enforce symmetric same-team pairs with shared link_ds and end_ds; clear anything dangling.
    for i in 0..cands.len() {
        let Some(a_p) = cands[i].as_ref().and_then(|c| c.partner_raw) else {
            if let Some(c) = cands[i].as_mut() {
                c.link_ds = None;
            }
            continue;
        };
        if a_p <= i {
            // Either self-link (a_p == i) or already processed from the smaller index; verify link wasn't asymmetric.
            let ok = a_p != i
                && cands
                    .get(a_p)
                    .and_then(|x| x.as_ref())
                    .is_some_and(|p| p.partner_raw == Some(i) && p.link_ds.is_some());
            if !ok && let Some(c) = cands[i].as_mut() {
                c.partner_raw = None;
                c.link_ds = None;
            }
            continue;
        }
        let valid_pair = cands
            .get(a_p)
            .and_then(|x| x.as_ref())
            .zip(cands[i].as_ref())
            .and_then(|(b, a)| {
                if b.partner_raw != Some(i) || a.team != b.team {
                    return None;
                }
                let raw_link = match (a.link_ds, b.link_ds) {
                    (Some(la), Some(lb)) => la.max(lb),
                    (Some(l), None) | (None, Some(l)) => l,
                    (None, None) => return None,
                };
                let shared_end = a.end_ds.max(b.end_ds);
                let shared_link = raw_link.max(a.start_ds).max(b.start_ds).min(shared_end);
                (a.start_ds < shared_end && b.start_ds < shared_end && shared_link < shared_end)
                    .then_some((shared_link, shared_end))
            });
        if let Some((shared_link, shared_end)) = valid_pair {
            if let Some(a) = cands[i].as_mut() {
                a.link_ds = Some(shared_link);
                a.end_ds = shared_end;
            }
            if let Some(b) = cands[a_p].as_mut() {
                b.link_ds = Some(shared_link);
                b.end_ds = shared_end;
            }
        } else {
            if let Some(a) = cands[i].as_mut() {
                a.partner_raw = None;
                a.link_ds = None;
            }
            if let Some(b) = cands.get_mut(a_p).and_then(|x| x.as_mut())
                && b.partner_raw == Some(i)
            {
                b.partner_raw = None;
                b.link_ds = None;
            }
        }
    }
    // Keep only non-degenerate doors (start_ds < end_ds), capped at MAX_DOORS.
    let mut kept: Vec<Cand> = cands
        .into_iter()
        .flatten()
        .filter(|c| c.start_ds < c.end_ds)
        .take(MAX_DOORS)
        .collect();
    let raw_to_new: BTreeMap<usize, u16> = kept
        .iter()
        .enumerate()
        .map(|(i, c)| (c.raw, i as u16))
        .collect();
    for c in &mut kept {
        if let Some(pr) = c.partner_raw
            && !raw_to_new.contains_key(&pr)
        {
            c.partner_raw = None;
            c.link_ds = None;
        }
    }
    kept.into_iter()
        .enumerate()
        .map(|(i, c)| {
            let partner = c.partner_raw.and_then(|pr| raw_to_new.get(&pr).copied());
            let link_ds = partner.and(c.link_ds);
            let seen = door_seen_intervals(
                obs.door_vision
                    .iter()
                    .filter(|v| v.door == c.raw)
                    .map(|v| (v.game, v.visible)),
                c.start_ds,
                c.end_ds.min(max_ds),
            );
            Doorway {
                id: i as u16,
                team: c.team.to_owned(),
                x: c.x,
                y: c.y,
                start_ds: c.start_ds,
                link_ds,
                end_ds: c.end_ds,
                partner,
                seen,
            }
        })
        .collect()
}
