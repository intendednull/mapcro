//! In-memory job state, rate limits, backoff, negative cache, and fair queue scheduling.

use super::cache::{cache_dir, exists_any};
use super::{root, settings};
use crate::AppState;
use crate::replay_queue::{self, Client, Kind, Room, Stats, Waiting};
use axum::http::StatusCode;
use std::collections::{HashMap, HashSet};
use std::net::IpAddr;
use std::path::Path as FsPath;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};

/// What the server remembers about jobs between polls (lost on restart, which is harmless:
/// a lost failure reads as "none" and can be retried, and a queued file is parsed in arrival
/// order).
#[derive(Default)]
pub(super) struct Jobs {
    pub(super) fetching: HashSet<String>,
    pub(super) uploading: HashSet<String>,
    pub(super) uploads_by_client: HashMap<IpAddr, usize>,
    /// Transfers waiting for room, in arrival order: reservations for uploads, and fetches.
    pub(super) line: Vec<Waiting>,
    /// Reservations whose turn came, held for their upload to start: bytes, client, last asked.
    pub(super) granted: HashMap<String, Grant>,
    /// Fetches in line, told when their download starts (dropped: they left the line).
    pub(super) turns: HashMap<String, tokio::sync::oneshot::Sender<()>>,
    /// Bytes each transfer under way may write (an upload's size, a download's cap).
    pub(super) flight: HashMap<String, u64>,
    /// Each job's client and arrival, for the fair order, from its arrival until it's collected.
    pub(super) owner: HashMap<String, (Client, u64)>,
    pub(super) seq: u64,
    /// When the collector first saw each job parsing.
    pub(super) parse_started: HashMap<String, Instant>,
    /// The queue as the collector last saw it: queued jobs in the fair order (as the worker runs
    /// them), and how many are parsing.
    pub(super) queued_order: Vec<String>,
    pub(super) parsing_now: usize,
    /// The line in the fair order, as the last `schedule` left it.
    pub(super) line_order: Vec<String>,
    pub(super) stats: Stats,
    pub(super) failed: HashMap<String, (&'static str, Instant)>,
    /// Turns given for uploads, per client: the hourly limit counts them.
    pub(super) starts: HashMap<Client, Vec<Instant>>,
    /// Fetches downloading now (the rest of `fetching` wait in line for room).
    pub(super) downloading: HashSet<String>,
    /// Matches whose fetch can't work for a while, by match id: no salts or demo (until the
    /// salts are likely to have come, `no_replay_for`), the download failed, the match is past
    /// Valve's three weeks, or its lookup would spend deadlock-api's Steam budget while that's
    /// backing us off (`upstream_limited`, until the backoff ends). Until then, opening the match
    /// doesn't ask deadlock-api again. "Fetch replay" goes past it, but not past the backoff.
    pub(super) negative: HashMap<String, (&'static str, Instant)>,
    /// deadlock-api's salts endpoint said 429 (in practice its Steam limit, met by a lookup of a
    /// match it has no row for): no Steam-capable lookup asks it before this, and the last wait,
    /// which the next 429 doubles. Free reads of the rows it holds still go (`salts`).
    pub(super) backoff: Option<(Instant, Duration)>,
    /// Opens whose fetch didn't start on its own for our caps (`fetch_refused`), by the board's
    /// job for the match: its status says `busy` for a while, so the opener hears why.
    pub(super) skipped: HashMap<String, Instant>,
    /// Matches whose CDN timeline was cached in an older format and was fetched again on open
    /// (`auto_fetch`): once a match, whatever came of it, so opening it again doesn't (lost on
    /// restart, which costs at most one more fetch).
    pub(super) refreshed: HashSet<String>,
    /// Client-parsed timelines sent, per client, for their hourly cap (`client_timeline`).
    pub(super) timelines: HashMap<Client, Vec<Instant>>,
}

pub(super) struct Grant {
    pub(super) bytes: u64,
    pub(super) client: Client,
    pub(super) touched: Instant,
    /// When its turn came: it must be used within `grant_use`.
    pub(super) at: Instant,
}

fn jobs() -> &'static Mutex<Jobs> {
    static J: OnceLock<Mutex<Jobs>> = OnceLock::new();
    J.get_or_init(Mutex::default)
}

pub(super) fn lock() -> std::sync::MutexGuard<'static, Jobs> {
    jobs().lock().unwrap_or_else(|p| p.into_inner())
}

