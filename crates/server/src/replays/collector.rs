//! Background worker collector: results in, stale jobs out, fair queue ordering, and metrics.

use super::cache::{
    age, cache_dir, exists_any, publish, read_capped, trim_cache_keeping, write_atomic,
};
use super::state::{FAILED_FOR, lock, schedule};
use super::{EXTS, root, settings};
use crate::AppState;
use crate::replay_queue::{self, Client};
use std::collections::{HashMap, HashSet};
use std::path::{Path as FsPath, PathBuf};
use std::time::{Duration, Instant, SystemTime};

/// Make the queue's directories if they're missing (the NixOS module makes them with the
/// right owners), then collect results every second.
pub fn spawn(app: AppState) {
    let Some(root) = root(&app).map(FsPath::to_owned) else {
        return;
    };
    for d in ["inbox", "outbox", "work"] {
        let _ = std::fs::create_dir_all(root.join(d));
    }
    let _ = std::fs::create_dir_all(cache_dir(&app));
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(1));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tick.tick().await;
            let (root, cache, keep) = (
                root.clone(),
                cache_dir(&app),
                app.demo_pool.protected_filenames(),
            );
            let _ = tokio::task::spawn_blocking(move || collect(&root, &cache, &keep)).await;
        }
    });
}

fn out_path(root: &FsPath, job: &str, ext: &str) -> PathBuf {
    root.join("outbox").join(format!("{job}.{ext}"))
}

/// A job's source: fetched jobs are the match's `cdn` scope, uploads a board's.
fn source_of(job: &str) -> crate::metrics::Source {
    if job.ends_with("-cdn") {
        crate::metrics::Source::Fetched
    } else {
        crate::metrics::Source::Uploaded
    }
}

/// A replay job is over: count it by source and outcome, time it, and log a failure.
pub(super) fn job_ended(job: &str, outcome: crate::metrics::JobOutcome, secs: f64) {
    job_ended_as(source_of(job), outcome, secs);
}

pub(super) fn job_ended_as(
    source: crate::metrics::Source,
    outcome: crate::metrics::JobOutcome,
    secs: f64,
) {
    use crate::metrics::{JobOutcome, Label};
    let m = crate::metrics::get();
    m.replay_jobs.inc((source, outcome));
    m.replay_job_s.observe((source,), secs);
    if outcome != JobOutcome::Done {
        use crate::metrics::failures::Part::{Dec, Word};
        crate::metrics::failures::record(
            crate::metrics::failures::FailureKind::ReplayJob,
            outcome.as_str(),
            &[
                Word("replay"),
                Word(source.as_str()),
                Word(outcome.as_str()),
                Word("after"),
                Dec(secs),
                Word("s"),
            ],
        );
    }
}

/// The worker's record of a job (phase times, peak memory, sizes) into the histograms. The
/// worker is untrusted: only finite, non-negative numbers under a day or 64 GiB count.
fn ingest(r: &mapcro_replay::JobStats) {
    let m = crate::metrics::get();
    let secs = |v: Option<f64>| v.filter(|x| x.is_finite() && *x >= 0.0 && *x < 86_400.0);
    let size = |v: Option<u64>| v.filter(|x| *x < 64 << 30).map(|x| x as f64);
    if let Some(v) = secs(r.queue_wait_s) {
        m.queue_wait_s.observe((), v);
    }
    if let Some(v) = secs(r.decompress_s) {
        m.decompress_s.observe((), v);
    }
    if let Some(v) = secs(r.parse_s) {
        m.parse_s.observe((), v);
    }
    if let Some(v) = secs(r.publish_s) {
        m.publish_s.observe((), v);
    }
    if let Some(v) = size(r.peak_rss_bytes) {
        m.parse_peak_rss_bytes.observe((), v);
    }
    if let Some(v) = size(r.peak_anon_bytes) {
        m.parse_peak_anon_bytes.observe((), v);
    }
    if let Some(v) = size(r.zstd_window_bytes) {
        m.zstd_window_bytes.observe((), v);
    }
    if let Some(v) = size(r.demo_bytes) {
        m.demo_bytes.observe((), v);
    }
    if let Some(v) = size(r.timeline_bytes) {
        m.timeline_bytes.observe((), v);
    }
}

