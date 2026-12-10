//! Rotating public-match demo pool and endpoints (`GET /api/demo`, `POST /api/demo`):
//!
//! - A lean background scanner periodically queries deadlock-api's `/v1/matches/recently-fetched`
//!   (never deserialising `players` or account ids), keeps ONLY public standard 6v6 matchmaking
//!   games (`game_mode == 1`, `match_mode in {1 Unranked, 4 Ranked}` — never private/custom/bot
//!   lobbies), checks stored salts with `disable_steam=true` (zero Steam quota), and queues at
//!   most one download/parse at a time through the normal sandboxed `mapcro-replay` worker ONLY
//!   when the replay queue is completely idle (never starving real users).
//! - Keeps a small rotating pool (default 6 matches, persisted to `DATA_DIR/demo-pool.json`),
//!   preferring recent matches on the newest patch build and evicting older ones. Pooled entries
//!   are protected from replay cache-trim eviction while in the pool.
//! - `POST /api/demo` picks a random match from the pool, creates the visitor's own board with a
//!   generic Welcome scene and note, attaches the cached replay without triggering any fetch, and
//!   returns an auto-picked interesting starting timestamp (first teamfight/objective or 45%).

use crate::AppState;
use crate::api::{Created, client_ip, err, internal, now, server_full};
use crate::links;
use axum::Json;
use axum::extract::{ConnectInfo, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use mapcro_schema::{Admit, Doc, Note, Record, Scene, export_records, genesis, import_records};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// Target number of recent public matches held in the rotating demo pool.
pub const DEFAULT_POOL_SIZE: usize = 6;

/// How often the background pool scanner runs (4 hours).
pub const DEFAULT_SCAN_INTERVAL_S: u64 = 4 * 3600;

/// Verified public standard 6v6 match (`match_mode == 1` Unranked, `game_mode == 1`, format 11)
/// used only as an initial seed if `demo-pool.json` is empty on boot and its cached file is on
/// disk; evicted automatically once newer current-patch matches fill the pool.
pub const DEFAULT_SEED_MATCH_ID: u64 = 142_815_246;

const POOL_FILE: &str = "demo-pool.json";
const MAX_CANDIDATES_PER_SCAN: usize = 30;
const MAX_MATCH_AGE_S: u64 = 14 * 86_400;
const MIN_DURATION_S: u32 = 1200;
const MAX_DURATION_S: u32 = 3600;
const PARSE_WAIT_MAX: Duration = Duration::from_secs(120);

const DEMO_TITLE: &str = "Demo match";
const WELCOME_SCENE_NAME: &str = "Welcome";
const WELCOME_NOTE: &str = "This is a recent public Deadlock match. Scrub the timeline, hit Play, draw on the map, or save moments as scenes.";

/// One ready-to-serve public match in the rotating demo pool.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PoolEntry {
    pub match_id: u64,
    pub start_time: u64,
    pub duration_s: u32,
    pub build: u32,
    pub start_s: u32,
    pub added_at: u64,
}

/// Thread-safe, disk-backed rotating pool of cached public matches.
#[derive(Clone)]
pub struct DemoPool {
    entries: Arc<RwLock<Vec<PoolEntry>>>,
    path: PathBuf,
    max_size: usize,
}

impl DemoPool {
    /// Load persisted pool entries from `DATA_DIR/demo-pool.json`, pruning any whose cached
    /// `-cdn.json` file is absent. If empty and `seed_match_id` is already cached on disk, seeds
    /// it until the scanner populates newer matches.
    pub fn load(data_dir: &Path, max_size: usize, seed_match_id: Option<u64>) -> Self {
        let path = data_dir.join(POOL_FILE);
        let mut entries: Vec<PoolEntry> = std::fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        entries.retain(|e| cached_file(data_dir, e.match_id).is_file());
        evict_entries(&mut entries, max_size);
        if entries.is_empty()
            && let Some(id) = seed_match_id
            && let Some(entry) = inspect_cached_timeline(data_dir, id, 0)
        {
            entries.push(entry);
        }
        Self {
            entries: Arc::new(RwLock::new(entries)),
            path,
            max_size,
        }
    }

    pub fn contains(&self, id: &str) -> bool {
        let Ok(n) = id.parse::<u64>() else {
            return false;
        };
        self.entries
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .any(|e| e.match_id == n)
    }

    pub fn contains_id(&self, id: u64) -> bool {
        self.entries
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .any(|e| e.match_id == id)
    }

