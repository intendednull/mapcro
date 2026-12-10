//! deadlock-api salts lookup, Valve CDN demo download, and auto-fetch scheduling.

use super::cache::{group_readable, new_file, stale};
use super::collector::job_ended;
use super::state::{
    BACKOFF_FIRST, Jobs, NEGATIVE_FOR, REPLAY_KEPT_S, SKIPPED_FOR, State_, arrive, back_off,
    fetch_refused, fresh, job_state, limited, lock, negative, no_replay_for, schedule, unix_now,
};
use super::{job_name, root, scope_of, settings};
use crate::AppState;
use crate::replay_queue::{Client, Kind, Waiting};
use axum::http::header;
use serde::Deserialize;
use std::path::{Path as FsPath, PathBuf};
use std::time::{Duration, Instant};

/// Whether a match that started at `start` (unix seconds) is past Valve's three weeks.
pub(super) fn expired(start: u64) -> bool {
    unix_now().saturating_sub(start) > REPLAY_KEPT_S
}

/// Opening a match tries for its full replay on its own (operator, 2026-11-08): the CDN fetch
/// starts unless the replay is there or coming (fetched, or this board's upload), the match is
/// past Valve's three weeks, or its fetch can't work for now (`negative`: that includes a match
/// whose lookup met deadlock-api's backoff). A backoff alone doesn't stop it: the match's salts
/// may be a stored row, read for free (`salts`). The mode refusal came first (`attach`). One job
/// for every board.
///
/// A fetched timeline in an older format than the worker's is fetched and parsed again, once a
/// match, the same way (the same line, caps and fairness), while the old one is served; the new
/// one replaces it when it's parsed. Past the three weeks the old one stays.
pub(super) async fn auto_fetch(app: &AppState, board: &str, id: &str, client: Client) {
    let Some(root) = root(app).map(FsPath::to_owned) else {
        return;
    };
    let job = job_name(id, "cdn");
    let refresh = match job_state(app, &job) {
        State_::None => false,
        State_::Done => {
            if app.demo_pool.contains(id) {
                return;
            }
            let tried = lock().refreshed.contains(id);
            if tried || !stale(app, &job).await {
                return;
            }
            true
        }
        _ => return,
    };
    if job_state(app, &job_name(id, &scope_of(board))) != State_::None {
        return; // this board's own upload, done or under way (or just failed)
    }
    {
        let j = lock();
        if j.fetching.contains(&job) || negative(&j, id).is_some() {
            return;
        }
    }
    let Some((start, ended)) = crate::matches::cached_span(app, id).await else {
        return;
    };
    let mut j = lock();
    if expired(start) {
        j.negative
            .insert(id.to_owned(), ("expired", Instant::now() + NEGATIVE_FOR));
        return;
    }
    if j.fetching.contains(&job) || negative(&j, id).is_some() {
        return;
    }
    let mine = job_name(id, &scope_of(board));
    j.skipped.retain(|_, at| at.elapsed() < SKIPPED_FOR);
    if fetch_refused(&j, &client).is_some() {
        j.skipped.insert(mine, Instant::now());
        return;
    }
    j.skipped.remove(&mine);
    if refresh && !j.refreshed.insert(id.to_owned()) {
        return; // another open got there first
    }
    j.fetching.insert(job.clone());
    let turn = enqueue_fetch(&mut j, &root, &job, &client);
    drop(j);
    tracing::info!(job, refresh, "replay fetch started on open");
    spawn_fetch(root, id.to_owned(), job, turn, Some(ended));
}

/// A fetch joins the line (fair across clients, beside uploads) and starts if there's room. The
/// receiver hears when its download may start.
pub(super) fn enqueue_fetch(
    j: &mut Jobs,
    root: &FsPath,
    job: &str,
    client: &Client,
) -> tokio::sync::oneshot::Receiver<()> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    j.turns.insert(job.to_owned(), tx);
    let seq = arrive(j, job, client);
    j.line.push(Waiting {
        job: job.to_owned(),
        client: client.clone(),
        kind: Kind::Fetch,
        seq,
        bytes: settings().max_download,
        touched: Instant::now(),
    });
    schedule(j, root);
    rx
}

