//! Demo upload streaming, upload slot reservations, and cancellation.

use super::cache::{cache_dir, cached_path, exists_any, group_readable};
use super::http::{editor, err, json};
use super::state::{
    PER_CLIENT_WAITING, State_, arrive, job_state, line_place, lock, over_limit, schedule,
    state_json,
};
use super::{Settings, job_name, root, scope_of, settings};
use crate::AppState;
use crate::api::{client_ip, client_key};
use crate::replay_queue::{Kind, Waiting};
use axum::body::Body;
use axum::extract::{ConnectInfo, Path, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use futures_util::StreamExt;
use serde::Deserialize;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path as FsPath, PathBuf};
use std::time::Instant;
use tokio::io::AsyncWriteExt;

/// `POST /api/boards/{board}/replays/{id}/upload`: an editor's `.dem`, streamed to the queue.
pub(super) async fn upload(
    State(app): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path((board, id)): Path<(String, String)>,
    headers: HeaderMap,
    body: Body,
) -> Response {
    if let Err(r) = editor(&app, &board, &headers).await {
        return r;
    }
    if !crate::matches::valid_id(&id) {
        return err(StatusCode::BAD_REQUEST, "bad_id");
    }
    if let Some(why) = crate::matches::refused(&app, &id).await {
        return err(StatusCode::UNPROCESSABLE_ENTITY, why);
    }
    let Some(root) = root(&app).map(FsPath::to_owned) else {
        return err(StatusCode::SERVICE_UNAVAILABLE, "replays_off");
    };
    let s = settings();
    let declared = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok());
    if declared.is_some_and(|n| n > s.max_upload) {
        return err(StatusCode::PAYLOAD_TOO_LARGE, "too_large");
    }
    let job = job_name(&id, &scope_of(&board));
    match job_state(&app, &job) {
        State_::Uploading | State_::Queued(..) | State_::Parsing | State_::Fetching => {
            return err(StatusCode::CONFLICT, "in_progress");
        }
        _ => {}
    }
    let client = client_key(client_ip(peer, &headers));
    let cap = {
        let mut j = lock();
        if j.uploads_by_client.get(&client).copied().unwrap_or(0) >= 1 {
            return err(StatusCode::TOO_MANY_REQUESTS, "busy");
        }
        if j.uploading.contains(&job) {
            return err(StatusCode::CONFLICT, "in_progress");
        }
        // Its reservation's turn came (the client reserved first, spec §6a; the turn counted
        // against the hourly limit when given), or it takes a turn now if one is free for it;
        // else the line is ahead of it.
        let cap = match j.granted.get(&job) {
            Some(g) => g.bytes.min(s.max_upload),
            None => {
                if j.line.iter().any(|w| w.job == job) {
                    return err(StatusCode::SERVICE_UNAVAILABLE, "queue_full");
                }
                if over_limit(&mut j, &client.to_string()) {
                    return err(StatusCode::TOO_MANY_REQUESTS, "rate_limited");
                }
                let bytes = declared.unwrap_or(s.max_upload);
                let seq = arrive(&mut j, &job, &client.to_string());
                j.line.push(Waiting {
                    job: job.clone(),
                    client: client.to_string(),
                    kind: Kind::Upload,
                    seq,
                    bytes,
                    touched: Instant::now(),
                });
                schedule(&mut j, &root);
                if !j.granted.contains_key(&job) {
                    j.line.retain(|w| w.job != job);
                    j.owner.remove(&job);
                    j.line_order.retain(|q| *q != job);
                    return err(StatusCode::SERVICE_UNAVAILABLE, "queue_full");
                }
                bytes
            }
        };
        let g = j.granted.remove(&job);
        if !j.owner.contains_key(&job) {
            arrive(
                &mut j,
                &job,
                &g.map_or_else(|| client.to_string(), |g| g.client),
            );
        }
        j.uploading.insert(job.clone());
        j.flight.insert(job.clone(), cap);
        *j.uploads_by_client.entry(client).or_default() += 1;
        j.failed.remove(&job);
        cap
    };
    // Released however the upload ends, a dropped connection included (hyper drops this
    // future): the slot frees and a partial file goes.
    let slot = UploadSlot {
        job: job.clone(),
        client,
        root: root.clone(),
    };
    let result = receive(&root, &job, body, s, cap).await;
    drop(slot);
    match result {
        Ok(bytes) => {
            // A new upload replaces this board's older timeline for the match.
            let _ = tokio::fs::remove_file(cache_dir(&app).join(format!("{job}.json"))).await;
            tracing::info!(match_id = id, bytes, "replay uploaded");
            (
                StatusCode::ACCEPTED,
                axum::Json(serde_json::json!({ "state": "queued", "source": "upload" })),
            )
                .into_response()
        }
        Err((code, why)) => err(code, why),
    }
}

