//! Per-second observations of a demo to a [`Timeline`]. Pure: the parser fills [`Obs`], tests
//! build it by hand.
//!
//! The demo only records entities near players (PVS), so absence is "not visible", never
//! "gone": objectives count as destroyed only on a seen positive-to-zero health change, and
//! powerups hold their last seen value and mark the gap stale. Zipline colours and camp timers
//! are networked whatever the players see (exploration rounds 3 and 4).
//!
//! Submodules:
//! - [`heroes`]: player series, health/ult/souls/scoreboard scalars, deaths, revives, respawns,
//!   and enemy FOW `seen` intervals.
//! - [`world`]: map-site validation, objectives, objective health, rifts, powerups, ziplines,
//!   jungle camps, heals, tough crates, and packed lane troopers.
//! - [`events`]: match event feed (deaths, objectives, rifts, powerups, ults, souls swings),
//!   Soul Urn states/events, and Rejuvenator tracking/events.
//! - [`doors`]: Doorman doorway lifetimes, symmetric pair linking, and enemy FOW visibility.

mod doors;
mod events;
mod heroes;
mod world;

#[cfg(test)]
mod tests;

pub use heroes::ult_percent;
pub use world::{CRATE_RESPAWN_S, HEAL_RESPAWN_S, TROOPER_EVERY_S, troopers_at};

use crate::map::Map;
use crate::timeline::{FORMAT, TIER, Timeline};
use std::collections::BTreeMap;

/// Everything sampled at one game second.
///
/// Static or rarely changing data lives on [`Obs`] directly (`player_names`, change-only
/// `objectives`, `zip_nodes`) so 1 Hz samples stay compact across long matches.
#[derive(Default, Clone, Debug)]
pub struct Sample {
    /// The server's game time at the sample (`GameTime_t`, the clock ult cooldowns use).
    pub now: f32,
    pub heroes: Vec<HeroObs>,
    pub troopers: Vec<TrooperObs>,
    /// The rift spawner's position, if one is in the recording.
    pub rift_spawner: Option<[f32; 2]>,
    /// The cash-in location while a rift's cash-in is live (game rules, world space).
    pub rift_live_at: Option<[f32; 2]>,
    /// While the cash-in is live: the scoring team (≤ 0 contested, 2 Amber, 3 Sapphire).
    pub rift_scoring: i8,
    pub powerups: Vec<PowerupObs>,
    /// Important abilities (ults) cast since the last sample.
    pub abilities: Vec<AbilityObs>,
    /// Each zipline node's `m_iTeamNum` (2 Amber, 3 Sapphire, 0 or 4 neither), in
    /// [`Obs::zip_nodes`] order; empty when the sample has none.
    pub zip_teams: Vec<u8>,
}

/// A zipline node (`CCitadelZipLineNode`): static, so read once.
#[derive(Clone, Debug)]
pub struct ZipNode {
    /// `m_iPrimaryLane`: 1, 4 or 6, our lane keys' numbers.
    pub lane: i8,
    pub pos: [f32; 2],
}

/// One of the game rules' neutral camp timers (`m_vecNeutralCampTimer*`, exploration round 3).
#[derive(Clone, Debug, Default)]
pub struct CampSlot {
    /// World position: the camp's site, to 0.0 units on the current map.
    pub origin: [f32; 2],
    /// `m_vecNeutralCampTimerIsMidBoss`.
    pub mid_boss: bool,
    /// `(game second, m_vecNeutralCampNextSpawnTimes)` whenever the timer changes: −1 alive, T > 0
    /// cleared (or not yet spawned) and up at match-clock T.
    pub changes: Vec<(f32, f32)>,
}

#[derive(Clone, Debug)]
pub struct AbilityObs {
    pub hero_id: u32,
    pub team: u8,
    pub pos: Option<[f32; 2]>,
    pub name: String,
}

#[derive(Clone, Debug, Default)]
pub struct HeroObs {
    /// A stable id for the player within the demo (the controller's entity index).
    pub id: i32,
    pub hero_id: u32,
    pub pos: Option<[f32; 2]>,
    pub health: i32,
    pub max_health: i32,
    /// Statue-pickup totals, in [`crate::timeline::Player::pickups`] column order; `None` when
    /// the controller's stat viewer wasn't read.
    pub pickups: Option<[f32; 5]>,
    pub net_worth: u32,
    pub ult_start: f32,
    pub ult_end: f32,
    /// The pawn's `m_flRespawnTime` (on [`Sample::now`]'s clock) while dead; 0 when unset
    /// (exploration round 5).
    pub respawn_at: f32,
    pub level: Option<u16>,
    pub kills: Option<u16>,
    pub assists: Option<u16>,
    /// Demo team: 2 Amber, 3 Sapphire.
    pub team: u8,
    /// Alive by the pawn's life state and health; position only then.
    pub alive: bool,
    pub ult_trained: bool,
}

