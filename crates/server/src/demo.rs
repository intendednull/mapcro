//! One-click demo board (`POST /api/demo`): creates a fresh personal copy of the curated demo
//! template for each visitor with a pre-cached production match attached (Full replay tier).
//!
//! Uses the same creation rate limits (`CreateLimiter`) and board/storage caps (`max_boards`,
//! `max_storage_bytes`) as `POST /api/boards`, reuses `boardfile::read` so every visitor gets
//! fresh record ids, and verifies the demo match's `-cdn.json` replay is already cached on disk
//! before creating anything — never triggering a Steam/CDN fetch or replay-queue parse.

use crate::AppState;
use crate::api::{Created, client_ip, err, internal, now, server_full};
use crate::links;
use axum::Json;
use axum::extract::{ConnectInfo, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use mapcro_schema::{Admit, Record};
use serde::Serialize;
use std::net::SocketAddr;

/// Curated production match cached on Fly (`147692438-cdn.json`, build 6895, format 11, standard 6v6).
pub const DEFAULT_MATCH_ID: u64 = 147_692_438;

/// Starting playback timestamp in seconds (`12:10` — right as the 99% vs 99% Yellow Rift contest
/// and Doorman's linked doorway flank unfold).
pub const DEFAULT_START_S: u32 = 730;

/// Curated `.mapcro.json` template baked into the server binary: two annotated scenes from match
/// 147692438 (Yellow Rift contest at 12:15 and Mid-Boss setup at 18:45) with arrows, ink, callouts,
/// and coaching notes. Contains no player names or account ids.
const TEMPLATE: &[u8] = include_bytes!("demo.mapcro.json");

pub fn is_demo_match(app: &AppState, id: &str) -> bool {
    id.parse::<u64>().ok() == Some(app.config.demo_match_id)
}

pub fn cache_filename(match_id: u64) -> String {
    format!("{match_id}-cdn.json")
}

#[derive(Serialize)]
struct DemoCreated {
    #[serde(flatten)]
    created: Created,
    title: String,
    match_id: u64,
    t: u32,
}

/// `POST /api/demo`: mint a personal copy of the curated demo board for the caller.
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
    let (doc, _) =
        match crate::boardfile::read(TEMPLATE, crate::boardfile::random_id, &Admit::DEPLOYED) {
            Ok(x) => x,
            Err(r) => return internal(format!("demo template invalid: {}", r.code())),
        };
    let title = doc
        .iter_live()
        .find_map(|(_, r)| match r {
            Record::BoardMeta(m) => Some(m.title.clone()),
            _ => None,
        })
        .unwrap_or_else(|| "Demo match".to_owned());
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
    fn template_is_valid_deployed_board_with_curated_scenes_and_annotations() {
        let (doc, matches) =
            crate::boardfile::read(TEMPLATE, crate::boardfile::random_id, &Admit::DEPLOYED)
                .expect("demo template must parse under Admit::DEPLOYED");
        assert_eq!(matches, vec![DEFAULT_MATCH_ID]);
        let mut scenes = 0;
        let mut arrows = 0;
        let mut strokes = 0;
        let mut callouts = 0;
        let mut notes = 0;
        let mut title = String::new();
        for (_, rec) in doc.iter_live() {
            match rec {
                Record::BoardMeta(m) => title = m.title.clone(),
                Record::Scene(_) => scenes += 1,
                Record::Arrow(_) => arrows += 1,
                Record::Stroke(_) => strokes += 1,
                Record::Callout(_) => callouts += 1,
                Record::Note(_) => notes += 1,
                _ => {}
            }
        }
        assert_eq!(title, "Demo match");
        assert_eq!(scenes, 2, "demo board should ship with 2 curated scenes");
        assert!(arrows >= 2, "demo board should have illustrative arrows");
        assert!(strokes >= 1, "demo board should have illustrative ink");
        assert!(
            callouts >= 2,
            "demo board should have illustrative callouts"
        );
        assert_eq!(notes, 2, "each curated scene should have a coaching note");
    }
}
