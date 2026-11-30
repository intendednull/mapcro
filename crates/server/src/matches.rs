//! Match import (docs/research/match-replay.md, v1): `GET /api/matches/{id}` fetches a match's
//! metadata from deadlock-api.com, derives a compact timeline (positions at 1 s, health, deaths,
//! objectives, mid boss kills, souls samples) and caches it under `DATA_DIR/matches/<id>.json`.
//! Browsers never call the upstream: the CSP's `connect-src` is `'self'` (plus the desktop app's IPC channel only), users' addresses stay
//! private, and one cached copy serves a whole room.
//!
//! **Personal data:** a player is a team, a slot and a hero. Account ids in the upstream response
//! are never deserialised, so they can't be cached or returned. The metadata call carries no
//! display names (and no parameter to add them), so names aren't imported (operator: names only
//! if the match call already returns them).
//!
//! **Limits:** a global token bucket for upstream calls (well under deadlock-api's published
//! limits), a per-client limit on uncached imports, a timeout and a response size cap.

use crate::AppState;
use crate::api::{client_ip, client_key};
use crate::metrics::{ApiResult, Endpoint, MatchPath, Tier};
use axum::extract::{ConnectInfo, Path, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// deadlock-api.com, unless `MATCH_API_BASE` points elsewhere (tests run a local fake).
const DEFAULT_BASE: &str = "https://api.deadlock-api.com";

/// Settings from the environment, read once.
struct Settings {
    base: String,
    /// Upstream calls: bucket size and seconds per token.
    bucket: f64,
    refill_s: f64,
    /// Uncached imports per client per window.
    per_client: usize,
    window: Duration,
    max_bytes: u64,
    /// Byte cap of `DATA_DIR/matches` (summaries + previews; oldest go first past it, TD-17).
    max_cache_bytes: u64,
    timeout: Duration,
}

/// Byte cap of the match summary/preview cache (`MATCH_MAX_CACHE_BYTES`, default 512 MiB).
pub fn max_cache_bytes() -> u64 {
    settings().max_cache_bytes
}

/// deadlock-api's key, if the operator gave one: read once from the file `DEADLOCK_API_KEY_FILE`
/// names (never a value in the environment or the repo), sent as `X-API-KEY` on every call to
/// deadlock-api (its openapi.json's `api_key_header`). It raises the salts endpoint's
/// Steam-sourced limit (no-row lookups only) from 3 to 300 an hour. Absent by default; the value is never logged.
pub fn api_key() -> Option<&'static str> {
    static K: OnceLock<Option<String>> = OnceLock::new();
    K.get_or_init(|| {
        let path = std::env::var_os("DEADLOCK_API_KEY_FILE").filter(|p| !p.is_empty())?;
        match std::fs::read_to_string(&path) {
            Ok(k) if !k.trim().is_empty() && k.trim().bytes().all(|b| b.is_ascii_graphic()) => Some(k.trim().to_owned()),
            Ok(_) => {
                tracing::warn!("DEADLOCK_API_KEY_FILE holds no usable key; calling deadlock-api without one");
                None
            }
            Err(e) => {
                tracing::warn!(error = %e, "DEADLOCK_API_KEY_FILE unreadable; calling deadlock-api without a key");
                None
            }
        }
    })
    .as_deref()
}

/// A GET to deadlock-api, with the key when there is one.
pub fn api_get(
    agent: &ureq::Agent,
    url: &str,
) -> ureq::RequestBuilder<ureq::typestate::WithoutBody> {
    let r = agent.get(url);
    match api_key() {
        Some(k) => r.header("X-API-KEY", k),
        None => r,
    }
}

fn settings() -> &'static Settings {
    static S: OnceLock<Settings> = OnceLock::new();
    S.get_or_init(|| {
        let var = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
        let num = |k: &str, d: f64| var(k).and_then(|v| v.parse().ok()).unwrap_or(d);
        Settings {
            base: var("MATCH_API_BASE")
                .unwrap_or_else(|| DEFAULT_BASE.to_owned())
                .trim_end_matches('/')
                .to_owned(),
            // 5 at once, then one every 2 s: at most 30 a minute against their 100 per 10 s.
            bucket: num("MATCH_UPSTREAM_BURST", 5.0),
            refill_s: num("MATCH_UPSTREAM_REFILL_S", 2.0),
            per_client: num("MATCH_PER_CLIENT", 20.0) as usize,
            window: Duration::from_secs(num("MATCH_PER_CLIENT_WINDOW_S", 3600.0) as u64),
            // A 35-minute match is ~1.2 MB of JSON.
            max_bytes: num("MATCH_MAX_BYTES", (16 * 1024 * 1024) as f64) as u64,
            max_cache_bytes: var("MATCH_MAX_CACHE_BYTES")
                .and_then(|v| v.parse().ok())
                .unwrap_or(512 * 1024 * 1024),
            timeout: Duration::from_secs(num("MATCH_TIMEOUT_S", 20.0) as u64),
        }
    })
}

struct Limits {
    tokens: f64,
    at: Instant,
    clients: HashMap<IpAddr, Vec<Instant>>,
}

fn limits() -> &'static Mutex<Limits> {
    static L: OnceLock<Mutex<Limits>> = OnceLock::new();
    L.get_or_init(|| {
        Mutex::new(Limits {
            tokens: settings().bucket,
            at: Instant::now(),
            clients: HashMap::new(),
        })
    })
}

/// Take one upstream call for `client`, or say which limit refused it.
fn admit(client: IpAddr) -> Result<(), &'static str> {
    let s = settings();
    let mut l = limits().lock().unwrap_or_else(|p| p.into_inner());
    let now = Instant::now();
    let seen = l.clients.entry(client).or_default();
    seen.retain(|t| now.duration_since(*t) < s.window);
    if seen.len() >= s.per_client {
        return Err("rate_limited");
    }
    let refill = now.duration_since(l.at).as_secs_f64() / s.refill_s;
    l.tokens = (l.tokens + refill).min(s.bucket);
    l.at = now;
    if l.tokens < 1.0 {
        return Err("busy");
    }
    l.tokens -= 1.0;
    l.clients.entry(client).or_default().push(now);
    if l.clients.len() > 10_000 {
        l.clients
            .retain(|_, v| v.iter().any(|t| now.duration_since(*t) < s.window));
    }
    Ok(())
}

// ---- upstream shape (only what we use; account ids and names are never read) ----

#[derive(Deserialize)]
struct Upstream {
    match_info: MatchInfo,
}

#[derive(Deserialize)]
struct MatchInfo {
    duration_s: u32,
    start_time: u64,
    match_id: u64,
    #[serde(default)]
    players: Vec<Player>,
    #[serde(default)]
    objectives: Vec<Objective>,
    #[serde(default)]
    mid_boss: Vec<MidBoss>,
    match_paths: Option<Paths>,
    /// `ECitadelGameMode`, absent in older shapes (read as standard).
    #[serde(default)]
    game_mode: Option<i64>,
    /// The lobby team that won (0 Amber, 1 Sapphire), as `players[].team`.
    #[serde(default)]
    winning_team: Option<u32>,
}

#[derive(Deserialize)]
struct ModeOnly {
    match_info: ModeInfo,
}
#[derive(Deserialize)]
struct ModeInfo {
    /// `ECitadelGameMode`: 1 is the standard 6v6, 4 Street Brawl. Absent in older shapes.
    #[serde(default)]
    game_mode: Option<i64>,
}

/// Why a match's mode is refused (2026-11-08): our map, lanes and objectives describe only the
/// standard 6v6 mode. `None` for a standard match, or one whose metadata doesn't say.
pub fn mode_refusal(raw: &[u8]) -> Option<&'static str> {
    refusal_for(
        serde_json::from_slice::<ModeOnly>(raw)
            .ok()?
            .match_info
            .game_mode?,
    )
}

