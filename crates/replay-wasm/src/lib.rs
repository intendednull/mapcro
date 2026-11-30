//! Browser-side Deadlock `.dem` parser (`crates/replay-wasm`).
//!
//! Runs inside a dedicated Web Worker (`web/src/player/wasmWorker.ts`), streaming slices of a
//! local `File` via `FileReaderSync` through a 1 MiB chunked [`std::io::Read`] adapter into
//! [`mapcro_replay::parse::observe_stream`] -> [`mapcro_replay::derive::derive`] -> JSON bytes.
//! Zero C, filesystem, mmap, or wall-clock dependencies.

use mapcro_replay::reason;
use std::cell::RefCell;
use std::io::{self, Read};
use std::rc::Rc;
use wasm_bindgen::JsCast;
use wasm_bindgen::prelude::*;

/// Maximum bytes requested per JS `read_chunk` call (1 MiB).
pub const CHUNK_BYTES: u32 = 1024 * 1024;

/// Largest exact integer representable in IEEE-754 `f64` (`Number.MAX_SAFE_INTEGER = 2^53 - 1`).
const MAX_SAFE_INTEGER: u64 = (1u64 << 53) - 1;

/// Map any internal failure string to one of the exact error codes `web/src/player/notice.ts`
/// handles for replay parses.
pub fn reason_code(why: &str) -> &'static str {
    match why {
        reason::NOT_A_REPLAY => reason::NOT_A_REPLAY,
        reason::OLD_MAP => reason::OLD_MAP,
        reason::BRAWL => reason::BRAWL,
        reason::UNSUPPORTED_MODE => reason::UNSUPPORTED_MODE,
        reason::CORRUPT => reason::CORRUPT,
        reason::TOO_LARGE => reason::TOO_LARGE,
        _ => reason::PARSE_FAILED,
    }
}

/// Convert a JS `number` (`f64`) byte count or ID into an exact `u64`.
pub fn exact_u64(value: f64) -> Option<u64> {
    if !value.is_finite() || value < 0.0 || value > MAX_SAFE_INTEGER as f64 || value.fract() != 0.0
    {
        return None;
    }
    Some(value as u64)
}

/// Integer percentage `0..=100` for `consumed` of `total` bytes.
pub fn progress_pct(consumed: u64, total: u64) -> u8 {
    if total == 0 {
        return 100;
    }
    let clamped = consumed.min(total);
    ((u128::from(clamped) * 100) / u128::from(total)) as u8
}

/// Error from the underlying chunk callback.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChunkError {
    /// Callback threw or returned more bytes than requested.
    ReadFailed,
}

struct StreamState<F, P> {
    read_chunk: F,
    on_progress: P,
    last_pct: Option<u8>,
    fault: Option<&'static str>,
}

impl<F, P> StreamState<F, P>
where
    P: FnMut(u8),
{
    fn report_progress(&mut self, pct: u8) {
        let clamped = pct.min(100);
        if self.last_pct != Some(clamped) {
            self.last_pct = Some(clamped);
            (self.on_progress)(clamped);
        }
    }
}

/// Bounded `std::io::Read` adapter pulling at most `chunk_cap` bytes at a time from a callback.
pub struct ChunkReader<F, P> {
    state: Rc<RefCell<StreamState<F, P>>>,
    total_bytes: u64,
    chunk_cap: u32,
    offset: u64,
    consumed: u64,
    buf: Vec<u8>,
    pos: usize,
    filled: usize,
}

impl<F, P> ChunkReader<F, P> {
    fn new(state: Rc<RefCell<StreamState<F, P>>>, total_bytes: u64, chunk_cap: u32) -> Self {
        let cap = chunk_cap.max(1);
        let init_len = total_bytes.min(u64::from(cap)) as usize;
        Self {
            state,
            total_bytes,
            chunk_cap: cap,
            offset: 0,
            consumed: 0,
            buf: vec![0u8; init_len],
            pos: 0,
            filled: 0,
        }
    }
}

