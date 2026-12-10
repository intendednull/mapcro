//! Cached timelines, validators, board match lists, and safe atomic queue file helpers.

use super::{ATTACHED_MAX, EXTS, scope_of};
use crate::{AppState, links};
use axum::http::{HeaderMap, header};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::path::{Path as FsPath, PathBuf};
use std::time::{Duration, SystemTime};
use tokio::io::AsyncReadExt;

pub(super) fn cache_dir(app: &AppState) -> PathBuf {
    app.config.data_dir.join("replays")
}

/// Where a job's timeline is cached.
pub(super) fn cached_path(app: &AppState, job: &str) -> PathBuf {
    cache_dir(app).join(format!("{job}.json"))
}

pub(super) fn exists_any(dir: &FsPath, job: &str) -> bool {
    EXTS.iter().any(|e| dir.join(format!("{job}.{e}")).exists())
}

/// The worker reads queued files as a member of the queue's group (nix/module.nix): set on the
/// open file, never by path.
pub(super) fn group_readable() -> std::fs::Permissions {
    use std::os::unix::fs::PermissionsExt;
    std::fs::Permissions::from_mode(0o640)
}

/// A cached timeline's format stamp (0 before the stamp) and its `source` (`client` when it was
/// parsed on the user's machine), if it can be read.
#[derive(Deserialize)]
pub(super) struct Stamp {
    #[serde(default)]
    pub(super) format: u32,
    #[serde(default)]
    pub(super) source: String,
}

pub(super) async fn cached_stamp(app: &AppState, job: &str) -> Option<Stamp> {
    let bytes = tokio::fs::read(cached_path(app, job)).await.ok()?;
    serde_json::from_slice::<Stamp>(&bytes).ok()
}

pub(super) fn is_stale(s: &Stamp) -> bool {
    s.format < mapcro_replay::timeline::FORMAT
}

/// Whether a cached timeline predates the worker's current format (backlog, "Replay timeline
/// format versions"): it lacks the layers added since.
pub(super) async fn stale(app: &AppState, job: &str) -> bool {
    cached_stamp(app, job).await.is_some_and(|s| is_stale(&s))
}

/// A cached timeline as the route answers it: its validator, and its bytes unless the caller
/// said it holds that very file (`If-None-Match`).
pub(super) struct Found {
    pub(super) etag: Option<String>,
    pub(super) bytes: Option<Vec<u8>>,
}

/// The answer's header that names the cached timeline sent (its validator), and the request's
/// that lists the ones the caller holds: what the client's timeline cache reads and sends
/// (web/src/player/api.ts). Names of our own beside `ETag` and `If-None-Match`, because a proxy
/// that compresses an answer rewrites those two: Caddy's `encode` adds `-zstd` to the `ETag` it
/// passes on and takes it off only the last of a list sent back. It leaves this route alone
/// today only because the route compresses its own answer first (`crate::compression`), which
/// the cache shouldn't hang on (docs/deploy.md).
pub(super) const TIMELINE_HEADER: &str = "x-mapcro-timeline";
pub(super) const HELD_HEADER: &str = "x-mapcro-held";

/// A cached timeline's validator (sessions.md §4.3, the client's timeline cache): which file it
/// is, `cdn` (the same for every board) or a board's own upload, and a hash of its scope, its
/// length and when it was written. A file written again gets another, so a client that sends the
/// one it holds is told "the same" (304) without the file being sent. Past the prefix it no
/// longer spells out the file's size and when it was written, which a view link would read.
/// It isn't a secret: the hash is unsalted, so someone who knows or guesses the size can search
/// the write time offline. Nothing here needs more than that.
fn timeline_etag(scope: &str, meta: &std::fs::Metadata) -> Option<String> {
    let written = meta
        .modified()
        .ok()?
        .duration_since(SystemTime::UNIX_EPOCH)
        .ok()?
        .as_nanos();
    let file = &links::hash(&format!("{scope}-{}-{written}", meta.len()))[..16];
    Some(if scope == "cdn" {
        format!("\"cdn-{file}\"")
    } else {
        format!("\"up-{file}\"")
    })
}

/// Whether the request names `etag` among the validators it holds: in our own header or in
/// `If-None-Match`, any of a list, weak or strong.
fn holds(headers: &HeaderMap, etag: &str) -> bool {
    [HELD_HEADER, header::IF_NONE_MATCH.as_str()]
        .into_iter()
        .flat_map(|name| headers.get_all(name))
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .any(|t| t.trim().trim_start_matches("W/") == etag)
}