pub(super) const HOUR: Duration = Duration::from_secs(3600);
pub(super) const FAILED_FOR: Duration = Duration::from_secs(3600);
/// How long a match's fetch that can't work isn't tried again on its own.
pub(super) const NEGATIVE_FOR: Duration = Duration::from_secs(6 * 3600);
/// Rows without a replay salt get one mostly in a pass about two hours after the match ends: 10%
/// have one at 1 h, 42% at 2 h, then 45–48% to 32 h (docs/research/deadlock-api-salts.md
/// "Results"; 13 of 19 arrived at 120–121 min). Plus a few minutes for Cloudflare's cache.
pub(super) const SALT_PASS_S: u64 = 2 * 3600 + 10 * 60;
/// Valve keeps a replay three weeks from the match's start; past that, opening it doesn't try.
pub(super) const REPLAY_KEPT_S: u64 = 21 * 24 * 3600;
/// How long an open whose fetch our caps skipped says so (`Jobs::skipped`).
pub(super) const SKIPPED_FOR: Duration = Duration::from_secs(600);
/// A 429 without `Retry-After` waits this, doubling, up to an hour.
pub(super) const BACKOFF_FIRST: Duration = Duration::from_secs(60);
pub(super) const BACKOFF_MAX: Duration = HOUR;
/// A client may hold this many reservations waiting at once (its tabs and boards together).
pub(super) const PER_CLIENT_WAITING: usize = 4;

/// Upload turns `client` was given this hour, plus the reservations it has waiting for one.
fn turns_used(j: &mut Jobs, client: &str) -> usize {
    let now = Instant::now();
    j.starts.retain(|_, v| {
        v.retain(|t| now.duration_since(*t) < HOUR);
        !v.is_empty()
    });
    j.starts.get(client).map_or(0, Vec::len)
        + j.line
            .iter()
            .filter(|w| w.kind == Kind::Upload && w.client == client)
            .count()
}

/// Whether `client` can't ask for another upload turn this hour: the turns it was given and
/// those it waits for count, so a turn taken and left unused still costs one.
pub(super) fn over_limit(j: &mut Jobs, client: &str) -> bool {
    turns_used(j, client) >= settings().per_client
}

/// Why a new fetch from `client` can't join the line, if it can't: it has this many waiting
/// already, or the line is at its cap (the last resort, as for uploads).
pub(super) fn fetch_refused(j: &Jobs, client: &str) -> Option<(StatusCode, &'static str)> {
    if j.line
        .iter()
        .filter(|w| w.kind == Kind::Fetch && w.client == client)
        .count()
        >= PER_CLIENT_WAITING
    {
        return Some((StatusCode::TOO_MANY_REQUESTS, "busy"));
    }
    (j.line.len() >= settings().max_waiting)
        .then_some((StatusCode::SERVICE_UNAVAILABLE, "queue_full"))
}

/// The salts endpoint is backing off: its 429 hasn't cleared yet.
pub(super) fn limited(j: &Jobs) -> bool {
    j.backoff.is_some_and(|(until, _)| Instant::now() < until)
}

pub(super) fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// Whether a match that ended at `ended` (unix seconds) is still before deadlock-api's salts
/// pass (`SALT_PASS_S`): a Steam lookup for it then has never found a replay salt that the free
/// read lacked, so it isn't spent (salts "Results", conclusion 1). Not known: not fresh.
pub(super) fn fresh(ended: Option<u64>, now: u64) -> bool {
    ended.is_some_and(|e| now.saturating_sub(e) < settings().salt_pass_s)
}

/// How long a match whose salts carry no replay salt (or that has no row yet) isn't asked about
/// again on its own: until the salts pass if it's before it, else `NEGATIVE_FOR` (one more try
/// later; past a day, one rarely comes).
pub(super) fn no_replay_for(ended: Option<u64>, now: u64) -> Duration {
    match ended.map(|e| now.saturating_sub(e)) {
        Some(age) if age < settings().salt_pass_s => {
            Duration::from_secs(settings().salt_pass_s - age)
        }
        _ => NEGATIVE_FOR,
    }
}

/// A 429 from the salts endpoint: wait what it said, else twice the last wait (60 s first). It
/// holds back only lookups that can spend the Steam budget; reads of stored rows still go.
pub(super) fn back_off(j: &mut Jobs, retry_after: Option<Duration>) {
    let last = j.backoff.map(|(_, d)| d);
    let wait = retry_after
        .unwrap_or_else(|| last.map_or(BACKOFF_FIRST, |d| d * 2))
        .min(BACKOFF_MAX);
    j.backoff = Some((Instant::now() + wait, wait));
}