fn refusal_for(mode: i64) -> Option<&'static str> {
    match mode {
        mapcro_replay::STANDARD_GAME_MODE => None,
        mapcro_replay::STREET_BRAWL => Some(mapcro_replay::reason::BRAWL),
        _ => Some(mapcro_replay::reason::UNSUPPORTED_MODE),
    }
}

#[derive(Deserialize)]
struct Player {
    player_slot: u32,
    team: u32,
    hero_id: u32,
    /// Read only to look the player's public in-game name up, in memory, during the import; never
    /// stored, cached, logged or returned (operator's standing rule).
    #[serde(default)]
    account_id: Option<u64>,
    #[serde(default)]
    death_details: Vec<Death>,
    #[serde(default)]
    stats: Vec<Stat>,
    /// Shop items, and ability unlocks and upgrades (operator 2026-11-09: builds on summary
    /// matches too). Only the item's token and its times are read.
    #[serde(default)]
    items: Vec<Item>,
    /// The player's kills at the end (the scoreboard's), for the team's total in the preview.
    #[serde(default)]
    kills: Option<u32>,
}

/// One `items[]` entry (`CMsgMatchMetaDataContents.Items`).
#[derive(Deserialize)]
struct Item {
    #[serde(default)]
    game_time_s: u32,
    /// The item's or ability's CUtlStringToken, as the demo's ids (unverified on a payload; see
    /// docs/research/abilities-and-items.md §1).
    #[serde(default)]
    item_id: u32,
    /// 0 while it was kept.
    #[serde(default)]
    sold_time_s: u32,
    /// An ability's packed upgrade state (the demo's `m_nUpgradeInfo`); absent on shop items.
    #[serde(default)]
    upgrade_info: Option<u32>,
}

#[derive(Deserialize)]
struct Death {
    game_time_s: u32,
    #[serde(default)]
    death_pos: Option<Pos>,
    #[serde(default)]
    killer_player_slot: Option<u32>,
    /// How long the hero stayed dead: matches the path's zero-health run (130816395).
    #[serde(default)]
    death_duration_s: Option<u32>,
}

#[derive(Deserialize)]
struct Pos {
    x: f64,
    y: f64,
}

#[derive(Deserialize)]
struct Stat {
    time_stamp_s: u32,
    net_worth: u32,
}

#[derive(Deserialize)]
struct Objective {
    team_objective_id: u32,
    team: u32,
    #[serde(default)]
    destroyed_time_s: u32,
}

#[derive(Deserialize)]
struct MidBoss {
    #[serde(default)]
    team_killed: u32,
    destroyed_time_s: u32,
}

#[derive(Deserialize)]
struct Paths {
    x_resolution: f64,
    y_resolution: f64,
    #[serde(default)]
    paths: Vec<Path_>,
}

#[derive(Deserialize)]
struct Path_ {
    player_slot: u32,
    x_min: f64,
    x_max: f64,
    y_min: f64,
    y_max: f64,
    #[serde(default)]
    x_pos: Vec<f64>,
    #[serde(default)]
    y_pos: Vec<f64>,
    #[serde(default)]
    health: Vec<f64>,
}

// ---- the timeline we serve ----

#[derive(Serialize, Deserialize, Debug, PartialEq)]
pub struct Timeline {
    pub match_id: u64,
    pub start_time: u64,
    pub duration_s: u32,
    pub source: String,
    pub players: Vec<TimelinePlayer>,
    pub objectives: Vec<TimelineObjective>,
    pub mid_boss: Vec<TimelineMidBoss>,
    /// Players whose path clock drifted from the game clock and was re-anchored on deaths.
    pub reanchored: u32,
    /// Deaths (with killer and place when the match data has them), objectives, mid boss
    /// kills and big souls swings, in the replay timeline's shape (spec §6a, "Events").
    #[serde(default)]
    pub events: Vec<mapcro_replay::timeline::Event>,
    /// The match's `ECitadelGameMode` (standard when the metadata didn't say). A cache without
    /// it predates the mode refusal and is fetched again, so a Brawl match cached then is
    /// refused now rather than served (QA 2026-11-08).
    #[serde(default)]
    pub game_mode: Option<i64>,
    /// "amber" or "sapphire", when the metadata says. Absent in timelines cached before it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub winner: Option<String>,
    /// Each team's kills at the end, `[amber, sapphire]`, from the players' scoreboard kills,
    /// when every player has them. Absent in timelines cached before it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub team_kills: Option<[u32; 2]>,
    /// What this summary was derived with (`SUMMARY_FORMAT`). 0 (absent) in caches written
    /// before the stamp; one of those with a winner was written with format 1's fields.
    #[serde(default)]
    pub summary_format: u32,
}

/// The summary's derivation, stamped on each cached summary. A cached one below it is derived
/// again from a fresh metadata read, once a process (`Refreshed`), and served as it is meanwhile
/// or if that read fails. 1: the winner and team kills (acf63c3; previews need the winner).
pub const SUMMARY_FORMAT: u32 = 1;

#[derive(Serialize, Deserialize, Debug, PartialEq)]
pub struct TimelinePlayer {
    /// "amber" or "sapphire".
    pub team: String,
    /// 0..5 within the team, in the game's slot order.
    pub slot: u32,
    pub hero_id: u32,
    /// World units at each game second, 0..=duration; `null` while dead.
    pub x: Vec<Option<i32>>,
    pub y: Vec<Option<i32>>,
    /// Health percent at each game second.
    pub health: Vec<u8>,
    pub deaths: Vec<u32>,
    /// `[game second, net worth]`, every 3–5 minutes.
    pub souls: Vec<[u32; 2]>,
    /// `[died_s, back_s]` per death, from the match data's death durations (the replay
    /// timeline's `Player.respawn`). Absent in timelines cached before it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub respawn: Vec<[u32; 2]>,
    /// The player's public Steam name (deadlock-api's profiles), sanitised; absent if the lookup
    /// failed. Never an id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// `[t_ds, item_id, kind]` in the replay timeline's shape (`Player.items`): each buy, and its
    /// sale. The summary can't tell a sale from a component used up by an upgrade, so both are
    /// `ITEM_REMOVED`. Absent in timelines cached before it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub items: Vec<[u32; 3]>,
    /// `[second, ability_id, level]` (`Player.abilities`): the entries that carry an upgrade
    /// state. Absent in timelines cached before it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub abilities: Vec<[u32; 3]>,
}

/// A player's `items[]` as the replay timeline's `items` and `abilities`: in order, within the
/// match, capped as the replay timeline is.
fn builds(entries: &[Item], duration_s: u32) -> (Vec<[u32; 3]>, Vec<[u32; 3]>) {
    use mapcro_replay::timeline::{ITEM_BOUGHT, ITEM_REMOVED, MAX_ABILITY_CHANGES, MAX_ITEMS};
    let (mut items, mut abilities) = (Vec::new(), Vec::new());
    for e in entries.iter().filter(|e| e.item_id != 0) {
        let t = e.game_time_s.min(duration_s);
        match e.upgrade_info.filter(|i| *i != 0) {
            Some(info) => abilities.push([t, e.item_id, mapcro_replay::hero_data::level_of(info)]),
            None => {
                items.push([t * 10, e.item_id, ITEM_BOUGHT]);
                if e.sold_time_s > 0 {
                    items.push([
                        e.sold_time_s.clamp(t, duration_s) * 10,
                        e.item_id,
                        ITEM_REMOVED,
                    ]);
                }
            }
        }
    }
    items.sort_by_key(|i| i[0]);
    items.truncate(MAX_ITEMS);
    abilities.sort_by_key(|a| a[0]);
    abilities.truncate(MAX_ABILITY_CHANGES);
    (items, abilities)
}

#[derive(Serialize, Deserialize, Debug, PartialEq)]
pub struct TimelineObjective {
    /// The board's objective key, as the pack writes it (`walker:amber:lane1:1`).
    pub key: String,
    pub kind: String,
    pub team: String,
    pub lane: u32,
    pub destroyed_s: u32,
}

