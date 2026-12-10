//! Match import's replay tier (spec §6a, §11): demos in, compact timelines out, parsed by a
//! separate sandboxed worker (`crates/replay`, its own systemd service). This process never
//! parses a demo: it streams bytes to disk under caps, hands complete files to the worker's
//! queue, and checks what comes back before caching or serving it.
//!
//! **Trust boundaries.** Upload bodies and the CDN's bytes are untrusted and only ever written
//! to disk (never held in memory, never parsed here beyond an 8-byte magic check). The worker's
//! output is untrusted too: it is size-capped and shape-checked (`mapcro_replay::timeline::
//! validate`) before it reaches the cache. deadlock-api's salts response is untrusted: only two
//! numbers are taken from it, and the CDN URL is built from them, so it can't point us elsewhere.
//!
//! **Scope.** A demo carries no match id, so an upload's claim can't be checked: an uploaded
//! timeline is visible only on the board that uploaded it, and its clones (`carry_to_clone`). A
//! timeline fetched from Valve's CDN by match id is shared by every board. A timeline parsed on
//! the user's machine (`client_timeline`) is no more trusted than a demo: it gets the worker's
//! checks and the upload's scope, and the server stamps its `source` as `client`.
//!
//! **Queue** (`REPLAY_DIR`, shared with the worker; crates/replay/src/worker.rs): `inbox/` is
//! the server's alone (complete, magic-checked files, written as `.<job>.part`, opened with
//! O_EXCL|O_NOFOLLOW, and renamed); the worker only reads it. `outbox/` is the worker's: a
//! `.parsing` marker, then `<job>.json` or `<job>.failed`. A result counts only for a job whose
//! file the server put in `inbox/` (security review 2026-11-08, M1/M2). A job is
//! `<match id>-<scope>`: `cdn`, or 16 hex digits of the board id's hash.
//!
//! **Privacy:** nothing here reads a demo; the worker never reads Steam or account ids, and the
//! demo is deleted when its parse ends.

mod cache;
mod client_timeline;
mod collector;
mod fetch;
mod http;
mod state;
mod upload;

#[cfg(test)]
mod tests;

pub(crate) use client_timeline::CLIENT_SOURCE;
pub use collector::spawn;

use crate::replay_queue::Client;
use crate::{AppState, links};
use axum::Router;
use axum::routing::{get, post};
use std::path::Path as FsPath;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

pub(crate) use cache::write_atomic;
use cache::{attached_path, cache_dir, cached_path, exists_any, read_attached};
use fetch::auto_fetch;
use state::{SALT_PASS_S, lock, queue_usage, schedule};