impl<F, P> Read for ChunkReader<F, P>
where
    F: FnMut(u64, u32, &mut [u8]) -> Result<usize, ChunkError>,
    P: FnMut(u8),
{
    fn read(&mut self, dst: &mut [u8]) -> io::Result<usize> {
        if dst.is_empty() {
            return Ok(0);
        }
        if self.pos == self.filled {
            if self.offset >= self.total_bytes {
                return Ok(0);
            }
            let rem = self.total_bytes - self.offset;
            let want = rem.min(u64::from(self.chunk_cap)) as u32;
            let want_usize = want as usize;
            if self.buf.len() < want_usize {
                self.buf.resize(want_usize, 0);
            }
            let got = {
                let mut st = self.state.borrow_mut();
                match (st.read_chunk)(self.offset, want, &mut self.buf[..want_usize]) {
                    Ok(n) if n > want_usize => {
                        st.fault = Some(reason::CORRUPT);
                        return Err(io::Error::other("chunk callback exceeded requested length"));
                    }
                    Ok(0) => {
                        st.fault = Some(reason::CORRUPT);
                        return Err(io::Error::new(
                            io::ErrorKind::UnexpectedEof,
                            "demo file shrank while reading",
                        ));
                    }
                    Ok(n) => n,
                    Err(ChunkError::ReadFailed) => {
                        st.fault = Some(reason::CORRUPT);
                        return Err(io::Error::other("chunk callback failed"));
                    }
                }
            };
            self.offset += got as u64;
            self.pos = 0;
            self.filled = got;
        }
        let n = dst.len().min(self.filled - self.pos);
        dst[..n].copy_from_slice(&self.buf[self.pos..self.pos + n]);
        self.pos += n;
        self.consumed += n as u64;
        let pct = progress_pct(self.consumed, self.total_bytes);
        self.state.borrow_mut().report_progress(pct);
        Ok(n)
    }
}

/// Pure Rust entry point used by both [`parse_demo`] (WASM) and native unit tests.
pub fn parse_with<F, P>(
    total_bytes: u64,
    match_id: u64,
    chunk_cap: u32,
    read_chunk: F,
    on_progress: P,
) -> Result<Vec<u8>, &'static str>
where
    F: FnMut(u64, u32, &mut [u8]) -> Result<usize, ChunkError>,
    P: FnMut(u8),
{
    let state = Rc::new(RefCell::new(StreamState {
        read_chunk,
        on_progress,
        last_pct: None,
        fault: None,
    }));
    if total_bytes > 0 {
        state.borrow_mut().report_progress(0);
    }
    let open = {
        let state = Rc::clone(&state);
        move || {
            state.borrow_mut().fault = None;
            Ok(ChunkReader::new(Rc::clone(&state), total_bytes, chunk_cap))
        }
    };
    let parsed = mapcro_replay::parse::observe_stream(open, match_id).and_then(|obs| {
        let tl = mapcro_replay::derive::derive(&obs, mapcro_replay::map::current())
            .map_err(|e| e.reason())?;
        serde_json::to_vec(&tl).map_err(|_| reason::PARSE_FAILED)
    });
    let fault = state.borrow().fault;
    let bytes = parsed.map_err(|why| reason_code(fault.unwrap_or(why)))?;
    if bytes.len() as u64 > mapcro_replay::timeline::MAX_BYTES {
        return Err(reason::TOO_LARGE);
    }
    state.borrow_mut().report_progress(100);
    Ok(bytes)
}

