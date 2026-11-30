//! A replay picker card's preview from the demo itself (spec §6a "Previews", §6b "The Windows
//! app"; docs/research/demo-preview.md): heroes per team, team kills and souls at the end, the
//! winner, the length, the mode and the build, without parsing the whole match.
//!
//! The demo's own summary (`CDemoFileInfo`, at the offset in its 16-byte header) holds only the
//! playback time, ticks and frames in Deadlock: no heroes, no score, no winner. So the read is a
//! short parse instead:
//!
//! 1. the signon (file header, send tables, class info, string tables: the first ~0.3 MB);
//! 2. the last `DEM_FullPacket` (every 3,840 ticks, a minute; found by scanning back from the end,
//!    each candidate checked by walking the command headers from it onto a known command and by
//!    its body decompressing);
//! 3. if the match already had its winner there, the full packet before the winning tick
//!    (`m_nMatchClockUpdateTick`), played forward to that tick: the souls keep growing after the
//!    win (129738985: +1,020 and +812), and the summary's and the timeline's are at the win.
//!
//! boon decodes only those bytes, spliced into one small buffer. On 129738985 (504 MB) that's
//! about 5 MB read. A demo the scan can't place falls back to a streamed forward pass over the
//! reader (never `mmap`, so a live file truncated under us can't SIGBUS).
//!
//! Like the timeline, it reads no names and no account ids.

use serde::{Deserialize, Serialize};

/// A match at a glance (the server's `GET /api/matches/{id}/preview` has this shape; `build` is
/// only in the local read).
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct Preview {
    pub match_id: u64,
    /// When the match started (unix seconds). The demo doesn't record it: 0 in the local read.
    pub start_time: u64,
    pub duration_s: u32,
    /// `ECitadelGameMode` (1 standard, 4 Street Brawl).
    pub game_mode: i64,
    /// "amber" or "sapphire"; `null` when the recording ends before a winner.
    pub winner: Option<String>,
    /// Amber, then Sapphire.
    pub teams: Vec<PreviewTeam>,
    /// The content build (`game_directory`'s `citadel_vNNNN`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub build: Option<u32>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct PreviewTeam {
    pub team: String,
    /// `[slot, hero_id]`, in slot order.
    pub heroes: Vec<[u32; 2]>,
    /// The players' scoreboard kills summed.
    pub kills: u32,
    /// The players' net worth summed.
    pub souls: u32,
}

/// One player at the end, as the preview needs it: the controller's entity index (slots are in
/// that order within a team, as in the timeline), team, hero, kills, net worth.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct EndPlayer {
    pub index: i32,
    pub team: i64,
    pub hero_id: u32,
    pub kills: u32,
    pub souls: u32,
}

/// The teams of a preview from the players at the end: Amber (2), then Sapphire (3); players
/// without a hero (spectators, the casters' controllers) are left out; slots by entity index.
pub fn teams(players: &[EndPlayer]) -> Vec<PreviewTeam> {
    [(2, "amber"), (3, "sapphire")]
        .iter()
        .map(|&(t, name)| {
            let mut mine: Vec<&EndPlayer> = players
                .iter()
                .filter(|p| p.team == t && p.hero_id != 0)
                .collect();
            mine.sort_by_key(|p| p.index);
            PreviewTeam {
                team: name.to_owned(),
                heroes: mine
                    .iter()
                    .enumerate()
                    .map(|(slot, p)| [slot as u32, p.hero_id])
                    .collect(),
                kills: mine.iter().map(|p| p.kills).sum(),
                souls: mine.iter().map(|p| p.souls).sum(),
            }
        })
        .collect()
}

/// The winner's name for `m_iWinningTeam` (−1 or 0 before the end).
pub fn winner_name(t: i64) -> Option<String> {
    match t {
        2 => Some("amber".into()),
        3 => Some("sapphire".into()),
        _ => None,
    }
}

// ---- the demo's command stream ----

/// `EDemoCommands`, the ones read here.
pub mod cmd {
    pub const STOP: u32 = 0;
    pub const FILE_HEADER: u32 = 1;
    pub const FILE_INFO: u32 = 2;
    pub const SYNC_TICK: u32 = 3;
    pub const FULL_PACKET: u32 = 13;
    /// The flag on a command whose body is snappy-compressed.
    pub const COMPRESSED: u32 = 64;
    /// Command numbers above this aren't Source 2's.
    pub const MAX: u32 = 32;
}

/// One command's header: its number (without the flag), whether its body is compressed, its tick
/// (−1 in the signon), its body's size, and how many bytes the header took.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Header {
    pub cmd: u32,
    pub compressed: bool,
    pub tick: i32,
    pub size: u32,
    pub len: usize,
}

fn uvarint(b: &[u8], at: &mut usize) -> Option<u32> {
    let mut v: u32 = 0;
    for i in 0..5 {
        let byte = *b.get(*at)?;
        *at += 1;
        v |= u32::from(byte & 0x7f) << (7 * i);
        if byte & 0x80 == 0 {
            return Some(v);
        }
    }
    None
}

/// The command header at the start of `b`, if there is a whole one.
pub fn header(b: &[u8]) -> Option<Header> {
    let mut at = 0;
    let raw = uvarint(b, &mut at)?;
    let tick = uvarint(b, &mut at)? as i32;
    let size = uvarint(b, &mut at)?;
    let cmd = raw & !cmd::COMPRESSED;
    (cmd <= cmd::MAX).then_some(Header {
        cmd,
        compressed: raw & cmd::COMPRESSED != 0,
        tick,
        size,
        len: at,
    })
}

/// Does a walk over command headers from `from` land exactly on `target` (both offsets into `b`),
/// with ticks that never go back? A walk from a real command boundary does; from a byte that only
/// looks like a header, it almost never does.
pub fn walks_onto(b: &[u8], from: usize, target: usize) -> bool {
    if target > b.len() {
        return false;
    }
    let mut at = from;
    let mut last = i32::MIN;
    while at < target {
        let Some(h) = b.get(at..).and_then(header) else {
            return false;
        };
        if h.tick < last && h.tick >= 0 {
            return false;
        }
        last = last.max(h.tick);
        let Some(next) = at
            .checked_add(h.len)
            .and_then(|v| v.checked_add(h.size as usize))
        else {
            return false;
        };
        at = next;
    }
    at == target
}

/// The latest offset in `b[..target]` where a compressed full packet starts that walks onto
/// `target`, and its tick, if `body_ok` accepts its body (the caller checks it decompresses).
/// `floor` is where the search stops (the start of the bytes read so far that are new).
pub fn last_full_packet(
    b: &[u8],
    floor: usize,
    target: usize,
    body_ok: impl Fn(&[u8]) -> bool,
) -> Option<(usize, i32)> {
    if floor >= target || target > b.len() {
        return None;
    }
    let byte = (cmd::FULL_PACKET | cmd::COMPRESSED) as u8;
    (floor..target)
        .rev()
        .filter(|&p| b[p] == byte)
        .find_map(|p| {
            let h = header(b.get(p..)?)?;
            let body_start = p.checked_add(h.len)?;
            let end = body_start.checked_add(h.size as usize)?;
            (h.cmd == cmd::FULL_PACKET
                && h.tick >= 0
                && end <= target
                && walks_onto(b, p, target)
                && body_ok(b.get(body_start..end)?))
            .then_some((p, h.tick))
        })
}

#[cfg(feature = "parse")]
pub use reader::{Failure, Read, read, read_counted, read_reader, read_reader_counted};
#[cfg(feature = "parse")]
pub(crate) use reader::{MAX_HEADER_BYTES, decompress_capped};

#[cfg(feature = "parse")]
mod reader {
    use super::*;
    use crate::{content_build, reason};
    use boon::{Parser, StreamParser};
    use boon_proto::proto::{CDemoFileHeader, CDemoFileInfo, CDemoFullPacket};
    use prost::Message;
    use std::collections::HashSet;
    use std::fs::File;
    use std::io::{Read as IoRead, Seek, SeekFrom};
    use std::path::Path;

