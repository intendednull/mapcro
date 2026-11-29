//! Client-parsed timelines (`POST /api/boards/{board}/replays/{id}/timeline`): body caps,
//! gzip decoding, format/shape validation, and server-stamped caching.

use super::cache::{cached_path, write_atomic};
use super::collector::job_ended_as;
use super::http::{editor, err, json};
use super::state::{HOUR, State_, job_state, lock, state_json};
use super::{job_name, root, scope_of, settings};
use crate::AppState;
use crate::api::{client_ip, client_key};
use axum::body::Body;
use axum::extract::{ConnectInfo, Path, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use futures_util::StreamExt;
use serde::Deserialize;
use std::net::SocketAddr;
use std::time::{Duration, Instant};

/// The `source` the server stamps on a timeline parsed on the user's machine.
pub(crate) const CLIENT_SOURCE: &str = "client";

/// Why a client-parsed timeline was refused: the status and the code (`{"error": code}`).
type Refusal = (StatusCode, &'static str);

/// Read a body of at most `cap` bytes, `idle` at most between chunks.
async fn read_capped_body(body: Body, cap: u64, idle: Duration) -> Result<Vec<u8>, Refusal> {
    let mut stream = body.into_data_stream();
    let mut out = Vec::new();
    loop {
        match tokio::time::timeout(idle, stream.next()).await {
            Err(_) => return Err((StatusCode::REQUEST_TIMEOUT, "timeout")),
            Ok(None) => return Ok(out),
            Ok(Some(Err(_))) => return Err((StatusCode::BAD_REQUEST, "aborted")),
            Ok(Some(Ok(chunk))) => {
                if (out.len() + chunk.len()) as u64 > cap {
                    return Err((StatusCode::PAYLOAD_TOO_LARGE, "too_large"));
                }
                out.extend_from_slice(&chunk);
            }
        }
    }
}

/// A client-parsed timeline's body to its checked, server-stamped bytes: decoded under the
/// decoded cap (`timeline::MAX_BYTES`, so a gzip bomb stops there), its format stamp checked
/// before anything else (an old app hears "update", not a shape error), then the same checks a
/// worker's timeline gets (`collect`), and `source` set to `client` by the server.
fn check_client_timeline(body: &[u8], gzip: bool, match_id: u64) -> Result<Vec<u8>, Refusal> {
    use mapcro_replay::timeline::{FORMAT, MAX_BYTES, validate};
    use std::io::Read;
    let unprocessable = StatusCode::UNPROCESSABLE_ENTITY;
    let decoded;
    let json = if gzip {
        let mut out = Vec::new();
        flate2::read::GzDecoder::new(body)
            .take(MAX_BYTES + 1)
            .read_to_end(&mut out)
            .map_err(|_| (StatusCode::BAD_REQUEST, "bad_encoding"))?;
        decoded = out;
        &decoded[..]
    } else {
        body
    };
    if json.len() as u64 > MAX_BYTES {
        return Err((StatusCode::PAYLOAD_TOO_LARGE, "too_large"));
    }
    #[derive(Deserialize)]
    struct Stamp {
        #[serde(default)]
        format: u32,
    }
    let Stamp { format } =
        serde_json::from_slice(json).map_err(|_| (unprocessable, "not_a_timeline"))?;
    if format < FORMAT {
        return Err((unprocessable, "outdated_parser"));
    }
    if format > FORMAT {
        return Err((unprocessable, "newer_parser"));
    }
    let mut t = validate(json).map_err(|_| (unprocessable, "not_a_timeline"))?;
    if t.match_id != match_id {
        return Err((unprocessable, "wrong_match"));
    }
    t.source = CLIENT_SOURCE.to_owned();
    serde_json::to_vec(&t).map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "internal"))
}

/// A refusal's words for the person: only where the code alone doesn't say what to do.
fn refusal_message(code: &str) -> Option<&'static str> {
    match code {
        "outdated_parser" => Some("Update the mapcro app"),
        "newer_parser" => Some("This mapcro app is newer than the server. Try again later"),
        _ => None,
    }
}