/// Stream-parse a local `.dem` via `read_chunk(offset: f64, len: u32) -> Uint8Array` and emit
/// throttled integer percentages `0..=100` to `on_progress(pct: u32)`.
///
/// Returns the serialized `Timeline` JSON bytes, or throws a short reason string matching
/// `web/src/player/notice.ts` (`not_a_replay`, `old_map`, `brawl`, `unsupported_mode`, `corrupt`,
/// `too_large`, `parse_failed`).
#[wasm_bindgen]
pub fn parse_demo(
    total_bytes: f64,
    match_id: f64,
    read_chunk: &js_sys::Function,
    on_progress: &js_sys::Function,
) -> Result<Vec<u8>, JsValue> {
    let total = exact_u64(total_bytes).ok_or_else(|| JsValue::from_str(reason::NOT_A_REPLAY))?;
    let id = exact_u64(match_id).ok_or_else(|| JsValue::from_str(reason::PARSE_FAILED))?;
    parse_with(
        total,
        id,
        CHUNK_BYTES,
        |offset, len, dst| {
            let val = read_chunk
                .call2(
                    &JsValue::NULL,
                    &JsValue::from_f64(offset as f64),
                    &JsValue::from(len),
                )
                .map_err(|_| ChunkError::ReadFailed)?;
            let arr = val
                .dyn_into::<js_sys::Uint8Array>()
                .map_err(|_| ChunkError::ReadFailed)?;
            let got = arr.byte_length() as usize;
            if got > dst.len() {
                return Err(ChunkError::ReadFailed);
            }
            if got > 0 {
                arr.copy_to(&mut dst[..got]);
            }
            Ok(got)
        },
        |pct| {
            let _ = on_progress.call1(&JsValue::NULL, &JsValue::from(u32::from(pct)));
        },
    )
    .map_err(JsValue::from_str)
}

#[cfg(test)]
mod tests {
    use super::*;
    use boon_proto::proto::{
        CDemoClassInfo, CDemoFileHeader, CDemoPacket, CDemoSendTables, CsvcMsgFlattenedSerializer,
        CsvcMsgPacketEntities, CsvcMsgServerInfo, EDemoCommands, ProtoFlattenedSerializerFieldT,
        ProtoFlattenedSerializerT, c_demo_class_info::ClassT,
    };
    use prost::Message;

    #[derive(Default)]
    struct Bits {
        bytes: Vec<u8>,
        bit_pos: usize,
    }

    impl Bits {
        fn push_bits(&mut self, value: u64, count: usize) {
            for bit in 0..count {
                let byte_idx = self.bit_pos / 8;
                let bit_idx = self.bit_pos % 8;
                if byte_idx == self.bytes.len() {
                    self.bytes.push(0);
                }
                if value & (1u64 << bit) != 0 {
                    self.bytes[byte_idx] |= 1 << bit_idx;
                }
                self.bit_pos += 1;
            }
        }

        fn push_bytes(&mut self, src: &[u8]) {
            for &b in src {
                self.push_bits(u64::from(b), 8);
            }
        }

        fn push_uvarint32(&mut self, mut value: u32) {
            loop {
                let mut b = (value & 0x7f) as u8;
                value >>= 7;
                if value != 0 {
                    b |= 0x80;
                }
                self.push_bits(u64::from(b), 8);
                if value == 0 {
                    return;
                }
            }
        }

        fn push_varint32(&mut self, value: i32) {
            let zigzag = ((value as u32) << 1) ^ ((value >> 31) as u32);
            self.push_uvarint32(zigzag);
        }

        fn push_ubitvar(&mut self, value: u32) {
            match value {
                0..=15 => self.push_bits(u64::from(value), 6),
                16..=255 => {
                    self.push_bits(u64::from((value & 15) | 16), 6);
                    self.push_bits(u64::from(value >> 4), 4);
                }
                _ => panic!("test ubitvar >= 256"),
            }
        }

        /// Packet message framing (`PacketMessageIter`): `ubitvar(msg_type)`, `uvarint32(len)`, raw payload bytes.
        fn push_svc_msg(&mut self, msg_type: u32, payload: &[u8]) {
            self.push_ubitvar(msg_type);
            self.push_uvarint32(payload.len() as u32);
            self.push_bytes(payload);
        }