fn collect(root: &FsPath, cache: &FsPath, keep: &HashSet<String>) {
    let s = settings();
    let fail = |job: &str, why: &'static str| {
        lock().failed.insert(job.to_owned(), (why, Instant::now()));
    };
    if let Ok(rd) = std::fs::read_dir(root.join("outbox")) {
        for e in rd.flatten() {
            let p = e.path();
            let name = e.file_name().to_string_lossy().into_owned();
            let Some((job, ext)) = name
                .rsplit_once('.')
                .map(|(j, x)| (j.to_owned(), x.to_owned()))
            else {
                continue;
            };
            if name.starts_with('.') || ext == "parsing" {
                continue; // being written, or in progress
            }
            // The per-job record belongs to its result and is read and removed with it. When the
            // result was collected earlier in this pass the record is already gone; one still
            // waiting for its result is left for it. A record with no job at all is only a
            // stale-file cleanup, never worker output to warn about.
            if ext == mapcro_replay::STATS_EXT {
                if !p.exists() {
                    continue;
                }
                let result = out_path(root, &job, "json").exists()
                    || out_path(root, &job, "failed").exists();
                if mapcro_replay::valid_job(&job)
                    && (exists_any(&root.join("inbox"), &job) || result)
                {
                    continue;
                }
                if age(&p) >= s.stale {
                    tracing::warn!(
                        file = name,
                        "replay worker output for no queued job, dropped"
                    );
                    let _ = std::fs::remove_file(&p);
                }
                continue;
            }
            // Only results for jobs this server queued, bound to the job's own scope: a worker
            // can't publish a timeline nobody asked for (security review 2026-11-08, M2).
            if !mapcro_replay::valid_job(&job)
                || !(ext == "json" || ext == "failed")
                || !exists_any(&root.join("inbox"), &job)
            {
                tracing::warn!(
                    file = name,
                    "replay worker output for no queued job, dropped"
                );
                let _ = std::fs::remove_file(&p);
                continue;
            }
            let bytes = read_capped(&p, mapcro_replay::timeline::MAX_BYTES);
            let mut parsed = false;
            if ext == "failed" {
                let said = bytes.unwrap_or_default();
                let why = mapcro_replay::reason::ALL
                    .iter()
                    .copied()
                    .find(|r| r.as_bytes() == said.trim_ascii())
                    .unwrap_or(mapcro_replay::reason::PARSE_FAILED);
                tracing::info!(job, why, "replay job failed");
                fail(&job, why);
            } else {
                let checked = bytes
                    .ok_or("unreadable or too large")
                    .and_then(|b| mapcro_replay::timeline::validate(&b))
                    .and_then(|t| {
                        if t.match_id == mapcro_replay::job_match_id(&job) {
                            Ok(t)
                        } else {
                            Err("wrong match")
                        }
                    });
                match checked.and_then(|t| serde_json::to_vec(&t).map_err(|_| "json")) {
                    Ok(bytes) => match write_atomic(&cache.join(format!("{job}.json")), &bytes) {
                        Ok(()) => {
                            parsed = true;
                            tracing::info!(job, bytes = bytes.len(), "replay timeline cached");
                        }
                        Err(e) => {
                            tracing::error!(error = %e, job, "replay cache not written");
                            fail(&job, mapcro_replay::reason::PARSE_FAILED);
                        }
                    },
                    Err(why) => {
                        tracing::warn!(job, why, "replay worker output refused");
                        fail(&job, mapcro_replay::reason::PARSE_FAILED);
                    }
                }
            }
            // The job is over: count it, with the worker's record of it; its result and its demo go.
            let queued_for = EXTS
                .iter()
                .map(|x| root.join("inbox").join(format!("{job}.{x}")))
                .find(|f| f.exists())
                .map(|f| age(&f).as_secs_f64());
            let outcome = if parsed {
                crate::metrics::JobOutcome::Done
            } else {
                crate::metrics::JobOutcome::from_code(
                    lock().failed.get(&job).map_or("parse_failed", |f| f.0),
                )
            };
            job_ended(&job, outcome, queued_for.unwrap_or(0.0));
            let record = out_path(root, &job, mapcro_replay::STATS_EXT);
            if let Some(stats) = read_capped(&record, mapcro_replay::JobStats::MAX_BYTES)
                .and_then(|b| serde_json::from_slice::<mapcro_replay::JobStats>(&b).ok())
            {
                ingest(&stats);
            }
            let _ = std::fs::remove_file(&record);
            let _ = std::fs::remove_file(&p);
            for x in EXTS {
                let _ = std::fs::remove_file(root.join("inbox").join(format!("{job}.{x}")));
            }
            let mut j = lock();
            // Seen parsing for a while, or finished between two looks (under a second). Only a
            // parse that made a timeline is a sample: a refusal or a crash ends in no time and
            // would make the wait look shorter than it is.
            let took = j
                .parse_started
                .remove(&job)
                .map_or(1.0, |t| t.elapsed().as_secs_f64().max(1.0));
            if parsed {
                j.stats.parsed(took);
            }
            j.owner.remove(&job);
        }
    }
    // A queued job the worker never took (it's down) and partial transfers nobody finished. A
    // job being parsed is the worker's (its own wall clock bounds it): its age counts from when
    // its parse was first seen, not from its arrival, so a long wait in the queue doesn't
    // delete a demo under the parser.
    let (busy, parsing): (HashSet<String>, HashMap<String, Instant>) = {
        let j = lock();
        (
            j.uploading.iter().chain(&j.fetching).cloned().collect(),
            j.parse_started.clone(),
        )
    };
    let out = root.join("outbox");
    if let Ok(rd) = std::fs::read_dir(root.join("inbox")) {
        for e in rd.flatten() {
            let p = e.path();
            let name = e.file_name().to_string_lossy().into_owned();
            let job = name
                .trim_start_matches('.')
                .split('.')
                .next()
                .unwrap_or("")
                .to_owned();
            if name == mapcro_replay::ORDER_FILE || busy.contains(&job) {
                continue;
            }
            let aged = if !name.starts_with('.') && out.join(format!("{job}.parsing")).exists() {
                parsing.get(&job).is_some_and(|t| t.elapsed() >= s.stale)
            } else {
                age(&p) >= s.stale
            };
            if !aged {
                continue;
            }
            let _ = std::fs::remove_file(&p);
            if !name.starts_with('.') && mapcro_replay::valid_job(&job) {
                fail(&job, mapcro_replay::reason::TIMEOUT);
                job_ended(
                    &job,
                    crate::metrics::JobOutcome::Timeout,
                    s.stale.as_secs_f64(),
                );
            }
        }
    }
    lock().failed.retain(|_, (_, at)| at.elapsed() < FAILED_FOR);
    order(root);
    trim_cache_keeping(cache, s.max_cache_bytes, keep);
}