/// Read a cached timeline, unless the caller holds it already.
pub(super) async fn read_unless_held(
    path: &FsPath,
    scope: &str,
    headers: &HeaderMap,
) -> std::io::Result<Found> {
    let etag = tokio::fs::metadata(path)
        .await
        .ok()
        .and_then(|m| timeline_etag(scope, &m));
    if etag.as_deref().is_some_and(|t| holds(headers, t)) {
        // Held, and still readable (its first byte): one that isn't falls through to the next
        // tier, as it would for a caller that holds nothing.
        tokio::fs::File::open(path)
            .await?
            .take(1)
            .read_to_end(&mut Vec::with_capacity(1))
            .await?;
        return Ok(Found { etag, bytes: None });
    }
    Ok(Found {
        etag,
        bytes: Some(tokio::fs::read(path).await?),
    })
}

pub(super) fn attached_path(app: &AppState, board: &str) -> PathBuf {
    app.config
        .data_dir
        .join("attached")
        .join(format!("{}.json", scope_of(board)))
}

pub(super) async fn read_attached(app: &AppState, board: &str) -> Vec<u64> {
    let Ok(bytes) = tokio::fs::read(attached_path(app, board)).await else {
        return Vec::new();
    };
    let ids: Vec<u64> = serde_json::from_slice(&bytes).unwrap_or_default();
    ids.into_iter().take(ATTACHED_MAX).collect()
}

/// A new file, never through a symbolic link or over an existing file.
pub(super) fn new_file(path: &FsPath) -> std::io::Result<std::fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)
}

/// A worker's file, not through a link, at most `max` bytes.
pub(super) fn read_capped(path: &FsPath, max: u64) -> Option<Vec<u8>> {
    use std::io::Read;
    use std::os::unix::fs::OpenOptionsExt;
    let f = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)
        .ok()?;
    if !f.metadata().ok()?.is_file() {
        return None;
    }
    let mut out = Vec::new();
    f.take(max + 1).read_to_end(&mut out).ok()?;
    (out.len() as u64 <= max).then_some(out)
}

pub(super) fn age(path: &FsPath) -> Duration {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| SystemTime::now().duration_since(t).ok())
        .unwrap_or_default()
}

pub(crate) fn write_atomic(path: &FsPath, bytes: &[u8]) -> std::io::Result<()> {
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, bytes)?;
    std::fs::rename(&tmp, path)
}

/// Write `name` in `dir` the way the queue's files are written: a new file, never through a
/// link, group-readable, renamed in.
pub(super) fn publish(dir: &FsPath, name: &str, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let tmp = dir.join(format!("{name}.tmp"));
    let _ = std::fs::remove_file(&tmp);
    let mut f = new_file(&tmp)?;
    f.set_permissions(group_readable())?;
    f.write_all(bytes)?;
    drop(f);
    std::fs::rename(&tmp, dir.join(name))
}

/// Past the cache's byte cap, the least recently written timelines go. A clone's upload is a
/// hard link to its source's (`carry_to_clone`): its bytes count once, and free only when the
/// last name goes.
#[cfg(test)]
pub(super) fn trim_cache(cache: &FsPath, max: u64) {
    trim_cache_keeping(cache, max, &HashSet::new());
}

/// Like [`trim_cache`], preserving every filename in `keep` (e.g. pooled demo matches' `-cdn.json`)
/// from eviction while they remain in the pool.
pub(super) fn trim_cache_keeping(cache: &FsPath, max: u64, keep: &HashSet<String>) {
    use std::os::unix::fs::MetadataExt;
    let Ok(rd) = std::fs::read_dir(cache) else {
        return;
    };
    let mut files: Vec<(SystemTime, u64, u64, PathBuf)> = rd
        .flatten()
        .filter_map(|e| {
            let m = e.metadata().ok()?;
            Some((m.modified().ok()?, m.ino(), m.len(), e.path()))
        })
        .collect();
    let mut names: HashMap<u64, usize> = HashMap::new();
    let mut total: u64 = 0;
    for (_, ino, len, _) in &files {
        let n = names.entry(*ino).or_default();
        if *n == 0 {
            total += len;
        }
        *n += 1;
    }
    if total <= max {
        return;
    }
    files.sort();
    for (_, ino, len, p) in files {
        if total <= max {
            break;
        }
        if p.file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| keep.contains(n))
        {
            continue;
        }
        if std::fs::remove_file(&p).is_ok() {
            let n = names.entry(ino).or_default();
            *n = n.saturating_sub(1);
            if *n == 0 {
                total -= len;
            }
        }
    }
}