/// Run a fetch already in `fetching` and in line: wait to be told its turn came (a download slot
/// and the queue's room; a burst waits rather than being refused), then salts, then the demo.
/// Its failure is recorded. `ended`: the match's end (unix seconds), when its metadata is cached.
pub(super) fn spawn_fetch(
    root: PathBuf,
    id: String,
    job: String,
    turn: tokio::sync::oneshot::Receiver<()>,
    ended: Option<u64>,
) {
    tokio::spawn(async move {
        let s = settings();
        let told = tokio::time::timeout(s.stale, turn).await;
        let outcome = {
            let mut j = lock();
            if j.downloading.contains(&job) {
                Ok(())
            } else if told.is_err() {
                // Waited past the stale limit: it gives up its place.
                j.line.retain(|w| w.job != job);
                j.turns.remove(&job);
                Err(("queue_full", None))
            } else {
                Err(("internal", None)) // dropped from the line
            }
        };
        let began = Instant::now();
        let outcome = match outcome {
            Ok(()) => {
                let (r2, id2, j2) = (root.clone(), id.clone(), job.clone());
                tokio::task::spawn_blocking(move || {
                    salts(&id2, ended).and_then(|(cluster, salt)| {
                        let t = Instant::now();
                        let n =
                            download(&r2, &id2, &j2, cluster, salt).map_err(|why| (why, None))?;
                        crate::metrics::get()
                            .download_s
                            .observe((), t.elapsed().as_secs_f64());
                        Ok(n)
                    })
                })
                .await
                .unwrap_or(Err(("upstream_down", None)))
            }
            Err(e) => Err(e),
        };
        let mut j = lock();
        j.fetching.remove(&job);
        j.downloading.remove(&job);
        j.flight.remove(&job);
        match &outcome {
            Ok(_) => j.stats.downloaded(began.elapsed().as_secs_f64()),
            Err(_) => {
                j.owner.remove(&job);
            }
        }
        // Its slot is free: the next in line may start.
        schedule(&mut j, &root);
        match outcome {
            Ok(bytes) => tracing::info!(job, bytes, "replay fetched"),
            Err((why, retry_after)) => {
                tracing::info!(job, why, "replay fetch failed");
                job_ended(
                    &job,
                    crate::metrics::JobOutcome::from_code(why),
                    began.elapsed().as_secs_f64(),
                );
                // The status reads each from where it's kept: the backoff, the match's negative
                // cache, or (ours, not the match's) the job's failure.
                match why {
                    // Only this match waits for the backoff: its lookup is the kind that spends the
                    // Steam budget. Others still read their stored rows.
                    "upstream_limited" => {
                        if retry_after.is_some() || !limited(&j) {
                            back_off(&mut j, retry_after);
                        }
                        let until = j
                            .backoff
                            .map_or_else(|| Instant::now() + BACKOFF_FIRST, |(until, _)| until);
                        j.negative.insert(id, (why, until));
                    }
                    "no_replay" => {
                        j.negative
                            .insert(id, (why, Instant::now() + no_replay_for(ended, unix_now())));
                    }
                    "queue_full" | "internal" => {
                        j.failed.insert(job, (why, Instant::now()));
                    }
                    _ => {
                        j.negative.insert(id, (why, Instant::now() + NEGATIVE_FOR));
                    }
                }
            }
        }
    });
}

#[derive(Deserialize)]
struct Salts {
    cluster_id: Option<u32>,
    replay_salt: Option<u64>,
}

fn agent(timeout: Duration) -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(timeout))
        .http_status_as_error(false)
        .max_redirects(0)
        .user_agent("mapcro (https://mapcro.dmgdeadlock.com)")
        .build()
        .into()
}

/// How one salts read went.
#[derive(Debug, PartialEq)]
pub(super) enum Read {
    Salts(u32, u64),
    /// A stored row without a replay salt.
    NoSalt,
    /// No row (404). From a free read: the match isn't in its database. From a Steam-capable
    /// one: the GC had nothing (`steam_failed`, an invalid match).
    NoRow,
    /// The free 400 "won't be fetched, as it has metadata already": no row, and Steam won't be
    /// asked for this match. Checked before the limiter, so it spends nothing.
    HasMetadata,
    Limited(Option<Duration>),
}

/// The match's replay salts from deadlock-api, or why not (with a 429's `Retry-After`). Blocking.
/// deadlock-api answers a stored row before its rate limiter, so reading a match it has costs
/// nothing; only a match with no row (and no metadata: that's a free 400) reaches the limiter, 3
/// an hour per address (300 with a key), and then the GC, the one path that can create a working
/// replay salt (docs/research/deadlock-api-salts.md "When the backend asks the GC", "Results").
/// So the free read (`disable_steam=true`) goes first, whatever the backoff; the Steam-capable
/// one only for a match with no row that is past the salts pass (`fresh`) while we aren't backed
/// off.
fn salts(id: &str, ended: Option<u64>) -> Result<(u32, u64), (&'static str, Option<Duration>)> {
    let no = |why| Err((why, None));
    match read_salts(id, false).map_err(|why| (why, None))? {
        Read::Salts(cluster, salt) => return Ok((cluster, salt)),
        Read::NoSalt | Read::HasMetadata => return no("no_replay"),
        Read::Limited(after) => return Err(("upstream_limited", after)),
        Read::NoRow => {}
    }
    if fresh(ended, unix_now()) {
        return no("no_replay");
    }
    if limited(&lock()) {
        return no("upstream_limited");
    }
    match read_salts(id, true).map_err(|why| (why, None))? {
        Read::Salts(cluster, salt) => Ok((cluster, salt)),
        Read::NoSalt | Read::NoRow | Read::HasMetadata => no("no_replay"),
        Read::Limited(after) => Err(("upstream_limited", after)),
    }
}