/// Limits, from the environment, read once (spec §11 lists them with their defaults).
pub struct Settings {
    pub api_base: String,
    /// `None`: Valve's `http://replay{cluster}.valve.net`. Tests point it at a fake.
    pub cdn_base: Option<String>,
    pub max_upload: u64,
    pub max_download: u64,
    /// Bytes the queue (inbox and work, plus transfers in flight at their size) may hold.
    pub max_queue_bytes: u64,
    /// Jobs on disk or on their way there (queued, parsing, transferring).
    pub max_queued: usize,
    /// Transfers waiting in line past this are refused (`queue_full`): the last resort.
    pub max_waiting: usize,
    /// A reservation nobody asks about for this long lapses (its client went away). Long enough
    /// for a hidden tab, whose timers Chrome slows to about one a minute.
    pub reserve_ttl: Duration,
    /// A turn given must be used (its upload started) within this, or it goes: a turn holds an
    /// upload slot and its bytes, so asking alone can't keep one.
    pub grant_use: Duration,
    /// Jobs the worker parses at once (its `REPLAY_WORKERS`), for the wait estimate.
    pub workers: usize,
    /// Bytes of cached timelines; the oldest go first past it.
    pub max_cache_bytes: u64,
    pub uploads_at_once: usize,
    /// CDN downloads at once; more wait in line (as do any the queue has no room for).
    pub downloads_at_once: usize,
    /// Turns given for uploads (reservations whose turn came, used or not) per client per hour.
    /// Fetches have no hourly cap of ours: deadlock-api's own answers pace them (a 429 backs
    /// off), and the queue's room bounds what we hold (operator, 2026-11-08); only how many a
    /// client has waiting at once is capped (`PER_CLIENT_WAITING`).
    pub per_client: usize,
    /// Timelines parsed on the user's machine (`POST …/timeline`) per client per hour. Its own
    /// count: such a timeline takes no queue slot or parse, only a JSON check.
    pub timelines_per_client: usize,
    /// A client-parsed timeline's body as sent, gzipped or not. Decoded, it may be at most
    /// `timeline::MAX_BYTES` (6 MiB) whatever this says.
    pub max_timeline_body: u64,
    /// No body bytes for this long ends an upload.
    pub idle: Duration,
    /// A whole upload or download.
    pub transfer: Duration,
    /// A job still queued after this (the worker is down) is dropped.
    pub stale: Duration,
    /// Seconds after a match's end before which its salts aren't looked up through Steam, and
    /// at which a match with no replay salt yet is tried again (`SALT_PASS_S`).
    pub salt_pass_s: u64,
}

fn settings() -> &'static Settings {
    static S: OnceLock<Settings> = OnceLock::new();
    S.get_or_init(|| {
        let var = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
        let num = |k: &str, d: u64| var(k).and_then(|v| v.parse().ok()).unwrap_or(d);
        const MIB: u64 = 1024 * 1024;
        Settings {
            api_base: var("MATCH_API_BASE")
                .unwrap_or_else(|| "https://api.deadlock-api.com".into())
                .trim_end_matches('/')
                .to_owned(),
            cdn_base: var("REPLAY_CDN_BASE").map(|b| b.trim_end_matches('/').to_owned()),
            // A 35-minute demo is ~480 MB; the largest seen, 557 MB (research §3.3).
            max_upload: num("REPLAY_MAX_UPLOAD_BYTES", 800 * MIB),
            max_download: num("REPLAY_MAX_DOWNLOAD_BYTES", 800 * MIB),
            // Fetches arrive compressed (~330 MB for a 35-minute match), uploads raw (~500 MB):
            // 8 GiB is ~16 to 24 jobs, a few minutes of parsing (journal 2026-11-08-replay-capacity).
            max_queue_bytes: num("REPLAY_MAX_QUEUE_BYTES", 8 * 1024 * MIB),
            max_queued: num("REPLAY_MAX_QUEUED", 24) as usize,
            max_waiting: num("REPLAY_MAX_WAITING", 64) as usize,
            reserve_ttl: Duration::from_secs(num("REPLAY_RESERVE_TTL_S", 90)),
            grant_use: Duration::from_secs(num("REPLAY_GRANT_USE_S", 75)),
            workers: num("REPLAY_WORKERS", 2).max(1) as usize,
            max_cache_bytes: num("REPLAY_MAX_CACHE_BYTES", 1024 * MIB),
            uploads_at_once: num("REPLAY_UPLOADS_AT_ONCE", 4) as usize,
            downloads_at_once: num("REPLAY_DOWNLOADS_AT_ONCE", 2) as usize,
            per_client: num("REPLAY_PER_CLIENT_PER_HOUR", 6) as usize,
            timelines_per_client: num("REPLAY_TIMELINES_PER_CLIENT_PER_HOUR", 30) as usize,
            // Format 8 is ~41 KB a match minute raw and gzips ~3×: a 60-minute match is ~0.8 MB.
            max_timeline_body: num("REPLAY_MAX_TIMELINE_BYTES", 4 * MIB),
            idle: Duration::from_secs(num("REPLAY_IDLE_S", 60)),
            transfer: Duration::from_secs(num("REPLAY_TRANSFER_S", 1800)),
            stale: Duration::from_secs(num("REPLAY_STALE_S", 3600)),
            salt_pass_s: num("REPLAY_SALT_PASS_S", SALT_PASS_S),
        }
    })
}

