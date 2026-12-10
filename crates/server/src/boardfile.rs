//! A board as a file, `<title>.mapcro.json` (spec §6, §11): Download writes one, Import board
//! makes a new board from one. The records' own checks are the schema's (`export_records`,
//! `import_records`); this is the envelope around them and the HTTP routes.
//!
//! **What a file holds:** a header (`format`, `version`, the server's `build`, `exported_at` in
//! unix seconds), the board's live records under their ids, and the ids of the matches it has
//! opened. **What it never holds:** link or owner tokens, link ids or labels, grants, client
//! ids, history, presence, deleted records, or any match timeline (a fetched one comes back by
//! the match id; an uploaded one is asked for again).
//!
//! **An import is untrusted bytes.** It is capped at [`MAX_BYTES`] by the route and checked
//! here for nesting before anything is parsed; the header is read before the body, so a file
//! from a newer build is refused whole ("Newer file"), never half-read. The envelope is strict
//! (an unknown key is refused: a foreign or hand-damaged file), the records are lenient on
//! unknown keys (dropped, never stored: the board is re-serialised from its types), as stored
//! boards and ops always were. Refusals are fixed codes, so no part of a file is ever echoed.
//!
//! **A file brings in nothing an edit couldn't.** A map-state row, or a scene's state, whose
//! reader is still being deployed is refused in a file as it is in a transaction (`Admit`,
//! docs/specs/map-state.md §4.3), at any file version: a server rolled back to before the reader
//! couldn't load the board.

use crate::api::{Created, client_ip, err, internal, now, require_link, server_full};
use crate::{AppState, links};
use axum::Json;
use axum::body::Body;
use axum::extract::{ConnectInfo, Path, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use mapcro_schema::{Admit, BUILD_ID, Doc, LIMITS, Record, RecordId};
use serde::{Deserialize, Serialize};
use std::net::SocketAddr;
use std::time::Duration;

/// What the file says it is.
pub const FORMAT: &str = "mapcro-board";
/// The file format's version. A change to the file's shape, or a record change that an older
/// build's file can't be read into by serde defaults alone, bumps it and adds a step to
/// [`upgrade`]: a pure function from the old version's shape to the next.
///
/// Version 2 is version 1 with a `rows` header: how many map-state rows the build that wrote
/// the file knew (docs/specs/map-state.md §4.3). The reader release read it and wrote version
/// 1; this build writes rows, so it writes version 2: a build from before the reader says
/// "Newer file" rather than dropping the values, which its lenient record parsing would.
///
/// Version 3 is version 2's shape holding a field the builds deployed as store v11 (ce1ec0c)
/// and v12 (3aa59af) read but refuse from outside: a scene name over 24 characters or a
/// comment's side (feedback #56, #59). They read up to version 2, so they say "Newer file" for
/// such a file rather than "Bad file". A board without either is still written as version 2, and
/// imports there. (A stroke's colour is a field write, never in a file: a file holds records.)
///
/// Version 4 is version 2's shape holding a scene that holds its own heroes (`has_heroes`,
/// map-state D2), which the builds deployed as store v12 (18b41c6) and v13 (8efbfac) read but
/// refuse from outside. v13 reads up to version 3 and v12 up to 2, so both say "Newer file" for
/// it. Every scene this build saves from a match holds its heroes, so most of its files are
/// version 4; a board with none is version 3 or 2 as before.
/// Version 5 and 6 (map-state phase 5 Groups A & B, TD-108) are in `mapcro_schema::FILE_VERSIONS`
/// alongside versions 3 and 4; `READS` and `VERSION` derive automatically from the highest live
/// entry (`reads_file_version()`), so flipping rows `Live` in R2/R3 bumps them without touching
/// this file.
pub const VERSION: u64 = mapcro_schema::reads_file_version();
/// The newest version this build reads.
pub const READS: u64 = VERSION;
/// The largest file, either way. A board this size as JSON is the largest the server sends as
/// one snapshot (`room::SNAPSHOT_MAX_BYTES`); real boards are kilobytes to a few hundred. The
/// schema's own limits allow ~64 MB, which would never fit the room memory budget as a body.
pub const MAX_BYTES: usize = crate::room::SNAPSHOT_MAX_BYTES;
/// Nesting, in arrays and objects. The format's deepest value (a stroke's point) is at 7.
pub const MAX_DEPTH: usize = 10;
/// Downloads being built or streamed at once, server-wide, by what they hold in KiB: 32 MiB. One
/// costs twice the board's JSON (its copy of the board, and the file); past the budget a download
/// is refused ("busy"), not queued, so a burst of them never holds memory waiting. The permit
/// stays held until the response stream finishes, drops, or hits [`EXPORT_SEND`] (TD-44). A board
/// near [`MAX_BYTES`] takes half, so two of the largest run at once; a real board, a few hundred
/// KiB.
pub const EXPORT_BUDGET_KIB: usize = 32 * 1024;
/// Chunk size when streaming an exported board file.
pub const EXPORT_CHUNK_BYTES: usize = 64 * 1024;
/// Maximum time an export response may hold its budget while streaming to the client (TD-44).
pub const EXPORT_SEND: Duration = Duration::from_secs(30);
/// Imports reading or parsing at once, server-wide: each holds up to [`MAX_BYTES`] of body and
/// its parse. Past it, refused ("busy") before any of the body is read.
pub const IMPORTS_AT_ONCE: usize = 4;
/// In-flight imports per client key (`api::client_key`: IPv4 or IPv6 /64, TD-44). Two allows a
/// legitimate NAT pair (two coaches on the same network) to import together while preventing one
/// address from holding all [`IMPORTS_AT_ONCE`] global slots.
pub const IMPORTS_PER_IP: usize = 2;
/// An import's body must arrive within this. A real file is kilobytes; the largest takes this
/// long at about 5 Mbit/s. A body that stalls holds its slot no longer.
pub const IMPORT_READ: Duration = Duration::from_secs(15);

/// Configured export budget in KiB (`BOARD_EXPORT_BUDGET_KIB` for tests, else [`EXPORT_BUDGET_KIB`]).
pub fn export_budget_kib() -> usize {
    static KIB: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    *KIB.get_or_init(|| {
        std::env::var("BOARD_EXPORT_BUDGET_KIB")
            .ok()
            .and_then(|v| v.parse::<usize>().ok())
            .filter(|&k| k > 0)
            .unwrap_or(EXPORT_BUDGET_KIB)
    })
}

/// Configured export send deadline (`BOARD_EXPORT_SEND_MS` for tests, else [`EXPORT_SEND`]).
pub fn export_send_timeout() -> Duration {
    static D: std::sync::OnceLock<Duration> = std::sync::OnceLock::new();
    *D.get_or_init(|| {
        std::env::var("BOARD_EXPORT_SEND_MS")
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .filter(|&ms| ms > 0)
            .map(Duration::from_millis)
            .unwrap_or(EXPORT_SEND)
    })
}

/// The file, as written and read.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BoardFile {
    pub format: String,
    pub version: u64,
    pub build: String,
    pub exported_at: i64,
    pub records: Vec<(RecordId, Record)>,
    #[serde(default)]
    pub matches: Vec<u64>,
    /// Version 2: the map-state rows its writer knew. A file with more than this build has holds
    /// keys it can't read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rows: Option<u64>,
}

