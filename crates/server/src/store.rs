//! SQLite storage (spec §9). WAL with `synchronous=FULL`: when a write returns, it survives a
//! crash or power loss. Rooms wait for that before acknowledging anything.

use crate::codec::{self, Codec, CodecError};
use mapcro_engine::wire::LinkRole;
use mapcro_engine::{Authority, Quota};
use mapcro_schema::{ClientId, Doc, Reject, Tx};
use rusqlite::types::ValueRef;
use rusqlite::{Connection, OptionalExtension, params};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("database: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("stored data is corrupt: {0}")]
    Corrupt(String),
    #[error("storage thread failed")]
    Join,
    /// A stored board is bigger than this server's caps allow it to load (written under larger
    /// caps). Refused rather than read, so no board can be too big to open safely.
    #[error("board exceeds the load caps: {0}")]
    TooLarge(String),
    /// The server is at its board-count or storage cap.
    #[error("server storage is full")]
    Full,
    /// Catch-up asked for entries that compaction has since dropped (review finding 1). Not a
    /// fault: the client reconnects and is rebased.
    #[error("those entries were compacted away")]
    Compacted,
}

/// Caps on what a board may hold, checked as it loads.
#[derive(Clone, Copy, Debug)]
pub struct LoadCaps {
    pub ops: usize,
    pub bytes: usize,
    pub clients: usize,
    pub rejections: usize,
}

/// The database's size in bytes (pages in use or free; it never shrinks).
fn db_size(c: &Connection) -> rusqlite::Result<u64> {
    c.query_row(
        "SELECT page_count * page_size FROM pragma_page_count(), pragma_page_size()",
        [],
        |r| r.get::<_, i64>(0),
    )
    .map(|n| n.max(0) as u64)
}

/// A board rebuilt from storage: its authority (document, clients, rejections; no log, and no
/// base document: fresh clients get that from storage too).
pub struct LoadedBoard {
    pub authority: Authority,
    /// The log position the stored base document is at.
    pub base_seq: u64,
}

/// A stored op decodes to at most this much JSON. Rows written since v4 are under
/// `Limits::max_tx_bytes`; older ones were bounded by the old 256 KiB frame.
const OP_DECODE_LIMIT: usize = 1024 * 1024;
/// A stored base document decodes to at most this much JSON.
const DOC_DECODE_LIMIT: usize = 64 * 1024 * 1024;

impl From<CodecError> for StoreError {
    fn from(e: CodecError) -> StoreError {
        StoreError::Corrupt(e.to_string())
    }
}

/// One durable effect of a room's batch (`Store::commit`).
pub enum Write {
    /// Log entry `seq`, encoded (`codec::encode` of its JSON).
    Op {
        seq: u64,
        codec: Codec,
        stored: Vec<u8>,
    },
    Rejection {
        client: ClientId,
        cseq: u64,
        reason: Reject,
    },
    Client {
        client: ClientId,
        secret_hash: [u8; 32],
    },
    /// The client has heard its rejections below `below`: forget them, and keep its next
    /// expected cseq, which they may have been the only record of (review 2026-11-07, finding 2).
    PruneRejections {
        client: ClientId,
        below: u64,
        next_cseq: u64,
    },
}

enum Row {
    Op(u64, Codec, Vec<u8>),
    Rejection(String, u64, String),
    Client(String, [u8; 32]),
    Prune(String, u64, u64),
}

/// A TEXT (old rows) or BLOB (compressed rows) column's bytes.
fn raw(v: ValueRef<'_>) -> rusqlite::Result<Vec<u8>> {
    match v {
        ValueRef::Text(b) | ValueRef::Blob(b) => Ok(b.to_vec()),
        other => Err(rusqlite::Error::InvalidColumnType(
            0,
            "tx".into(),
            other.data_type(),
        )),
    }
}

/// The `Ready` frame for a client with no copy, around the stored base document's JSON. A test
/// checks it equals what serde writes.
pub fn ready_frame(
    role: LinkRole,
    doc_json: &str,
    seq: u64,
    peer: u64,
    head: u64,
    kind: RoomKind,
) -> String {
    let role = serde_json::to_string(&role).unwrap_or_default();
    let kind = serde_json::to_string(&kind).unwrap_or_default();
    format!(
        r#"{{"t":"ready","role":{role},"base":{{"doc":{doc_json},"seq":{seq}}},"peer":{peer},"head":{head},"kind":{kind}}}"#
    )
}

/// The `Entry` frame for a stored transaction, built around its JSON rather than by parsing
/// and reserializing it. A test checks it equals what serde writes.
pub fn entry_frame(seq: u64, tx_json: &str) -> String {
    format!(r#"{{"t":"msg","msg":{{"Entry":{{"seq":{seq},"tx":{tx_json}}}}}}}"#)
}

/// The `Rebase` frame around a shared serialized document JSON, built only while holding the
/// server-wide `base_sends` permit so stale hellos never duplicate the board in peer outboxes
/// (TD-4). A test checks it equals what serde writes.
pub fn rebase_frame(doc_json: &str, seq: u64, decided_below: u64) -> String {
    format!(
        r#"{{"t":"msg","msg":{{"Rebase":{{"doc":{doc_json},"seq":{seq},"decided_below":{decided_below}}}}}}}"#
    )
}

pub struct LinkRow {
    pub hash: String,
    pub board: String,
    pub role: LinkRole,
    pub label: String,
    pub created_at: i64,
    pub revoked: bool,
    /// The link that minted this one (`None` for the owner link).
    pub minted_by: Option<String>,
    /// What the link's room is: a board or a session (sessions spec §2.1).
    pub kind: RoomKind,
}

/// What a room in the `boards` table is (sessions spec §2.1, §3.6). Board and session ids share
/// a shape and a table, so every link lookup says which, and every route asserts it. It's the
/// wire's type: `Ready` tells the client too.
pub use mapcro_engine::wire::RoomKind;

fn kind_str(k: RoomKind) -> &'static str {
    match k {
        RoomKind::Board => "board",
        RoomKind::Session => "session",
    }
}

fn parse_kind(s: &str) -> Result<RoomKind, StoreError> {
    match s {
        "board" => Ok(RoomKind::Board),
        "session" => Ok(RoomKind::Session),
        other => Err(StoreError::Corrupt(format!("unknown room kind {other:?}"))),
    }
}

/// A grant (sessions spec §3.2): the board it opens and the `links` row that carries its role.
#[derive(Clone, Debug)]
pub struct GrantRow {
    pub board: String,
    pub link_hash: String,
}

/// A grant to write, with its links row on `board` (sessions spec §3.2 step 4).
pub struct NewGrant {
    pub session: String,
    pub grant_id: String,
    pub board: String,
    /// The hash of a token nobody holds: the grant's own link on `board`.
    pub link_hash: String,
    pub role: LinkRole,
    pub label: String,
    /// The board link the adder presented: the grant is minted by it, so it cascades.
    pub minted_by: String,
    /// The session link that added it.
    pub added_by: String,
    pub now: i64,
    /// Live grants a session may hold (§3.8).
    pub max_live: u64,
    /// Live grants one top-level link may mint on a board (§3.8).
    pub max_per_board: u64,
}

/// What writing a grant came to.
#[derive(Debug, PartialEq, Eq)]
pub enum GrantWrite {
    Written,
    /// The session already holds a live grant for this board through the same board link at
    /// the same role: this one, and nothing was written (§3.2).
    Existing(String),
    /// The board link or the session link was revoked (or isn't what it was) by now.
    Refused,
    /// The session holds `max_live` live grants.
    Full,
    /// The top-level link has `max_per_board` live grants on the board.
    BoardFull,
}

#[derive(Clone)]
pub struct Store {
    conn: Arc<Mutex<Connection>>,
    /// A second connection for catch-up reads, so a long catch-up never waits behind (or holds
    /// up) the writes rooms make durable. WAL lets it read committed rows concurrently.
    reader: Arc<Mutex<Connection>>,
    /// The database's size as of the last write.
    bytes: Arc<AtomicU64>,
}

/// What deleting a board or session removed, so callers can close live connections (`TD-54`).
#[derive(Debug, Default, PartialEq, Eq)]
pub struct DeletedBoard {
    /// Whether the board or session existed and was deleted.
    pub deleted: bool,
    /// What kind of room it was (`Board` or `Session`), if it existed.
    pub kind: Option<RoomKind>,
    /// Link hashes that belonged to the deleted room itself (for a board: both its own links and
    /// any grant links on it; for a session: every session link, to close connections everywhere).
    pub own_links: Vec<String>,
    /// `(session_or_board, link_hash)` pairs whose grants were removed or revoked: for a deleted
    /// board, `(session, link_hash)` of grants that pointed at it; for a deleted session,
    /// `(target_board, link_hash)` of every grant link revoked on its target boards.
    pub revoked_grants: Vec<(String, String)>,
}

/// How long a grant with no live `Tab` (removed tab or TD-62 orphan) is kept before
/// housekeeping deletes it (sessions spec §3.7, TD-55): 30 days.
pub const GRANT_RETENTION_S: i64 = 30 * 24 * 3600;

/// Database schema version. Each step in `migrate` takes the database one version forward.
const SCHEMA_VERSION: i64 = GRANT_SWEEP;

/// The reader of feedback #56, #59 and #60 (a scene name up to 48 characters, a comment's side,
/// a stroke's colour as a field): deployed as ce1ec0c.
const SIDES_READER: i64 = 11;
/// Their writer: the version whose step makes `LONG_SCENE_NAME`, `CALLOUT_SIDE` and
/// `STROKE_COLOR` `Live`. The one place its number is written (`step`, `migrate` and the tests
/// use this): if another branch's reader step merges first and takes this number, this moves up
/// one, and the floor stays [`SIDES_READER`].
const SIDES_WRITER: i64 = 13;

/// The reader of the map-state row `has_heroes` (a scene that holds its own heroes, D2):
/// deployed as 3aa59af, then 18b41c6.
const HEROES_READER: i64 = 12;
/// Its writer: the version whose step makes `has_heroes` `Live`. The one place its number is
/// written (`step`, `migrate` and the tests use this): if another branch's step merges first and
/// takes this number, this moves up one, and the floor stays [`HEROES_READER`].
const HEROES_WRITER: i64 = 14;

/// The reader of map-state phase 5 (rows 16–39, Groups A & B; docs/specs/map-state-phase5-plan.md):
/// deployed as e2438b4. All 24 rows were `Ahead` there, so v12–v14 servers still opened it
/// (additive, floor 12).
const PHASE5_READER: i64 = 15;
/// The writer of map-state phase 5 Group A (rows 16–26: sight/unseen, cc, movement, lane edges,
/// skulls; docs/specs/map-state-phase5-plan.md §5 R2): deployed as 01e29a8. No SQL; floor moved to
/// [`PHASE5_READER`] (15), so v14 refuses to start and R1 (v15) opens v16 untouched.
const PHASE5_WRITER_A: i64 = 16;
/// The writer of map-state phase 5 Group B (rows 27–39: camps, powerups, obj_health, rift, urn,
/// rejuv; docs/specs/map-state-phase5-plan.md §5 R3). No SQL; floor moves to [`PHASE5_WRITER_A`]
/// (16), so R1 (v15) and older refuse to start and R2 (v16) opens v17 untouched.
const PHASE5_WRITER_B: i64 = 17;
/// The reader of Doorman doorways (rows 40–41: `has_doors`, `doors`; docs/specs/doorman-doors.md):
/// deployed as d1db21f. Both rows were `Ahead` there, so v16 and v17 servers still opened it
/// untouched (additive, floor 16).
const DOORS_READER: i64 = 18;
/// The writer of Doorman doorways (rows 40–41: `has_doors`, `doors`, `Status::Live`;
/// docs/specs/doorman-doors.md §4.2). No SQL; floor moves to [`DOORS_READER`] (18), so v17 and
/// older refuse to start and R1 (v18) opens v19 untouched on rollback.
const DOORS_WRITER: i64 = 19;
/// Housekeeping for removed-tab and TD-62 orphan session grants (sessions spec §3.7, TD-55):
/// adds nullable `unreferenced_since INTEGER` to `session_grants`. Additive: v18 and v19 servers
/// never read this column and `INSERT INTO session_grants` leaves it NULL, so `compat_floor`
/// stays at [`DOORS_READER`] (18).
const GRANT_SWEEP: i64 = 20;

/// What the step from `from` to `from + 1` asks of an older server (spec §9, docs/deploy.md
/// "Rollbacks").
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Step {
    /// It only adds tables (or other things an older server never reads), so a server that
    /// predates it still uses the database correctly: the floor stays.
    Additive,
    /// Only a server that knows the step uses the database correctly: the floor is the new
    /// version.
    Breaking,
    /// No SQL changes, but from here the database may hold what only a server of version
    /// `reader` or later reads: the floor is `reader`. A writer's step names its own reader, not
    /// "the version before": a reader step from another branch may sit between them, and the
    /// writer's database still opens on its reader. The map-state writers' steps: v8 → v9
    /// (reader 8: the v8 reader loads everything that writer stores, and a server older than
    /// that reader would drop it without a word) and v9 → v10 (reader 9: four more rows and the
    /// unfit undo; docs/specs/map-state.md §4.3). Feedback #56, #59 and #60: reader 11. Map-state
    /// D2's `has_heroes`: reader 12.
    NeedsReader { reader: i64 },
}

/// Steps before v6 predate the floor and count as breaking: servers of those versions refuse a
/// newer database whatever it says.
fn step(from: i64) -> Step {
    match from {
        5..=7 | 10 | 11 => Step::Additive,
        8 => Step::NeedsReader { reader: 8 },
        9 => Step::NeedsReader { reader: 9 },
        f if f + 1 == SIDES_WRITER => Step::NeedsReader {
            reader: SIDES_READER,
        },
        f if f + 1 == HEROES_WRITER => Step::NeedsReader {
            reader: HEROES_READER,
        },
        f if f + 1 == PHASE5_READER => Step::Additive,
        f if f + 1 == PHASE5_WRITER_A => Step::NeedsReader {
            reader: PHASE5_READER,
        },
        f if f + 1 == PHASE5_WRITER_B => Step::NeedsReader {
            reader: PHASE5_WRITER_A,
        },
        f if f + 1 == DOORS_READER => Step::Additive,
        f if f + 1 == DOORS_WRITER => Step::NeedsReader {
            reader: DOORS_READER,
        },
        f if f + 1 == GRANT_SWEEP => Step::Additive,
        _ => Step::Breaking,
    }
}

/// The oldest server version that can safely open a database at schema `version`: the floor
/// each migration since v1 left (a floor never goes down). Stored in `meta` as `compat_floor`,
/// for older servers, which can't work it out because they don't know the newer steps.
fn compat_floor(version: i64) -> i64 {
    floor_of(version, step)
}

/// [`compat_floor`] under the steps `step` says.
fn floor_of(version: i64, step: impl Fn(i64) -> Step) -> i64 {
    (1..version).fold(1, |floor, from| match step(from) {
        Step::Additive => floor,
        Step::Breaking => floor.max(from + 1),
        Step::NeedsReader { reader } => floor.max(reader),
    })
}