// ---- paths ----

pub fn routes() -> Router<AppState> {
    Router::new()
        // The two routes without the 16 KiB body limit: each applies its own cap while reading.
        .route(
            "/api/boards/{board}/replays/{id}/upload",
            post(upload::upload),
        )
        // Its own caps too, on the body as sent and decoded (`client_timeline`).
        .route(
            "/api/boards/{board}/replays/{id}/timeline",
            post(client_timeline::client_timeline),
        )
        .merge(
            Router::new()
                .route("/api/boards/{board}/replays/{id}", get(http::status))
                .route("/api/boards/{board}/replays/{id}/fetch", post(http::fetch))
                .route(
                    "/api/boards/{board}/replays/{id}/reserve",
                    post(upload::reserve).delete(upload::release),
                )
                // A timeline is 1–2 MB of JSON that compresses ~3× (FORMAT 7 study).
                .route(
                    "/api/boards/{board}/matches/{id}",
                    get(http::timeline)
                        .layer(crate::compression())
                        .put(http::attach),
                )
                .route("/api/boards/{board}/matches", get(http::attached))
                .layer(tower_http::limit::RequestBodyLimitLayer::new(16 * 1024)),
        )
}

fn root(app: &AppState) -> Option<&FsPath> {
    app.config.replay_dir.as_deref()
}

pub(crate) fn scope_of(board: &str) -> String {
    links::hash(board)[..16].to_owned()
}

/// Byte cap of the replay timeline cache (`REPLAY_MAX_CACHE_BYTES`, default 1 GiB).
pub fn max_cache_bytes() -> u64 {
    settings().max_cache_bytes
}

fn job_name(id: &str, scope: &str) -> String {
    format!("{id}-{scope}")
}

const EXTS: [&str; 3] = ["dem", "bz2", "zst"];

/// The queue's gauges, for the metrics snapshot.
pub fn sample_metrics(app: &AppState) {
    let m = crate::metrics::get();
    let Some(root) = root(app) else { return };
    let s = settings();
    let j = lock();
    let (bytes, _) = queue_usage(root, &j.flight);
    let held: u64 =
        j.flight.values().sum::<u64>() + j.granted.values().map(|g| g.bytes).sum::<u64>();
    m.queue_waiting.set((), j.line.len() as f64);
    m.queue_bytes.set((), (bytes + held) as f64);
    m.queue_max_bytes.set((), s.max_queue_bytes as f64);
    m.queue_max_waiting.set((), s.max_waiting as f64);
    m.parses_running.set((), j.parsing_now as f64);
    let left = j.backoff.map_or(0.0, |(until, _)| {
        until
            .saturating_duration_since(Instant::now())
            .as_secs_f64()
    });
    m.deadlock_api_backoff_s.set((), left);
}

/// The matches a board has opened, newest first (spec §6b): kept by the server beside the board,
/// not in its document, so attaching one needs no schema change. At most this many.
pub const ATTACHED_MAX: usize = 20;