    const CONTROLLER: &str = "CCitadelPlayerController";
    const PAWN: &str = "CCitadelPlayerPawn";
    const RULES: &str = "CCitadelGameRulesProxy";
    /// The signon is ~0.3 MB; more than this isn't a demo we know.
    const MAX_SIGNON: usize = 16 << 20;
    /// Read back from the end this much at a time while looking for a full packet.
    const CHUNK: usize = 1 << 20;
    /// Full packets come a minute apart (~11 MB); past this the scan gives up.
    const MAX_BACK: usize = 96 << 20;

    const PROPERTIES: &[(&str, &[&str])] = &[
        (
            CONTROLLER,
            &[
                "m_iTeamNum",
                "m_hPawn",
                "m_PlayerDataGlobal.m_nHeroID",
                "m_PlayerDataGlobal.m_iPlayerKills",
                "m_PlayerDataGlobal.m_iGoldNetWorth",
            ],
        ),
        (PAWN, &["m_CCitadelHeroComponent.m_spawnedHero.m_nHeroID"]),
        (
            RULES,
            &[
                "m_pGameRules.m_iWinningTeam",
                "m_pGameRules.m_eGameMode",
                "m_pGameRules.m_nMatchClockUpdateTick",
                "m_pGameRules.m_nTotalPausedTicks",
                "m_pGameRules.m_bGamePaused",
                "m_pGameRules.m_nPauseStartTick",
                "m_pGameRules.m_flGameStartTime",
            ],
        ),
    ];

    pub type Failure = &'static str;

    /// What the read cost: bytes read from the stream, and whether it fell back to streaming the
    /// whole file.
    #[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
    pub struct Read {
        pub bytes: u64,
        pub whole_file: bool,
    }

    /// The preview of the demo at `path`, for match `match_id` (its file name).
    pub fn read(path: &Path, match_id: u64) -> Result<Preview, Failure> {
        read_counted(path, match_id).map(|(p, _)| p)
    }

    /// [`read`], and what it cost.
    pub fn read_counted(path: &Path, match_id: u64) -> Result<(Preview, Read), Failure> {
        let mut file = File::open(path).map_err(|_| reason::NOT_A_REPLAY)?;
        read_reader_counted(&mut file, match_id)
    }

    /// The preview of a seekable demo reader, without mapping the file.
    pub fn read_reader<R: IoRead + Seek>(r: &mut R, match_id: u64) -> Result<Preview, Failure> {
        read_reader_counted(r, match_id).map(|(p, _)| p)
    }

    /// [`read_reader`], and what it cost.
    pub fn read_reader_counted<R: IoRead + Seek>(
        r: &mut R,
        match_id: u64,
    ) -> Result<(Preview, Read), Failure> {
        let mut d = Demo::open(r)?;
        let signon = d.signon()?;
        let h = decode_header(&signon)?;
        let dir = h.game_directory.unwrap_or_default();
        if !dir.contains("citadel") {
            return Err(reason::NOT_A_REPLAY);
        }
        let build = content_build(&dir);
        let server_start = h.server_start_tick.unwrap_or(0).max(0);
        let result = match d.light(&signon, server_start) {
            Ok(end) => end,
            Err(_) => {
                // Spliced reads failed on this demo: stream forward from the start (never mmap).
                d.read.whole_file = true;
                whole(d.r, server_start, &mut d.read.bytes)?
            }
        };
        let preview = Preview {
            match_id,
            start_time: 0,
            duration_s: result.duration_s,
            game_mode: result.game_mode,
            winner: winner_name(result.winner),
            teams: teams(&result.players),
            build,
        };
        Ok((preview, d.read))
    }

    fn decode_header(signon: &[u8]) -> Result<CDemoFileHeader, Failure> {
        let h = signon
            .get(16..)
            .and_then(header)
            .filter(|h| h.cmd == cmd::FILE_HEADER)
            .ok_or(reason::NOT_A_REPLAY)?;
        let start = 16usize.checked_add(h.len).ok_or(reason::NOT_A_REPLAY)?;
        let end = start
            .checked_add(h.size as usize)
            .ok_or(reason::NOT_A_REPLAY)?;
        let body = signon.get(start..end).ok_or(reason::NOT_A_REPLAY)?;
        CDemoFileHeader::decode(
            &body_of(h, body, MAX_HEADER_BYTES).ok_or(reason::NOT_A_REPLAY)?[..],
        )
        .map_err(|_| reason::NOT_A_REPLAY)
    }

    /// Maximum decompressed size of `CDemoFileHeader` or `CDemoFileInfo`.
    pub(crate) const MAX_HEADER_BYTES: usize = 1 << 20;
    /// Maximum decompressed size of `CDemoFullPacket`.
    const MAX_FULL_PACKET_BYTES: usize = 64 << 20;

    /// Snappy-decompress `raw` only when its declared uncompressed length is within `max` and
    /// fallible allocation succeeds.
    pub(crate) fn decompress_capped(raw: &[u8], max: usize) -> Option<Vec<u8>> {
        let len = snap::raw::decompress_len(raw).ok()?;
        if len > max {
            return None;
        }
        let mut out = Vec::new();
        out.try_reserve_exact(len).ok()?;
        out.resize(len, 0);
        let written = snap::raw::Decoder::new().decompress(raw, &mut out).ok()?;
        out.truncate(written);
        Some(out)
    }

    fn body_of(h: Header, raw: &[u8], max: usize) -> Option<Vec<u8>> {
        if h.compressed {
            decompress_capped(raw, max)
        } else if raw.len() <= max {
            let mut out = Vec::new();
            out.try_reserve_exact(raw.len()).ok()?;
            out.extend_from_slice(raw);
            Some(out)
        } else {
            None
        }
    }

    /// A full packet's body: it decompresses within the cap and decodes, with a string table and a packet.
    pub(super) fn full_packet_ok(raw: &[u8]) -> bool {
        decompress_capped(raw, MAX_FULL_PACKET_BYTES)
            .and_then(|b| CDemoFullPacket::decode(&b[..]).ok())
            .is_some_and(|f| f.string_table.is_some() && f.packet.is_some())
    }