        fn finish(self) -> Vec<u8> {
            self.bytes
        }
    }

    fn push_cmd(out: &mut Vec<u8>, cmd: EDemoCommands, tick: u64, body: &[u8]) {
        for v in [cmd as u64, tick, body.len() as u64] {
            prost::encoding::encode_varint(v, out);
        }
        out.extend_from_slice(body);
    }

    fn header_only_demo(game_directory: &str) -> Vec<u8> {
        let mut out = mapcro_replay::DEM_MAGIC.to_vec();
        out.extend_from_slice(&[0u8; 8]);
        let header = CDemoFileHeader {
            demo_file_stamp: "PBDEMS2".into(),
            game_directory: Some(game_directory.into()),
            ..Default::default()
        }
        .encode_to_vec();
        push_cmd(&mut out, EDemoCommands::DemFileHeader, 0, &header);
        push_cmd(&mut out, EDemoCommands::DemStop, 0, &[]);
        out
    }

    /// Demo with a schema command after signon (`DemSendTables` at tick 1), forcing
    /// `observe_stream` to catch `SCHEMA_CHANGED` and reopen the stream from offset 0.
    fn schema_changed_demo() -> Vec<u8> {
        let mut out = mapcro_replay::DEM_MAGIC.to_vec();
        out.extend_from_slice(&[0u8; 8]);
        let header = CDemoFileHeader {
            game_directory: Some("/srv/citadel_v6839/game/citadel".into()),
            ..Default::default()
        }
        .encode_to_vec();
        let tables = CDemoSendTables {
            data: Some(vec![0]),
        }
        .encode_to_vec();
        push_cmd(&mut out, EDemoCommands::DemFileHeader, 0, &header);
        push_cmd(&mut out, EDemoCommands::DemSendTables, 0, &tables);
        push_cmd(&mut out, EDemoCommands::DemClassInfo, 0, &[]);
        push_cmd(&mut out, EDemoCommands::DemSyncTick, 0, &[]);
        push_cmd(&mut out, EDemoCommands::DemSendTables, 1, &tables);
        push_cmd(&mut out, EDemoCommands::DemStop, 2, &[]);
        out
    }

