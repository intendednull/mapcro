//! What simulated users do. Honest behaviours build edits from what their own view shows, the
//! way the UI would; attackers send whatever they like.

use crate::{Driver, World};
use mapcro_engine::{ClientMsg, Replica, UndoError};
use mapcro_schema::{
    Arrow, Callout, Entity, FieldValue, HeroId, Kind, More, MoreValue, Note, ObjectiveKey,
    ObjectiveState, ObjectiveStatus, Op, OrderKey, PlayerState, Record, RecordId, RowId, Scene,
    SceneState, Side, Team, Tx, TxKind, WorldPos,
};
use rand::Rng;
use rand::seq::IndexedRandom;
use rand_chacha::ChaCha8Rng;

#[derive(Clone, Copy, Debug)]
pub enum Behaviour {
    /// Drags heroes around: lots of concurrent writes to the same few fields.
    Dragger,
    /// Edits everything: names, objectives, arrows, callouts, notes.
    Editor,
    /// Adds, deletes and reorders scenes.
    SceneShuffler,
    /// Edits a little, undoes and redoes a lot.
    Undoer,
    /// Fills one hero's registry lists to their caps and clears them, undoing and redoing a
    /// lot: two of them keep one record at its byte cap (`max_more_bytes`).
    Filler,
}

impl Behaviour {
    pub fn for_index(i: usize) -> Self {
        use Behaviour::{Dragger, Editor, Filler, SceneShuffler, Undoer};
        [Dragger, Undoer, Editor, SceneShuffler, Filler, Filler][i % 6]
    }
}

pub(crate) fn act(world: &mut World, i: usize) -> Result<(), String> {
    // Ids an attacker can learn: every entry carries its author's client id.
    let known_ids: Vec<mapcro_schema::ClientId> =
        world.stored_log.iter().map(|t| t.client).collect();
    let World {
        rng,
        clients,
        stats,
        ..
    } = world;
    let c = &mut clients[i];
    let line = match &mut c.driver {
        // An honest viewer's UI offers no editing.
        Driver::Replica { .. } if c.role == mapcro_engine::Role::View => return Ok(()),
        Driver::Replica { replica, behaviour } => {
            let undo_bias = match behaviour {
                Behaviour::Undoer | Behaviour::Filler => 50,
                _ => 8,
            };
            let roll = rng.random_range(0..100);
            // Undoers and Fillers re-decide half their steps from the view, as the client does
            // for a hero's record (TD-145): `undo_as` and `redo_as`.
            let decides = matches!(behaviour, Behaviour::Undoer | Behaviour::Filler)
                && rng.random_range(0..2) == 0;
            if roll < undo_bias / 2 && replica.can_undo() {
                stats.undos += 1;
                if decides {
                    let (ops, carry) =
                        decided(rng, replica.view(), replica.next_undo().unwrap_or_default());
                    describe("undo as decided", replica.undo_as(ops, carry), &mut c.up)
                } else {
                    describe("undo", replica.undo(), &mut c.up)
                }
            } else if roll < undo_bias && replica.can_redo() {
                stats.undos += 1;
                if decides {
                    let (ops, carry) =
                        decided(rng, replica.view(), replica.next_redo().unwrap_or_default());
                    describe("redo as decided", replica.redo_as(ops, carry), &mut c.up)
                } else {
                    describe("redo", replica.redo(), &mut c.up)
                }
            } else {
                let ops = edit_ops(rng, replica, *behaviour);
                if ops.is_empty() {
                    return Ok(());
                }
                stats.edits += 1;
                match replica.edit(ops) {
                    Ok(msg) => {
                        c.up.extend(msg);
                        "edit".to_string()
                    }
                    // A generated edit can be invalid (e.g. deleting the last scene); the local
                    // check refuses it, exactly as the UI would.
                    Err(r) => format!("edit refused locally: {r}"),
                }
            }
        }
        Driver::Attacker {
            client, next_cseq, ..
        } => {
            if c.conn.is_none() {
                // Reconnect claiming an honest client's (public) id, with a wrong secret.
                if let Some(victim) = known_ids.choose(rng).copied()
                    && rng.random_range(0..4) == 0
                {
                    *client = victim;
                    *next_cseq = 0;
                }
                return Ok(());
            }
            let (tx, what) = attack(rng, *client, *next_cseq);
            if tx.cseq == *next_cseq {
                *next_cseq += 1;
            }
            c.up.push_back(ClientMsg::Submit(tx));
            format!("attack: {what}")
        }
    };
    let name = world.clients[i].name.clone();
    world.log(format!("{name}: {line}"));
    Ok(())
}