/// Why a file wasn't imported. Codes, not text: nothing from the file reaches the answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    TooLarge,
    TooDeep,
    /// Not JSON, or not this format at all.
    NotABoard,
    /// From a newer build than this server.
    Newer,
    /// This format, but a record or the board breaks the schema's rules.
    Invalid,
}

impl Refusal {
    pub fn code(self) -> &'static str {
        match self {
            Refusal::TooLarge => "too_large",
            Refusal::TooDeep => "too_deep",
            Refusal::NotABoard => "not_a_board",
            Refusal::Newer => "newer",
            Refusal::Invalid => "invalid",
        }
    }

    fn status(self) -> StatusCode {
        match self {
            Refusal::TooLarge => StatusCode::PAYLOAD_TOO_LARGE,
            Refusal::TooDeep | Refusal::NotABoard => StatusCode::BAD_REQUEST,
            Refusal::Newer | Refusal::Invalid => StatusCode::UNPROCESSABLE_ENTITY,
        }
    }
}

fn file(doc: &Doc, matches: Vec<u64>, exported_at: i64) -> BoardFile {
    let records = mapcro_schema::export_records(doc);
    // The oldest `(version, rows)` pair that says what the file holds (TD-108):
    // - v2/v3 (legacy / typed fields): rows 15 (imports on v10/v11..R3)
    // - v4 (`has_heroes`): rows 16 (imports on v14/R1..R3)
    // - v5 (Group A): rows 27 (imports on R2/R3; Newer on R1 and v14)
    // - v6 (Group B): rows 40 (imports on R3; Newer on R2 and older)
    let (version, rows) = mapcro_schema::file_header(&records);
    BoardFile {
        format: FORMAT.to_owned(),
        version,
        build: BUILD_ID.to_owned(),
        exported_at,
        records,
        matches,
        rows: Some(rows),
    }
}

/// The board's file, into a buffer of `capacity` (the file's size, if known: no regrowth).
pub fn write(doc: &Doc, matches: Vec<u64>, exported_at: i64, capacity: usize) -> Vec<u8> {
    let mut out = Vec::with_capacity(capacity);
    match serde_json::to_writer(&mut out, &file(doc, matches, exported_at)) {
        Ok(()) => out,
        Err(_) => Vec::new(),
    }
}

/// Whether `bytes` nest arrays and objects deeper than `max`, outside strings. One pass, no
/// allocation: done before any parse, so depth can't cost a parser's stack or time.
fn too_deep(bytes: &[u8], max: usize) -> bool {
    let (mut depth, mut in_str, mut escaped) = (0usize, false, false);
    for &b in bytes {
        if in_str {
            match b {
                _ if escaped => escaped = false,
                b'\\' => escaped = true,
                b'"' => in_str = false,
                _ => {}
            }
            continue;
        }
        match b {
            b'"' => in_str = true,
            b'[' | b'{' => {
                depth += 1;
                if depth > max {
                    return true;
                }
            }
            b']' | b'}' => depth = depth.saturating_sub(1),
            _ => {}
        }
    }
    false
}

/// The header alone; the rest is skipped unread.
#[derive(Deserialize)]
struct Head {
    format: String,
    version: u64,
    #[serde(default)]
    rows: Option<u64>,
}

/// A file of any version this build reads, as the current one. Version 1 is the first; an
/// older version's step goes here (`2 => from_v1(serde_json::from_slice::<V1>(bytes)?)`).
fn upgrade(version: u64, bytes: &[u8]) -> Result<BoardFile, Refusal> {
    match version {
        // Versions 2 to 6 only add a header and fields this build reads, so all parse as the
        // current shape.
        1..=READS => serde_json::from_slice::<BoardFile>(bytes).map_err(|_| Refusal::NotABoard),
        v if v > READS => Err(Refusal::Newer),
        _ => Err(Refusal::NotABoard),
    }
}

/// A new board's document and match list from a file, under fresh ids from `next_id`.
/// Titled "Imported board" if the file's title is blank. `admit` is what a record may carry
/// now (the route's is `Admit::DEPLOYED`); a record it refuses makes the file invalid.
pub fn read(
    bytes: &[u8],
    next_id: impl FnMut() -> RecordId,
    admit: &Admit,
) -> Result<(Doc, Vec<u64>), Refusal> {
    if bytes.len() > MAX_BYTES {
        return Err(Refusal::TooLarge);
    }
    let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes); // a byte-order mark
    if too_deep(bytes, MAX_DEPTH) {
        return Err(Refusal::TooDeep);
    }
    let head: Head = serde_json::from_slice(bytes).map_err(|_| Refusal::NotABoard)?;
    if head.format != FORMAT {
        return Err(Refusal::NotABoard);
    }
    // A file from a build with more map-state rows than this one: its records may name keys
    // this build can't hold. Said before the records are parsed, where it would read as damage.
    if head
        .rows
        .is_some_and(|n| n > mapcro_schema::ROWS.len() as u64)
    {
        return Err(Refusal::Newer);
    }
    let file = upgrade(head.version, bytes)?;
    if file.matches.len() > crate::replays::ATTACHED_MAX {
        return Err(Refusal::Invalid);
    }
    let doc = mapcro_schema::import_records(file.records, next_id, admit)
        .map_err(|_| Refusal::Invalid)?;
    // The board as the server holds it, not the file's bytes: a file can be shorter than its
    // board (a point as `[0,0]`). Past the cap, the board couldn't be sent as one snapshot nor
    // downloaded again.
    if json_len(&doc) > MAX_BYTES
        || json_len(&self::file(&doc, file.matches.clone(), i64::MAX)) > MAX_BYTES
    {
        return Err(Refusal::TooLarge);
    }
    let title = doc
        .iter_live()
        .find_map(|(_, r)| match r {
            Record::BoardMeta(m) => Some(m.title.trim().to_owned()),
            _ => None,
        })
        .unwrap_or_default();
    debug_assert!(title.chars().count() <= LIMITS.max_title);
    let title = if title.is_empty() {
        "Imported board".to_owned()
    } else {
        title
    };
    Ok((mapcro_schema::retitle(doc, &title), file.matches))
}