    /// Build a complete, minimal Source 2 Deadlock `.dem` (~250 bytes) with `CCitadelGameRulesProxy`
    /// (`m_eGameMode`, `m_flGameStartTime`) and two `CCitadelPlayerController`s (Amber + Sapphire).
    fn minimal_match_demo(game_mode: i32, later_schema: bool) -> Vec<u8> {
        // Symbols:
        // 0: CCitadelGameRulesProxy
        // 1: CCitadelPlayerController
        // 2: m_pGameRules
        // 3: m_eGameMode
        // 4: m_flGameStartTime
        // 5: m_iTeamNum
        // 6: m_PlayerDataGlobal
        // 7: m_nHeroID
        // 8: int32
        // 9: float32
        let symbols = [
            "CCitadelGameRulesProxy",
            "CCitadelPlayerController",
            "m_pGameRules",
            "m_eGameMode",
            "m_flGameStartTime",
            "m_iTeamNum",
            "m_PlayerDataGlobal",
            "m_nHeroID",
            "int32",
            "float32",
        ]
        .map(String::from)
        .to_vec();
        let fields = vec![
            // Field 0: m_pGameRules.m_eGameMode (int32)
            ProtoFlattenedSerializerFieldT {
                var_type_sym: Some(8),
                var_name_sym: Some(3),
                send_node_sym: Some(2),
                ..Default::default()
            },
            // Field 1: m_pGameRules.m_flGameStartTime (float32, noscale)
            ProtoFlattenedSerializerFieldT {
                var_type_sym: Some(9),
                var_name_sym: Some(4),
                send_node_sym: Some(2),
                ..Default::default()
            },
            // Field 2: m_iTeamNum (int32)
            ProtoFlattenedSerializerFieldT {
                var_type_sym: Some(8),
                var_name_sym: Some(5),
                ..Default::default()
            },
            // Field 3: m_PlayerDataGlobal.m_nHeroID (int32)
            ProtoFlattenedSerializerFieldT {
                var_type_sym: Some(8),
                var_name_sym: Some(7),
                send_node_sym: Some(6),
                ..Default::default()
            },
        ];
        let flat = CsvcMsgFlattenedSerializer {
            serializers: vec![
                ProtoFlattenedSerializerT {
                    serializer_name_sym: Some(0),
                    fields_index: vec![0, 1],
                    ..Default::default()
                },
                ProtoFlattenedSerializerT {
                    serializer_name_sym: Some(1),
                    fields_index: vec![2, 3],
                    ..Default::default()
                },
            ],
            symbols,
            fields,
            ..Default::default()
        }
        .encode_to_vec();
        let mut send_data = Vec::new();
        prost::encoding::encode_varint(flat.len() as u64, &mut send_data);
        send_data.extend_from_slice(&flat);
        let send_tables = CDemoSendTables {
            data: Some(send_data),
        }
        .encode_to_vec();

        let class_info = CDemoClassInfo {
            classes: vec![
                ClassT {
                    class_id: Some(0),
                    network_name: Some("CCitadelGameRulesProxy".into()),
                    table_name: Some("CCitadelGameRulesProxy".into()),
                },
                ClassT {
                    class_id: Some(1),
                    network_name: Some("CCitadelPlayerController".into()),
                    table_name: Some("CCitadelPlayerController".into()),
                },
            ],
        }
        .encode_to_vec();

        // Huffman codes in Source 2's FieldPath table (`pbdems2` `FIELDOP_DESCRIPTORS`):
        // - `PlusOne` (op 0, weight 36271) = 1 bit `0`
        // - `FieldPathEncodeFinish` (op 39, weight 25474) = 2 bits `0b01`
        let emit_two_fields = |b: &mut Bits| {
            b.push_bits(0, 1); // PlusOne -> path [0]
            b.push_bits(0, 1); // PlusOne -> path [1]
            b.push_bits(0b01, 2); // FieldPathEncodeFinish
        };

        let mut ents = Bits::default();
        // Two classes (ids 0 and 1) -> `floor(log2(1)) + 1 = 1` class bit.
        let class_bits = 1usize;
        let serial_bits = 17usize;

        // Entity 0: CCitadelGameRulesProxy (delta=0 -> index 0, cmd=0b10 create, class=0)
        ents.push_ubitvar(0);
        ents.push_bits(0b10, 2);
        ents.push_bits(0, class_bits);
        ents.push_bits(1, serial_bits);
        ents.push_uvarint32(0);
        emit_two_fields(&mut ents);
        ents.push_varint32(game_mode);
        ents.push_bits(u64::from(1.0f32.to_bits()), 32);

        // Entity 1: CCitadelPlayerController Amber (delta=0 -> index 1, cmd=0b10 create, class=1)
        ents.push_ubitvar(0);
        ents.push_bits(0b10, 2);
        ents.push_bits(1, class_bits);
        ents.push_bits(2, serial_bits);
        ents.push_uvarint32(0);
        emit_two_fields(&mut ents);
        ents.push_varint32(2); // team 2 = Amber
        ents.push_varint32(1); // hero_id = 1

        // Entity 2: CCitadelPlayerController Sapphire (delta=0 -> index 2, cmd=0b10 create, class=1)
        ents.push_ubitvar(0);
        ents.push_bits(0b10, 2);
        ents.push_bits(1, class_bits);
        ents.push_bits(3, serial_bits);
        ents.push_uvarint32(0);
        emit_two_fields(&mut ents);
        ents.push_varint32(3); // team 3 = Sapphire
        ents.push_varint32(2); // hero_id = 2

        let server_info = CsvcMsgServerInfo {
            tick_interval: Some(1.0),
            ..Default::default()
        }
        .encode_to_vec();
        let packet_entities = CsvcMsgPacketEntities {
            updated_entries: Some(3),
            entity_data: Some(ents.finish()),
            has_pvs_vis_bits_deprecated: Some(0),
            ..Default::default()
        }
        .encode_to_vec();

        let mut signon_bits = Bits::default();
        // svc::SERVER_INFO = 40, svc::PACKET_ENTITIES = 55
        signon_bits.push_svc_msg(40, &server_info);
        signon_bits.push_svc_msg(55, &packet_entities);
        let signon_pkt = CDemoPacket {
            data: Some(signon_bits.finish()),
        }
        .encode_to_vec();
        let empty_pkt = CDemoPacket {
            data: Some(Vec::new()),
        }
        .encode_to_vec();

        let header = CDemoFileHeader {
            demo_file_stamp: "PBDEMS2".into(),
            game_directory: Some("/srv/citadel_v6839/game/citadel".into()),
            ..Default::default()
        }
        .encode_to_vec();

        let mut out = mapcro_replay::DEM_MAGIC.to_vec();
        out.extend_from_slice(&[0u8; 8]);
        push_cmd(&mut out, EDemoCommands::DemFileHeader, 0, &header);
        push_cmd(&mut out, EDemoCommands::DemSendTables, 0, &send_tables);
        push_cmd(&mut out, EDemoCommands::DemClassInfo, 0, &class_info);
        push_cmd(&mut out, EDemoCommands::DemSignonPacket, 0, &signon_pkt);
        push_cmd(&mut out, EDemoCommands::DemSyncTick, 0, &[]);
        if later_schema {
            push_cmd(&mut out, EDemoCommands::DemSendTables, 1, &send_tables);
        }
        push_cmd(&mut out, EDemoCommands::DemPacket, 1, &empty_pkt);
        push_cmd(&mut out, EDemoCommands::DemPacket, 2, &empty_pkt);
        push_cmd(&mut out, EDemoCommands::DemStop, 3, &[]);
        out
    }

