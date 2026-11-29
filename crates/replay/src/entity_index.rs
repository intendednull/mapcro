//! Incremental per-class live entity index maintained from [`boon::EntityContainer::entity_changes`].
//!
//! Sign-on entities are decoded before playback begins and do not appear in the first tick's
//! `entity_changes()`, so [`LiveEntities::sync`] seeds once from `ctx.entities().iter()` (and
//! re-seeds automatically if `ClassInfo` is ever replaced, e.g. a mid-demo schema reload or
//! `memory_probe spliced`), then maintains each class's slotted indices in ascending index order
//! from `Created` / `Updated` / `Reactivated` / `LeftPvs` / `Deleted` transitions.

use crate::derive::ObjKind;
use std::sync::Arc;

pub(crate) const CONTROLLER: &str = "CCitadelPlayerController";
pub(crate) const PAWN: &str = "CCitadelPlayerPawn";
pub(crate) const RULES: &str = "CCitadelGameRulesProxy";
pub(crate) const KOTH: &str = "CCitadelItemKothSpawner";
pub(crate) const PICKUP: &str = "CCitadel_PickupItemSpawner";
pub(crate) const PICKUP_MODIFIER: &str = "CCitadel_Pickup_Modifier";
pub(crate) const TROOPER: &str = "CNPC_Trooper";
pub(crate) const ZIP_NODE: &str = "CCitadelZipLineNode";
pub(crate) const IDOL: &str = "CCitadelItemPickupIdol";
pub(crate) const IDOL_RETURN: &str = "CCitadelIdolReturnTrigger";
pub(crate) const DOORWAY: &str = "CCitadel_DoorwayPortal";
pub(crate) const TEAM: &str = "CCitadelTeam";
pub(crate) const HEAL: &str = "CCitadel_Pickup_Health";
pub(crate) const BREAKABLE: &str = "CCitadel_BreakableProp";

/// A tough ("heavy") crate's `m_nSubclassID`: `citadel_breakable_prop_tough_crate` as a
/// CUtlStringToken (checked by a test). 78 of 129738985's 709 breakable props carry it.
pub(crate) const TOUGH_CRATE_TOKEN: u32 = 202_631_964;

/// Demo class → our [`ObjKind`].
pub(crate) const OBJECTIVES: [(&str, ObjKind); 6] = [
    ("CNPC_TrooperBoss", ObjKind::Guardian),
    ("CNPC_Boss_Tier2", ObjKind::Walker),
    ("CNPC_BarrackBoss", ObjKind::BaseGuardian),
    ("CNPC_Boss_Tier3", ObjKind::Patron),
    ("CNPC_MidBoss", ObjKind::MidBoss),
    ("CCitadel_Destroyable_Building", ObjKind::Shrine),
];

pub(crate) type K = Option<u64>;

/// Pre-resolved field keys for an ability or item entity class (`parse_hero`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct AbilityKeys {
    pub owner: K,
    pub sub: K,
    pub cd_start: K,
    pub cd_end: K,
    pub charges: K,
}