/// `value`'s length as JSON, counted, not built.
fn json_len(value: &impl Serialize) -> usize {
    struct Count(usize);
    impl std::io::Write for Count {
        fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
            self.0 += b.len();
            Ok(b.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let mut n = Count(0);
    match serde_json::to_writer(&mut n, value) {
        Ok(()) => n.0,
        Err(_) => usize::MAX,
    }
}

pub(crate) fn random_id() -> RecordId {
    let mut b = [0u8; 16];
    getrandom::fill(&mut b).expect("OS random number generator unavailable");
    RecordId(u128::from_le_bytes(b))
}

fn refuse(r: Refusal) -> Response {
    err(r.status(), r.code())
}

/// Releases an export budget permit once, from whichever finishes first: stream EOF/drop or
/// the send deadline (TD-44).
struct PermitGuard(std::sync::Arc<std::sync::Mutex<Option<tokio::sync::OwnedSemaphorePermit>>>);

impl PermitGuard {
    fn new(permit: tokio::sync::OwnedSemaphorePermit) -> Self {
        Self(std::sync::Arc::new(std::sync::Mutex::new(Some(permit))))
    }

    fn clone_handle(&self) -> Self {
        Self(self.0.clone())
    }

    fn release(&self) {
        drop(self.0.lock().unwrap_or_else(|e| e.into_inner()).take());
    }
}

impl Drop for PermitGuard {
    fn drop(&mut self) {
        self.release();
    }
}

struct ExportStream {
    rx: tokio::sync::mpsc::Receiver<Result<axum::body::Bytes, std::io::Error>>,
    deadline: tokio::time::Instant,
    done: Option<tokio::sync::oneshot::Sender<()>>,
    permit: PermitGuard,
}

impl futures_util::Stream for ExportStream {
    type Item = Result<axum::body::Bytes, std::io::Error>;

    fn poll_next(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Option<Self::Item>> {
        if tokio::time::Instant::now() >= self.deadline {
            self.permit.release();
            self.done.take();
            return std::task::Poll::Ready(Some(Err(std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                "export send timed out",
            ))));
        }
        match self.rx.poll_recv(cx) {
            std::task::Poll::Ready(None) => {
                self.permit.release();
                self.done.take();
                std::task::Poll::Ready(None)
            }
            other => other,
        }
    }
}

/// Stream `bytes` in independent [`EXPORT_CHUNK_BYTES`] chunks while holding `permit` until the
/// response finishes, the client disconnects, or `send_timeout` expires (TD-44).
///
/// Each chunk is copied into its own `Bytes` allocation and `bytes` is explicitly dropped as soon
/// as the send loop exits (before waiting on `done_rx`), so a stalled socket never pins the full
/// multi-megabyte buffer past `send_timeout` (at most two 64 KiB chunks stay in flight).
fn export_body(
    bytes: Vec<u8>,
    permit: tokio::sync::OwnedSemaphorePermit,
    send_timeout: Duration,
) -> Body {
    let (tx, rx) = tokio::sync::mpsc::channel(1);
    let (done_tx, done_rx) = tokio::sync::oneshot::channel();
    let deadline = tokio::time::Instant::now() + send_timeout;
    let guard = PermitGuard::new(permit);
    let producer_guard = guard.clone_handle();
    tokio::spawn(async move {
        let mut offset = 0;
        let mut disconnected = false;
        let mut timed_out = false;
        while offset < bytes.len() {
            let end = (offset + EXPORT_CHUNK_BYTES).min(bytes.len());
            let chunk = axum::body::Bytes::copy_from_slice(&bytes[offset..end]);
            offset = end;
            match tokio::time::timeout_at(deadline, tx.send(Ok(chunk))).await {
                Ok(Ok(())) => {}
                Ok(Err(_)) => {
                    disconnected = true;
                    break;
                }
                Err(_) => {
                    timed_out = true;
                    break;
                }
            }
        }
        drop(bytes);
        if disconnected {
            return;
        }
        if timed_out {
            let _ = tx.try_send(Err(std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                "export send timed out",
            )));
            producer_guard.release();
            return;
        }
        // All chunks queued: close `tx` so the stream sees EOF after the last chunk is pulled,
        // and hold the permit until `ExportStream` finishes/drops or `deadline` expires.
        drop(tx);
        let _ = tokio::time::timeout_at(deadline, done_rx).await;
        producer_guard.release();
    });
    Body::from_stream(ExportStream {
        rx,
        deadline,
        done: Some(done_tx),
        permit: guard,
    })
}

/// Releases its per-IP import slot on drop (TD-44).
struct ImportIpSlot(AppState, std::net::IpAddr);

impl ImportIpSlot {
    fn try_acquire(app: &AppState, ip: std::net::IpAddr) -> Option<Self> {
        let mut m = app.imports_by_ip.lock().unwrap_or_else(|e| e.into_inner());
        let n = m.entry(ip).or_insert(0);
        if *n >= IMPORTS_PER_IP {
            return None;
        }
        *n += 1;
        Some(Self(app.clone(), ip))
    }
}

impl Drop for ImportIpSlot {
    fn drop(&mut self) {
        let mut m = self
            .0
            .imports_by_ip
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(n) = m.get_mut(&self.1) {
            *n -= 1;
            if *n == 0 {
                m.remove(&self.1);
            }
        }
    }
}

/// `GET /api/boards/{board}/export`: the board's file. Any live link, view included, as for
/// Clone: anyone who can see the board could copy it by hand. Its size is known before
/// anything is copied (the room's snapshot), so a board too large for a file is refused first,
/// and the copy and the file are built and streamed under the server-wide [`EXPORT_BUDGET_KIB`].
pub async fn export(
    State(app): State<AppState>,
    Path(board): Path<String>,
    headers: HeaderMap,
) -> Response {
    if let Err(r) = require_link(&app, &board, &headers).await {
        return r;
    }
    // The whole document as JSON (deleted records too): a file is never larger, less its header.
    let json = match app.rooms.doc_bytes(&board).await {
        Ok(Some(n)) => n,
        Ok(None) => return refuse(Refusal::TooLarge),
        Err(e) => return internal(e),
    };
    let kib = (2 * json / 1024 + 1).min(export_budget_kib()) as u32;
    let Ok(permit) = app.exports.clone().try_acquire_many_owned(kib) else {
        return err(StatusCode::SERVICE_UNAVAILABLE, "busy");
    };
    let doc = match app.rooms.snapshot(&board).await {
        Ok(d) => d,
        Err(e) => return internal(e),
    };
    let matches = crate::replays::attached_ids(&app, &board).await;
    let bytes =
        match tokio::task::spawn_blocking(move || write(&doc, matches, now(), json + 1024)).await {
            Ok(b) => b,
            Err(e) => return internal(e),
        };
    // Never a file this server couldn't import again.
    if bytes.len() > MAX_BYTES {
        return refuse(Refusal::TooLarge);
    }
    let len = bytes.len();
    let body = export_body(bytes, permit, export_send_timeout());
    (
        [
            (header::CONTENT_TYPE, "application/json".to_owned()),
            (header::CACHE_CONTROL, "no-store".to_owned()),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=\"board.mapcro.json\"".to_owned(),
            ),
            (header::CONTENT_LENGTH, len.to_string()),
        ],
        body,
    )
        .into_response()
}

#[derive(Serialize)]
struct Imported {
    #[serde(flatten)]
    created: Created,
    title: String,
    matches: Vec<u64>,
}