/// A clone carries its source's matches (operator, 2026-11-09: "we lose the replay player when
/// we clone a board"): the match list and each uploaded timeline are kept beside the board by
/// its id's hash, so a copy of the document alone opened with no match. Fetched timelines are
/// shared by every board already. An uploaded one is hard-linked under the clone's own scope: no
/// new parse, and the two names live apart (a re-upload or the cache's trim replaces or removes
/// one name, never the other's bytes). Access: any link that may clone may already read these
/// (`timeline` asks only for a role), so the clone sees nothing its source's links didn't; the
/// names carry only the clone's hash. An upload still under way isn't carried. Best effort: the
/// clone is made either way.
pub async fn carry_to_clone(app: &AppState, from: &str, to: &str) {
    let ids = read_attached(app, from).await;
    if ids.is_empty() {
        return;
    }
    let (list, cache) = (attached_path(app, to), cache_dir(app));
    let (from, to) = (scope_of(from), scope_of(to));
    let carried = tokio::task::spawn_blocking(move || -> std::io::Result<()> {
        for id in &ids {
            let src = cache.join(format!("{}.json", job_name(&id.to_string(), &from)));
            let dst = cache.join(format!("{}.json", job_name(&id.to_string(), &to)));
            match std::fs::hard_link(&src, &dst) {
                Ok(()) => {}
                Err(_) if !src.exists() => {} // no upload of this match on the source
                Err(_) => {
                    // Another filesystem, or links refused: a copy, renamed in.
                    let tmp = dst.with_extension("tmp");
                    std::fs::copy(&src, &tmp)?;
                    std::fs::rename(&tmp, &dst)?;
                }
            }
        }
        std::fs::create_dir_all(list.parent().unwrap_or(FsPath::new(".")))?;
        write_atomic(&list, &serde_json::to_vec(&ids).unwrap_or_default())
    })
    .await;
    if !matches!(carried, Ok(Ok(()))) {
        tracing::warn!("a clone's matches not carried");
    }
}

/// The matches a board has opened, newest first, for its export (boardfile.rs).
pub async fn attached_ids(app: &AppState, board: &str) -> Vec<u64> {
    read_attached(app, board).await
}

/// An imported board's matches (boardfile.rs, spec §6): the file's list, by id only, as an
/// attach would leave it. Ids out of range, repeats and matches refused for their mode are
/// dropped; at most [`ATTACHED_MAX`]. No timeline comes with a file: the newest match starts
/// its fetch from Valve as an attach does, and a match only an upload had asks for the replay
/// again where it can't come (the prompt, §6b). Returns the list kept.
pub async fn attach_imported(app: &AppState, board: &str, ids: &[u64], client: Client) -> Vec<u64> {
    let mut kept: Vec<u64> = Vec::new();
    for &n in ids {
        if kept.len() >= ATTACHED_MAX {
            break;
        }
        let id = n.to_string();
        if !crate::matches::valid_id(&id)
            || kept.contains(&n)
            || crate::matches::refused(app, &id).await.is_some()
        {
            continue;
        }
        kept.push(n);
    }
    let Some(&first) = kept.first() else {
        return kept;
    };
    let path = attached_path(app, board);
    let bytes = serde_json::to_vec(&kept).unwrap_or_default();
    let written = tokio::task::spawn_blocking(move || {
        std::fs::create_dir_all(path.parent().unwrap_or(FsPath::new(".")))?;
        write_atomic(&path, &bytes)
    })
    .await;
    if !matches!(written, Ok(Ok(()))) {
        tracing::warn!("an imported board's matches not written");
        return Vec::new();
    }
    auto_fetch(app, board, &first.to_string(), client).await;
    kept
}

/// Whether the server has the replay tier enabled and a cached `-cdn.json` timeline for `id`.
pub async fn has_cached_cdn(app: &AppState, id: u64) -> bool {
    if root(app).is_none() {
        return false;
    }
    let path = cached_path(app, &job_name(&id.to_string(), "cdn"));
    tokio::fs::try_exists(path).await.unwrap_or(false)
}

/// Attach a pre-cached match to `board` without triggering a Steam/CDN fetch or queue parse.
pub async fn attach_cached_only(app: &AppState, board: &str, id: u64) -> bool {
    let path = attached_path(app, board);
    let bytes = serde_json::to_vec(&[id]).unwrap_or_default();
    let written = tokio::task::spawn_blocking(move || {
        std::fs::create_dir_all(path.parent().unwrap_or(FsPath::new(".")))?;
        write_atomic(&path, &bytes)
    })
    .await;
    if !matches!(written, Ok(Ok(()))) {
        tracing::warn!("demo board match list not written");
        return false;
    }
    true
}