/// v1 → v2: links remember which link minted them (editors can share; revocation cascades).
///
/// Each step and its version bump are one transaction, so a crash leaves the database at one
/// version or the next, never between (review 2026-11-07, finding 3). Steps that create tables
/// also say IF NOT EXISTS, for a database an older server left half-migrated.
/// Migrations only ever run forwards, up to `to` (this server's version).
fn migrate(conn: &Connection, from: i64, to: i64) -> Result<(), StoreError> {
    let mut v = from;
    while v < to {
        let t = conn.unchecked_transaction()?;
        match v {
            1 => t.execute_batch(
                "ALTER TABLE links ADD COLUMN minted_by TEXT REFERENCES links(hash);
                 CREATE INDEX IF NOT EXISTS links_by_parent ON links(minted_by);",
            )?,
            // v2 → v3: client ids are bound to a secret (security review H1).
            2 => t.execute_batch(
                "CREATE TABLE IF NOT EXISTS clients (
                   board TEXT NOT NULL REFERENCES boards(id),
                   client TEXT NOT NULL,
                   secret_hash BLOB NOT NULL,
                   PRIMARY KEY (board, client)
                 ) WITHOUT ROWID;",
            )?,
            // v3 → v4: rows name their codec (`codec.rs`); existing rows are JSON and stay so.
            3 => t.execute_batch(
                "ALTER TABLE ops ADD COLUMN codec TEXT NOT NULL DEFAULT 'json';
                 ALTER TABLE boards ADD COLUMN base_codec TEXT NOT NULL DEFAULT 'json';",
            )?,
            // v4 → v5: each client's next expected cseq, kept when compaction drops the log
            // entries that showed it (spec §9). Without it a resend of an old transaction would
            // be applied twice.
            4 => t.execute_batch(
                "CREATE TABLE IF NOT EXISTS client_seqs (
                   board TEXT NOT NULL REFERENCES boards(id),
                   client TEXT NOT NULL,
                   next_cseq INTEGER NOT NULL,
                   PRIMARY KEY (board, client)
                 ) WITHOUT ROWID;",
            )?,
            // v5 → v6: the metrics tables (docs/specs/observability.md): minute and hourly
            // rows, the recent-failures log, the daily user counts.
            5 => t.execute_batch(crate::metrics::db::SCHEMA)?,
            // v6 → v7: sessions (docs/specs/sessions.md §2.1). A room says what it is, and a
            // session's grants say which board each opens through which links row. Additive:
            // a v6 server never reads either, and every existing row is a board.
            6 => {
                // A database that went forward and back (a rollback) may have the column already.
                let has_kind: bool = t.query_row(
                    "SELECT EXISTS (SELECT 1 FROM pragma_table_info('boards') WHERE name = 'kind')",
                    [],
                    |r| r.get(0),
                )?;
                if !has_kind {
                    t.execute_batch(
                        "ALTER TABLE boards ADD COLUMN kind TEXT NOT NULL DEFAULT 'board';",
                    )?;
                }
                t.execute_batch(
                    "CREATE TABLE IF NOT EXISTS session_grants (
                       session TEXT NOT NULL REFERENCES boards(id),
                       grant_id TEXT NOT NULL,
                       board TEXT NOT NULL REFERENCES boards(id),
                       link_hash TEXT NOT NULL REFERENCES links(hash),
                       added_by TEXT NOT NULL,
                       created_at INTEGER NOT NULL,
                       PRIMARY KEY (session, grant_id)
                     ) WITHOUT ROWID;
                     CREATE INDEX IF NOT EXISTS session_grants_by_board ON session_grants(board);",
                )?
            }
            // v7 → v8: no SQL. This server reads the map-state registry in records (`more`,
            // `SceneState`: docs/specs/map-state.md §4.3) and writes none of it, so a v7 server
            // still reads everything in the database: additive. The step exists so that the next
            // one, which ships with the first writer, can set the floor to 8: a server older
            // than this reader would drop those values without a word.
            7 => {}
            // v8 → v9: no SQL. From here the server writes the map-state registry (rows `Live`,
            // `SceneState`), which the v8 reader loads and nothing older does: `Step::NeedsReader`
            // sets the floor to 8, so a server from before the reader refuses to start.
            8 => {}
            // v9 → v10: no SQL. From here the server writes the rows `kills`, `deaths`,
            // `assists` and `max_health`, and admits an undo whose list no longer fits (it is
            // logged and skipped: `UNFIT_UNDO`). The v9 server reads both and nothing older
            // does (v8 refuses that undo on replay): the floor is 9.
            9 => {}
            // v10 → v11: no SQL. This server reads a scene name up to 48 characters, a comment's
            // side and a stroke's colour written as a field (feedback #56, #59, #60), and takes
            // none of them from a client or a file (`LONG_SCENE_NAME`, `CALLOUT_SIDE`,
            // `STROKE_COLOR` are `Ahead`), so the v9 and v10 servers still read everything in the
            // database: additive. The step exists so that the next one, which ships with their
            // writer, can set the floor to 11 (`Step::NeedsReader`): the v10 server refuses
            // such a log on a cold load.
            10 => {}
            // v11 → v12: no SQL. This server reads the map-state row `has_heroes` (a scene
            // that holds its own heroes: docs/specs/map-state.md §2, D2) and takes it from no
            // client and no file (the row is `Ahead`), so the v9, v10 and v11 servers still read
            // everything in the database: additive. The step exists so that the row's writer
            // can set the floor to 12 (`Step::NeedsReader { reader: 12 }`): the v11 server can't parse a `more`
            // that names the row.
            11 => {}
            // The writer of feedback #56, #59 and #60 (`SIDES_WRITER`): no SQL. From here the
            // server takes a scene name up to 48 characters, a comment's side and a stroke's
            // colour written as a field (`LONG_SCENE_NAME`, `CALLOUT_SIDE`, `STROKE_COLOR` are
            // `Live`). The v11 reader loads all three and the v10 server refuses them on a cold
            // load: the floor is 11 (`Step::NeedsReader { reader: 11 }`).
            f if f + 1 == SIDES_WRITER => {}
            // The writer of `has_heroes` (`HEROES_WRITER`): no SQL. From here the server takes
            // a scene's state saying it holds its own heroes (the row is `Live`). The v12 reader
            // and the v13 server load it and the v11 server can't parse the key: the floor is 12
            // (`Step::NeedsReader { reader: 12 }`).
            f if f + 1 == HEROES_WRITER => {}
            // The reader of map-state phase 5 (`PHASE5_READER`, store v15): no SQL. This server
            // reads rows 16–39 (Groups A & B) and took none from a client or a file (all `Ahead`),
            // so v12–v14 servers still read everything in the database: additive (floor stays 12).
            f if f + 1 == PHASE5_READER => {}
            // The writer of map-state phase 5 Group A (`PHASE5_WRITER_A`, store v16): no SQL. From
            // here the server takes Group A rows (16–26, `Live`). The v15 reader (`PHASE5_READER`)
            // loads them untouched and v14 refuses to start: the floor is 15
            // (`Step::NeedsReader { reader: 15 }`).
            f if f + 1 == PHASE5_WRITER_A => {}
            // The writer of map-state phase 5 Group B (`PHASE5_WRITER_B`, store v17): no SQL. From
            // here the server takes Group B rows (27–39, `Live`; all 40 rows live). The v16 reader
            // (`PHASE5_WRITER_A`, R2) loads them untouched and R1 (v15) refuses to start: the floor
            // is 16 (`Step::NeedsReader { reader: 16 }`).
            f if f + 1 == PHASE5_WRITER_B => {}
            // The reader of Doorman doorways (`DOORS_READER`, store v18): no SQL. This server
            // reads rows 40–41 (`has_doors`, `doors`) and takes neither from a client or a file
            // (both `Ahead`), so v16 and v17 servers still read everything in the database:
            // additive (floor stays 16).
            f if f + 1 == DOORS_READER => {}
            // The writer of Doorman doorways (`DOORS_WRITER`, store v19): no SQL. From here the
            // server takes rows 40–41 (`has_doors`, `doors`, `Live`; all 42 rows live). The v18
            // reader (`DOORS_READER`, R1) loads them untouched and v17 and older refuse to start:
            // the floor is 18 (`Step::NeedsReader { reader: 18 }`).
            f if f + 1 == DOORS_WRITER => {}
            // v19 → v20 (`GRANT_SWEEP`): additive `unreferenced_since` column on `session_grants`
            // for 30-day removed-tab and TD-62 orphan grant housekeeping (sessions spec §3.7,
            // TD-55). Floor stays at 18 so v18/v19 servers open v20 cleanly on rollback.
            f if f + 1 == GRANT_SWEEP => {
                // A database that went forward and back (a rollback) may have the column already.
                let has_col: bool = t.query_row(
                    "SELECT EXISTS (SELECT 1 FROM pragma_table_info('session_grants') WHERE name = 'unreferenced_since')",
                    [],
                    |r| r.get(0),
                )?;
                if !has_col {
                    t.execute_batch(
                        "ALTER TABLE session_grants ADD COLUMN unreferenced_since INTEGER;",
                    )?;
                }
            }
            other => {
                return Err(StoreError::Corrupt(format!(
                    "no migration from schema {other}"
                )));
            }
        }
        v += 1;
        t.execute(
            "UPDATE meta SET value = ?1 WHERE key = 'schema_version'",
            [v.to_string()],
        )?;
        set_floor(&t, compat_floor(v))?;
        t.commit()?;
        tracing::info!(to = v, "migrated database schema");
    }
    Ok(())
}

fn set_floor(conn: &Connection, floor: i64) -> Result<(), StoreError> {
    conn.execute(
        "INSERT OR REPLACE INTO meta (key, value) VALUES ('compat_floor', ?1)",
        [floor.to_string()],
    )?;
    Ok(())
}

fn meta_i64(conn: &Connection, key: &str) -> Result<Option<i64>, StoreError> {
    Ok(conn
        .query_row("SELECT value FROM meta WHERE key = ?1", [key], |r| {
            r.get::<_, String>(0)
        })
        .optional()?
        .map(|v| v.parse().unwrap_or(-1)))
}

/// Bring the database to the version a server of version `known` expects, or refuse it.
///
/// Older databases migrate forwards. A newer one (a rollback after a migration) opens if `known`
/// is at least its `compat_floor`, with a warning, and is left as it is: never migrated
/// backwards, its version and floor untouched. A newer database with no floor (written before
/// the floor existed) is refused, as it always was.
fn reconcile(conn: &Connection, known: i64) -> Result<(), StoreError> {
    match meta_i64(conn, "schema_version")? {
        None => {
            // A fresh database is created at v1, then migrated like any other.
            conn.execute(
                "INSERT INTO meta (key, value) VALUES ('schema_version', '1')",
                [],
            )?;
            set_floor(conn, compat_floor(1))?;
            migrate(conn, 1, known)?;
        }
        Some(v) if (1..=known).contains(&v) => {
            migrate(conn, v, known)?;
            // A database migrated before the floor existed gets it now.
            set_floor(conn, compat_floor(known))?;
        }
        Some(v) => {
            let floor = meta_i64(conn, "compat_floor")?;
            match floor {
                Some(f) if v > known && (1..=known).contains(&f) => {
                    tracing::warn!(
                        database = v,
                        floor = f,
                        server = known,
                        "database schema is newer than this server; opening it, as its floor allows"
                    );
                }
                _ => {
                    return Err(StoreError::Corrupt(format!(
                        "database schema {v} (opens with servers from {}), this server knows {known}",
                        floor.map_or_else(|| v.to_string(), |f| f.to_string())
                    )));
                }
            }
        }
    }
    Ok(())
}

fn role_str(r: LinkRole) -> &'static str {
    match r {
        LinkRole::Owner => "owner",
        LinkRole::Edit => "edit",
        LinkRole::View => "view",
    }
}

fn parse_role(s: &str) -> Result<LinkRole, StoreError> {
    match s {
        "owner" => Ok(LinkRole::Owner),
        "edit" => Ok(LinkRole::Edit),
        "view" => Ok(LinkRole::View),
        other => Err(StoreError::Corrupt(format!("unknown link role {other:?}"))),
    }
}

fn corrupt(e: serde_json::Error) -> StoreError {
    StoreError::Corrupt(e.to_string())
}

impl Store {
    pub fn open(path: &Path) -> Result<Store, StoreError> {
        Store::open_at(path, SCHEMA_VERSION)
    }