/// `POST /api/boards/import`: a new board, owned by the caller, from a file's bytes. It never
/// touches an existing board. Shares board creation's limits (per address and server-wide), and
/// an attempt counts whether or not its file is good: the parse is the cost being limited.
///
/// Nothing of the body is read until the request has passed every check that needs none of it:
/// a JSON body from this site or no browser at all (a cross-site page can't post one without a
/// preflight, which nothing here answers), a stated length under the cap, a free import slot
/// ([`IMPORTS_AT_ONCE`]) and the creation limits. Then it must arrive within [`IMPORT_READ`].
pub async fn import(
    State(app): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    body: Body,
) -> Response {
    let json = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .is_some_and(|m| m.trim().eq_ignore_ascii_case("application/json"));
    if !json {
        return err(StatusCode::UNSUPPORTED_MEDIA_TYPE, "content_type");
    }
    if let Some(origin) = headers.get(header::ORIGIN)
        && !app
            .config
            .allowed_origins
            .iter()
            .any(|o| o.as_bytes() == origin.as_bytes())
    {
        return err(StatusCode::FORBIDDEN, "origin");
    }
    let Some(length) = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<usize>().ok())
    else {
        return err(StatusCode::LENGTH_REQUIRED, "length_required");
    };
    if length > MAX_BYTES {
        return refuse(Refusal::TooLarge);
    }
    let ip = client_ip(peer, &headers);
    let ip_key = crate::api::client_key(ip);
    let Some(_ip_slot) = ImportIpSlot::try_acquire(&app, ip_key) else {
        return err(StatusCode::SERVICE_UNAVAILABLE, "busy");
    };
    let Ok(_slot) = app.imports.clone().try_acquire_owned() else {
        return err(StatusCode::SERVICE_UNAVAILABLE, "busy");
    };
    if !app.limiter.allow(
        ip,
        app.config.create_per_hour,
        app.config.create_global_per_hour,
    ) {
        return err(StatusCode::TOO_MANY_REQUESTS, "rate_limited");
    }
    let body = match tokio::time::timeout(IMPORT_READ, axum::body::to_bytes(body, MAX_BYTES)).await
    {
        Ok(Ok(b)) => b,
        Ok(Err(_)) => return refuse(Refusal::TooLarge),
        Err(_) => return err(StatusCode::REQUEST_TIMEOUT, "timeout"),
    };
    let read = tokio::task::spawn_blocking(move || read(&body, random_id, &Admit::DEPLOYED)).await;
    let (doc, matches) = match read {
        Ok(Ok(x)) => x,
        Ok(Err(r)) => {
            tracing::info!(why = r.code(), "board import refused");
            return refuse(r);
        }
        Err(e) => return internal(e),
    };
    let title = doc
        .iter_live()
        .find_map(|(_, r)| match r {
            Record::BoardMeta(m) => Some(m.title.clone()),
            _ => None,
        })
        .unwrap_or_default();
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
            let client = crate::api::client_key(ip).to_string();
            let matches = crate::replays::attach_imported(&app, &board, &matches, client).await;
            crate::metrics::get()
                .boards_created
                .inc((crate::metrics::How::Import,));
            (
                StatusCode::CREATED,
                Json(Imported {
                    created: Created { board, owner_token },
                    title,
                    matches,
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

    #[test]
    fn a_file_says_the_rows_its_records_need_and_never_exceeds_written_rows_for_live_boards() {
        use mapcro_schema::{ROWS, Status};
        let mut n = 0u128;
        let doc = mapcro_schema::genesis(
            || {
                n += 1;
                RecordId(n)
            },
            "t",
        );
        let head: Head = serde_json::from_slice(&write(&doc, Vec::new(), 0, 0)).expect("head");
        let rows = head.rows.expect("version 2 has rows") as usize;
        // A blank board has no Group A/B or `has_heroes` rows: emits BASE_FILE_ROWS (15), which
        // v11..v14 and R1 all accept alongside version 2.
        assert_eq!(head.version, 2);
        assert_eq!(rows, mapcro_schema::BASE_FILE_ROWS);
        assert!(rows <= mapcro_schema::written_rows());
        assert!(ROWS[..rows].iter().all(|r| r.status != Status::Ahead));
        assert!(head.rows.is_some_and(|n| n <= ROWS.len() as u64));
    }

    /// Simulate an older release's header + admission checks: rejects when `head.rows > old_rows`
    /// OR `head.version > old_reads` as `Newer`, then checks admission under `admit`.
    fn read_as_older(
        bytes: &[u8],
        old_reads: u64,
        old_rows: u64,
        admit: &Admit,
    ) -> Result<(), Refusal> {
        let head: Head = serde_json::from_slice(bytes).map_err(|_| Refusal::NotABoard)?;
        if head.rows.is_some_and(|n| n > old_rows) || head.version > old_reads {
            return Err(Refusal::Newer);
        }
        read(bytes, ids(1000), admit).map(|_| ())
    }

    /// The file says version 3 only when the v11 build would refuse what it holds (a scene
    /// name over 24 characters, a comment's side), so that build answers "Newer file" for it,
    /// and imports every other file this build writes (checking both v11's `READS = 2` and
    /// `ROWS.len() = 15`).
    #[test]
    fn a_file_is_version_3_only_when_it_holds_what_the_v11_build_refuses() {
        use mapcro_schema::{Callout, FieldValue, Op, Side, Status, Tx, TxKind, WorldPos};
        /// The newest file version and row count the v11 build reads, and its gate.
        const V11_READS: u64 = 2;
        const V11_ROWS: u64 = 15;
        let v11 = Admit {
            long_scene_name: Status::Ahead,
            callout_side: Status::Ahead,
            stroke_color: Status::Ahead,
            ..Admit::DEPLOYED
        };
        let base = mapcro_schema::genesis(ids(0), "t");
        let scene = base
            .iter_live()
            .find(|(_, r)| matches!(r, Record::Scene(_)))
            .map(|(id, _)| id)
            .expect("scene");
        let with = |ops: Vec<Op>| {
            let mut doc = base.clone();
            if !ops.is_empty() {
                mapcro_schema::apply_tx(
                    &mut doc,
                    &Tx {
                        client: mapcro_schema::ClientId(1),
                        cseq: 0,
                        kind: TxKind::Edit,
                        ops,
                    },
                )
                .expect("edit");
            }
            write(&doc, Vec::new(), 0, 0)
        };
        let comment = |side| Op::Create {
            id: RecordId(900),
            record: Record::Callout(Callout {
                scene,
                pos: WorldPos::default(),
                text: "x".into(),
                color: Some(3),
                side,
            }),
        };
        let name = |n: usize| Op::Set {
            id: scene,
            value: FieldValue::SceneName("é".repeat(n)),
        };
        for (what, ops, newer) in [
            ("nothing new", vec![], false),
            ("a comment above", vec![comment(Side::Above)], false),
            ("a 24-character name", vec![name(LIMITS.max_name)], false),
            ("a comment on its left", vec![comment(Side::Left)], true),
            ("a 25-character name", vec![name(LIMITS.max_name + 1)], true),
            (
                "both",
                vec![comment(Side::Below), name(LIMITS.max_scene_name)],
                true,
            ),
        ] {
            let bytes = with(ops);
            let head: Head = serde_json::from_slice(&bytes).expect("head");
            assert_eq!(head.version > V11_READS, newer, "{what}");
            assert_eq!(head.version, if newer { 3 } else { 2 }, "{what}");
            assert_eq!(head.rows, Some(V11_ROWS), "{what}");
            // What v11 does with it: both `head.rows <= 15` and `head.version <= 2`, then its gate.
            if !newer {
                read_as_older(&bytes, V11_READS, V11_ROWS, &v11)
                    .unwrap_or_else(|e| panic!("{what}: the v11 build imports it: {e:?}"));
            } else {
                assert_eq!(
                    read_as_older(&bytes, V11_READS, V11_ROWS, &v11).err(),
                    Some(Refusal::Newer),
                    "{what}"
                );
                assert_eq!(
                    read(&bytes, ids(1000), &v11).err(),
                    Some(Refusal::Invalid),
                    "{what}: as version 2 it would be a bad file"
                );
            }
            read(&bytes, ids(1000), &Admit::DEPLOYED)
                .unwrap_or_else(|e| panic!("{what}: imports here: {e:?}"));
        }
    }

    /// The file says version 4 (`rows: 16`) only when the v13 build (8efbfac, reading up to
    /// version 3, `ROWS.len() == 16`) would refuse what it holds: a scene's state with
    /// `has_heroes`. Both v13 and v12 (`READS = 2, ROWS = 16`) answer "Newer file" for it,
    /// and import every v2/v3 file this build writes; v14 (`READS = 4, ROWS = 16`) imports
    /// every v2/v3/v4 file this build writes!
    #[test]
    fn a_file_is_version_4_only_when_it_holds_what_the_v13_build_refuses() {
        use mapcro_schema::Status;
        const V14_READS: u64 = 4;
        const V13_READS: u64 = 3;
        const V12_READS: u64 = 2;
        const V12_TO_V14_ROWS: u64 = 16;
        let v13 = Admit {
            row: |r| {
                if r.key() == "has_heroes" {
                    Status::Ahead
                } else {
                    r.row().status
                }
            },
            ..Admit::DEPLOYED
        };
        let v14 = Admit {
            row: |r| {
                if mapcro_schema::ROWS
                    .iter()
                    .position(|x| x.key == r.key())
                    .unwrap_or(0)
                    >= 16
                {
                    Status::Ahead
                } else {
                    r.row().status
                }
            },
            ..Admit::DEPLOYED
        };
        let v14_reads = |bytes: &[u8]| read_as_older(bytes, V14_READS, V12_TO_V14_ROWS, &v14);
        let v13_reads = |bytes: &[u8]| read_as_older(bytes, V13_READS, V12_TO_V14_ROWS, &v13);
        let v12_reads = |bytes: &[u8]| read_as_older(bytes, V12_READS, V12_TO_V14_ROWS, &v13);
        let state = |more: serde_json::Value| {
            move |v: &mut serde_json::Value| {
                let scene = first(v, "Scene").0;
                records(v).push(serde_json::json!([STATE_ID, { "SceneState": { "scene": scene, "more": more.clone() } }]));
            }
        };
        let long = |v: &mut serde_json::Value| {
            first(v, "Scene").1["name"] = serde_json::json!("n".repeat(LIMITS.max_scene_name))
        };
        let rows = mapcro_schema::ROWS.len();
        type Change<'a> = Box<dyn Fn(&mut serde_json::Value) + 'a>;
        let cases: [(&str, Change, u64, u64); 6] = [
            ("nothing new", Box::new(|_| {}), 2, 15),
            (
                "a scene's state without it",
                Box::new(state(
                    serde_json::json!({ "rows": rows, "has_builds": true }),
                )),
                2,
                15,
            ),
            ("a long name", Box::new(long), 3, 15),
            (
                "a scene that holds its heroes",
                Box::new(state(
                    serde_json::json!({ "rows": rows, "has_heroes": true }),
                )),
                4,
                16,
            ),
            (
                "the flag said false",
                Box::new(state(
                    serde_json::json!({ "rows": rows, "has_heroes": false }),
                )),
                4,
                16,
            ),
            (
                "both",
                Box::new(|v: &mut serde_json::Value| {
                    long(v);
                    state(serde_json::json!({ "rows": rows, "has_heroes": true }))(v)
                }),
                4,
                16,
            ),
        ];
        for (what, change, version, want_rows) in cases {
            let (doc, _) = read(&file_with(change), ids(1000), &Admit::DEPLOYED)
                .unwrap_or_else(|e| panic!("{what}: imports here: {e:?}"));
            let bytes = write(&doc, Vec::new(), 0, 0);
            let head: Head = serde_json::from_slice(&bytes).expect("head");
            assert_eq!(head.version, version, "{what}");
            assert_eq!(head.rows, Some(want_rows), "{what}");
            // v14 (`READS = 4, ROWS = 16`) imports ALL v2/v3/v4 boards exported by R2!
            v14_reads(&bytes).unwrap_or_else(|e| panic!("{what}: the v14 build imports it: {e:?}"));
            // What v13 and v12 do with it: import it, or say it is newer. Never "Bad file".
            assert_eq!(
                v13_reads(&bytes).err(),
                (version > V13_READS).then_some(Refusal::Newer),
                "{what}: on the v13 build"
            );
            if version > V12_READS {
                assert_eq!(
                    v12_reads(&bytes).err(),
                    Some(Refusal::Newer),
                    "{what}: on the v12 build"
                );
            } else {
                v12_reads(&bytes)
                    .unwrap_or_else(|e| panic!("{what}: the v12 build imports it: {e:?}"));
            }
            read(&bytes, ids(1000), &Admit::DEPLOYED)
                .unwrap_or_else(|e| panic!("{what}: imports here: {e:?}"));
            // As version 3 it would be a bad file on the v13 build.
            if version == 4 {
                let mut as3: serde_json::Value = serde_json::from_slice(&bytes).expect("json");
                as3["version"] = serde_json::json!(3);
                assert_eq!(
                    v13_reads(&serde_json::to_vec(&as3).expect("json")).err(),
                    Some(Refusal::Invalid),
                    "{what}"
                );
            }
        }
    }

    #[test]
    fn depth_is_counted_outside_strings() {
        assert!(!too_deep(br#"{"a":[[1]]}"#, 3));
        assert!(too_deep(br#"{"a":[[[1]]]}"#, 3));
        assert!(
            !too_deep(br#"{"a":"[[[[[[\"[[[["}"#, 1),
            "brackets in strings, escaped quotes too"
        );
        assert!(too_deep(&b"[".repeat(100_000), MAX_DEPTH));
    }

    #[test]
    fn the_format_s_deepest_value_fits() {
        let mut n = 0u128;
        let doc = mapcro_schema::genesis(
            || {
                n += 1;
                RecordId(n)
            },
            "t",
        );
        let bytes = write(&doc, vec![130816395], 0, 0);
        assert!(!too_deep(&bytes, 6), "a board without strokes is shallower");
        let deepest = br#"{"records":[["0",{"Stroke":{"points":[{"x":0}]}}]]}"#;
        assert!(!too_deep(deepest, 7) && too_deep(deepest, 6));
    }

    fn ids(start: u128) -> impl FnMut() -> RecordId {
        let mut n = start;
        move || {
            n += 1;
            RecordId(n)
        }
    }

    /// A board's file as JSON, changed by `f`.
    fn file_with(f: impl FnOnce(&mut serde_json::Value)) -> Vec<u8> {
        let doc = mapcro_schema::genesis(ids(0), "Scrim");
        let mut v: serde_json::Value =
            serde_json::from_slice(&write(&doc, Vec::new(), 0, 0)).expect("json");
        f(&mut v);
        serde_json::to_vec(&v).expect("json")
    }

    fn records(v: &mut serde_json::Value) -> &mut Vec<serde_json::Value> {
        v["records"].as_array_mut().expect("records")
    }

    /// The first record of `kind`: `(its id, its body)`.
    fn first<'a>(
        v: &'a mut serde_json::Value,
        kind: &str,
    ) -> (serde_json::Value, &'a mut serde_json::Value) {
        let r = records(v)
            .iter_mut()
            .find(|r| r[1].get(kind).is_some())
            .unwrap_or_else(|| panic!("no {kind}"));
        (r[0].clone(), &mut r[1][kind])
    }

    const STATE_ID: &str = "00000000000000000000000000005000";

    /// A snapshot as the writer release will save it: registry values on a hero, a scene's
    /// state, and a marker and a lane with none.
    fn snapshot(v: &mut serde_json::Value, version: u64) {
        use serde_json::json;
        let scene = first(v, "Scene").0;
        first(v, "PlayerState").1["more"] = json!({ "hero": 13, "name": "Solo", "items": [9000, -1, 4294967295u64], "level": 12, "health": 55 });
        records(v).push(json!([STATE_ID, { "SceneState": { "scene": scene, "more": { "rows": mapcro_schema::ROWS.len(), "has_builds": true, "build": 6839 } } }]));
        records(v).push(json!(["00000000000000000000000000005001", { "ObjectiveState": { "scene": scene, "key": "walker:amber:lane1:1", "status": "Destroyed", "more": {} } }]));
        records(v).push(json!(["00000000000000000000000000005002", { "Wave": { "scene": scene, "lane": "lane1", "t": 400 } }]));
        v["version"] = json!(version);
        if version >= 2 {
            v["rows"] = json!(mapcro_schema::ROWS.len());
        }
    }

    /// While a row or the scene's state is `Ahead`, a file holding it makes no board, whatever
    /// version it says it is: a version-1 header doesn't get a version-2 body past admission.
    #[test]
    fn a_file_holding_a_row_or_kind_still_ahead_is_refused_at_either_version() {
        use mapcro_schema::Status;
        let ahead = Admit {
            row: |_| Status::Ahead,
            scene_state: Status::Ahead,
            unfit_undo: Status::Ahead,
            ..Admit::AHEAD
        };
        read(&file_with(|_| {}), ids(1000), &ahead).expect("a board with neither imports");
        for version in [1, 2] {
            assert_eq!(
                read(&file_with(|v| snapshot(v, version)), ids(1000), &ahead).err(),
                Some(Refusal::Invalid),
                "version {version}"
            );
            let hero_only = file_with(|v| {
                first(v, "PlayerState").1["more"] = serde_json::json!({ "level": 3 });
                v["version"] = serde_json::json!(version);
            });
            assert_eq!(
                read(&hero_only, ids(1000), &ahead).err(),
                Some(Refusal::Invalid),
                "version {version}"
            );
            let state_only = file_with(|v| {
                let scene = first(v, "Scene").0;
                records(v)
                    .push(serde_json::json!([STATE_ID, { "SceneState": { "scene": scene } }]));
                v["version"] = serde_json::json!(version);
            });
            assert_eq!(
                read(&state_only, ids(1000), &ahead).err(),
                Some(Refusal::Invalid),
                "version {version}"
            );
            // The rows live and the kind not: the hero's values alone are not enough.
            let rows_live = Admit {
                row: |_| Status::Live,
                scene_state: Status::Ahead,
                unfit_undo: Status::Ahead,
                ..Admit::AHEAD
            };
            assert_eq!(
                read(&state_only, ids(1000), &rows_live).err(),
                Some(Refusal::Invalid),
                "version {version}"
            );
            read(&hero_only, ids(1000), &rows_live).expect("the row is live");
        }
    }

    /// Once they are written (the writer release), a version-2 file holding a snapshot imports,
    /// and the board's own file holds every value (map-state spec §4.3, §9).
    #[test]
    fn a_snapshot_imports_once_its_rows_are_live_and_exports_the_same_values() {
        use serde_json::json;
        let bytes = file_with(|v| snapshot(v, 2));
        let (doc, _) = read(&bytes, ids(1000), &Admit::READS).expect("imports");
        let mut out: serde_json::Value =
            serde_json::from_slice(&write(&doc, Vec::new(), 0, 0)).expect("json");
        assert_eq!(
            out["version"], 2,
            "this build writes rows: version 2, which a build from before the reader refuses as newer"
        );
        // Snapshot holds only rows 0..14 (no `has_heroes` or Phase 5 rows), so `rows` stays 15
        // for v11..v14 compatibility.
        assert_eq!(out["rows"], json!(mapcro_schema::BASE_FILE_ROWS));
        let find = |v: &mut serde_json::Value, kind: &str| -> Vec<serde_json::Value> {
            records(v)
                .iter()
                .filter_map(|r| r[1].get(kind).cloned())
                .collect()
        };
        let states = find(&mut out, "SceneState");
        assert_eq!(states.len(), 1);
        assert_eq!(
            states[0]["more"],
            json!({ "rows": mapcro_schema::ROWS.len(), "has_builds": true, "build": 6839 })
        );
        let heroes: Vec<_> = find(&mut out, "PlayerState")
            .into_iter()
            .filter(|p| p.get("more").is_some())
            .collect();
        assert_eq!(heroes.len(), 1, "an empty `more` is not written");
        assert_eq!(
            heroes[0]["more"],
            json!({ "hero": 13, "name": "Solo", "items": [9000, -1, 4294967295u64], "level": 12, "health": 55 })
        );
        assert!(find(&mut out, "ObjectiveState")[0].get("more").is_none());
        // And a second scene state for the same scene is refused, as on the board.
        let twice = file_with(|v| {
            snapshot(v, 2);
            let scene = first(v, "Scene").0;
            records(v).push(
                json!(["00000000000000000000000000005003", { "SceneState": { "scene": scene } }]),
            );
        });
        assert_eq!(
            read(&twice, ids(1000), &Admit::READS).err(),
            Some(Refusal::Invalid)
        );
    }

    /// TD-108 + Doorman R2: `READS` derives from `FILE_VERSIONS` as 7, `written_rows()` is 42,
    /// files holding Doorman doors (rows 40–41) export version 7 (`rows == 42`, saying `Newer` on
    /// Doorman R1 `READS = 6, ROWS = 42` and older; forged as v6 they are `Invalid` on R1),
    /// files holding Group B without doors stay version 6 (`rows == 40`, importing cleanly on R1),
    /// Group A-only files stay version 5 (`rows == 27`), v4-only files stay version 4 (`rows == 16`),
    /// and `version >= 8` or `rows > 42` are refused as `Newer`.
    #[test]
    fn phase5_file_versions_are_derived_from_the_table_and_v7_is_live_in_doorman_r2() {
        use mapcro_schema::Status;
        use serde_json::json;
        assert_eq!(READS, 7);
        assert_eq!(VERSION, 7);
        assert_eq!(mapcro_schema::written_rows(), 42);
        // v8+ files and `rows > ROWS.len()` (42) are refused as `Newer` (before body parsing).
        let v8_bytes = file_with(|v| v["version"] = json!(8));
        assert_eq!(
            read(&v8_bytes, ids(1000), &Admit::DEPLOYED).err(),
            Some(Refusal::Newer)
        );
        let rows_over_bytes = file_with(|v| v["rows"] = json!(mapcro_schema::ROWS.len() + 1));
        assert_eq!(
            read(&rows_over_bytes, ids(1000), &Admit::DEPLOYED).err(),
            Some(Refusal::Newer)
        );

        const R1_READS: u64 = 4;
        const R1_ROWS: u64 = 40;
        const V14_ROWS: u64 = 16;
        const R2_READS: u64 = 5;
        const R2_ROWS: u64 = 40;
        const DOORS_R1_READS: u64 = 6;
        const DOORS_R1_ROWS: u64 = 42;
        let r1_gate = Admit {
            row: |r| {
                if mapcro_schema::ROWS
                    .iter()
                    .position(|x| x.key == r.key())
                    .unwrap_or(0)
                    >= 16
                {
                    Status::Ahead
                } else {
                    r.row().status
                }
            },
            ..Admit::DEPLOYED
        };
        let r2_gate = Admit {
            row: |r| {
                if mapcro_schema::ROWS
                    .iter()
                    .position(|x| x.key == r.key())
                    .unwrap_or(0)
                    >= 27
                {
                    Status::Ahead
                } else {
                    r.row().status
                }
            },
            ..Admit::DEPLOYED
        };
        let doors_r1_gate = Admit {
            row: |r| {
                if mapcro_schema::ROWS
                    .iter()
                    .position(|x| x.key == r.key())
                    .unwrap_or(0)
                    >= 40
                {
                    Status::Ahead
                } else {
                    r.row().status
                }
            },
            ..Admit::DEPLOYED
        };

        // A v5 file carrying Group A (and no Group B/doors) imports under `Admit::DEPLOYED`, exports as
        // version 5 with `rows == 27`, imports cleanly on R2 (`READS == 5, ROWS == 40`) and Doorman R1,
        // and is refused as `Newer` on R1 (`READS == 4`) and v14.
        let v5_group_a = file_with(|v| {
            let scene = first(v, "Scene").0;
            first(v, "PlayerState").1["more"] =
                json!({ "unseen": true, "cc": 1, "height": 2, "zipline": true });
            records(v).push(json!(["00000000000000000000000000005002", { "Wave": { "scene": scene, "lane": "lane4", "t": 500, "more": { "edges": [420, 580] } } }]));
            records(v).push(json!([STATE_ID, { "SceneState": { "scene": scene, "more": { "rows": 27, "has_heroes": true, "has_sight": true, "has_cc": true, "has_movement": true, "has_lanes": true, "has_skulls": true, "skulls": [3, 10, 1] } } }]));
            v["version"] = json!(5);
            v["rows"] = json!(27);
        });
        let (doc_a, _) =
            read(&v5_group_a, ids(1000), &Admit::DEPLOYED).expect("Doorman R2 admits Group A");
        let out_a_bytes = write(&doc_a, Vec::new(), 0, 0);
        let out_a: serde_json::Value = serde_json::from_slice(&out_a_bytes).expect("json");
        assert_eq!(out_a["version"], 5);
        assert_eq!(out_a["rows"], json!(27));
        read_as_older(&out_a_bytes, R2_READS, R2_ROWS, &r2_gate)
            .expect("R2 imports v5 Group A export");
        read_as_older(&out_a_bytes, DOORS_R1_READS, DOORS_R1_ROWS, &doors_r1_gate)
            .expect("Doorman R1 imports v5 Group A export");
        assert_eq!(
            read_as_older(&out_a_bytes, R1_READS, R1_ROWS, &r1_gate).err(),
            Some(Refusal::Newer),
            "R1 answers Newer for a Group A file"
        );
        assert_eq!(
            read_as_older(&out_a_bytes, R1_READS, V14_ROWS, &r1_gate).err(),
            Some(Refusal::Newer),
            "v14 answers Newer for a Group A file"
        );
        let mut forged_v4 = out_a.clone();
        forged_v4["version"] = json!(4);
        assert_eq!(
            read_as_older(
                &serde_json::to_vec(&forged_v4).expect("json"),
                R1_READS,
                R1_ROWS,
                &r1_gate
            )
            .err(),
            Some(Refusal::Invalid)
        );

        // Legacy/v4 boards (holding no Group A/B/doors rows) still export version 4 with
        // `rows == 16`, so v14 (`ROWS == 16`), R1, R2, and Doorman R1 import them cleanly!
        let v4_only = file_with(|v| {
            let scene = first(v, "Scene").0;
            records(v).push(json!([STATE_ID, { "SceneState": { "scene": scene, "more": { "rows": 16, "has_heroes": true } } }]));
            v["version"] = json!(4);
            v["rows"] = json!(16);
        });
        let (doc_v4, _) = read(&v4_only, ids(1000), &Admit::DEPLOYED).expect("v4 imports");
        let out_v4_bytes = write(&doc_v4, Vec::new(), 0, 0);
        let out_v4: serde_json::Value = serde_json::from_slice(&out_v4_bytes).expect("json");
        assert_eq!(out_v4["version"], 4);
        assert_eq!(out_v4["rows"], json!(16));
        read_as_older(&out_v4_bytes, R1_READS, V14_ROWS, &r1_gate)
            .expect("v14 imports v4-only export");
        read_as_older(&out_v4_bytes, R1_READS, R1_ROWS, &r1_gate)
            .expect("R1 imports v4-only export");
        read_as_older(&out_v4_bytes, R2_READS, R2_ROWS, &r2_gate)
            .expect("R2 imports v4-only export");
        read_as_older(&out_v4_bytes, DOORS_R1_READS, DOORS_R1_ROWS, &doors_r1_gate)
            .expect("Doorman R1 imports v4-only export");

        // A v6 file carrying Group B (rows 27–39, no doors) imports under `Admit::DEPLOYED`, exports as
        // version 6 with `rows == 40`, imports cleanly on Doorman R1 (`READS == 6`), and is refused as
        // `Newer` on R2 (`READS == 5`) and R1 (`READS == 4`); forged as v5 it is refused as `Invalid` on R2.
        let v6_group_b = file_with(|v| {
            let scene = first(v, "Scene").0;
            records(v).push(json!([STATE_ID, {
                "SceneState": {
                    "scene": scene,
                    "more": {
                        "rows": 40,
                        "has_heroes": true,
                        "has_sight": true,
                        "has_camps": true,
                        "camps": [123456, 1, 90],
                        "has_powerups": true,
                        "powerups": [234567, 0, 1, -1, -1],
                        "has_obj_health": true,
                        "obj_health": [345678, 60, 2],
                        "has_rifts": true,
                        "rift": [1, 456789, 10, 40, 20, -1, -1, -1],
                        "has_urn": true,
                        "urn": [1, -1, -1, 567890, 120, -1, -1],
                        "urn_at": { "x": 100, "y": -200 },
                        "has_rejuv": true,
                        "rejuv": [1, 3, 120, 15]
                    }
                }
            }]));
            v["version"] = json!(6);
            v["rows"] = json!(40);
        });
        let (doc_b, _) =
            read(&v6_group_b, ids(1000), &Admit::DEPLOYED).expect("Doorman R2 admits Group B v6");
        let out_b_bytes = write(&doc_b, Vec::new(), 0, 0);
        let out_b: serde_json::Value = serde_json::from_slice(&out_b_bytes).expect("json");
        assert_eq!(out_b["version"], 6);
        assert_eq!(out_b["rows"], json!(40));
        read(&out_b_bytes, ids(1000), &Admit::DEPLOYED)
            .expect("Doorman R2 re-imports its own v6 export");
        read_as_older(&out_b_bytes, DOORS_R1_READS, DOORS_R1_ROWS, &doors_r1_gate)
            .expect("Doorman R1 imports v6 board without doors");
        assert_eq!(
            read_as_older(&out_b_bytes, R2_READS, R2_ROWS, &r2_gate).err(),
            Some(Refusal::Newer),
            "R2 answers Newer for a Group B file"
        );
        assert_eq!(
            read_as_older(&out_b_bytes, R1_READS, R1_ROWS, &r1_gate).err(),
            Some(Refusal::Newer),
            "R1 answers Newer for a Group B file"
        );
        let mut forged_v5 = out_b.clone();
        forged_v5["version"] = json!(5);
        assert_eq!(
            read_as_older(
                &serde_json::to_vec(&forged_v5).expect("json"),
                R2_READS,
                R2_ROWS,
                &r2_gate
            )
            .err(),
            Some(Refusal::Invalid),
            "forged v5 carrying Group B is Invalid on R2"
        );

        // A v7 file carrying Doorman doorways (rows 40–41) imports under `Admit::DEPLOYED`, exports as
        // version 7 with `rows == 42`, re-imports cleanly on R2 (`READS == 7`), is refused as `Newer`
        // on Doorman R1 (`READS == 6, ROWS == 42`), and forged as v6 is refused as `Invalid` on R1
        // (rows 40–41 are `Ahead` on R1).
        let v7_doors = file_with(|v| {
            let scene = first(v, "Scene").0;
            records(v).push(json!([STATE_ID, {
                "SceneState": {
                    "scene": scene,
                    "more": {
                        "rows": 42,
                        "has_doors": true,
                        "doors": [1, -1200, 800, 1, 1, 0, 1, 1400, -600, 2, 0, 0]
                    }
                }
            }]));
            v["version"] = json!(7);
            v["rows"] = json!(42);
        });
        let (doc_d, _) =
            read(&v7_doors, ids(1000), &Admit::DEPLOYED).expect("Doorman R2 admits v7 doors");
        let out_d_bytes = write(&doc_d, Vec::new(), 0, 0);
        let out_d: serde_json::Value = serde_json::from_slice(&out_d_bytes).expect("json");
        assert_eq!(out_d["version"], 7);
        assert_eq!(out_d["rows"], json!(42));
        read(&out_d_bytes, ids(1000), &Admit::DEPLOYED)
            .expect("Doorman R2 re-imports its own v7 export");
        assert_eq!(
            read_as_older(&out_d_bytes, DOORS_R1_READS, DOORS_R1_ROWS, &doors_r1_gate).err(),
            Some(Refusal::Newer),
            "Doorman R1 answers Newer for a v7 doors file"
        );
        assert_eq!(
            read_as_older(&out_d_bytes, R2_READS, R2_ROWS, &r2_gate).err(),
            Some(Refusal::Newer),
            "R2 answers Newer for a v7 doors file"
        );
        let mut forged_v6 = out_d.clone();
        forged_v6["version"] = json!(6);
        assert_eq!(
            read_as_older(
                &serde_json::to_vec(&forged_v6).expect("json"),
                DOORS_R1_READS,
                DOORS_R1_ROWS,
                &doors_r1_gate
            )
            .err(),
            Some(Refusal::Invalid),
            "forged v6 carrying rows 40–41 is Invalid on Doorman R1",
        );
    }

    #[tokio::test]
    async fn export_body_yields_independent_chunks_and_releases_permit_on_timeout() {
        use futures_util::StreamExt;

        // 1. Chunks are independent allocations (not slices pinning the backing Vec) and round-trip.
        let payload: Vec<u8> = (0..(EXPORT_CHUNK_BYTES * 3 + 123))
            .map(|i| (i % 251) as u8)
            .collect();
        let backing_start = payload.as_ptr() as usize;
        let backing_end = backing_start + payload.capacity();
        let expected = payload.clone();

        let sem = std::sync::Arc::new(tokio::sync::Semaphore::new(10));
        let permit = sem.clone().try_acquire_many_owned(10).expect("permit");
        let body = export_body(payload, permit, Duration::from_secs(5));
        let mut stream = body.into_data_stream();
        let mut got = Vec::new();
        let mut chunks = 0usize;
        while let Some(item) = stream.next().await {
            let chunk = item.expect("chunk");
            assert!(chunk.len() <= EXPORT_CHUNK_BYTES);
            let ptr = chunk.as_ptr() as usize;
            assert!(
                !(backing_start..backing_end).contains(&ptr),
                "chunk must be an independent allocation, not a slice of the original Vec"
            );
            got.extend_from_slice(&chunk);
            chunks += 1;
        }
        assert_eq!(chunks, 4);
        assert_eq!(got, expected);
        assert_eq!(
            sem.available_permits(),
            10,
            "permit released after stream EOF"
        );

        // 2. Stalling mid-stream past send_timeout releases the permit and returns an error.
        let payload = vec![0x5au8; EXPORT_CHUNK_BYTES * 4];
        let permit = sem.clone().try_acquire_many_owned(10).expect("permit");
        let body = export_body(payload, permit, Duration::from_millis(80));
        let mut stream = body.into_data_stream();
        let first = stream.next().await.expect("first").expect("chunk");
        assert_eq!(first.len(), EXPORT_CHUNK_BYTES);
        assert_eq!(sem.available_permits(), 0, "permit held while streaming");
        tokio::time::sleep(Duration::from_millis(140)).await;
        assert_eq!(
            sem.available_permits(),
            10,
            "permit released promptly when send_timeout expires"
        );
        assert!(
            stream.next().await.is_some_and(|r| r.is_err()),
            "stalled stream surfaces timeout error after deadline"
        );
    }
}