/// Why a match's fetch can't work for now, if it can't.
pub(super) fn negative(j: &Jobs, id: &str) -> Option<&'static str> {
    j.negative
        .get(id)
        .filter(|(_, until)| Instant::now() < *until)
        .map(|(why, _)| *why)
}

// ---- job state, read from the queue and the cache ----

#[derive(Debug, PartialEq)]
pub(super) enum State_ {
    None,
    /// An upload's reservation in line, with how many are ahead (0 once its turn came).
    Waiting(usize),
    Fetching,
    Uploading,
    /// Waiting for the parser (or, for a fetch, its download): how many are ahead, and the
    /// estimated seconds until its timeline is ready when recent times allow one.
    Queued(usize, Option<u64>),
    Parsing,
    Done,
    Failed(&'static str),
}

/// A queued file's place for the parser: those parsing and those before it in the fair order.
fn parse_place(j: &Jobs, job: &str) -> (usize, Option<u64>) {
    let s = settings();
    let ahead = j.parsing_now
        + j.queued_order
            .iter()
            .position(|q| q == job)
            .unwrap_or(j.queued_order.len());
    (
        ahead,
        j.stats
            .parse_mean()
            .map(|p| replay_queue::parse_eta(ahead, s.workers, p)),
    )
}

/// A transfer's place in line: how many are ahead of it, and how many of those are fetches.
pub(super) fn line_place(j: &Jobs, job: &str) -> Option<(usize, usize)> {
    let i = j.line_order.iter().position(|q| q == job)?;
    let fetches = j.line_order[..i]
        .iter()
        .filter(|q| j.line.iter().any(|w| &w.job == *q && w.kind == Kind::Fetch))
        .count();
    Some((i, fetches))
}

/// A job's state. Work under way comes before a cached timeline: a stale CDN timeline fetched
/// again (`auto_fetch`) is served meanwhile, and its status follows the new job, so the client
/// watches it and swaps the new timeline in when it's `done`.
pub(super) fn job_state(app: &AppState, job: &str) -> State_ {
    let Some(root) = root(app) else {
        return State_::None;
    };
    let cached = cache_dir(app).join(format!("{job}.json")).exists();
    {
        let j = lock();
        if j.uploading.contains(job) {
            return State_::Uploading;
        }
        if j.granted.contains_key(job) {
            return State_::Waiting(0);
        }
        if let Some(w) = j.line.iter().find(|w| w.job == job) {
            let (ahead, fetches) = line_place(&j, job).unwrap_or((j.line.len(), 0));
            if w.kind == Kind::Upload {
                return State_::Waiting(ahead);
            }
            let s = settings();
            let eta = j
                .stats
                .download_mean()
                .zip(j.stats.parse_mean())
                .map(|(d, p)| {
                    replay_queue::fetch_eta(
                        fetches,
                        s.downloads_at_once,
                        d,
                        j.parsing_now + j.queued_order.len(),
                        s.workers,
                        p,
                    )
                });
            return State_::Queued(ahead, eta);
        }
        if j.fetching.contains(job) {
            return State_::Fetching;
        }
        // A failed refetch leaves the timeline it would have replaced: that's still done.
        if let Some((why, _)) = j.failed.get(job).filter(|_| !cached) {
            return State_::Failed(why);
        }
    }
    if exists_any(&root.join("inbox"), job) {
        let out = root.join("outbox");
        // Started, or finished and waiting for the collector (within a second).
        let started = ["parsing", "json", "failed"]
            .iter()
            .any(|e| out.join(format!("{job}.{e}")).exists());
        if started {
            return State_::Parsing;
        }
        let (ahead, eta) = parse_place(&lock(), job);
        return State_::Queued(ahead, eta);
    }
    if cached {
        return State_::Done;
    }
    State_::None
}

pub(super) fn state_json(s: &State_, source: &str) -> serde_json::Value {
    match s {
        State_::None => serde_json::json!({ "state": "none" }),
        State_::Waiting(ahead) => {
            serde_json::json!({ "state": "waiting", "source": source, "ahead": ahead })
        }
        State_::Fetching => serde_json::json!({ "state": "fetching", "source": source }),
        State_::Uploading => serde_json::json!({ "state": "uploading", "source": source }),
        State_::Queued(ahead, eta) => {
            let mut v = serde_json::json!({ "state": "queued", "source": source, "ahead": ahead });
            if let Some(eta) = eta {
                v["eta_s"] = (*eta).into();
            }
            v
        }
        State_::Parsing => serde_json::json!({ "state": "parsing", "source": source }),
        State_::Done => serde_json::json!({ "state": "done", "source": source }),
        State_::Failed(why) => {
            serde_json::json!({ "state": "failed", "reason": why, "source": source })
        }
    }
}

/// Bytes in the queue's inbox and work directories, and the complete files queued. A transfer
/// under way (in `flight`) counts at its size elsewhere, so its partial file doesn't here.
pub(super) fn queue_usage(root: &FsPath, flight: &HashMap<String, u64>) -> (u64, usize) {
    let mut bytes = 0;
    let mut queued = 0;
    for d in ["inbox", "work"] {
        let Ok(rd) = std::fs::read_dir(root.join(d)) else {
            continue;
        };
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if d == "inbox"
                && name.starts_with('.')
                && flight.contains_key(name.trim_start_matches('.').split('.').next().unwrap_or(""))
            {
                continue;
            }
            if let Ok(m) = e.metadata() {
                bytes += m.len();
                if d == "inbox" && !name.starts_with('.') {
                    queued += 1;
                }
            }
        }
    }
    (bytes, queued)
}