/// The queue as it stands: note what's parsing and since when, put the queued files in the fair
/// order and write it for the worker (`inbox/.order`), forget jobs that left, and start what the
/// room now holds.
fn order(root: &FsPath) {
    let inbox = root.join("inbox");
    let queued: Vec<(String, SystemTime)> = std::fs::read_dir(&inbox)
        .map(|rd| {
            rd.flatten()
                .filter_map(|e| {
                    let name = e.file_name().to_string_lossy().into_owned();
                    let (job, ext) = name.rsplit_once('.')?;
                    (EXTS.contains(&ext) && mapcro_replay::valid_job(job)).then(|| {
                        (
                            job.to_owned(),
                            e.metadata()
                                .and_then(|m| m.modified())
                                .unwrap_or(SystemTime::UNIX_EPOCH),
                        )
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let out = root.join("outbox");
    let started = |job: &str| {
        ["parsing", "json", "failed"]
            .iter()
            .any(|e| out.join(format!("{job}.{e}")).exists())
    };
    let (parsing, waiting): (Vec<_>, Vec<_>) =
        queued.into_iter().partition(|(job, _)| started(job));
    let mut j = lock();
    let now = Instant::now();
    for (job, _) in &parsing {
        j.parse_started.entry(job.clone()).or_insert(now);
    }
    let on_disk: HashSet<&str> = parsing
        .iter()
        .chain(&waiting)
        .map(|(job, _)| job.as_str())
        .collect();
    let live: HashSet<String> = j
        .line
        .iter()
        .map(|w| w.job.clone())
        .chain(j.granted.keys().cloned())
        .chain(j.uploading.iter().cloned())
        .chain(j.fetching.iter().cloned())
        .collect();
    j.owner
        .retain(|job, _| on_disk.contains(job.as_str()) || live.contains(job));
    // Only those parsing now: a parse the worker put back (it restarted) starts afresh.
    let now_parsing: HashSet<&str> = parsing.iter().map(|(job, _)| job.as_str()).collect();
    j.parse_started
        .retain(|job, _| now_parsing.contains(job.as_str()));
    // A file the server knows nothing of (queued before a restart) is its own client, in the
    // order its file arrived.
    let keyed: Vec<(String, Client, u64)> = waiting
        .iter()
        .map(|(job, at)| match j.owner.get(job) {
            Some((c, seq)) => (job.clone(), c.clone(), *seq),
            None => (
                job.clone(),
                format!("job:{job}"),
                at.duration_since(SystemTime::UNIX_EPOCH)
                    .map_or(0, |d| d.as_millis() as u64),
            ),
        })
        .collect();
    let mut prior: HashMap<Client, usize> = HashMap::new();
    for (job, _) in &parsing {
        if let Some((c, _)) = j.owner.get(job) {
            *prior.entry(c.clone()).or_default() += 1;
        }
    }
    let order: Vec<String> = replay_queue::fair(&keyed, |(_, c, seq)| (c.as_str(), *seq), &prior)
        .into_iter()
        .map(|i| keyed[i].0.clone())
        .collect();
    let changed = order != j.queued_order;
    j.queued_order = order.clone();
    j.parsing_now = parsing.len();
    schedule(&mut j, root);
    drop(j);
    if changed || !inbox.join(mapcro_replay::ORDER_FILE).exists() {
        let mut text = order.join("\n");
        text.push('\n');
        if let Err(e) = publish(&inbox, mapcro_replay::ORDER_FILE, text.as_bytes()) {
            tracing::warn!(error = %e, "replay order not written");
        }
    }
}