    pub fn len(&self) -> usize {
        self.entries.read().unwrap_or_else(|e| e.into_inner()).len()
    }

    /// Filenames (`<id>-cdn.json`) currently in the pool, protected from replay cache trimming.
    pub fn protected_filenames(&self) -> HashSet<String> {
        self.entries
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .map(|e| format!("{}-cdn.json", e.match_id))
            .collect()
    }

    /// Snapshot of currently usable entries whose cached `-cdn.json` exists on disk.
    pub fn available_entries(&self, data_dir: &Path) -> Vec<PoolEntry> {
        self.entries
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .filter(|e| cached_file(data_dir, e.match_id).is_file())
            .cloned()
            .collect()
    }

    /// Pick a uniformly random available match from the pool.
    pub fn pick_random(&self, data_dir: &Path) -> Option<PoolEntry> {
        let ready = self.available_entries(data_dir);
        if ready.is_empty() {
            return None;
        }
        let mut b = [0u8; 8];
        getrandom::fill(&mut b).expect("OS random number generator unavailable");
        let idx = (u64::from_le_bytes(b) as usize) % ready.len();
        ready.into_iter().nth(idx)
    }

    /// Insert or update an entry, evict oldest/older-patch entries past `max_size`, and persist.
    pub fn insert_and_evict(&self, entry: PoolEntry) {
        let snapshot = {
            let mut g = self.entries.write().unwrap_or_else(|e| e.into_inner());
            g.push(entry);
            evict_entries(&mut g, self.max_size);
            g.clone()
        };
        if let Ok(bytes) = serde_json::to_vec(&snapshot) {
            let _ = crate::replays::write_atomic(&self.path, &bytes);
        }
    }

    /// Drop any pool entries whose cached replay file is missing on disk.
    pub fn prune_missing(&self, data_dir: &Path) {
        let snapshot = {
            let mut g = self.entries.write().unwrap_or_else(|e| e.into_inner());
            let before = g.len();
            g.retain(|e| cached_file(data_dir, e.match_id).is_file());
            if g.len() == before {
                return;
            }
            g.clone()
        };
        if let Ok(bytes) = serde_json::to_vec(&snapshot) {
            let _ = crate::replays::write_atomic(&self.path, &bytes);
        }
    }

    /// Whether any pooled entry is on an older build than the pool's newest build.
    fn has_older_build(&self) -> bool {
        let g = self.entries.read().unwrap_or_else(|e| e.into_inner());
        let max_build = g.iter().map(|e| e.build).max().unwrap_or(0);
        max_build > 0 && g.iter().any(|e| e.build < max_build)
    }
}