    /// Open as a server that knows schema `known` would (tests build older databases with it).
    fn open_at(path: &Path, known: i64) -> Result<Store, StoreError> {
        let conn = Connection::open(path)?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = FULL;
             PRAGMA foreign_keys = ON;
             PRAGMA busy_timeout = 5000;
             CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS boards (
               id TEXT PRIMARY KEY,
               created_at INTEGER NOT NULL,
               base_doc TEXT NOT NULL,
               base_seq INTEGER NOT NULL
             );
             CREATE TABLE IF NOT EXISTS ops (
               board TEXT NOT NULL REFERENCES boards(id),
               seq INTEGER NOT NULL,
               tx TEXT NOT NULL,
               PRIMARY KEY (board, seq)
             ) WITHOUT ROWID;
             CREATE TABLE IF NOT EXISTS rejections (
               board TEXT NOT NULL REFERENCES boards(id),
               client TEXT NOT NULL,
               cseq INTEGER NOT NULL,
               reason TEXT NOT NULL,
               PRIMARY KEY (board, client, cseq)
             ) WITHOUT ROWID;
             CREATE TABLE IF NOT EXISTS links (
               hash TEXT PRIMARY KEY,
               board TEXT NOT NULL REFERENCES boards(id),
               role TEXT NOT NULL,
               label TEXT NOT NULL,
               created_at INTEGER NOT NULL,
               revoked_at INTEGER
             );
             CREATE INDEX IF NOT EXISTS links_by_board ON links(board);",
        )?;
        reconcile(&conn, known)?;
        let bytes = Arc::new(AtomicU64::new(db_size(&conn)?));
        let reader = Connection::open(path)?;
        reader.execute_batch("PRAGMA query_only = ON; PRAGMA busy_timeout = 5000;")?;
        Ok(Store {
            conn: Arc::new(Mutex::new(conn)),
            reader: Arc::new(Mutex::new(reader)),
            bytes,
        })
    }

    /// The database's size in bytes as of the last write.
    pub fn bytes(&self) -> u64 {
        self.bytes.load(Ordering::Relaxed)
    }

    /// Run a closure on the connection off the async runtime.
    async fn with<T: Send + 'static>(
        &self,
        f: impl FnOnce(&mut Connection) -> Result<T, StoreError> + Send + 'static,
    ) -> Result<T, StoreError> {
        let conn = self.conn.clone();
        let bytes = self.bytes.clone();
        tokio::task::spawn_blocking(move || {
            let mut guard = conn.lock().map_err(|_| StoreError::Join)?;
            let out = f(&mut guard);
            if let Ok(n) = db_size(&guard) {
                bytes.store(n, Ordering::Relaxed);
            }
            out
        })
        .await
        .map_err(|_| StoreError::Join)?
    }

    /// Run a closure on the reader connection off the async runtime.
    async fn read<T: Send + 'static>(
        &self,
        f: impl FnOnce(&mut Connection) -> Result<T, StoreError> + Send + 'static,
    ) -> Result<T, StoreError> {
        let reader = self.reader.clone();
        tokio::task::spawn_blocking(move || f(&mut *reader.lock().map_err(|_| StoreError::Join)?))
            .await
            .map_err(|_| StoreError::Join)?
    }

    /// One minute's metrics snapshot, with the rollup and retention (`metrics::db::write`).
    pub async fn write_metrics(
        &self,
        rows: Vec<crate::metrics::snapshot::Row>,
        failures: Vec<crate::metrics::failures::Failure>,
        users: Vec<(i64, u64)>,
        now: i64,
    ) -> Result<(), StoreError> {
        self.with(move |c| {
            Ok(crate::metrics::db::write(
                c,
                &rows,
                &failures,
                &users,
                mapcro_schema::BUILD_ID,
                now,
            )?)
        })
        .await
    }

    /// Boards stored.
    pub async fn board_count(&self) -> Result<u64, StoreError> {
        self.read(|c| {
            Ok(
                c.query_row("SELECT COUNT(*) FROM boards", [], |r| r.get::<_, i64>(0))?
                    .max(0) as u64,
            )
        })
        .await
    }

    pub async fn ping(&self) -> Result<(), StoreError> {
        self.with(|c| {
            Ok(c.query_row("SELECT 1", [], |r| r.get::<_, i64>(0))
                .map(|_| ())?)
        })
        .await
    }

    /// Create a board, unless the server already holds `max_boards` or `max_bytes` (then
    /// `StoreError::Full`: storage spam can't fill the disk, security review 2026-11-07, C1/M-A).
    pub async fn create_board(
        &self,
        id: String,
        base: Doc,
        owner_hash: String,
        now: i64,
        max_boards: u64,
        max_bytes: u64,
    ) -> Result<(), StoreError> {
        self.create_room(
            RoomKind::Board,
            id,
            base,
            owner_hash,
            now,
            max_boards,
            max_bytes,
            None,
        )
        .await
        .map(|_| ())
    }

    /// Create a board or a session, under the same caps (sessions count toward `max_boards`,
    /// spec §2.1). A session may come with its first grant, written in the same transaction:
    /// then `false` if the grant was refused, and nothing is written.
    #[allow(clippy::too_many_arguments)]
    pub async fn create_room(
        &self,
        kind: RoomKind,
        id: String,
        base: Doc,
        owner_hash: String,
        now: i64,
        max_boards: u64,
        max_bytes: u64,
        grant: Option<NewGrant>,
    ) -> Result<GrantWrite, StoreError> {
        let (base_codec, base) = codec::encode(&serde_json::to_vec(&base).map_err(corrupt)?);
        self.with(move |c| {
            let t = c.transaction()?;
            let boards: i64 = t.query_row("SELECT COUNT(*) FROM boards", [], |r| r.get(0))?;
            if boards as u64 >= max_boards || db_size(&t)? >= max_bytes {
                return Err(StoreError::Full);
            }
            t.execute(
                "INSERT INTO boards (id, created_at, base_doc, base_seq, base_codec, kind) VALUES (?1, ?2, ?3, 0, ?4, ?5)",
                params![id, now, base, base_codec.as_str(), kind_str(kind)],
            )?;
            t.execute(
                "INSERT INTO links (hash, board, role, label, created_at) VALUES (?1, ?2, 'owner', 'owner', ?3)",
                params![owner_hash, id, now],
            )?;
            if let Some(g) = grant {
                let w = write_grant(&t, &g)?;
                if w != GrantWrite::Written {
                    return Ok(w); // dropped: the transaction rolls back
                }
            }
            t.commit()?;
            Ok(GrantWrite::Written)
        })
        .await
    }

    /// Write a grant and its links row on the board, atomically refusing if the board link it
    /// comes from or the session link adding it was revoked, so a revocation never misses a
    /// grant made concurrently (sessions spec §3.2).
    pub async fn add_grant(&self, g: NewGrant) -> Result<GrantWrite, StoreError> {
        self.with(move |c| {
            let t = c.transaction()?;
            let w = write_grant(&t, &g)?;
            if matches!(w, GrantWrite::Written | GrantWrite::Existing(_)) {
                t.commit()?;
            }
            Ok(w)
        })
        .await
    }

    /// Withdraw a session's grant (sessions spec §3.7): revoke its links row on the board, if
    /// `actor` is the session's owner or the session link that added it. Returns the board and
    /// the row's hash, or `None` if there's no such grant or it isn't the actor's to withdraw.
    pub async fn revoke_grant(
        &self,
        session: String,
        grant_id: String,
        actor: String,
        actor_is_owner: bool,
        now: i64,
    ) -> Result<Option<(String, String)>, StoreError> {
        self.with(move |c| {
            let t = c.transaction()?;
            let row: Option<(String, String, String)> = t
                .query_row(
                    "SELECT board, link_hash, added_by FROM session_grants WHERE session = ?1 AND grant_id = ?2",
                    params![session, grant_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?;
            let Some((board, link_hash, added_by)) = row else { return Ok(None) };
            if !actor_is_owner && added_by != actor {
                return Ok(None);
            }
            // Nothing is minted through a grant's row, but revoke as a cascade would.
            t.execute(
                "WITH RECURSIVE sub(hash) AS (SELECT ?1 UNION SELECT l.hash FROM links l JOIN sub ON l.minted_by = sub.hash)
                 UPDATE links SET revoked_at = ?2 WHERE hash IN (SELECT hash FROM sub) AND revoked_at IS NULL",
                params![link_hash, now],
            )?;
            t.commit()?;
            Ok(Some((board, link_hash)))
        })
        .await
    }

    /// A session's grant, if it exists.
    pub async fn grant(
        &self,
        session: String,
        grant_id: String,
    ) -> Result<Option<GrantRow>, StoreError> {
        self.with(move |c| {
            Ok(c.query_row(
                "SELECT board, link_hash FROM session_grants WHERE session = ?1 AND grant_id = ?2",
                params![session, grant_id],
                |r| {
                    Ok(GrantRow {
                        board: r.get(0)?,
                        link_hash: r.get(1)?,
                    })
                },
            )
            .optional()?)
        })
        .await
    }

    /// Rebuild a board's authority from storage. Reads one row at a time and keeps only the
    /// document, not the log (the log stays on disk and catch-up reads it from there). Refuses a
    /// board past `caps` rather than reading it, so loading can't exhaust memory (security
    /// review 2026-11-07, C1). `caps.bytes` counts stored, compressed bytes, as the quota does.
    ///
    /// Runs on the reader connection, so a long load never holds up other boards' writes. The
    /// board's own room isn't open while it loads, so nothing writes to it meanwhile.
    pub async fn load_board(
        &self,
        id: String,
        caps: LoadCaps,
        quota: Quota,
    ) -> Result<Option<LoadedBoard>, StoreError> {
        let too_large =
            |what: &str, cap: usize| StoreError::TooLarge(format!("more than {cap} {what}"));
        self.read(move |c| {
            // Single read transaction so `boards` and `ops` (plus rejections/clients/floor) see one
            // consistent WAL snapshot even if a compaction runs concurrently (TD-55).
            let t = c.transaction()?;
            let Some((base, base_codec, base_seq)) = t
                .query_row(
                    "SELECT base_doc, base_codec, base_seq FROM boards WHERE id = ?1",
                    [&id],
                    |r| {
                        Ok((
                            raw(r.get_ref(0)?)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, i64>(2)?,
                        ))
                    },
                )
                .optional()?
            else {
                return Ok(None);
            };
            let base = codec::decode(Codec::parse(&base_codec)?, &base, DOC_DECODE_LIMIT)?;
            let base: Doc = serde_json::from_slice(&base).map_err(corrupt)?;
            mapcro_schema::validate_doc(&base)
                .map_err(|r| StoreError::Corrupt(format!("base document: {r}")))?;
            // The base is the board at `base_seq`; replay what came after. Older rows still kept
            // (the tail compaction leaves for catch-up) are already in the base.
            let mut authority = Authority::from_snapshot(base, base_seq as u64, quota);
            let mut stmt = t.prepare(
                "SELECT seq, codec, tx FROM ops WHERE board = ?1 AND seq > ?2 ORDER BY seq",
            )?;
            let mut rows = stmt.query(params![id, base_seq])?;
            let mut expected = base_seq + 1;
            let (mut ops, mut bytes) = (0usize, 0usize);
            while let Some(row) = rows.next()? {
                let seq: i64 = row.get(0)?;
                if seq != expected {
                    return Err(StoreError::Corrupt(format!(
                        "op log gap at {seq}, expected {expected}"
                    )));
                }
                expected += 1;
                let stored = raw(row.get_ref(2)?)?;
                ops += 1;
                bytes += stored.len();
                if ops > caps.ops {
                    return Err(too_large("logged transactions", caps.ops));
                }
                if bytes > caps.bytes {
                    return Err(too_large("bytes of history", caps.bytes));
                }
                let json = codec::decode(
                    Codec::parse(&row.get::<_, String>(1)?)?,
                    &stored,
                    OP_DECODE_LIMIT,
                )?;
                let tx: Tx = serde_json::from_slice(&json).map_err(corrupt)?;
                authority
                    .replay(&tx, stored.len())
                    .map_err(|r| StoreError::Corrupt(format!("op {seq} does not replay: {r}")))?;
            }
            drop(rows);
            drop(stmt);
            let mut stmt =
                t.prepare("SELECT client, cseq, reason FROM rejections WHERE board = ?1")?;
            let mut n = 0;
            for row in stmt.query_map([&id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })? {
                let (client, cseq, reason) = row?;
                n += 1;
                if n > caps.rejections {
                    return Err(too_large("stored rejections", caps.rejections));
                }
                let client: ClientId =
                    serde_json::from_value(serde_json::Value::String(client)).map_err(corrupt)?;
                authority.replay_rejection(
                    client,
                    cseq as u64,
                    serde_json::from_str(&reason).map_err(corrupt)?,
                );
            }
            drop(stmt);
            let mut stmt = t.prepare("SELECT client, secret_hash FROM clients WHERE board = ?1")?;
            let mut n = 0;
            for row in stmt.query_map([&id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, Vec<u8>>(1)?))
            })? {
                let (client, hash) = row?;
                n += 1;
                if n > caps.clients {
                    return Err(too_large("clients", caps.clients));
                }
                let client: ClientId =
                    serde_json::from_value(serde_json::Value::String(client)).map_err(corrupt)?;
                let hash: [u8; 32] = hash
                    .try_into()
                    .map_err(|_| StoreError::Corrupt("secret hash length".into()))?;
                authority.replay_client(client, hash);
            }
            drop(stmt);
            let mut stmt =
                t.prepare("SELECT client, next_cseq FROM client_seqs WHERE board = ?1")?;
            for row in
                stmt.query_map([&id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?
            {
                let (client, next) = row?;
                let client: ClientId =
                    serde_json::from_value(serde_json::Value::String(client)).map_err(corrupt)?;
                authority.replay_next_cseq(client, next as u64);
            }
            drop(stmt);
            // What's kept: catch-up is served from the oldest kept entry on; below it, a rebase.
            let (min_seq, kept_bytes): (Option<i64>, i64) = t.query_row(
                "SELECT MIN(seq), COALESCE(SUM(length(tx)), 0) FROM ops WHERE board = ?1",
                [&id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            drop(t);
            let floor = min_seq.map_or(base_seq, |m| (m - 1).min(base_seq));
            authority.compacted(floor as u64, kept_bytes as usize);
            Ok(Some(LoadedBoard {
                authority,
                base_seq: base_seq as u64,
            }))
        })
        .await
    }

    /// A board's stored base document as JSON, and the seq it's at: what a fresh client starts
    /// from when the board is too big to send as a snapshot (room.rs, `FreshBase::Stored`).
    pub async fn base_json(&self, board: String) -> Result<(String, u64), StoreError> {
        let reader = self.reader.clone();
        tokio::task::spawn_blocking(move || {
            let c = reader.lock().map_err(|_| StoreError::Join)?;
            let (doc, codec, seq) = c.query_row(
                "SELECT base_doc, base_codec, base_seq FROM boards WHERE id = ?1",
                [&board],
                |r| {
                    Ok((
                        raw(r.get_ref(0)?)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2)?,
                    ))
                },
            )?;
            let json = codec::decode(Codec::parse(&codec)?, &doc, DOC_DECODE_LIMIT)?;
            Ok((
                String::from_utf8(json).map_err(|e| StoreError::Corrupt(e.to_string()))?,
                seq as u64,
            ))
        })
        .await
        .map_err(|_| StoreError::Join)?
    }

    /// Make a batch of a room's effects durable together: one SQLite transaction, so one fsync
    /// (spec §9, group commit). The room sends nothing that depends on them until this returns.
    pub async fn commit(&self, board: String, writes: Vec<Write>) -> Result<(), StoreError> {
        let id = |client: ClientId| {
            serde_json::to_value(client)
                .map_err(corrupt)
                .map(|v| v.as_str().unwrap_or_default().to_owned())
        };
        let mut rows = Vec::with_capacity(writes.len());
        for w in writes {
            rows.push(match w {
                Write::Op { seq, codec, stored } => Row::Op(seq, codec, stored),
                Write::Rejection {
                    client,
                    cseq,
                    reason,
                } => Row::Rejection(
                    id(client)?,
                    cseq,
                    serde_json::to_string(&reason).map_err(corrupt)?,
                ),
                Write::Client {
                    client,
                    secret_hash,
                } => Row::Client(id(client)?, secret_hash),
                Write::PruneRejections {
                    client,
                    below,
                    next_cseq,
                } => Row::Prune(id(client)?, below, next_cseq),
            });
        }
        self.with(move |c| {
            let t = c.transaction()?;
            for row in rows {
                match row {
                    Row::Op(seq, codec, stored) => {
                        t.prepare_cached("INSERT INTO ops (board, seq, codec, tx) VALUES (?1, ?2, ?3, ?4)")?
                            .execute(params![board, seq as i64, codec.as_str(), stored])?;
                    }
                    Row::Rejection(client, cseq, reason) => {
                        t.prepare_cached("INSERT OR IGNORE INTO rejections (board, client, cseq, reason) VALUES (?1, ?2, ?3, ?4)")?
                            .execute(params![board, client, cseq as i64, reason])?;
                    }
                    Row::Client(client, hash) => {
                        t.prepare_cached("INSERT OR IGNORE INTO clients (board, client, secret_hash) VALUES (?1, ?2, ?3)")?
                            .execute(params![board, client, hash.to_vec()])?;
                    }
                    Row::Prune(client, below, next) => {
                        t.prepare_cached("DELETE FROM rejections WHERE board = ?1 AND client = ?2 AND cseq < ?3")?
                            .execute(params![board, client, below as i64])?;
                        t.prepare_cached(
                            "INSERT INTO client_seqs (board, client, next_cseq) VALUES (?1, ?2, ?3)
                             ON CONFLICT (board, client) DO UPDATE SET next_cseq = MAX(next_cseq, excluded.next_cseq)",
                        )?
                        .execute(params![board, client, next as i64])?;
                    }
                }
            }
            t.commit()?;
            Ok(())
        })
        .await
    }

    /// Compact a board's log (spec §9): its base becomes `doc` (encoded) at `base_seq`, and the
    /// log keeps only its newest entries, at most `keep_ops` of them and `keep_bytes`, for
    /// clients slightly behind; older ones go. Each client's next expected cseq is kept, since the
    /// entries that showed it may go. One transaction. Returns the floor (entries at or below it
    /// are gone) and the bytes kept.
    #[allow(clippy::too_many_arguments)]
    pub async fn compact(
        &self,
        board: String,
        codec: Codec,
        doc: Vec<u8>,
        base_seq: u64,
        keep_ops: usize,
        keep_bytes: usize,
        client_seqs: Vec<(ClientId, u64)>,
    ) -> Result<(u64, usize), StoreError> {
        let mut seqs = Vec::with_capacity(client_seqs.len());
        for (client, next) in client_seqs {
            let client = serde_json::to_value(client)
                .map_err(corrupt)?
                .as_str()
                .unwrap_or_default()
                .to_owned();
            seqs.push((client, next));
        }
        self.with(move |c| {
            let t = c.transaction()?;
            t.execute(
                "UPDATE boards SET base_doc = ?2, base_codec = ?3, base_seq = ?4 WHERE id = ?1",
                params![board, doc, codec.as_str(), base_seq as i64],
            )?;
            // Newest first: keep entries while both budgets allow.
            // If every row fits the budget, the floor stays where earlier compactions left it: just
            // below the oldest row still kept, never back to 0 (review finding 6).
            let mut floor = base_seq;
            let (mut n, mut bytes) = (0usize, 0usize);
            {
                let mut stmt = t.prepare("SELECT seq, length(tx) FROM ops WHERE board = ?1 AND seq <= ?2 ORDER BY seq DESC")?;
                let mut rows = stmt.query(params![board, base_seq as i64])?;
                while let Some(row) = rows.next()? {
                    let (seq, len): (i64, i64) = (row.get(0)?, row.get(1)?);
                    if n + 1 > keep_ops || bytes + len as usize > keep_bytes {
                        floor = seq as u64;
                        break;
                    }
                    n += 1;
                    bytes += len as usize;
                    floor = seq as u64 - 1;
                }
            }
            t.execute("DELETE FROM ops WHERE board = ?1 AND seq <= ?2", params![board, floor as i64])?;
            for (client, next) in seqs {
                t.prepare_cached(
                    "INSERT INTO client_seqs (board, client, next_cseq) VALUES (?1, ?2, ?3)
                     ON CONFLICT (board, client) DO UPDATE SET next_cseq = MAX(next_cseq, excluded.next_cseq)",
                )?
                .execute(params![board, client, next as i64])?;
            }
            let kept: i64 = t.query_row("SELECT COALESCE(SUM(length(tx)), 0) FROM ops WHERE board = ?1", [&board], |r| r.get(0))?;
            t.commit()?;
            Ok((floor, kept as usize))
        })
        .await
    }

    /// `Entry` frames for log positions `from..=to`, as many as fit about `max_bytes` (at least
    /// one), for catch-up. Read on the reader connection, from rows already durable.
    pub async fn entry_frames(
        &self,
        board: String,
        from: u64,
        to: u64,
        max_bytes: usize,
    ) -> Result<Vec<String>, StoreError> {
        let reader = self.reader.clone();
        tokio::task::spawn_blocking(move || {
            let c = reader.lock().map_err(|_| StoreError::Join)?;
            let mut stmt = c.prepare_cached("SELECT seq, codec, tx FROM ops WHERE board = ?1 AND seq >= ?2 AND seq <= ?3 ORDER BY seq")?;
            let mut rows = stmt.query(params![board, from as i64, to as i64])?;
            let (mut frames, mut bytes) = (Vec::new(), 0usize);
            let mut expected = from as i64;
            while let Some(row) = rows.next()? {
                let seq: i64 = row.get(0)?;
                if seq != expected && expected == from as i64 {
                    // The range starts below what's kept: compacted since it was queued.
                    return Err(StoreError::Compacted);
                }
                if seq != expected {
                    return Err(StoreError::Corrupt(format!("op log gap at {seq}, expected {expected}")));
                }
                expected += 1;
                let json = codec::decode(Codec::parse(&row.get::<_, String>(1)?)?, &raw(row.get_ref(2)?)?, OP_DECODE_LIMIT)?;
                let json = String::from_utf8(json).map_err(|e| StoreError::Corrupt(e.to_string()))?;
                let frame = entry_frame(seq as u64, &json);
                bytes += frame.len();
                frames.push(frame);
                if bytes >= max_bytes {
                    break;
                }
            }
            if frames.is_empty() {
                return Err(StoreError::Compacted); // nothing from `from` on: compacted past it
            }
            Ok(frames)
        })
        .await
        .map_err(|_| StoreError::Join)?
    }

    /// Replace the owner token: the old one stops working at once. Returns false if `old` isn't
    /// this board's live owner link. Links the old owner minted stay valid.
    pub async fn rotate_owner(
        &self,
        board: String,
        old: String,
        new: String,
        now: i64,
    ) -> Result<bool, StoreError> {
        self.with(move |c| {
            let t = c.transaction()?;
            let n = t.execute(
                "UPDATE links SET revoked_at = ?1 WHERE hash = ?2 AND board = ?3 AND role = 'owner' AND revoked_at IS NULL",
                params![now, old, board],
            )?;
            if n != 1 {
                return Ok(false);
            }
            t.execute(
                "INSERT INTO links (hash, board, role, label, created_at) VALUES (?1, ?2, 'owner', 'owner', ?3)",
                params![new, board, now],
            )?;
            // Keep lineage: the old owner's children now hang off the new owner.
            t.execute("UPDATE links SET minted_by = ?1 WHERE minted_by = ?2", params![new, old])?;
            t.commit()?;
            Ok(true)
        })
        .await
    }

    pub async fn link(&self, hash: String) -> Result<Option<LinkRow>, StoreError> {
        self.with(move |c| {
            let row = c
                .query_row(
                    "SELECT l.hash, l.board, l.role, l.label, l.created_at, l.revoked_at IS NOT NULL, l.minted_by, b.kind
                     FROM links l JOIN boards b ON b.id = l.board WHERE l.hash = ?1",
                    [&hash],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, String>(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get::<_, String>(7)?)),
                )
                .optional()?;
            row.map(|(hash, board, role, label, created_at, revoked, minted_by, kind)| {
                Ok(LinkRow { hash, board, role: parse_role(&role)?, label, created_at, revoked, minted_by, kind: parse_kind(&kind)? })
            })
            .transpose()
        })
        .await
    }

    /// Mint a link on behalf of `parent`, atomically refusing if `parent` is (or just became)
    /// revoked, so a revocation can never miss a link minted concurrently.
    pub async fn add_link(
        &self,
        hash: String,
        board: String,
        role: LinkRole,
        label: String,
        parent: String,
        now: i64,
    ) -> Result<bool, StoreError> {
        self.with(move |c| {
            let n = c.execute(
                "INSERT INTO links (hash, board, role, label, created_at, minted_by)
                 SELECT ?1, ?2, ?3, ?4, ?5, ?6
                 WHERE EXISTS (SELECT 1 FROM links WHERE hash = ?6 AND board = ?2 AND revoked_at IS NULL)",
                params![hash, board, role_str(role), label, now, parent],
            )?;
            Ok(n == 1)
        })
        .await
    }

    /// Links visible to `viewer`: every link for the owner; for anyone else, the links minted
    /// through them (their descendants), not including themselves.
    pub async fn links_visible_to(
        &self,
        board: String,
        viewer: String,
        is_owner: bool,
    ) -> Result<Vec<LinkRow>, StoreError> {
        self.with(move |c| {
            let sql = if is_owner {
                "SELECT hash, board, role, label, created_at, revoked_at IS NOT NULL, minted_by FROM links
                 WHERE board = ?1 AND ?2 = ?2 ORDER BY created_at"
            } else {
                "WITH RECURSIVE sub(hash) AS (
                   SELECT hash FROM links WHERE minted_by = ?2 AND board = ?1
                   UNION SELECT l.hash FROM links l JOIN sub ON l.minted_by = sub.hash
                 )
                 SELECT hash, board, role, label, created_at, revoked_at IS NOT NULL, minted_by FROM links
                 WHERE board = ?1 AND hash IN (SELECT hash FROM sub) ORDER BY created_at"
            };
            // Every link listed is on `board`: they all have its kind.
            let kind: Option<String> = c.query_row("SELECT kind FROM boards WHERE id = ?1", [&board], |r| r.get(0)).optional()?;
            let Some(kind) = kind else { return Ok(Vec::new()) };
            let kind = parse_kind(&kind)?;
            let mut stmt = c.prepare(sql)?;
            let rows = stmt.query_map(params![board, viewer], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get::<_, String>(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?))
            })?;
            let mut out = Vec::new();
            for row in rows {
                let (hash, board, role, label, created_at, revoked, minted_by) = row?;
                out.push(LinkRow { hash, board, role: parse_role(&role)?, label, created_at, revoked, minted_by, kind });
            }
            Ok(out)
        })
        .await
    }

    /// Revoke the link with public id `link_id` and everything minted through it. `actor` must be
    /// the owner, or an ancestor of the target. Returns the hashes revoked (empty if not allowed
    /// or not found).
    pub async fn revoke(
        &self,
        board: String,
        link_id: String,
        actor: String,
        actor_is_owner: bool,
        now: i64,
    ) -> Result<Vec<String>, StoreError> {
        self.with(move |c| {
            let t = c.transaction()?;
            let target: Option<String> = t
                .query_row(
                    "SELECT hash FROM links WHERE board = ?1 AND substr(hash, 1, 16) = ?2 AND role != 'owner'",
                    params![board, link_id],
                    |r| r.get(0),
                )
                .optional()?;
            let Some(target) = target else { return Ok(Vec::new()) };
            if !actor_is_owner {
                // The actor must be a strict ancestor of the target.
                let allowed: bool = t.query_row(
                    "WITH RECURSIVE up(hash, parent) AS (
                       SELECT hash, minted_by FROM links WHERE hash = ?1
                       UNION SELECT l.hash, l.minted_by FROM links l JOIN up ON l.hash = up.parent
                     )
                     SELECT EXISTS (SELECT 1 FROM up WHERE parent = ?2)",
                    params![target, actor],
                    |r| r.get(0),
                )?;
                if !allowed {
                    return Ok(Vec::new());
                }
            }
            let mut stmt = t.prepare(
                "WITH RECURSIVE sub(hash) AS (
                   SELECT ?1
                   UNION SELECT l.hash FROM links l JOIN sub ON l.minted_by = sub.hash
                 )
                 SELECT hash FROM sub",
            )?;
            let hashes: Vec<String> = stmt.query_map([&target], |r| r.get(0))?.collect::<Result<_, _>>()?;
            drop(stmt);
            for h in &hashes {
                t.execute("UPDATE links SET revoked_at = ?1 WHERE hash = ?2 AND revoked_at IS NULL", params![now, h])?;
            }
            t.commit()?;
            Ok(hashes)
        })
        .await
    }

    /// Delete a board or a session cleanly in a single transaction under `PRAGMA foreign_keys = ON`
    /// (`TD-54`, sessions spec §3.7).
    ///
    /// - Deleting a **board** removes every `session_grants` row pointing at it, its ops,
    ///   rejections, clients, client_seqs, links (including grant links), and the `boards` row.
    /// - Deleting a **session** revokes every grant's `links` row on its target board (cascading
    ///   if needed) before deleting `session_grants` and the session's own tables.
    ///
    /// Returns the deleted/revoked link hashes so callers can close live connections in open rooms.
    #[allow(
        dead_code,
        reason = "TD-54 deletion primitive ready for §9a expiry / owner delete"
    )]
    pub async fn delete_board(&self, board: String, now: i64) -> Result<DeletedBoard, StoreError> {
        self.with(move |c| {
            let t = c.transaction()?;
            let kind: Option<String> = t
                .query_row("SELECT kind FROM boards WHERE id = ?1", [&board], |r| {
                    r.get(0)
                })
                .optional()?;
            let Some(kind) = kind else {
                return Ok(DeletedBoard::default());
            };
            let kind = parse_kind(&kind)?;
            let own_links: Vec<String> = {
                let mut stmt = t.prepare("SELECT hash FROM links WHERE board = ?1")?;
                stmt.query_map([&board], |r| r.get(0))?
                    .collect::<Result<_, _>>()?
            };
            let mut revoked_grants = Vec::new();
            match kind {
                RoomKind::Board => {
                    {
                        let mut stmt = t.prepare(
                            "SELECT session, link_hash FROM session_grants WHERE board = ?1",
                        )?;
                        for row in stmt.query_map([&board], |r| Ok((r.get(0)?, r.get(1)?)))? {
                            revoked_grants.push(row?);
                        }
                    }
                    t.execute("DELETE FROM session_grants WHERE board = ?1", [&board])?;
                    t.execute("DELETE FROM session_grants WHERE session = ?1", [&board])?;
                }
                RoomKind::Session => {
                    let grants: Vec<(String, String)> = {
                        let mut stmt = t.prepare(
                            "SELECT board, link_hash FROM session_grants WHERE session = ?1",
                        )?;
                        stmt.query_map([&board], |r| Ok((r.get(0)?, r.get(1)?)))?
                            .collect::<Result<_, _>>()?
                    };
                    for (target_board, link_hash) in grants {
                        let hashes: Vec<String> = {
                            let mut stmt = t.prepare(
                                "WITH RECURSIVE sub(hash) AS (
                                   SELECT ?1
                                   UNION SELECT l.hash FROM links l JOIN sub ON l.minted_by = sub.hash
                                 )
                                 SELECT hash FROM sub",
                            )?;
                            stmt.query_map([&link_hash], |r| r.get(0))?
                                .collect::<Result<_, _>>()?
                        };
                        for h in hashes {
                            t.execute(
                                "UPDATE links SET revoked_at = ?1 WHERE hash = ?2 AND revoked_at IS NULL",
                                params![now, h],
                            )?;
                            revoked_grants.push((target_board.clone(), h));
                        }
                    }
                    t.execute("DELETE FROM session_grants WHERE session = ?1", [&board])?;
                    t.execute("DELETE FROM session_grants WHERE board = ?1", [&board])?;
                }
            }
            t.execute("DELETE FROM ops WHERE board = ?1", [&board])?;
            t.execute("DELETE FROM rejections WHERE board = ?1", [&board])?;
            t.execute("DELETE FROM clients WHERE board = ?1", [&board])?;
            t.execute("DELETE FROM client_seqs WHERE board = ?1", [&board])?;
            // Break self-referencing `minted_by` foreign keys on this board before deleting links.
            t.execute("UPDATE links SET minted_by = NULL WHERE board = ?1", [&board])?;
            t.execute("DELETE FROM links WHERE board = ?1", [&board])?;
            t.execute("DELETE FROM boards WHERE id = ?1", [&board])?;
            t.commit()?;
            Ok(DeletedBoard {
                deleted: true,
                kind: Some(kind),
                own_links,
                revoked_grants,
            })
        })
        .await
    }

    /// Session ids that currently hold at least one row in `session_grants`.
    pub async fn sessions_with_grants(&self) -> Result<Vec<String>, StoreError> {
        self.read(|c| {
            let mut stmt = c.prepare("SELECT DISTINCT session FROM session_grants")?;
            let rows = stmt
                .query_map([], |r| r.get(0))?
                .collect::<Result<_, _>>()?;
            Ok(rows)
        })
        .await
    }

    /// Housekeeping pass over `session_grants` given each session's live `(board, grant_id)` tabs
    /// (sessions spec §3.7, TD-55, TD-62).
    ///
    /// - Grants referenced by a live `Tab` have `unreferenced_since` cleared (`NULL`).
    /// - Grants not referenced by any live `Tab` (removed tab or TD-62 orphan) get
    ///   `unreferenced_since = now` on first sighting; once `now - unreferenced_since >= grace_s`,
    ///   the `session_grants` row is deleted and its `links` row is deleted (or revoked if any
    ///   child link exists) in the same transaction.
    ///
    /// Returns `(board, link_hash)` for every swept grant so callers can send `Revoke` to open
    /// board rooms.
    pub async fn sweep_session_grants_with(
        &self,
        live_by_session: HashMap<String, HashSet<(String, String)>>,
        now: i64,
        grace_s: i64,
    ) -> Result<Vec<(String, String)>, StoreError> {
        if live_by_session.is_empty() {
            return Ok(Vec::new());
        }
        self.with(move |c| {
            let t = c.transaction()?;
            let mut swept = Vec::new();
            for (session, live) in &live_by_session {
                let rows: Vec<(String, String, String, Option<i64>)> = {
                    let mut stmt = t.prepare(
                        "SELECT grant_id, board, link_hash, unreferenced_since
                         FROM session_grants WHERE session = ?1",
                    )?;
                    stmt.query_map([session], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
                        .collect::<Result<_, _>>()?
                };
                for (grant_id, board, link_hash, unref) in rows {
                    if live.contains(&(board.clone(), grant_id.clone())) {
                        if unref.is_some() {
                            t.execute(
                                "UPDATE session_grants SET unreferenced_since = NULL
                                 WHERE session = ?1 AND grant_id = ?2",
                                params![session, grant_id],
                            )?;
                        }
                        continue;
                    }
                    match unref {
                        Some(since) if now.saturating_sub(since) >= grace_s => {
                            t.execute(
                                "DELETE FROM session_grants WHERE session = ?1 AND grant_id = ?2",
                                params![session, grant_id],
                            )?;
                            // Grants can never mint child links (spec §3.5), so deleting the
                            // links row drops stale "Session: …" rows from the board's Share list;
                            // fall back to revoking if any child or other grant references it.
                            let referenced: bool = t.query_row(
                                "SELECT EXISTS (SELECT 1 FROM links WHERE minted_by = ?1)
                                     OR EXISTS (SELECT 1 FROM session_grants WHERE link_hash = ?1)",
                                [&link_hash],
                                |r| r.get(0),
                            )?;
                            if referenced {
                                t.execute(
                                    "UPDATE links SET revoked_at = ?1 WHERE hash = ?2 AND revoked_at IS NULL",
                                    params![now, link_hash],
                                )?;
                            } else {
                                t.execute("DELETE FROM links WHERE hash = ?1", [&link_hash])?;
                            }
                            swept.push((board, link_hash));
                        }
                        Some(_) => {}
                        None => {
                            t.execute(
                                "UPDATE session_grants SET unreferenced_since = ?3
                                 WHERE session = ?1 AND grant_id = ?2",
                                params![session, grant_id, now],
                            )?;
                        }
                    }
                }
            }
            t.commit()?;
            Ok(swept)
        })
        .await
    }

    /// Standalone housekeeping sweep that loads each session's stored document read-only (for
    /// tests or offline runs; the live server uses `sessions::sweep_grants` so open session rooms
    /// are queried in memory without reloading them).
    #[allow(dead_code, reason = "standalone sweep helper used by store tests")]
    pub async fn sweep_session_grants(
        &self,
        now: i64,
        grace_s: i64,
        quota: Quota,
    ) -> Result<Vec<(String, String)>, StoreError> {
        let sessions = self.sessions_with_grants().await?;
        let caps = LoadCaps {
            ops: quota.max_log_ops,
            bytes: quota.max_log_bytes,
            clients: quota.max_clients,
            rejections: quota.max_rejections,
        };
        let mut live_by_session = HashMap::new();
        for session in sessions {
            if let Ok(Some(loaded)) = self.load_board(session.clone(), caps, quota).await {
                let live = loaded
                    .authority
                    .doc()
                    .iter_live()
                    .filter_map(|(_, r)| match r {
                        mapcro_schema::Record::Tab(t) => {
                            Some((t.board.0.clone(), t.grant.0.clone()))
                        }
                        _ => None,
                    })
                    .collect();
                live_by_session.insert(session, live);
            }
        }
        self.sweep_session_grants_with(live_by_session, now, grace_s)
            .await
    }
}