/// The Soul Urn's state where it changes, read every tick (exploration round 6): the urn on the
/// ground is a `CCitadelItemPickupIdol` entity; picked up, the entity goes and the delivery
/// point (`CCitadelIdolReturnTrigger`) takes the carrier's team; delivered, the point closes.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct UrnObs {
    /// Match-clock seconds.
    pub game: f32,
    /// Where the urn is, while it's on the ground.
    pub ground: Option<[f32; 2]>,
    /// The carrying team (the open delivery point's `m_iTeamNum`: 2 Amber, 3 Sapphire), 0 none.
    pub carrier_team: u8,
    /// The carrier ([`HeroObs::id`]): the carrying team's nearest living hero to where the urn
    /// lay when it was picked up.
    pub carrier: Option<i32>,
    /// The open delivery point (`m_bDisabled` false), where.
    pub delivery: Option<[f32; 2]>,
}

/// Objective site kinds tracked across a demo.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum ObjKind {
    Guardian,
    Walker,
    BaseGuardian,
    Patron,
    MidBoss,
    Shrine,
}

impl ObjKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            ObjKind::Guardian => "guardian",
            ObjKind::Walker => "walker",
            ObjKind::BaseGuardian => "base_guardian",
            ObjKind::Patron => "patron",
            ObjKind::MidBoss => "mid_boss",
            ObjKind::Shrine => "shrine",
        }
    }
}

/// An objective's state on a sampled second (`None` in [`ObjObs::at`] when out of PVS or gone).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ObjState {
    pub pos: [f32; 2],
    pub health: i32,
    /// > 0 when present in a sample.
    pub max_health: i32,
    /// The patron's `m_ePhase` (0 shielded, 2 transforming, 1 final); 0 for the rest.
    pub phase: i8,
}

#[cfg(feature = "parse")]
impl ObjState {
    pub(crate) fn same_bits(self, other: Self) -> bool {
        self.pos[0].to_bits() == other.pos[0].to_bits()
            && self.pos[1].to_bits() == other.pos[1].to_bits()
            && self.health == other.health
            && self.max_health == other.max_health
            && self.phase == other.phase
    }
}

/// One objective entity lifetime (`(index, serial)`) and its change-only states across
/// [`Obs::seconds`]. Each `(second, state)` entry holds until the next entry (or match end).
#[derive(Clone, Debug, PartialEq)]
pub struct ObjObs {
    /// Entity index and serial: one lifetime.
    pub ent: (i32, u32),
    pub kind: ObjKind,
    pub at: Vec<(u32, Option<ObjState>)>,
}

#[derive(Clone, Debug)]
pub struct TrooperObs {
    /// The trooper's entity index: the same trooper across samples, for the dots' motion.
    pub id: i32,
    pub pos: [f32; 2],
    pub team: u8,
    /// The trooper's `m_iLane` (1, 4, 6 on the current map: our lane keys' numbers).
    pub lane: u8,
    /// Spawned by a captured rift: it carries `citadel_koth_cashin/kothtrooper`.
    pub rift: bool,
}

/// A bridge powerup's pickup (`CCitadel_Pickup_Modifier` at a powerup site) where it changes, read
/// every tick (exploration round 7): one entity per site, re-armed with a new `m_nSubclassID` (the
/// buff) and `m_bActive` true at each spawn, inactive once taken. Some are up for a fifth of a
/// second, so 1 Hz samples miss them.
#[derive(Clone, Debug, PartialEq)]
pub struct BuffObs {
    /// Match-clock seconds.
    pub game: f32,
    pub pos: [f32; 2],
    pub active: bool,
    /// One of [`crate::timeline::BUFFS`].
    pub buff: &'static str,
}

/// A health pickup coming up or going, read every tick (docs/research/map-objectives-audit.md).
/// The map's floating pickups are one entity each for the whole match, up at their spawner and
/// down while taken; the same class also drops elsewhere, from a pool of reused entities.
#[derive(Clone, Debug, PartialEq)]
pub struct HealObs {
    /// Match-clock seconds.
    pub game: f32,
    /// Entity index and serial.
    pub ent: (i32, u32),
    /// Where it came up (a taken pickup flies to the hero first).
    pub pos: [f32; 2],
    pub active: bool,
}

/// A tough crate breaking (`active` false) or back, read every tick: the heal's record, at the
/// crate's own spot (docs/research/map-objectives-audit.md).
pub type CrateObs = HealObs;