fn cached_file(data_dir: &Path, match_id: u64) -> PathBuf {
    data_dir
        .join("replays")
        .join(format!("{match_id}-cdn.json"))
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// Deduplicate by `match_id`, rank by newest patch build then newest match start time, and
/// truncate to `max_size`.
pub fn evict_entries(entries: &mut Vec<PoolEntry>, max_size: usize) {
    entries.sort_by(|a, b| {
        (b.build, b.start_time, b.added_at, b.match_id).cmp(&(
            a.build,
            a.start_time,
            a.added_at,
            a.match_id,
        ))
    });
    let mut seen = HashSet::new();
    entries.retain(|e| seen.insert(e.match_id));
    entries.truncate(max_size);
}

// ---- Candidate discovery & strict public-only filtering ----

/// Partial shape of `/v1/matches/recently-fetched`. `players` and account ids are intentionally
/// NOT deserialised so personal data never enters memory or logs.
#[derive(Debug, Clone, Deserialize)]
pub struct Candidate {
    pub match_id: u64,
    #[serde(default)]
    pub start_time: u64,
    #[serde(default)]
    pub duration_s: u32,
    /// `ECitadelMatchMode`: 1 = Unranked, 4 = Ranked (public). 2 = PrivateLobby, 3 = CoopBot, etc.
    #[serde(default)]
    pub match_mode: Option<i64>,
    /// `ECitadelGameMode`: 1 = Normal 6v6.
    #[serde(default)]
    pub game_mode: Option<i64>,
    #[serde(default)]
    pub average_badge: Option<u32>,
}

/// Strictly accept ONLY recent public standard 6v6 matches (`game_mode == 1`, `match_mode` in
/// `{1 Unranked, 4 Ranked}`) of normal full-game length (20–60 min). Rejects private lobbies,
/// custom matches, bot matches, Street Brawl, and unknown/missing modes.
pub fn is_eligible_public(c: &Candidate, now_s: u64) -> bool {
    if c.game_mode != Some(1) {
        return false;
    }
    if !matches!(c.match_mode, Some(1 | 4)) {
        return false;
    }
    if !(MIN_DURATION_S..=MAX_DURATION_S).contains(&c.duration_s) {
        return false;
    }
    if c.start_time == 0 || now_s.saturating_sub(c.start_time) > MAX_MATCH_AGE_S {
        return false;
    }
    crate::matches::valid_id(&c.match_id.to_string())
}

// ---- Auto-picking an interesting starting moment from a parsed timeline ----

#[derive(Deserialize)]
struct TimelineSummary {
    #[serde(default)]
    duration_s: u32,
    #[serde(default)]
    build: u32,
    #[serde(default)]
    events: Vec<TimelineEvent>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TimelineEvent {
    pub t: u32,
    pub kind: String,
}

/// Pick an interesting mid-game moment to open Player at:
/// 1. 10 s before the first teamfight cluster (3+ deaths within 20 s) between 8:00 and 75% duration;
/// 2. else 15 s before the first Mid-Boss or Rift capture in that window;
/// 3. else 10 s before the first objective kill in that window;
/// 4. else 45% of the match duration.
pub fn pick_start_s(duration_s: u32, events: &[TimelineEvent]) -> u32 {
    if duration_s == 0 {
        return 0;
    }
    let lo = 480u32.min(duration_s / 3);
    let hi = (duration_s * 3 / 4).max(lo);

    let mut deaths: Vec<u32> = events
        .iter()
        .filter(|e| e.kind == "death" && e.t >= lo && e.t <= hi)
        .map(|e| e.t)
        .collect();
    deaths.sort_unstable();
    for w in deaths.windows(3) {
        if w[2].saturating_sub(w[0]) <= 20 {
            return w[0].saturating_sub(10);
        }
    }
    if let Some(t) = events
        .iter()
        .filter(|e| {
            matches!(e.kind.as_str(), "mid_boss" | "rift_capture") && e.t >= lo && e.t <= hi
        })
        .map(|e| e.t)
        .min()
    {
        return t.saturating_sub(15);
    }
    if let Some(t) = events
        .iter()
        .filter(|e| e.kind == "objective" && e.t >= lo && e.t <= hi)
        .map(|e| e.t)
        .min()
    {
        return t.saturating_sub(10);
    }
    let fallback = duration_s * 45 / 100;
    if duration_s >= 120 {
        fallback.clamp(60, duration_s - 30)
    } else {
        duration_s / 2
    }
}

fn inspect_cached_timeline(data_dir: &Path, match_id: u64, start_time: u64) -> Option<PoolEntry> {
    let bytes = std::fs::read(cached_file(data_dir, match_id)).ok()?;
    let summary: TimelineSummary = serde_json::from_slice(&bytes).ok()?;
    let start_s = pick_start_s(summary.duration_s, &summary.events);
    Some(PoolEntry {
        match_id,
        start_time,
        duration_s: summary.duration_s,
        build: summary.build,
        start_s,
        added_at: unix_now(),
    })
}

// ---- Background scanner ----

fn fetch_recent_candidates() -> Result<Vec<Candidate>, &'static str> {
    let url = format!("{}/v1/matches/recently-fetched", crate::replays::api_base());
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(20)))
        .http_status_as_error(false)
        .max_redirects(0)
        .user_agent("mapcro (https://mapcro.dmgdeadlock.com)")
        .build()
        .into();
    let mut r = crate::matches::api_get(&agent, &url)
        .call()
        .map_err(|_| "upstream_down")?;
    if r.status().as_u16() != 200 {
        return Err("upstream_status");
    }
    r.body_mut()
        .with_config()
        .limit(16 * 1024 * 1024)
        .read_json::<Vec<Candidate>>()
        .map_err(|_| "upstream_shape")
}

/// Spawn the low-priority background scanner that keeps `app.demo_pool` populated with recent
/// public matches. Does nothing when `DEMO_POOL_SIZE == 0`, `REPLAY_DIR` is unset, or
/// `DEMO_SCAN_INTERVAL_S == 0`.
pub fn spawn(app: AppState) {
    if app.config.demo_pool_size == 0
        || app.config.replay_dir.is_none()
        || app.config.demo_scan_interval.is_zero()
    {
        return;
    }
    let interval = app.config.demo_scan_interval;
    let initial_delay = if interval <= Duration::from_secs(5) {
        Duration::from_millis(100)
    } else {
        Duration::from_secs(5)
    };
    tokio::spawn(async move {
        tokio::time::sleep(initial_delay).await;
        loop {
            let added = scan_once(&app).await;
            let under_filled = app.demo_pool.len() < app.config.demo_pool_size;
            let next = if under_filled && interval > Duration::from_secs(300) {
                Duration::from_secs(300)
            } else {
                interval
            };
            tracing::debug!(
                pool_size = app.demo_pool.len(),
                added,
                next_s = next.as_secs(),
                "demo pool scan finished"
            );
            tokio::time::sleep(next).await;
        }
    });
}

