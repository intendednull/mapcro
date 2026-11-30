//! boon reads a demo into per-second [`Obs`]. Field paths are the ones the exploration checked
//! on current demos (docs/research/replay-parsing-exploration.md §2–§7). Steam ids are never
//! read.

use crate::derive::{
    AbilityObs, BuffObs, CampSlot, CrateObs, DoorObs, DoorVisionObs, HealObs, HeroObs, KothObs,
    ObjKind, ObjObs, ObjState, Obs, PowerupObs, RejuvCount, RejuvObs, RejuvWhat, Sample,
    TrooperObs, UrnObs, VisionObs, ZipNode,
};
use crate::entity_index::{
    BREAKABLE, CONTROLLER, DOORWAY, HEAL, IDOL, IDOL_RETURN, K, KOTH, LiveEntities, OBJECTIVES,
    PAWN, PICKUP, PICKUP_MODIFIER, PawnMap, RULES, TEAM, TROOPER, ZIP_NODE,
};
use crate::{FIRST_CURRENT_BUILD, content_build, reason};
use boon::world_position;
use prost::Message;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::Read as _;
use std::path::Path;

/// The bridge buffs' pickup names (misc.vdata `*_powerup_pickup`) as `m_nSubclassID` carries
/// them: CUtlStringToken, MurmurHash2 of the name with seed 0x31415926 (checked by a test).
const BUFF_TOKENS: [(u32, &str); 4] = [
    (201_785_745, "gun"),
    (828_222_066, "survival"),
    (15_572_055, "casting"),
    (754_654_000, "movement"),
];
/// Sentinel `CHandle` value when `m_hLinkedDoorway` is unpaired.
const INVALID_HANDLE: u32 = 0x00FF_FFFF;
/// The urn moving less than this (world units) isn't a change worth a record.
const URN_MOVE: f32 = 64.0;
const CAMP_TIMES: &str = "m_pGameRules.m_vecNeutralCampNextSpawnTimes";
const CAMP_ORIGINS: &str = "m_pGameRules.m_vecNeutralCampTimerOrigins";
const CAMP_IS_MID: &str = "m_pGameRules.m_vecNeutralCampTimerIsMidBoss";
/// More slots than this isn't the map we know (52 on the current one).
const MAX_CAMP_SLOTS: usize = 64;
/// A team's own minimap feed: `m_vecFOWEntities`, one entry per tracked entity, with whether
/// the team sees it now (docs/research/replay-vision.md). Read here field by field: boon's
/// `replay_inputs::EnemyMinimap` also resolves Steam ids, which mapcro never reads.
const FOW: &str = "m_vecFOWEntities";
/// `m_eClass` of a hero pawn's entry.
const FOW_HERO: i64 = 1;
/// `m_eClass` of a `CCitadel_DoorwayPortal` entry (shared with other classes, so always matched
/// alongside a live `doors.active` entity index).
const FOW_DOORWAY: i64 = 88;
/// More entries than this isn't the feed we know (about 120 on 129738985).
const MAX_FOW: usize = 512;
const ORIGIN: &str = "CBodyComponent.m_skeletonInstance.m_vecOrigin";
/// A class without a skeleton (the urn's delivery points) has its origin on the body itself.
const BODY_ORIGIN: &str = "CBodyComponent";

/// A class's position and health keys.
#[derive(Clone, Copy, Default)]
struct Body {
    cell: [K; 3],
    vec: [K; 3],
    health: K,
    max_health: K,
    life: K,
    team: K,
    lane: K,
}

impl Body {
    fn of(ctx: &boon::Context, class: &str) -> Body {
        let skeleton = ctx
            .serializers()
            .get(class)
            .and_then(|s| s.resolve_field_key(&format!("{ORIGIN}.m_cellX")))
            .is_some();
        Body::at(ctx, class, if skeleton { ORIGIN } else { BODY_ORIGIN })
    }

    fn at(ctx: &boon::Context, class: &str, origin: &str) -> Body {
        let Some(s) = ctx.serializers().get(class) else {
            return Body::default();
        };
        let k = |p: &str| s.resolve_field_key(p);
        Body {
            cell: [
                k(&format!("{origin}.m_cellX")),
                k(&format!("{origin}.m_cellY")),
                k(&format!("{origin}.m_cellZ")),
            ],
            vec: [
                k(&format!("{origin}.m_vecX")),
                k(&format!("{origin}.m_vecY")),
                k(&format!("{origin}.m_vecZ")),
            ],
            health: k("m_iHealth"),
            max_health: k("m_iMaxHealth"),
            life: k("m_lifeState"),
            team: k("m_iTeamNum"),
            lane: k("m_iLane"),
        }
    }

    fn pos(&self, e: &boon::entity::Entity) -> [f32; 2] {
        let [x, y, _] = world_position(e, self.cell, self.vec);
        [x, y]
    }
}

struct Keys {
    pawn: Body,
    pawn_hero: K,
    pawn_respawn: K,
    ctrl_team: K,
    ctrl_pawn: K,
    ctrl_hero: K,
    ctrl_name: K,
    ctrl_net_worth: K,
    ctrl_level: K,
    ctrl_kills: K,
    ctrl_assists: K,
    /// `m_PlayerDataGlobal.m_vecStatViewerModifierValues`: its length, then per entry the source
    /// modifier, the value type and the value.
    stat_viewer: K,
    stat_viewer_entries: Vec<[K; 3]>,
    /// [`crate::timeline::pickup_sources`].
    pickup_sources: Vec<(u32, u32, usize)>,
    ult_trained: K,
    ult_start: K,
    ult_end: K,
    paused_ticks: K,
    game_paused: K,
    pause_start: K,
    game_start: K,
    winner: K,
    game_mode: K,
    patron_phase: K,
    koth_started: K,
    koth_loc: K,
    koth_team: K,
    koth_give_up: K,
    /// `m_vecTeamKothStates.{0,1}.m_flCaptureProgressFrac`: Amber's, Sapphire's.
    koth_progress: [K; 2],
    rejuv_count: [K; 2],
    koth: Body,
    pickup: Body,
    pickup_active: K,
    pickup_mod: Body,
    pickup_mod_active: K,
    pickup_mod_sub: K,
    trooper: Body,
    zip: Body,
    zip_lane: K,
    idol: Body,
    idol_return: Body,
    idol_return_off: K,
    doorway: Body,
    doorway_link: K,
    doorway_create: K,
    heal: Body,
    heal_active: K,
    breakable: Body,
    breakable_sub: K,
    camp_count: K,
    team_num: K,
    fow_count: K,
    /// Per camp slot: next spawn time, origin, is-mid-boss.
    camp: Vec<[K; 3]>,
    /// Indexed by `ObjKind as usize`.
    objectives: [Body; 6],
}