/// Base URL of deadlock-api (honours `MATCH_API_BASE` for tests).
pub fn api_base() -> &'static str {
    &settings().api_base
}

/// Free salts lookup (`disable_steam=true` ONLY — never spends Steam quota). Blocking.
pub fn free_salts(id: &str) -> Result<Option<(u32, u64)>, &'static str> {
    match fetch::read_salts(id, false)? {
        fetch::Read::Salts(cluster, salt) => Ok(Some((cluster, salt))),
        fetch::Read::Limited(_) => Err("upstream_limited"),
        fetch::Read::NoSalt | fetch::Read::NoRow | fetch::Read::HasMetadata => Ok(None),
    }
}

/// True when the replay queue is completely idle: no user uploads, fetches, downloads, waiting
/// reservations, queued inbox demos, or active parses. Used by the demo pool scanner so background
/// demo refreshes never starve real users' parses.
pub fn queue_is_idle(app: &AppState) -> bool {
    let Some(root) = root(app) else {
        return false;
    };
    let j = lock();
    if !(j.fetching.is_empty()
        && j.uploading.is_empty()
        && j.downloading.is_empty()
        && j.line.is_empty()
        && j.granted.is_empty()
        && j.queued_order.is_empty()
        && j.parsing_now == 0)
    {
        return false;
    }
    drop(j);
    !std::fs::read_dir(root.join("inbox"))
        .map(|mut rd| {
            rd.any(|e| {
                e.ok()
                    .is_some_and(|e| !e.file_name().to_string_lossy().starts_with('.'))
            })
        })
        .unwrap_or(false)
}

/// Whether a CDN replay job for `id` recently failed in the worker.
pub fn cdn_job_failed(id: u64) -> bool {
    let job = job_name(&id.to_string(), "cdn");
    lock().failed.contains_key(&job)
}

/// Download a public demo directly into the sandboxed replay worker's `inbox/` ONLY if the queue
/// is currently idle. Uses the normal download cap, magic check, and worker sandbox.
pub async fn enqueue_low_priority_cdn(
    app: &AppState,
    id: u64,
    cluster: u32,
    salt: u64,
) -> Result<(), &'static str> {
    let Some(root) = root(app).map(FsPath::to_owned) else {
        return Err("off");
    };
    let id_str = id.to_string();
    let job = job_name(&id_str, "cdn");
    if !queue_is_idle(app) {
        return Err("busy");
    }
    if cached_path(app, &job).exists() {
        return Ok(());
    }
    {
        let mut j = lock();
        if !j.fetching.is_empty()
            || !j.uploading.is_empty()
            || !j.downloading.is_empty()
            || !j.line.is_empty()
            || !j.granted.is_empty()
            || j.parsing_now > 0
            || exists_any(&root.join("inbox"), &job)
        {
            return Err("busy");
        }
        j.failed.remove(&job);
        j.fetching.insert(job.clone());
        j.downloading.insert(job.clone());
        j.flight.insert(job.clone(), settings().max_download);
        let seq = j.seq;
        j.seq += 1;
        j.owner.insert(job.clone(), ("demo-pool".to_owned(), seq));
    }
    let (r2, id2, j2) = (root.clone(), id_str.clone(), job.clone());
    let outcome =
        tokio::task::spawn_blocking(move || fetch::download(&r2, &id2, &j2, cluster, salt))
            .await
            .unwrap_or(Err("internal"));
    {
        let mut j = lock();
        j.fetching.remove(&job);
        j.downloading.remove(&job);
        j.flight.remove(&job);
        if outcome.is_err() {
            j.owner.remove(&job);
        }
        schedule(&mut j, &root);
    }
    outcome.map(|_| ())
}