/// One read of the salts endpoint: free (`steam: false`, `disable_steam=true`) or one that may
/// ask Steam. Counted under its own endpoint, so `stats` shows the Steam-capable ones apart.
pub(super) fn read_salts(id: &str, steam: bool) -> Result<Read, &'static str> {
    use crate::metrics::{ApiResult, Endpoint};
    let s = settings();
    let (endpoint, query) = if steam {
        (Endpoint::SaltsSteam, "")
    } else {
        (Endpoint::Salts, "?disable_steam=true")
    };
    let called = |r: ApiResult| crate::matches::upstream(endpoint, r);
    let mut r = crate::matches::api_get(
        &agent(Duration::from_secs(20)),
        &format!("{}/v1/matches/{id}/salts{query}", s.api_base),
    )
    .call()
    .map_err(|e| {
        called(ApiResult::of_error(&e));
        "upstream_down"
    })?;
    match r.status().as_u16() {
        200 => {}
        404 => {
            called(ApiResult::NotFound);
            return Ok(Read::NoRow);
        }
        429 => {
            called(ApiResult::RateLimited);
            let after = r
                .headers()
                .get(header::RETRY_AFTER)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.trim().parse::<u64>().ok())
                .map(Duration::from_secs);
            return Ok(Read::Limited(after));
        }
        400 if r
            .body_mut()
            .with_config()
            .limit(4 * 1024)
            .read_to_string()
            .is_ok_and(|b| b.contains("metadata already")) =>
        {
            // An answer, as a 404 is: there are no salts to have.
            called(ApiResult::NotFound);
            return Ok(Read::HasMetadata);
        }
        status => {
            called(ApiResult::of_status(status));
            return Err("upstream_down");
        }
    }
    let salts: Salts = r
        .body_mut()
        .with_config()
        .limit(64 * 1024)
        .read_json()
        .map_err(|e| {
            called(ApiResult::of_error(&e));
            "upstream_shape"
        })?;
    called(ApiResult::Ok);
    Ok(match (salts.cluster_id, salts.replay_salt) {
        (Some(cluster), Some(salt)) => Read::Salts(cluster, salt),
        _ => Read::NoSalt,
    })
}

/// The demo, streamed to `inbox/.<job>.part` under the size cap. Blocking.
pub(super) fn download(
    root: &FsPath,
    id: &str,
    job: &str,
    cluster: u32,
    salt: u64,
) -> Result<u64, &'static str> {
    let s = settings();
    // Built from two numbers, never taken from the response: it can only name Valve's CDN.
    let url = match &s.cdn_base {
        Some(base) => format!("{base}/{cluster}/1422450/{id}_{salt}.dem.bz2"),
        None => format!("http://replay{cluster}.valve.net/1422450/{id}_{salt}.dem.bz2"),
    };
    let mut r = agent(s.transfer)
        .get(&url)
        .call()
        .map_err(|_| "upstream_down")?;
    match r.status().as_u16() {
        200 => {}
        404 | 403 => return Err("no_replay"),
        _ => return Err("upstream_down"),
    }
    let part = root.join("inbox").join(format!(".{job}.part"));
    let result = (|| {
        let mut file = new_file(&part).map_err(|_| "internal")?;
        file.set_permissions(group_readable())
            .map_err(|_| "internal")?;
        let mut reader = r.body_mut().with_config().limit(s.max_download).reader();
        let mut head = [0u8; 8];
        let mut got = 0;
        while got < 8 {
            match std::io::Read::read(&mut reader, &mut head[got..]) {
                Ok(0) => break,
                Ok(k) => got += k,
                Err(_) => return Err("upstream_down"),
            }
        }
        let head = &head[..got];
        let ext = if head == mapcro_replay::DEM_MAGIC {
            "dem"
        } else if mapcro_replay::is_bz2(head) {
            "bz2"
        } else if head.starts_with(mapcro_replay::ZSTD_MAGIC) {
            "zst"
        } else {
            return Err("not_a_replay");
        };
        std::io::Write::write_all(&mut file, head).map_err(|_| "queue_full")?;
        let n = std::io::copy(&mut reader, &mut file).map_err(|e| {
            // ureq reports the cap as an I/O error wrapping BodyExceedsLimit.
            if e.to_string().contains("limit") {
                "too_large"
            } else {
                "upstream_down"
            }
        })?;
        Ok((ext, n + got as u64))
    })();
    match result {
        Ok((ext, n)) => {
            std::fs::rename(&part, root.join("inbox").join(format!("{job}.{ext}")))
                .map_err(|_| "internal")?;
            Ok(n)
        }
        Err(why) => {
            let _ = std::fs::remove_file(&part);
            Err(why)
        }
    }
}