impl Keys {
    fn resolve(ctx: &boon::Context) -> Keys {
        let field = |class: &str, p: &str| {
            ctx.serializers()
                .get(class)
                .and_then(|s| s.resolve_field_key(p))
        };
        let mut objectives = [Body::default(); 6];
        for (class, kind) in OBJECTIVES {
            objectives[kind as usize] = Body::of(ctx, class);
        }
        Keys {
            pawn: Body::of(ctx, PAWN),
            pawn_hero: field(PAWN, "m_CCitadelHeroComponent.m_spawnedHero.m_nHeroID"),
            pawn_respawn: field(PAWN, "m_flRespawnTime"),
            ctrl_team: field(CONTROLLER, "m_iTeamNum"),
            ctrl_pawn: field(CONTROLLER, "m_hPawn"),
            ctrl_hero: field(CONTROLLER, "m_PlayerDataGlobal.m_nHeroID"),
            ctrl_name: field(CONTROLLER, "m_iszPlayerName"),
            ctrl_net_worth: field(CONTROLLER, "m_PlayerDataGlobal.m_iGoldNetWorth"),
            ctrl_level: field(CONTROLLER, "m_PlayerDataGlobal.m_iLevel"),
            ctrl_kills: field(CONTROLLER, "m_PlayerDataGlobal.m_iPlayerKills"),
            ctrl_assists: field(CONTROLLER, "m_PlayerDataGlobal.m_iPlayerAssists"),
            stat_viewer: field(CONTROLLER, STAT_VIEWER),
            stat_viewer_entries: (0..STAT_VIEWER_MAX)
                .map(|i| {
                    ["m_SourceModifierID", "m_eValType", "m_flValue"]
                        .map(|f| field(CONTROLLER, &format!("{STAT_VIEWER}.{i}.{f}")))
                })
                .collect(),
            pickup_sources: crate::timeline::pickup_sources(),
            ult_trained: field(CONTROLLER, "m_PlayerDataGlobal.m_bUltimateTrained"),
            ult_start: field(CONTROLLER, "m_PlayerDataGlobal.m_flUltimateCooldownStart"),
            ult_end: field(CONTROLLER, "m_PlayerDataGlobal.m_flUltimateCooldownEnd"),
            paused_ticks: field(RULES, "m_pGameRules.m_nTotalPausedTicks"),
            game_paused: field(RULES, "m_pGameRules.m_bGamePaused"),
            pause_start: field(RULES, "m_pGameRules.m_nPauseStartTick"),
            game_start: field(RULES, "m_pGameRules.m_flGameStartTime"),
            winner: field(RULES, "m_pGameRules.m_iWinningTeam"),
            game_mode: field(RULES, "m_pGameRules.m_eGameMode"),
            patron_phase: field("CNPC_Boss_Tier3", "m_ePhase"),
            koth_started: field(RULES, "m_pGameRules.m_timeKothCashInStarted"),
            koth_loc: field(RULES, "m_pGameRules.m_vKothCashInCurrentLocation"),
            koth_team: field(RULES, "m_pGameRules.m_nKothScoringTeam"),
            koth_give_up: field(RULES, "m_pGameRules.m_timeKothGiveUp"),
            koth_progress: [0, 1].map(|i| {
                field(
                    RULES,
                    &format!("m_pGameRules.m_vecTeamKothStates.{i}.m_flCaptureProgressFrac"),
                )
            }),
            rejuv_count: [
                field(RULES, "m_pGameRules.m_iAmberRejuvCount"),
                field(RULES, "m_pGameRules.m_iSapphireRejuvCount"),
            ],
            koth: Body::of(ctx, KOTH),
            pickup: Body::of(ctx, PICKUP),
            pickup_active: field(PICKUP, "m_bPowerupActive"),
            pickup_mod: Body::of(ctx, PICKUP_MODIFIER),
            pickup_mod_active: field(PICKUP_MODIFIER, "m_bActive"),
            pickup_mod_sub: field(PICKUP_MODIFIER, "m_nSubclassID"),
            trooper: Body::of(ctx, TROOPER),
            zip: Body::of(ctx, ZIP_NODE),
            zip_lane: field(ZIP_NODE, "m_iPrimaryLane"),
            idol: Body::of(ctx, IDOL),
            idol_return: Body::of(ctx, IDOL_RETURN),
            idol_return_off: field(IDOL_RETURN, "m_bDisabled"),
            doorway: Body::of(ctx, DOORWAY),
            doorway_link: field(DOORWAY, "m_hLinkedDoorway"),
            doorway_create: field(DOORWAY, "m_flCreateTime"),
            heal: Body::of(ctx, HEAL),
            heal_active: field(HEAL, "m_bActive"),
            breakable: Body::of(ctx, BREAKABLE),
            breakable_sub: field(BREAKABLE, "m_nSubclassID"),
            camp_count: field(RULES, CAMP_TIMES),
            team_num: field(TEAM, "m_iTeamNum"),
            fow_count: field(TEAM, FOW),
            camp: (0..MAX_CAMP_SLOTS)
                .map(|i| {
                    [
                        field(RULES, &format!("{CAMP_TIMES}.{i}")),
                        field(RULES, &format!("{CAMP_ORIGINS}.{i}")),
                        field(RULES, &format!("{CAMP_IS_MID}.{i}")),
                    ]
                })
                .collect(),
            objectives,
        }
    }
}

/// Deduplicates player names across 1 Hz samples, retaining the last non-empty `clean_name` per
/// controller index without allocating a `String` on unchanged seconds.
#[derive(Default)]
struct NameTracker {
    raw: HashMap<i32, Vec<u8>>,
    clean: BTreeMap<i32, String>,
}

impl NameTracker {
    fn observe(&mut self, id: i32, raw_bytes: Option<&[u8]>) {
        match raw_bytes {
            Some(bytes) => {
                if self
                    .raw
                    .get(&id)
                    .is_some_and(|prev| prev.as_slice() == bytes)
                {
                    return;
                }
                self.raw.insert(id, bytes.to_vec());
                let lossy = String::from_utf8_lossy(bytes);
                if let Some(name) = crate::timeline::clean_name(&lossy) {
                    self.clean.insert(id, name);
                }
            }
            None => {
                self.raw.remove(&id);
            }
        }
    }
}

/// Encodes per-entity objective states as change-only `(second, Option<ObjState>)` spans.
#[derive(Default)]
struct ObjTracker {
    by_ent: HashMap<(i32, u32), usize>,
    seen_gen: Vec<u32>,
    generation: u32,
    tracks: Vec<ObjObs>,
}

impl ObjTracker {
    fn sample(
        &mut self,
        sec: u32,
        ents: &boon::EntityContainer,
        k: &Keys,
        objectives: &[(i32, ObjKind)],
    ) {
        self.generation = self.generation.wrapping_add(1);
        let generation = self.generation;
        for &(idx, kind) in objectives {
            let Some(e) = ents.get(idx).filter(|e| e.active) else {
                continue;
            };
            let body = &k.objectives[kind as usize];
            let max_health =
                e.get_i64(body.max_health)
                    .clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32;
            if max_health == 0 {
                continue;
            }
            let ent = (e.index, e.serial);
            let state = ObjState {
                pos: body.pos(e),
                health: e
                    .get_i64(body.health)
                    .clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32,
                max_health,
                phase: if kind == ObjKind::Patron {
                    e.get_i64(k.patron_phase).clamp(-128, 127) as i8
                } else {
                    0
                },
            };
            let ti = *self.by_ent.entry(ent).or_insert_with(|| {
                let ti = self.tracks.len();
                self.tracks.push(ObjObs {
                    ent,
                    kind,
                    at: Vec::new(),
                });
                self.seen_gen.push(0);
                ti
            });
            self.seen_gen[ti] = generation;
            let at = &mut self.tracks[ti].at;
            let same = at
                .last()
                .and_then(|(_, prev)| *prev)
                .is_some_and(|prev| prev.same_bits(state));
            if !same {
                at.push((sec, Some(state)));
            }
        }
        for (ti, track) in self.tracks.iter_mut().enumerate() {
            if self.seen_gen[ti] != generation
                && track.at.last().is_some_and(|(_, prev)| prev.is_some())
            {
                track.at.push((sec, None));
            }
        }
    }
}

/// Why a demo can't become a timeline: one of [`reason`]'s codes.
pub type Failure = &'static str;

/// The demo's content build and server start tick, from its header alone (cheap: read before
/// the full parse, streamed without mapping the file).
pub fn header(path: &Path) -> Result<(u32, i32), Failure> {
    let mut f = std::fs::File::open(path).map_err(|_| reason::NOT_A_REPLAY)?;
    header_reader(&mut f)
}

/// [`header`] from any [`std::io::Read`], reading only the 16-byte header and `DEM_FileHeader`.
pub fn header_reader(r: &mut impl std::io::Read) -> Result<(u32, i32), Failure> {
    peek_header(r).map(|(h, _)| h)
}

/// A Deadlock demo's content build and server start tick from its `DEM_FileHeader`.
fn checked(header: boon_proto::proto::CDemoFileHeader) -> Result<(u32, i32), Failure> {
    let dir = header.game_directory.unwrap_or_default();
    if !dir.contains("citadel") {
        return Err(reason::NOT_A_REPLAY);
    }
    Ok((
        content_build(&dir).ok_or(reason::NOT_A_REPLAY)?,
        header.server_start_tick.unwrap_or(0).max(0),
    ))
}

/// Read the whole demo into one sample per game second, streamed from the file
/// ([`observe_stream`]).
pub fn observe(path: &Path, match_id: u64) -> Result<Obs, Failure> {
    observe_stream(|| std::fs::File::open(path), match_id)
}

/// [`observe`] over the memory-mapped file: boon's own index and run. The streamed parse gives
/// the same bytes (docs/research/parser-memory.md, "Streamed"); this stays for that check.
#[cfg(feature = "mmap")]
pub fn observe_mapped(path: &Path, match_id: u64) -> Result<Obs, Failure> {
    let (build, server_start) = header(path)?;
    if build < FIRST_CURRENT_BUILD {
        return Err(reason::OLD_MAP);
    }
    let parser = boon::Parser::from_file(path).map_err(|_| reason::NOT_A_REPLAY)?;
    let ability_classes = crate::parse_hero::ability_classes(&parser);
    observe_with(
        match_id,
        build,
        server_start,
        &ability_classes,
        |classes, properties, events, on_tick| {
            parser
                .run_to_end_with_properties(classes, properties, Some(events), on_tick)
                .map_err(|_| reason::PARSE_FAILED)
        },
    )
}