    #[test]
    fn chunk_reader_streams_arbitrary_slice_sizes_and_stops_at_eof() {
        let payload: Vec<u8> = (0..10_000u32).map(|i| (i % 251) as u8).collect();
        let calls = RefCell::new(Vec::new());
        let progress = RefCell::new(Vec::new());
        let state = Rc::new(RefCell::new(StreamState {
            read_chunk: |offset: u64, len: u32, dst: &mut [u8]| {
                calls.borrow_mut().push((offset, len));
                let start = offset as usize;
                // Deliberately return smaller slices (up to 700 B) than requested (1024 B).
                let end = (start + (len as usize).min(700)).min(payload.len());
                let n = end - start;
                dst[..n].copy_from_slice(&payload[start..end]);
                Ok(n)
            },
            on_progress: |pct: u8| progress.borrow_mut().push(pct),
            last_pct: None,
            fault: None,
        }));
        let mut reader = ChunkReader::new(Rc::clone(&state), payload.len() as u64, 1024);
        let mut got = Vec::new();
        let mut scratch = [0u8; 333];
        loop {
            let n = reader.read(&mut scratch).expect("chunk read");
            if n == 0 {
                break;
            }
            got.extend_from_slice(&scratch[..n]);
        }
        // Subsequent reads at EOF return Ok(0) without invoking read_chunk again.
        let calls_before_eof = calls.borrow().len();
        assert_eq!(reader.read(&mut scratch).expect("eof"), 0);
        assert_eq!(calls.borrow().len(), calls_before_eof);
        assert_eq!(got, payload);
        let progress = progress.into_inner();
        assert_eq!(progress.last().copied(), Some(100));
        // Progress is strictly monotonic and deduplicated.
        assert!(progress.windows(2).all(|w| w[0] < w[1]));
    }

