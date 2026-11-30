//! HTTP handlers for replay status, timeline serving, attached matches, and fetch triggers,
//! plus shared auth/response helpers.

use super::cache::{
    TIMELINE_HEADER, attached_path, cached_path, cached_stamp, is_stale, read_attached,
    read_unless_held, write_atomic,
};
use super::client_timeline::CLIENT_SOURCE;
use super::fetch::{auto_fetch, enqueue_fetch, expired, spawn_fetch};
use super::state::{
    SKIPPED_FOR, State_, fetch_refused, job_state, limited, lock, negative, state_json,
};
use super::{ATTACHED_MAX, job_name, root, scope_of};
use crate::api::{client_ip, client_key};
use crate::{AppState, links};
use axum::extract::{ConnectInfo, Path, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use mapcro_engine::wire::LinkRole;
use std::net::SocketAddr;
use std::path::Path as FsPath;

pub(super) fn err(status: StatusCode, code: &str) -> Response {
    // Every refusal of the queue's passes through here.
    if matches!(code, "busy" | "queue_full" | "rate_limited") {
        crate::metrics::get()
            .queue_refusals
            .inc((crate::metrics::QueueRefusal::from_code(code),));
    }
    (status, axum::Json(serde_json::json!({ "error": code }))).into_response()
}

pub(super) fn json(body: serde_json::Value) -> Response {
    (
        StatusCode::OK,
        [(header::CACHE_CONTROL, "no-store")],
        axum::Json(body),
    )
        .into_response()
}

/// The caller's role on `board`: its own link (`Authorization: Bearer <token>`), or a session's
/// grant on it (`Authorization: Grant …`, sessions spec §3.4), which any session editor may
/// upload and attach through (§12).
#[allow(clippy::result_large_err)] // the error *is* the HTTP response
async fn role(app: &AppState, board: &str, headers: &HeaderMap) -> Result<LinkRole, Response> {
    use crate::auth::Denied;
    if !links::plausible_board_id(board) {
        return Err(err(StatusCode::NOT_FOUND, "no_board"));
    }
    match crate::auth::board(app, board, headers).await {
        Ok(a) => Ok(a.role),
        Err(Denied::Missing) => Err(err(StatusCode::UNAUTHORIZED, "link_required")),
        Err(Denied::Refused) => Err(err(StatusCode::FORBIDDEN, "not_this_board")),
        Err(Denied::Unavailable) => Err(err(StatusCode::SERVICE_UNAVAILABLE, "unavailable")),
        Err(Denied::Storage(e)) => {
            tracing::error!(error = %e, "link lookup failed");
            Err(err(StatusCode::INTERNAL_SERVER_ERROR, "internal"))
        }
    }
}

#[allow(clippy::result_large_err)]
pub(super) async fn editor(
    app: &AppState,
    board: &str,
    headers: &HeaderMap,
) -> Result<(), Response> {
    match role(app, board, headers).await? {
        LinkRole::Owner | LinkRole::Edit => Ok(()),
        _ => Err(err(StatusCode::FORBIDDEN, "view_only")),
    }
}

fn status_json(mut v: serde_json::Value) -> Response {
    v["timeline_format"] = mapcro_replay::timeline::FORMAT.into();
    json(v)
}

/// `GET /api/boards/{board}/replays/{id}`: the replay tier's state for this board and match.
/// The board's own upload comes first, then a CDN fetch.
pub(super) async fn status(
    State(app): State<AppState>,
    Path((board, id)): Path<(String, String)>,
    headers: HeaderMap,
) -> Response {
    if let Err(r) = role(&app, &board, &headers).await {
        return r;
    }
    if !crate::matches::valid_id(&id) {
        return err(StatusCode::BAD_REQUEST, "bad_id");
    }
    if root(&app).is_none() {
        return status_json(serde_json::json!({ "state": "off" }));
    }
    let mine = job_name(&id, &scope_of(&board));
    let up = job_state(&app, &mine);
    if up != State_::None {
        let mut v = state_json(&up, "upload");
        // An older parse of this board's upload: its demo is gone, so uploading it again is the
        // way to the newer layers (the client offers "Upload replay file").
        if up == State_::Done
            && let Some(stamp) = cached_stamp(&app, &mine).await
        {
            if is_stale(&stamp) {
                v["stale"] = true.into();
            }
            // Parsed on the user's machine, not by our worker (`client_timeline`).
            if stamp.source == CLIENT_SOURCE {
                v["client"] = true.into();
            }
        }
        return status_json(v);
    }
    let mut cdn = job_state(&app, &job_name(&id, "cdn"));
    if cdn == State_::None {
        // Why it isn't fetching on its own: the chip's hint says so.
        let j = lock();
        if let Some(why) = negative(&j, &id) {
            cdn = State_::Failed(why);
        } else if j
            .skipped
            .get(&job_name(&id, &scope_of(&board)))
            .is_some_and(|at| at.elapsed() < SKIPPED_FOR)
        {
            cdn = State_::Failed("busy");
        }
    }
    // Past Valve's three weeks with nothing cached: no fetch can work, remembered or not (the
    // negative cache forgets after hours, and a restart forgets it all).
    if cdn == State_::None
        && crate::matches::cached_span(&app, &id)
            .await
            .is_some_and(|(start, _)| expired(start))
    {
        cdn = State_::Failed("expired");
    }
    status_json(state_json(&cdn, "cdn"))
}

/// `GET /api/boards/{board}/matches/{id}`: the richest timeline there is for this board: its
/// uploaded replay, else a fetched one, else the match metadata (v1). A cached replay carries
/// its validator (`X-Mapcro-Timeline`, and as its `ETag`); asked with it among the ones held
/// (`X-Mapcro-Held`, or `If-None-Match`), the answer is 304 with no body, after the same checks
/// and with the same effects as a 200.
pub(super) async fn timeline(
    State(app): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path((board, id)): Path<(String, String)>,
    headers: HeaderMap,
) -> Response {
    let who = match role(&app, &board, &headers).await {
        Ok(r) => r,
        Err(r) => return r,
    };
    if !crate::matches::valid_id(&id) {
        return err(StatusCode::BAD_REQUEST, "bad_id");
    }
    // Why a board opening this match gets the summary and not a replay: only this route knows,
    // and a path would carry the board's id, so the log names the match and the reason only.
    let mut why = "no REPLAY_DIR";
    let mut kind = None;
    if root(&app).is_some() {
        why = "neither cached replay readable";
        for scope in [scope_of(&board), "cdn".to_owned()] {
            let tier = if scope == "cdn" { "cdn" } else { "upload" };
            match read_unless_held(&cached_path(&app, &job_name(&id, &scope)), &scope, &headers)
                .await
            {
                Ok(found) => {
                    let path = if scope == "cdn" {
                        crate::metrics::MatchPath::Fetched
                    } else {
                        crate::metrics::MatchPath::Uploaded
                    };
                    crate::metrics::get()
                        .matches_opened
                        .inc((crate::metrics::Tier::Full, path));
                    // A board that already had the match (no fresh attach) still upgrades an older
                    // fetched timeline when an editor opens it: the same once-a-match refresh as an
                    // attach (`auto_fetch`), its old timeline served meanwhile (2026-11-09: a board's
                    // match kept a format-0 timeline, no respawns, because only attach checked).
                    if scope == "cdn" && matches!(who, LinkRole::Owner | LinkRole::Edit) {
                        auto_fetch(
                            &app,
                            &board,
                            &id,
                            client_key(client_ip(peer, &headers)).to_string(),
                        )
                        .await;
                    }
                    // Everything above runs for a caller that holds this timeline already, too:
                    // it opened the match, as any other.
                    let mut r = match found.bytes {
                        Some(bytes) => {
                            ([(header::CONTENT_TYPE, "application/json")], bytes).into_response()
                        }
                        None => StatusCode::NOT_MODIFIED.into_response(),
                    };
                    r.headers_mut().insert(
                        header::CACHE_CONTROL,
                        axum::http::HeaderValue::from_static("no-store"),
                    );
                    if let Some(tag) = found
                        .etag
                        .and_then(|t| axum::http::HeaderValue::from_str(&t).ok())
                    {
                        r.headers_mut().insert(TIMELINE_HEADER, tag.clone());
                        r.headers_mut().insert(header::ETAG, tag);
                    }
                    return r;
                }
                Err(e) => {
                    if e.kind() != std::io::ErrorKind::NotFound {
                        kind = Some(e.kind());
                        tracing::debug!(match_id = %id, tier, kind = ?e.kind(), "cached replay unreadable");
                    }
                }
            }
        }
    }
    tracing::debug!(match_id = %id, reason = why, kind = ?kind, "match timeline: metadata summary");
    // The board's answer changes when a replay arrives: never let a browser keep the metadata
    // (its own route says max-age, which kept the upgrade from showing).
    let mut r = crate::matches::get(State(app), ConnectInfo(peer), headers, Path(id)).await;
    r.headers_mut().insert(
        header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("no-store"),
    );
    r
}

/// `GET /api/boards/{board}/matches`: the matches this board has opened, newest first.
pub(super) async fn attached(
    State(app): State<AppState>,
    Path(board): Path<String>,
    headers: HeaderMap,
) -> Response {
    if let Err(r) = role(&app, &board, &headers).await {
        return r;
    }
    json(serde_json::json!({ "matches": read_attached(&app, &board).await }))
}

/// `PUT /api/boards/{board}/matches/{id}`: an editor attaches a match to the board (it moves to
/// the front if it was there already).
pub(super) async fn attach(
    State(app): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path((board, id)): Path<(String, String)>,
    headers: HeaderMap,
) -> Response {
    if let Err(r) = editor(&app, &board, &headers).await {
        return r;
    }
    if !crate::matches::valid_id(&id) {
        return err(StatusCode::BAD_REQUEST, "bad_id");
    }
    let Ok(n) = id.parse::<u64>() else {
        return err(StatusCode::BAD_REQUEST, "bad_id");
    };
    if let Some(why) = crate::matches::refused(&app, &id).await {
        return err(StatusCode::UNPROCESSABLE_ENTITY, why);
    }
    let mut ids = read_attached(&app, &board).await;
    ids.retain(|x| *x != n);
    ids.insert(0, n);
    ids.truncate(ATTACHED_MAX);
    let path = attached_path(&app, &board);
    let bytes = serde_json::to_vec(&ids).unwrap_or_default();
    let written = tokio::task::spawn_blocking(move || {
        std::fs::create_dir_all(path.parent().unwrap_or(FsPath::new(".")))?;
        write_atomic(&path, &bytes)
    })
    .await;
    match written {
        Ok(Ok(())) => {
            auto_fetch(
                &app,
                &board,
                &id,
                client_key(client_ip(peer, &headers)).to_string(),
            )
            .await;
            json(serde_json::json!({ "matches": ids }))
        }
        _ => err(StatusCode::INTERNAL_SERVER_ERROR, "internal"),
    }
}

/// `POST /api/boards/{board}/replays/{id}/fetch`: fetch the match's demo from Valve's CDN
/// (salts from deadlock-api), for every board. "Fetch replay": it tries again past a failure.
pub(super) async fn fetch(
    State(app): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path((board, id)): Path<(String, String)>,
    headers: HeaderMap,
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
    let ended = crate::matches::cached_span(&app, &id)
        .await
        .map(|(_, end)| end);
    let job = job_name(&id, "cdn");
    match job_state(&app, &job) {
        // A failure is tried again: pressing "Fetch replay" goes past the negative cache.
        State_::None | State_::Failed(_) => {}
        st => return (StatusCode::ACCEPTED, axum::Json(state_json(&st, "cdn"))).into_response(),
    }
    let turn = {
        let mut j = lock();
        if j.fetching.contains(&job) {
            return (
                StatusCode::ACCEPTED,
                axum::Json(state_json(&State_::Fetching, "cdn")),
            )
                .into_response();
        }
        // deadlock-api's rate limit is the one limit a press doesn't go past: a match whose
        // lookup met it waits for the backoff (any other may be a stored row, read for free).
        if limited(&j) && negative(&j, &id) == Some("upstream_limited") {
            return err(StatusCode::TOO_MANY_REQUESTS, "upstream_limited");
        }
        // A client waits for a few at once, and the line has its last resort: a fetch waiting
        // costs nothing to ask for, so it's capped like a reservation.
        let client = client_key(client_ip(peer, &headers)).to_string();
        if let Some((code, why)) = fetch_refused(&j, &client) {
            return err(code, why);
        }
        j.failed.remove(&job);
        j.negative.remove(&id);
        j.fetching.insert(job.clone());
        enqueue_fetch(&mut j, &root, &job, &client)
    };
    spawn_fetch(root, id, job, turn, ended);
    (
        StatusCode::ACCEPTED,
        axum::Json(state_json(&State_::Fetching, "cdn")),
    )
        .into_response()
}