#[derive(Deserialize)]
struct ReserveBody {
    bytes: u64,
}

/// `POST /api/boards/{board}/replays/{id}/reserve` `{"bytes": n}`: an editor's place in line
/// for an upload of `n` bytes (spec §6a). The client asks again every few seconds, which keeps
/// the reservation; one not asked about for `REPLAY_RESERVE_TTL_S` lapses. It answers `ready`
/// (send the file now), `waiting` with how many are ahead, or `done` when the board already
/// has the match's fetched replay (nothing to send).
pub(super) async fn reserve(
    State(app): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path((board, id)): Path<(String, String)>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    if let Err(r) = editor(&app, &board, &headers).await {
        return r;
    }
    if !crate::matches::valid_id(&id) {
        return err(StatusCode::BAD_REQUEST, "bad_id");
    }
    if let Some(why) = crate::matches::refused(&app, &id).await {
        return err(StatusCode::UNPROCESSABLE_ENTITY, why);
    }
    let Some(root) = root(&app).map(FsPath::to_owned) else {
        return err(StatusCode::SERVICE_UNAVAILABLE, "replays_off");
    };
    let Ok(ReserveBody { bytes }) = serde_json::from_slice(&body) else {
        return err(StatusCode::BAD_REQUEST, "bad_request");
    };
    let s = settings();
    if bytes > s.max_upload {
        return err(StatusCode::PAYLOAD_TOO_LARGE, "too_large");
    }
    if bytes < 8 {
        return err(StatusCode::UNSUPPORTED_MEDIA_TYPE, "not_a_replay");
    }
    // The match's replay from Valve is here already, or being fetched again in a newer format:
    // the board uses it (spec §6a, Dedupe).
    if cached_path(&app, &job_name(&id, "cdn")).exists() {
        return json(state_json(&State_::Done, "cdn"));
    }
    let job = job_name(&id, &scope_of(&board));
    match job_state(&app, &job) {
        State_::Uploading | State_::Queued(..) | State_::Parsing => {
            return err(StatusCode::CONFLICT, "in_progress");
        }
        _ => {}
    }
    let client = client_key(client_ip(peer, &headers)).to_string();
    let mut j = lock();
    let now = Instant::now();
    if let Some(g) = j.granted.get_mut(&job) {
        g.touched = now;
        g.bytes = g.bytes.max(bytes);
        return json(serde_json::json!({ "state": "ready", "source": "upload" }));
    }
    if let Some(w) = j.line.iter_mut().find(|w| w.job == job) {
        w.touched = now;
        w.bytes = bytes;
    } else {
        if over_limit(&mut j, &client) {
            return err(StatusCode::TOO_MANY_REQUESTS, "rate_limited");
        }
        if j.line
            .iter()
            .filter(|w| w.kind == Kind::Upload && w.client == client)
            .count()
            >= PER_CLIENT_WAITING
        {
            return err(StatusCode::TOO_MANY_REQUESTS, "busy");
        }
        // The last resort: a line this long won't move for a long while.
        if j.line.len() >= s.max_waiting {
            return err(StatusCode::SERVICE_UNAVAILABLE, "queue_full");
        }
        let seq = arrive(&mut j, &job, &client);
        j.line.push(Waiting {
            job: job.clone(),
            client,
            kind: Kind::Upload,
            seq,
            bytes,
            touched: now,
        });
        j.failed.remove(&job);
    }
    schedule(&mut j, &root);
    if j.granted.contains_key(&job) {
        return json(serde_json::json!({ "state": "ready", "source": "upload" }));
    }
    let ahead = line_place(&j, &job).map_or(j.line.len(), |(a, _)| a);
    json(state_json(&State_::Waiting(ahead), "upload"))
}

