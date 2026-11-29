//! A board as a file (`.mapcro.json`, spec §6): the records an export writes and the checks an
//! import passes them through. The file's envelope (header, version, migrations) is the
//! server's (`crates/server/src/boardfile.rs`); this is the part that needs the schema's own
//! rules.
//!
//! An export is the board as it reads: live records only. A deleted record, and everything in a
//! deleted scene, is history (undo's), not content, and someone who deleted it expects it gone.
//!
//! An import is untrusted. Every record goes through the same checks an edit's `Create` does,
//! admission included (`Admit`: a file brings in nothing a transaction couldn't), plus the
//! checks genesis makes true for the records no edit creates (the board's title and the
//! roster), and then the whole-board invariants. Every id is replaced by a fresh one, so a file
//! chooses none of the new board's ids.

use crate::Op;
use crate::doc::Doc;
use crate::ids::RecordId;
use crate::map_state::Admit;
use crate::records::{Record, SLOTS_PER_TEAM};
use crate::validate::{self, LIMITS, Reject};
use std::collections::{BTreeMap, BTreeSet};

/// The board's live records, as a file holds them. A live scene under a deleted one is listed
/// under its nearest live ancestor, as the board shows it.
pub fn export_records(doc: &Doc) -> Vec<(RecordId, Record)> {
    let live_scene = |id: RecordId| matches!(doc.live(id), Some(Record::Scene(_)));
    doc.iter_live()
        .filter(|(_, r)| r.scene().is_none_or(live_scene))
        .map(|(id, r)| {
            let mut r = r.clone();
            match &mut r {
                Record::Scene(s) => s.parent = live_ancestor(doc, s.parent),
                // A title is one line (an import refuses two). Edits took a newline before
                // 2026-11-11, so a stored board can hold one: it's written as a space.
                Record::BoardMeta(m) if m.title.contains('\n') => {
                    m.title = m.title.replace('\n', " ")
                }
                _ => {}
            }
            (id, r)
        })
        .collect()
}

/// `parent`, or the first live scene above it (deleted scenes keep their own parent).
fn live_ancestor(doc: &Doc, parent: Option<RecordId>) -> Option<RecordId> {
    let mut at = parent;
    for _ in 0..=LIMITS.max_records {
        let p = at?;
        match doc.get(p).map(|e| (&e.record, e.deleted)) {
            Some((Record::Scene(_), false)) => return Some(p),
            Some((Record::Scene(s), true)) => at = s.parent,
            _ => return None,
        }
    }
    None
}