/// Read the whole demo front to back from `open()`'s reader, through a bounded buffer: no map
/// and no whole-file buffer (boon's vendored `StreamParser`, crates/vendor/VENDORED.md). The
/// header checks come from the stream's own `DEM_FileHeader`. `open` is called again only for a
/// demo whose schema changes after signon, which the property filter can't follow: that one is
/// played a second time with full decoding, as the mapped parse does from its index.
pub fn observe_stream<R: std::io::Read>(
    mut open: impl FnMut() -> std::io::Result<R>,
    match_id: u64,
) -> Result<Obs, Failure> {
    let mut full = false;
    loop {
        let mut reader = open().map_err(|_| reason::NOT_A_REPLAY)?;
        let ((build, server_start), read) = peek_header(&mut reader)?;
        if build < FIRST_CURRENT_BUILD {
            return Err(reason::OLD_MAP);
        }
        let parser = boon::StreamParser::new(std::io::Cursor::new(read).chain(reader))
            .map_err(|_| reason::NOT_A_REPLAY)?;
        let ability_classes =
            crate::parse_hero::ability_classes_of(parser.class_info(), parser.serializers());
        let mut schema_changed = false;
        let obs = observe_with(
            match_id,
            build,
            server_start,
            &ability_classes,
            |classes, properties, events, on_tick| {
                let properties = if full { &[] } else { properties };
                parser
                    .run_to_end_with_properties(classes, properties, Some(events), on_tick)
                    .map_err(|e| {
                        schema_changed = e.is_schema_change();
                        reason::PARSE_FAILED
                    })
            },
        );
        match obs {
            Err(_) if schema_changed && !full => full = true,
            obs => return obs,
        }
    }
}

/// The header checks on a stream's first command (`DEM_FileHeader`), before its signon is
/// parsed, as [`header`] does for a file. Returns the bytes it read, to be read again.
fn peek_header(r: &mut impl std::io::Read) -> Result<((u32, i32), Vec<u8>), Failure> {
    use crate::preview::{MAX_HEADER_BYTES, cmd, decompress_capped, header};
    // The file header (16 bytes) and up to the longest command header (three 5-byte varints).
    let mut read = Vec::with_capacity(16 + 15);
    r.take(16 + 15)
        .read_to_end(&mut read)
        .map_err(|_| reason::NOT_A_REPLAY)?;
    if read.len() < 16 {
        return Err(reason::NOT_A_REPLAY);
    }
    let h = header(&read[16..])
        .filter(|h| {
            read[..8] == *crate::DEM_MAGIC
                && h.cmd == cmd::FILE_HEADER
                && h.size <= MAX_HEADER_BYTES as u32
        })
        .ok_or(reason::NOT_A_REPLAY)?;
    let start = 16usize.checked_add(h.len).ok_or(reason::NOT_A_REPLAY)?;
    let end = start
        .checked_add(h.size as usize)
        .ok_or(reason::NOT_A_REPLAY)?;
    if read.len() < end {
        let have = read.len();
        read.resize(end, 0);
        r.read_exact(&mut read[have..])
            .map_err(|_| reason::NOT_A_REPLAY)?;
    }
    let raw = read.get(start..end).ok_or(reason::NOT_A_REPLAY)?;
    let raw = if h.compressed {
        decompress_capped(raw, MAX_HEADER_BYTES).ok_or(reason::NOT_A_REPLAY)?
    } else {
        raw.to_vec()
    };
    let header =
        boon_proto::proto::CDemoFileHeader::decode(&raw[..]).map_err(|_| reason::NOT_A_REPLAY)?;
    Ok((checked(header)?, read))
}

/// The callback a parse runs on every tick: the entities and the tick's collected messages.
pub type Run<'a> = dyn FnMut(&boon::Context, &[boon::GameEvent]) + 'a;

/// [`observe`] after the header checks. `run` plays the demo through the callback it's given,
/// with the class filter, the property filter and the message types to collect: in one run
/// over the mapped file here, or in several (docs/research/parser-memory.md, "the spliced
/// read"). `ability_classes` is [`crate::parse_hero::ability_classes`] for the demo.
pub fn observe_with(
    match_id: u64,
    build: u32,
    server_start: i32,
    ability_classes: &[String],
    run: impl FnOnce(
        &HashSet<&str>,
        &[(&str, &[&str])],
        &HashSet<u32>,
        &mut Run<'_>,
    ) -> Result<(), Failure>,
) -> Result<Obs, Failure> {
    let mut classes: HashSet<&str> = [
        CONTROLLER,
        PAWN,
        RULES,
        KOTH,
        PICKUP,
        PICKUP_MODIFIER,
        TROOPER,
        ZIP_NODE,
        IDOL,
        IDOL_RETURN,
        DOORWAY,
        TEAM,
        HEAL,
        BREAKABLE,
    ]
    .into_iter()
    .collect();
    classes.extend(OBJECTIVES.iter().map(|(c, _)| *c));
    // Format 7: the ability and item entities, for cooldowns and charges.
    classes.extend(ability_classes.iter().map(String::as_str));
    let mut live = LiveEntities::default();
    let mut pawns = PawnMap::default();
    let mut hero = crate::parse_hero::HeroTracker::new();
    let mut heights: HashMap<i32, u8> = HashMap::new();
    let mut keys: Option<Keys> = None;
    let mut seconds: Vec<Sample> = Vec::new();
    let mut names = NameTracker::default();
    let mut obj_tracker = ObjTracker::default();
    let mut over = false;
    let mut game_mode = 0;
    let mut winner = 0;
    // Ult casts arrive as user messages between samples; they go with the next sample.
    let mut casts: Vec<AbilityObs> = Vec::new();
    // Zipline nodes by entity index, in first-seen order; camp timers by slot.
    let mut zip_index: HashMap<i32, usize> = HashMap::new();
    let mut zip_nodes: Vec<ZipNode> = Vec::new();
    let mut camp_slots: Vec<CampSlot> = Vec::new();
    let mut urn: Vec<UrnObs> = Vec::new();
    let mut buffs: Vec<BuffObs> = Vec::new();
    let mut buff_state: BuffState = HashMap::new();
    let mut heals: Vec<HealObs> = Vec::new();
    let mut heal_state: HealState = HashMap::new();
    let mut crates: Vec<CrateObs> = Vec::new();
    let mut crate_state: HealState = HashMap::new();
    let mut rejuv: Vec<RejuvObs> = Vec::new();
    let mut rejuv_counts: Vec<RejuvCount> = Vec::new();
    let mut koth: Vec<KothObs> = Vec::new();
    let mut fow_keys: Vec<[K; 4]> = Vec::new();
    let mut seen_now: HashMap<i32, bool> = HashMap::new();
    let mut vision: Vec<VisionObs> = Vec::new();
    let mut doors = DoorTracker::default();
    let mut buff_scratch: Vec<Seen> = Vec::new();
    let mut door_scratch: Vec<DoorTick> = Vec::new();
    // Only the fields read are kept for the classes with many entities (docs/research/
    // parser-memory.md: 709 breakable props, ~200 troopers and 334 zipline nodes held 11 of the
    // 13 MB of entity state), and only the messages read are collected.
    let kept = [
        (
            TROOPER,
            kept_fields(&[
                "m_iHealth",
                "m_iMaxHealth",
                "m_lifeState",
                "m_iTeamNum",
                "m_iLane",
            ]),
        ),
        (BREAKABLE, kept_fields(&["m_nSubclassID"])),
        (ZIP_NODE, kept_fields(&["m_iTeamNum", "m_iPrimaryLane"])),
    ];
    let kept: Vec<(&str, Vec<&str>)> = kept
        .iter()
        .map(|(c, f)| (*c, f.iter().map(String::as_str).collect()))
        .collect();
    let properties: Vec<(&str, &[&str])> = kept.iter().map(|(c, f)| (*c, f.as_slice())).collect();
    let event_types: HashSet<u32> = [IMPORTANT_ABILITY_USED, REJUV_STATUS]
        .into_iter()
        .chain(crate::parse_hero::EVENT_TYPES)
        .collect();
    run(&classes, &properties, &event_types, &mut |ctx, events| {
        let k = keys.get_or_insert_with(|| Keys::resolve(ctx));
        live.sync(
            ctx.entities(),
            ctx.class_info(),
            ctx.serializers(),
            k.breakable_sub,
        );
        if !over {
            hero.modifiers(ctx);
        }
        for e in events
            .iter()
            .filter(|e| e.msg_type == IMPORTANT_ABILITY_USED)
        {
            if let Some(a) = ability_used(ctx, k, &e.payload) {
                casts.push(a);
            }
        }
        let rules = live.rules.first().and_then(|&i| ctx.entities().get(i));
        let Some(rules) = rules else { return };
        game_mode = match rules.get_i64(k.game_mode) {
            0 => game_mode,
            m => m,
        };
        // The match is over once it has a winner; the recording runs on for a while.
        if !over {
            winner = rules.get_i64(k.winner);
        }
        over |= winner > 0;
        if over {
            return;
        }
        // The game's clock (`GameTime_t`) counts server ticks, and the recording starts
        // `server_start_tick` into the server's life: checked against the metadata's death
        // and objective times, and its duration, on match 122134063 (journal 2026-11-07).
        let interval = f64::from(ctx.tick_interval());
        let start = f64::from(rules.get_f32(k.game_start));
        let pause = Pause {
            total: rules.get_i64(k.paused_ticks),
            running: rules.get_bool(k.game_paused),
            since: rules.get_i64(k.pause_start),
        };
        let now = server_clock(i64::from(ctx.tick() + server_start), pause, interval);
        let game = now - start;
        if start > 0.0 && game >= 0.0 {
            let dirty = live.take_dirty();
            let pawns_or_ctrls_dirty = dirty.controller || dirty.pawn;
            let pawns_changed = pawns.refresh(
                ctx.entities(),
                &live.controllers,
                k.ctrl_pawn,
                k.ctrl_team,
                pawns_or_ctrls_dirty,
                crate::parse_hero::MAX_SLOTS,
            );
            if dirty.rules {
                camp_timers(k, rules, game as f32, &mut camp_slots);
            }
            if dirty.idol || dirty.idol_return {
                urn_tick(ctx, k, &live, game as f32, &mut urn);
            }
            if dirty.pickup_mod {
                buff_tick(
                    ctx,
                    k,
                    &live.pickup_mods,
                    game as f32,
                    &mut buff_scratch,
                    &mut buff_state,
                    &mut buffs,
                );
            }
            if dirty.heal {
                heal_tick(
                    ctx,
                    k,
                    &live.heals,
                    game as f32,
                    &mut heal_state,
                    &mut heals,
                );
            }
            if dirty.tough_crate {
                crate_tick(
                    ctx,
                    k,
                    &live.tough_crates,
                    game as f32,
                    &mut crate_state,
                    &mut crates,
                );
            }
            for e in events.iter().filter(|e| e.msg_type == REJUV_STATUS) {
                rejuv.extend(rejuv_status(ctx, &pawns, game as f32, &e.payload));
            }
            if dirty.rules {
                rejuv_tick(k, rules, game as f32, &mut rejuv_counts);
            }
            koth_tick(k, rules, start, game, &mut koth);
            let doors_changed = if dirty.doorway {
                door_tick(
                    ctx,
                    k,
                    &live.doorways,
                    game as f32,
                    &mut door_scratch,
                    &mut doors,
                )
            } else {
                false
            };
            vision_tick(
                ctx,
                k,
                &mut live.teams,
                &pawns,
                pawns_changed || doors_changed,
                game as f32,
                &mut fow_keys,
                &mut seen_now,
                &mut vision,
                &mut doors,
                &mut |player, level| {
                    crate::parse_hero::height(
                        &mut hero.data,
                        &mut heights,
                        game as f32,
                        player,
                        level,
                    )
                },
            );
            hero.tick_indexed(
                ctx,
                events,
                &mut live,
                &pawns,
                pawns_or_ctrls_dirty,
                (game, start),
            );
        }
        if start <= 0.0
            || game < seconds.len() as f64
            || game > f64::from(crate::timeline::MAX_DURATION_S)
        {
            return;
        }
        obj_tracker.sample(seconds.len() as u32, ctx.entities(), k, &live.objectives);
        let mut s = sample(
            ctx,
            k,
            rules,
            &live,
            &mut names,
            now as f32,
            hero.rift_troopers(),
        );
        s.abilities = std::mem::take(&mut casts);
        s.zip_teams = zip_teams(ctx, k, &live.zip_nodes, &mut zip_index, &mut zip_nodes);
        // Fill every second up to this one (a gap in ticks repeats the sample).
        while (seconds.len() as f64) <= game {
            seconds.push(s.clone());
        }
    })?;
    // Close any doorways still live at match end.
    let end_s = seconds.len().saturating_sub(1) as f32;
    doors.close_open(end_s);
    // Nodes first seen after a sample was taken make earlier samples short: those hold.
    Ok(Obs {
        match_id,
        build,
        game_mode,
        winner,
        seconds,
        player_names: names.clean,
        objectives: obj_tracker.tracks,
        zip_nodes,
        camp_slots,
        urn,
        buffs,
        heals,
        crates,
        rejuv,
        rejuv_counts,
        koth,
        vision,
        doors: doors.raw,
        door_vision: doors.vision,
        hero_data: hero.finish(),
    })
}