/// A step as a client re-deciding it from its view might send it (TD-145), and what it carries:
/// some ops left out (no longer fitting), some `SetIf`s whose expectation the view holds sent as
/// a whole `Set`, sometimes nothing at all; and assertions (a field's value onto itself) of what
/// the view holds of the records it writes.
fn decided(rng: &mut ChaCha8Rng, view: &mapcro_schema::Doc, step: &[Op]) -> (Vec<Op>, Vec<Op>) {
    if rng.random_range(0..8) == 0 {
        return (Vec::new(), Vec::new());
    }
    let (mut ops, mut carry) = (Vec::new(), Vec::new());
    for op in step {
        let held =
            |id: &RecordId, value: &FieldValue| view.live(*id).and_then(|r| r.get(value.field()));
        if let Op::SetIf { id, value, .. } = op
            && rng.random_range(0..4) == 0
            && let Some(now) = held(id, value)
        {
            carry.push(Op::SetIf {
                id: *id,
                expect: now.clone(),
                value: now,
            });
        }
        match (rng.random_range(0..4), op) {
            (0, _) => {}
            (1, Op::SetIf { id, expect, value }) if held(id, value).as_ref() == Some(expect) => ops
                .push(Op::Set {
                    id: *id,
                    value: value.clone(),
                }),
            _ => ops.push(op.clone()),
        }
    }
    (ops, carry)
}

fn describe(
    what: &str,
    r: Result<Option<ClientMsg>, UndoError>,
    up: &mut std::collections::VecDeque<ClientMsg>,
) -> String {
    match r {
        Ok(msg) => {
            up.extend(msg);
            what.to_string()
        }
        Err(e) => format!("{what}: {e}"),
    }
}

fn pos(rng: &mut ChaCha8Rng) -> WorldPos {
    WorldPos {
        x: rng.random_range(-10_000..=10_000),
        y: rng.random_range(-10_000..=10_000),
    }
}

fn text(rng: &mut ChaCha8Rng, max: usize) -> String {
    const WORDS: &[&str] = &[
        "mid", "push", "rotate", "east", "walker", "smoke", "bridge", "→", "ünder", "boss",
    ];
    let n = rng.random_range(0..=3);
    let s: Vec<&str> = (0..n).map(|_| *WORDS.choose(rng).unwrap_or(&"x")).collect();
    s.join(" ").chars().take(max).collect()
}

/// A scene's name: up to `max_scene_name` characters, over a roster name's 24 about half the
/// time (feedback #56).
fn scene_name(rng: &mut ChaCha8Rng) -> String {
    const WORDS: &[&str] = &[
        "12:40", "walker", "fight", "mid", "they", "collapse", "ünder", "→", "bridge", "retake",
    ];
    let n = rng.random_range(0..=9);
    let s: Vec<&str> = (0..n).map(|_| *WORDS.choose(rng).unwrap_or(&"x")).collect();
    s.join(" ")
        .chars()
        .take(mapcro_schema::LIMITS.max_scene_name)
        .collect()
}

const SIDES: [Side; 4] = [Side::Above, Side::Below, Side::Left, Side::Right];

/// A legal value for a registry row, or `None` to clear it (one time in four).
fn more_value(rng: &mut ChaCha8Rng, key: RowId) -> Option<MoreValue> {
    if rng.random_range(0..4) == 0 {
        return None;
    }
    Some(match key.row().kind {
        Kind::Bool => MoreValue::Bool(rng.random()),
        Kind::Int { min, max } => MoreValue::Int(rng.random_range(min..=max.min(min + 60))),
        Kind::Text { max } => MoreValue::Text(text(rng, max).into()),
        Kind::Pos => MoreValue::Pos(pos(rng)),
        Kind::Ints { len, min, max } => {
            let n = rng.random_range(0..=len.min(24));
            MoreValue::Ints(
                (0..n)
                    .map(|_| rng.random_range(min..=max.min(min + 9_000)))
                    .collect(),
            )
        }
    })
}

/// A write to one registry row of `entity`: a field like any other (map-state spec §4.2).
fn more_write(rng: &mut ChaCha8Rng, entity: Entity) -> Option<FieldValue> {
    let rows: Vec<RowId> = RowId::all().filter(|r| r.row().entity == entity).collect();
    let key = *rows.choose(rng)?;
    Some(FieldValue::More {
        key,
        value: more_value(rng, key),
    })
}