impl AbilityKeys {
    pub fn resolve(s: &boon::Serializer) -> Option<Self> {
        let f = |p: &str| s.resolve_field_key(p);
        Some(Self {
            owner: Some(f("m_hOwnerEntity")?),
            sub: Some(f("m_nSubclassID")?),
            cd_start: f("m_flCooldownStart"),
            cd_end: f("m_flCooldownEnd"),
            charges: f("m_iRemainingCharges"),
        })
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ClassTag {
    Other,
    Rules,
    Controller,
    Pawn,
    Team,
    Idol,
    IdolReturn,
    PickupMod,
    Heal,
    Breakable,
    Doorway,
    Trooper,
    ZipNode,
    Koth,
    Pickup,
    Objective(ObjKind),
}

fn tag_of_name(name: &str) -> ClassTag {
    match name {
        RULES => ClassTag::Rules,
        CONTROLLER => ClassTag::Controller,
        PAWN => ClassTag::Pawn,
        TEAM => ClassTag::Team,
        IDOL => ClassTag::Idol,
        IDOL_RETURN => ClassTag::IdolReturn,
        PICKUP_MODIFIER => ClassTag::PickupMod,
        HEAL => ClassTag::Heal,
        BREAKABLE => ClassTag::Breakable,
        DOORWAY => ClassTag::Doorway,
        TROOPER => ClassTag::Trooper,
        ZIP_NODE => ClassTag::ZipNode,
        KOTH => ClassTag::Koth,
        PICKUP => ClassTag::Pickup,
        _ => OBJECTIVES
            .iter()
            .find_map(|&(c, k)| (c == name).then_some(ClassTag::Objective(k)))
            .unwrap_or(ClassTag::Other),
    }
}

fn insert_sorted(v: &mut Vec<i32>, idx: i32) {
    if let Err(pos) = v.binary_search(&idx) {
        v.insert(pos, idx);
    }
}

fn remove_sorted(v: &mut Vec<i32>, idx: i32) -> bool {
    if let Ok(pos) = v.binary_search(&idx) {
        v.remove(pos);
        true
    } else {
        false
    }
}

fn put_sorted_pair<T: Copy>(v: &mut Vec<(i32, T)>, idx: i32, val: T) {
    match v.binary_search_by_key(&idx, |(i, _)| *i) {
        Ok(pos) => v[pos].1 = val,
        Err(pos) => v.insert(pos, (idx, val)),
    }
}

fn remove_sorted_pair<T>(v: &mut Vec<(i32, T)>, idx: i32) -> bool {
    if let Ok(pos) = v.binary_search_by_key(&idx, |(i, _)| *i) {
        v.remove(pos);
        true
    } else {
        false
    }
}

/// Accumulated dirty flags since the per-tick match trackers last ran.
#[derive(Clone, Copy, Default)]
pub(crate) struct Dirty {
    pub rules: bool,
    pub controller: bool,
    pub pawn: bool,
    pub idol: bool,
    pub idol_return: bool,
    pub pickup_mod: bool,
    pub heal: bool,
    pub tough_crate: bool,
    pub doorway: bool,
}

impl Dirty {
    const fn all() -> Self {
        Self {
            rules: true,
            controller: true,
            pawn: true,
            idol: true,
            idol_return: true,
            pickup_mod: true,
            heal: true,
            tough_crate: true,
            doorway: true,
        }
    }
}

/// Incremental per-class index of slotted entities in ascending entity-index order.
#[derive(Default)]
pub(crate) struct LiveEntities {
    seeded: bool,
    /// Retains a strong ref to `ClassInfo`'s first `network_name` so allocator reuse can never
    /// alias a distinct `ClassInfo` instance (e.g. across segments in `memory_probe spliced`).
    seed_marker: Option<Arc<str>>,
    class_tags: Vec<ClassTag>,
    ability_by_class: Vec<Option<AbilityKeys>>,
    pub rules: Vec<i32>,
    pub controllers: Vec<i32>,
    pub pawns: Vec<i32>,
    /// `(entity_index, dirty_since_last_vision_tick)`.
    pub teams: Vec<(i32, bool)>,
    pub idols: Vec<i32>,
    pub idol_returns: Vec<i32>,
    pub pickup_mods: Vec<i32>,
    pub heals: Vec<i32>,
    /// Subset of `CCitadel_BreakableProp` indices whose `m_nSubclassID == TOUGH_CRATE_TOKEN`.
    pub tough_crates: Vec<i32>,
    pub doorways: Vec<i32>,
    pub troopers: Vec<i32>,
    pub zip_nodes: Vec<i32>,
    pub koths: Vec<i32>,
    pub pickups: Vec<i32>,
    pub objectives: Vec<(i32, ObjKind)>,
    pub abilities: Vec<(i32, AbilityKeys)>,
    pub dirty: Dirty,
    /// Set when any ability, controller, or pawn entity changes; cleared at 1 Hz by `HeroTracker`.
    pub ability_dirty: bool,
}

impl LiveEntities {
    pub fn sync(
        &mut self,
        ents: &boon::EntityContainer,
        class_info: &boon::ClassInfo,
        sers: &boon::SerializerContainer,
        breakable_sub: K,
    ) {
        // Re-seed if `ClassInfo` was replaced (e.g. a new segment in `memory_probe spliced`),
        // matching `parse::Keys` / `parse_hero::Keys`'s single-schema-per-session assumption.
        let same_schema = match (class_info.classes().first(), &self.seed_marker) {
            (Some(first), Some(marker)) => self.seeded && Arc::ptr_eq(&first.network_name, marker),
            (None, None) => self.seeded,
            _ => false,
        };
        if !same_schema {
            self.seed(ents, class_info, sers, breakable_sub);
            return;
        }

        for ch in ents.entity_changes() {
            self.apply_change(
                ents,
                sers,
                breakable_sub,
                ch.kind,
                ch.index,
                ch.class_id,
                &ch.class_name,
            );
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn apply_change(
        &mut self,
        ents: &boon::EntityContainer,
        sers: &boon::SerializerContainer,
        breakable_sub: K,
        kind: boon::EntityChangeKind,
        index: i32,
        class_id: i32,
        class_name: &str,
    ) {
        let tag = self.tag_of(class_id, class_name);
        let ak = self.ability_keys_of(class_id, class_name, sers);
        if let Some(ak) = ak {
            match kind {
                boon::EntityChangeKind::Created => {
                    put_sorted_pair(&mut self.abilities, index, ak);
                    self.ability_dirty = true;
                }
                boon::EntityChangeKind::Deleted => {
                    if remove_sorted_pair(&mut self.abilities, index) {
                        self.ability_dirty = true;
                    }
                }
                boon::EntityChangeKind::Updated
                | boon::EntityChangeKind::Reactivated
                | boon::EntityChangeKind::LeftPvs => {
                    self.ability_dirty = true;
                }
                _ => {
                    if ents
                        .get(index)
                        .is_some_and(|e| e.class_name.as_ref() == class_name)
                    {
                        put_sorted_pair(&mut self.abilities, index, ak);
                    } else {
                        remove_sorted_pair(&mut self.abilities, index);
                    }
                    self.ability_dirty = true;
                }
            }
        }

        match tag {
            ClassTag::Other => {}
            ClassTag::Rules => {
                Self::apply_simple(&mut self.rules, ents, kind, index, class_name);
                self.dirty.rules = true;
            }
            ClassTag::Controller => {
                Self::apply_simple(&mut self.controllers, ents, kind, index, class_name);
                self.dirty.controller = true;
                self.ability_dirty = true;
            }
            ClassTag::Pawn => {
                Self::apply_simple(&mut self.pawns, ents, kind, index, class_name);
                self.dirty.pawn = true;
                self.ability_dirty = true;
            }
            ClassTag::Team => match kind {
                boon::EntityChangeKind::Created => {
                    put_sorted_pair(&mut self.teams, index, true);
                }
                boon::EntityChangeKind::Deleted => {
                    remove_sorted_pair(&mut self.teams, index);
                }
                boon::EntityChangeKind::Updated | boon::EntityChangeKind::Reactivated => {
                    if let Ok(pos) = self.teams.binary_search_by_key(&index, |(i, _)| *i) {
                        self.teams[pos].1 = true;
                    } else {
                        put_sorted_pair(&mut self.teams, index, true);
                    }
                }
                boon::EntityChangeKind::LeftPvs => {}
                _ => {
                    if ents
                        .get(index)
                        .is_some_and(|e| e.class_name.as_ref() == TEAM)
                    {
                        put_sorted_pair(&mut self.teams, index, true);
                    } else {
                        remove_sorted_pair(&mut self.teams, index);
                    }
                }
            },
            ClassTag::Idol => {
                Self::apply_simple(&mut self.idols, ents, kind, index, class_name);
                self.dirty.idol = true;
            }
            ClassTag::IdolReturn => {
                Self::apply_simple(&mut self.idol_returns, ents, kind, index, class_name);
                self.dirty.idol_return = true;
            }
            ClassTag::PickupMod => {
                Self::apply_simple(&mut self.pickup_mods, ents, kind, index, class_name);
                self.dirty.pickup_mod = true;
            }
            ClassTag::Heal => {
                Self::apply_simple(&mut self.heals, ents, kind, index, class_name);
                self.dirty.heal = true;
            }
            ClassTag::Breakable => match kind {
                boon::EntityChangeKind::Deleted => {
                    if remove_sorted(&mut self.tough_crates, index) {
                        self.dirty.tough_crate = true;
                    }
                }
                boon::EntityChangeKind::LeftPvs => {
                    if self.tough_crates.binary_search(&index).is_ok() {
                        self.dirty.tough_crate = true;
                    }
                }
                // Created, Updated, Reactivated (and any future EntityChangeKind variant).
                _ => {
                    let is_tough = ents
                        .get(index)
                        .filter(|e| e.class_name.as_ref() == BREAKABLE)
                        .is_some_and(|e| e.get_i64(breakable_sub) as u32 == TOUGH_CRATE_TOKEN);
                    if is_tough {
                        insert_sorted(&mut self.tough_crates, index);
                        self.dirty.tough_crate = true;
                    } else if remove_sorted(&mut self.tough_crates, index) {
                        self.dirty.tough_crate = true;
                    }
                }
            },
            ClassTag::Doorway => {
                Self::apply_simple(&mut self.doorways, ents, kind, index, class_name);
                self.dirty.doorway = true;
            }
            ClassTag::Trooper => {
                Self::apply_simple(&mut self.troopers, ents, kind, index, class_name);
            }
            ClassTag::ZipNode => {
                Self::apply_simple(&mut self.zip_nodes, ents, kind, index, class_name);
            }
            ClassTag::Koth => {
                Self::apply_simple(&mut self.koths, ents, kind, index, class_name);
            }
            ClassTag::Pickup => {
                Self::apply_simple(&mut self.pickups, ents, kind, index, class_name);
            }
            ClassTag::Objective(obj_kind) => match kind {
                boon::EntityChangeKind::Created => {
                    put_sorted_pair(&mut self.objectives, index, obj_kind);
                }
                boon::EntityChangeKind::Deleted => {
                    remove_sorted_pair(&mut self.objectives, index);
                }
                boon::EntityChangeKind::Updated
                | boon::EntityChangeKind::Reactivated
                | boon::EntityChangeKind::LeftPvs => {}
                _ => {
                    if ents
                        .get(index)
                        .is_some_and(|e| e.class_name.as_ref() == class_name)
                    {
                        put_sorted_pair(&mut self.objectives, index, obj_kind);
                    } else {
                        remove_sorted_pair(&mut self.objectives, index);
                    }
                }
            },
        }
    }

    fn apply_simple(
        list: &mut Vec<i32>,
        ents: &boon::EntityContainer,
        kind: boon::EntityChangeKind,
        index: i32,
        class_name: &str,
    ) {
        match kind {
            boon::EntityChangeKind::Created => insert_sorted(list, index),
            boon::EntityChangeKind::Deleted => {
                remove_sorted(list, index);
            }
            boon::EntityChangeKind::Updated
            | boon::EntityChangeKind::Reactivated
            | boon::EntityChangeKind::LeftPvs => {}
            _ => {
                if ents
                    .get(index)
                    .is_some_and(|e| e.class_name.as_ref() == class_name)
                {
                    insert_sorted(list, index);
                } else {
                    remove_sorted(list, index);
                }
            }
        }
    }

    fn seed(
        &mut self,
        ents: &boon::EntityContainer,
        class_info: &boon::ClassInfo,
        sers: &boon::SerializerContainer,
        breakable_sub: K,
    ) {
        self.seeded = true;
        self.seed_marker = class_info
            .classes()
            .first()
            .map(|c| Arc::clone(&c.network_name));
        let max_id = class_info
            .classes()
            .iter()
            .filter_map(|c| usize::try_from(c.class_id).ok())
            .max()
            .map_or(0, |m| m + 1);
        self.class_tags.clear();
        self.class_tags.resize(max_id, ClassTag::Other);
        self.ability_by_class.clear();
        self.ability_by_class.resize(max_id, None);
        for c in class_info.classes() {
            let Ok(id) = usize::try_from(c.class_id) else {
                continue;
            };
            let name = c.network_name.as_ref();
            self.class_tags[id] = tag_of_name(name);
            self.ability_by_class[id] = sers.get(name).and_then(AbilityKeys::resolve);
        }

        self.rules.clear();
        self.controllers.clear();
        self.pawns.clear();
        self.teams.clear();
        self.idols.clear();
        self.idol_returns.clear();
        self.pickup_mods.clear();
        self.heals.clear();
        self.tough_crates.clear();
        self.doorways.clear();
        self.troopers.clear();
        self.zip_nodes.clear();
        self.koths.clear();
        self.pickups.clear();
        self.objectives.clear();
        self.abilities.clear();

        // `ents.iter()` yields slotted entities in ascending index order.
        for (idx, e) in ents.iter() {
            let tag = self.tag_of(e.class_id, &e.class_name);
            if let Some(ak) = self.ability_keys_of(e.class_id, &e.class_name, sers) {
                self.abilities.push((idx, ak));
            }
            match tag {
                ClassTag::Other => {}
                ClassTag::Rules => self.rules.push(idx),
                ClassTag::Controller => self.controllers.push(idx),
                ClassTag::Pawn => self.pawns.push(idx),
                ClassTag::Team => self.teams.push((idx, true)),
                ClassTag::Idol => self.idols.push(idx),
                ClassTag::IdolReturn => self.idol_returns.push(idx),
                ClassTag::PickupMod => self.pickup_mods.push(idx),
                ClassTag::Heal => self.heals.push(idx),
                ClassTag::Breakable => {
                    if e.get_i64(breakable_sub) as u32 == TOUGH_CRATE_TOKEN {
                        self.tough_crates.push(idx);
                    }
                }
                ClassTag::Doorway => self.doorways.push(idx),
                ClassTag::Trooper => self.troopers.push(idx),
                ClassTag::ZipNode => self.zip_nodes.push(idx),
                ClassTag::Koth => self.koths.push(idx),
                ClassTag::Pickup => self.pickups.push(idx),
                ClassTag::Objective(kind) => self.objectives.push((idx, kind)),
            }
        }
        self.dirty = Dirty::all();
        self.ability_dirty = true;
    }

    #[inline]
    fn tag_of(&self, class_id: i32, class_name: &str) -> ClassTag {
        usize::try_from(class_id)
            .ok()
            .and_then(|i| self.class_tags.get(i).copied())
            .filter(|_| !self.class_tags.is_empty())
            .unwrap_or_else(|| tag_of_name(class_name))
    }

    #[inline]
    fn ability_keys_of(
        &self,
        class_id: i32,
        class_name: &str,
        sers: &boon::SerializerContainer,
    ) -> Option<AbilityKeys> {
        if !self.ability_by_class.is_empty()
            && let Some(&ak) = usize::try_from(class_id)
                .ok()
                .and_then(|i| self.ability_by_class.get(i))
        {
            return ak;
        }
        sers.get(class_name).and_then(AbilityKeys::resolve)
    }

    /// Take and clear accumulated per-tick tracker dirty flags.
    pub fn take_dirty(&mut self) -> Dirty {
        std::mem::take(&mut self.dirty)
    }
}

/// Reusable `pawn_index -> (controller_index, controller_team)` lookup, rebuilt without heap
/// allocation only when controller or pawn entities change.
#[derive(Default)]
pub(crate) struct PawnMap {
    /// Sorted by `pawn_index`: `(pawn_index, controller_index, controller_team)`.
    entries: Vec<(i32, i32, i64)>,
    scratch: Vec<(i32, i32, i64)>,
    has_high_slot: bool,
}

impl PawnMap {
    /// Refresh when `dirty` is true. Returns whether the `pawn -> (player, team)` mapping changed.
    pub fn refresh(
        &mut self,
        ents: &boon::EntityContainer,
        controllers: &[i32],
        ctrl_pawn: K,
        ctrl_team: K,
        dirty: bool,
        max_slots: i32,
    ) -> bool {
        if !dirty {
            return false;
        }
        self.scratch.clear();
        self.has_high_slot = false;
        for &c_idx in controllers {
            let Some(c) = ents.get(c_idx) else {
                continue;
            };
            if c_idx > max_slots || c_idx < 1 {
                self.has_high_slot = true;
            }
            if let Some(p) = c
                .get_handle(ctrl_pawn)
                .and_then(|h| ents.get_by_handle(h))
                .filter(|p| p.class_name.as_ref() == PAWN)
            {
                let row = (p.index, c.index, c.get_i64(ctrl_team));
                match self.scratch.binary_search_by_key(&p.index, |x| x.0) {
                    Ok(pos) => self.scratch[pos] = row,
                    Err(pos) => self.scratch.insert(pos, row),
                }
            }
        }
        let changed = self.entries != self.scratch;
        if changed {
            std::mem::swap(&mut self.entries, &mut self.scratch);
        }
        changed
    }

    #[inline]
    pub fn get(&self, pawn_index: i32) -> Option<(i32, i64)> {
        self.entries
            .binary_search_by_key(&pawn_index, |x| x.0)
            .ok()
            .map(|pos| (self.entries[pos].1, self.entries[pos].2))
    }

    #[inline]
    pub fn get_slot(&self, pawn_index: i32, max_slots: i32) -> Option<(i32, i64)> {
        self.get(pawn_index)
            .filter(|&(player, _)| !self.has_high_slot || (1..=max_slots).contains(&player))
    }

    #[inline]
    pub fn iter_slots(&self, max_slots: i32) -> impl Iterator<Item = (i32, i32, i64)> + '_ {
        let check = self.has_high_slot;
        self.entries
            .iter()
            .copied()
            .filter(move |&(_, player, _)| !check || (1..=max_slots).contains(&player))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use boon::{ClassEntry, ClassInfo, Entity, EntityContainer, FieldValue, SerializerContainer};

    const SUB_KEY: u64 = 7;

    fn make_entity(
        index: i32,
        serial: u32,
        class_id: i32,
        class_name: &str,
        active: bool,
        sub: Option<u32>,
    ) -> Entity {
        let mut e = Entity::from_fields(
            index,
            serial,
            class_id,
            class_name,
            active,
            Default::default(),
        )
        .expect("entity");
        if let Some(s) = sub {
            e.fields.insert(SUB_KEY, FieldValue::U32(s));
        }
        e
    }

    fn demo_class_info() -> ClassInfo {
        ClassInfo::try_from_entries([
            ClassEntry::new(1, RULES, RULES),
            ClassEntry::new(2, CONTROLLER, CONTROLLER),
            ClassEntry::new(3, PAWN, PAWN),
            ClassEntry::new(4, HEAL, HEAL),
            ClassEntry::new(5, BREAKABLE, BREAKABLE),
            ClassEntry::new(6, TROOPER, TROOPER),
            ClassEntry::new(7, TEAM, TEAM),
            ClassEntry::new(8, "CNPC_Boss_Tier2", "CNPC_Boss_Tier2"),
            ClassEntry::new(9, DOORWAY, DOORWAY),
        ])
        .expect("class info")
    }

    #[test]
    fn seeds_from_signon_and_tracks_create_pvs_delete_and_slot_reuse() {
        let info = demo_class_info();
        let sers = SerializerContainer::default();
        let mut c = EntityContainer::new();
        // Sign-on entities (changes cleared before tick 1, matching pbdems2 initialize).
        c.insert(make_entity(1, 1, 2, CONTROLLER, true, None))
            .expect("insert");
        c.insert(make_entity(5, 1, 1, RULES, true, None))
            .expect("insert");
        c.insert(make_entity(20, 1, 5, BREAKABLE, true, Some(999))) // wooden crate
            .expect("insert");
        c.insert(make_entity(
            25,
            1,
            5,
            BREAKABLE,
            true,
            Some(TOUGH_CRATE_TOKEN),
        ))
        .expect("insert");
        c.insert(make_entity(30, 1, 7, TEAM, true, None))
            .expect("insert");
        c.clear_tick_changes();

        let mut live = LiveEntities::default();
        live.sync(&c, &info, &sers, Some(SUB_KEY));
        assert_eq!(live.rules, [5]);
        assert_eq!(live.controllers, [1]);
        assert_eq!(live.tough_crates, [25], "wooden crate filtered out");
        assert_eq!(live.teams, [(30, true)]);
        let d = live.take_dirty();
        assert!(d.rules && d.controller && d.tough_crate);
        live.teams[0].1 = false;

        // Quiet tick: nothing changed, all dirty flags stay false.
        live.sync(&c, &info, &sers, Some(SUB_KEY));
        let d = live.take_dirty();
        assert!(!d.rules && !d.controller && !d.heal && !d.tough_crate);
        assert_eq!(live.teams, [(30, false)]);

        // Tick with out-of-order creates and same-tick cross-class slot replacement (slot 20
        // Breakable replaced by Heal, slot 12 Heal created, slot 8 Objective created).
        c.insert(make_entity(12, 1, 4, HEAL, true, None))
            .expect("insert");
        c.insert(make_entity(20, 2, 4, HEAL, true, None))
            .expect("insert");
        c.insert(make_entity(8, 1, 8, "CNPC_Boss_Tier2", true, None))
            .expect("insert");
        // Full-packet style overwrite on tough crate slot 25 with new serial, still tough crate.
        c.insert(make_entity(
            25,
            2,
            5,
            BREAKABLE,
            true,
            Some(TOUGH_CRATE_TOKEN),
        ))
        .expect("insert");
        live.sync(&c, &info, &sers, Some(SUB_KEY));
        assert_eq!(live.heals, [12, 20], "ascending index order maintained");
        assert_eq!(live.objectives, [(8, ObjKind::Walker)]);
        assert_eq!(live.tough_crates, [25]);
        let d = live.take_dirty();
        assert!(d.heal && d.tough_crate && !d.rules);
        c.clear_tick_changes();

        // Tough crate slot 25 replaced by a non-tough breakable -> removed from tough_crates.
        c.insert(make_entity(25, 3, 5, BREAKABLE, true, Some(123)))
            .expect("insert");
        live.sync(&c, &info, &sers, Some(SUB_KEY));
        assert!(live.tough_crates.is_empty());
        assert!(live.take_dirty().tough_crate);
        c.clear_tick_changes();

        // New ClassInfo instance (e.g. spliced segment or schema reload) triggers clean re-seed.
        let mut c2 = EntityContainer::new();
        c2.insert(make_entity(3, 1, 6, TROOPER, true, None))
            .expect("insert");
        c2.clear_tick_changes();
        let info2 = demo_class_info();
        live.sync(&c2, &info2, &sers, Some(SUB_KEY));
        assert!(live.heals.is_empty());
        assert_eq!(live.troopers, [3]);
        assert!(live.take_dirty().rules);
    }

    #[test]
    fn pvs_leave_reactivate_delete_and_pawn_map_change_detection() {
        let info = demo_class_info();
        let sers = SerializerContainer::default();
        let mut c = EntityContainer::new();
        c.insert(make_entity(10, 1, 4, HEAL, true, None))
            .expect("insert");
        c.insert(make_entity(20, 1, 5, BREAKABLE, true, Some(999)))
            .expect("insert");
        c.insert(make_entity(
            25,
            1,
            5,
            BREAKABLE,
            true,
            Some(TOUGH_CRATE_TOKEN),
        ))
        .expect("insert");
        c.insert(make_entity(30, 1, 7, TEAM, true, None))
            .expect("insert");
        c.clear_tick_changes();

        let mut live = LiveEntities::default();
        live.sync(&c, &info, &sers, Some(SUB_KEY));
        let _ = live.take_dirty();
        live.teams[0].1 = false;

        // LeftPvs keeps slotted indices intact; wooden crate LeftPvs does NOT dirty tough_crate,
        // whereas tough crate LeftPvs DOES mark tough_crate dirty so crate_tick notices absence.
        live.apply_change(
            &c,
            &sers,
            Some(SUB_KEY),
            boon::EntityChangeKind::LeftPvs,
            20,
            5,
            BREAKABLE,
        );
        assert!(!live.take_dirty().tough_crate);
        live.apply_change(
            &c,
            &sers,
            Some(SUB_KEY),
            boon::EntityChangeKind::LeftPvs,
            25,
            5,
            BREAKABLE,
        );
        assert!(live.take_dirty().tough_crate);
        assert_eq!(live.tough_crates, [25], "dormant slot stays indexed");

        // Team LeftPvs doesn't mark team dirty; Reactivated does; Deleted removes it.
        live.apply_change(
            &c,
            &sers,
            Some(SUB_KEY),
            boon::EntityChangeKind::LeftPvs,
            30,
            7,
            TEAM,
        );
        assert_eq!(live.teams, [(30, false)]);
        live.apply_change(
            &c,
            &sers,
            Some(SUB_KEY),
            boon::EntityChangeKind::Reactivated,
            30,
            7,
            TEAM,
        );
        assert_eq!(live.teams, [(30, true)]);
        live.apply_change(
            &c,
            &sers,
            Some(SUB_KEY),
            boon::EntityChangeKind::Deleted,
            30,
            7,
            TEAM,
        );
        assert!(live.teams.is_empty());
        live.apply_change(
            &c,
            &sers,
            Some(SUB_KEY),
            boon::EntityChangeKind::Deleted,
            10,
            4,
            HEAL,
        );
        assert!(live.heals.is_empty());
        assert!(live.take_dirty().heal);

        // PawnMap::refresh reports `true` only when the pawn->(player, team) mapping changes.
        const PAWN_KEY: u64 = 11;
        const TEAM_KEY: u64 = 12;
        let handle = |idx: u32, serial: u32| (serial << 14) | idx;
        let mut pc = EntityContainer::new();
        let mut ctrl = make_entity(2, 1, 2, CONTROLLER, true, None);
        ctrl.fields
            .insert(PAWN_KEY, FieldValue::U32(handle(100, 3)));
        ctrl.fields.insert(TEAM_KEY, FieldValue::I32(2));
        pc.insert(ctrl).expect("insert");
        pc.insert(make_entity(100, 3, 3, PAWN, true, None))
            .expect("insert");

        let mut pm = PawnMap::default();
        assert!(pm.refresh(&pc, &[2], Some(PAWN_KEY), Some(TEAM_KEY), true, 64));
        assert_eq!(pm.get_slot(100, 64), Some((2, 2)));
        // Pawn moved (dirty = true), but handle/serial/team are unchanged -> returns false.
        assert!(!pm.refresh(&pc, &[2], Some(PAWN_KEY), Some(TEAM_KEY), true, 64));
        // Respawn into a new pawn slot -> returns true.
        let mut ctrl2 = make_entity(2, 1, 2, CONTROLLER, true, None);
        ctrl2
            .fields
            .insert(PAWN_KEY, FieldValue::U32(handle(105, 1)));
        ctrl2.fields.insert(TEAM_KEY, FieldValue::I32(2));
        pc.insert(ctrl2).expect("insert");
        pc.insert(make_entity(105, 1, 3, PAWN, true, None))
            .expect("insert");
        assert!(pm.refresh(&pc, &[2], Some(PAWN_KEY), Some(TEAM_KEY), true, 64));
        assert_eq!(pm.get_slot(100, 64), None);
        assert_eq!(pm.get_slot(105, 64), Some((2, 2)));
    }

    #[test]
    fn doorway_tracks_create_update_pvs_delete_and_slot_reuse() {
        let info = demo_class_info();
        let sers = SerializerContainer::default();
        let mut c = EntityContainer::new();
        c.clear_tick_changes();

        let mut live = LiveEntities::default();
        live.sync(&c, &info, &sers, Some(SUB_KEY));
        let _ = live.take_dirty();
        assert!(live.doorways.is_empty());

        // Created out of order: ascending index order and dirty.doorway maintained.
        c.insert(make_entity(200, 1, 9, DOORWAY, true, None))
            .expect("insert");
        c.insert(make_entity(50, 1, 9, DOORWAY, true, None))
            .expect("insert");
        live.sync(&c, &info, &sers, Some(SUB_KEY));
        assert_eq!(live.doorways, [50, 200]);
        assert!(live.take_dirty().doorway);
        c.clear_tick_changes();

        // Quiet tick: dirty.doorway stays false.
        live.sync(&c, &info, &sers, Some(SUB_KEY));
        assert!(!live.take_dirty().doorway);

        // Updated, LeftPvs, and Reactivated keep the slotted index and set dirty.doorway so
        // `door_tick` observes link-handle updates and PVS dormancy/re-entry.
        for kind in [
            boon::EntityChangeKind::Updated,
            boon::EntityChangeKind::LeftPvs,
            boon::EntityChangeKind::Reactivated,
        ] {
            live.apply_change(&c, &sers, Some(SUB_KEY), kind, 50, 9, DOORWAY);
            assert_eq!(live.doorways, [50, 200]);
            assert!(live.take_dirty().doorway);
        }

        // Same-slot reuse by another doorway (Deleted + Created) keeps the slot indexed and dirty.
        c.insert(make_entity(50, 2, 9, DOORWAY, true, None))
            .expect("insert");
        live.sync(&c, &info, &sers, Some(SUB_KEY));
        assert_eq!(live.doorways, [50, 200]);
        assert!(live.take_dirty().doorway);
        c.clear_tick_changes();

        // Cross-class slot reuse (slot 50 replaced by HEAL) removes 50 from doorways and marks
        // both doorway and heal dirty.
        c.insert(make_entity(50, 3, 4, HEAL, true, None))
            .expect("insert");
        live.sync(&c, &info, &sers, Some(SUB_KEY));
        assert_eq!(live.doorways, [200]);
        assert_eq!(live.heals, [50]);
        let d = live.take_dirty();
        assert!(d.doorway && d.heal);
        c.clear_tick_changes();

        // Deleted removes the remaining doorway and sets dirty.doorway.
        live.apply_change(
            &c,
            &sers,
            Some(SUB_KEY),
            boon::EntityChangeKind::Deleted,
            200,
            9,
            DOORWAY,
        );
        assert!(live.doorways.is_empty());
        assert!(live.take_dirty().doorway);
    }
}