#[derive(Serialize, Deserialize, Debug, PartialEq)]
pub struct TimelineMidBoss {
    pub destroyed_s: u32,
    pub team_killed: String,
}

fn team_name(t: u32) -> &'static str {
    // Lobby team 0 starts at the Amber spawn (research §4; checked on two matches).
    if t == 0 { "amber" } else { "sapphire" }
}

/// Valve's objective lane numbers to our lane zipline numbers. Checked against two matches
/// (130816395, 130816450): at each destruction, the attacking team's heroes stand by our
/// `lane1` / `lane4` / `lane6` entity respectively. Lane 2 isn't on the current map.
fn our_lane(valve_lane: u32) -> Option<u32> {
    match valve_lane {
        1 => Some(1),
        3 => Some(4),
        4 => Some(6),
        _ => None,
    }
}

/// `ECitadelTeamObjective` to our entity kind, lane and key. `None` for the core (no entity)
/// and for lanes the map doesn't have.
pub fn objective_key(id: u32, team: u32) -> Option<(String, &'static str, u32)> {
    let t = team_name(team);
    let (kind, lane, indexed) = match id {
        1..=4 => ("guardian", our_lane(id)?, true),
        5..=8 => ("walker", our_lane(id - 4)?, true),
        12..=15 => ("base_guardian", our_lane(id - 11)?, false),
        // Shield generator 1 is the east shrine and 2 the west, for both teams (checked as above).
        10 => ("shrine", 6, true),
        11 => ("shrine", 1, true),
        9 => ("patron", 3, true),
        _ => return None,
    };
    // Base guardians are drawn one per pair, keyed without an index (web/src/map/model.ts).
    let key = if indexed {
        format!("{kind}:{t}:lane{lane}:1")
    } else {
        format!("{kind}:{t}:lane{lane}")
    };
    Some((key, kind, lane))
}

/// Completed zero-health runs at or under this length are in-place revives (Rejuvenator revives
/// produce 3-sample zero-health runs with no `death_details` entry across 108440637, 129738985,
/// and 134623152, while real deaths last ≥ 8 s). Runs truncated by the end of `health` are kept
/// regardless of length so late deaths near match end still anchor.
const REVIVE_RUN_MAX: usize = 4;

/// Path sample index for each game second, re-anchored on deaths: a death at game second `d`
/// shows as the first zero-health sample at index `d + 1` when the clocks agree. Returns the
/// mapping and whether any anchor moved by more than a sample.
fn anchors(deaths: &[u32], health: &[f64], duration: u32) -> (Vec<usize>, bool) {
    let mut starts: Vec<usize> = Vec::new();
    let mut i = 1;
    while i < health.len() {
        if health[i] == 0.0 && health[i - 1] != 0.0 {
            let s = i;
            while i < health.len() && health[i] == 0.0 {
                i += 1;
            }
            if i == health.len() || i - s > REVIVE_RUN_MAX {
                starts.push(s);
            }
        } else {
            i += 1;
        }
    }
    let mut sorted: Vec<u32> = deaths.to_vec();
    sorted.sort_unstable();
    sorted.dedup();
    let mut pts: Vec<(f64, f64)> = vec![(0.0, 0.0)];
    let mut next = 0;
    let mut drift = false;
    for d in sorted {
        let want = (d as usize).saturating_add(1);
        let prev_off = pts
            .last()
            .map_or(0, |&(t0, i0)| (i0 - t0).max(0.0) as usize);
        let max_start = want.saturating_add(prev_off).saturating_add(120);
        // The first real death run at or after the death, within two minutes of the running
        // drift, in order.
        if let Some(j) =
            (next..starts.len()).find(|&j| starts[j] + 1 >= want && starts[j] <= max_start)
        {
            let (t, idx) = (want as f64, starts[j] as f64);
            if t > pts.last().map_or(-1.0, |p| p.0) && idx >= pts.last().map_or(0.0, |p| p.1) {
                drift |= (idx - t).abs() > 1.0;
                pts.push((t, idx));
            }
            next = j + 1;
        }
    }
    let last = health.len().saturating_sub(1);
    let map = (0..=duration)
        .map(|s| {
            let t = s as f64;
            let k = pts.iter().rposition(|p| p.0 <= t).unwrap_or(0);
            let idx = match pts.get(k + 1) {
                Some(&(t1, i1)) => {
                    let (t0, i0) = pts[k];
                    i0 + (t - t0) * (i1 - i0) / (t1 - t0)
                }
                None => t + (pts[k].1 - pts[k].0),
            };
            (idx.round().max(0.0) as usize).min(last)
        })
        .collect();
    (map, drift)
}

/// The match's players' account ids by (team, slot), for the names lookup only.
fn accounts(raw: &[u8]) -> Vec<((String, u32), u64)> {
    let Ok(u) = serde_json::from_slice::<Upstream>(raw) else {
        return Vec::new();
    };
    let m = u.match_info;
    let mut out = Vec::new();
    for team in [0, 1] {
        let mut ps: Vec<&Player> = m.players.iter().filter(|p| p.team == team).collect();
        ps.sort_by_key(|p| p.player_slot);
        for (i, p) in ps.into_iter().enumerate() {
            if let Some(a) = p.account_id.filter(|a| *a > 0) {
                out.push(((team_name(team).to_owned(), i as u32), a));
            }
        }
    }
    out
}

#[derive(Deserialize)]
struct Profile {
    account_id: u64,
    personaname: String,
}

/// Public Steam names for the match's players, one batched call (deadlock-api
/// `/v1/players/steam`). Any failure means no names, never a failed import. Blocking.
fn names(raw: &[u8]) -> HashMap<(String, u32), String> {
    let accounts = accounts(raw);
    // One call per uncached import, so the import limits bound it too (their read limit is
    // 100 requests a second per address).
    if accounts.is_empty() {
        return HashMap::new();
    }
    let s = settings();
    let ids: Vec<String> = accounts.iter().map(|(_, a)| a.to_string()).collect();
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(s.timeout))
        .http_status_as_error(false)
        .max_redirects(0)
        .user_agent("mapcro (https://mapcro.dmgdeadlock.com)")
        .build()
        .into();
    let mut r = match api_get(
        &agent,
        &format!("{}/v1/players/steam?account_ids={}", s.base, ids.join(",")),
    )
    .call()
    {
        Ok(r) => r,
        Err(e) => {
            upstream(Endpoint::SteamProfiles, ApiResult::of_error(&e));
            return HashMap::new();
        }
    };
    if r.status().as_u16() != 200 {
        upstream(
            Endpoint::SteamProfiles,
            ApiResult::of_status(r.status().as_u16()),
        );
        return HashMap::new();
    }
    let profiles = match r
        .body_mut()
        .with_config()
        .limit(4 * 1024 * 1024)
        .read_json::<Vec<Profile>>()
    {
        Ok(p) => p,
        Err(e) => {
            upstream(Endpoint::SteamProfiles, ApiResult::of_error(&e));
            return HashMap::new();
        }
    };
    upstream(Endpoint::SteamProfiles, ApiResult::Ok);
    let by_id: HashMap<u64, &str> = profiles
        .iter()
        .map(|p| (p.account_id, p.personaname.as_str()))
        .collect();
    accounts
        .into_iter()
        .filter_map(|(slot, a)| {
            // deadlock-api answers in SteamID3 (32-bit) whichever form was asked.
            let name = by_id.get(&a).or_else(|| by_id.get(&(a & 0xffff_ffff)))?;
            Some((slot, mapcro_replay::timeline::clean_name(name)?))
        })
        .collect()
}