/// One low-priority scan pass: skips immediately if the replay queue is busy, fetches recent
/// public candidates, checks free salts (`disable_steam=true` only), and parses up to `want`
/// matches sequentially through the sandboxed `mapcro-replay` worker.
pub async fn scan_once(app: &AppState) -> usize {
    app.demo_pool.prune_missing(&app.config.data_dir);
    if !crate::replays::queue_is_idle(app) {
        return 0;
    }
    let target = app.config.demo_pool_size;
    let cur = app.demo_pool.len();
    let want = if cur < target {
        target - cur
    } else if app.demo_pool.has_older_build() {
        2
    } else {
        1
    };
    let raw = match tokio::task::spawn_blocking(fetch_recent_candidates).await {
        Ok(Ok(v)) => v,
        Ok(Err(why)) => {
            tracing::debug!(why, "demo pool scan: recently-fetched unavailable");
            return 0;
        }
        Err(_) => return 0,
    };
    let now_s = unix_now();
    let mut candidates: Vec<Candidate> = raw
        .into_iter()
        .filter(|c| is_eligible_public(c, now_s) && !app.demo_pool.contains_id(c.match_id))
        .collect();
    // Prefer higher-badge / ranked games and newest matches first.
    candidates.sort_by(|a, b| {
        (
            b.average_badge.is_some(),
            b.average_badge.unwrap_or(0),
            b.start_time,
        )
            .cmp(&(
                a.average_badge.is_some(),
                a.average_badge.unwrap_or(0),
                a.start_time,
            ))
    });

    let mut added = 0usize;
    for c in candidates.into_iter().take(MAX_CANDIDATES_PER_SCAN) {
        if added >= want || !crate::replays::queue_is_idle(app) {
            break;
        }
        // If already cached on disk (e.g. from another board), add directly with zero download.
        if crate::replays::has_cached_cdn(app, c.match_id).await {
            let dir = app.config.data_dir.clone();
            let (id, st) = (c.match_id, c.start_time);
            if let Ok(Some(entry)) =
                tokio::task::spawn_blocking(move || inspect_cached_timeline(&dir, id, st)).await
            {
                app.demo_pool.insert_and_evict(entry);
                added += 1;
            }
            continue;
        }
        let id_str = c.match_id.to_string();
        let salt_res = tokio::task::spawn_blocking(move || crate::replays::free_salts(&id_str))
            .await
            .unwrap_or(Err("internal"));
        let Some((cluster, salt)) = (match salt_res {
            Ok(s) => s,
            Err("upstream_limited") => break,
            Err(_) => continue,
        }) else {
            tokio::time::sleep(Duration::from_millis(250)).await;
            continue;
        };
        if !crate::replays::queue_is_idle(app) {
            break;
        }
        if let Err(why) =
            crate::replays::enqueue_low_priority_cdn(app, c.match_id, cluster, salt).await
        {
            if why == "busy" {
                break;
            }
            continue;
        }
        // Wait for the sandboxed replay worker to finish this single demo before considering another.
        let deadline = tokio::time::Instant::now() + PARSE_WAIT_MAX;
        while tokio::time::Instant::now() < deadline {
            if crate::replays::has_cached_cdn(app, c.match_id).await {
                let dir = app.config.data_dir.clone();
                let (id, st) = (c.match_id, c.start_time);
                if let Ok(Some(entry)) =
                    tokio::task::spawn_blocking(move || inspect_cached_timeline(&dir, id, st)).await
                {
                    tracing::info!(
                        match_id = entry.match_id,
                        build = entry.build,
                        start_s = entry.start_s,
                        "demo pool added public match"
                    );
                    app.demo_pool.insert_and_evict(entry);
                    added += 1;
                }
                break;
            }
            if crate::replays::cdn_job_failed(c.match_id) {
                break;
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    }
    added
}

// ---- HTTP handlers ----

fn demo_doc() -> Doc {
    let base = genesis(crate::boardfile::random_id, DEMO_TITLE);
    let mut records = export_records(&base);
    let mut scene_id = None;
    for (id, rec) in &mut records {
        if let Record::Scene(s) = rec {
            *s = Scene {
                name: WELCOME_SCENE_NAME.to_owned(),
                ..s.clone()
            };
            scene_id = Some(*id);
            break;
        }
    }
    if let Some(scene) = scene_id {
        records.push((
            crate::boardfile::random_id(),
            Record::Note(Note {
                scene,
                text: WELCOME_NOTE.to_owned(),
            }),
        ));
    }
    import_records(records, crate::boardfile::random_id, &Admit::DEPLOYED).unwrap_or(base)
}

#[derive(Serialize)]
struct DemoStatus {
    available: bool,
    pool_size: usize,
}

/// `GET /api/demo`: whether the rotating public demo pool currently has at least one cached match.
pub async fn status(State(app): State<AppState>) -> Response {
    let pool_size = if app.config.replay_dir.is_some() {
        app.demo_pool.available_entries(&app.config.data_dir).len()
    } else {
        0
    };
    (
        StatusCode::OK,
        [(header::CACHE_CONTROL, "no-store")],
        Json(DemoStatus {
            available: pool_size > 0,
            pool_size,
        }),
    )
        .into_response()
}

#[derive(Serialize)]
struct DemoCreated {
    #[serde(flatten)]
    created: Created,
    title: String,
    match_id: u64,
    t: u32,
}

/// `POST /api/demo`: pick a random public match from the pool and mint a personal board with it.
pub async fn create_demo(
    State(app): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Response {
    if let Some(origin) = headers.get(header::ORIGIN)
        && !app
            .config
            .allowed_origins
            .iter()
            .any(|o| o.as_bytes() == origin.as_bytes())
    {
        return err(StatusCode::FORBIDDEN, "origin");
    }
    if app.config.replay_dir.is_none() {
        return err(StatusCode::SERVICE_UNAVAILABLE, "demo_unavailable");
    }
    let Some(entry) = app.demo_pool.pick_random(&app.config.data_dir) else {
        return err(StatusCode::SERVICE_UNAVAILABLE, "demo_unavailable");
    };
    if !app.limiter.allow(
        client_ip(peer, &headers),
        app.config.create_per_hour,
        app.config.create_global_per_hour,
    ) {
        return err(StatusCode::TOO_MANY_REQUESTS, "rate_limited");
    }
    let doc = demo_doc();
    let title = DEMO_TITLE.to_owned();
    let board = links::new_board_id();
    let owner_token = links::new_token();
    match app
        .store
        .create_board(
            board.clone(),
            doc,
            links::hash(&owner_token),
            now(),
            app.config.max_boards,
            app.config.max_storage_bytes,
        )
        .await
    {
        Ok(()) => {
            crate::replays::attach_cached_only(&app, &board, entry.match_id).await;
            crate::metrics::get()
                .boards_created
                .inc((crate::metrics::How::Demo,));
            (
                StatusCode::CREATED,
                Json(DemoCreated {
                    created: Created { board, owner_token },
                    title,
                    match_id: entry.match_id,
                    t: entry.start_s,
                }),
            )
                .into_response()
        }
        Err(crate::store::StoreError::Full) => server_full(),
        Err(e) => internal(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use mapcro_schema::Record;

    const NOW: u64 = 1_800_000_000;

    fn cand(match_mode: Option<i64>, game_mode: Option<i64>, dur: u32, age_s: u64) -> Candidate {
        Candidate {
            match_id: 151_000_001,
            start_time: NOW - age_s,
            duration_s: dur,
            match_mode,
            game_mode,
            average_badge: Some(50),
        }
    }

    #[test]
    fn public_only_filter_accepts_only_recent_public_standard_6v6_matches() {
        // Unranked (1) and Ranked (4) standard 6v6 (game_mode == 1)
        assert!(is_eligible_public(&cand(Some(1), Some(1), 1800, 3600), NOW));
        assert!(is_eligible_public(&cand(Some(4), Some(1), 2400, 3600), NOW));

        // Reject PrivateLobby (2), CoopBot (3), Invalid (0), Tutorial (6), HeroLabs (7), None
        for bad_mode in [
            None,
            Some(0),
            Some(2),
            Some(3),
            Some(5),
            Some(6),
            Some(7),
            Some(8),
        ] {
            assert!(
                !is_eligible_public(&cand(bad_mode, Some(1), 1800, 3600), NOW),
                "match_mode={bad_mode:?} must be rejected"
            );
        }
        // Reject non-standard game modes (Street Brawl = 4, 1v1 = 2, None)
        for bad_gm in [None, Some(0), Some(2), Some(4)] {
            assert!(!is_eligible_public(&cand(Some(1), bad_gm, 1800, 3600), NOW));
        }
        // Reject too short (<20m), too long (>60m), and expired (>14d)
        assert!(!is_eligible_public(&cand(Some(1), Some(1), 900, 3600), NOW));
        assert!(!is_eligible_public(
            &cand(Some(1), Some(1), 4000, 3600),
            NOW
        ));
        assert!(!is_eligible_public(
            &cand(Some(1), Some(1), 1800, 15 * 86_400),
            NOW
        ));
    }

    #[test]
    fn eviction_prefers_newest_patch_build_then_most_recent_match() {
        let mk = |id: u64, build: u32, start: u64| PoolEntry {
            match_id: id,
            start_time: start,
            duration_s: 1800,
            build,
            start_s: 600,
            added_at: start,
        };
        let mut list = vec![
            mk(1, 6865, 1000),
            mk(2, 6899, 500),
            mk(3, 6899, 900),
            mk(4, 6899, 700),
            mk(3, 6899, 900), // duplicate
        ];
        evict_entries(&mut list, 2);
        let ids: Vec<u64> = list.iter().map(|e| e.match_id).collect();
        assert_eq!(ids, vec![3, 4], "old patch (6865) and oldest 6899 evicted");
    }

    #[test]
    fn pick_start_s_chooses_teamfight_then_objective_then_fraction() {
        // 3 deaths within 20 s after 8:00 -> 10 s before first death
        let evs = vec![
            TimelineEvent {
                t: 100,
                kind: "death".into(),
            },
            TimelineEvent {
                t: 105,
                kind: "death".into(),
            },
            TimelineEvent {
                t: 110,
                kind: "death".into(),
            },
            TimelineEvent {
                t: 720,
                kind: "death".into(),
            },
            TimelineEvent {
                t: 728,
                kind: "death".into(),
            },
            TimelineEvent {
                t: 735,
                kind: "death".into(),
            },
        ];
        assert_eq!(pick_start_s(1800, &evs), 710);

        // No 3-kill cluster -> Mid-Boss minus 15 s
        let boss = vec![TimelineEvent {
            t: 1100,
            kind: "mid_boss".into(),
        }];
        assert_eq!(pick_start_s(1800, &boss), 1085);

        // No events -> 45% fallback
        assert_eq!(pick_start_s(1800, &[]), 810);
    }

    #[test]
    fn random_pick_selects_multiple_distinct_entries_and_persists() {
        let dir = tempfile::tempdir().expect("dir");
        std::fs::create_dir_all(dir.path().join("replays")).expect("replays");
        for id in [101u64, 102, 103] {
            std::fs::write(
                dir.path().join("replays").join(format!("{id}-cdn.json")),
                r#"{"duration_s":1800,"build":6899,"events":[]}"#,
            )
            .expect("write");
        }
        let pool = DemoPool::load(dir.path(), 5, None);
        for (i, id) in [101u64, 102, 103].into_iter().enumerate() {
            pool.insert_and_evict(PoolEntry {
                match_id: id,
                start_time: 1000 + i as u64,
                duration_s: 1800,
                build: 6899,
                start_s: 810,
                added_at: 1000,
            });
        }
        // Reload from disk to confirm persistence.
        let reloaded = DemoPool::load(dir.path(), 5, None);
        assert_eq!(reloaded.len(), 3);
        let mut picked = HashSet::new();
        for _ in 0..40 {
            picked.insert(reloaded.pick_random(dir.path()).expect("entry").match_id);
        }
        assert!(
            picked.len() >= 2,
            "random pick should vary across calls: {picked:?}"
        );
    }

    #[test]
    fn demo_doc_has_welcome_scene_and_note() {
        let doc = demo_doc();
        let mut title = String::new();
        let mut scene_name = String::new();
        let mut note = String::new();
        for (_, rec) in doc.iter_live() {
            match rec {
                Record::BoardMeta(m) => title = m.title.clone(),
                Record::Scene(s) => scene_name = s.name.clone(),
                Record::Note(n) => note = n.text.clone(),
                _ => {}
            }
        }
        assert_eq!(title, DEMO_TITLE);
        assert_eq!(scene_name, WELCOME_SCENE_NAME);
        assert_eq!(note, WELCOME_NOTE);
    }
}
