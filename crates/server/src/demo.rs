//! One-click demo board (`POST /api/demo`): creates a fresh personal copy of a welcome board for
//! each visitor with a pre-cached public match attached (Full replay tier).
//!
//! Uses the same creation rate limits (`CreateLimiter`) and board/storage caps (`max_boards`,
//! `max_storage_bytes`) as `POST /api/boards`, and verifies the demo match's `-cdn.json` replay
//! is already cached on disk before creating anything — never triggering a Steam/CDN fetch or
//! replay-queue parse.

use crate::AppState;
use crate::api::{Created, client_ip, err, internal, now, server_full};
use crate::links;
use axum::Json;
use axum::extract::{ConnectInfo, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use mapcro_schema::{Admit, Doc, Note, Record, Scene, export_records, genesis, import_records};
use serde::Serialize;
use std::net::SocketAddr;

/// Public standard 6v6 match verified via deadlock-api metadata (`match_mode == 1` Unranked,
/// `game_mode == 1` Normal) and already cached on prod (`142815246-cdn.json`, build 6865, format 11).
pub const DEFAULT_MATCH_ID: u64 = 142_815_246;

/// Starting playback timestamp in seconds (`10:00`).
pub const DEFAULT_START_S: u32 = 600;

const DEMO_TITLE: &str = "Demo match";
const WELCOME_SCENE_NAME: &str = "Welcome";
const WELCOME_NOTE: &str = "This is a public Deadlock match. Scrub the timeline, hit Play, draw on the map, or save moments as scenes.";

pub fn is_demo_match(app: &AppState, id: &str) -> bool {
    id.parse::<u64>().ok() == Some(app.config.demo_match_id)
}

pub fn cache_filename(match_id: u64) -> String {
    format!("{match_id}-cdn.json")
}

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
struct DemoCreated {
    #[serde(flatten)]
    created: Created,
    title: String,
    match_id: u64,
    t: u32,
}

/// `POST /api/demo`: mint a personal copy of the demo board for the caller.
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
    let match_id = app.config.demo_match_id;
    // Never create a broken demo board or trigger a CDN/queue fetch if the cached replay is absent.
    if !crate::replays::has_cached_cdn(&app, match_id).await {
        return err(StatusCode::SERVICE_UNAVAILABLE, "demo_unavailable");
    }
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
            crate::replays::attach_cached_only(&app, &board, match_id).await;
            crate::metrics::get()
                .boards_created
                .inc((crate::metrics::How::Demo,));
            (
                StatusCode::CREATED,
                Json(DemoCreated {
                    created: Created { board, owner_token },
                    title,
                    match_id,
                    t: DEFAULT_START_S,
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