pub fn derive(raw: &[u8]) -> Result<Timeline, String> {
    let u: Upstream =
        serde_json::from_slice(raw).map_err(|e| format!("unexpected match shape: {e}"))?;
    let m = u.match_info;
    let paths = m.match_paths.as_ref().ok_or("no paths")?;
    let mut reanchored = 0;
    let mut slots: HashMap<u32, u32> = HashMap::new();
    for team in [0, 1] {
        let mut ps: Vec<u32> = m
            .players
            .iter()
            .filter(|p| p.team == team)
            .map(|p| p.player_slot)
            .collect();
        ps.sort_unstable();
        for (i, s) in ps.into_iter().enumerate() {
            slots.insert(s, i as u32);
        }
    }
    let mut players = Vec::new();
    for p in &m.players {
        let Some(path) = paths.paths.iter().find(|q| q.player_slot == p.player_slot) else {
            continue;
        };
        let deaths: Vec<u32> = p.death_details.iter().map(|d| d.game_time_s).collect();
        let (map, drift) = anchors(&deaths, &path.health, m.duration_s);
        reanchored += u32::from(drift);
        let n = path
            .x_pos
            .len()
            .min(path.y_pos.len())
            .min(path.health.len());
        let (mut x, mut y, mut health) = (Vec::new(), Vec::new(), Vec::new());
        for &i in &map {
            let alive = i < n && path.health[i] > 0.0;
            let h = if i < n {
                path.health[i].clamp(0.0, 100.0) as u8
            } else {
                0
            };
            health.push(h);
            if alive {
                // De-quantise with the path's own bounding box (research §1.2).
                x.push(Some(
                    (path.x_min + path.x_pos[i] / paths.x_resolution * (path.x_max - path.x_min))
                        .round() as i32,
                ));
                y.push(Some(
                    (path.y_min + path.y_pos[i] / paths.y_resolution * (path.y_max - path.y_min))
                        .round() as i32,
                ));
            } else {
                x.push(None);
                y.push(None);
            }
        }
        let (items, abilities) = builds(&p.items, m.duration_s);
        players.push(TimelinePlayer {
            team: team_name(p.team).to_owned(),
            slot: slots.get(&p.player_slot).copied().unwrap_or(0),
            hero_id: p.hero_id,
            x,
            y,
            health,
            deaths,
            souls: p
                .stats
                .iter()
                .map(|s| [s.time_stamp_s, s.net_worth])
                .collect(),
            respawn: respawns(&p.death_details, m.duration_s),
            name: None,
            items,
            abilities,
        });
    }
    players.sort_by(|a, b| (a.team.as_str(), a.slot).cmp(&(b.team.as_str(), b.slot)));
    let events = events(&m, &players, &slots);
    let objectives = m
        .objectives
        .iter()
        .filter(|o| o.destroyed_time_s > 0)
        .filter_map(|o| {
            let (key, kind, lane) = objective_key(o.team_objective_id, o.team)?;
            Some(TimelineObjective {
                key,
                kind: kind.to_owned(),
                team: team_name(o.team).to_owned(),
                lane,
                destroyed_s: o.destroyed_time_s,
            })
        })
        .collect();
    let mid_boss = m
        .mid_boss
        .iter()
        .filter(|b| b.destroyed_time_s > 0)
        .map(|b| TimelineMidBoss {
            destroyed_s: b.destroyed_time_s,
            team_killed: team_name(b.team_killed).to_owned(),
        })
        .collect();
    Ok(Timeline {
        match_id: m.match_id,
        start_time: m.start_time,
        duration_s: m.duration_s,
        source: "deadlock-api.com".to_owned(),
        players,
        objectives,
        mid_boss,
        reanchored,
        summary_format: SUMMARY_FORMAT,
        game_mode: Some(m.game_mode.unwrap_or(mapcro_replay::STANDARD_GAME_MODE)),
        winner: m
            .winning_team
            .filter(|t| *t <= 1)
            .map(|t| team_name(t).to_owned()),
        team_kills: (!m.players.is_empty() && m.players.iter().all(|p| p.kills.is_some())).then(
            || {
                let mut k = [0u32; 2];
                for p in &m.players {
                    if p.team <= 1 {
                        k[p.team as usize] += p.kills.unwrap_or(0);
                    }
                }
                k
            },
        ),
        events: {
            let mut e = events;
            for o in &objectives_for_events(&m) {
                e.push(o.clone());
            }
            let souls: Vec<(String, Vec<[u32; 2]>)> = players_souls(&m);
            e.extend(mapcro_replay::timeline::souls_swings(&souls, m.duration_s));
            e.sort_by(|a, b| (a.t, &a.kind).cmp(&(b.t, &b.kind)));
            e
        },
    })
}

/// `[died_s, back_s]` for each death the match data gives a duration for, in the shape the
/// replay timeline checks. `death_duration_s` is the dead run's length on the hero's path
/// (130816395: all 13 checked).
fn respawns(deaths: &[Death], duration_s: u32) -> Vec<[u32; 2]> {
    let mut sorted: Vec<&Death> = deaths.iter().collect();
    sorted.sort_by_key(|d| d.game_time_s);
    let mut out: Vec<[u32; 2]> = Vec::new();
    for d in sorted {
        let Some(dur) = d.death_duration_s.filter(|s| *s > 0 && *s <= 3600) else {
            continue;
        };
        let died = d.game_time_s.min(duration_s);
        if out.last().is_none_or(|l| l[0] < died) {
            // The paths show a death from the sample after it (`anchors`), and the hero back
            // the same sample later: so the countdown ends as the hero reappears.
            out.push([died, died + dur + 1]);
        }
    }
    out
}

fn site_xy(key: &str) -> (Option<i32>, Option<i32>) {
    mapcro_replay::map::current()
        .sites
        .iter()
        .find(|s| s.key == key || s.key.strip_suffix(":1") == Some(key))
        .filter(|s| s.world.len() >= 2)
        .map_or((None, None), |s| {
            (
                Some(s.world[0].round() as i32),
                Some(s.world[1].round() as i32),
            )
        })
}

/// Deaths, with the killer when the match data names one and the place it gives (else where the
/// hero was last seen on its path).
fn events(
    m: &MatchInfo,
    players: &[TimelinePlayer],
    slots: &HashMap<u32, u32>,
) -> Vec<mapcro_replay::timeline::Event> {
    use mapcro_replay::timeline::{Event, Who, event};
    let mut out = Vec::new();
    for p in &m.players {
        let team = team_name(p.team).to_owned();
        let slot = slots.get(&p.player_slot).copied().unwrap_or(0);
        let tp = players.iter().find(|q| q.team == team && q.slot == slot);
        for d in &p.death_details {
            let by = d
                .killer_player_slot
                .and_then(|k| m.players.iter().find(|q| q.player_slot == k))
                .map(|k| Who {
                    team: team_name(k.team).to_owned(),
                    slot: slots.get(&k.player_slot).copied().unwrap_or(0),
                    hero_id: k.hero_id,
                });
            let last = tp.and_then(|tp| {
                (0..=(d.game_time_s as usize).min(tp.x.len().saturating_sub(1)))
                    .rev()
                    .find_map(|i| Some((tp.x[i]?, tp.y[i]?)))
            });
            let (x, y) = match &d.death_pos {
                Some(pos) if pos.x.abs() <= 32768.0 && pos.y.abs() <= 32768.0 => {
                    (Some(pos.x.round() as i32), Some(pos.y.round() as i32))
                }
                _ => (last.map(|l| l.0), last.map(|l| l.1)),
            };
            out.push(Event {
                team: Some(team.clone()),
                slot: Some(slot),
                hero_id: Some(p.hero_id),
                by,
                x,
                y,
                ..event(d.game_time_s.min(m.duration_s), "death")
            });
        }
    }
    for b in m.mid_boss.iter().filter(|b| b.destroyed_time_s > 0) {
        let (x, y) = site_xy("mid_boss:neutral:lane0:1");
        out.push(Event {
            team: Some(team_name(b.team_killed).to_owned()),
            key: Some("mid_boss:neutral:lane0:1".into()),
            x,
            y,
            ..event(b.destroyed_time_s.min(m.duration_s), "mid_boss")
        });
    }
    out
}