/// `fields` and a body's origin (either layout: [`Body::of`]), for boon's property filter.
fn kept_fields(fields: &[&str]) -> Vec<String> {
    let origin = [ORIGIN, BODY_ORIGIN].into_iter().flat_map(|o| {
        [
            "m_cellX", "m_cellY", "m_cellZ", "m_vecX", "m_vecY", "m_vecZ",
        ]
        .map(|c| format!("{o}.{c}"))
    });
    origin
        .chain(fields.iter().map(|f| (*f).to_owned()))
        .collect()
}

/// The game rules' pause state on one tick.
#[derive(Clone, Copy, Default)]
pub(crate) struct Pause {
    /// `m_nTotalPausedTicks`: the ticks of the pauses that have ended (it only grows at an unpause).
    pub(crate) total: i64,
    /// `m_bGamePaused`.
    pub(crate) running: bool,
    /// `m_nPauseStartTick`: the server tick the running pause began.
    pub(crate) since: i64,
}

/// The server's `GameTime_t` clock, in seconds, at `server_tick`: pauses don't count. The
/// running pause isn't in the total yet (129738985: 0 throughout its 1,706-tick pause, then
/// 1,706), so it's counted from its start: the clock holds through a pause instead of running on
/// and jumping back at the unpause, which repeated the paused frame and lost as much match after.
pub(crate) fn server_clock(server_tick: i64, pause: Pause, interval: f64) -> f64 {
    let running = if pause.running && pause.since > 0 {
        (server_tick - pause.since).max(0)
    } else {
        0
    };
    (server_tick - pause.total - running) as f64 * interval
}

/// Every zipline node's team now, in `nodes` order; a node seen for the first time is added
/// (positions and lanes are static).
fn zip_teams(
    ctx: &boon::Context,
    k: &Keys,
    zip_indices: &[i32],
    index: &mut HashMap<i32, usize>,
    nodes: &mut Vec<ZipNode>,
) -> Vec<u8> {
    if zip_indices.is_empty() {
        return Vec::new();
    }
    let ents = ctx.entities();
    let mut seen: Vec<(usize, u8)> = Vec::with_capacity(zip_indices.len());
    for &idx in zip_indices {
        let Some(e) = ents.get(idx) else { continue };
        let i = *index.entry(e.index).or_insert_with(|| {
            nodes.push(ZipNode {
                lane: e.get_i64(k.zip_lane).clamp(-128, 127) as i8,
                pos: k.zip.pos(e),
            });
            nodes.len() - 1
        });
        seen.push((i, e.get_i64(k.zip.team).clamp(0, 255) as u8));
    }
    if seen.is_empty() {
        return Vec::new();
    }
    let mut teams = vec![0u8; nodes.len()];
    for (i, t) in seen {
        teams[i] = t;
    }
    teams
}

/// Record each camp slot's timer where it changed (exploration round 3).
fn camp_timers(k: &Keys, rules: &boon::entity::Entity, game: f32, slots: &mut Vec<CampSlot>) {
    let n = (rules.get_i64(k.camp_count).max(0) as usize).min(k.camp.len());
    for (i, [time, origin, mid]) in k.camp.iter().enumerate().take(n) {
        if slots.len() <= i {
            let o = rules.get_vector3(*origin);
            slots.push(CampSlot {
                origin: [o[0], o[1]],
                mid_boss: rules.get_bool(*mid),
                changes: Vec::new(),
            });
        }
        let v = rules.get_f32(*time);
        let slot = &mut slots[i];
        if slot.changes.last().is_none_or(|(_, last)| *last != v) {
            slot.changes.push((game, v));
        }
    }
}

/// Record the urn where it changes (exploration round 6). Picked up, the carrier is the carrying
/// team's nearest living hero to where the urn lay.
fn urn_tick(ctx: &boon::Context, k: &Keys, live: &LiveEntities, game: f32, out: &mut Vec<UrnObs>) {
    let ents = ctx.entities();
    let mut now = UrnObs {
        game,
        ..Default::default()
    };
    for &idx in &live.idols {
        if let Some(e) = ents.get(idx).filter(|e| e.active) {
            now.ground = Some(k.idol.pos(e));
            break;
        }
    }
    for &idx in &live.idol_returns {
        if let Some(e) = ents.get(idx).filter(|e| !e.get_bool(k.idol_return_off)) {
            now.delivery = Some(k.idol_return.pos(e));
            now.carrier_team = u8::try_from(e.get_i64(k.idol_return.team)).unwrap_or(0);
            break;
        }
    }
    let last = out.last().cloned().unwrap_or_default();
    let moved = match (last.ground, now.ground) {
        (Some(a), Some(b)) => (a[0] - b[0]).hypot(a[1] - b[1]) >= URN_MOVE,
        (a, b) => a.is_some() != b.is_some(),
    };
    if !moved
        && last.carrier_team == now.carrier_team
        && last.delivery.is_some() == now.delivery.is_some()
    {
        return;
    }
    now.carrier = if now.carrier_team > 0
        && now.ground.is_none()
        && last.carrier_team == now.carrier_team
        && last.ground.is_none()
    {
        last.carrier
    } else if matches!(now.carrier_team, 2 | 3) && now.ground.is_none() {
        let from = last.ground.or(out.iter().rev().find_map(|u| u.ground));
        from.and_then(|from| {
            nearest_hero(ctx, k, &live.controllers, i64::from(now.carrier_team), from)
        })
    } else {
        None
    };
    out.push(now);
}