    #[test]
    fn exact_u64_handles_offsets_above_four_gib_and_rejects_bad_floats() {
        let five_gib: u64 = 5 * 1024 * 1024 * 1024;
        assert_eq!(exact_u64(0.0), Some(0));
        assert_eq!(exact_u64(five_gib as f64), Some(five_gib));
        assert_eq!(exact_u64(MAX_SAFE_INTEGER as f64), Some(MAX_SAFE_INTEGER));
        assert_eq!(exact_u64(-1.0), None);
        assert_eq!(exact_u64(1.5), None);
        assert_eq!(exact_u64(f64::NAN), None);
        assert_eq!(exact_u64(f64::INFINITY), None);
        assert_eq!(exact_u64((1u64 << 54) as f64), None);

        // Verify ChunkReader passes >4 GiB offsets intact in u64 without 32-bit truncation.
        let mut seen_offsets = Vec::new();
        let state = Rc::new(RefCell::new(StreamState {
            read_chunk: |offset: u64, len: u32, dst: &mut [u8]| {
                seen_offsets.push((offset, len));
                dst[..4].copy_from_slice(b"test");
                Ok(4)
            },
            on_progress: |_: u8| {},
            last_pct: None,
            fault: None,
        }));
        let mut reader = ChunkReader::new(state, five_gib + 4, CHUNK_BYTES);
        reader.offset = five_gib;
        let mut out = [0u8; 4];
        assert_eq!(reader.read(&mut out).expect("read above 4 GiB"), 4);
        assert_eq!(&out, b"test");
        assert_eq!(seen_offsets, vec![(five_gib, 4)]);
    }

    #[test]
    fn reason_codes_match_player_notice_table() {
        for (input, expected) in [
            ("not_a_replay", "not_a_replay"),
            ("old_map", "old_map"),
            ("brawl", "brawl"),
            ("unsupported_mode", "unsupported_mode"),
            ("corrupt", "corrupt"),
            ("too_large", "too_large"),
            ("parse_failed", "parse_failed"),
            ("timeout", "parse_failed"),
            ("anything_else", "parse_failed"),
        ] {
            assert_eq!(reason_code(input), expected);
        }
    }

    #[test]
    fn maps_header_and_corrupt_read_errors_and_reopens_on_schema_change() {
        let run = |bytes: &[u8]| {
            parse_with(
                bytes.len() as u64,
                129_738_985,
                64,
                |offset, len, dst| {
                    let s = offset as usize;
                    let e = (s + len as usize).min(bytes.len());
                    dst[..e - s].copy_from_slice(&bytes[s..e]);
                    Ok(e - s)
                },
                |_| {},
            )
        };
        assert_eq!(run(b""), Err("not_a_replay"));
        assert_eq!(run(b"not a demo"), Err("not_a_replay"));
        assert_eq!(
            run(&header_only_demo("/srv/csgo/game")),
            Err("not_a_replay")
        );
        assert_eq!(
            run(&header_only_demo("/srv/citadel_v6683/game/citadel")),
            Err("old_map")
        );

        // Mid-read callback failure or unexpected file shrink surfaces `corrupt`.
        let full_header = header_only_demo("/srv/citadel_v6839/game/citadel");
        let old = &full_header[..full_header.len() - 3]; // strip DEM_Stop so StreamParser reads past it
        let shrunk = parse_with(
            (old.len() + 1024) as u64,
            1,
            32,
            |offset, len, dst| {
                let s = offset as usize;
                if s >= old.len() {
                    return Ok(0);
                }
                let e = (s + len as usize).min(old.len());
                dst[..e - s].copy_from_slice(&old[s..e]);
                Ok(e - s)
            },
            |_| {},
        );
        assert_eq!(shrunk, Err("corrupt"));

        let failed_cb = parse_with(
            128,
            1,
            32,
            |offset, _, dst| {
                if offset == 0 {
                    dst[..8].copy_from_slice(mapcro_replay::DEM_MAGIC);
                    Ok(8)
                } else {
                    Err(ChunkError::ReadFailed)
                }
            },
            |_| {},
        );
        assert_eq!(failed_cb, Err("corrupt"));

        // Schema change after signon resets offset to 0 and plays the second pass cleanly.
        let schema_demo = schema_changed_demo();
        let mut first_offsets = Vec::new();
        let res = parse_with(
            schema_demo.len() as u64,
            1,
            32,
            |offset, len, dst| {
                if offset == 0 {
                    first_offsets.push(offset);
                }
                let s = offset as usize;
                let e = (s + len as usize).min(schema_demo.len());
                dst[..e - s].copy_from_slice(&schema_demo[s..e]);
                Ok(e - s)
            },
            |_| {},
        );
        assert_eq!(
            first_offsets.len(),
            2,
            "SCHEMA_CHANGED must reopen at offset 0"
        );
        assert_eq!(res, Err("unsupported_mode"));
    }