fn live_ids(r: &Replica, pred: impl Fn(&Record) -> bool) -> Vec<RecordId> {
    r.view()
        .iter_live()
        .filter(|(_, rec)| pred(rec))
        .map(|(id, _)| id)
        .collect()
}

fn pick(rng: &mut ChaCha8Rng, v: &[RecordId]) -> Option<RecordId> {
    v.choose(rng).copied()
}

fn edit_ops(rng: &mut ChaCha8Rng, r: &Replica, b: Behaviour) -> Vec<Op> {
    let scenes = live_ids(r, |x| matches!(x, Record::Scene(_)));
    let players = live_ids(r, |x| matches!(x, Record::PlayerState(_)));
    let Some(scene) = pick(rng, &scenes) else {
        return vec![];
    };
    let new_id = RecordId(rng.random());
    let choice = match b {
        // 19: a hero's registry values, written as often as its typed fields. 22: a placed
        // thing's look, which several people change and undo at once.
        Behaviour::Dragger | Behaviour::Undoer => [0, 1, 2, 19, 22][rng.random_range(0..5)],
        Behaviour::Filler => 21,
        Behaviour::Editor => match rng.random_range(0..7) {
            0 => 15,
            1 => [19, 20][rng.random_range(0..2)],
            2 => 22,
            _ => rng.random_range(0..12),
        },
        Behaviour::SceneShuffler => [12, 13, 14, 16, 17, 18, 20, 23, 0]
            .choose(rng)
            .copied()
            .unwrap_or(0),
    };
    let set = |id: Option<RecordId>, value: FieldValue| {
        id.map(|id| vec![Op::Set { id, value }]).unwrap_or_default()
    };
    match choice {
        0 | 1 => {
            let p = pick(rng, &players);
            set(p, FieldValue::PlayerPos(pos(rng)))
        }
        2 => {
            let p = pick(rng, &players);
            if rng.random() {
                if rng.random() {
                    set(p, FieldValue::PlayerAlive(rng.random()))
                } else {
                    set(p, FieldValue::PlayerVisible(rng.random()))
                }
            } else {
                if rng.random() {
                    set(
                        p,
                        FieldValue::PlayerSouls(Some(rng.random_range(0..60_000))),
                    )
                } else {
                    let cd = if rng.random_range(0..4) == 0 {
                        None
                    } else {
                        Some(rng.random_range(0..=100))
                    };
                    set(p, FieldValue::PlayerUltCooldown(cd))
                }
            }
        }
        3 => {
            let slots = live_ids(r, |x| matches!(x, Record::RosterSlot(_)));
            let s = pick(rng, &slots);
            set(s, FieldValue::RosterName(text(rng, 24)))
        }
        4 => {
            let slots = live_ids(r, |x| matches!(x, Record::RosterSlot(_)));
            let s = pick(rng, &slots);
            set(
                s,
                FieldValue::RosterHero(Some(HeroId(rng.random_range(1..60)))),
            )
        }
        5 => {
            let key = ObjectiveKey(
                [
                    format!("walker:amber:lane{}:1", rng.random_range(1..4)),
                    "mid_boss:neutral:lane4:1".to_owned(),
                    format!("camp:neutral:lane1:{}", rng.random_range(1..12)),
                    format!("rift:neutral:lane{}:1", [1, 6][rng.random_range(0..2)]),
                ][rng.random_range(0..4)]
                .clone(),
            );
            let existing = r.view().iter_live().find_map(|(id, rec)| match rec {
                Record::ObjectiveState(o) if o.scene == scene && o.key == key => Some(id),
                _ => None,
            });
            let status = *[
                ObjectiveStatus::Active,
                ObjectiveStatus::Destroyed,
                ObjectiveStatus::Hidden,
            ]
            .choose(rng)
            .unwrap_or(&ObjectiveStatus::Active);
            match existing {
                Some(id) => vec![Op::Set {
                    id,
                    value: FieldValue::ObjectiveStatus(status),
                }],
                None => vec![Op::Create {
                    id: new_id,
                    record: Record::ObjectiveState(ObjectiveState {
                        scene,
                        key,
                        status,
                        more: More::default(),
                    }),
                }],
            }
        }
        6 if rng.random() => vec![Op::Create {
            id: new_id,
            record: Record::Arrow(Arrow {
                scene,
                from: pos(rng),
                to: pos(rng),
                team: Some(Team::Amber),
                color: None,
            }),
        }],
        6 => {
            // Lane equilibrium: place or slide a lane's wave marker (two editors placing the
            // same lane at once is a Duplicate conflict, as for objectives). When the wave already
            // exists, sometimes write a lane registry row (`edges`) so sim walks all 40 rows.
            let lane = mapcro_schema::LaneKey(
                ["lane1", "lane4", "lane6"][rng.random_range(0..3)].to_owned(),
            );
            let t = rng.random_range(0..=mapcro_schema::WAVE_T_MAX);
            let existing = r.view().iter_live().find_map(|(id, rec)| match rec {
                Record::Wave(w) if w.scene == scene && w.lane == lane => Some(id),
                _ => None,
            });
            match existing {
                Some(id) if rng.random_range(0..3) == 0 => more_write(rng, Entity::Lane)
                    .map(|v| vec![Op::Set { id, value: v }])
                    .unwrap_or_default(),
                Some(id) => vec![Op::Set {
                    id,
                    value: FieldValue::WavePos(t),
                }],
                None => vec![Op::Create {
                    id: new_id,
                    record: Record::Wave(mapcro_schema::Wave {
                        scene,
                        lane,
                        t,
                        more: More::default(),
                    }),
                }],
            }
        }
        // A comment, half of them placed on a side of its own (feedback #59).
        7 => {
            let side = if rng.random() {
                *SIDES.choose(rng).unwrap_or(&Side::Above)
            } else {
                Side::Above
            };
            vec![Op::Create {
                id: new_id,
                record: Record::Callout(Callout {
                    scene,
                    pos: pos(rng),
                    text: text(rng, 80),
                    color: None,
                    side,
                }),
            }]
        }
        8 => {
            let deletable = live_ids(r, |x| {
                matches!(
                    x,
                    Record::Arrow(_)
                        | Record::Callout(_)
                        | Record::ObjectiveState(_)
                        | Record::Stroke(_)
                        | Record::Wave(_)
                        | Record::SceneState(_)
                )
            });
            pick(rng, &deletable)
                .map(|id| vec![Op::Delete { id }])
                .unwrap_or_default()
        }
        9 => {
            let callouts = live_ids(r, |x| matches!(x, Record::Callout(_)));
            set(pick(rng, &callouts), FieldValue::CalloutText(text(rng, 80)))
        }
        10 => {
            let note = r.view().iter_live().find_map(|(id, rec)| match rec {
                Record::Note(n) if n.scene == scene => Some(id),
                _ => None,
            });
            match note {
                Some(id) => vec![Op::Set {
                    id,
                    value: FieldValue::NoteText(text(rng, 4000)),
                }],
                None => vec![Op::Create {
                    id: new_id,
                    record: Record::Note(Note {
                        scene,
                        text: text(rng, 4000),
                    }),
                }],
            }
        }
        11 => {
            let meta = live_ids(r, |x| matches!(x, Record::BoardMeta(_)));
            set(pick(rng, &meta), FieldValue::Title(text(rng, 80)))
        }
        12 => {
            // New scene with its 12 player states, in one transaction.
            // Half of them nest under a scene (a tree of scenes).
            let id = new_id;
            let parent = if rng.random() { Some(scene) } else { None };
            let mut ops = vec![Op::Create {
                id,
                record: Record::Scene(Scene {
                    name: scene_name(rng),
                    order: OrderKey::between(last_order(r).as_ref(), None),
                    clock: Some(rng.random_range(0..3600)),
                    source: None,
                    live: false,
                    parent,
                }),
            }];
            for (slot, rec) in r.view().iter_live() {
                if let Record::RosterSlot(s) = rec {
                    ops.push(Op::Create {
                        id: RecordId(rng.random()),
                        record: Record::PlayerState(PlayerState::starting(
                            id, slot, s.team, s.slot,
                        )),
                    });
                }
            }
            // Half of them are snapshots: the scene's state comes with it, as Save as scene sends.
            if rng.random() {
                let more: More = RowId::all()
                    .filter(|k| k.row().entity == Entity::Scene)
                    .filter_map(|k| Some((k, more_value(rng, k)?)))
                    .collect();
                ops.push(Op::Create {
                    id: RecordId(rng.random()),
                    record: Record::SceneState(SceneState { scene: id, more }),
                });
            }
            ops
        }
        // A hero's registry value: set or cleared, one key at a time.
        19 => {
            let p = pick(rng, &players);
            more_write(rng, Entity::Hero)
                .map(|v| set(p, v))
                .unwrap_or_default()
        }
        // One hero's lists, each filled to its cap with the row's widest value, or cleared.
        // All full, they pass the record's byte cap (`max_more_bytes`), and everyone writes the
        // same hero: a write is refused for room, and an undo finds the room it left taken
        // (review F4: it is skipped, not refused).
        21 => {
            let lists: Vec<RowId> = RowId::all()
                .filter(|k| {
                    k.row().entity == Entity::Hero && matches!(k.row().kind, Kind::Ints { .. })
                })
                .collect();
            let Some(&key) = lists.choose(rng) else {
                return vec![];
            };
            let Kind::Ints { len, max, .. } = key.row().kind else {
                return vec![];
            };
            let value =
                (rng.random_range(0..3) != 0).then(|| MoreValue::Ints(vec![max; len].into()));
            set(players.first().copied(), FieldValue::More { key, value })
        }
        // The scene's state: made on first use (two editors at once is a Duplicate conflict, as
        // for objectives), then written key by key.
        20 => {
            let existing = r.view().iter_live().find_map(|(id, rec)| match rec {
                Record::SceneState(s) if s.scene == scene => Some(id),
                _ => None,
            });
            match existing {
                Some(id) => more_write(rng, Entity::Scene)
                    .map(|v| vec![Op::Set { id, value: v }])
                    .unwrap_or_default(),
                None => vec![Op::Create {
                    id: new_id,
                    record: Record::SceneState(SceneState {
                        scene,
                        more: More::default(),
                    }),
                }],
            }
        }
        // A placed thing's look, changed after it is placed (feedback #59, #60): a comment's
        // side, or the colour of a comment, an arrow or a stroke. One small last-writer-wins
        // write, skipped if someone deleted the thing meanwhile.
        22 => {
            // A kind first, then one of that kind: strokes outnumber comments ten to one.
            let kinds = [
                live_ids(r, |x| matches!(x, Record::Callout(_))),
                live_ids(r, |x| matches!(x, Record::Arrow(_))),
                live_ids(r, |x| matches!(x, Record::Stroke(_))),
            ];
            let placed: Vec<&Vec<RecordId>> = kinds.iter().filter(|ids| !ids.is_empty()).collect();
            let Some(id) = placed.choose(rng).and_then(|ids| pick(rng, ids)) else {
                return vec![];
            };
            let colour: u8 = rng.random_range(0..16);
            let value = match r.view().live(id) {
                Some(Record::Callout(_)) if rng.random() => {
                    FieldValue::CalloutSide(*SIDES.choose(rng).unwrap_or(&Side::Above))
                }
                Some(Record::Callout(_)) => {
                    FieldValue::CalloutColor((colour != 0).then_some(colour))
                }
                Some(Record::Arrow(_)) => FieldValue::ArrowColor((colour != 0).then_some(colour)),
                _ => FieldValue::StrokeColor(colour),
            };
            vec![Op::Set { id, value }]
        }
        // Rename a scene (feedback #56).
        23 => set(Some(scene), FieldValue::SceneName(scene_name(rng))),
        13 => vec![Op::Delete { id: scene }],
        // Re-parent a scene: under another (a cycle is refused, as it should be) or to the top.
        17 => {
            let parent = if rng.random_range(0..3) == 0 {
                None
            } else {
                pick(rng, &scenes)
            };
            vec![Op::Set {
                id: scene,
                value: FieldValue::SceneParent(parent),
            }]
        }
        // Delete a parent the way the UI does: its children move up to its parent first.
        18 => {
            let up = match r.view().live(scene) {
                Some(Record::Scene(s)) => s.parent,
                _ => None,
            };
            let mut ops: Vec<Op> = r
                .view()
                .iter_live()
                .filter_map(|(id, rec)| match rec {
                    Record::Scene(c) if c.parent == Some(scene) => Some(Op::Set {
                        id,
                        value: FieldValue::SceneParent(up),
                    }),
                    _ => None,
                })
                .collect();
            ops.push(Op::Delete { id: scene });
            ops
        }
        16 => set(
            Some(scene),
            FieldValue::SceneClock(Some(rng.random_range(0..3600))),
        ),
        // Move a stroke (one small write; skipped if someone deleted it meanwhile).
        15 if rng.random_range(0..3) == 0
            && !live_ids(r, |x| matches!(x, Record::Stroke(_))).is_empty() =>
        {
            let strokes = live_ids(r, |x| matches!(x, Record::Stroke(_)));
            let d = WorldPos {
                x: rng.random_range(-2000..=2000),
                y: rng.random_range(-2000..=2000),
            };
            set(pick(rng, &strokes), FieldValue::StrokeOffset(d))
        }
        15 => {
            let n = rng.random_range(2..40);
            let points = (0..n).map(|_| pos(rng)).collect();
            vec![Op::Create {
                id: new_id,
                record: Record::Stroke(mapcro_schema::Stroke {
                    scene,
                    points,
                    color: rng.random_range(0..16),
                    width: 20,
                    offset: WorldPos::default(),
                }),
            }]
        }
        _ => {
            let order = OrderKey::between(None, first_order(r).as_ref());
            vec![Op::Set {
                id: scene,
                value: FieldValue::SceneOrder(order),
            }]
        }
    }
}