fn objectives_for_events(m: &MatchInfo) -> Vec<mapcro_replay::timeline::Event> {
    m.objectives
        .iter()
        .filter(|o| o.destroyed_time_s > 0)
        .filter_map(|o| {
            let (key, _, _) = objective_key(o.team_objective_id, o.team)?;
            let (x, y) = site_xy(&key);
            Some(mapcro_replay::timeline::Event {
                team: Some(team_name(o.team).to_owned()),
                key: Some(key),
                x,
                y,
                ..mapcro_replay::timeline::event(o.destroyed_time_s.min(m.duration_s), "objective")
            })
        })
        .collect()
}

fn players_souls(m: &MatchInfo) -> Vec<(String, Vec<[u32; 2]>)> {
    m.players
        .iter()
        .map(|p| {
            (
                team_name(p.team).to_owned(),
                p.stats
                    .iter()
                    .map(|s| [s.time_stamp_s, s.net_worth])
                    .collect(),
            )
        })
        .collect()
}

fn err(status: StatusCode, code: &str) -> Response {
    (status, axum::Json(serde_json::json!({ "error": code }))).into_response()
}

fn json(bytes: Vec<u8>) -> Response {
    (
        [
            (header::CONTENT_TYPE, "application/json"),
            (header::CACHE_CONTROL, "private, max-age=3600"),
        ],
        bytes,
    )
        .into_response()
}

enum Fetched {
    Ok(Vec<u8>),
    NotFound,
    Limited,
    /// No usable answer, and how it went wrong.
    Down(ApiResult),
    TooLarge,
}

/// Count a call to deadlock-api by how it ended, and log the ones that went wrong.
pub fn upstream(endpoint: Endpoint, result: ApiResult) {
    use crate::metrics::Label;
    crate::metrics::get()
        .deadlock_api_calls
        .inc((endpoint, result));
    // A 404 is an answer (the match isn't there yet), not trouble.
    if !matches!(result, ApiResult::Ok | ApiResult::NotFound) {
        use crate::metrics::failures::Part::Word;
        crate::metrics::failures::record(
            crate::metrics::failures::FailureKind::Upstream,
            result.as_str(),
            &[
                Word("deadlock-api"),
                Word(endpoint.as_str()),
                Word(result.as_str()),
            ],
        );
    }
}

/// The metadata call, counted when it fails; a body that arrives is counted once it's read
/// (`ok`, or `shape` if it isn't what we expect).
fn fetch(id: &str) -> Fetched {
    let f = fetch_metadata(id);
    let failed = match &f {
        Fetched::Ok(_) => None,
        Fetched::NotFound => Some(ApiResult::NotFound),
        Fetched::Limited => Some(ApiResult::RateLimited),
        Fetched::TooLarge => Some(ApiResult::TooLarge),
        Fetched::Down(r) => Some(*r),
    };
    if let Some(r) = failed {
        upstream(Endpoint::Metadata, r);
    }
    f
}

fn fetch_metadata(id: &str) -> Fetched {
    let s = settings();
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(s.timeout))
        .http_status_as_error(false)
        .user_agent("mapcro (https://mapcro.dmgdeadlock.com)")
        .build()
        .into();
    let url = format!("{}/v1/matches/{id}/metadata?disable_steam=true", s.base);
    let mut r = match api_get(&agent, &url).call() {
        Ok(r) => r,
        Err(e) => {
            tracing::warn!(error = %e, "match upstream unreachable");
            return Fetched::Down(ApiResult::of_error(&e));
        }
    };
    match r.status().as_u16() {
        200 => {}
        404 => return Fetched::NotFound,
        429 => return Fetched::Limited,
        code => {
            tracing::warn!(code, "match upstream refused");
            return Fetched::Down(ApiResult::of_status(code));
        }
    }
    match r.body_mut().with_config().limit(s.max_bytes).read_to_vec() {
        Ok(b) => Fetched::Ok(b),
        Err(ureq::Error::BodyExceedsLimit(_)) => Fetched::TooLarge,
        Err(e) => {
            tracing::warn!(error = %e, "match upstream body");
            Fetched::Down(ApiResult::of_error(&e))
        }
    }
}

/// What a cached timeline must carry to be served as it is.
#[derive(Deserialize)]
struct CachedHead {
    events: Option<serde::de::IgnoredAny>,
    game_mode: Option<i64>,
    winner: Option<serde::de::IgnoredAny>,
    #[serde(default)]
    summary_format: u32,
}

impl CachedHead {
    /// The format it was derived with: unstamped caches with a winner are format 1's.
    fn format(&self) -> u32 {
        if self.summary_format == 0 && self.winner.is_some() {
            1
        } else {
            self.summary_format
        }
    }
}

/// Matches whose summary was below `SUMMARY_FORMAT` and was read again (or tried), so it isn't
/// again this process (a restart allows one more try).
fn refreshed() -> &'static Mutex<std::collections::HashSet<String>> {
    static R: OnceLock<Mutex<std::collections::HashSet<String>>> = OnceLock::new();
    R.get_or_init(Mutex::default)
}

fn cache_path(app: &AppState, id: &str) -> PathBuf {
    app.config
        .data_dir
        .join("matches")
        .join(format!("{id}.json"))
}

/// A match refused for its mode keeps the reason here (a few bytes), so it isn't fetched again
/// and a board can't attach it.
fn refused_path(app: &AppState, id: &str) -> PathBuf {
    app.config
        .data_dir
        .join("matches")
        .join(format!("{id}.refused"))
}

/// The match's start and end (unix seconds) from its cached metadata, if it's cached.
pub async fn cached_span(app: &AppState, id: &str) -> Option<(u64, u64)> {
    #[derive(Deserialize)]
    struct Span {
        start_time: u64,
        #[serde(default)]
        duration_s: u64,
    }
    let bytes = tokio::fs::read(cache_path(app, id)).await.ok()?;
    let s = serde_json::from_slice::<Span>(&bytes).ok()?;
    Some((s.start_time, s.start_time.saturating_add(s.duration_s)))
}

/// The reason a match was refused for its mode, if it was.
pub async fn refused(app: &AppState, id: &str) -> Option<&'static str> {
    let said = tokio::fs::read(refused_path(app, id)).await.ok()?;
    [
        mapcro_replay::reason::BRAWL,
        mapcro_replay::reason::UNSUPPORTED_MODE,
    ]
    .into_iter()
    .find(|r| r.as_bytes() == said.trim_ascii())
}

/// Remember a mode refusal. Only the metadata says so: a replay is untrusted, and a crafted one
/// must not lock a standard match out of every board.
pub async fn remember_refusal(app: &AppState, id: &str, why: &'static str) {
    let path = refused_path(app, id);
    if tokio::task::spawn_blocking(move || write_cache(&path, why.as_bytes()))
        .await
        .map_or(true, |r| r.is_err())
    {
        tracing::warn!(match_id = id, "mode refusal not written");
    }
}

/// Write the cache file atomically: a temporary file in the same directory, then a rename.
fn write_cache(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    let dir = path
        .parent()
        .ok_or_else(|| std::io::Error::other("no parent"))?;
    std::fs::create_dir_all(dir)?;
    let mut rnd = [0u8; 8];
    getrandom::fill(&mut rnd).map_err(|e| std::io::Error::other(e.to_string()))?;
    let tmp = dir.join(format!(
        ".{}.{:x}.tmp",
        path.file_name().and_then(|f| f.to_str()).unwrap_or("m"),
        u64::from_le_bytes(rnd)
    ));
    std::fs::write(&tmp, bytes)?;
    std::fs::rename(&tmp, path)
}