/// A `RejuvStatus` message (timers audit, gap 1): a team's Rejuvenator shard picked up (one per
/// shard), a revive used, or the Rejuvenator expired.
#[derive(Clone, Debug, PartialEq)]
pub struct RejuvObs {
    /// Match-clock seconds.
    pub game: f32,
    pub what: RejuvWhat,
    /// 2 Amber, 3 Sapphire (`user_team`).
    pub team: u8,
    /// The player it's about ([`HeroObs::id`]), from the message's pawn, when it resolves.
    pub player: Option<i32>,
}

/// `RejuvStatus.event_type`: 4, 5 and 6 (exploration on 129738985).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RejuvWhat {
    Taken,
    Revive,
    Expired,
}

/// The game rules' Rejuvenator charges where either changes (`m_iAmberRejuvCount`,
/// `m_iSapphireRejuvCount`), read every tick.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RejuvCount {
    pub game: f32,
    pub amber: u8,
    pub sapphire: u8,
}

/// The open rift's capture state, sampled every [`crate::timeline::CAPTURE_EVERY_DS`] tenths of a second while its
/// cash-in is open (`m_vecTeamKothStates[]`: 0 Amber, 1 Sapphire, checked against the capturing
/// team on all five of 129738985's rifts).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct KothObs {
    /// Match-clock seconds, on the sampling grid.
    pub game: f32,
    /// Capture progress, 0 to 1.
    pub amber: f32,
    pub sapphire: f32,
    /// `m_timeKothGiveUp` on the match clock; `None` while it's unset (FLT_MAX, or 0).
    pub give_up: Option<f32>,
}

/// A change in whether the enemy team sees a hero (its `CCitadelTeam`'s `m_vecFOWEntities`
/// entry, `m_bVisibleOnMap`; docs/research/replay-vision.md), read every tick.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct VisionObs {
    /// Match-clock seconds.
    pub game: f32,
    /// The hero's player ([`HeroObs::id`]).
    pub player: i32,
    pub visible: bool,
}

/// A Doorman doorway (`CCitadel_DoorwayPortal`) observed across its lifetime, in spawn order.
#[derive(Clone, Debug, PartialEq)]
pub struct DoorObs {
    /// Demo team: 2 Amber, 3 Sapphire.
    pub team: u8,
    pub pos: [f32; 2],
    /// Match-clock seconds when spawned.
    pub start_s: f32,
    /// Match-clock seconds when linked (`None` if never linked).
    pub link_s: Option<f32>,
    /// Match-clock seconds when deleted or closed at match end (`None` if still open).
    pub end_s: Option<f32>,
    /// Partner's index in [`Obs::doors`], once linked.
    pub partner: Option<usize>,
}

/// A change in whether the enemy team sees a Doorman doorway (enemy `CCitadelTeam`'s
/// `m_vecFOWEntities` entry matched by live `CCitadel_DoorwayPortal` entity index).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DoorVisionObs {
    /// Match-clock seconds.
    pub game: f32,
    /// Index in [`Obs::doors`].
    pub door: usize,
    pub visible: bool,
}

#[derive(Clone, Debug)]
pub struct PowerupObs {
    pub pos: [f32; 2],
    pub active: bool,
}

#[derive(Default)]
pub struct Obs {
    pub match_id: u64,
    pub build: u32,
    /// The game rules' `m_eGameMode`, the last non-zero value seen (0: never set).
    pub game_mode: i64,
    /// The winning team (2 Amber, 3 Sapphire), 0 if the recording ends first.
    pub winner: i64,
    /// Index = game second, from 0.
    pub seconds: Vec<Sample>,
    /// Last non-empty [`crate::timeline::clean_name`] per player controller id ([`HeroObs::id`]).
    pub player_names: BTreeMap<i32, String>,
    /// Change-only objective lifetimes across [`Obs::seconds`].
    pub objectives: Vec<ObjObs>,
    pub zip_nodes: Vec<ZipNode>,
    pub camp_slots: Vec<CampSlot>,
    /// The urn's changes, in order.
    pub urn: Vec<UrnObs>,
    /// The bridge powerups' pickups where they change, in order (empty: the 1 Hz spawner
    /// samples alone, as before format 2).
    pub buffs: Vec<BuffObs>,
    /// Health pickups coming up and going, in order (empty: none read, as before format 5).
    pub heals: Vec<HealObs>,
    /// Tough crates breaking and back, in order (empty: none read, as before format 7).
    pub crates: Vec<CrateObs>,
    /// `RejuvStatus` messages, in order.
    pub rejuv: Vec<RejuvObs>,
    /// The Rejuvenator charges where they change, in order.
    pub rejuv_counts: Vec<RejuvCount>,
    /// The open rift's capture state on its sampling grid, in order.
    pub koth: Vec<KothObs>,
    /// Each hero's visibility to the enemy team where it changes, in order (empty: none read).
    pub vision: Vec<VisionObs>,
    /// Doorman doorways (`CCitadel_DoorwayPortal`) in spawn order (format 11; empty: none read).
    pub doors: Vec<DoorObs>,
    /// Enemy-team visibility changes per doorway, in order (format 11; empty: none read).
    pub door_vision: Vec<DoorVisionObs>,
    /// Format 7's per-hero reads (empty: none read).
    pub hero_data: crate::hero_data::HeroData,
}