    #[test]
    fn parses_minimal_valid_demo_and_maps_brawl_and_unsupported_modes() {
        let valid = minimal_match_demo(1, false);
        let mut pcts = Vec::new();
        let json = parse_with(
            valid.len() as u64,
            130_816_395,
            64,
            |offset, len, dst| {
                let s = offset as usize;
                let e = (s + len as usize).min(valid.len());
                dst[..e - s].copy_from_slice(&valid[s..e]);
                Ok(e - s)
            },
            |pct| pcts.push(pct),
        )
        .expect("minimal valid 6v6 demo parses");
        let tl =
            mapcro_replay::timeline::validate(&json).expect("server timeline::validate passes");
        assert_eq!(tl.match_id, 130_816_395);
        assert_eq!(tl.build, 6839);
        assert_eq!(tl.duration_s, 2);
        assert_eq!(tl.players.len(), 2);
        assert_eq!(pcts.first().copied(), Some(0));
        assert_eq!(pcts.last().copied(), Some(100));

        // Same minimal demo with a post-signon DemSendTables reopens at 0 and produces identical JSON.
        let valid_reopen = minimal_match_demo(1, true);
        let mut reopens = 0usize;
        let json2 = parse_with(
            valid_reopen.len() as u64,
            130_816_395,
            64,
            |offset, len, dst| {
                if offset == 0 {
                    reopens += 1;
                }
                let s = offset as usize;
                let e = (s + len as usize).min(valid_reopen.len());
                dst[..e - s].copy_from_slice(&valid_reopen[s..e]);
                Ok(e - s)
            },
            |_| {},
        )
        .expect("schema-changed valid 6v6 demo parses on second pass");
        assert_eq!(reopens, 2);
        assert_eq!(json2, json);

        // Street Brawl (mode 4) -> "brawl"; other mode -> "unsupported_mode".
        let brawl = minimal_match_demo(4, false);
        let brawl_res = parse_with(
            brawl.len() as u64,
            1,
            64,
            |offset, len, dst| {
                let s = offset as usize;
                let e = (s + len as usize).min(brawl.len());
                dst[..e - s].copy_from_slice(&brawl[s..e]);
                Ok(e - s)
            },
            |_| {},
        );
        assert_eq!(brawl_res, Err("brawl"));

        let custom = minimal_match_demo(9, false);
        let custom_res = parse_with(
            custom.len() as u64,
            1,
            64,
            |offset, len, dst| {
                let s = offset as usize;
                let e = (s + len as usize).min(custom.len());
                dst[..e - s].copy_from_slice(&custom[s..e]);
                Ok(e - s)
            },
            |_| {},
        );
        assert_eq!(custom_res, Err("unsupported_mode"));
    }
}