/// `add_grant`'s body, in the caller's transaction.
fn write_grant(t: &rusqlite::Transaction<'_>, g: &NewGrant) -> Result<GrantWrite, StoreError> {
    let live = |hash: &str, room: &str, kind: RoomKind| -> rusqlite::Result<bool> {
        t.query_row(
            "SELECT EXISTS (SELECT 1 FROM links l JOIN boards b ON b.id = l.board
                            WHERE l.hash = ?1 AND l.board = ?2 AND b.kind = ?3 AND l.revoked_at IS NULL)",
            params![hash, room, kind_str(kind)],
            |r| r.get(0),
        )
    };
    if !live(&g.minted_by, &g.board, RoomKind::Board)?
        || !live(&g.added_by, &g.session, RoomKind::Session)?
    {
        return Ok(GrantWrite::Refused);
    }
    let held: i64 = t.query_row(
        "SELECT COUNT(*) FROM session_grants s JOIN links l ON l.hash = s.link_hash WHERE s.session = ?1 AND l.revoked_at IS NULL",
        [&g.session],
        |r| r.get(0),
    )?;
    // The same board through the same link at the same role is the grant already made, so
    // adding again writes nothing (security review of phase 1, finding 2).
    let existing: Option<String> = t
        .query_row(
            "SELECT s.grant_id FROM session_grants s JOIN links l ON l.hash = s.link_hash
             WHERE s.session = ?1 AND s.board = ?2 AND l.minted_by = ?3 AND l.role = ?4 AND l.revoked_at IS NULL
             ORDER BY s.created_at LIMIT 1",
            params![g.session, g.board, g.minted_by, role_str(g.role)],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(id) = existing {
        // Re-adding a board through an existing live grant refreshes its housekeeping marker.
        t.execute(
            "UPDATE session_grants SET unreferenced_since = NULL
             WHERE session = ?1 AND grant_id = ?2 AND unreferenced_since IS NOT NULL",
            params![g.session, id],
        )?;
        return Ok(GrantWrite::Existing(id));
    }
    if held as u64 >= g.max_live {
        return Ok(GrantWrite::Full);
    }
    // Any link, a view link too, may add its board to a session: each grant is a row on the
    // board, so each holder is allowed a bounded number. The count is per top-level ancestor
    // link, the one the owner minted: a view-link holder filling its own allowance never uses
    // up the owner's, and an editor cannot dodge its allowance by minting a child link and
    // adding through that. The walk maps every link to its ancestor, or to the owner link
    // itself for links the owner minted.
    let minted: i64 = t.query_row(
        "WITH RECURSIVE walk(hash, top) AS (
           SELECT hash, hash FROM links WHERE board = ?1 AND role = 'owner' AND revoked_at IS NULL
           UNION ALL
           SELECT l.hash,
                  CASE WHEN w.hash IN (SELECT hash FROM links WHERE board = ?1 AND role = 'owner' AND revoked_at IS NULL)
                       THEN l.hash ELSE w.top END
           FROM links l JOIN walk w ON l.minted_by = w.hash
           WHERE l.board = ?1
         )
         SELECT COUNT(*) FROM session_grants s
         JOIN links l ON l.hash = s.link_hash
         JOIN walk w ON w.hash = l.minted_by
         WHERE s.board = ?1 AND l.revoked_at IS NULL
           AND w.top = (SELECT top FROM walk WHERE hash = ?2)",
        params![g.board, g.minted_by],
        |r| r.get(0),
    )?;
    if minted as u64 >= g.max_per_board {
        return Ok(GrantWrite::BoardFull);
    }
    t.execute(
        "INSERT INTO links (hash, board, role, label, created_at, minted_by) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![g.link_hash, g.board, role_str(g.role), g.label, g.now, g.minted_by],
    )?;
    t.execute(
        "INSERT INTO session_grants (session, grant_id, board, link_hash, added_by, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![g.session, g.grant_id, g.board, g.link_hash, g.added_by, g.now],
    )?;
    Ok(GrantWrite::Written)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_v1_database_migrates_to_current() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("db.sqlite");
        {
            // The v1 schema exactly as it shipped.
            let c = Connection::open(&path).expect("open");
            c.execute_batch(
                "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                 INSERT INTO meta VALUES ('schema_version', '1');
                 CREATE TABLE boards (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, base_doc TEXT NOT NULL, base_seq INTEGER NOT NULL);
                 CREATE TABLE links (hash TEXT PRIMARY KEY, board TEXT NOT NULL REFERENCES boards(id), role TEXT NOT NULL,
                                     label TEXT NOT NULL, created_at INTEGER NOT NULL, revoked_at INTEGER);
                 INSERT INTO boards VALUES ('b', 0, '[]', 0);
                 INSERT INTO links VALUES ('h', 'b', 'owner', 'owner', 0, NULL);",
            )
            .expect("v1 schema");
        }
        let _store = Store::open(&path).expect("migrates");
        let c = Connection::open(&path).expect("reopen");
        let v: String = c
            .query_row(
                "SELECT value FROM meta WHERE key = 'schema_version'",
                [],
                |r| r.get(0),
            )
            .expect("version");
        assert_eq!(v, SCHEMA_VERSION.to_string());
        let parent: Option<String> = c
            .query_row("SELECT minted_by FROM links WHERE hash = 'h'", [], |r| {
                r.get(0)
            })
            .expect("column");
        assert_eq!(parent, None);
        // Opening again is a no-op.
        Store::open(&path).expect("idempotent");
    }

    #[test]
    fn ready_frames_match_what_serde_writes() {
        use mapcro_engine::wire::{Base, WireOut};
        let mut n = 0;
        let doc = mapcro_schema::genesis(
            || {
                n += 1;
                mapcro_schema::RecordId(n)
            },
            "t",
        );
        let json = serde_json::to_string(&doc).expect("json");
        let serde = serde_json::to_string(&WireOut::Ready {
            role: LinkRole::Edit,
            base: Some(Base { doc, seq: 0 }),
            peer: 9,
            head: Some(4),
            kind: Some(RoomKind::Session),
        })
        .expect("json");
        assert_eq!(
            ready_frame(LinkRole::Edit, &json, 0, 9, 4, RoomKind::Session),
            serde
        );
    }

    #[test]
    fn entry_frames_match_what_serde_writes() {
        use mapcro_engine::ServerMsg;
        use mapcro_engine::wire::WireOut;
        let tx: Tx = serde_json::from_str(
            r#"{"client":"0000000000000000000000000000000a","cseq":3,"kind":{"Undo":{"of":2}},"ops":[{"Delete":{"id":"00000000000000000000000000000001"}}]}"#,
        )
        .expect("tx");
        let json = serde_json::to_string(&tx).expect("json");
        let serde = serde_json::to_string(&WireOut::Msg {
            msg: ServerMsg::Entry { seq: 42, tx },
        })
        .expect("json");
        assert_eq!(entry_frame(42, &json), serde);
    }

    #[test]
    fn rebase_frames_match_what_serde_writes() {
        use mapcro_engine::ServerMsg;
        use mapcro_engine::wire::WireOut;
        let mut n = 0;
        let doc = mapcro_schema::genesis(
            || {
                n += 1;
                mapcro_schema::RecordId(n)
            },
            "Rebase",
        );
        let json = serde_json::to_string(&doc).expect("json");
        let serde = serde_json::to_string(&WireOut::Msg {
            msg: ServerMsg::Rebase {
                doc,
                seq: 123,
                decided_below: 7,
            },
        })
        .expect("json");
        assert_eq!(rebase_frame(&json, 123, 7), serde);
    }

    #[test]
    fn a_database_from_the_future_is_refused() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("db.sqlite");
        Store::open(&path).expect("create");
        Connection::open(&path)
            .expect("open")
            .execute_batch("UPDATE meta SET value = '99' WHERE key = 'schema_version'; DELETE FROM meta WHERE key = 'compat_floor';")
            .expect("a newer database from before the floor existed");
        assert!(
            matches!(Store::open(&path), Err(StoreError::Corrupt(_))),
            "no floor: refused"
        );
    }

    fn meta(path: &Path, key: &str) -> Option<String> {
        Connection::open(path)
            .expect("open")
            .query_row("SELECT value FROM meta WHERE key = ?1", [key], |r| r.get(0))
            .optional()
            .expect("meta")
    }

    /// The writer's database (v9: rows `Live`, review F3): the v8 reader opens it and leaves it
    /// as it is, so the reader is the rollback target; a server from before the reader, which
    /// would drop the registry's values without a word, is refused.
    #[test]
    fn only_the_reader_opens_the_writers_database() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("db.sqlite");
        Store::open_at(&path, 9).expect("create at v9");
        assert_eq!(
            (
                meta(&path, "schema_version").as_deref(),
                meta(&path, "compat_floor").as_deref()
            ),
            (Some("9"), Some("8"))
        );
        let c = Connection::open(&path).expect("open");
        reconcile(&c, 8).expect("the v8 reader opens a v9 database");
        for older in [5, 6, 7] {
            assert!(
                matches!(reconcile(&c, older), Err(StoreError::Corrupt(_))),
                "v{older} is from before the reader"
            );
        }
        drop(c);
        assert_eq!(
            (
                meta(&path, "schema_version").as_deref(),
                meta(&path, "compat_floor").as_deref()
            ),
            (Some("9"), Some("8")),
            "left as it was"
        );
        // A v8 database in use migrates to it: the floor goes from 5 to 8.
        let old = dir.path().join("old.sqlite");
        Store::open_at(&old, 8).expect("create at v8");
        assert_eq!(meta(&old, "compat_floor").as_deref(), Some("5"));
        Store::open_at(&old, 9).expect("migrates");
        assert_eq!(
            (
                meta(&old, "schema_version").as_deref(),
                meta(&old, "compat_floor").as_deref()
            ),
            (Some("9"), Some("8"))
        );
    }

    /// The second writer's database (v10: `kills`, `deaths`, `assists` and `max_health` are
    /// `Live`, and an undo that no longer fits is admitted and logged). The v9 server reads
    /// both, so it is the rollback target; the v8 reader refuses that undo on replay, so it and
    /// everything older is refused.
    #[test]
    fn only_the_v9_server_opens_the_v10_database() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("db.sqlite");
        Store::open_at(&path, 10).expect("create at v10");
        assert_eq!(
            (
                meta(&path, "schema_version").as_deref(),
                meta(&path, "compat_floor").as_deref()
            ),
            (Some("10"), Some("9"))
        );
        let c = Connection::open(&path).expect("open");
        reconcile(&c, 9).expect("the v9 server opens a v10 database");
        for older in [5, 6, 7, 8] {
            assert!(
                matches!(reconcile(&c, older), Err(StoreError::Corrupt(_))),
                "v{older} can't read what v10 stores"
            );
        }
        drop(c);
        assert_eq!(
            (
                meta(&path, "schema_version").as_deref(),
                meta(&path, "compat_floor").as_deref()
            ),
            (Some("10"), Some("9")),
            "left as it was"
        );
        // A v9 database in use migrates to it: the floor goes from 8 to 9.
        let old = dir.path().join("old.sqlite");
        Store::open_at(&old, 9).expect("create at v9");
        assert_eq!(meta(&old, "compat_floor").as_deref(), Some("8"));
        Store::open_at(&old, 10).expect("migrates");
        assert_eq!(
            (
                meta(&old, "schema_version").as_deref(),
                meta(&old, "compat_floor").as_deref()
            ),
            (Some("10"), Some("9"))
        );
    }

    /// The reader of feedback #56, #59 and #60 (v11): it reads a scene name up to 48 characters,
    /// a comment's side and a stroke's colour as a field, and admits none of them, so its
    /// database holds nothing the v10 and v9 servers can't load: they stay rollback targets.
    #[test]
    fn the_v9_and_v10_servers_open_the_v11_database() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("db.sqlite");
        Store::open_at(&path, 11).expect("create at v11");
        assert_eq!(
            (
                meta(&path, "schema_version").as_deref(),
                meta(&path, "compat_floor").as_deref()
            ),
            (Some("11"), Some("9"))
        );
        let c = Connection::open(&path).expect("open");
        for older in [9, 10] {
            reconcile(&c, older)
                .unwrap_or_else(|e| panic!("the v{older} server opens a v11 database: {e}"));
        }
        assert!(
            matches!(reconcile(&c, 8), Err(StoreError::Corrupt(_))),
            "v8 can't read what v10 stored"
        );
        drop(c);
        assert_eq!(
            (
                meta(&path, "schema_version").as_deref(),
                meta(&path, "compat_floor").as_deref()
            ),
            (Some("11"), Some("9")),
            "left as it was"
        );
        // A v10 database in use migrates to it, and its floor stays.
        let old = dir.path().join("old.sqlite");
        Store::open_at(&old, 10).expect("create at v10");
        Store::open_at(&old, 11).expect("migrates");
        assert_eq!(
            (
                meta(&old, "schema_version").as_deref(),
                meta(&old, "compat_floor").as_deref()
            ),
            (Some("11"), Some("9"))
        );
    }

    /// The reader of the map-state row `has_heroes` (v12): it read the row and admitted it from
    /// nobody, so a v12 database holds nothing the v11, v10 and v9 servers can't load: they were
    /// its rollback targets. (The row is `Live` from its writer, `HEROES_WRITER`, below; the
    /// feedback writer, v13, between them has floor 11.)
    ///
    /// The older servers here are this build's `reconcile` told an older version: what they make
    /// of the floor, not of the boards. The proof that the reader loads what this build stores
    /// is `just reader-check`, which loads the simulation's stored boards on the deployed
    /// reader's own code (`reader` in the justfile).
    #[test]
    fn the_v9_to_v11_servers_open_the_v12_database() {
        assert_eq!(step(11), Step::Additive);
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("db.sqlite");
        Store::open_at(&path, 12).expect("create at v12");
        assert_eq!(
            (
                meta(&path, "schema_version").as_deref(),
                meta(&path, "compat_floor").as_deref()
            ),
            (Some("12"), Some("9"))
        );
        let c = Connection::open(&path).expect("open");
        for older in [9, 10, 11] {
            reconcile(&c, older)
                .unwrap_or_else(|e| panic!("the v{older} server opens a v12 database: {e}"));
        }
        assert!(
            matches!(reconcile(&c, 8), Err(StoreError::Corrupt(_))),
            "v8 can't read what v10 stored"
        );
        drop(c);
        assert_eq!(
            (
                meta(&path, "schema_version").as_deref(),
                meta(&path, "compat_floor").as_deref()
            ),
            (Some("12"), Some("9")),
            "left as it was"
        );
        // A v11 database in use migrates to it, and its floor stays.
        let old = dir.path().join("old.sqlite");
        Store::open_at(&old, 11).expect("create at v11");
        Store::open_at(&old, 12).expect("migrates");
        assert_eq!(
            (
                meta(&old, "schema_version").as_deref(),
                meta(&old, "compat_floor").as_deref()
            ),
            (Some("12"), Some("9"))
        );
    }

    /// `has_heroes` is written only from its writer's version: while this build's newest step is
    /// older, a server that can't parse it (v11) may be rolled back to.
    #[test]
    fn has_heroes_is_live_only_from_its_writers_version() {
        use mapcro_schema::{Admit, RowId, Status};
        const {
            assert!(
                SCHEMA_VERSION >= HEROES_WRITER,
                "the row is live: its writer's step must be in this build"
            )
        };
        let row = RowId::of("has_heroes").expect("the row");
        assert_eq!(row.row().status, Status::Live);
        assert_eq!((Admit::DEPLOYED.row)(row), Status::Live);
        const { assert!(HEROES_READER < HEROES_WRITER && SIDES_WRITER < HEROES_WRITER) };
    }

    /// The writer's database (`has_heroes` `Live`): the v12 reader and the v13 server (the
    /// sides writer) open it and leave it as it is, so they are the rollback targets; the v11
    /// server, which can't parse the row's key on a cold load, is refused, and everything older.
    #[test]
    fn only_the_v12_reader_and_the_v13_server_open_the_heroes_writers_database() {
        let (v, floor) = (HEROES_WRITER.to_string(), HEROES_READER.to_string());
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("db.sqlite");
        Store::open_at(&path, HEROES_WRITER).expect("create at the writer's version");
        assert_eq!(
            (meta(&path, "schema_version"), meta(&path, "compat_floor")),
            (Some(v.clone()), Some(floor.clone()))
        );
        let c = Connection::open(&path).expect("open");
        for reader in HEROES_READER..HEROES_WRITER {
            reconcile(&c, reader).unwrap_or_else(|e| panic!("the v{reader} server (the v12 reader, or one after it) opens the writer's database: {e}"));
        }
        assert_eq!(
            (HEROES_READER..HEROES_WRITER).collect::<Vec<_>>(),
            [12, 13],
            "the v12 build (18b41c6) and the v13 build (8efbfac)"
        );
        for older in 5..HEROES_READER {
            assert!(
                matches!(reconcile(&c, older), Err(StoreError::Corrupt(_))),
                "v{older} is from before the reader"
            );
        }
        drop(c);
        assert_eq!(
            (meta(&path, "schema_version"), meta(&path, "compat_floor")),
            (Some(v.clone()), Some(floor.clone())),
            "left as it was"
        );
        // The deployed v13 database migrates to it: the floor goes from 11 to 12.
        let old = dir.path().join("old.sqlite");
        Store::open_at(&old, HEROES_WRITER - 1).expect("create at v13");
        assert_eq!(meta(&old, "compat_floor").as_deref(), Some("11"));
        Store::open_at(&old, HEROES_WRITER).expect("migrates");
        assert_eq!(
            (meta(&old, "schema_version"), meta(&old, "compat_floor")),
            (Some(v), Some(floor))
        );
    }

    /// The three are written only from their writer's version: while this build's newest step
    /// is older, a server that can't load them may be rolled back to.
    #[test]
    fn the_gated_fields_are_live_only_from_their_writers_version() {
        use mapcro_schema::{Admit, CALLOUT_SIDE, LONG_SCENE_NAME, STROKE_COLOR, Status};
        const {
            assert!(
                SCHEMA_VERSION >= SIDES_WRITER,
                "the three are live: their writer's step must be in this build"
            )
        };
        assert_eq!(
            (LONG_SCENE_NAME, CALLOUT_SIDE, STROKE_COLOR),
            (Status::Live, Status::Live, Status::Live)
        );
        let d = Admit::DEPLOYED;
        assert_eq!(
            (d.long_scene_name, d.callout_side, d.stroke_color),
            (Status::Live, Status::Live, Status::Live)
        );
        const { assert!(SIDES_READER < SIDES_WRITER) };
    }

    /// The writer's database (feedback #56, #59, #60 `Live`): the v11 reader opens it and leaves
    /// it as it is, so it is the rollback target (with the v12 reader of `has_heroes` after it); the v10 server, which refuses a long scene
    /// name and can't parse a side or a stroke's colour on a cold load, is refused, and
    /// everything older.
    #[test]
    fn only_the_v11_reader_opens_the_sides_writers_database() {
        let (v, floor) = (SIDES_WRITER.to_string(), SIDES_READER.to_string());
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("db.sqlite");
        Store::open_at(&path, SIDES_WRITER).expect("create at the writer's version");
        assert_eq!(
            (meta(&path, "schema_version"), meta(&path, "compat_floor")),
            (Some(v.clone()), Some(floor.clone()))
        );
        let c = Connection::open(&path).expect("open");
        for reader in SIDES_READER..SIDES_WRITER {
            reconcile(&c, reader).unwrap_or_else(|e| panic!("the v{reader} server (the v11 reader, or one after it) opens the writer's database: {e}"));
        }
        for older in 5..SIDES_READER {
            assert!(
                matches!(reconcile(&c, older), Err(StoreError::Corrupt(_))),
                "v{older} is from before the reader"
            );
        }
        drop(c);
        assert_eq!(
            (meta(&path, "schema_version"), meta(&path, "compat_floor")),
            (Some(v.clone()), Some(floor.clone())),
            "left as it was"
        );
        // A v11 database in use migrates to it: the floor goes from 9 to 11.
        let old = dir.path().join("old.sqlite");
        Store::open_at(&old, SIDES_READER).expect("create at v11");
        assert_eq!(meta(&old, "compat_floor").as_deref(), Some("9"));
        Store::open_at(&old, SIDES_WRITER).expect("migrates");
        assert_eq!(
            (meta(&old, "schema_version"), meta(&old, "compat_floor")),
            (Some(v), Some(floor))
        );
    }

    /// `migrate` knows no step past this build's: asked for one, it refuses, and leaves the
    /// database at this build's version.
    #[test]
    fn there_is_no_migration_past_this_builds_version() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("db.sqlite");
        Store::open(&path).expect("create");
        assert!(matches!(
            Store::open_at(&path, SCHEMA_VERSION + 1),
            Err(StoreError::Corrupt(_))
        ));
        assert_eq!(
            meta(&path, "schema_version"),
            Some(SCHEMA_VERSION.to_string())
        );
    }

    /// The writer's floor is its reader's version, not the one before it: a reader step from
    /// another branch (additive) between the two leaves it at 11, so the v11 build is still a
    /// rollback target.
    #[test]
    fn a_reader_step_between_the_sides_reader_and_writer_leaves_the_floor_at_11() {
        assert_eq!(
            step(SIDES_WRITER - 1),
            Step::NeedsReader {
                reader: SIDES_READER
            }
        );
        assert_eq!(compat_floor(SIDES_WRITER), SIDES_READER);
        // What `compat_floor` does with the steps as they would be if the writer moved up one,
        // an additive reader taking its number.
        let shifted = |from: i64| match from {
            f if f == SIDES_WRITER - 1 => Step::Additive,
            f if f == SIDES_WRITER => Step::NeedsReader {
                reader: SIDES_READER,
            },
            f => step(f),
        };
        let floor = |version: i64| floor_of(version, shifted);
        assert_eq!(
            floor(SIDES_WRITER),
            compat_floor(SIDES_WRITER - 1),
            "the reader step between keeps the floor"
        );
        assert_eq!(
            floor(SIDES_WRITER + 1),
            SIDES_READER,
            "the writer after it: still the v11 reader"
        );
    }

    /// The same for `has_heroes`: its writer's floor is the v12 reader whatever sits between
    /// them (the sides writer, v13, does), and a step from another branch taking its number
    /// leaves the floor at 12.
    #[test]
    fn a_step_between_the_heroes_reader_and_writer_leaves_the_floor_at_12() {
        assert_eq!(
            step(HEROES_WRITER - 1),
            Step::NeedsReader {
                reader: HEROES_READER
            }
        );
        assert_eq!(compat_floor(HEROES_WRITER), HEROES_READER);
        assert_eq!(
            compat_floor(HEROES_WRITER - 1),
            SIDES_READER,
            "the step between had floor 11, below the reader's"
        );
        let shifted = |from: i64| match from {
            f if f == HEROES_WRITER - 1 => Step::Additive,
            f if f == HEROES_WRITER => Step::NeedsReader {
                reader: HEROES_READER,
            },
            f => step(f),
        };
        let floor = |version: i64| floor_of(version, shifted);
        assert_eq!(
            floor(HEROES_WRITER),
            compat_floor(HEROES_WRITER - 1),
            "an additive step between keeps the floor"
        );
        assert_eq!(
            floor(HEROES_WRITER + 1),
            HEROES_READER,
            "the writer after it: still the v12 reader"
        );
    }

    #[test]
    fn v5_to_v7_servers_open_a_v8_database_without_touching_it() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("db.sqlite");
        Store::open_at(&path, 8).expect("create at v8");
        // What an older server's open does with it: v6, v7 and v8 only added, so they may.
        for older in [5, 6, 7] {
            let c = Connection::open(&path).expect("open");
            reconcile(&c, older).expect("an older server opens a v8 database");
            drop(c);
            assert_eq!(
                meta(&path, "schema_version").as_deref(),
                Some("8"),
                "not migrated backwards"
            );
            assert_eq!(meta(&path, "compat_floor").as_deref(), Some("5"));
        }
        // And a v4 server, below the floor, may not.
        let c = Connection::open(&path).expect("open");
        assert!(matches!(reconcile(&c, 4), Err(StoreError::Corrupt(_))));
    }

    #[test]
    fn a_database_whose_floor_is_above_this_server_is_refused() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("db.sqlite");
        Store::open(&path).expect("create");
        Connection::open(&path)
            .expect("open")
            .execute(
                "UPDATE meta SET value = ?1 WHERE key = 'schema_version'",
                [(SCHEMA_VERSION + 2).to_string()],
            )
            .expect("a database two versions on");
        Connection::open(&path)
            .expect("open")
            .execute(
                "UPDATE meta SET value = ?1 WHERE key = 'compat_floor'",
                [(SCHEMA_VERSION + 1).to_string()],
            )
            .expect("that the migration before it broke for older servers");
        assert!(matches!(Store::open(&path), Err(StoreError::Corrupt(_))));
        assert_eq!(
            meta(&path, "schema_version"),
            Some((SCHEMA_VERSION + 2).to_string()),
            "left as it was"
        );
        // The same database with a floor this server meets opens.
        Connection::open(&path)
            .expect("open")
            .execute(
                "UPDATE meta SET value = ?1 WHERE key = 'compat_floor'",
                [SCHEMA_VERSION.to_string()],
            )
            .expect("floor");
        Store::open(&path).expect("floor at this server's version: opens");
        assert_eq!(
            meta(&path, "schema_version"),
            Some((SCHEMA_VERSION + 2).to_string()),
            "still not migrated backwards"
        );
        // And a server a version older is below that floor.
        let c = Connection::open(&path).expect("open");
        assert!(matches!(
            reconcile(&c, SCHEMA_VERSION - 1),
            Err(StoreError::Corrupt(_))
        ));
    }

    #[test]
    fn the_floor_persists_across_migrations() {
        assert_eq!(
            (1..=8).map(compat_floor).collect::<Vec<_>>(),
            [1, 2, 3, 4, 5, 5, 5, 5],
            "v6, v7 and v8 are additive; earlier steps are not"
        );
        // The writer's step (review F3): not additive, and not "only this version" either. The
        // floor is the reader's version, so the reader is still a rollback target and nothing
        // older is.
        assert_eq!(step(8), Step::NeedsReader { reader: 8 });
        assert_eq!(
            compat_floor(9),
            8,
            "v9 opens on the v8 reader, and on nothing older"
        );
        // The second writer's step, the same way: the floor is the v9 server, which reads the
        // four rows and the unfit undo that v10 stores.
        assert_eq!(step(9), Step::NeedsReader { reader: 9 });
        assert_eq!(
            compat_floor(10),
            9,
            "v10 opens on the v9 server, and on nothing older"
        );
        // The reader of feedback #56, #59 and #60 stores nothing new: additive.
        assert_eq!(step(10), Step::Additive);
        assert_eq!(
            compat_floor(11),
            9,
            "v11 still opens on the v9 and v10 servers"
        );
        // Nor does the reader of `has_heroes`.
        assert_eq!(step(11), Step::Additive);
        assert_eq!(
            compat_floor(12),
            9,
            "v12 still opens on the v9, v10 and v11 servers"
        );
        // The writer of feedback #56, #59 and #60, after it: the floor is the v11 reader.
        assert_eq!(step(12), Step::NeedsReader { reader: 11 });
        assert_eq!(
            compat_floor(SIDES_WRITER),
            11,
            "the writer's database opens on the v11 reader and the v12 one, and on nothing older"
        );
        // The writer of `has_heroes`, after it: the floor is the v12 reader.
        assert_eq!(step(13), Step::NeedsReader { reader: 12 });
        assert_eq!(
            compat_floor(HEROES_WRITER),
            12,
            "v14 opens on the v12 reader and the v13 server, and on nothing older"
        );
        assert_eq!(HEROES_WRITER, 14);
        // The reader of map-state phase 5 (v15): additive, floor stays 12.
        assert_eq!(step(14), Step::Additive);
        assert_eq!(
            compat_floor(PHASE5_READER),
            12,
            "v15 opens on v12, v13 and v14 servers, and on nothing older"
        );
        assert_eq!(PHASE5_READER, 15);
        // The writer of map-state phase 5 Group A (v16): floor moves to v15 (`PHASE5_READER`).
        assert_eq!(
            step(15),
            Step::NeedsReader {
                reader: PHASE5_READER
            }
        );
        assert_eq!(
            compat_floor(PHASE5_WRITER_A),
            15,
            "v16 opens on the v15 reader, and on nothing older"
        );
        assert_eq!(PHASE5_WRITER_A, 16);
        // The writer of map-state phase 5 Group B (v17): floor moves to v16 (`PHASE5_WRITER_A`).
        assert_eq!(
            step(16),
            Step::NeedsReader {
                reader: PHASE5_WRITER_A
            }
        );
        assert_eq!(
            compat_floor(PHASE5_WRITER_B),
            16,
            "v17 opens on the v16 reader (R2), and on nothing older"
        );
        assert_eq!(PHASE5_WRITER_B, 17);
        // The reader of Doorman doorways (v18): additive, floor stays 16.
        assert_eq!(step(17), Step::Additive);
        assert_eq!(
            compat_floor(DOORS_READER),
            16,
            "v18 opens on v16 and v17 servers, and on nothing older"
        );
        assert_eq!(DOORS_READER, 18);
        assert_eq!(
            compat_floor(SCHEMA_VERSION + 1),
            SCHEMA_VERSION + 1,
            "a step this build doesn't know counts as breaking"
        );
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("db.sqlite");
        // A database a pre-floor v5 server wrote: no compat_floor row.
        let c = Connection::open(&path).expect("open");
        Store::open(&path).expect("create");
        c.execute_batch("UPDATE meta SET value = '5' WHERE key = 'schema_version'; DELETE FROM meta WHERE key = 'compat_floor';").expect("v5");
        drop(c);
        Store::open_at(&path, 8).expect("migrates to v8");
        assert_eq!(meta(&path, "schema_version").as_deref(), Some("8"));
        assert_eq!(
            meta(&path, "compat_floor").as_deref(),
            Some("5"),
            "the additive steps kept v5's floor"
        );
        // A database migrated before the floor existed gets it on open.
        Connection::open(&path)
            .expect("open")
            .execute("DELETE FROM meta WHERE key = 'compat_floor'", [])
            .expect("drop floor");
        Store::open_at(&path, 8).expect("reopen");
        assert_eq!(meta(&path, "compat_floor").as_deref(), Some("5"));
    }

    /// A database as a v6 server left it, with what a board in use holds (its base, a log of
    /// edits, a client, a chain of links, one revoked), opens on v7 with every board a board,
    /// every link as it was, and the board loading as it did (sessions spec §2.1, §7.3).
    #[tokio::test]
    async fn a_v6_database_in_use_migrates_with_boards_unchanged() {
        use crate::links;
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("db.sqlite");
        let mut n = 0u128;
        let doc = mapcro_schema::genesis(
            || {
                n += 1;
                mapcro_schema::RecordId(n)
            },
            "Scrim",
        );
        let scene = doc
            .iter_live()
            .find(|(_, r)| matches!(r, mapcro_schema::Record::Scene(_)))
            .map(|(id, _)| id)
            .expect("scene");
        let (owner, edit, view, gone) = (
            links::hash("o"),
            links::hash("e"),
            links::hash("v"),
            links::hash("g"),
        );
        let mut tx_doc = doc.clone();
        let mut writes = Vec::new();
        for seq in 0..5u64 {
            let tx = Tx {
                client: ClientId(7),
                cseq: seq,
                kind: mapcro_schema::TxKind::Edit,
                ops: vec![mapcro_schema::Op::Create {
                    id: mapcro_schema::RecordId(1000 + u128::from(seq)),
                    record: mapcro_schema::Record::Callout(mapcro_schema::Callout {
                        scene,
                        pos: Default::default(),
                        text: format!("c{seq}"),
                        color: None,
                        side: Default::default(),
                    }),
                }],
            };
            mapcro_schema::apply_tx(&mut tx_doc, &tx).expect("edit");
            let (codec, stored) = codec::encode(&serde_json::to_vec(&tx).expect("json"));
            writes.push(Write::Op {
                seq: seq + 1,
                codec,
                stored,
            });
        }
        writes.push(Write::Client {
            client: ClientId(7),
            secret_hash: [9; 32],
        });
        {
            let v6 = Store::open_at(&path, 6).expect("a v6 database");
            assert_eq!(meta(&path, "schema_version").as_deref(), Some("6"));
            // The board row and owner link as v6's `create_board` wrote them (no kind column).
            let (base_codec, base) = codec::encode(&serde_json::to_vec(&doc).expect("json"));
            v6.with(move |c| {
                c.execute("INSERT INTO boards (id, created_at, base_doc, base_seq, base_codec) VALUES ('b', 1, ?1, 0, ?2)", params![base, base_codec.as_str()])?;
                c.execute("INSERT INTO links (hash, board, role, label, created_at) VALUES (?1, 'b', 'owner', 'owner', 1)", [&links::hash("o")])?;
                Ok(())
            })
            .await
            .expect("board");
            assert!(
                v6.add_link(
                    edit.clone(),
                    "b".into(),
                    LinkRole::Edit,
                    "coach".into(),
                    owner.clone(),
                    2
                )
                .await
                .expect("edit link")
            );
            assert!(
                v6.add_link(
                    view.clone(),
                    "b".into(),
                    LinkRole::View,
                    "team".into(),
                    edit.clone(),
                    3
                )
                .await
                .expect("view link")
            );
            assert!(
                v6.add_link(
                    gone.clone(),
                    "b".into(),
                    LinkRole::Edit,
                    "old".into(),
                    owner.clone(),
                    4
                )
                .await
                .expect("link")
            );
            assert_eq!(
                v6.revoke(
                    "b".into(),
                    links::link_id(&gone).into(),
                    owner.clone(),
                    true,
                    5
                )
                .await
                .expect("revoke"),
                vec![gone.clone()]
            );
            v6.commit("b".into(), writes).await.expect("log");
        }
        let store = Store::open(&path).expect("migrates");
        assert_eq!(
            meta(&path, "schema_version"),
            Some(SCHEMA_VERSION.to_string())
        );
        assert_eq!(
            meta(&path, "compat_floor"),
            Some(DOORS_READER.to_string()),
            "through the writers' steps: the v18 reader (Doorman R1) opens it"
        );
        for (hash, role, label, revoked, parent) in [
            (&owner, LinkRole::Owner, "owner", false, None),
            (&edit, LinkRole::Edit, "coach", false, Some(&owner)),
            (&view, LinkRole::View, "team", false, Some(&edit)),
            (&gone, LinkRole::Edit, "old", true, Some(&owner)),
        ] {
            let l = store
                .link(hash.clone())
                .await
                .expect("read")
                .expect("still there");
            assert_eq!(
                (
                    l.board.as_str(),
                    l.role,
                    l.label.as_str(),
                    l.revoked,
                    l.minted_by.as_ref(),
                    l.kind
                ),
                ("b", role, label, revoked, parent, RoomKind::Board)
            );
        }
        let caps = LoadCaps {
            ops: 1000,
            bytes: 1 << 20,
            clients: 10,
            rejections: 10,
        };
        let loaded = store
            .load_board("b".into(), caps, Quota::default())
            .await
            .expect("load")
            .expect("the board");
        assert_eq!(
            loaded.authority.doc(),
            &tx_doc,
            "the board reads as it did, log and all"
        );
        assert_eq!(loaded.authority.log_len(), 5);
        let c = Connection::open(&path).expect("open");
        let kinds: Vec<String> = c
            .prepare("SELECT kind FROM boards")
            .expect("kind column")
            .query_map([], |r| r.get(0))
            .expect("rows")
            .collect::<Result<_, _>>()
            .expect("kinds");
        assert_eq!(kinds, ["board"]);
        let grants: i64 = c
            .query_row("SELECT COUNT(*) FROM session_grants", [], |r| r.get(0))
            .expect("grants table");
        assert_eq!(grants, 0);
        drop((c, store));
        // A second open is a no-op.
        Store::open(&path).expect("idempotent");
        assert_eq!(
            meta(&path, "schema_version"),
            Some(SCHEMA_VERSION.to_string())
        );
    }

    /// A v7 database in use opens on v8 with its board as it was, and a v7 server (a rollback)
    /// opens it again and reads the same board: v8 changes no SQL and writes nothing new
    /// (docs/specs/map-state.md §4.3).
    #[tokio::test]
    async fn a_v7_database_in_use_opens_on_v8_and_back_on_v7_unchanged() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("db.sqlite");
        let mut n = 0u128;
        let doc = mapcro_schema::genesis(
            || {
                n += 1;
                mapcro_schema::RecordId(n)
            },
            "Scrim",
        );
        let player = doc
            .iter_live()
            .find(|(_, r)| matches!(r, mapcro_schema::Record::PlayerState(_)))
            .map(|(id, _)| id)
            .expect("player");
        let mut head = doc.clone();
        let mut writes = Vec::new();
        for seq in 0..4u64 {
            let value = mapcro_schema::FieldValue::PlayerSouls(Some(100 * seq as u32));
            let tx = Tx {
                client: ClientId(7),
                cseq: seq,
                kind: mapcro_schema::TxKind::Edit,
                ops: vec![mapcro_schema::Op::Set { id: player, value }],
            };
            mapcro_schema::apply_tx(&mut head, &tx).expect("edit");
            let (codec, stored) = codec::encode(&serde_json::to_vec(&tx).expect("json"));
            writes.push(Write::Op {
                seq: seq + 1,
                codec,
                stored,
            });
        }
        let caps = || LoadCaps {
            ops: 1000,
            bytes: 1 << 20,
            clients: 10,
            rejections: 10,
        };
        {
            let v7 = Store::open_at(&path, 7).expect("a v7 database");
            assert!(
                v7.create_room(
                    RoomKind::Board,
                    "b".into(),
                    doc,
                    crate::links::hash("o"),
                    1,
                    10,
                    u64::MAX,
                    None
                )
                .await
                .expect("create")
                    == GrantWrite::Written
            );
            v7.commit("b".into(), writes).await.expect("log");
            assert_eq!(meta(&path, "schema_version").as_deref(), Some("7"));
        }
        let stored = |path: &Path| -> Vec<(i64, Vec<u8>)> {
            let c = Connection::open(path).expect("open");
            let mut rows = vec![(
                0,
                c.query_row("SELECT base_doc FROM boards WHERE id = 'b'", [], |r| {
                    raw(r.get_ref(0)?)
                })
                .expect("base"),
            )];
            let mut stmt = c
                .prepare("SELECT seq, tx FROM ops WHERE board = 'b' ORDER BY seq")
                .expect("ops");
            rows.extend(
                stmt.query_map([], |r| Ok((r.get(0)?, raw(r.get_ref(1)?)?)))
                    .expect("rows")
                    .map(|r| r.expect("row")),
            );
            rows
        };
        let before = stored(&path);
        assert_eq!(before.len(), 5);
        {
            let v8 = Store::open_at(&path, 8).expect("migrates");
            assert_eq!(meta(&path, "schema_version").as_deref(), Some("8"));
            assert_eq!(
                meta(&path, "compat_floor").as_deref(),
                Some("5"),
                "additive: a v7 server still opens it"
            );
            let loaded = v8
                .load_board("b".into(), caps(), Quota::default())
                .await
                .expect("load")
                .expect("the board");
            assert_eq!(
                loaded.authority.doc(),
                &head,
                "the board reads as it did, log and all"
            );
            assert_eq!(loaded.authority.log_len(), 4);
        }
        assert_eq!(stored(&path), before, "not a stored byte moved");
        // The rollback: a v7 server opens the v8 database and reads the same board.
        let v7 = Store::open_at(&path, 7).expect("a v7 server opens a v8 database");
        assert_eq!(
            meta(&path, "schema_version").as_deref(),
            Some("8"),
            "not migrated backwards"
        );
        let loaded = v7
            .load_board("b".into(), caps(), Quota::default())
            .await
            .expect("load")
            .expect("the board");
        assert_eq!(loaded.authority.doc(), &head);
        drop(v7);
        // The writer (v9) opens it the same way, and from then only the reader may go back to it.
        {
            let v9 = Store::open_at(&path, 9).expect("migrates");
            assert_eq!(
                (
                    meta(&path, "schema_version").as_deref(),
                    meta(&path, "compat_floor").as_deref()
                ),
                (Some("9"), Some("8"))
            );
            let loaded = v9
                .load_board("b".into(), caps(), Quota::default())
                .await
                .expect("load")
                .expect("the board");
            assert_eq!(loaded.authority.doc(), &head);
        }
        assert_eq!(stored(&path), before, "not a stored byte moved");
        let v8 = Store::open_at(&path, 8).expect("the v8 reader opens a v9 database");
        assert_eq!(
            v8.load_board("b".into(), caps(), Quota::default())
                .await
                .expect("load")
                .expect("the board")
                .authority
                .doc(),
            &head
        );
        drop(v8);
        assert!(
            matches!(Store::open_at(&path, 7), Err(StoreError::Corrupt(_))),
            "a v7 server is from before the reader"
        );
    }

    /// Admission is not loading (docs/specs/map-state.md §4.3). The server refuses a submitted
    /// transaction or an imported file that carries a map-state row still `Ahead`, but a board
    /// whose base and log already hold registry values and a scene's state loads as it is: a
    /// stored board is never refused for what was once let in.
    #[tokio::test]
    async fn a_base_and_a_log_already_holding_map_state_still_load() {
        use mapcro_schema::{
            FieldValue, More, MoreValue, Op, Record, RecordId, RowId, SceneState, TxKind,
        };
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("db.sqlite");
        let mut n = 0u128;
        let mut base = mapcro_schema::genesis(
            || {
                n += 1;
                RecordId(n)
            },
            "Scrim",
        );
        let player = base
            .iter_live()
            .find(|(_, r)| matches!(r, Record::PlayerState(_)))
            .map(|(id, _)| id)
            .expect("player");
        let scene = base
            .iter_live()
            .find(|(_, r)| matches!(r, Record::Scene(_)))
            .map(|(id, _)| id)
            .expect("scene");
        let row = |key: &str| RowId::of(key).expect("row");
        let hero = |n: i64| Op::Set {
            id: player,
            value: FieldValue::More {
                key: row("hero"),
                value: Some(MoreValue::Int(n)),
            },
        };
        let state = |id: u128, more: More| Op::Create {
            id: RecordId(id),
            record: Record::SceneState(SceneState { scene, more }),
        };
        let tx = |cseq: u64, ops: Vec<Op>| Tx {
            client: ClientId(7),
            cseq,
            kind: TxKind::Edit,
            ops,
        };
        // The base holds a hero's value and a scene's state; the log sets, clears and replaces them.
        mapcro_schema::apply_tx(
            &mut base,
            &tx(
                0,
                vec![
                    hero(13),
                    state(
                        900,
                        [(row("rows"), MoreValue::Int(11))].into_iter().collect(),
                    ),
                ],
            ),
        )
        .expect("valid");
        assert!(
            mapcro_schema::Admit::DEPLOYED
                .tx(&tx(0, vec![hero(13)]))
                .is_err()
                == (row("hero").row().status == mapcro_schema::Status::Ahead)
        );
        let log = [
            tx(
                1,
                vec![
                    hero(14),
                    Op::Set {
                        id: player,
                        value: FieldValue::More {
                            key: row("name"),
                            value: Some(MoreValue::Text("Solo".into())),
                        },
                    },
                ],
            ),
            tx(
                2,
                vec![Op::Set {
                    id: player,
                    value: FieldValue::More {
                        key: row("name"),
                        value: None,
                    },
                }],
            ),
            tx(
                3,
                vec![
                    Op::Delete { id: RecordId(900) },
                    state(901, More::default()),
                ],
            ),
        ];
        let mut head = base.clone();
        let mut writes = Vec::new();
        for (i, t) in log.iter().enumerate() {
            mapcro_schema::apply_tx(&mut head, t).expect("valid");
            let (codec, stored) = codec::encode(&serde_json::to_vec(t).expect("json"));
            writes.push(Write::Op {
                seq: i as u64 + 1,
                codec,
                stored,
            });
        }
        {
            let store = Store::open(&path).expect("open");
            assert!(
                store
                    .create_room(
                        RoomKind::Board,
                        "b".into(),
                        base,
                        crate::links::hash("o"),
                        1,
                        10,
                        u64::MAX,
                        None
                    )
                    .await
                    .expect("create")
                    == GrantWrite::Written
            );
            store.commit("b".into(), writes).await.expect("log");
        }
        let store = Store::open(&path).expect("reopen");
        let caps = LoadCaps {
            ops: 1000,
            bytes: 1 << 20,
            clients: 10,
            rejections: 10,
        };
        let loaded = store
            .load_board("b".into(), caps, Quota::default())
            .await
            .expect("load")
            .expect("the board");
        assert_eq!(
            loaded.authority.doc(),
            &head,
            "the board reads as it was stored, registry values and all"
        );
        assert_eq!(loaded.authority.log_len(), 3);
        assert!(
            matches!(head.live(player), Some(Record::PlayerState(p)) if p.more.get(row("hero")) == Some(&MoreValue::Int(14)) && p.more.get(row("name")).is_none())
        );
        assert!(head.live(RecordId(901)).is_some() && head.live(RecordId(900)).is_none());
    }

    /// Store v15 (map-state phase 5 reader): additive over v14, so v12–v14 servers open it
    /// untouched, v11 refuses it, and a stored base/log holding Group A & B rows (Hero, Lane,
    /// Scene, including `Pos` and `Ints`) still loads cleanly even though `Admit::DEPLOYED`
    /// refuses `Ahead` rows from outside.
    #[tokio::test]
    async fn v15_opens_on_v12_to_v14_and_stored_phase5_rows_load() {
        use mapcro_schema::{
            FieldValue, LaneKey, MoreValue, Op, Record, RecordId, RowId, SceneState, TxKind, Wave,
            WorldPos,
        };
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("db.sqlite");
        Store::open_at(&path, PHASE5_READER).expect("create v15");
        assert_eq!(meta(&path, "schema_version").as_deref(), Some("15"));
        assert_eq!(meta(&path, "compat_floor").as_deref(), Some("12"));
        let c = Connection::open(&path).expect("open");
        for older in [12, 13, 14] {
            reconcile(&c, older).expect("v12..v14 opens v15");
        }
        assert!(
            matches!(reconcile(&c, 11), Err(StoreError::Corrupt(_))),
            "v11 is below floor 12"
        );
        drop(c);
        assert_eq!(
            (
                meta(&path, "schema_version").as_deref(),
                meta(&path, "compat_floor").as_deref()
            ),
            (Some("15"), Some("12"))
        );
        // A v14 database migrates cleanly to v15 keeping floor 12.
        let v14_path = dir.path().join("v14.sqlite");
        Store::open_at(&v14_path, 14).expect("create v14");
        assert_eq!(meta(&v14_path, "compat_floor").as_deref(), Some("12"));
        Store::open_at(&v14_path, PHASE5_READER).expect("migrate v14 -> v15");
        assert_eq!(
            (
                meta(&v14_path, "schema_version").as_deref(),
                meta(&v14_path, "compat_floor").as_deref()
            ),
            (Some("15"), Some("12"))
        );

        // Stored base and log holding Group A & Group B rows load despite `Admit::DEPLOYED`.
        let mut n = 0u128;
        let mut base = mapcro_schema::genesis(
            || {
                n += 1;
                RecordId(n)
            },
            "Phase5",
        );
        let player = base
            .iter_live()
            .find(|(_, r)| matches!(r, Record::PlayerState(_)))
            .map(|(id, _)| id)
            .expect("player");
        let scene = base
            .iter_live()
            .find(|(_, r)| matches!(r, Record::Scene(_)))
            .map(|(id, _)| id)
            .expect("scene");
        let row = |key: &str| RowId::of(key).expect("row");
        let tx = |cseq: u64, ops: Vec<Op>| Tx {
            client: ClientId(7),
            cseq,
            kind: TxKind::Edit,
            ops,
        };
        let wave_id = RecordId(950);
        let state_id = RecordId(951);
        let base_ops = vec![
            Op::Set {
                id: player,
                value: FieldValue::More {
                    key: row("unseen"),
                    value: Some(MoreValue::Bool(true)),
                },
            },
            Op::Set {
                id: player,
                value: FieldValue::More {
                    key: row("cc"),
                    value: Some(MoreValue::Int(2)),
                },
            },
            Op::Create {
                id: wave_id,
                record: Record::Wave(Wave {
                    scene,
                    lane: LaneKey("lane4".into()),
                    t: 500,
                    more: [(row("edges"), MoreValue::ints(vec![420, 580]))]
                        .into_iter()
                        .collect(),
                }),
            },
            Op::Create {
                id: state_id,
                record: Record::SceneState(SceneState {
                    scene,
                    more: [
                        (row("rows"), MoreValue::Int(40)),
                        (row("has_sight"), MoreValue::Bool(true)),
                        (row("has_urn"), MoreValue::Bool(true)),
                        (
                            row("urn"),
                            MoreValue::ints(vec![1, 0, -1, 12345, 30, -1, 0]),
                        ),
                        (
                            row("urn_at"),
                            MoreValue::Pos(WorldPos { x: 1200, y: -3400 }),
                        ),
                    ]
                    .into_iter()
                    .collect(),
                }),
            },
        ];
        assert!(
            mapcro_schema::Admit::AHEAD
                .tx(&tx(0, base_ops.clone()))
                .is_err(),
            "an Ahead gate refuses Phase 5 rows"
        );
        assert_eq!(
            mapcro_schema::Admit::DEPLOYED.tx(&tx(0, base_ops.clone())),
            Ok(()),
            "R3 admits all Phase 5 rows"
        );
        mapcro_schema::apply_tx(&mut base, &tx(0, base_ops)).expect("valid");
        let log_tx = tx(
            1,
            vec![
                Op::Set {
                    id: player,
                    value: FieldValue::More {
                        key: row("zipline"),
                        value: Some(MoreValue::Bool(true)),
                    },
                },
                Op::Set {
                    id: state_id,
                    value: FieldValue::More {
                        key: row("rejuv"),
                        value: Some(MoreValue::ints(vec![0, 2, 180, 12])),
                    },
                },
            ],
        );
        let mut head = base.clone();
        mapcro_schema::apply_tx(&mut head, &log_tx).expect("valid");
        let (codec, stored) = codec::encode(&serde_json::to_vec(&log_tx).expect("json"));
        {
            let store = Store::open(&path).expect("open");
            assert!(
                store
                    .create_room(
                        RoomKind::Board,
                        "p5".into(),
                        base,
                        crate::links::hash("o"),
                        1,
                        10,
                        u64::MAX,
                        None
                    )
                    .await
                    .expect("create")
                    == GrantWrite::Written
            );
            store
                .commit(
                    "p5".into(),
                    vec![Write::Op {
                        seq: 1,
                        codec,
                        stored,
                    }],
                )
                .await
                .expect("log");
        }
        let store = Store::open(&path).expect("reopen");
        let caps = LoadCaps {
            ops: 1000,
            bytes: 1 << 20,
            clients: 10,
            rejections: 10,
        };
        let loaded = store
            .load_board("p5".into(), caps, Quota::default())
            .await
            .expect("load")
            .expect("board");
        assert_eq!(loaded.authority.doc(), &head);
    }

    /// Store v16 (map-state phase 5 R2, Writer A): `Step::NeedsReader { reader: 15 }`, no SQL,
    /// floor 15. A v15 server (R1) opens v16 untouched; v14 and older refuse to start.
    #[test]
    fn only_the_v15_reader_opens_the_phase5_writer_a_database() {
        let (v, floor) = (PHASE5_WRITER_A.to_string(), PHASE5_READER.to_string());
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("db.sqlite");
        Store::open_at(&path, PHASE5_WRITER_A).expect("create at v16");
        assert_eq!(
            (meta(&path, "schema_version"), meta(&path, "compat_floor")),
            (Some(v.clone()), Some(floor.clone()))
        );
        let c = Connection::open(&path).expect("open");
        reconcile(&c, PHASE5_READER).expect("the v15 reader (R1) opens v16");
        for older in 5..PHASE5_READER {
            assert!(
                matches!(reconcile(&c, older), Err(StoreError::Corrupt(_))),
                "v{older} is below floor 15 and must refuse v16"
            );
        }
        drop(c);
        assert_eq!(
            (meta(&path, "schema_version"), meta(&path, "compat_floor")),
            (Some(v.clone()), Some(floor.clone())),
            "v15 left v16 untouched"
        );
        // A v15 database in use migrates cleanly to v16, raising compat_floor from 12 to 15.
        let v15_path = dir.path().join("v15.sqlite");
        Store::open_at(&v15_path, PHASE5_READER).expect("create v15");
        assert_eq!(meta(&v15_path, "compat_floor").as_deref(), Some("12"));
        Store::open_at(&v15_path, PHASE5_WRITER_A).expect("migrate v15 -> v16");
        assert_eq!(
            (
                meta(&v15_path, "schema_version"),
                meta(&v15_path, "compat_floor")
            ),
            (Some(v), Some(floor))
        );
    }

    /// Store v17 (map-state phase 5 R3, Writer B): `Step::NeedsReader { reader: 16 }`, no SQL,
    /// floor 16. A v16 server (R2) opens v17 untouched; v15 (R1) and older refuse to start.
    #[test]
    fn only_the_v16_reader_opens_the_phase5_writer_b_database() {
        let (v, floor) = (PHASE5_WRITER_B.to_string(), PHASE5_WRITER_A.to_string());
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("db.sqlite");
        Store::open_at(&path, PHASE5_WRITER_B).expect("create at v17");
        assert_eq!(
            (meta(&path, "schema_version"), meta(&path, "compat_floor")),
            (Some(v.clone()), Some(floor.clone()))
        );
        let c = Connection::open(&path).expect("open");
        reconcile(&c, PHASE5_WRITER_A).expect("the v16 reader (R2) opens v17");
        for older in 5..PHASE5_WRITER_A {
            assert!(
                matches!(reconcile(&c, older), Err(StoreError::Corrupt(_))),
                "v{older} is below floor 16 and must refuse v17"
            );
        }
        drop(c);
        assert_eq!(
            (meta(&path, "schema_version"), meta(&path, "compat_floor")),
            (Some(v.clone()), Some(floor.clone())),
            "v16 left v17 untouched"
        );
        // A v16 database in use migrates cleanly to v17, raising compat_floor from 15 to 16.
        let v16_path = dir.path().join("v16.sqlite");
        Store::open_at(&v16_path, PHASE5_WRITER_A).expect("create v16");
        assert_eq!(meta(&v16_path, "compat_floor").as_deref(), Some("15"));
        Store::open_at(&v16_path, PHASE5_WRITER_B).expect("migrate v16 -> v17");
        assert_eq!(
            (
                meta(&v16_path, "schema_version"),
                meta(&v16_path, "compat_floor")
            ),
            (Some(v.clone()), Some(floor.clone()))
        );
        // A v15 database also migrates forward cleanly to v17 (floor 12 -> 16).
        let v15_path = dir.path().join("v15.sqlite");
        Store::open_at(&v15_path, PHASE5_READER).expect("create v15");
        assert_eq!(meta(&v15_path, "compat_floor").as_deref(), Some("12"));
        Store::open_at(&v15_path, PHASE5_WRITER_B).expect("migrate v15 -> v17");
        assert_eq!(
            (
                meta(&v15_path, "schema_version"),
                meta(&v15_path, "compat_floor")
            ),
            (Some(v), Some(floor))
        );
    }

    /// Store v18 (Doorman doorways R1, Reader): additive over v17, keeping floor 16 so live v17
    /// (and v16) servers open v18 untouched on rollback, and a stored base/log holding `has_doors`
    /// and `doors` loads cleanly even under an `Ahead` admission gate.
    #[tokio::test]
    async fn v18_doors_reader_keeps_floor_16_and_loads_stored_doors() {
        use mapcro_schema::{
            FieldValue, MoreValue, Op, Record, RecordId, RowId, SceneState, TxKind,
        };
        let (v, floor) = (DOORS_READER.to_string(), PHASE5_WRITER_A.to_string());
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("db.sqlite");
        Store::open_at(&path, DOORS_READER).expect("create at v18");
        assert_eq!(
            (meta(&path, "schema_version"), meta(&path, "compat_floor")),
            (Some(v.clone()), Some(floor.clone()))
        );
        let c = Connection::open(&path).expect("open");
        reconcile(&c, PHASE5_WRITER_B).expect("live v17 opens v18 on rollback");
        reconcile(&c, PHASE5_WRITER_A).expect("v16 opens v18");
        for older in 5..PHASE5_WRITER_A {
            assert!(
                matches!(reconcile(&c, older), Err(StoreError::Corrupt(_))),
                "v{older} is below floor 16 and must refuse v18"
            );
        }
        drop(c);
        assert_eq!(
            (meta(&path, "schema_version"), meta(&path, "compat_floor")),
            (Some(v.clone()), Some(floor.clone())),
            "v17 left v18 untouched"
        );

        // A v17 database migrates cleanly to v18 keeping floor 16.
        let v17_path = dir.path().join("v17.sqlite");
        Store::open_at(&v17_path, PHASE5_WRITER_B).expect("create v17");
        assert_eq!(meta(&v17_path, "compat_floor").as_deref(), Some("16"));
        Store::open_at(&v17_path, DOORS_READER).expect("migrate v17 -> v18");
        assert_eq!(
            (
                meta(&v17_path, "schema_version"),
                meta(&v17_path, "compat_floor")
            ),
            (Some(v), Some(floor))
        );

        // Stored base and log holding rows 40–41 (`has_doors`, `doors`) load cleanly.
        let mut n = 0u128;
        let mut base = mapcro_schema::genesis(
            || {
                n += 1;
                RecordId(n)
            },
            "Doors",
        );
        let scene = base
            .iter_live()
            .find(|(_, r)| matches!(r, Record::Scene(_)))
            .map(|(id, _)| id)
            .expect("scene");
        let row = |key: &str| RowId::of(key).expect("row");
        let tx = |cseq: u64, ops: Vec<Op>| Tx {
            client: ClientId(7),
            cseq,
            kind: TxKind::Edit,
            ops,
        };
        let state_id = RecordId(960);
        let base_ops = vec![Op::Create {
            id: state_id,
            record: Record::SceneState(SceneState {
                scene,
                more: [
                    (row("rows"), MoreValue::Int(42)),
                    (row("has_doors"), MoreValue::Bool(true)),
                    (
                        row("doors"),
                        MoreValue::ints(vec![1, -1200, 800, 1, 1, 0, 1, 1400, -600, 2, 0, 0]),
                    ),
                ]
                .into_iter()
                .collect(),
            }),
        }];
        let r1_admit = mapcro_schema::Admit {
            row: |r| {
                if matches!(r.row().key, "has_doors" | "doors") {
                    mapcro_schema::Status::Ahead
                } else {
                    mapcro_schema::Status::Live
                }
            },
            ..mapcro_schema::Admit::READS
        };
        assert_eq!(
            r1_admit.tx(&tx(0, base_ops.clone())),
            Err(mapcro_schema::Reject::WrongField),
            "R1 gate refuses door rows specifically"
        );
        assert_eq!(
            mapcro_schema::Admit::DEPLOYED.tx(&tx(0, base_ops.clone())),
            Ok(()),
            "R2 DEPLOYED admits door rows"
        );
        assert_eq!(
            mapcro_schema::Admit::READS.tx(&tx(0, base_ops.clone())),
            Ok(()),
            "READS admits door rows"
        );
        mapcro_schema::apply_tx(&mut base, &tx(0, base_ops)).expect("valid");
        let log_tx = tx(
            1,
            vec![Op::Set {
                id: state_id,
                value: FieldValue::More {
                    key: row("doors"),
                    value: Some(MoreValue::ints(vec![0, 100, 200, 0, -1, 1])),
                },
            }],
        );
        let mut head = base.clone();
        mapcro_schema::apply_tx(&mut head, &log_tx).expect("valid");
        let (codec, stored) = codec::encode(&serde_json::to_vec(&log_tx).expect("json"));
        {
            let store = Store::open(&path).expect("open");
            assert!(
                store
                    .create_room(
                        RoomKind::Board,
                        "doors".into(),
                        base,
                        crate::links::hash("o"),
                        1,
                        10,
                        u64::MAX,
                        None
                    )
                    .await
                    .expect("create")
                    == GrantWrite::Written
            );
            store
                .commit(
                    "doors".into(),
                    vec![Write::Op {
                        seq: 1,
                        codec,
                        stored,
                    }],
                )
                .await
                .expect("log");
        }
        let store = Store::open(&path).expect("reopen");
        let caps = LoadCaps {
            ops: 1000,
            bytes: 1 << 20,
            clients: 10,
            rejections: 10,
        };
        let loaded = store
            .load_board("doors".into(), caps, Quota::default())
            .await
            .expect("load")
            .expect("board");
        assert_eq!(loaded.authority.doc(), &head);
    }

    /// Store v19 (Doorman doorways R2, Writer): `Step::NeedsReader { reader: 18 }`, no SQL,
    /// floor 18. A v18 server (R1) opens v19 untouched (including boards holding doors); v17 and
    /// older refuse to start.
    #[tokio::test]
    async fn only_the_v18_reader_opens_the_doors_writer_database() {
        use mapcro_schema::{
            FieldValue, MoreValue, Op, Record, RecordId, RowId, SceneState, TxKind,
        };
        let (v, floor) = (DOORS_WRITER.to_string(), DOORS_READER.to_string());
        assert_eq!(compat_floor(DOORS_WRITER), DOORS_READER);
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("db.sqlite");
        {
            let store = Store::open_at(&path, DOORS_WRITER).expect("create at v19");
            assert_eq!(
                (meta(&path, "schema_version"), meta(&path, "compat_floor")),
                (Some(v.clone()), Some(floor.clone()))
            );
            // Populate a board with rows 40–41 (`has_doors`, `doors`) in base + log.
            let mut n = 0u128;
            let mut base = mapcro_schema::genesis(
                || {
                    n += 1;
                    RecordId(n)
                },
                "Doors v19",
            );
            let scene = base
                .iter_live()
                .find(|(_, r)| matches!(r, Record::Scene(_)))
                .map(|(id, _)| id)
                .expect("scene");
            let row = |key: &str| RowId::of(key).expect("row");
            let tx = |cseq: u64, ops: Vec<Op>| Tx {
                client: ClientId(7),
                cseq,
                kind: TxKind::Edit,
                ops,
            };
            let state_id = RecordId(970);
            let base_ops = vec![Op::Create {
                id: state_id,
                record: Record::SceneState(SceneState {
                    scene,
                    more: [
                        (row("rows"), MoreValue::Int(42)),
                        (row("has_doors"), MoreValue::Bool(true)),
                        (
                            row("doors"),
                            MoreValue::ints(vec![0, -800, 1200, 1, 1, 0, 0, 900, -1100, 2, 0, 0]),
                        ),
                    ]
                    .into_iter()
                    .collect(),
                }),
            }];
            mapcro_schema::apply_tx(&mut base, &tx(0, base_ops)).expect("valid");
            let log_tx = tx(
                1,
                vec![Op::Set {
                    id: state_id,
                    value: FieldValue::More {
                        key: row("doors"),
                        value: Some(MoreValue::ints(vec![1, 400, -400, 0, -1, 1])),
                    },
                }],
            );
            let (codec, stored) = codec::encode(&serde_json::to_vec(&log_tx).expect("json"));
            assert!(
                store
                    .create_room(
                        RoomKind::Board,
                        "doors19".into(),
                        base,
                        crate::links::hash("o"),
                        1,
                        10,
                        u64::MAX,
                        None
                    )
                    .await
                    .expect("create")
                    == GrantWrite::Written
            );
            store
                .commit(
                    "doors19".into(),
                    vec![Write::Op {
                        seq: 1,
                        codec,
                        stored,
                    }],
                )
                .await
                .expect("log");
        }
        // v18 (R1) opens v19 untouched on rollback; v17 and older refuse.
        let c = Connection::open(&path).expect("open");
        reconcile(&c, DOORS_READER).expect("the v18 reader (R1) opens v19");
        for older in 5..DOORS_READER {
            assert!(
                matches!(reconcile(&c, older), Err(StoreError::Corrupt(_))),
                "v{older} is below floor 18 and must refuse v19"
            );
        }
        drop(c);
        assert_eq!(
            (meta(&path, "schema_version"), meta(&path, "compat_floor")),
            (Some(v.clone()), Some(floor.clone())),
            "v18 left v19 untouched"
        );
        // Reopening at v18 loads the board holding doors cleanly.
        let rb = Store::open_at(&path, DOORS_READER).expect("v18 rollback open");
        let caps = LoadCaps {
            ops: 1000,
            bytes: 1 << 20,
            clients: 10,
            rejections: 10,
        };
        let loaded = rb
            .load_board("doors19".into(), caps, Quota::default())
            .await
            .expect("load")
            .expect("board");
        let doors_val = loaded
            .authority
            .doc()
            .iter_live()
            .find_map(|(_, r)| match r {
                Record::SceneState(s) => s.more.get(RowId::of("doors").expect("doors")).cloned(),
                _ => None,
            });
        assert_eq!(
            doors_val,
            Some(MoreValue::ints(vec![1, 400, -400, 0, -1, 1]))
        );
        assert_eq!(
            (meta(&path, "schema_version"), meta(&path, "compat_floor")),
            (Some(v.clone()), Some(floor.clone())),
            "v18 rollback open preserved v19 + floor 18"
        );

        // A v18 database migrates cleanly to v19, raising compat_floor from 16 to 18.
        let v18_path = dir.path().join("v18.sqlite");
        Store::open_at(&v18_path, DOORS_READER).expect("create v18");
        assert_eq!(meta(&v18_path, "compat_floor").as_deref(), Some("16"));
        Store::open_at(&v18_path, DOORS_WRITER).expect("migrate v18 -> v19");
        assert_eq!(
            (
                meta(&v18_path, "schema_version"),
                meta(&v18_path, "compat_floor")
            ),
            (Some(v.clone()), Some(floor.clone()))
        );

        // A v17 database also migrates forward cleanly to v19 (floor 16 -> 18).
        let v17_path = dir.path().join("v17.sqlite");
        Store::open_at(&v17_path, PHASE5_WRITER_B).expect("create v17");
        assert_eq!(meta(&v17_path, "compat_floor").as_deref(), Some("16"));
        Store::open_at(&v17_path, DOORS_WRITER).expect("migrate v17 -> v19");
        assert_eq!(
            (
                meta(&v17_path, "schema_version"),
                meta(&v17_path, "compat_floor")
            ),
            (Some(v), Some(floor))
        );
    }

    /// Store v20 (`GRANT_SWEEP`, TD-55): additive `session_grants.unreferenced_since` column,
    /// keeping `compat_floor` at 18 so v18 and v19 servers open v20 untouched on rollback, and
    /// migrating idempotently even if the column already exists.
    #[test]
    fn v20_grant_sweep_keeps_floor_18_and_is_additive() {
        let (v, floor) = (GRANT_SWEEP.to_string(), DOORS_READER.to_string());
        assert_eq!(SCHEMA_VERSION, GRANT_SWEEP);
        assert_eq!(compat_floor(GRANT_SWEEP), DOORS_READER);
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("db.sqlite");
        Store::open(&path).expect("create at v20");
        assert_eq!(
            (meta(&path, "schema_version"), meta(&path, "compat_floor")),
            (Some(v.clone()), Some(floor.clone()))
        );
        // v18 and v19 open v20 untouched; v17 and older refuse.
        let c = Connection::open(&path).expect("open");
        reconcile(&c, DOORS_WRITER).expect("v19 opens v20 on rollback");
        reconcile(&c, DOORS_READER).expect("v18 opens v20 on rollback");
        for older in 5..DOORS_READER {
            assert!(
                matches!(reconcile(&c, older), Err(StoreError::Corrupt(_))),
                "v{older} is below floor 18 and must refuse v20"
            );
        }
        let has_col: bool = c
            .query_row(
                "SELECT EXISTS (SELECT 1 FROM pragma_table_info('session_grants') WHERE name = 'unreferenced_since')",
                [],
                |r| r.get(0),
            )
            .expect("pragma");
        assert!(has_col);
        drop(c);
        assert_eq!(
            (meta(&path, "schema_version"), meta(&path, "compat_floor")),
            (Some(v.clone()), Some(floor.clone())),
            "v18/v19 rollback preserved v20 + floor 18"
        );
        // v19 migrates forward to v20 keeping floor 18, and re-running the step when the column
        // already exists is idempotent.
        let v19 = dir.path().join("v19.sqlite");
        Store::open_at(&v19, DOORS_WRITER).expect("create v19");
        assert_eq!(meta(&v19, "compat_floor").as_deref(), Some("18"));
        Store::open(&v19).expect("migrate v19 -> v20");
        assert_eq!(
            (meta(&v19, "schema_version"), meta(&v19, "compat_floor")),
            (Some(v.clone()), Some(floor.clone()))
        );
        // Simulate schema_version rewound to 19 with the column already present.
        Connection::open(&v19)
            .expect("open")
            .execute(
                "UPDATE meta SET value = '19' WHERE key = 'schema_version'",
                [],
            )
            .expect("rewind");
        Store::open(&v19).expect("idempotent v19 -> v20");
        assert_eq!(
            (meta(&v19, "schema_version"), meta(&v19, "compat_floor")),
            (Some(v), Some(floor))
        );
    }

    /// TD-54: `delete_board` deletes a board (and its session_grants, links, ops, rejections,
    /// clients, client_seqs) or a session (revoking every grant's links row on target boards
    /// before removing the session) cleanly in one transaction under `PRAGMA foreign_keys = ON`.
    #[tokio::test]
    async fn delete_board_and_delete_session_respect_foreign_keys_and_revoke_grants() {
        use mapcro_schema::{BoardId, GrantId, RecordId};

        let dir = tempfile::tempdir().expect("tempdir");
        let store = Store::open(&dir.path().join("db.sqlite")).expect("open");
        let mut n = 0u128;
        let mut id = || {
            n += 1;
            RecordId(n)
        };

        let b1_owner = crate::links::hash("b1-owner");
        let b1_edit = crate::links::hash("b1-edit");
        let b2_owner = crate::links::hash("b2-owner");
        let s_owner = crate::links::hash("s-owner");
        let s_edit = crate::links::hash("s-edit");
        store
            .create_board(
                "b1".into(),
                mapcro_schema::genesis(&mut id, "B1"),
                b1_owner.clone(),
                10,
                10,
                u64::MAX,
            )
            .await
            .expect("b1");
        store
            .create_board(
                "b2".into(),
                mapcro_schema::genesis(&mut id, "B2"),
                b2_owner.clone(),
                10,
                10,
                u64::MAX,
            )
            .await
            .expect("b2");
        assert!(
            store
                .add_link(
                    b1_edit.clone(),
                    "b1".into(),
                    LinkRole::Edit,
                    "e".into(),
                    b1_owner.clone(),
                    11
                )
                .await
                .expect("b1 edit")
        );
        // Populate ops, rejections, clients, client_seqs on b1 so every FK table is exercised.
        let (codec, stored) = codec::encode(b"{}");
        store
            .commit(
                "b1".into(),
                vec![
                    Write::Op {
                        seq: 1,
                        codec,
                        stored,
                    },
                    Write::Client {
                        client: ClientId(1),
                        secret_hash: [7u8; 32],
                    },
                    Write::Rejection {
                        client: ClientId(1),
                        cseq: 0,
                        reason: Reject::EmptyTx,
                    },
                    Write::PruneRejections {
                        client: ClientId(1),
                        below: 0,
                        next_cseq: 1,
                    },
                ],
            )
            .await
            .expect("b1 writes");

        let g1_hash = crate::links::hash("g1-tok");
        let g2_hash = crate::links::hash("g2-tok");
        let s_doc = mapcro_schema::session_genesis(
            &mut id,
            "Scrim",
            &[
                (BoardId("b1".into()), GrantId("grant1".into()), "G1".into()),
                (BoardId("b2".into()), GrantId("grant2".into()), "G2".into()),
            ],
        );
        assert_eq!(
            store
                .create_room(
                    RoomKind::Session,
                    "s1".into(),
                    s_doc,
                    s_owner.clone(),
                    12,
                    10,
                    u64::MAX,
                    Some(NewGrant {
                        session: "s1".into(),
                        grant_id: "grant1".into(),
                        board: "b1".into(),
                        link_hash: g1_hash.clone(),
                        role: LinkRole::Edit,
                        label: "Session: Scrim".into(),
                        minted_by: b1_edit.clone(),
                        added_by: s_owner.clone(),
                        now: 12,
                        max_live: 100,
                        max_per_board: 50,
                    }),
                )
                .await
                .expect("s1"),
            GrantWrite::Written
        );
        assert_eq!(
            store
                .add_grant(NewGrant {
                    session: "s1".into(),
                    grant_id: "grant2".into(),
                    board: "b2".into(),
                    link_hash: g2_hash.clone(),
                    role: LinkRole::View,
                    label: "Session: Scrim".into(),
                    minted_by: b2_owner.clone(),
                    added_by: s_owner.clone(),
                    now: 13,
                    max_live: 100,
                    max_per_board: 50,
                })
                .await
                .expect("g2"),
            GrantWrite::Written
        );
        assert!(
            store
                .add_link(
                    s_edit.clone(),
                    "s1".into(),
                    LinkRole::Edit,
                    "se".into(),
                    s_owner.clone(),
                    14
                )
                .await
                .expect("s1 edit")
        );

        // 1. Delete board b1: succeeds despite b1's minted_by chain, ops/rejections/clients/
        //    client_seqs, and session s1's grant pointing at it.
        let del_b1 = store.delete_board("b1".into(), 100).await.expect("del b1");
        assert!(del_b1.deleted);
        assert_eq!(del_b1.kind, Some(RoomKind::Board));
        assert!(del_b1.own_links.contains(&b1_owner));
        assert!(del_b1.own_links.contains(&b1_edit));
        assert!(del_b1.own_links.contains(&g1_hash));
        assert_eq!(del_b1.revoked_grants, vec![("s1".into(), g1_hash.clone())]);
        assert!(
            store
                .grant("s1".into(), "grant1".into())
                .await
                .expect("g")
                .is_none()
        );
        assert!(store.link(b1_owner).await.expect("l").is_none());
        assert!(store.link(g1_hash).await.expect("l").is_none());
        // Deleting again is a clean no-op.
        assert!(
            !store
                .delete_board("b1".into(), 101)
                .await
                .expect("noop")
                .deleted
        );

        // 2. Delete session s1: revokes g2's links row on b2 BEFORE deleting s1 and its grants,
        //    leaving b2 itself intact.
        let del_s1 = store.delete_board("s1".into(), 200).await.expect("del s1");
        assert!(del_s1.deleted);
        assert_eq!(del_s1.kind, Some(RoomKind::Session));
        assert!(del_s1.own_links.contains(&s_owner));
        assert!(del_s1.own_links.contains(&s_edit));
        assert_eq!(del_s1.revoked_grants, vec![("b2".into(), g2_hash.clone())]);
        assert!(
            store
                .grant("s1".into(), "grant2".into())
                .await
                .expect("g")
                .is_none()
        );
        assert!(store.link(s_owner).await.expect("s").is_none());
        // b2 still exists and g2's links row on b2 is now revoked!
        let g2_row = store
            .link(g2_hash)
            .await
            .expect("g2")
            .expect("row stays revoked");
        assert!(g2_row.revoked);
        assert!(
            !store
                .link(b2_owner)
                .await
                .expect("b2")
                .expect("live")
                .revoked
        );
    }

    /// TD-55 + TD-62: removed-tab and orphan grants are kept for 30 days (undo restores access
    /// and clears `unreferenced_since`), and swept together with their `links` rows once past
    /// 30 days so undo reads "No access" and the board's Share list drops them.
    #[tokio::test]
    async fn sweep_session_grants_retains_for_30_days_then_sweeps_removed_and_orphan_grants() {
        use mapcro_schema::{BoardId, GrantId, Op, Record, RecordId, TxKind};

        let dir = tempfile::tempdir().expect("tempdir");
        let store = Store::open(&dir.path().join("db.sqlite")).expect("open");
        let mut n = 0u128;
        let mut id = || {
            n += 1;
            RecordId(n)
        };

        let b_owner = crate::links::hash("bo");
        store
            .create_board(
                "b".into(),
                mapcro_schema::genesis(&mut id, "Board"),
                b_owner.clone(),
                1,
                10,
                u64::MAX,
            )
            .await
            .expect("board");

        let s_owner = crate::links::hash("so");
        let live_hash = crate::links::hash("g-live");
        let removed_hash = crate::links::hash("g-removed");
        let restored_hash = crate::links::hash("g-restored");
        let orphan_hash = crate::links::hash("g-orphan");

        let s_doc = mapcro_schema::session_genesis(
            &mut id,
            "S",
            &[
                (BoardId("b".into()), GrantId("g_live".into()), "Live".into()),
                (
                    BoardId("b".into()),
                    GrantId("g_removed".into()),
                    "Removed".into(),
                ),
                (
                    BoardId("b".into()),
                    GrantId("g_restored".into()),
                    "Restored".into(),
                ),
            ],
        );
        let tab_id = |doc: &Doc, gid: &str| {
            doc.iter_live()
                .find_map(|(rid, r)| match r {
                    Record::Tab(t) if t.grant.0 == gid => Some(rid),
                    _ => None,
                })
                .expect("tab")
        };
        let removed_tab = tab_id(&s_doc, "g_removed");
        let restored_tab = tab_id(&s_doc, "g_restored");

        assert_eq!(
            store
                .create_room(
                    RoomKind::Session,
                    "s".into(),
                    s_doc,
                    s_owner.clone(),
                    1,
                    10,
                    u64::MAX,
                    Some(NewGrant {
                        session: "s".into(),
                        grant_id: "g_live".into(),
                        board: "b".into(),
                        link_hash: live_hash.clone(),
                        role: LinkRole::Edit,
                        label: "Session: S".into(),
                        minted_by: b_owner.clone(),
                        added_by: s_owner.clone(),
                        now: 1,
                        max_live: 100,
                        max_per_board: 50,
                    }),
                )
                .await
                .expect("session"),
            GrantWrite::Written
        );
        // Add three distinct links to mint distinct grants (add_grant deduplicates same minted_by+role).
        for (gid, h, tag) in [
            ("g_removed", &removed_hash, "m1"),
            ("g_restored", &restored_hash, "m2"),
            ("g_orphan", &orphan_hash, "m3"),
        ] {
            let m = crate::links::hash(tag);
            assert!(
                store
                    .add_link(
                        m.clone(),
                        "b".into(),
                        LinkRole::Edit,
                        tag.into(),
                        b_owner.clone(),
                        2
                    )
                    .await
                    .expect("mint")
            );
            assert_eq!(
                store
                    .add_grant(NewGrant {
                        session: "s".into(),
                        grant_id: gid.into(),
                        board: "b".into(),
                        link_hash: h.clone(),
                        role: LinkRole::Edit,
                        label: "Session: S".into(),
                        minted_by: m,
                        added_by: s_owner.clone(),
                        now: 2,
                        max_live: 100,
                        max_per_board: 50,
                    })
                    .await
                    .expect("grant"),
                GrantWrite::Written
            );
        }

        // Remove `g_removed` and `g_restored` tabs (leaving `g_live` live and `g_orphan` with no tab at all).
        let del_tx = Tx {
            client: ClientId(1),
            cseq: 0,
            kind: TxKind::Edit,
            ops: vec![
                Op::Delete { id: removed_tab },
                Op::Delete { id: restored_tab },
            ],
        };
        let (c1, s1) = codec::encode(&serde_json::to_vec(&del_tx).expect("json"));
        store
            .commit(
                "s".into(),
                vec![Write::Op {
                    seq: 1,
                    codec: c1,
                    stored: s1,
                }],
            )
            .await
            .expect("del");

        let t0 = 1_700_000_000i64;
        let q = Quota::default();
        // Day 0 sweep: marks removed + restored + orphan with unreferenced_since = t0; deletes nothing.
        assert!(
            store
                .sweep_session_grants(t0, GRANT_RETENTION_S, q)
                .await
                .expect("day 0")
                .is_empty()
        );
        // Day 29 sweep: still inside 30-day window; all grants stay intact.
        assert!(
            store
                .sweep_session_grants(t0 + GRANT_RETENTION_S - 1, GRANT_RETENTION_S, q)
                .await
                .expect("day 29")
                .is_empty()
        );
        // Undo restores `g_restored` before day 30 -> sweep clears its `unreferenced_since`!
        let restore_tx = Tx {
            client: ClientId(1),
            cseq: 1,
            kind: TxKind::Undo { of: 0 },
            ops: vec![Op::Restore { id: restored_tab }],
        };
        let (c2, s2) = codec::encode(&serde_json::to_vec(&restore_tx).expect("json"));
        store
            .commit(
                "s".into(),
                vec![Write::Op {
                    seq: 2,
                    codec: c2,
                    stored: s2,
                }],
            )
            .await
            .expect("restore");
        assert!(
            store
                .sweep_session_grants(t0 + GRANT_RETENTION_S - 1, GRANT_RETENTION_S, q)
                .await
                .expect("pre-30 after restore")
                .is_empty()
        );

        // Day 30 sweep: `g_removed` and `g_orphan` are swept (grants + links rows deleted);
        // `g_live` and `g_restored` stay!
        let mut swept = store
            .sweep_session_grants(t0 + GRANT_RETENTION_S, GRANT_RETENTION_S, q)
            .await
            .expect("day 30");
        swept.sort();
        let mut expected = vec![
            ("b".into(), removed_hash.clone()),
            ("b".into(), orphan_hash.clone()),
        ];
        expected.sort();
        assert_eq!(swept, expected);
        assert!(
            store
                .grant("s".into(), "g_live".into())
                .await
                .expect("g")
                .is_some()
        );
        assert!(
            store
                .grant("s".into(), "g_restored".into())
                .await
                .expect("g")
                .is_some()
        );
        assert!(
            store
                .grant("s".into(), "g_removed".into())
                .await
                .expect("g")
                .is_none()
        );
        assert!(
            store
                .grant("s".into(), "g_orphan".into())
                .await
                .expect("g")
                .is_none()
        );
        assert!(store.link(live_hash).await.expect("l").is_some());
        assert!(store.link(restored_hash).await.expect("l").is_some());
        assert!(store.link(removed_hash).await.expect("l").is_none());
        assert!(store.link(orphan_hash).await.expect("l").is_none());
    }

    /// A session's listed links say they're a session's, as `link` does (security review of
    /// sessions phase 1, finding 6).
    #[tokio::test]
    async fn listed_links_carry_their_rooms_kind() {
        let dir = tempfile::tempdir().expect("tempdir");
        let store = Store::open(&dir.path().join("db")).expect("open");
        let mut n = 0u128;
        let doc = mapcro_schema::session_genesis(
            || {
                n += 1;
                mapcro_schema::RecordId(n)
            },
            "S",
            &[],
        );
        let owner = crate::links::hash("o");
        assert!(
            store
                .create_room(
                    RoomKind::Session,
                    "s".into(),
                    doc,
                    owner.clone(),
                    1,
                    10,
                    u64::MAX,
                    None
                )
                .await
                .expect("create")
                == GrantWrite::Written
        );
        assert!(
            store
                .add_link(
                    crate::links::hash("e"),
                    "s".into(),
                    LinkRole::Edit,
                    "e".into(),
                    owner.clone(),
                    2
                )
                .await
                .expect("mint")
        );
        for (viewer, is_owner) in [(owner.clone(), true), (owner, false)] {
            let rows = store
                .links_visible_to("s".into(), viewer, is_owner)
                .await
                .expect("list");
            assert!(!rows.is_empty());
            assert!(
                rows.iter().all(|l| l.kind == RoomKind::Session),
                "is_owner {is_owner}"
            );
        }
    }
}