/// `DELETE /api/boards/{board}/replays/{id}/reserve`: the editor gave up waiting (cancelled).
pub(super) async fn release(
    State(app): State<AppState>,
    Path((board, id)): Path<(String, String)>,
    headers: HeaderMap,
) -> Response {
    if let Err(r) = editor(&app, &board, &headers).await {
        return r;
    }
    if !crate::matches::valid_id(&id) {
        return err(StatusCode::BAD_REQUEST, "bad_id");
    }
    let Some(root) = root(&app).map(FsPath::to_owned) else {
        return err(StatusCode::SERVICE_UNAVAILABLE, "replays_off");
    };
    let job = job_name(&id, &scope_of(&board));
    let mut j = lock();
    let had = j.granted.remove(&job).is_some()
        || j.line
            .iter()
            .any(|w| w.job == job && w.kind == Kind::Upload);
    j.line.retain(|w| !(w.job == job && w.kind == Kind::Upload));
    if had {
        j.owner.remove(&job);
        schedule(&mut j, &root);
    }
    StatusCode::NO_CONTENT.into_response()
}

/// An upload in flight: its place in the limits, and its partial file.
struct UploadSlot {
    job: String,
    client: IpAddr,
    root: PathBuf,
}

impl Drop for UploadSlot {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(self.root.join("inbox").join(format!(".{}.part", self.job)));
        let mut j = lock();
        j.uploading.remove(&self.job);
        j.flight.remove(&self.job);
        if !exists_any(&self.root.join("inbox"), &self.job) {
            j.owner.remove(&self.job); // it never reached the queue
        }
        if let Some(n) = j.uploads_by_client.get_mut(&self.client) {
            *n = n.saturating_sub(1);
            if *n == 0 {
                j.uploads_by_client.remove(&self.client);
            }
        }
        // Its room is free (or its file now holds it): the next in line may start.
        schedule(&mut j, &self.root);
    }
}

/// Stream `body` to `inbox/.<job>.part` under the caps, check the magic, then queue it.
async fn receive(
    root: &FsPath,
    job: &str,
    body: Body,
    s: &Settings,
    cap: u64,
) -> Result<u64, (StatusCode, &'static str)> {
    let inbox = root.join("inbox");
    let part = inbox.join(format!(".{job}.part"));
    // Never through a link, never over a file that's there (security review 2026-11-08, M1).
    let mut file = tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(&part)
        .await
        .map_err(|e| {
            tracing::error!(error = %e, "replay inbox not writable");
            (StatusCode::INTERNAL_SERVER_ERROR, "internal")
        })?;
    file.set_permissions(group_readable())
        .await
        .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "internal"))?;
    let deadline = tokio::time::Instant::now() + s.transfer;
    let mut stream = body.into_data_stream();
    let mut n: u64 = 0;
    let mut head: Vec<u8> = Vec::with_capacity(8);
    let outcome: Result<(), (StatusCode, &'static str)> = async {
        loop {
            let wait = s
                .idle
                .min(deadline.saturating_duration_since(tokio::time::Instant::now()));
            let chunk = match tokio::time::timeout(wait, stream.next()).await {
                Err(_) => return Err((StatusCode::REQUEST_TIMEOUT, "timeout")),
                Ok(None) => break,
                Ok(Some(Err(_))) => return Err((StatusCode::BAD_REQUEST, "aborted")),
                Ok(Some(Ok(c))) => c,
            };
            n += chunk.len() as u64;
            if n > cap {
                return Err((StatusCode::PAYLOAD_TOO_LARGE, "too_large"));
            }
            if head.len() < 8 {
                head.extend(chunk.iter().take(8 - head.len()));
                if head.len() == 8 && head != mapcro_replay::DEM_MAGIC {
                    return Err((StatusCode::UNSUPPORTED_MEDIA_TYPE, "not_a_replay"));
                }
            }
            file.write_all(&chunk)
                .await
                .map_err(|_| (StatusCode::INSUFFICIENT_STORAGE, "queue_full"))?;
        }
        if head.len() < 8 {
            return Err((StatusCode::UNSUPPORTED_MEDIA_TYPE, "not_a_replay"));
        }
        file.flush()
            .await
            .map_err(|_| (StatusCode::INSUFFICIENT_STORAGE, "queue_full"))?;
        Ok(())
    }
    .await;
    drop(file);
    match outcome {
        Ok(()) => {
            tokio::fs::rename(&part, inbox.join(format!("{job}.dem")))
                .await
                .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "internal"))?;
            Ok(n)
        }
        Err(e) => {
            let _ = tokio::fs::remove_file(&part).await;
            Err(e)
        }
    }
}