/// Past the match cache's byte cap, evict the oldest `.json` / `.preview.json` files first
/// (matching `replays/cache.rs::trim_cache`, TD-17). Mode `.refused` markers (~10 bytes each)
/// and hidden in-flight `.tmp` files are preserved; when a summary `<id>.json` is evicted, its
/// companion `<id>.preview.json` goes with it.
fn trim_cache(dir: &std::path::Path, max: u64) {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return;
    };
    let mut total: u64 = 0;
    let mut evictable: Vec<(std::time::SystemTime, u64, PathBuf)> = Vec::new();
    for e in rd.flatten() {
        let name = e.file_name();
        let Some(name) = name.to_str() else { continue };
        if name.starts_with('.') {
            continue;
        }
        let Ok(meta) = e.metadata() else { continue };
        if !meta.is_file() {
            continue;
        }
        let len = meta.len();
        total = total.saturating_add(len);
        if name.ends_with(".json") {
            let mtime = meta.modified().unwrap_or(std::time::SystemTime::UNIX_EPOCH);
            evictable.push((mtime, len, e.path()));
        }
    }
    if total <= max {
        return;
    }
    evictable.sort();
    let mut removed: std::collections::HashSet<PathBuf> = std::collections::HashSet::new();
    for (_, len, path) in evictable {
        if total <= max {
            break;
        }
        if removed.contains(&path) {
            continue;
        }
        if std::fs::remove_file(&path).is_ok() {
            total = total.saturating_sub(len);
            removed.insert(path.clone());
            // When evicting `<id>.json`, remove its companion `<id>.preview.json` together.
            if let Some(stem) = path
                .file_name()
                .and_then(|f| f.to_str())
                .and_then(|n| n.strip_suffix(".json"))
                .filter(|s| !s.ends_with(".preview"))
            {
                let preview = dir.join(format!("{stem}.preview.json"));
                if !removed.contains(&preview)
                    && let Ok(pm) = std::fs::metadata(&preview)
                    && std::fs::remove_file(&preview).is_ok()
                {
                    total = total.saturating_sub(pm.len());
                    removed.insert(preview);
                }
            }
        }
    }
}

/// Write a match cache file atomically and trim the cache directory if over cap.
fn write_and_trim(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    write_cache(path, bytes)?;
    if let Some(dir) = path.parent() {
        trim_cache(dir, max_cache_bytes());
    }
    Ok(())
}

pub fn valid_id(id: &str) -> bool {
    (1..=12).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_digit()) && !id.starts_with('0')
}

pub async fn get(
    State(app): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Response {
    match summary(&app, peer, &headers, &id, Use::Open).await {
        Ok(bytes) => json(bytes),
        Err(r) => r,
    }
}

/// Who asks for a match's summary: an open (counted as one), or a replay picker's preview card,
/// which holds back while deadlock-api is limiting us (`preview_held`).
#[derive(Clone, Copy, PartialEq, Eq)]
enum Use {
    Open,
    Preview,
}

/// After the metadata call says 429, previews don't ask it for this long (opens still do).
const PREVIEW_HOLD: Duration = Duration::from_secs(60);

fn preview_hold() -> &'static Mutex<Option<Instant>> {
    static H: OnceLock<Mutex<Option<Instant>>> = OnceLock::new();
    H.get_or_init(|| Mutex::new(None))
}

fn preview_held() -> bool {
    preview_hold()
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .is_some_and(|until| Instant::now() < until)
}

/// The match's summary timeline (JSON), from the cache or fetched (the per-client and global
/// limits apply either way), or the error response.
#[allow(
    clippy::result_large_err,
    reason = "the error is the response itself, made once per request"
)]
async fn summary(
    app: &AppState,
    peer: SocketAddr,
    headers: &HeaderMap,
    id: &str,
    by: Use,
) -> Result<Vec<u8>, Response> {
    let (app, id) = (app.clone(), id.to_owned());
    let opened = |path: MatchPath| {
        if by == Use::Open {
            crate::metrics::get()
                .matches_opened
                .inc((Tier::Summary, path));
        }
    };
    if !valid_id(&id) {
        return Err(err(StatusCode::BAD_REQUEST, "bad_id"));
    }
    if let Some(why) = refused(&app, &id).await {
        return Err(err(StatusCode::UNPROCESSABLE_ENTITY, why));
    }
    let path = cache_path(&app, &id);
    // A cache is served only if it has events and says its mode, and the mode is standard. One
    // written before either existed is fetched again, once: the fresh one has both, or the
    // match is refused (production kept Brawl matches cached before the refusal, QA 2026-11-08).
    // One below `SUMMARY_FORMAT` is derived again once a process, and kept if that fails.
    let mut old = None;
    if let Ok(bytes) = tokio::fs::read(&path).await
        && let Ok(head) = serde_json::from_slice::<CachedHead>(&bytes)
        && head.events.is_some()
        && let Some(mode) = head.game_mode
    {
        if let Some(why) = refusal_for(mode) {
            remember_refusal(&app, &id, why).await;
            return Err(err(StatusCode::UNPROCESSABLE_ENTITY, why));
        }
        if head.format() >= SUMMARY_FORMAT
            || refreshed()
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .contains(&id)
        {
            opened(MatchPath::Cached);
            return Ok(bytes);
        }
        old = Some(bytes);
    }
    // The old summary, when there is one, instead of an error.
    let or_old = |e: Response| match &old {
        Some(bytes) => {
            opened(MatchPath::Cached);
            Ok(bytes.clone())
        }
        None => Err(e),
    };
    if by == Use::Preview && preview_held() {
        return or_old(err(StatusCode::TOO_MANY_REQUESTS, "upstream_limited"));
    }
    match admit(client_key(client_ip(peer, headers))) {
        Ok(()) => {}
        Err(code) => return or_old(err(StatusCode::TOO_MANY_REQUESTS, code)),
    }
    if old.is_some() {
        refreshed()
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .insert(id.clone());
    }
    let fetch_id = id.clone();
    let fetched = match tokio::task::spawn_blocking(move || fetch(&fetch_id)).await {
        Ok(f) => f,
        Err(_) => return or_old(err(StatusCode::INTERNAL_SERVER_ERROR, "internal")),
    };
    let raw = match fetched {
        Fetched::Ok(b) => b,
        Fetched::NotFound => return or_old(err(StatusCode::NOT_FOUND, "not_found")),
        Fetched::Limited => {
            *preview_hold().lock().unwrap_or_else(|p| p.into_inner()) =
                Some(Instant::now() + PREVIEW_HOLD);
            return or_old(err(StatusCode::TOO_MANY_REQUESTS, "upstream_limited"));
        }
        Fetched::Down(_) => return or_old(err(StatusCode::BAD_GATEWAY, "upstream_down")),
        Fetched::TooLarge => return or_old(err(StatusCode::BAD_GATEWAY, "too_large")),
    };
    if let Some(why) = mode_refusal(&raw) {
        upstream(Endpoint::Metadata, ApiResult::Ok);
        tracing::info!(match_id = id, why, "match refused for its mode");
        remember_refusal(&app, &id, why).await;
        let _ = tokio::fs::remove_file(&path).await;
        return Err(err(StatusCode::UNPROCESSABLE_ENTITY, why));
    }
    let timeline = match tokio::task::spawn_blocking(move || {
        derive(&raw).map(|mut t| {
            let found = names(&raw);
            for p in &mut t.players {
                p.name = found.get(&(p.team.clone(), p.slot)).cloned();
            }
            t
        })
    })
    .await
    {
        Ok(Ok(t)) => t,
        Ok(Err(e)) => {
            tracing::warn!(error = e, "match not understood");
            upstream(Endpoint::Metadata, ApiResult::Shape);
            return or_old(err(StatusCode::BAD_GATEWAY, "upstream_shape"));
        }
        Err(_) => return or_old(err(StatusCode::INTERNAL_SERVER_ERROR, "internal")),
    };
    if timeline.match_id.to_string() != id {
        upstream(Endpoint::Metadata, ApiResult::Shape);
        return or_old(err(StatusCode::BAD_GATEWAY, "upstream_shape"));
    }
    upstream(Endpoint::Metadata, ApiResult::Ok);
    let bytes = match serde_json::to_vec(&timeline) {
        Ok(b) => b,
        Err(_) => return or_old(err(StatusCode::INTERNAL_SERVER_ERROR, "internal")),
    };
    let to_write = bytes.clone();
    let reanchored = timeline.reanchored;
    match tokio::task::spawn_blocking(move || write_and_trim(&path, &to_write)).await {
        Ok(Ok(())) => tracing::info!(match_id = id, reanchored, "match imported"),
        _ => tracing::warn!(match_id = id, "match cache not written"),
    }
    opened(MatchPath::Fetched);
    let _ = tokio::fs::remove_file(preview_path(&app, &id)).await;
    Ok(bytes)
}