    struct Demo<'a, R> {
        r: &'a mut R,
        len: u64,
        /// Where the stream ends: the `DEM_FileInfo` command (from the file's header).
        info_at: u64,
        read: Read,
        /// The file's tail read so far: `tail` holds bytes `[tail_at, info_at)`.
        tail: Vec<u8>,
        tail_at: u64,
    }

    /// The match's end, from the entities.
    struct End {
        players: Vec<EndPlayer>,
        winner: i64,
        game_mode: i64,
        duration_s: u32,
    }

    impl<'a, R: IoRead + Seek> Demo<'a, R> {
        fn open(r: &'a mut R) -> Result<Demo<'a, R>, Failure> {
            let len = r.seek(SeekFrom::End(0)).map_err(|_| reason::NOT_A_REPLAY)?;
            r.seek(SeekFrom::Start(0))
                .map_err(|_| reason::NOT_A_REPLAY)?;
            let mut head = [0u8; 16];
            r.read_exact(&mut head).map_err(|_| reason::NOT_A_REPLAY)?;
            if &head[..8] != crate::DEM_MAGIC {
                return Err(reason::NOT_A_REPLAY);
            }
            let info_at = u64::from(u32::from_le_bytes([head[8], head[9], head[10], head[11]]));
            // A file still being written has no file info yet (0) or a short tail.
            if info_at < 16 || info_at >= len {
                return Err(reason::CORRUPT);
            }
            Ok(Demo {
                r,
                len,
                info_at,
                read: Read {
                    bytes: 16,
                    whole_file: false,
                },
                tail: Vec::new(),
                tail_at: info_at,
            })
        }

        fn read_at(&mut self, at: u64, n: usize) -> Result<Vec<u8>, Failure> {
            let mut buf = vec![0u8; n];
            self.r
                .seek(SeekFrom::Start(at))
                .map_err(|_| reason::CORRUPT)?;
            self.r.read_exact(&mut buf).map_err(|_| reason::CORRUPT)?;
            self.read.bytes += n as u64;
            Ok(buf)
        }

        /// The playback ticks in `DEM_FileInfo` (the recording's length).
        fn playback_ticks(&mut self) -> Result<i32, Failure> {
            let n = (self.len - self.info_at).min(4096) as usize;
            let b = self.read_at(self.info_at, n)?;
            let h = header(&b)
                .filter(|h| h.cmd == cmd::FILE_INFO)
                .ok_or(reason::CORRUPT)?;
            let end = h.len.checked_add(h.size as usize).ok_or(reason::CORRUPT)?;
            let body = b.get(h.len..end).ok_or(reason::CORRUPT)?;
            let info = CDemoFileInfo::decode(
                &body_of(h, body, MAX_HEADER_BYTES).ok_or(reason::CORRUPT)?[..],
            )
            .map_err(|_| reason::CORRUPT)?;
            info.playback_ticks
                .filter(|t| *t > 0)
                .ok_or(reason::CORRUPT)
        }

        /// The file from its start through `DEM_SyncTick`: header, signon packets, send tables,
        /// class info, string tables.
        fn signon(&mut self) -> Result<Vec<u8>, Failure> {
            let info_end = usize::try_from(self.info_at).unwrap_or(usize::MAX);
            let mut b = vec![0u8; 16];
            b.copy_from_slice(&self.read_at(0, 16)?);
            self.read.bytes -= 16;
            let mut at = 16usize;
            loop {
                let need_header = at.checked_add(16).ok_or(reason::NOT_A_REPLAY)?;
                if b.len() < need_header && b.len() < info_end {
                    let more = (256 << 10).min(info_end.saturating_sub(b.len()));
                    if more == 0 || b.len() > MAX_SIGNON {
                        return Err(reason::NOT_A_REPLAY);
                    }
                    let next = self.read_at(b.len() as u64, more)?;
                    b.extend_from_slice(&next);
                    continue;
                }
                if at >= b.len() {
                    return Err(reason::NOT_A_REPLAY);
                }
                let h = header(&b[at..]).ok_or(reason::NOT_A_REPLAY)?;
                let end = at
                    .checked_add(h.len)
                    .and_then(|v| v.checked_add(h.size as usize))
                    .ok_or(reason::NOT_A_REPLAY)?;
                if h.cmd == cmd::STOP || end > MAX_SIGNON {
                    return Err(reason::NOT_A_REPLAY);
                }
                if b.len() < end {
                    let next = self.read_at(b.len() as u64, end - b.len())?;
                    b.extend_from_slice(&next);
                }
                if h.cmd == cmd::SYNC_TICK {
                    b.truncate(end);
                    return Ok(b);
                }
                at = end;
            }
        }

        /// The latest full packet before `before` (an offset in the file that is a command
        /// boundary): its offset and tick. Reads the tail back a chunk at a time.
        fn full_packet_before(&mut self, before: u64) -> Result<(u64, i32), Failure> {
            loop {
                let target = (before - self.tail_at) as usize;
                // Only the bytes read since the last miss are new candidates, but a candidate's
                // walk runs to `before`, so the whole tail is searched (cheap: header walks).
                if let Some((p, tick)) = last_full_packet(&self.tail, 0, target, full_packet_ok) {
                    return Ok((self.tail_at + p as u64, tick));
                }
                if self.tail_at <= 16 || (self.info_at - self.tail_at) as usize > MAX_BACK {
                    return Err(reason::PARSE_FAILED);
                }
                let n = CHUNK.min((self.tail_at - 16) as usize);
                let mut more = self.read_at(self.tail_at - n as u64, n)?;
                more.extend_from_slice(&self.tail);
                self.tail = more;
                self.tail_at -= n as u64;
            }
        }

        /// The stream bytes `[from, to)` of the tail, reading back further if needed.
        fn tail_slice(&mut self, from: u64, to: u64) -> Result<&[u8], Failure> {
            if from < self.tail_at {
                let mut more = self.read_at(from, (self.tail_at - from) as usize)?;
                more.extend_from_slice(&self.tail);
                self.tail = more;
                self.tail_at = from;
            }
            Ok(&self.tail[(from - self.tail_at) as usize..(to - self.tail_at) as usize])
        }

        /// The spliced read (the module's doc).
        fn light(&mut self, signon: &[u8], server_start: i32) -> Result<End, Failure> {
            let ticks = self.playback_ticks()?;
            let (last, last_tick) = self.full_packet_before(self.info_at)?;
            let info_at = self.info_at;
            // The last full packet on to the end of the stream.
            let to_end = splice(signon, self.tail_slice(last, info_at)?);
            let at_last = decode(to_end, i32::MAX, server_start, true)?;
            if at_last.first_winner || at_last.end.winner <= 0 {
                // The winner came after the last full packet (or never): this is the end.
                return Ok(at_last.end);
            }
            // The win was before it: play forward from the full packet before the win.
            let won = at_last
                .update_tick
                .checked_sub(server_start)
                .ok_or(reason::PARSE_FAILED)?;
            if won <= 0 || won > last_tick || won > ticks {
                return Err(reason::PARSE_FAILED);
            }
            let mut before = last;
            let (from, _) = loop {
                let (p, t) = self.full_packet_before(before)?;
                if t <= won {
                    break (p, t);
                }
                before = p;
            };
            let segment = splice(signon, self.tail_slice(from, last)?);
            let to_win = decode(segment, won.saturating_add(1), server_start, true)?;
            if to_win.end.winner <= 0 {
                return Err(reason::PARSE_FAILED);
            }
            Ok(to_win.end)
        }
    }

    /// The signon, then stream bytes from a full packet on, as one demo for boon. The header's
    /// offsets (file info, spawn groups) don't hold in it: zero (absent).
    fn splice(signon: &[u8], stream: &[u8]) -> Vec<u8> {
        let mut b = Vec::with_capacity(signon.len() + stream.len());
        b.extend_from_slice(signon);
        b[8..16].fill(0);
        b.extend_from_slice(stream);
        b
    }

    struct Decoded {
        end: End,
        /// The first tick decoded (the full packet) had no winner and a later one did.
        first_winner: bool,
        /// The rules' `m_nMatchClockUpdateTick` at the end (the server tick of the win, once won).
        update_tick: i32,
    }

    /// Pre-resolved serializer keys for the preview's three classes.
    struct Keys {
        team: Option<u64>,
        pawn_of: Option<u64>,
        hero: Option<u64>,
        pawn_hero: Option<u64>,
        kills: Option<u64>,
        souls: Option<u64>,
        winning_team: Option<u64>,
        game_mode: Option<u64>,
        clock_update_tick: Option<u64>,
        total_paused_ticks: Option<u64>,
        game_paused: Option<u64>,
        pause_start_tick: Option<u64>,
        game_start_time: Option<u64>,
    }

    impl Keys {
        fn new(serializers: &boon::SerializerContainer) -> Self {
            let field =
                |class: &str, p: &str| serializers.get(class).and_then(|s| s.resolve_field_key(p));
            Self {
                team: field(CONTROLLER, "m_iTeamNum"),
                pawn_of: field(CONTROLLER, "m_hPawn"),
                hero: field(CONTROLLER, "m_PlayerDataGlobal.m_nHeroID"),
                pawn_hero: field(PAWN, "m_CCitadelHeroComponent.m_spawnedHero.m_nHeroID"),
                kills: field(CONTROLLER, "m_PlayerDataGlobal.m_iPlayerKills"),
                souls: field(CONTROLLER, "m_PlayerDataGlobal.m_iGoldNetWorth"),
                winning_team: field(RULES, "m_pGameRules.m_iWinningTeam"),
                game_mode: field(RULES, "m_pGameRules.m_eGameMode"),
                clock_update_tick: field(RULES, "m_pGameRules.m_nMatchClockUpdateTick"),
                total_paused_ticks: field(RULES, "m_pGameRules.m_nTotalPausedTicks"),
                game_paused: field(RULES, "m_pGameRules.m_bGamePaused"),
                pause_start_tick: field(RULES, "m_pGameRules.m_nPauseStartTick"),
                game_start_time: field(RULES, "m_pGameRules.m_flGameStartTime"),
            }
        }
    }

    /// Play the spliced demo from its full packet to `end_tick` (exclusive) or its end. With
    /// `stop_at_win`, the state is taken on the first tick with a winner.
    fn decode(
        demo: Vec<u8>,
        end_tick: i32,
        server_start: i32,
        stop_at_win: bool,
    ) -> Result<Decoded, Failure> {
        let parser = Parser::from_bytes(demo);
        let start = parser
            .full_packet_offsets()
            .map_err(|_| reason::PARSE_FAILED)?
            .first()
            .map(|o| o.0)
            .ok_or(reason::PARSE_FAILED)?;
        let classes: HashSet<&str> = [CONTROLLER, PAWN, RULES].into_iter().collect();
        let mut out: Option<Decoded> = None;
        let mut keys: Option<Keys> = None;
        let mut first = true;
        let mut no_winner_first = false;
        let mut done = false;
        parser
            .decode_segment(Some(start), end_tick, &classes, |ctx| {
                if done {
                    return;
                }
                let k = keys.get_or_insert_with(|| Keys::new(ctx.serializers()));
                let (end, update_tick) = state(ctx, k, server_start);
                if first {
                    no_winner_first = end.winner <= 0;
                    first = false;
                }
                let won = end.winner > 0;
                let mode = end.game_mode;
                let prev_mode = out.as_ref().map_or(0, |o| o.end.game_mode);
                out = Some(Decoded {
                    end: End {
                        game_mode: if mode == 0 { prev_mode } else { mode },
                        ..end
                    },
                    first_winner: no_winner_first && won,
                    update_tick,
                });
                if stop_at_win && won {
                    done = true;
                }
            })
            .map_err(|_| reason::PARSE_FAILED)?;
        let d = out.ok_or(reason::PARSE_FAILED)?;
        if d.end.players.is_empty() {
            return Err(reason::PARSE_FAILED);
        }
        Ok(d)
    }

    /// The players, the rules' winner, mode and clock on this tick.
    fn state(ctx: &boon::Context, keys: &Keys, server_start: i32) -> (End, i32) {
        let ents = ctx.entities();
        let mut players = Vec::new();
        let mut end = End {
            players: Vec::new(),
            winner: 0,
            game_mode: 0,
            duration_s: 0,
        };
        let mut update_tick = 0;
        for (_, e) in ents.iter() {
            match e.class_name.as_ref() {
                CONTROLLER => {
                    let mut hero_id = e.get_i64(keys.hero).max(0) as u32;
                    if hero_id == 0 {
                        hero_id = e
                            .get_handle(keys.pawn_of)
                            .and_then(|h| ents.get_by_handle(h))
                            .filter(|p| p.class_name.as_ref() == PAWN)
                            .map_or(0, |p| p.get_i64(keys.pawn_hero).max(0) as u32);
                    }
                    players.push(EndPlayer {
                        index: e.index,
                        team: e.get_i64(keys.team),
                        hero_id,
                        kills: e.get_i64(keys.kills).clamp(0, u32::MAX.into()) as u32,
                        souls: e.get_i64(keys.souls).clamp(0, u32::MAX.into()) as u32,
                    });
                }
                RULES => {
                    end.winner = e.get_i64(keys.winning_team);
                    end.game_mode = e.get_i64(keys.game_mode);
                    update_tick = e.get_i64(keys.clock_update_tick) as i32;
                    let pause = crate::parse::Pause {
                        total: e.get_i64(keys.total_paused_ticks),
                        running: e.get_bool(keys.game_paused),
                        since: e.get_i64(keys.pause_start_tick),
                    };
                    let interval = f64::from(ctx.tick_interval());
                    let start = f64::from(e.get_f32(keys.game_start_time));
                    // As the timeline counts it: whole seconds before this tick, from the horn.
                    let now = crate::parse::server_clock(
                        i64::from(ctx.tick()) + i64::from(server_start),
                        pause,
                        interval,
                    ) - interval;
                    end.duration_s = if start > 0.0 {
                        (now - start).max(0.0) as u32
                    } else {
                        0
                    };
                }
                _ => {}
            }
        }
        end.players = players;
        (end, update_tick)
    }

    struct Counted<'a, R> {
        r: &'a mut R,
        bytes: &'a mut u64,
    }

    impl<R: IoRead> IoRead for Counted<'_, R> {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            let n = self.r.read(buf)?;
            *self.bytes += n as u64;
            Ok(n)
        }
    }

    /// Streamed forward pass from byte 0 when the tail full-packet splice cannot place the end.
    fn whole<R: IoRead + Seek>(
        r: &mut R,
        server_start: i32,
        bytes: &mut u64,
    ) -> Result<End, Failure> {
        let classes: HashSet<&str> = [CONTROLLER, PAWN, RULES].into_iter().collect();
        let mut full = false;
        loop {
            r.seek(SeekFrom::Start(0)).map_err(|_| reason::CORRUPT)?;
            let parser =
                StreamParser::new(Counted { r, bytes }).map_err(|_| reason::NOT_A_REPLAY)?;
            let initial_keys = (!full).then(|| Keys::new(parser.serializers()));
            let properties = if full { &[] } else { PROPERTIES };
            let mut out: Option<End> = None;
            let mut prev_mode = 0;
            let mut done = false;
            let run = parser.run_to_end_with_properties(&classes, properties, None, |ctx, _| {
                if done {
                    return;
                }
                let resolved;
                let keys = match &initial_keys {
                    Some(k) => k,
                    None => {
                        resolved = Keys::new(ctx.serializers());
                        &resolved
                    }
                };
                let (mut end, _) = state(ctx, keys, server_start);
                if end.game_mode == 0 {
                    end.game_mode = prev_mode;
                } else {
                    prev_mode = end.game_mode;
                }
                done = end.winner > 0;
                out = Some(end);
            });
            match run {
                Ok(()) => {
                    return out
                        .filter(|e| !e.players.is_empty())
                        .ok_or(reason::PARSE_FAILED);
                }
                Err(e) if e.is_schema_change() && !full => full = true,
                Err(_) => return Err(reason::PARSE_FAILED),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn varint(mut v: u32, out: &mut Vec<u8>) {
        loop {
            let b = (v & 0x7f) as u8;
            v >>= 7;
            if v == 0 {
                out.push(b);
                return;
            }
            out.push(b | 0x80);
        }
    }

    fn command(cmd: u32, tick: i32, body: &[u8], out: &mut Vec<u8>) -> usize {
        let at = out.len();
        varint(cmd, out);
        varint(tick as u32, out);
        varint(body.len() as u32, out);
        out.extend_from_slice(body);
        at
    }

    #[test]
    fn teams_are_amber_then_sapphire_with_slots_by_entity_index() {
        let p = |index, team, hero_id, kills, souls| EndPlayer {
            index,
            team,
            hero_id,
            kills,
            souls,
        };
        let players = [
            p(5, 3, 13, 4, 1000),
            p(2, 2, 7, 3, 900),
            p(1, 2, 65, 1, 500),
            p(9, 1, 0, 0, 0),
            p(4, 3, 0, 9, 9),
            p(3, 3, 6, 2, 700),
        ];
        let t = teams(&players);
        assert_eq!(
            t[0],
            PreviewTeam {
                team: "amber".into(),
                heroes: vec![[0, 65], [1, 7]],
                kills: 4,
                souls: 1400
            }
        );
        // The heroless controller (index 4) isn't a player: not in the kills or souls either.
        assert_eq!(
            t[1],
            PreviewTeam {
                team: "sapphire".into(),
                heroes: vec![[0, 6], [1, 13]],
                kills: 6,
                souls: 1700
            }
        );
        assert_eq!(winner_name(2).as_deref(), Some("amber"));
        assert_eq!(winner_name(3).as_deref(), Some("sapphire"));
        assert_eq!(winner_name(-1), None);
    }

    #[test]
    fn the_shape_is_the_servers() {
        let p = Preview {
            match_id: 7,
            start_time: 0,
            duration_s: 60,
            game_mode: 1,
            winner: None,
            teams: teams(&[]),
            build: None,
        };
        let json = serde_json::to_string(&p).expect("json");
        assert_eq!(
            json,
            r#"{"match_id":7,"start_time":0,"duration_s":60,"game_mode":1,"winner":null,"teams":[{"team":"amber","heroes":[],"kills":0,"souls":0},{"team":"sapphire","heroes":[],"kills":0,"souls":0}]}"#
        );
        let p = Preview {
            build: Some(6839),
            ..p
        };
        assert!(
            serde_json::to_string(&p)
                .expect("json")
                .ends_with(r#","build":6839}"#)
        );
    }

    #[test]
    fn headers_read_as_the_demo_writes_them() {
        let mut b = Vec::new();
        command(
            cmd::FULL_PACKET | cmd::COMPRESSED,
            172_801,
            &[1, 2, 3],
            &mut b,
        );
        assert_eq!(
            header(&b),
            Some(Header {
                cmd: 13,
                compressed: true,
                tick: 172_801,
                size: 3,
                len: 5
            })
        );
        assert_eq!(header(&[0x80, 0x80]), None);
        // −1 in the signon.
        let mut s = Vec::new();
        command(cmd::FILE_HEADER, -1, &[], &mut s);
        assert_eq!(header(&s).map(|h| h.tick), Some(-1));
        assert_eq!(header(&[60, 0, 0]), None, "not a Source 2 command");
    }

    /// A stream like a demo's tail: packets each tick, a full packet every 4 ticks, then Stop. A
    /// packet body holding the full packet's command byte mustn't be taken for one.
    #[test]
    fn the_last_full_packet_is_found_scanning_back_and_walking_forward() {
        let fp = (cmd::FULL_PACKET | cmd::COMPRESSED) as u8;
        let mut b = Vec::new();
        let mut fps = Vec::new();
        for tick in 0..20 {
            if tick % 4 == 1 {
                fps.push((
                    command(cmd::FULL_PACKET | cmd::COMPRESSED, tick, b"FULL", &mut b),
                    tick,
                ));
            }
            // A body that starts like a full packet header (77, tick, a small size).
            command(
                7 | cmd::COMPRESSED,
                tick,
                &[fp, tick as u8, 2, fp, 9, 1, 0, 0],
                &mut b,
            );
        }
        let stop = command(cmd::STOP, 20, &[], &mut b);
        let ok = |body: &[u8]| body == b"FULL";
        assert_eq!(last_full_packet(&b, 0, stop, ok), Some(fps[4]));
        // The one before it: walking onto the last one's offset.
        assert_eq!(last_full_packet(&b, 0, fps[4].0, ok), Some(fps[3]));
        assert_eq!(last_full_packet(&b, 0, fps[0].0, ok), None);
        // A body check that refuses everything finds nothing.
        assert_eq!(last_full_packet(&b, 0, stop, |_| false), None);
        assert!(walks_onto(&b, fps[2].0, stop));
        assert!(!walks_onto(&b, fps[2].0 + 1, stop));
    }

    #[test]
    fn a_walk_whose_ticks_go_back_is_not_the_stream() {
        let mut b = Vec::new();
        let a = command(7, 10, &[0], &mut b);
        command(7, 4, &[0], &mut b);
        let end = command(cmd::STOP, 11, &[], &mut b);
        assert!(!walks_onto(&b, a, end));
    }

    #[test]
    fn crafted_oversize_varints_do_not_overflow_in_walks_or_scans() {
        for bad_size in [u32::MAX, u32::MAX - 7] {
            // Prefix with 4 bytes so `from + h.len` is 11 (`4 + 7`), which would wrap past 0 on
            // 32-bit `usize` (`wasm32`) if added without `checked_add` when `size == u32::MAX - 7`.
            let mut b = vec![0u8; 4];
            let at = b.len();
            varint(cmd::FULL_PACKET | cmd::COMPRESSED, &mut b);
            varint(10, &mut b);
            varint(bad_size, &mut b);
            b.extend_from_slice(b"FULL");
            let stop = command(cmd::STOP, 20, &[], &mut b);

            assert!(!walks_onto(&b, at, stop));
            assert_eq!(
                last_full_packet(&b, 0, stop, |_| panic!("must not inspect oversize body")),
                None
            );
            assert!(!walks_onto(&b, 0, b.len() + 1));
            assert_eq!(last_full_packet(&b, 0, b.len() + 1, |_| true), None);
        }
    }
}

#[cfg(all(test, feature = "parse"))]
mod reader_tests {
    use super::*;
    use crate::{parse, reason};
    use boon_proto::proto::{
        CDemoClassInfo, CDemoFileHeader, CDemoFileInfo, CDemoFullPacket, CDemoPacket,
        CDemoSendTables, CDemoStringTables, CsvcMsgFlattenedSerializer, CsvcMsgPacketEntities,
        EDemoCommands, ProtoFlattenedSerializerFieldT, ProtoFlattenedSerializerT, SvcMessages,
        c_demo_class_info::ClassT,
    };
    use prost::Message;
    use std::io::Cursor;

    #[derive(Default)]
    struct Bits {
        bytes: Vec<u8>,
        pos: usize,
    }

    impl Bits {
        fn bit(&mut self, v: bool) {
            let byte = self.pos / 8;
            let bit = self.pos % 8;
            if byte == self.bytes.len() {
                self.bytes.push(0);
            }
            if v {
                self.bytes[byte] |= 1 << bit;
            }
            self.pos += 1;
        }

        fn bits(&mut self, v: u64, n: usize) {
            for i in 0..n {
                self.bit((v >> i) & 1 != 0);
            }
        }

        fn uvarint(&mut self, mut v: u32) {
            loop {
                let mut b = (v & 0x7f) as u8;
                v >>= 7;
                if v != 0 {
                    b |= 0x80;
                }
                self.bits(u64::from(b), 8);
                if v == 0 {
                    return;
                }
            }
        }

        fn ubitvar(&mut self, v: u32) {
            match v {
                0..=15 => self.bits(u64::from(v), 6),
                16..=255 => {
                    self.bits(u64::from((v & 15) | 16), 6);
                    self.bits(u64::from(v >> 4), 4);
                }
                _ => panic!("test ubitvar <= 255"),
            }
        }

        /// Sequential top-level fields `0..vals.len()`: `PLUS_ONE` (`0`) each, then `FINISH` (`1, 0`).
        fn fields(&mut self, vals: &[u32]) {
            for _ in vals {
                self.bit(false);
            }
            self.bit(true);
            self.bit(false);
            for &v in vals {
                self.uvarint(v);
            }
        }

        fn create_entity(
            &mut self,
            delta_index: u32,
            class_id: u64,
            class_bits: usize,
            vals: &[u32],
        ) {
            self.ubitvar(delta_index);
            self.bits(0b10, 2); // CMD_CREATE_DELETE | create
            self.bits(class_id, class_bits);
            self.bits(1, 17); // serial
            self.uvarint(0);
            self.fields(vals);
        }

        fn create_rules(
            &mut self,
            delta_index: u32,
            class_id: u64,
            class_bits: usize,
            vals: [u32; 3],
            start_s: f32,
        ) {
            self.ubitvar(delta_index);
            self.bits(0b10, 2);
            self.bits(class_id, class_bits);
            self.bits(1, 17);
            self.uvarint(0);
            for _ in 0..4 {
                self.bit(false);
            }
            self.bit(true);
            self.bit(false);
            for v in vals {
                self.uvarint(v);
            }
            self.bits(u64::from(start_s.to_bits()), 32);
        }

        fn update_rules(&mut self, delta_index: u32, vals: [u32; 3], start_s: f32) {
            self.ubitvar(delta_index);
            self.bits(0b00, 2);
            for _ in 0..4 {
                self.bit(false);
            }
            self.bit(true);
            self.bit(false);
            for v in vals {
                self.uvarint(v);
            }
            self.bits(u64::from(start_s.to_bits()), 32);
        }
    }

    fn varint(mut v: u32, out: &mut Vec<u8>) {
        loop {
            let b = (v & 0x7f) as u8;
            v >>= 7;
            if v == 0 {
                out.push(b);
                return;
            }
            out.push(b | 0x80);
        }
    }

    fn write_cmd(cmd: u32, tick: i32, body: &[u8], compressed: bool, out: &mut Vec<u8>) {
        let raw = if compressed {
            snap::raw::Encoder::new().compress_vec(body).expect("snap")
        } else {
            body.to_vec()
        };
        varint(cmd | if compressed { cmd::COMPRESSED } else { 0 }, out);
        varint(tick as u32, out);
        varint(raw.len() as u32, out);
        out.extend_from_slice(&raw);
    }

    /// Wrap `CsvcMsgPacketEntities` inside a Source 2 inner packet.
    fn packet_bytes(updated_entries: i32, entity_data: Vec<u8>) -> Vec<u8> {
        let msg = CsvcMsgPacketEntities {
            updated_entries: Some(updated_entries),
            entity_data: Some(entity_data),
            has_pvs_vis_bits_deprecated: Some(0),
            ..Default::default()
        }
        .encode_to_vec();
        let mut w = Bits::default();
        w.ubitvar(SvcMessages::SvcPacketEntities as u32);
        w.uvarint(msg.len() as u32);
        for b in msg {
            w.bits(u64::from(b), 8);
        }
        w.bytes
    }

    /// Build a synthetic Deadlock Source 2 demo in memory:
    /// - `with_full_packets`: emits `DEM_FullPacket` snapshots (exercises the spliced fast path,
    ///   including stepping back when a trailing full packet sits after the win).
    /// - `!with_full_packets`: emits only `DEM_Packet` updates (forces the streamed `StreamParser`
    ///   fallback over `Read + Seek`, zero `mmap`).
    fn synthetic_demo(with_full_packets: bool, trailing_post_win_fp: bool) -> Vec<u8> {
        let mut demo = Vec::from(crate::DEM_MAGIC);
        demo.extend_from_slice(&[0u8; 8]); // info_at filled at the end

        let hdr = CDemoFileHeader {
            game_directory: Some("/game/citadel_v6839".into()),
            server_start_tick: Some(100),
            ..Default::default()
        }
        .encode_to_vec();
        write_cmd(cmd::FILE_HEADER, 0, &hdr, false, &mut demo);

        let symbols: Vec<String> = [
            "CCitadelPlayerController",
            "CCitadelGameRulesProxy",
            "uint32",
            "float32",
            "simtime",
            "m_iTeamNum",
            "m_PlayerDataGlobal",
            "m_nHeroID",
            "m_iPlayerKills",
            "m_iGoldNetWorth",
            "m_pGameRules",
            "m_iWinningTeam",
            "m_eGameMode",
            "m_nMatchClockUpdateTick",
            "m_flGameStartTime",
        ]
        .into_iter()
        .map(String::from)
        .collect();
        let field = |ty, name, node, enc| ProtoFlattenedSerializerFieldT {
            var_type_sym: Some(ty),
            var_name_sym: Some(name),
            send_node_sym: node,
            var_encoder_sym: enc,
            ..Default::default()
        };
        let flat = CsvcMsgFlattenedSerializer {
            symbols,
            serializers: vec![
                ProtoFlattenedSerializerT {
                    serializer_name_sym: Some(0),
                    fields_index: vec![0, 1, 2, 3],
                    ..Default::default()
                },
                ProtoFlattenedSerializerT {
                    serializer_name_sym: Some(1),
                    fields_index: vec![4, 5, 6, 7],
                    ..Default::default()
                },
            ],
            fields: vec![
                field(2, 5, None, None),
                field(2, 7, Some(6), None),
                field(2, 8, Some(6), None),
                field(2, 9, Some(6), None),
                field(2, 11, Some(10), None),
                field(2, 12, Some(10), None),
                field(2, 13, Some(10), None),
                field(3, 14, Some(10), Some(4)),
            ],
            ..Default::default()
        };
        let mut st_data = vec![0u8];
        st_data.extend_from_slice(&flat.encode_to_vec());
        let send_tables = CDemoSendTables {
            data: Some(st_data),
        }
        .encode_to_vec();
        write_cmd(
            EDemoCommands::DemSendTables as u32,
            0,
            &send_tables,
            false,
            &mut demo,
        );

        // 2 classes (ids 0..=1) -> 1 class_id bit in pbdems2 (`ClassInfo::bits()`).
        let class_info = CDemoClassInfo {
            classes: vec![
                ClassT {
                    class_id: Some(0),
                    network_name: Some("CCitadelPlayerController".into()),
                    table_name: Some("CCitadelPlayerController".into()),
                },
                ClassT {
                    class_id: Some(1),
                    network_name: Some("CCitadelGameRulesProxy".into()),
                    table_name: Some("CCitadelGameRulesProxy".into()),
                },
            ],
        }
        .encode_to_vec();
        write_cmd(
            EDemoCommands::DemClassInfo as u32,
            0,
            &class_info,
            false,
            &mut demo,
        );
        write_cmd(cmd::SYNC_TICK, 0, &[], false, &mut demo);

        // Filler commands early in the match so fast-path `read.bytes` stays smaller than `len`.
        let filler = vec![0u8; 256 * 1024];
        for t in 1..=6 {
            write_cmd(
                EDemoCommands::DemCustomData as u32,
                t,
                &filler,
                false,
                &mut demo,
            );
        }

        // Snapshot at tick 1800 (server tick 1900, 60 s after game start at simtime tick 100):
        // entity 1 (Amber hero 6: 10 kills, 25000 souls), entity 2 (Sapphire hero 13: 8 kills,
        // 22000 souls), entity 3 (Rules: winner=0, mode=1, clock=1900, start=100 ticks).
        let snapshot = |winner: u32, souls_bonus: u32, clock: u32| {
            let mut e = Bits::default();
            e.create_entity(1, 0, 1, &[2, 6, 10, 25_000 + souls_bonus]);
            e.create_entity(0, 0, 1, &[3, 13, 8, 22_000 + souls_bonus]);
            e.create_rules(0, 1, 1, [winner, 1, clock], 4.0);
            packet_bytes(3, e.bytes)
        };

        let pre_win = snapshot(0, 0, 1900);
        if with_full_packets {
            let fp = CDemoFullPacket {
                string_table: Some(CDemoStringTables::default()),
                packet: Some(CDemoPacket {
                    data: Some(pre_win),
                }),
            }
            .encode_to_vec();
            write_cmd(cmd::FULL_PACKET, 1800, &fp, true, &mut demo);
        } else {
            let pkt = CDemoPacket {
                data: Some(pre_win),
            }
            .encode_to_vec();
            write_cmd(
                EDemoCommands::DemPacket as u32,
                1800,
                &pkt,
                false,
                &mut demo,
            );
        }

        // Win arrives at demo tick 1830 (server tick 1930 -> (1930 - 1) / 30.0 - 4.0 = 60 s):
        // update entity 3 (index 3 -> delta 3 from -1).
        let mut win_bits = Bits::default();
        win_bits.update_rules(3, [2, 1, 1930], 4.0);
        let win_pkt = CDemoPacket {
            data: Some(packet_bytes(1, win_bits.bytes)),
        }
        .encode_to_vec();
        write_cmd(
            EDemoCommands::DemPacket as u32,
            1830,
            &win_pkt,
            true,
            &mut demo,
        );

        if with_full_packets && trailing_post_win_fp {
            // Post-win full packet at tick 1890 where souls inflated by +999 after the win;
            // `light()` must step back to the tick-1800 full packet and read at the win (tick 1830).
            let post = snapshot(2, 999, 1930);
            let fp = CDemoFullPacket {
                string_table: Some(CDemoStringTables::default()),
                packet: Some(CDemoPacket { data: Some(post) }),
            }
            .encode_to_vec();
            write_cmd(cmd::FULL_PACKET, 1890, &fp, true, &mut demo);
        }

        write_cmd(cmd::STOP, 1900, &[], false, &mut demo);
        let info_at = demo.len() as u32;
        demo[8..12].copy_from_slice(&info_at.to_le_bytes());
        let info = CDemoFileInfo {
            playback_ticks: Some(1900),
            ..Default::default()
        }
        .encode_to_vec();
        write_cmd(cmd::FILE_INFO, 0, &info, false, &mut demo);
        demo
    }

    fn expected_preview(match_id: u64) -> Preview {
        Preview {
            match_id,
            start_time: 0,
            duration_s: 60,
            game_mode: 1,
            winner: Some("amber".into()),
            teams: vec![
                PreviewTeam {
                    team: "amber".into(),
                    heroes: vec![[0, 6]],
                    kills: 10,
                    souls: 25_000,
                },
                PreviewTeam {
                    team: "sapphire".into(),
                    heroes: vec![[0, 13]],
                    kills: 8,
                    souls: 22_000,
                },
            ],
            build: Some(6839),
        }
    }

    #[test]
    fn fast_path_and_streamed_fallback_agree_over_cursor_without_mmap() {
        let mut fast = synthetic_demo(false, false);
        assert_eq!(
            parse::header_reader(&mut Cursor::new(&fast)),
            Ok((6839, 100))
        );

        // 1. Spliced fast path over `Cursor<Vec<u8>>` (reads signon + tail chunk, skipping early filler).
        let spliced = synthetic_demo(true, false);
        let spliced_len = spliced.len() as u64;
        let (p_fast, r_fast) =
            read_reader_counted(&mut Cursor::new(spliced), 129_738_985).expect("fast preview");
        assert!(!r_fast.whole_file, "used spliced fast path");
        assert!(r_fast.bytes < spliced_len, "skipped middle filler");
        assert_eq!(p_fast, expected_preview(129_738_985));

        // 2. Post-win trailing full packet: steps back to pre-win full packet so post-win souls
        //    inflation (+999) is ignored.
        let step_back = synthetic_demo(true, true);
        let (p_back, r_back) =
            read_reader_counted(&mut Cursor::new(step_back), 129_738_985).expect("step-back");
        assert!(!r_back.whole_file);
        assert_eq!(p_back, expected_preview(129_738_985));

        // 3. Streamed `StreamParser` fallback over `Cursor<Vec<u8>>` when no `DEM_FullPacket` exists.
        let (p_stream, r_stream) =
            read_reader_counted(&mut Cursor::new(&fast), 129_738_985).expect("streamed fallback");
        assert!(r_stream.whole_file, "fell back to StreamParser");
        assert!(r_stream.bytes >= fast.len() as u64);
        assert_eq!(p_stream, p_fast);

        // 4. Rejects non-demo and live/incomplete demo headers cleanly.
        assert_eq!(
            read_reader(&mut Cursor::new(b"not a demo at all".to_vec()), 1),
            Err(reason::NOT_A_REPLAY)
        );
        fast[8..12].fill(0); // info_at == 0 (still recording)
        assert_eq!(read_reader(&mut Cursor::new(fast), 1), Err(reason::CORRUPT));
    }

    fn write_raw_cmd(cmd: u32, tick: i32, declared_size: u32, payload: &[u8], out: &mut Vec<u8>) {
        varint(cmd, out);
        varint(tick as u32, out);
        varint(declared_size, out);
        out.extend_from_slice(payload);
    }

    fn finish_demo(mut demo: Vec<u8>) -> Vec<u8> {
        write_cmd(cmd::STOP, 100, &[], false, &mut demo);
        let info_at = demo.len() as u32;
        demo[8..12].copy_from_slice(&info_at.to_le_bytes());
        let info = CDemoFileInfo {
            playback_ticks: Some(100),
            ..Default::default()
        }
        .encode_to_vec();
        write_cmd(cmd::FILE_INFO, 0, &info, false, &mut demo);
        demo
    }

    fn valid_signon() -> Vec<u8> {
        let base = synthetic_demo(false, false);
        let mut at = 16;
        loop {
            let h = header(&base[at..]).expect("cmd");
            let end = at + h.len + h.size as usize;
            if h.cmd == cmd::SYNC_TICK {
                let mut out = base[..end].to_vec();
                out[8..16].fill(0);
                return out;
            }
            at = end;
        }
    }

    #[test]
    fn crafted_varint_sizes_and_sync_tick_are_rejected_cleanly() {
        let valid_hdr = CDemoFileHeader {
            game_directory: Some("/game/citadel_v6839".into()),
            server_start_tick: Some(100),
            ..Default::default()
        }
        .encode_to_vec();

        for bad_size in [u32::MAX, u32::MAX - 7] {
            // 1. Oversize `FILE_HEADER`.
            let mut d = Vec::from(crate::DEM_MAGIC);
            d.extend_from_slice(&[0u8; 8]);
            write_raw_cmd(cmd::FILE_HEADER, 0, bad_size, &valid_hdr, &mut d);
            write_cmd(cmd::SYNC_TICK, 0, &[], false, &mut d);
            let d = finish_demo(d);
            assert_eq!(
                read_reader(&mut Cursor::new(d), 1),
                Err(reason::NOT_A_REPLAY)
            );

            // 2. Oversize `SYNC_TICK` (`u32::MAX` / `u32::MAX - 7`) must not bypass `MAX_SIGNON`
            //    or wrap on 32-bit `usize`.
            let mut d = Vec::from(crate::DEM_MAGIC);
            d.extend_from_slice(&[0u8; 8]);
            write_cmd(cmd::FILE_HEADER, 0, &valid_hdr, false, &mut d);
            write_raw_cmd(cmd::SYNC_TICK, 0, bad_size, &[], &mut d);
            let d = finish_demo(d);
            assert_eq!(
                read_reader(&mut Cursor::new(d), 1),
                Err(reason::NOT_A_REPLAY)
            );

            // 3. Oversize `FULL_PACKET` in the tail (tests both fast-path scan and StreamParser).
            let mut d = valid_signon();
            write_raw_cmd(
                cmd::FULL_PACKET | cmd::COMPRESSED,
                10,
                bad_size,
                &[0],
                &mut d,
            );
            let d = finish_demo(d);
            assert_eq!(
                read_reader(&mut Cursor::new(d), 1),
                Err(reason::PARSE_FAILED)
            );

            // 4. Oversize `FILE_INFO` at `info_at`: `playback_ticks` rejects cleanly as `CORRUPT`
            //    without overflow, and `read_reader` falls back to `StreamParser`.
            let mut d = synthetic_demo(true, false);
            let info_at = u32::from_le_bytes([d[8], d[9], d[10], d[11]]) as usize;
            d.truncate(info_at);
            write_raw_cmd(cmd::FILE_INFO, 0, bad_size, &[0], &mut d);
            let (p, r) = read_reader_counted(&mut Cursor::new(d), 1).expect("streamed fallback");
            assert!(r.whole_file);
            assert_eq!(p, expected_preview(1));
        }

        // 5. `SYNC_TICK` just past `MAX_SIGNON` (16 MiB) is rejected before returning.
        let mut over = Vec::from(crate::DEM_MAGIC);
        over.extend_from_slice(&[0u8; 8]);
        write_cmd(cmd::FILE_HEADER, 0, &valid_hdr, false, &mut over);
        write_raw_cmd(cmd::SYNC_TICK, 0, (16 << 20) + 1, &[0; 32], &mut over);
        let over = finish_demo(over);
        assert_eq!(
            read_reader(&mut Cursor::new(over), 1),
            Err(reason::NOT_A_REPLAY)
        );

        // 6. `SYNC_TICK` with non-zero size past the 256 KiB signon chunk but truncated at EOF
        //    is caught while reading missing bytes before returning on `SYNC_TICK`.
        let mut short_sync = Vec::from(crate::DEM_MAGIC);
        short_sync.extend_from_slice(&[0u8; 8]);
        write_cmd(cmd::FILE_HEADER, 0, &valid_hdr, false, &mut short_sync);
        write_raw_cmd(cmd::SYNC_TICK, 0, 512 * 1024, &[0; 64], &mut short_sync);
        let short_sync = finish_demo(short_sync);
        assert_eq!(
            read_reader(&mut Cursor::new(short_sync), 1),
            Err(reason::CORRUPT)
        );

        // 7. Signed `i32` arithmetic (`ctx.tick() + server_start` and `update_tick - server_start`)
        //    does not overflow when `server_start_tick == i32::MAX` or `update_tick` is negative.
        let extreme = synthetic_demo(true, true);
        // Replace `server_start_tick: 100` in the uncompressed `CDemoFileHeader` with `i32::MAX`:
        // rebuild header-to-end with `server_start_tick = i32::MAX` and `clock = (i32::MIN + 48) as u32`.
        let big_hdr = CDemoFileHeader {
            game_directory: Some("/game/citadel_v6839".into()),
            server_start_tick: Some(i32::MAX),
            ..Default::default()
        }
        .encode_to_vec();
        let old_h = header(&extreme[16..]).expect("hdr");
        let old_hdr_end = 16 + old_h.len + old_h.size as usize;
        let old_info_at =
            u32::from_le_bytes([extreme[8], extreme[9], extreme[10], extreme[11]]) as usize;
        let mut rebuilt = Vec::from(crate::DEM_MAGIC);
        rebuilt.extend_from_slice(&[0u8; 8]);
        write_cmd(cmd::FILE_HEADER, 0, &big_hdr, false, &mut rebuilt);
        let delta = rebuilt.len() as isize - old_hdr_end as isize;
        rebuilt.extend_from_slice(&extreme[old_hdr_end..]);
        let new_info_at = (old_info_at as isize + delta) as u32;
        rebuilt[8..12].copy_from_slice(&new_info_at.to_le_bytes());
        assert!(read_reader(&mut Cursor::new(rebuilt), 1).is_ok());

        // Also test `update_tick - server_start` underflow (`i32::MIN + 48 - 100`).
        let mut underflow = valid_signon();
        let mut e = Bits::default();
        e.create_entity(1, 0, 1, &[2, 6, 10, 25_000]);
        e.create_entity(0, 0, 1, &[3, 13, 8, 22_000]);
        e.create_rules(0, 1, 1, [2, 1, (i32::MIN + 48) as u32], 4.0);
        let fp = CDemoFullPacket {
            string_table: Some(CDemoStringTables::default()),
            packet: Some(CDemoPacket {
                data: Some(packet_bytes(3, e.bytes)),
            }),
        }
        .encode_to_vec();
        write_cmd(cmd::FULL_PACKET, 50, &fp, true, &mut underflow);
        let underflow = finish_demo(underflow);
        assert!(read_reader(&mut Cursor::new(underflow), 1).is_ok());
    }

    #[test]
    fn snappy_bomb_is_rejected_without_huge_allocation() {
        // 5-byte Snappy varint header declaring `u32::MAX` (~4 GiB) uncompressed length.
        const BOMB: [u8; 5] = [0xff, 0xff, 0xff, 0xff, 0x0f];
        assert_eq!(snap::raw::decompress_len(&BOMB), Ok(u32::MAX as usize));
        assert_eq!(decompress_capped(&BOMB, MAX_HEADER_BYTES), None);
        assert!(!reader::full_packet_ok(&BOMB));

        // 1. Compressed `FILE_HEADER` carrying the 5-byte Snappy bomb.
        let mut d = Vec::from(crate::DEM_MAGIC);
        d.extend_from_slice(&[0u8; 8]);
        write_raw_cmd(
            cmd::FILE_HEADER | cmd::COMPRESSED,
            0,
            BOMB.len() as u32,
            &BOMB,
            &mut d,
        );
        write_cmd(cmd::SYNC_TICK, 0, &[], false, &mut d);
        let d = finish_demo(d);
        assert_eq!(
            read_reader(&mut Cursor::new(d), 1),
            Err(reason::NOT_A_REPLAY)
        );

        // 2. Compressed `FULL_PACKET` and compressed `FILE_INFO` carrying the 5-byte Snappy bomb.
        let mut d = valid_signon();
        write_raw_cmd(
            cmd::FULL_PACKET | cmd::COMPRESSED,
            10,
            BOMB.len() as u32,
            &BOMB,
            &mut d,
        );
        write_cmd(cmd::STOP, 20, &[], false, &mut d);
        let info_at = d.len() as u32;
        d[8..12].copy_from_slice(&info_at.to_le_bytes());
        write_raw_cmd(
            cmd::FILE_INFO | cmd::COMPRESSED,
            0,
            BOMB.len() as u32,
            &BOMB,
            &mut d,
        );
        assert_eq!(
            read_reader(&mut Cursor::new(d), 1),
            Err(reason::PARSE_FAILED)
        );
    }
}

/// Against a real replay, never committed: `MAPCRO_REPLAY=/path/to/<id>.dem cargo test -p
/// mapcro-replay --release preview -- --ignored --nocapture`. On 129738985 it's the summary's
/// numbers (kills 39/35, souls 352,176/332,070) and the timeline's (2,640 s, the same heroes by slot).
#[cfg(all(test, feature = "parse"))]
mod real {
    #[test]
    #[ignore = "needs a local replay: MAPCRO_REPLAY"]
    fn a_real_replay_reads_from_its_signon_and_last_minute() {
        let dem =
            std::path::PathBuf::from(std::env::var_os("MAPCRO_REPLAY").expect("set MAPCRO_REPLAY"));
        let id: u64 = dem
            .file_stem()
            .and_then(|s| s.to_str())
            .and_then(|s| s.parse().ok())
            .expect("<match id>.dem");
        let started = std::time::Instant::now();
        let (p, read) = super::read_counted(&dem, id).expect("reads");
        let len = std::fs::metadata(&dem).expect("meta").len();
        eprintln!(
            "{:?}, {} of {} bytes: {}",
            started.elapsed(),
            read.bytes,
            len,
            serde_json::to_string(&p).expect("json")
        );
        assert!(!read.whole_file);
        assert!(read.bytes < len / 10);
        assert_eq!(p.teams.len(), 2);
        if id == 129_738_985 {
            assert_eq!(
                (p.duration_s, p.winner.as_deref(), p.game_mode, p.build),
                (2640, Some("amber"), 1, Some(6839))
            );
            assert_eq!(
                p.teams
                    .iter()
                    .map(|t| (t.kills, t.souls, t.heroes.len()))
                    .collect::<Vec<_>>(),
                [(39, 352_176, 6), (35, 332_070, 6)]
            );
        }
    }
}