/// Each client's jobs past the line (transferring, queued or parsing): a fair turn counts them.
fn prior(j: &Jobs) -> HashMap<Client, usize> {
    let waiting: HashSet<&str> = j.line.iter().map(|w| w.job.as_str()).collect();
    let mut n: HashMap<Client, usize> = HashMap::new();
    for (job, (client, _)) in &j.owner {
        if !waiting.contains(job.as_str()) {
            *n.entry(client.clone()).or_default() += 1;
        }
    }
    n
}

/// Lapse reservations nobody asks about, then start what the room holds, in the fair order:
/// a fetch moves to downloading, a reservation is granted (held for its upload to start).
pub(super) fn schedule(j: &mut Jobs, root: &FsPath) {
    let s = settings();
    let now = Instant::now();
    for i in replay_queue::lapsed(&j.line, now, s.reserve_ttl)
        .into_iter()
        .rev()
    {
        let w = j.line.remove(i);
        j.owner.remove(&w.job);
        tracing::info!(job = w.job, "replay reservation lapsed");
    }
    // A turn nobody used in time goes, asked about or not: its client starts over at the back.
    let lapsed: Vec<String> = j
        .granted
        .iter()
        .filter(|(_, g)| {
            now.saturating_duration_since(g.touched) >= s.reserve_ttl
                || now.saturating_duration_since(g.at) >= s.grant_use
        })
        .map(|(k, _)| k.clone())
        .collect();
    for job in lapsed {
        j.granted.remove(&job);
        j.owner.remove(&job);
        tracing::info!(job, "replay turn lapsed unused");
    }
    let (bytes, queued) = queue_usage(root, &j.flight);
    let held: u64 =
        j.flight.values().sum::<u64>() + j.granted.values().map(|g| g.bytes).sum::<u64>();
    let room = Room {
        bytes: s.max_queue_bytes.saturating_sub(bytes + held),
        jobs: s
            .max_queued
            .saturating_sub(queued + j.flight.len() + j.granted.len()),
        uploads: s
            .uploads_at_once
            .saturating_sub(j.uploading.len() + j.granted.len()),
        downloads: s.downloads_at_once.saturating_sub(j.downloading.len()),
    };
    let prior = prior(j);
    let order = replay_queue::fair(&j.line, |w| (w.client.as_str(), w.seq), &prior);
    let busy: HashSet<Client> = j
        .uploads_by_client
        .keys()
        .map(IpAddr::to_string)
        .chain(j.granted.values().map(|g| g.client.clone()))
        .collect();
    let mut start = replay_queue::admit(&j.line, &order, room, &busy);
    j.line_order = order
        .iter()
        .filter(|i| !start.contains(i))
        .map(|&i| j.line[i].job.clone())
        .collect();
    start.sort_unstable();
    for i in start.into_iter().rev() {
        let w = j.line.remove(i);
        match w.kind {
            Kind::Upload => {
                j.starts.entry(w.client.clone()).or_default().push(now);
                j.granted.insert(
                    w.job,
                    Grant {
                        bytes: w.bytes,
                        client: w.client,
                        touched: now,
                        at: now,
                    },
                );
            }
            Kind::Fetch => {
                if let Some(tx) = j.turns.remove(&w.job) {
                    let _ = tx.send(());
                }
                j.flight.insert(w.job.clone(), w.bytes);
                j.downloading.insert(w.job);
            }
        }
    }
}

/// A new arrival's client and place in arrival order.
pub(super) fn arrive(j: &mut Jobs, job: &str, client: &Client) -> u64 {
    j.seq += 1;
    let seq = j.seq;
    j.owner.insert(job.to_owned(), (client.clone(), seq));
    seq
}