// ---- the replay picker's preview card (spec §6a, "Previews") ----

/// Shared preview card shape (`mapcro_replay::preview`): who played (heroes by slot), the score
/// and the winner. Derived from the summary timeline, so it carries no names, no ids and no build.
pub use mapcro_replay::preview::{Preview, PreviewTeam};

/// The preview of a summary timeline.
pub fn preview_of(t: &Timeline) -> Preview {
    let teams = ["amber", "sapphire"]
        .iter()
        .enumerate()
        .map(|(i, team)| {
            let mine: Vec<&TimelinePlayer> = t.players.iter().filter(|p| p.team == *team).collect();
            let mut heroes: Vec<[u32; 2]> = mine.iter().map(|p| [p.slot, p.hero_id]).collect();
            heroes.sort_unstable();
            let deaths_of_other = t
                .players
                .iter()
                .filter(|p| p.team != *team)
                .map(|p| p.deaths.len() as u32)
                .sum();
            PreviewTeam {
                team: (*team).to_owned(),
                heroes,
                kills: t.team_kills.map_or(deaths_of_other, |k| k[i]),
                souls: mine
                    .iter()
                    .filter_map(|p| p.souls.last().map(|s| s[1]))
                    .sum(),
            }
        })
        .collect();
    Preview {
        match_id: t.match_id,
        start_time: t.start_time,
        duration_s: t.duration_s,
        game_mode: t.game_mode.unwrap_or(mapcro_replay::STANDARD_GAME_MODE),
        winner: t.winner.clone(),
        teams,
        build: None,
    }
}

fn preview_path(app: &AppState, id: &str) -> PathBuf {
    app.config
        .data_dir
        .join("matches")
        .join(format!("{id}.preview.json"))
}