pub(super) fn team_name(t: u8) -> Option<&'static str> {
    match t {
        2 => Some("amber"),
        3 => Some("sapphire"),
        _ => None,
    }
}

pub(super) fn site_xy(m: &Map, key: &str) -> (Option<i32>, Option<i32>) {
    // Base guardian pairs are keyed without an index: their first member's site will do.
    m.sites
        .iter()
        .find(|s| s.key == key || s.key.strip_suffix(":1") == Some(key))
        .filter(|s| s.world.len() >= 2)
        .map_or((None, None), |s| {
            (
                Some(s.world[0].round() as i32),
                Some(s.world[1].round() as i32),
            )
        })
}

/// `[from, to)` runs of `true`.
pub(super) fn runs(flags: &[bool]) -> Vec<[u32; 2]> {
    let mut out = Vec::new();
    let mut start = None;
    for (i, &f) in flags.iter().chain(std::iter::once(&false)).enumerate() {
        match (f, start) {
            (true, None) => start = Some(i as u32),
            (false, Some(s)) => {
                out.push([s, i as u32]);
                start = None;
            }
            _ => {}
        }
    }
    out
}

#[derive(Debug, PartialEq)]
pub enum Refused {
    /// Too few of the demo's objectives sit on our map's sites: another map or era.
    OldMap,
    /// No game seconds, or no heroes.
    Empty,
    /// Not the standard 6v6 mode: Street Brawl, or one we don't know (the game rules' value).
    UnsupportedMode(i64),
}

impl Refused {
    /// The job's failure reason (`crate::reason`).
    pub fn reason(&self) -> &'static str {
        match self {
            Refused::OldMap => crate::reason::OLD_MAP,
            Refused::Empty => crate::reason::NOT_A_REPLAY,
            Refused::UnsupportedMode(crate::STREET_BRAWL) => crate::reason::BRAWL,
            Refused::UnsupportedMode(_) => crate::reason::UNSUPPORTED_MODE,
        }
    }
}

pub fn derive(obs: &Obs, m: &Map) -> Result<Timeline, Refused> {
    if obs.game_mode != crate::STANDARD_GAME_MODE {
        return Err(Refused::UnsupportedMode(obs.game_mode));
    }
    let n = obs.seconds.len();
    if n == 0 {
        return Err(Refused::Empty);
    }
    let duration_s = (n - 1) as u32;

    world::check_map(obs, m)?;
    let (players, carriers) = heroes::players(obs, duration_s)?;
    let (objectives, mid_boss) = world::objectives(obs, m, duration_s);
    let rifts = world::rifts(obs, m);
    let powerups = world::powerups(obs, m, duration_s);
    let zips = world::zips(obs, m);
    let camps = world::camps(obs, m);
    let heals = world::up_down_sites(&obs.heals, m, "heal", world::HEAL_MATCH, HEAL_RESPAWN_S);
    let crates = world::up_down_sites(
        &obs.crates,
        m,
        "tough_crate",
        world::CRATE_MATCH,
        CRATE_RESPAWN_S,
    );

    let mut events = events::events(
        obs,
        m,
        &players,
        &objectives,
        &mid_boss,
        &rifts,
        &powerups,
        duration_s,
    );
    let objective_health = world::objective_health(obs, m);
    let troopers = Some(troopers_at(obs, TROOPER_EVERY_S));
    let (urn, urn_events) = events::urn(obs, m, &carriers, duration_s);
    events.extend(urn_events);
    let (rejuv, rejuv_events) = events::rejuvs(obs, m, &players, &carriers, duration_s);
    events.extend(rejuv_events);
    events.sort_by(|a, b| (a.t, &a.kind).cmp(&(b.t, &b.kind)));
    let doors = doors::doors(obs, duration_s);

    Ok(Timeline {
        match_id: obs.match_id,
        start_time: 0,
        duration_s,
        source: "replay".into(),
        tier: TIER.into(),
        build: obs.build,
        players,
        objectives,
        mid_boss,
        reanchored: 0,
        rifts,
        powerups,
        zips,
        camps,
        heals,
        crates,
        events,
        troopers,
        objective_health,
        urn,
        rejuv,
        doors,
        format: FORMAT,
    })
}