/// Build a new board from a file's records, under fresh ids from `next_id`, or say why not.
/// Nothing partial: the board is whole and valid, or there is no board. `admit` is what may
/// come in now (the server's is `Admit::DEPLOYED`): a record it refuses refuses the file.
pub fn import_records(
    records: Vec<(RecordId, Record)>,
    mut next_id: impl FnMut() -> RecordId,
    admit: &Admit,
) -> Result<Doc, Reject> {
    if records.len() > LIMITS.max_records {
        return Err(Reject::TooManyRecords);
    }
    records.iter().try_for_each(|(_, r)| admit.record(r))?;
    if records
        .iter()
        .filter(|(_, r)| matches!(r, Record::Scene(_)))
        .count()
        > LIMITS.max_scenes
    {
        return Err(Reject::TooManyScenes);
    }
    // Fresh ids, one per record; an id the file uses twice is refused.
    let mut fresh: BTreeMap<RecordId, RecordId> = BTreeMap::new();
    let mut used = BTreeSet::new();
    for (old, _) in &records {
        let new = (0..8)
            .map(|_| next_id())
            .find(|id| !used.contains(id))
            .ok_or(Reject::IdTaken)?;
        used.insert(new);
        if fresh.insert(*old, new).is_some() {
            return Err(Reject::IdTaken);
        }
    }
    let mut meta_roster = Vec::new();
    let mut scenes = Vec::new();
    let mut rest = Vec::new();
    for (old, mut r) in records {
        let id = fresh[&old];
        if let Some(scene) = r.scene_mut() {
            *scene = *fresh.get(scene).ok_or(Reject::NoSuchScene)?;
        }
        match &mut r {
            Record::PlayerState(p) => p.slot = *fresh.get(&p.slot).ok_or(Reject::NoSuchSlot)?,
            Record::Scene(s) => {
                if let Some(p) = s.parent {
                    s.parent = Some(*fresh.get(&p).ok_or(Reject::NoSuchScene)?);
                }
            }
            _ => {}
        }
        match r {
            Record::BoardMeta(_) | Record::RosterSlot(_) => meta_roster.push((id, r)),
            Record::Scene(_) => scenes.push((id, r)),
            _ => rest.push((id, r)),
        }
    }

    let mut doc = Doc::default();
    // The title and the roster: genesis makes them, so no edit's checks cover them.
    let mut seats = BTreeSet::new();
    for (id, r) in meta_roster {
        match &r {
            Record::BoardMeta(m) => validate::check_line(&m.title, LIMITS.max_title)?,
            Record::RosterSlot(s) => {
                validate::check_text(&s.name, LIMITS.max_name)?;
                if s.slot >= SLOTS_PER_TEAM {
                    return Err(Reject::OutOfBounds);
                }
                if !seats.insert((s.team, s.slot)) {
                    return Err(Reject::Duplicate);
                }
            }
            _ => unreachable!("sorted above"),
        }
        doc.insert(id, r);
    }
    // Scenes, each after its parent (a `Create` needs the parent live). One that never gets
    // its turn is in a loop, or under something that isn't a scene.
    while !scenes.is_empty() {
        let before = scenes.len();
        let mut waiting = Vec::new();
        for (id, r) in scenes {
            let ready = match &r {
                Record::Scene(s) => s.parent.is_none_or(|p| doc.live(p).is_some()),
                _ => true,
            };
            if ready {
                validate::apply_op(&mut doc, &Op::Create { id, record: r }, true)?;
            } else {
                waiting.push((id, r));
            }
        }
        if waiting.len() == before {
            return Err(Reject::SceneCycle);
        }
        scenes = waiting;
    }
    for (id, r) in rest {
        validate::apply_op(&mut doc, &Op::Create { id, record: r }, true)?;
    }
    validate::check_invariants(&doc)?;
    Ok(doc)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::records::{BoardMeta, Callout, Note, PlayerState, Scene, Stroke, WorldPos};
    use crate::{OrderKey, Tx, TxKind, apply_tx, genesis};

    fn counter(start: u128) -> impl FnMut() -> RecordId {
        let mut n = start;
        move || {
            n += 1;
            RecordId(n)
        }
    }

    fn board() -> Doc {
        genesis(counter(0), "Scrim prep")
    }

    fn scene_of(doc: &Doc) -> RecordId {
        doc.iter_live()
            .find(|(_, r)| matches!(r, Record::Scene(_)))
            .map(|(id, _)| id)
            .expect("scene")
    }

    fn edit(doc: &mut Doc, ops: Vec<Op>) {
        apply_tx(
            doc,
            &Tx {
                client: crate::ClientId(1),
                cseq: 0,
                kind: TxKind::Edit,
                ops,
            },
        )
        .expect("valid edit");
    }

    fn scene(name: &str, parent: Option<RecordId>) -> Record {
        Record::Scene(Scene {
            name: name.into(),
            order: OrderKey::first(),
            clock: None,
            source: None,
            live: false,
            parent,
        })
    }

    /// Create a scene `id` with its twelve players (ids from `id * 100`), as the client does.
    fn new_scene(doc: &Doc, id: u128, name: &str, parent: Option<RecordId>) -> Vec<Op> {
        let mut ops = vec![Op::Create {
            id: RecordId(id),
            record: scene(name, parent),
        }];
        let slots: Vec<_> = doc
            .iter_live()
            .filter_map(|(sid, r)| match r {
                Record::RosterSlot(s) => Some((sid, s.team, s.slot)),
                _ => None,
            })
            .collect();
        for (i, (sid, team, slot)) in slots.into_iter().enumerate() {
            ops.push(Op::Create {
                id: RecordId(id * 100 + i as u128),
                record: Record::PlayerState(PlayerState::starting(RecordId(id), sid, team, slot)),
            });
        }
        ops
    }

    /// The same records with every id moved through `map`, for comparing an import with its file.
    fn renamed(
        records: &[(RecordId, Record)],
        map: &BTreeMap<RecordId, RecordId>,
    ) -> Vec<(RecordId, Record)> {
        let mut out: Vec<_> = records
            .iter()
            .map(|(id, r)| {
                let mut r = r.clone();
                if let Some(s) = r.scene_mut() {
                    *s = map[s];
                }
                match &mut r {
                    Record::PlayerState(p) => p.slot = map[&p.slot],
                    Record::Scene(s) => s.parent = s.parent.map(|p| map[&p]),
                    _ => {}
                }
                (map[id], r)
            })
            .collect();
        out.sort_by_key(|(id, _)| *id);
        out
    }

    #[test]
    fn an_import_is_the_export_under_fresh_ids() {
        let mut doc = board();
        let s = scene_of(&doc);
        let ops = new_scene(&doc, 500, "Rotate", Some(s));
        edit(&mut doc, ops);
        edit(
            &mut doc,
            vec![
                Op::Create {
                    id: RecordId(501),
                    record: Record::Note(Note {
                        scene: s,
                        text: "push mid\nthen rotate".into(),
                    }),
                },
                Op::Create {
                    id: RecordId(502),
                    record: Record::Callout(Callout {
                        scene: s,
                        pos: WorldPos { x: 10, y: -20 },
                        text: "here".into(),
                        color: Some(3),
                        side: Default::default(),
                    }),
                },
                Op::Create {
                    id: RecordId(503),
                    record: Record::Stroke(Stroke {
                        scene: RecordId(500),
                        points: vec![WorldPos { x: 0, y: 0 }, WorldPos { x: 5, y: 9 }],
                        color: 2,
                        width: 20,
                        offset: WorldPos { x: 1, y: 1 },
                    }),
                },
            ],
        );
        let file = export_records(&doc);
        let imported =
            import_records(file.clone(), counter(10_000), &Admit::DEPLOYED).expect("imports");
        // Fresh ids are handed out in the file's order.
        let map: BTreeMap<_, _> = file
            .iter()
            .enumerate()
            .map(|(i, (id, _))| (*id, RecordId(10_001 + i as u128)))
            .collect();
        assert_eq!(export_records(&imported), renamed(&file, &map));
        assert!(
            imported.iter().all(|(id, _)| id.0 > 10_000),
            "no id is the file's"
        );
    }

    #[test]
    fn an_export_leaves_out_what_was_deleted() {
        let mut doc = board();
        let s = scene_of(&doc);
        let ops = new_scene(&doc, 500, "Gone", Some(s));
        edit(&mut doc, ops);
        let ops = new_scene(&doc, 501, "Kept", Some(RecordId(500)));
        edit(&mut doc, ops);
        edit(
            &mut doc,
            vec![
                Op::Create {
                    id: RecordId(502),
                    record: Record::Note(Note {
                        scene: RecordId(500),
                        text: "secret plan".into(),
                    }),
                },
                Op::Create {
                    id: RecordId(503),
                    record: Record::Callout(Callout {
                        scene: s,
                        pos: WorldPos::default(),
                        text: "erased".into(),
                        color: None,
                        side: Default::default(),
                    }),
                },
            ],
        );
        edit(
            &mut doc,
            vec![
                Op::Delete { id: RecordId(500) },
                Op::Delete { id: RecordId(503) },
            ],
        );
        let file = export_records(&doc);
        assert!(
            file.iter()
                .all(|(id, _)| ![RecordId(500), RecordId(502), RecordId(503)].contains(id)),
            "{file:?}"
        );
        // The scene under the deleted one moves up to where the board shows it.
        assert!(file.iter().any(|(id, r)| *id == RecordId(501)
            && matches!(r, Record::Scene(sc) if sc.parent == Some(s))));
        import_records(file, counter(10_000), &Admit::DEPLOYED).expect("still a whole board");
    }

    /// A title is one line on every path: an edit can't make it two (security review F5: a
    /// two-line title made every download of its board unimportable), and a board stored
    /// before edits refused one is written with a space.
    #[test]
    fn a_title_is_one_line() {
        let mut doc = board();
        let meta = doc
            .iter_live()
            .find(|(_, r)| matches!(r, Record::BoardMeta(_)))
            .map(|(id, _)| id)
            .expect("meta");
        let set = |t: &str| Tx {
            client: crate::ClientId(1),
            cseq: 0,
            kind: TxKind::Edit,
            ops: vec![Op::Set {
                id: meta,
                value: crate::FieldValue::Title(t.into()),
            }],
        };
        assert_eq!(apply_tx(&mut doc, &set("two\nlines")), Err(Reject::BadText));
        assert_eq!(apply_tx(&mut doc, &set("bell\u{7}")), Err(Reject::BadText));
        apply_tx(&mut doc, &set("one line")).expect("a title");

        let stored = crate::retitle(board(), "two\nlines");
        let mut file = export_records(&stored);
        assert_eq!(title_of(&mut file), "two lines");
        import_records(file, counter(10_000), &Admit::DEPLOYED).expect("its download imports");
    }

    fn with(
        mut file: Vec<(RecordId, Record)>,
        f: impl FnOnce(&mut Vec<(RecordId, Record)>),
    ) -> Vec<(RecordId, Record)> {
        f(&mut file);
        file
    }

    fn title_of(file: &mut [(RecordId, Record)]) -> &mut String {
        file.iter_mut()
            .find_map(|(_, r)| match r {
                Record::BoardMeta(m) => Some(&mut m.title),
                _ => None,
            })
            .expect("meta")
    }

    #[test]
    fn bad_files_are_refused_whole() {
        let file = export_records(&board());
        let s = scene_of(&board());
        let refuse = |f: Vec<(RecordId, Record)>| {
            import_records(f, counter(10_000), &Admit::DEPLOYED).expect_err("refused")
        };
        let note = |id: u128, scene: RecordId, text: String| {
            (RecordId(id), Record::Note(Note { scene, text }))
        };

        assert_eq!(
            refuse(with(file.clone(), |f| *title_of(f) =
                "x".repeat(LIMITS.max_title + 1))),
            Reject::TextTooLong
        );
        assert_eq!(
            refuse(with(file.clone(), |f| *title_of(f) = "two\nlines".into())),
            Reject::BadText
        );
        assert_eq!(
            refuse(with(file.clone(), |f| *title_of(f) = "bell\u{7}".into())),
            Reject::BadText
        );
        assert_eq!(
            refuse(with(file.clone(), |f| f.push(note(
                900,
                s,
                "x".repeat(LIMITS.max_note + 1)
            )))),
            Reject::TextTooLong
        );
        // A reference to a record the file doesn't have.
        assert_eq!(
            refuse(with(file.clone(), |f| f.push(note(
                900,
                RecordId(77_777),
                "x".into()
            )))),
            Reject::NoSuchScene
        );
        // The same id twice.
        assert_eq!(
            refuse(with(file.clone(), |f| f.push(note(1, s, "x".into())))),
            Reject::IdTaken
        );
        // Two titles, a missing roster seat, a seat twice, a seat out of range.
        assert_eq!(
            refuse(with(file.clone(), |f| f.push((
                RecordId(900),
                Record::BoardMeta(BoardMeta { title: "b".into() })
            )))),
            Reject::Immutable
        );
        let first_slot = |f: &mut Vec<(RecordId, Record)>| {
            f.iter()
                .position(|(_, r)| matches!(r, Record::RosterSlot(_)))
                .expect("slot")
        };
        assert_eq!(
            refuse(with(file.clone(), |f| {
                let i = first_slot(f);
                f.remove(i);
            })),
            Reject::NoSuchSlot
        );
        assert_eq!(
            refuse(with(file.clone(), |f| {
                let i = first_slot(f);
                if let Record::RosterSlot(r) = &mut f[i].1 {
                    r.slot = 1;
                }
            })),
            Reject::Duplicate
        );
        assert_eq!(
            refuse(with(file.clone(), |f| {
                let i = first_slot(f);
                if let Record::RosterSlot(r) = &mut f[i].1 {
                    r.slot = SLOTS_PER_TEAM;
                }
            })),
            Reject::OutOfBounds
        );
        // A stroke past the point cap; a position off the map.
        let stroke = |n: usize, x: i32| {
            Record::Stroke(Stroke {
                scene: s,
                points: vec![WorldPos { x, y: 0 }; n],
                color: 0,
                width: 10,
                offset: WorldPos::default(),
            })
        };
        assert_eq!(
            refuse(with(file.clone(), |f| f.push((
                RecordId(900),
                stroke(LIMITS.max_stroke_points + 1, 0)
            )))),
            Reject::BadStroke
        );
        assert_eq!(
            refuse(with(file.clone(), |f| f
                .push((RecordId(900), stroke(2, LIMITS.max_coord + 1))))),
            Reject::OutOfBounds
        );
        // Scenes in a loop; a scene missing its players.
        assert_eq!(
            refuse(with(file.clone(), |f| {
                f.push((RecordId(900), scene("a", Some(RecordId(901)))));
                f.push((RecordId(901), scene("b", Some(RecordId(900)))));
            })),
            Reject::SceneCycle
        );
        assert_eq!(
            refuse(with(file.clone(), |f| f
                .push((RecordId(900), scene("bare", None))))),
            Reject::IncompleteScene
        );
        // Too many records, and too many scenes, before any is looked at.
        let many: Vec<_> = (0..=LIMITS.max_records as u128)
            .map(|i| note(1000 + i, s, String::new()))
            .collect();
        assert_eq!(
            refuse(with(file.clone(), |f| f.extend(many))),
            Reject::TooManyRecords
        );
        let scenes: Vec<_> = (0..=LIMITS.max_scenes as u128)
            .map(|i| (RecordId(1000 + i), scene("s", None)))
            .collect();
        assert_eq!(
            refuse(with(file.clone(), |f| f.extend(scenes))),
            Reject::TooManyScenes
        );
        // A record no file may make twice per scene.
        assert_eq!(
            refuse(with(file, |f| f
                .extend([note(900, s, "a".into()), note(901, s, "b".into())]))),
            Reject::Duplicate
        );
    }

    /// A file can't bring in what a transaction can't (map-state spec §4.3): a registry row or
    /// a scene's state whose reader is still being deployed. The same file imports once they
    /// are written.
    #[test]
    fn a_file_carrying_an_ahead_row_or_kind_is_refused_until_it_is_live() {
        use crate::map_state::{More, MoreValue, RowId, Status};
        use crate::records::SceneState;
        let file = export_records(&board());
        let s = scene_of(&board());
        let hero = RowId::of("hero").expect("row");
        let with_hero = with(file.clone(), |f| {
            let p = f
                .iter_mut()
                .find_map(|(_, r)| {
                    if let Record::PlayerState(p) = r {
                        Some(p)
                    } else {
                        None
                    }
                })
                .expect("player");
            p.more = [(hero, MoreValue::Int(13))].into_iter().collect();
        });
        let with_state = with(file.clone(), |f| {
            f.push((
                RecordId(900),
                Record::SceneState(SceneState {
                    scene: s,
                    more: More::default(),
                }),
            ))
        });
        let ahead = Admit {
            row: |_| Status::Ahead,
            scene_state: Status::Ahead,
            unfit_undo: Status::Ahead,
            ..Admit::AHEAD
        };
        assert_eq!(
            import_records(with_hero.clone(), counter(10_000), &ahead).expect_err("refused"),
            Reject::WrongField
        );
        assert_eq!(
            import_records(with_state.clone(), counter(10_000), &ahead).expect_err("refused"),
            Reject::Immutable
        );
        import_records(file, counter(10_000), &ahead).expect("a board with neither imports");
        // The row live, the kind still ahead: the hero's value comes in, the scene's state doesn't.
        let row_live = Admit {
            row: |_| Status::Live,
            scene_state: Status::Ahead,
            unfit_undo: Status::Ahead,
            ..Admit::AHEAD
        };
        let doc = import_records(with_hero, counter(10_000), &row_live).expect("imports");
        let held = doc
            .iter_live()
            .filter_map(|(_, r)| r.more())
            .filter_map(|(_, m)| m.get(hero).cloned())
            .collect::<Vec<_>>();
        assert_eq!(held, [MoreValue::Int(13)]);
        assert_eq!(
            import_records(with_state.clone(), counter(10_000), &row_live).expect_err("refused"),
            Reject::Immutable
        );
        let doc = import_records(with_state, counter(10_000), &Admit::READS).expect("imports");
        assert_eq!(
            doc.iter_live()
                .filter(|(_, r)| matches!(r, Record::SceneState(_)))
                .count(),
            1
        );
    }
}