/// `GET /api/matches/{id}/preview`: the match's preview card, cached beside its summary. An
/// uncached match goes the same way as opening it (the same limits, and the summary is cached
/// for the open that follows); while deadlock-api is limiting us, previews don't ask it. A
/// cached card without a winner is made again from the summary, which re-derives itself once if
/// it predates the winner (`SUMMARY_FORMAT`).
pub async fn preview(
    State(app): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Response {
    #[derive(Deserialize)]
    struct Winner {
        winner: Option<String>,
    }
    if !valid_id(&id) {
        return err(StatusCode::BAD_REQUEST, "bad_id");
    }
    let path = preview_path(&app, &id);
    if refused(&app, &id).await.is_none()
        && let Ok(bytes) = tokio::fs::read(&path).await
        && serde_json::from_slice::<Winner>(&bytes).is_ok_and(|w| w.winner.is_some())
    {
        return json(bytes);
    }
    let bytes = match summary(&app, peer, &headers, &id, Use::Preview).await {
        Ok(b) => b,
        Err(r) => return r,
    };
    let derived = tokio::task::spawn_blocking(move || {
        serde_json::from_slice::<Timeline>(&bytes)
            .ok()
            .and_then(|t| serde_json::to_vec(&preview_of(&t)).ok())
    })
    .await;
    let Ok(Some(out)) = derived else {
        return err(StatusCode::INTERNAL_SERVER_ERROR, "internal");
    };
    let to_write = out.clone();
    if tokio::task::spawn_blocking(move || write_and_trim(&path, &to_write))
        .await
        .map_or(true, |r| r.is_err())
    {
        tracing::warn!(match_id = id, "match preview not written");
    }
    json(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_are_digits_of_sane_length() {
        assert!(valid_id("130816395"));
        for bad in ["", "0123", "12a", "1234567890123", "../etc", "1 2"] {
            assert!(!valid_id(bad), "{bad}");
        }
    }

    #[test]
    fn objective_ids_map_to_our_keys() {
        assert_eq!(
            objective_key(1, 0).map(|k| k.0),
            Some("guardian:amber:lane1:1".into())
        );
        assert_eq!(
            objective_key(3, 1).map(|k| k.0),
            Some("guardian:sapphire:lane4:1".into())
        );
        assert_eq!(
            objective_key(8, 0).map(|k| k.0),
            Some("walker:amber:lane6:1".into())
        );
        assert_eq!(
            objective_key(14, 1).map(|k| k.0),
            Some("base_guardian:sapphire:lane4".into())
        );
        assert_eq!(
            objective_key(10, 0).map(|k| k.0),
            Some("shrine:amber:lane6:1".into())
        );
        assert_eq!(
            objective_key(11, 1).map(|k| k.0),
            Some("shrine:sapphire:lane1:1".into())
        );
        assert_eq!(
            objective_key(9, 1).map(|k| k.0),
            Some("patron:sapphire:lane3:1".into())
        );
        assert_eq!(objective_key(0, 0), None); // the core has no entity
        assert_eq!(objective_key(2, 0), None); // no lane 2 on the current map
    }

    #[test]
    fn events_from_the_metadata() {
        let raw = serde_json::json!({ "match_info": {
            "duration_s": 600, "start_time": 1, "match_id": 5,
            "players": [
                { "player_slot": 1, "team": 0, "hero_id": 7, "death_details": [{ "game_time_s": 30, "death_pos": { "x": 100.4, "y": -50.0, "z": 0.0 }, "killer_player_slot": 2 }, { "game_time_s": 2 }], "stats": [{ "time_stamp_s": 180, "net_worth": 9000 }] },
                { "player_slot": 2, "team": 1, "hero_id": 9, "stats": [{ "time_stamp_s": 180, "net_worth": 1000 }] }
            ],
            "objectives": [{ "team_objective_id": 5, "team": 0, "destroyed_time_s": 300 }],
            "mid_boss": [{ "team_killed": 1, "destroyed_time_s": 400 }],
            "match_paths": { "x_resolution": 100.0, "y_resolution": 100.0, "paths": [
                { "player_slot": 1, "x_min": 0.0, "x_max": 100.0, "y_min": 0.0, "y_max": 100.0, "x_pos": [10.0, 20.0, 30.0], "y_pos": [10.0, 20.0, 30.0], "health": [100.0, 100.0, 100.0] }
            ] }
        }});
        let t = derive(&serde_json::to_vec(&raw).expect("json")).expect("timeline");
        let got: Vec<(u32, &str, Option<i32>)> = t
            .events
            .iter()
            .map(|e| (e.t, e.kind.as_str(), e.x))
            .collect();
        // Second 2 has no place in the data: where the path last saw the hero.
        assert_eq!(
            got,
            [
                (2, "death", Some(30)),
                (30, "death", Some(100)),
                (180, "souls_swing", None),
                (300, "objective", Some(-6272)),
                (400, "mid_boss", Some(0))
            ]
        );
        let by = t.events[1].by.as_ref().expect("killer");
        assert_eq!((by.team.as_str(), by.slot, by.hero_id), ("sapphire", 0, 9));
        assert_eq!(t.events[4].team.as_deref(), Some("sapphire"));
        assert_eq!(t.events[3].key.as_deref(), Some("walker:amber:lane1:1"));
    }

    #[test]
    fn builds_from_the_metadata_items() {
        use mapcro_replay::timeline::{ITEM_BOUGHT as B, ITEM_REMOVED as R};
        let raw = serde_json::json!({ "match_info": {
            "duration_s": 600, "start_time": 1, "match_id": 5,
            "players": [{ "player_slot": 1, "team": 0, "hero_id": 7, "account_id": 123, "items": [
                { "game_time_s": 300, "item_id": 22, "upgrade_id": 9, "flags": 1 },
                { "game_time_s": 10, "item_id": 11, "sold_time_s": 400, "imbued_ability_id": 3 },
                { "game_time_s": 0, "item_id": 44, "upgrade_info": 196_608 },
                { "game_time_s": 700, "item_id": 55, "sold_time_s": 900 },
                { "game_time_s": 20, "item_id": 0 }
            ] }],
            "match_paths": { "x_resolution": 100.0, "y_resolution": 100.0, "paths": [
                { "player_slot": 1, "x_min": 0.0, "x_max": 100.0, "y_min": 0.0, "y_max": 100.0, "x_pos": [10.0], "y_pos": [10.0], "health": [100.0] }
            ] }
        }});
        let t = derive(&serde_json::to_vec(&raw).expect("json")).expect("timeline");
        let p = &t.players[0];
        // Bought, gone at its sell time; past the end held to the end; the ability's tiers.
        assert_eq!(
            p.items,
            [
                [100, 11, B],
                [3000, 22, B],
                [4000, 11, R],
                [6000, 55, B],
                [6000, 55, R]
            ]
        );
        assert_eq!(p.abilities, [[0, 44, 2]]);
        let json = String::from_utf8(serde_json::to_vec(&t).expect("json")).expect("utf8");
        assert!(
            !json.contains("123") && !json.contains("account"),
            "no account id: {json}"
        );
        // A cached timeline from before builds still loads.
        let mut v = serde_json::to_value(&t).expect("value");
        v["players"][0]
            .as_object_mut()
            .expect("player")
            .remove("items");
        assert!(
            serde_json::from_value::<Timeline>(v)
                .expect("loads")
                .players[0]
                .items
                .is_empty()
        );
    }

    #[test]
    fn deaths_re_anchor_a_drifting_path() {
        // The path runs 5 samples late after second 20: a death at 30 shows at index 36, not 31.
        let mut health = vec![100.0; 80];
        for h in health.iter_mut().take(41).skip(36) {
            *h = 0.0;
        }
        let (map, drift) = anchors(&[30], &health, 70);
        assert!(drift);
        assert_eq!(map[0], 0);
        assert_eq!(map[31], 36); // the death lines up
        assert_eq!(map[60], 65); // and the offset holds after it
        let (_, clean) = anchors(&[35], &health, 70);
        assert!(!clean);
    }

    #[test]
    fn anchors_skips_in_place_revives_handles_unsorted_and_tracks_cumulative_drift() {
        // Unsorted + duplicate deaths, a 3 s Rejuvenator revive right before a drifted death,
        // and cumulative drift growing past 120 s (to +140 s) by the second death.
        let mut health = vec![100.0; 700];
        // Death 1 at t=100 (want 101) drifted +80 -> real 15 s zero run at 181..196.
        // A 3 s Rejuvenator revive at t=95 -> zero run at 175..178 (inside [100, 221]) must be skipped.
        for h in health.iter_mut().take(178).skip(175) {
            *h = 0.0;
        }
        for h in health.iter_mut().take(196).skip(181) {
            *h = 0.0;
        }
        // Death 2 at t=300 (want 301) drifted +140 -> real 20 s zero run at 441..461.
        for h in health.iter_mut().take(461).skip(441) {
            *h = 0.0;
        }
        // Pass unsorted with a duplicate timestamp.
        let (map, drift) = anchors(&[300, 100, 100], &health, 500);
        assert!(drift);
        assert_eq!(map[101], 181, "matched real death run, skipping 3 s revive");
        assert_eq!(map[301], 441, "matched cumulative +140 s drift");
        assert_eq!(map[400], 540, "holds +140 s offset after final death");

        // A short death truncated by the end of the path (2 s left) is still anchored.
        let mut tail = vec![100.0; 65];
        tail[63] = 0.0;
        tail[64] = 0.0;
        let (tail_map, tail_drift) = anchors(&[50], &tail, 60);
        assert!(tail_drift);
        assert_eq!(tail_map[51], 63);

        // Empty health path and 0-death path stay within bounds without panicking.
        let (empty_map, empty_drift) = anchors(&[10], &[], 5);
        assert!(!empty_drift);
        assert_eq!(empty_map, vec![0; 6]);
        let (zero_map, zero_drift) = anchors(&[], &[100.0; 20], 10);
        assert!(!zero_drift);
        assert_eq!(zero_map[10], 10);
    }

    #[test]
    fn trim_cache_evicts_oldest_json_and_companion_preview_and_keeps_refused() {
        let dir = tempfile::tempdir().expect("tempdir");
        let p = dir.path();
        // Write oldest match (summary + preview), a refused marker, a hidden temp file, and a newer match.
        std::fs::write(p.join("100.json"), vec![b'a'; 600]).expect("100.json");
        std::fs::write(p.join("100.preview.json"), vec![b'p'; 100]).expect("100.preview.json");
        std::fs::write(p.join("999.refused"), b"brawl").expect("refused");
        std::fs::write(p.join(".inflight.tmp"), vec![b't'; 500]).expect("tmp");
        // Ensure distinct mtime for the newer match.
        std::thread::sleep(Duration::from_millis(20));
        std::fs::write(p.join("200.json"), vec![b'b'; 600]).expect("200.json");
        std::fs::write(p.join("200.preview.json"), vec![b'q'; 100]).expect("200.preview.json");

        // Total non-hidden = 600 + 100 + 5 + 600 + 100 = 1405. Cap at 800 -> evicts 100.json + 100.preview.json (leaving 705).
        trim_cache(p, 800);
        assert!(!p.join("100.json").exists(), "oldest summary evicted");
        assert!(
            !p.join("100.preview.json").exists(),
            "companion preview evicted with its summary"
        );
        assert!(p.join("200.json").exists(), "newer summary kept");
        assert!(p.join("200.preview.json").exists(), "newer preview kept");
        assert!(p.join("999.refused").exists(), "refused marker preserved");
        assert!(p.join(".inflight.tmp").exists(), "hidden tmp preserved");
    }

    #[test]
    fn preview_of_shares_replay_shape_and_omits_absent_build() {
        let mut t: Timeline = serde_json::from_value(serde_json::json!({
            "format": 1,
            "source": "summary",
            "match_id": 129_738_985_u64,
            "start_time": 1_700_000_000_u64,
            "duration_s": 2640,
            "winner": "amber",
            "game_mode": 1,
            "team_kills": [39, 35],
            "players": [
                {
                    "slot": 0, "team": "amber", "hero_id": 6,
                    "x": [], "y": [], "z": [], "alive": [], "health": [], "ult": [],
                    "souls": [[2640, 29000]], "deaths": []
                },
                {
                    "slot": 0, "team": "sapphire", "hero_id": 13,
                    "x": [], "y": [], "z": [], "alive": [], "health": [], "ult": [],
                    "souls": [[2640, 27000]], "deaths": []
                }
            ],
            "objectives": [],
            "mid_boss": [],
            "reanchored": 0,
            "events": []
        }))
        .expect("timeline");
        let p = preview_of(&t);
        assert_eq!(p.build, None);
        let wire = serde_json::to_value(&p).expect("json");
        assert_eq!(
            wire,
            serde_json::json!({
                "match_id": 129_738_985_u64,
                "start_time": 1_700_000_000_u64,
                "duration_s": 2640,
                "game_mode": 1,
                "winner": "amber",
                "teams": [
                    { "team": "amber", "heroes": [[0, 6]], "kills": 39, "souls": 29000 },
                    { "team": "sapphire", "heroes": [[0, 13]], "kills": 35, "souls": 27000 }
                ]
            })
        );
        // Round-trips even if a caller passes a local preview carrying `build`.
        t.team_kills = None;
        let with_build: Preview = serde_json::from_value(serde_json::json!({
            "match_id": 129_738_985_u64,
            "start_time": 0,
            "duration_s": 2640,
            "game_mode": 1,
            "winner": "amber",
            "teams": wire["teams"],
            "build": 6839
        }))
        .expect("preview with build");
        assert_eq!(with_build.build, Some(6839));
    }
}