fn orders(r: &Replica) -> Vec<OrderKey> {
    let mut v: Vec<OrderKey> = r
        .view()
        .iter_live()
        .filter_map(|(_, rec)| match rec {
            Record::Scene(s) => Some(s.order.clone()),
            _ => None,
        })
        .collect();
    v.sort();
    v
}
fn last_order(r: &Replica) -> Option<OrderKey> {
    orders(r).pop()
}
fn first_order(r: &Replica) -> Option<OrderKey> {
    orders(r).into_iter().next()
}

/// A hand-crafted transaction. Mostly invalid; occasionally protocol-breaking (wrong client id,
/// sequence gap), which must get the attacker disconnected and nobody else.
fn attack(rng: &mut ChaCha8Rng, client: mapcro_schema::ClientId, cseq: u64) -> (Tx, &'static str) {
    let id = RecordId(rng.random());
    let scene = RecordId(rng.random());
    let (ops, what) = match rng.random_range(0..12) {
        10 => {
            // A registry value outside its row's bounds, or of another kind.
            let key = RowId::all().next();
            let value = if rng.random() {
                MoreValue::Int(-5)
            } else {
                MoreValue::Text("x".into())
            };
            (
                key.map(|key| {
                    vec![Op::Set {
                        id,
                        value: FieldValue::More {
                            key,
                            value: Some(value),
                        },
                    }]
                })
                .unwrap_or_default(),
                "bad registry value",
            )
        }
        11 => (
            vec![Op::Create {
                id,
                record: Record::SceneState(SceneState {
                    scene,
                    more: More::default(),
                }),
            }],
            "scene state for no scene",
        ),
        0 => (
            vec![Op::Set {
                id,
                value: FieldValue::PlayerPos(WorldPos { x: i32::MAX, y: 0 }),
            }],
            "out-of-bounds write",
        ),
        1 => (
            vec![Op::Create {
                id,
                record: Record::Callout(Callout {
                    scene,
                    pos: WorldPos { x: 0, y: 0 },
                    text: "x".repeat(500),
                    color: None,
                    side: Default::default(),
                }),
            }],
            "huge text",
        ),
        2 => (
            vec![Op::Create {
                id,
                record: Record::Scene(Scene {
                    name: "bad\u{7}".into(),
                    order: OrderKey::first(),
                    clock: None,
                    source: None,
                    live: false,
                    parent: None,
                }),
            }],
            "control chars / incomplete scene",
        ),
        3 => (
            vec![Op::SetIf {
                id,
                expect: FieldValue::Title("a".into()),
                value: FieldValue::NoteText("b".into()),
            }],
            "mismatched set_if",
        ),
        4 => (vec![Op::Delete { id }], "delete unknown"),
        5 => (vec![], "empty transaction"),
        6 => (
            (0..300).map(|_| Op::Restore { id }).collect(),
            "too many ops",
        ),
        7 => (
            vec![Op::Create {
                id,
                record: Record::BoardMeta(mapcro_schema::BoardMeta {
                    title: "pwned".into(),
                }),
            }],
            "second board meta",
        ),
        8 => {
            let other = mapcro_schema::ClientId(rng.random());
            return (
                Tx {
                    client: other,
                    cseq,
                    kind: TxKind::Edit,
                    ops: vec![Op::Delete { id }],
                },
                "impersonate another client",
            );
        }
        _ => {
            return (
                Tx {
                    client,
                    cseq: cseq + 5,
                    kind: TxKind::Edit,
                    ops: vec![Op::Delete { id }],
                },
                "sequence gap",
            );
        }
    };
    (
        Tx {
            client,
            cseq,
            kind: TxKind::Edit,
            ops,
        },
        what,
    )
}