/// Record each bridge powerup pickup where it changes (exploration round 7). Other pickups of the
/// class (the statues' permanent drops) carry other subclasses and are skipped.
fn buff_tick(
    ctx: &boon::Context,
    k: &Keys,
    pickup_mods: &[i32],
    game: f32,
    scratch: &mut Vec<Seen>,
    state: &mut BuffState,
    out: &mut Vec<BuffObs>,
) {
    let ents = ctx.entities();
    scratch.clear();
    for &idx in pickup_mods {
        let Some(e) = ents.get(idx) else { continue };
        let sub = e.get_i64(k.pickup_mod_sub) as u32;
        let Some(buff) = BUFF_TOKENS.iter().find(|(t, _)| *t == sub).map(|(_, b)| *b) else {
            continue;
        };
        scratch.push((
            e.index,
            buff,
            e.active && e.get_bool(k.pickup_mod_active),
            k.pickup_mod.pos(e),
        ));
    }
    buff_changes(scratch, game, state, out);
}

/// A bridge pickup as seen on a tick: its entity index, buff, whether it's up, and where.
type Seen = (i32, &'static str, bool, [f32; 2]);

/// Each tracked pickup's last state (active, buff) and where it is, by entity index.
type BuffState = HashMap<i32, (bool, &'static str, [f32; 2])>;

/// The pickups seen this tick (index, buff, active, position) against the last: each change is an
/// observation. One that's gone while up (deleted, or re-created at another index, instead of
/// turning inactive) was taken: observed inactive where it was, before this tick's changes, so a
/// re-created pickup's spawn still reads as one.
fn buff_changes(now: &[Seen], game: f32, state: &mut BuffState, out: &mut Vec<BuffObs>) {
    let mut gone: Vec<i32> = state
        .keys()
        .copied()
        .filter(|i| !now.iter().any(|n| n.0 == *i))
        .collect();
    gone.sort_unstable();
    for i in gone {
        if let Some((true, buff, pos)) = state.remove(&i) {
            out.push(BuffObs {
                game,
                pos,
                active: false,
                buff,
            });
        }
    }
    for &(i, buff, active, pos) in now {
        if state.insert(i, (active, buff, pos)).map(|(a, b, _)| (a, b)) != Some((active, buff)) {
            out.push(BuffObs {
                game,
                pos,
                active,
                buff,
            });
        }
    }
}

/// Each health pickup's last state by entity (index, serial): up or not, and where it came up
/// (taken, it flies to the hero before it goes inactive).
type HealState = HashMap<(i32, u32), (bool, [f32; 2])>;

/// Record each health pickup where it comes up or goes, at the spot it came up (exploration on
/// 129738985: a map pickup comes up at its spawner and is back 180 s after it's taken; the drops
/// come up elsewhere and are told apart by place in derive).
fn heal_tick(
    ctx: &boon::Context,
    k: &Keys,
    heals: &[i32],
    game: f32,
    state: &mut HealState,
    out: &mut Vec<HealObs>,
) {
    let ents = ctx.entities();
    for &idx in heals {
        let Some(e) = ents.get(idx) else { continue };
        up_down(
            (e.index, e.serial),
            e.active && e.get_bool(k.heal_active),
            || k.heal.pos(e),
            game,
            state,
            out,
        );
    }
}

/// Record each tough crate where it breaks (goes inactive) or is back (exploration on 129738985:
/// one entity per crate all match, inactive while broken, back 180 s later). `tough_crates` holds
/// only `CCitadel_BreakableProp` indices whose subclass matched `TOUGH_CRATE_TOKEN`.
fn crate_tick(
    ctx: &boon::Context,
    k: &Keys,
    tough_crates: &[i32],
    game: f32,
    state: &mut HealState,
    out: &mut Vec<CrateObs>,
) {
    let ents = ctx.entities();
    for &idx in tough_crates {
        let Some(e) = ents.get(idx) else { continue };
        up_down(
            (e.index, e.serial),
            e.active,
            || k.breakable.pos(e),
            game,
            state,
            out,
        );
    }
}

/// One entity's up or down now against its last state: a change is recorded at the spot it came
/// up (a taken pickup flies to the hero first), and one first seen down says nothing.
fn up_down(
    id: (i32, u32),
    active: bool,
    pos: impl Fn() -> [f32; 2],
    game: f32,
    state: &mut HealState,
    out: &mut Vec<HealObs>,
) {
    let last = state.get(&id).copied();
    if last.map(|(a, _)| a) == Some(active) {
        return;
    }
    let at = if active {
        pos()
    } else {
        last.map_or_else(&pos, |(_, at)| at)
    };
    state.insert(id, (active, at));
    if active || last.is_some() {
        out.push(HealObs {
            game,
            ent: id,
            pos: at,
            active,
        });
    }
}

/// `k_EUserMsg_RejuvStatus` (timers audit): the Rejuvenator taken (4, one per shard), a revive
/// used (5) or expired (6), for `user_team`.
const REJUV_STATUS: u32 = 350;

fn rejuv_status(
    ctx: &boon::Context,
    pawns: &PawnMap,
    game: f32,
    payload: &[u8],
) -> Option<RejuvObs> {
    let m = boon_proto::proto::CCitadelUserMsgRejuvStatus::decode(payload).ok()?;
    let what = match m.event_type? {
        4 => RejuvWhat::Taken,
        5 => RejuvWhat::Revive,
        6 => RejuvWhat::Expired,
        _ => return None,
    };
    let team = u8::try_from(m.user_team?).unwrap_or(0);
    let ents = ctx.entities();
    let pawn = m
        .player_pawn
        .and_then(|h| ents.get_by_handle(h))
        .filter(|p| p.class_name.as_ref() == PAWN);
    let player = pawn.and_then(|p| pawns.get(p.index).map(|(c_idx, _)| c_idx));
    Some(RejuvObs {
        game,
        what,
        team,
        player,
    })
}

/// Record the teams' Rejuvenator charges where either changes.
fn rejuv_tick(k: &Keys, rules: &boon::entity::Entity, game: f32, out: &mut Vec<RejuvCount>) {
    let [amber, sapphire] = k.rejuv_count.map(|f| rules.get_i64(f).clamp(0, 255) as u8);
    if out.last().map_or(amber != 0 || sapphire != 0, |l| {
        l.amber != amber || l.sapphire != sapphire
    }) {
        out.push(RejuvCount {
            game,
            amber,
            sapphire,
        });
    }
}

/// Sample the open rift's capture progress and give-up deadline on the
/// [`crate::timeline::CAPTURE_EVERY_DS`] grid, while a cash-in is open and running.
fn koth_tick(
    k: &Keys,
    rules: &boon::entity::Entity,
    start: f64,
    game: f64,
    out: &mut Vec<KothObs>,
) {
    let every = f64::from(crate::timeline::CAPTURE_EVERY_DS) / 10.0;
    let slot = (game / every).floor();
    if out
        .last()
        .is_some_and(|l| (f64::from(l.game) / every).round() >= slot)
    {
        return;
    }
    let cash_in = rules.get_f32(k.koth_started);
    if !(cash_in > 0.0 && cash_in.is_finite()) {
        return;
    }
    // FLT_MAX until it's set, 0 once captured. Its first tick open, the cash-in still holds the
    // last rift's progress (129738985: 99% and 100% at 19:51.61); the deadline is set, and the
    // progress reset, a tick later. Unset, it's not running: no sample.
    let g = f64::from(rules.get_f32(k.koth_give_up));
    if !(g > 0.0 && g < 1e9) {
        return;
    }
    let give_up = Some((g - start) as f32);
    let [amber, sapphire] = k.koth_progress.map(|f| rules.get_f32(f));
    out.push(KothObs {
        game: (slot * every) as f32,
        amber,
        sapphire,
        give_up,
    });
}

const STAT_VIEWER: &str = "m_PlayerDataGlobal.m_vecStatViewerModifierValues";
/// Stat-viewer entries read per controller: one per pickup kind and level plus Spirit Snatch and
/// the like (129738985: at most 14).
const STAT_VIEWER_MAX: usize = 64;

/// A controller's statue-pickup totals ([`crate::timeline::Player::pickups`] columns), from its
/// stat viewer; `None` when the vector isn't networked.
fn pickups(k: &Keys, e: &boon::entity::Entity) -> Option<[f32; 5]> {
    let n = usize::try_from(int(k.stat_viewer.and_then(|key| e.fields.get(&key)))?).ok()?;
    let mut out = [0.0f32; 5];
    for [src, kind, value] in k.stat_viewer_entries.iter().take(n) {
        let field = |f: &K| int(f.and_then(|key| e.fields.get(&key)));
        let (Some(src), Some(kind)) = (field(src), field(kind)) else {
            continue;
        };
        if let Some((_, _, column)) = k
            .pickup_sources
            .iter()
            .find(|(s, t, _)| i64::from(*s) == src && i64::from(*t) == kind)
        {
            out[*column] += e.get_f32(*value);
        }
    }
    Some(out)
}

/// A networked integer of any width (the FOW entry's fields are a mix of widths and a bool).
fn int(v: Option<&boon::FieldValue>) -> Option<i64> {
    use boon::FieldValue as F;
    match v? {
        F::I32(n) => Some(i64::from(*n)),
        F::U32(n) => Some(i64::from(*n)),
        F::I64(n) => Some(*n),
        F::U64(n) => i64::try_from(*n).ok(),
        F::Bool(b) => Some(i64::from(*b)),
        _ => None,
    }
}

/// One live `CCitadel_DoorwayPortal` entity tracked across ticks.
#[derive(Clone, Copy, Debug)]
struct ActiveDoor {
    seq: usize,
    serial: u32,
    create_time: f32,
    team: u8,
}

/// Live doorway state and accumulated observations for one demo parse.
#[derive(Default)]
struct DoorTracker {
    active: HashMap<i32, ActiveDoor>,
    raw: Vec<DoorObs>,
    seen_now: HashMap<usize, bool>,
    vision: Vec<DoorVisionObs>,
}

impl DoorTracker {
    fn close_open(&mut self, end_s: f32) {
        for a in self.active.drain().map(|(_, a)| a) {
            if self.raw[a.seq].end_s.is_none() {
                self.raw[a.seq].end_s = Some(end_s);
            }
        }
        self.seen_now.clear();
    }
}

/// One live `CCitadel_DoorwayPortal` observed on a single tick.
#[derive(Clone, Copy, Debug)]
struct DoorTick {
    index: i32,
    serial: u32,
    create_time: f32,
    team: u8,
    pos: [f32; 2],
    linked_ent: Option<i32>,
}

/// Read all active `CCitadel_DoorwayPortal` entities on this tick and advance [`DoorTracker`].
/// Returns `true` if `doors.active` changed (so `vision_tick` re-checks team feeds).
fn door_tick(
    ctx: &boon::Context,
    k: &Keys,
    doorways: &[i32],
    game: f32,
    scratch: &mut Vec<DoorTick>,
    doors: &mut DoorTracker,
) -> bool {
    let ents = ctx.entities();
    scratch.clear();
    for &idx in doorways {
        let Some(e) = ents.get(idx).filter(|e| e.active) else {
            continue;
        };
        let linked_ent = e
            .get_handle(k.doorway_link)
            .filter(|&h| h != INVALID_HANDLE)
            .map(|h| (h & boon::ENTITY_HANDLE_INDEX_MASK) as i32);
        scratch.push(DoorTick {
            index: e.index,
            serial: e.serial,
            create_time: e.get_f32(k.doorway_create),
            team: u8::try_from(e.get_i64(k.doorway.team)).unwrap_or(0),
            pos: k.doorway.pos(e),
            linked_ent,
        });
    }
    door_changes(scratch, game, doors)
}

/// Pure tick transition for `CCitadel_DoorwayPortal` entities: detects deletions, spawns (and
/// entity slot reuse via `serial` or `m_flCreateTime`), and links partners in a second pass so
/// same-tick spawn+link is completely independent of entity iteration order.
fn door_changes(now: &[DoorTick], game: f32, doors: &mut DoorTracker) -> bool {
    let mut active_changed = false;
    // 1. Deletions: entities that disappeared since the last tick.
    let mut gone: Vec<i32> = doors
        .active
        .keys()
        .copied()
        .filter(|idx| !now.iter().any(|d| d.index == *idx))
        .collect();
    gone.sort_unstable();
    for idx in gone {
        if let Some(a) = doors.active.remove(&idx) {
            doors.raw[a.seq].end_s = Some(game);
            doors.seen_now.remove(&a.seq);
            active_changed = true;
        }
    }
    // 2. Spawns and same-tick entity slot reuse.
    for d in now {
        let reused = doors.active.get(&d.index).is_some_and(|a| {
            a.serial != d.serial
                || (d.create_time > 0.0
                    && a.create_time > 0.0
                    && (a.create_time - d.create_time).abs() > 0.001)
        });
        if reused && let Some(old) = doors.active.remove(&d.index) {
            doors.raw[old.seq].end_s = Some(game);
            doors.seen_now.remove(&old.seq);
            active_changed = true;
        }
        doors.active.entry(d.index).or_insert_with(|| {
            active_changed = true;
            let seq = doors.raw.len();
            doors.raw.push(DoorObs {
                team: d.team,
                pos: d.pos,
                start_s: game,
                link_s: None,
                end_s: None,
                partner: None,
            });
            ActiveDoor {
                seq,
                serial: d.serial,
                create_time: d.create_time,
                team: d.team,
            }
        });
    }
    // 3. Linking pass (runs after all spawns on this tick are registered in `doors.active`).
    for d in now {
        let Some(partner_ent) = d.linked_ent else {
            continue;
        };
        let (Some(a), Some(b)) = (
            doors.active.get(&d.index).map(|x| x.seq),
            doors.active.get(&partner_ent).map(|x| x.seq),
        ) else {
            continue;
        };
        if a == b || (doors.raw[a].partner == Some(b) && doors.raw[b].partner == Some(a)) {
            continue;
        }
        // If a live door relinks to a different live door, clear any prior stale partner reference
        // on either side before recording the new symmetric pair.
        if let Some(old_b) = doors.raw[a].partner.take()
            && old_b != b
            && doors.raw.get(old_b).is_some_and(|p| p.partner == Some(a))
        {
            doors.raw[old_b].partner = None;
            doors.raw[old_b].link_s = None;
        }
        if let Some(old_a) = doors.raw[b].partner.take()
            && old_a != a
            && doors.raw.get(old_a).is_some_and(|p| p.partner == Some(b))
        {
            doors.raw[old_a].partner = None;
            doors.raw[old_a].link_s = None;
        }
        doors.raw[a].partner = Some(b);
        doors.raw[a].link_s = Some(game);
        doors.raw[b].partner = Some(a);
        doors.raw[b].link_s = Some(game);
    }
    active_changed
}

/// Each team's minimap feed for the other team's heroes and doorways (docs/research/
/// replay-vision.md, docs/research/doorman-doors.md): only re-scans a `CCitadelTeam` entity when
/// it changed or when the `pawn -> player` / `doors.active` mapping changed.
#[allow(clippy::too_many_arguments)]
fn vision_tick(
    ctx: &boon::Context,
    k: &Keys,
    teams: &mut [(i32, bool)],
    pawns: &PawnMap,
    force_all: bool,
    game: f32,
    keys: &mut Vec<[K; 4]>,
    now: &mut HashMap<i32, bool>,
    out: &mut Vec<VisionObs>,
    doors: &mut DoorTracker,
    height: &mut dyn FnMut(i32, i64),
) {
    if !force_all && !teams.iter().any(|(_, d)| *d) {
        return;
    }
    let Some(ser) = ctx.serializers().get(TEAM) else {
        return;
    };
    let ents = ctx.entities();
    for (t_idx, dirty) in teams.iter_mut() {
        let was_dirty = std::mem::replace(dirty, false);
        if !force_all && !was_dirty {
            continue;
        }
        let Some(t) = ents.get(*t_idx).filter(|e| e.active) else {
            continue;
        };
        let Some(observer @ (2 | 3)) = int(t.field_value(k.team_num)) else {
            continue;
        };
        let n = int(t.field_value(k.fow_count))
            .unwrap_or(0)
            .clamp(0, MAX_FOW as i64) as usize;
        while keys.len() < n {
            let i = keys.len();
            let f = |name: &str| ser.resolve_field_key(&format!("{FOW}.{i}.{name}"));
            keys.push([
                f("m_eClass"),
                f("m_nEntIndex"),
                f("m_bVisibleOnMap"),
                f("m_eHeight"),
            ]);
        }
        for [class, ent, visible, level] in &keys[..n] {
            let eclass = int(t.field_value(*class));
            if eclass == Some(FOW_HERO) {
                let Some((player, team)) = int(t.field_value(*ent))
                    .and_then(|i| i32::try_from(i).ok())
                    .and_then(|i| pawns.get(i))
                else {
                    continue;
                };
                if team == observer {
                    // The hero's own team's feed always sees it: its height (elevation.md).
                    height(player, int(t.field_value(*level)).unwrap_or(0));
                    continue;
                }
                let v = int(t.field_value(*visible)) == Some(1);
                if now.insert(player, v) != Some(v) {
                    out.push(VisionObs {
                        game,
                        player,
                        visible: v,
                    });
                }
            } else if eclass == Some(FOW_DOORWAY)
                && !doors.active.is_empty()
                && let Some(&door) = int(t.field_value(*ent))
                    .and_then(|i| i32::try_from(i).ok())
                    .and_then(|i| doors.active.get(&i))
                && i64::from(door.team) != observer
            {
                let v = int(t.field_value(*visible)) == Some(1);
                if doors.seen_now.insert(door.seq, v) != Some(v) {
                    doors.vision.push(DoorVisionObs {
                        game,
                        door: door.seq,
                        visible: v,
                    });
                }
            }
        }
    }
}

/// The controller index of `team`'s living hero nearest `at`.
fn nearest_hero(
    ctx: &boon::Context,
    k: &Keys,
    controllers: &[i32],
    team: i64,
    at: [f32; 2],
) -> Option<i32> {
    let ents = ctx.entities();
    let mut best: Option<(f32, i32)> = None;
    for &c_idx in controllers {
        let Some(e) = ents.get(c_idx) else { continue };
        if e.get_i64(k.ctrl_team) != team {
            continue;
        }
        let Some(p) = e
            .get_handle(k.ctrl_pawn)
            .and_then(|h| ents.get_by_handle(h))
            .filter(|p| p.class_name.as_ref() == PAWN)
        else {
            continue;
        };
        if !(p.active && p.get_i64(k.pawn.life) == 0 && p.get_i64(k.pawn.health) > 0) {
            continue;
        }
        let q = k.pawn.pos(p);
        let d = (q[0] - at[0]).hypot(q[1] - at[1]);
        if best.is_none_or(|b| d < b.0) {
            best = Some((d, e.index));
        }
    }
    best.map(|b| b.1)
}

/// `KEUserMsgImportantAbilityUsed`: an ult (or other important ability) cast (exploration
/// round 2, §7).
const IMPORTANT_ABILITY_USED: u32 = 365;

fn ability_used(ctx: &boon::Context, k: &Keys, payload: &[u8]) -> Option<AbilityObs> {
    let m = boon_proto::proto::CCitadelUserMessageImportantAbilityUsed::decode(payload).ok()?;
    let ents = ctx.entities();
    let name = m.ability_name?;
    // The caster's pawn, else the player's controller.
    for h in [m.caster, m.player].into_iter().flatten() {
        let Some(e) = ents.get_by_handle(h) else {
            continue;
        };
        match e.class_name.as_ref() {
            PAWN => {
                let hero_id = e.get_i64(k.pawn_hero) as u32;
                return (hero_id != 0).then(|| AbilityObs {
                    hero_id,
                    team: u8::try_from(e.get_i64(k.pawn.team)).unwrap_or(0),
                    pos: Some(k.pawn.pos(e)),
                    name: name.clone(),
                });
            }
            CONTROLLER => {
                let hero_id = e.get_i64(k.ctrl_hero) as u32;
                let pawn = e
                    .get_handle(k.ctrl_pawn)
                    .and_then(|p| ents.get_by_handle(p))
                    .filter(|p| p.class_name.as_ref() == PAWN);
                return (hero_id != 0).then(|| AbilityObs {
                    hero_id,
                    team: u8::try_from(e.get_i64(k.ctrl_team)).unwrap_or(0),
                    pos: pawn.map(|p| k.pawn.pos(p)),
                    name: name.clone(),
                });
            }
            _ => {}
        }
    }
    None
}

/// `rift_troopers`: the handles of the units carrying the rift's `kothtrooper` modifier.
fn sample(
    ctx: &boon::Context,
    k: &Keys,
    rules: &boon::entity::Entity,
    live: &LiveEntities,
    names: &mut NameTracker,
    now: f32,
    rift_troopers: &HashSet<u32>,
) -> Sample {
    let ents = ctx.entities();
    let mut s = Sample {
        now,
        heroes: Vec::with_capacity(live.controllers.len()),
        powerups: Vec::with_capacity(live.pickups.len()),
        ..Default::default()
    };
    for &idx in &live.controllers {
        let Some(e) = ents.get(idx) else { continue };
        names.observe(e.index, e.get_bytes(k.ctrl_name));
        let team = u8::try_from(e.get_i64(k.ctrl_team)).unwrap_or(0);
        let pawn = e
            .get_handle(k.ctrl_pawn)
            .and_then(|h| ents.get_by_handle(h))
            .filter(|p| p.class_name.as_ref() == PAWN);
        let mut hero_id = e.get_i64(k.ctrl_hero) as u32;
        if hero_id == 0 {
            hero_id = pawn.map_or(0, |p| p.get_i64(k.pawn_hero) as u32);
        }
        let alive = pawn.is_some_and(|p| {
            p.active && p.get_i64(k.pawn.life) == 0 && p.get_i64(k.pawn.health) > 0
        });
        s.heroes.push(HeroObs {
            id: e.index,
            team,
            hero_id,
            alive,
            pos: pawn.filter(|_| alive).map(|p| k.pawn.pos(p)),
            health: pawn.map_or(0, |p| {
                p.get_i64(k.pawn.health)
                    .clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32
            }),
            max_health: pawn.filter(|p| p.active).map_or(0, |p| {
                p.get_i64(k.pawn.max_health)
                    .clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32
            }),
            kills: int(k.ctrl_kills.and_then(|key| e.fields.get(&key)))
                .and_then(|v| u32::try_from(v).ok())
                .map(|v| v.min(u32::from(u16::MAX)) as u16),
            assists: int(k.ctrl_assists.and_then(|key| e.fields.get(&key)))
                .and_then(|v| u32::try_from(v).ok())
                .map(|v| v.min(u32::from(u16::MAX)) as u16),
            level: int(k.ctrl_level.and_then(|key| e.fields.get(&key)))
                .and_then(|v| u32::try_from(v).ok())
                .filter(|v| *v > 0)
                .map(|v| v.min(u32::from(u16::MAX)) as u16),
            pickups: pickups(k, e),
            net_worth: e.get_i64(k.ctrl_net_worth).max(0) as u32,
            ult_trained: e.get_bool(k.ult_trained),
            ult_start: e.get_f32(k.ult_start),
            ult_end: e.get_f32(k.ult_end),
            respawn_at: pawn.map_or(0.0, |p| p.get_f32(k.pawn_respawn)),
        });
    }
    for &idx in &live.troopers {
        let Some(e) = ents.get(idx).filter(|e| e.active) else {
            continue;
        };
        // Max health 1: the units waiting at the bases (exploration round 8), not lane troopers.
        if e.get_i64(k.trooper.max_health) <= 1
            || e.get_i64(k.trooper.life) != 0
            || e.get_i64(k.trooper.health) <= 0
        {
            continue;
        }
        let rift = !rift_troopers.is_empty()
            && rift_troopers
                .iter()
                .any(|h| ents.get_by_handle(*h).is_some_and(|r| r.index == e.index));
        s.troopers.push(TrooperObs {
            id: e.index,
            pos: k.trooper.pos(e),
            team: u8::try_from(e.get_i64(k.trooper.team)).unwrap_or(0),
            lane: u8::try_from(e.get_i64(k.trooper.lane)).unwrap_or(0),
            rift,
        });
    }
    s.troopers.shrink_to_fit();
    for &idx in &live.koths {
        if let Some(e) = ents.get(idx).filter(|e| e.active) {
            s.rift_spawner = Some(k.koth.pos(e));
        }
    }
    for &idx in &live.pickups {
        if let Some(e) = ents.get(idx).filter(|e| e.active) {
            s.powerups.push(PowerupObs {
                pos: k.pickup.pos(e),
                active: e.get_bool(k.pickup_active),
            });
        }
    }
    let cash_in = rules.get_f32(k.koth_started);
    if cash_in > 0.0 && cash_in.is_finite() {
        // Already world space: not cell-decoded (exploration §6).
        let loc = rules.get_vector3(k.koth_loc);
        if loc[0] != 0.0 || loc[1] != 0.0 {
            s.rift_live_at = Some([loc[0], loc[1]]);
        }
        // ≤ 0 contested; 2 or 3 once a team holds it (exploration §6).
        s.rift_scoring = rules.get_i64(k.koth_team).clamp(-128, 127) as i8;
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::timeline::token;

    /// 129738985's pause (the pause probe): paused at tick 9482 (server tick 13906) for 1,706
    /// ticks; the total is 0 until the unpause.
    #[test]
    fn the_clock_holds_through_a_pause_and_runs_on_after_it() {
        const START: i64 = 4424;
        let i = 1.0 / 64.0;
        let before = server_clock(START + 9481, Pause::default(), i);
        let at = |tick: i64, running: bool, total: i64| {
            server_clock(
                START + tick,
                Pause {
                    total,
                    running,
                    since: if running { 13906 } else { 0 },
                },
                i,
            )
        };
        let pausing = at(9482, true, 0);
        assert!(
            (pausing - before - i).abs() < 1e-9,
            "the pause's first tick is the next instant"
        );
        assert_eq!(at(10_500, true, 0), pausing, "held while paused");
        assert_eq!(at(11_187, true, 0), pausing, "held to the last paused tick");
        assert_eq!(
            at(11_188, false, 1706),
            pausing,
            "the unpause picks up where it held"
        );
        assert!(
            (at(11_252, false, 1706) - pausing - 1.0).abs() < 1e-9,
            "and runs on: 64 ticks a second"
        );
    }

    #[test]
    fn buff_tokens_are_the_pickups_names() {
        // boon's known pair (hero_stats/inputs.rs) checks the hash itself.
        assert_eq!(token("modifier_player_pinged"), 1_215_616_703);
        for (t, b) in BUFF_TOKENS {
            assert_eq!(t, token(&format!("{b}_powerup_pickup")), "{b}");
        }
        assert_eq!(
            crate::entity_index::TOUGH_CRATE_TOKEN,
            token("citadel_breakable_prop_tough_crate")
        );
    }

    #[test]
    fn name_tracker_keeps_the_last_non_empty_clean_name_without_cloning_unchanged_seconds() {
        let mut names = NameTracker::default();
        names.observe(1, Some(b"  Coach\x07  "));
        names.observe(1, Some(b"  Coach\x07  "));
        assert_eq!(names.clean.get(&1).map(String::as_str), Some("Coach"));
        // Whitespace / control-only or missing reads must not erase a known name.
        names.observe(1, Some(b"   \x07 "));
        names.observe(1, None);
        assert_eq!(names.clean.get(&1).map(String::as_str), Some("Coach"));
        // A later non-empty name replaces it.
        names.observe(1, Some(b"Captain"));
        assert_eq!(names.clean.get(&1).map(String::as_str), Some("Captain"));
    }

    #[test]
    fn a_pickup_gone_while_up_was_taken_and_its_successor_spawns() {
        let (west, east) = ([-3936.0, 136.0], [3936.0, -128.0]);
        let mut state = BuffState::new();
        let mut out = Vec::new();
        let ticks: [(f32, &[Seen]); 6] = [
            (
                300.0,
                &[(10, "gun", true, west), (11, "casting", true, east)],
            ),
            (
                300.1,
                &[(10, "gun", true, west), (11, "casting", true, east)],
            ),
            // Deleted while up, not turned inactive.
            (305.0, &[(11, "casting", true, east)]),
            // Re-created at a new index in the very tick the old one goes.
            (
                600.0,
                &[(12, "movement", true, west), (13, "survival", true, east)],
            ),
            // Gone once taken: nothing more to say.
            (
                610.0,
                &[(12, "movement", false, west), (13, "survival", true, east)],
            ),
            (611.0, &[(13, "survival", true, east)]),
        ];
        for (game, now) in ticks {
            buff_changes(now, game, &mut state, &mut out);
        }
        let got: Vec<(f32, [f32; 2], bool, &str)> = out
            .iter()
            .map(|b| (b.game, b.pos, b.active, b.buff))
            .collect();
        assert_eq!(
            got,
            [
                (300.0, west, true, "gun"),
                (300.0, east, true, "casting"),
                (305.0, west, false, "gun"),
                (600.0, east, false, "casting"),
                (600.0, west, true, "movement"),
                (600.0, east, true, "survival"),
                (610.0, west, false, "movement"),
            ]
        );
    }

    #[test]
    fn door_changes_tracks_same_tick_link_in_either_order_and_slot_reuse() {
        let dt = |index: i32,
                  serial: u32,
                  create_time: f32,
                  team: u8,
                  pos: [f32; 2],
                  linked_ent: Option<i32>| DoorTick {
            index,
            serial,
            create_time,
            team,
            pos,
            linked_ent,
        };
        // Order A: door1 already live, then door2 spawns linked (listed after door1).
        let mut a = DoorTracker::default();
        assert!(door_changes(
            &[dt(100, 1, 10.0, 3, [1.0, 2.0], None)],
            10.0,
            &mut a
        ));
        assert!(!door_changes(
            &[dt(100, 1, 10.0, 3, [1.0, 2.0], None)],
            12.0,
            &mut a
        ));
        assert!(door_changes(
            &[
                dt(100, 1, 10.0, 3, [1.0, 2.0], Some(200)),
                dt(200, 1, 20.0, 3, [3.0, 4.0], Some(100)),
            ],
            20.0,
            &mut a,
        ));
        assert!(door_changes(&[], 35.0, &mut a));
        assert!(a.active.is_empty());
        assert_eq!(a.raw.len(), 2);
        assert_eq!(
            (a.raw[0].partner, a.raw[0].link_s, a.raw[0].end_s),
            (Some(1), Some(20.0), Some(35.0))
        );
        assert_eq!(
            (a.raw[1].partner, a.raw[1].link_s, a.raw[1].end_s),
            (Some(0), Some(20.0), Some(35.0))
        );

        // Order B: door2 has a smaller entity index and appears BEFORE door1 on the link tick,
        // and both spawn on the exact same tick.
        let mut b = DoorTracker::default();
        assert!(door_changes(
            &[
                dt(50, 1, 15.0, 2, [5.0, 6.0], Some(300)),
                dt(300, 1, 15.0, 2, [7.0, 8.0], Some(50)),
            ],
            15.0,
            &mut b,
        ));
        assert_eq!(b.raw.len(), 2);
        assert_eq!((b.raw[0].partner, b.raw[0].link_s), (Some(1), Some(15.0)));
        assert_eq!((b.raw[1].partner, b.raw[1].link_s), (Some(0), Some(15.0)));

        // Entity index 50 reused on the exact same tick (new create_time / serial) starts a fresh seq_id.
        assert!(door_changes(
            &[dt(50, 2, 40.0, 2, [9.0, 10.0], None)],
            40.0,
            &mut b
        ));
        assert_eq!(b.raw.len(), 3);
        assert_eq!(b.raw[0].end_s, Some(40.0));
        assert_eq!(b.raw[1].end_s, Some(40.0));
        assert_eq!(
            (b.raw[2].start_s, b.raw[2].partner, b.raw[2].end_s),
            (40.0, None, None)
        );

        // Match-end closing closes any still-active door.
        b.close_open(120.0);
        assert_eq!(b.raw[2].end_s, Some(120.0));
        assert!(b.active.is_empty());

        // Relinking: if door 0 (linked to door 1) relinks to live door 2, door 1's stale partner
        // is cleared cleanly and door 0 <-> door 2 becomes the new symmetric pair.
        let mut r = DoorTracker::default();
        assert!(door_changes(
            &[
                dt(10, 1, 5.0, 3, [0.0, 0.0], Some(20)),
                dt(20, 1, 5.0, 3, [10.0, 0.0], Some(10)),
            ],
            5.0,
            &mut r,
        ));
        assert_eq!((r.raw[0].partner, r.raw[1].partner), (Some(1), Some(0)));
        assert!(door_changes(
            &[
                dt(10, 1, 5.0, 3, [0.0, 0.0], Some(30)),
                dt(20, 1, 5.0, 3, [10.0, 0.0], None),
                dt(30, 1, 12.0, 3, [20.0, 0.0], Some(10)),
            ],
            12.0,
            &mut r,
        ));
        assert_eq!((r.raw[0].partner, r.raw[0].link_s), (Some(2), Some(12.0)));
        assert_eq!((r.raw[1].partner, r.raw[1].link_s), (None, None));
        assert_eq!((r.raw[2].partner, r.raw[2].link_s), (Some(0), Some(12.0)));
        r.close_open(50.0);
        assert!(r.active.is_empty());
    }

    #[test]
    fn header_reader_rejects_snappy_bomb_and_oversize_varints() {
        fn push_varint(mut v: u32, out: &mut Vec<u8>) {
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

        // 5-byte Snappy bomb declaring `u32::MAX` (~4 GiB) uncompressed bytes.
        const BOMB: [u8; 5] = [0xff, 0xff, 0xff, 0xff, 0x0f];
        assert_eq!(snap::raw::decompress_len(&BOMB), Ok(u32::MAX as usize));

        let mut demo = Vec::from(crate::DEM_MAGIC);
        demo.extend_from_slice(&[0u8; 8]);
        push_varint(
            crate::preview::cmd::FILE_HEADER | crate::preview::cmd::COMPRESSED,
            &mut demo,
        );
        push_varint(0, &mut demo);
        push_varint(BOMB.len() as u32, &mut demo);
        demo.extend_from_slice(&BOMB);
        assert_eq!(
            header_reader(&mut std::io::Cursor::new(demo)),
            Err(reason::NOT_A_REPLAY)
        );

        for bad_size in [u32::MAX, u32::MAX - 7] {
            let mut d = Vec::from(crate::DEM_MAGIC);
            d.extend_from_slice(&[0u8; 8]);
            push_varint(crate::preview::cmd::FILE_HEADER, &mut d);
            push_varint(0, &mut d);
            push_varint(bad_size, &mut d);
            assert_eq!(
                header_reader(&mut std::io::Cursor::new(d)),
                Err(reason::NOT_A_REPLAY)
            );
        }
    }
}