/// `POST /api/boards/{board}/replays/{id}/timeline`: a timeline parsed on the user's machine
/// (the desktop app, later a parse in the browser), JSON, gzipped (`Content-Encoding: gzip`) or
/// not (spec §6a, "Timelines parsed on the user's machine"). It takes no queue slot and no parse:
/// it is checked as a worker's timeline is and cached for this board alone, as an upload's is
/// (a forger reaches only a board they can draw on anyway). The mode refusal holds as for
/// uploads: the timeline carries no mode, so only the match's metadata can say Brawl.
pub(super) async fn client_timeline(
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
    let Ok(match_id) = id.parse::<u64>() else {
        return err(StatusCode::BAD_REQUEST, "bad_id");
    };
    if let Some(why) = crate::matches::refused(&app, &id).await {
        return err(StatusCode::UNPROCESSABLE_ENTITY, why);
    }
    if root(&app).is_none() {
        return err(StatusCode::SERVICE_UNAVAILABLE, "replays_off");
    }
    let s = settings();
    let encoding = headers
        .get(header::CONTENT_ENCODING)
        .map(|v| v.to_str().unwrap_or("?").trim().to_ascii_lowercase());
    let gzip = match encoding.as_deref() {
        None | Some("identity") => false,
        Some("gzip" | "x-gzip") => true,
        Some(_) => return err(StatusCode::UNSUPPORTED_MEDIA_TYPE, "unsupported_encoding"),
    };
    // Sent plain, the body is the decoded timeline: its cap is the decoded one.
    let cap = if gzip {
        s.max_timeline_body
    } else {
        mapcro_replay::timeline::MAX_BYTES
    };
    let declared = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok());
    let started = Instant::now();
    let refused = |code: StatusCode, why: &'static str| {
        job_ended_as(
            crate::metrics::Source::Client,
            crate::metrics::JobOutcome::from_code(why),
            started.elapsed().as_secs_f64(),
        );
        let mut v = serde_json::json!({ "error": why });
        if let Some(m) = refusal_message(why) {
            v["message"] = m.into();
        }
        (code, axum::Json(v)).into_response()
    };
    if declared.is_some_and(|n| n > cap) {
        return refused(StatusCode::PAYLOAD_TOO_LARGE, "too_large");
    }
    let job = job_name(&id, &scope_of(&board));
    match job_state(&app, &job) {
        State_::Uploading | State_::Queued(..) | State_::Parsing => {
            return err(StatusCode::CONFLICT, "in_progress");
        }
        _ => {}
    }
    {
        // Every timeline sent counts, taken or not: the check is the cost.
        let client = client_key(client_ip(peer, &headers)).to_string();
        let mut j = lock();
        let now = Instant::now();
        j.timelines.retain(|_, v| {
            v.retain(|t| now.duration_since(*t) < HOUR);
            !v.is_empty()
        });
        let sent = j.timelines.entry(client).or_default();
        if sent.len() >= s.timelines_per_client {
            drop(j);
            return err(StatusCode::TOO_MANY_REQUESTS, "rate_limited");
        }
        sent.push(now);
    }
    let bytes = match read_capped_body(body, cap, s.idle).await {
        Ok(b) => b,
        Err((code, why)) => return refused(code, why),
    };
    let path = cached_path(&app, &job);
    let checked = tokio::task::spawn_blocking(move || {
        let out = check_client_timeline(&bytes, gzip, match_id)?;
        write_atomic(&path, &out).map_err(|e| {
            tracing::error!(error = %e, "client timeline not written");
            (StatusCode::INTERNAL_SERVER_ERROR, "internal")
        })?;
        Ok::<usize, Refusal>(out.len())
    })
    .await
    .unwrap_or(Err((StatusCode::INTERNAL_SERVER_ERROR, "internal")));
    match checked {
        Ok(n) => {
            lock().failed.remove(&job);
            job_ended_as(
                crate::metrics::Source::Client,
                crate::metrics::JobOutcome::Done,
                started.elapsed().as_secs_f64(),
            );
            tracing::info!(match_id = id, bytes = n, "client timeline cached");
            let mut v = state_json(&State_::Done, "upload");
            v["client"] = true.into();
            json(v)
        }
        Err((code, why)) => {
            tracing::info!(match_id = id, why, "client timeline refused");
            refused(code, why)
        }
    }
}
