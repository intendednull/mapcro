use super::heroes::{scalar_change, seen_intervals};
use super::*;
use crate::map;
use crate::timeline::{
    Camp, Doorway, Event, MidBoss, PowerupSpawn, REJUV_S, Rejuv, Rift, UrnSpawn, decode_troopers,
};
#[test]
fn scoreboard_changes_preserve_missing_values_and_recovery() {
    let mut out = Vec::new();
    for (sec, value) in [None, Some(5), Some(5), None, None, Some(6)]
        .into_iter()
        .enumerate()
    {
        scalar_change(&mut out, sec as u32, value);
    }
    assert_eq!(out, vec![(1, Some(5)), (3, None), (5, Some(6))]);
    let mut kills = Vec::new();
    scalar_change(&mut kills, 0, Some(0));
    scalar_change(&mut kills, 60, Some(1));
    assert_eq!(kills, vec![(0, Some(0)), (60, Some(1))]);
}

fn hero(id: i32, team: u8, alive: bool, pos: [f32; 2]) -> HeroObs {
    HeroObs {
        id,
        team,
        hero_id: 10 + id as u32,
        alive,
        pos: Some(pos),
        health: if alive { 500 } else { 0 },
        max_health: 1000,
        net_worth: 100 * id as u32,
        ..Default::default()
    }
}

fn obj_state(pos: [f32; 2], health: i32, max_health: i32, phase: i8) -> Option<ObjState> {
    Some(ObjState {
        pos,
        health,
        max_health,
        phase,
    })
}

fn seconds(n: usize) -> Vec<Sample> {
    (0..n)
        .map(|i| Sample {
            now: 100.0 + i as f32,
            ..Default::default()
        })
        .collect()
}

fn obs(seconds: Vec<Sample>) -> Obs {
    Obs {
        match_id: 42,
        build: 6813,
        game_mode: 1,
        winner: 0,
        seconds,
        ..Default::default()
    }
}

#[test]
fn only_the_standard_mode_is_read() {
    let mut s = seconds(2);
    s[0].heroes = vec![hero(1, 2, true, [0.0, 0.0])];
    assert!(derive(&obs(s.clone()), map::current()).is_ok());
    // Street Brawl, an unknown mode, and a demo that never set one.
    for mode in [4, 99, 0] {
        let o = Obs {
            game_mode: mode,
            ..obs(s.clone())
        };
        assert_eq!(
            derive(&o, map::current()).err(),
            Some(Refused::UnsupportedMode(mode)),
            "mode {mode}"
        );
    }
    assert_eq!(Refused::UnsupportedMode(4).reason(), "brawl");
    assert_eq!(Refused::UnsupportedMode(99).reason(), "unsupported_mode");
}

#[test]
fn statue_pickups_are_a_series_of_totals_where_they_change() {
    let mut s = seconds(6);
    let hp = |v: f32| Some([v, 0.0, 0.0, 0.0, 0.75]);
    // Not read, nothing yet, a first pickup, held, the hero missing for a second, a second pickup.
    for (sec, pickups) in [None, Some([0.0; 5]), hp(20.0), hp(20.0), None, hp(40.0)]
        .into_iter()
        .enumerate()
    {
        s[sec].heroes = vec![HeroObs {
            pickups,
            ..hero(1, 2, true, [0.0, 0.0])
        }];
    }
    s[4].heroes.clear();
    let t = derive(&obs(s), map::current()).expect("derives");
    assert_eq!(
        t.players[0].pickups,
        vec![
            (2, [20.0, 0.0, 0.0, 0.0, 0.75]),
            (5, [40.0, 0.0, 0.0, 0.0, 0.75])
        ]
    );
}

#[test]
fn pickup_sources_are_the_stat_viewers_tokens() {
    // The tokens 129738985's stat viewer carries (docs/research/scoreboard-values.md).
    let sources = crate::timeline::pickup_sources();
    for (token, kind, column) in [
        (305_643_471, 46, 0),
        (1_781_761_146, 46, 0),
        (2_201_601_853, 169, 1),
        (1_058_891_786, 20, 2),
        (3_448_082_679, 20, 2),
        (963_723_944, 36, 3),
        (1_657_689_550, 33, 4),
    ] {
        assert!(sources.contains(&(token, kind, column)), "{token}");
    }
    assert_eq!(sources.len(), 15);
}

#[test]
fn ult_percent_counts_down_from_a_cast() {
    assert_eq!(ult_percent(false, 0.0, 0.0, 5.0), None);
    assert_eq!(ult_percent(true, 0.0, 0.0, 5.0), Some(0));
    assert_eq!(ult_percent(true, 100.0, 200.0, 100.0), Some(100));
    assert_eq!(ult_percent(true, 100.0, 200.0, 150.0), Some(50));
    assert_eq!(ult_percent(true, 100.0, 200.0, 199.5), Some(1));
    assert_eq!(ult_percent(true, 100.0, 200.0, 200.0), Some(0));
    assert_eq!(ult_percent(true, f32::NAN, 200.0, 150.0), Some(0));
}

#[test]
fn players_by_team_and_slot_with_exact_alive_and_deaths() {
    let mut s = seconds(4);
    for (i, x) in s.iter_mut().enumerate() {
        // Controller 5 is Sapphire; 1 and 3 are Amber, in index order. 3 dies at second 2
        // and is back at the base at 3.
        x.heroes = vec![
            hero(5, 3, true, [1.0, 2.0]),
            hero(
                3,
                2,
                i != 2,
                if i == 3 {
                    [-9000.0, -9000.0]
                } else {
                    [100.4, -200.6]
                },
            ),
            hero(1, 2, true, [0.0, 0.0]),
        ];
        x.heroes[1].ult_trained = i >= 1;
        // Second 3 reads 0/0, a gap: the cooldown holds.
        x.heroes[1].ult_start = if i == 3 { 0.0 } else { 100.0 };
        x.heroes[1].ult_end = if i == 3 { 0.0 } else { 104.0 };
        x.heroes[1].net_worth = if i < 2 { 300 } else { 900 };
    }
    let mut o = obs(s);
    o.player_names.insert(3, " Coach\u{7} ".into());
    let t = derive(&o, map::current()).expect("timeline");
    assert_eq!(t.duration_s, 3);
    let slots: Vec<(String, u32, u32)> = t
        .players
        .iter()
        .map(|p| (p.team.clone(), p.slot, p.hero_id))
        .collect();
    assert_eq!(
        slots,
        [
            ("amber".into(), 0, 11),
            ("amber".into(), 1, 13),
            ("sapphire".into(), 0, 15)
        ]
    );
    let p = &t.players[1];
    assert_eq!(p.x, [Some(100), Some(100), None, Some(-9000)]);
    assert_eq!(p.y, [Some(-201), Some(-201), None, Some(-9000)]);
    assert_eq!(p.health, [50, 50, 0, 50]);
    assert_eq!(p.deaths, [2]);
    assert_eq!(p.name.as_deref(), Some("Coach"));
    assert_eq!(p.souls, [[0, 300], [2, 900]]);
    // now = 100 + second; cast at 100, ready at 104.
    assert_eq!(p.ult, [None, Some(75), Some(50), Some(25)]);
}

#[test]
fn objectives_fall_only_on_a_seen_change_and_take_our_keys() {
    let mut s = seconds(5);
    let walker = [-6272.0, -4736.0]; // walker:amber:lane1:1
    let guardian = [0.0, 1792.0]; // guardian:sapphire:lane4:1
    s[0].heroes = vec![hero(1, 2, true, [0.0, 0.0])];
    let mut o = obs(s);
    o.objectives = vec![
        ObjObs {
            ent: (10, 1),
            kind: ObjKind::Walker,
            at: vec![
                (0, obj_state(walker, 100, 100, 0)),
                (3, obj_state(walker, 0, 100, 0)),
            ],
        },
        // Seen only at zero (a PVS gap from the start): never "destroyed".
        ObjObs {
            ent: (11, 1),
            kind: ObjKind::Guardian,
            at: vec![(0, obj_state(guardian, 0, 100, 0))],
        },
        // Both of Amber's mid base guardians; the pair is down when the second falls.
        ObjObs {
            ent: (20, 1),
            kind: ObjKind::BaseGuardian,
            at: vec![
                (0, obj_state([-1280.0, -5456.0], 1, 100, 0)),
                (2, obj_state([-1280.0, -5456.0], 0, 100, 0)),
            ],
        },
        ObjObs {
            ent: (21, 1),
            kind: ObjKind::BaseGuardian,
            at: vec![
                (0, obj_state([-1290.0, -5450.0], 1, 100, 0)),
                (4, obj_state([-1290.0, -5450.0], 0, 100, 0)),
            ],
        },
        ObjObs {
            ent: (30, 1),
            kind: ObjKind::MidBoss,
            at: vec![
                (0, obj_state([0.0, 0.0], 1, 100, 0)),
                (1, obj_state([0.0, 0.0], 0, 100, 0)),
            ],
        },
    ];
    let t = derive(&o, map::current()).expect("timeline");
    let got: Vec<(&str, u32, u32)> = t
        .objectives
        .iter()
        .map(|o| (o.key.as_str(), o.lane, o.destroyed_s))
        .collect();
    assert_eq!(
        got,
        [
            ("walker:amber:lane1:1", 1, 3),
            ("base_guardian:amber:lane4", 4, 4)
        ]
    );
    assert_eq!(
        t.mid_boss,
        [MidBoss {
            destroyed_s: 1,
            team_killed: "unknown".into()
        }]
    );
}

#[test]
fn a_transient_zero_or_a_new_serial_is_not_a_fall() {
    let mut s = seconds(5);
    let mid = [0.0, -1792.0]; // guardian:amber:lane4:1
    let west = [-8192.0, -1856.0];
    s[0].heroes = vec![hero(1, 2, true, [0.0, 0.0])];
    let mut o = obs(s);
    o.objectives = vec![
        // A zero read at second 1, alive again after (exploration's 122134063, tick 8055).
        ObjObs {
            ent: (10, 1),
            kind: ObjKind::Guardian,
            at: vec![
                (0, obj_state(mid, 100, 100, 0)),
                (1, obj_state(mid, 0, 100, 0)),
                (2, obj_state(mid, 100, 100, 0)),
            ],
        },
        // Amber's west guardian reads zero under one serial, then lives on under another.
        ObjObs {
            ent: (11, 1),
            kind: ObjKind::Guardian,
            at: vec![
                (1, obj_state(west, 50, 100, 0)),
                (2, obj_state(west, 0, 100, 0)),
                (3, None),
            ],
        },
        ObjObs {
            ent: (11, 2),
            kind: ObjKind::Guardian,
            at: vec![(3, obj_state(west, 50, 100, 0)), (4, None)],
        },
    ];
    let t = derive(&o, map::current()).expect("timeline");
    assert_eq!(t.objectives, []);
}

#[test]
fn objectives_off_our_sites_mean_another_map() {
    let mut s = seconds(2);
    s[0].heroes = vec![hero(1, 2, true, [0.0, 0.0])];
    let mut o = obs(s);
    // The old map: patrons and shrines ~1280 off (exploration §8).
    for (i, k) in [
        ObjKind::Patron,
        ObjKind::Shrine,
        ObjKind::Shrine,
        ObjKind::Walker,
    ]
    .into_iter()
    .enumerate()
    {
        o.objectives.push(ObjObs {
            ent: (i as i32, 1),
            kind: k,
            at: vec![
                (
                    0,
                    obj_state([3000.0 + i as f32 * 2000.0, 9000.0], 10, 100, 0),
                ),
                (1, None),
            ],
        });
    }
    assert_eq!(derive(&o, map::current()).err(), Some(Refused::OldMap));
    assert_eq!(
        derive(&obs(vec![]), map::current()).err(),
        Some(Refused::Empty)
    );
}

#[test]
fn rifts_follow_the_spawner_then_the_cash_in() {
    let mut s = seconds(6);
    s[1].rift_spawner = Some([7648.0, 0.0]);
    s[2].rift_spawner = Some([7648.0, 0.0]);
    s[3].rift_live_at = Some([7612.0, 0.0]);
    s[5].rift_spawner = Some([-7648.0, 0.0]);
    s[0].heroes = vec![hero(1, 2, true, [0.0, 0.0])];
    let t = derive(&obs(s), map::current()).expect("timeline");
    assert_eq!(
        t.rifts,
        [
            Rift {
                key: "rift:neutral:lane6:1".into(),
                start_s: 1,
                end_s: 4,
                live_s: Some(3),
                give_up_s: None,
                capture: vec![]
            },
            Rift {
                key: "rift:neutral:lane1:1".into(),
                start_s: 5,
                end_s: 6,
                live_s: None,
                give_up_s: None,
                capture: vec![]
            }
        ]
    );
}

#[test]
fn powerup_spawns_name_their_buff_and_when_they_were_taken() {
    let mut s = seconds(12);
    s[0].heroes = vec![hero(1, 2, true, [0.0, 0.0])];
    let (west, east) = ([-3936.0, 136.0], [3936.0, -128.0]);
    let b = |game: f32, pos: [f32; 2], active: bool, buff: &'static str| BuffObs {
        game,
        pos,
        active,
        buff,
    };
    let o = Obs {
        buffs: vec![
            b(2.0, west, true, "survival"),
            b(2.0, east, true, "gun"),
            // Taken a fifth of a second after it spawned: 1 Hz samples never see it up.
            b(2.2, west, false, "survival"),
            b(6.5, east, false, "gun"),
            // Re-armed with the same buff: still a new spawn.
            b(8.0, west, true, "survival"),
            b(8.0, east, true, "movement"),
            b(9.4, west, false, "survival"),
            // Statues' drops elsewhere aren't a site's.
            b(3.0, [-8416.0, 224.0], true, "casting"),
        ],
        ..obs(s)
    };
    let t = derive(&o, map::current()).expect("timeline");
    let site = |k: &str| {
        t.powerups
            .iter()
            .find(|p| p.key == k)
            .expect("site")
            .clone()
    };
    let sp = |t: u32, buff: &str, taken_s: Option<u32>| PowerupSpawn {
        t,
        buff: buff.into(),
        taken_s,
    };
    let w = site("powerup:neutral:lane1:1");
    assert_eq!(
        w.spawns,
        [sp(2, "survival", Some(2)), sp(8, "survival", Some(9))]
    );
    assert_eq!(w.available, [0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0]);
    let e = site("powerup:neutral:lane6:1");
    assert_eq!(e.spawns, [sp(2, "gun", Some(6)), sp(8, "movement", None)]);
    assert_eq!(e.available, [0, 0, 1, 1, 1, 1, 0, 0, 1, 1, 1, 1]);
    let ev: Vec<(u32, &str, Option<&str>)> = t
        .events
        .iter()
        .filter(|e| e.kind.starts_with("powerup"))
        .map(|e| (e.t, e.kind.as_str(), e.buff.as_deref()))
        .collect();
    assert_eq!(
        ev,
        [
            (2, "powerup_spawn", Some("survival")),
            (2, "powerup_spawn", Some("gun")),
            (2, "powerup_taken", Some("survival")),
            (6, "powerup_taken", Some("gun")),
            (8, "powerup_spawn", Some("survival")),
            (8, "powerup_spawn", Some("movement")),
            (9, "powerup_taken", Some("survival"))
        ]
    );
    assert!(crate::timeline::validate(&serde_json::to_vec(&t).expect("json")).is_ok());
}

#[test]
fn powerups_hold_through_gaps_and_say_so() {
    let mut s = seconds(5);
    let west = [-3936.0, 136.0];
    s[0].powerups = vec![PowerupObs {
        pos: west,
        active: false,
    }];
    s[1].powerups = vec![PowerupObs {
        pos: west,
        active: true,
    }];
    // 2 and 3: not in the recording.
    s[4].powerups = vec![
        PowerupObs {
            pos: west,
            active: false,
        },
        PowerupObs {
            pos: [3936.0, -128.0],
            active: true,
        },
    ];
    s[0].heroes = vec![hero(1, 2, true, [0.0, 0.0])];
    let t = derive(&obs(s), map::current()).expect("timeline");
    let w = t
        .powerups
        .iter()
        .find(|p| p.key == "powerup:neutral:lane1:1")
        .expect("west");
    assert_eq!(w.available, [0, 1, 1, 1, 0]);
    assert_eq!(w.stale, [[2, 4]]);
    let e = t
        .powerups
        .iter()
        .find(|p| p.key == "powerup:neutral:lane6:1")
        .expect("east");
    assert_eq!(e.available, [0, 0, 0, 0, 1]);
    assert_eq!(e.stale, [[0, 4]]);
}

#[test]
fn events_cover_deaths_objectives_rifts_and_powerups() {
    let mut s = seconds(6);
    for (i, x) in s.iter_mut().enumerate() {
        x.heroes = vec![hero(
            1,
            2,
            i != 3,
            [if i > 3 { -9000.0 } else { 100.0 + i as f32 }, 200.0],
        )];
        x.powerups.push(PowerupObs {
            pos: [-3936.0, 136.0],
            active: (2..4).contains(&i),
        });
    }
    s[1].rift_spawner = Some([7648.0, 0.0]);
    s[2].rift_live_at = Some([7648.0, 0.0]);
    s[3].rift_live_at = Some([7648.0, 0.0]);
    s[3].rift_scoring = 3;
    let mut o = obs(s);
    o.objectives = vec![ObjObs {
        ent: (10, 1),
        kind: ObjKind::Walker,
        at: vec![
            (0, obj_state([-6272.0, -4736.0], 100, 100, 0)),
            (4, obj_state([-6272.0, -4736.0], 0, 100, 0)),
        ],
    }];
    let t = derive(&o, map::current()).expect("timeline");
    let got: Vec<(u32, &str, Option<&str>, Option<i32>)> = t
        .events
        .iter()
        .map(|e| {
            (
                e.t,
                e.kind.as_str(),
                e.key.as_deref().or(e.team.as_deref()),
                e.x,
            )
        })
        .collect();
    assert_eq!(
        got,
        [
            (1, "rift_up", Some("rift:neutral:lane6:1"), Some(7648)),
            (
                2,
                "powerup_spawn",
                Some("powerup:neutral:lane1:1"),
                Some(-3936)
            ),
            (3, "death", Some("amber"), Some(102)),
            (3, "rift_capture", Some("rift:neutral:lane6:1"), Some(7648)),
            (4, "objective", Some("walker:amber:lane1:1"), Some(-6272)),
            (
                4,
                "powerup_taken",
                Some("powerup:neutral:lane1:1"),
                Some(-3936)
            ),
        ]
    );
    let capture = t
        .events
        .iter()
        .find(|e| e.kind == "rift_capture")
        .expect("capture");
    assert_eq!(capture.team.as_deref(), Some("sapphire"));
    let death = &t.events[2];
    assert_eq!(
        (death.slot, death.hero_id, death.y),
        (Some(0), Some(11), Some(200))
    );
}

#[test]
fn zipline_edges_are_the_furthest_node_of_each_team() {
    let m = map::current();
    let mid = m.lanes.iter().find(|l| l.key == "lane4").expect("mid");
    // Four nodes on the mid lane, Amber end first, then one off the lane.
    let r = 10752.0f32;
    let world = |q: map::Pt| {
        [
            (q.x as f32) / 1000.0 * 2.0 * r - r,
            r - (q.y as f32) / 1000.0 * 2.0 * r,
        ]
    };
    let on: Vec<[f32; 2]> = [40, 48, 52, 60]
        .iter()
        .map(|pc| world(mid.points[mid.points.len() * pc / 100]))
        .collect();
    let t_of = |i: usize| {
        u32::from(
            mid.project(map::world_to_map(f64::from(on[i][0]), f64::from(on[i][1])))
                .0,
        )
    };
    let mut zip_nodes: Vec<ZipNode> = on.iter().map(|p| ZipNode { lane: 4, pos: *p }).collect();
    zip_nodes.push(ZipNode {
        lane: 4,
        pos: [5000.0, -3000.0],
    });
    let mut s = seconds(5);
    s[0].heroes = vec![hero(1, 2, true, [0.0, 0.0])];
    // 0: neutral middle. 1: Amber takes the second, Sapphire holds the last two. 2: no nodes in the
    // sample (held). 3: unchanged. 4: Sapphire takes everything; the off-lane node counts
    // for nobody.
    s[0].zip_teams = vec![2, 4, 4, 3, 2];
    s[1].zip_teams = vec![2, 2, 3, 3, 2];
    s[3].zip_teams = vec![2, 2, 3, 3, 3];
    s[4].zip_teams = vec![3, 3, 3, 3, 2];
    let t = derive(
        &Obs {
            zip_nodes,
            ..obs(s)
        },
        m,
    )
    .expect("timeline");
    assert_eq!(t.zips.len(), 1, "only lanes with nodes");
    let z = &t.zips[0];
    assert_eq!(z.lane, "lane4");
    assert!(t_of(0) < t_of(1) && t_of(1) < t_of(2) && t_of(2) < t_of(3));
    assert_eq!(
        z.at,
        [
            [0, t_of(0), t_of(3)],
            [1, t_of(1), t_of(2)],
            [4, 0, t_of(0)]
        ]
    );
    assert_eq!(
        crate::timeline::validate(&serde_json::to_vec(&t).expect("json")).map(|_| ()),
        Ok(())
    );
}

#[test]
fn camps_take_their_key_from_the_origin_and_clear_until_the_timer() {
    let m = map::current();
    let mut s = seconds(1200);
    s[0].heroes = vec![hero(1, 2, true, [0.0, 0.0])];
    let camp_slots = vec![
        // Slot 0 sits on camp 3 (strong): first up at 480, cleared at 677.4, back at 1012.4.
        // The recording's first tick reads −1 for every timer.
        CampSlot {
            origin: [-4916.0, -1792.0],
            mid_boss: false,
            changes: vec![
                (0.0, -1.0),
                (0.0, 480.0),
                (480.05, -1.0),
                (677.44, 1012.44),
                (1012.45, -1.0),
            ],
        },
        // The mid boss (its origin a couple of units off the centre): up from the start.
        CampSlot {
            origin: [-2.0, -1.0],
            mid_boss: true,
            changes: vec![(0.0, -1.0), (0.0, 0.0), (0.02, -1.0), (864.7, 1284.7)],
        },
        // An origin on no site, and a camp that never spawns in the recording.
        CampSlot {
            origin: [9999.0, 9999.0],
            mid_boss: false,
            changes: vec![(0.0, 120.0)],
        },
        CampSlot {
            origin: [6304.0, 964.0],
            mid_boss: false,
            changes: vec![(0.0, 2000.0)],
        },
    ];
    let t = derive(
        &Obs {
            camp_slots,
            ..obs(s)
        },
        m,
    )
    .expect("timeline");
    assert_eq!(
        t.camps,
        [
            Camp {
                key: "camp:neutral:lane0:3".into(),
                first_s: 480,
                cleared: vec![[677, 1012]]
            },
            Camp {
                key: "camp:neutral:lane0:45".into(),
                first_s: 2000,
                cleared: vec![]
            },
            Camp {
                key: "mid_boss:neutral:lane0:1".into(),
                first_s: 0,
                cleared: vec![[865, 1285]]
            },
        ]
    );
    assert_eq!(
        crate::timeline::validate(&serde_json::to_vec(&t).expect("json")).map(|_| ()),
        Ok(())
    );
}

#[test]
fn ult_casts_are_events_with_the_caster() {
    let mut s = seconds(3);
    for x in &mut s {
        x.heroes = vec![hero(1, 2, true, [0.0, 0.0]), hero(2, 3, true, [0.0, 0.0])];
    }
    // Sapphire's hero casts two abilities; only the one its ult cooldown starts with is the ult.
    s[1].abilities = vec![AbilityObs {
        hero_id: 12,
        team: 3,
        pos: Some([1.0, 1.0]),
        name: "ability_haze_dagger".into(),
    }];
    s[2].abilities = vec![AbilityObs {
        hero_id: 12,
        team: 3,
        pos: Some([10.4, -20.0]),
        name: "Ability_Haze_Bullet<Dance>".into(),
    }];
    for (i, x) in s.iter_mut().enumerate() {
        x.heroes[1].ult_trained = true;
        (x.heroes[1].ult_start, x.heroes[1].ult_end) = if i >= 2 {
            (x.now, x.now + 100.0)
        } else {
            (0.0, 0.0)
        };
    }
    let t = derive(&obs(s.clone()), map::current()).expect("timeline");
    let ults: Vec<&Event> = t.events.iter().filter(|e| e.kind == "ult").collect();
    assert_eq!(ults.len(), 1, "{ults:?}");
    // A cast that names itself the ult wins over a later one in the window.
    let mut s2 = s.clone();
    s2[1].abilities = vec![AbilityObs {
        hero_id: 12,
        team: 3,
        pos: None,
        name: "ability_haze_ultimate".into(),
    }];
    let t2 = derive(&obs(s2), map::current()).expect("timeline");
    assert_eq!(
        t2.events
            .iter()
            .find(|e| e.kind == "ult")
            .and_then(|e| e.ability.as_deref()),
        Some("ability_haze_ultimate")
    );
    // A hero first seen with its cooldown running: no cast.
    let mut s3 = s.clone();
    for x in s3.iter_mut().take(2) {
        x.heroes.retain(|h| h.team != 3);
    }
    let t3 = derive(&obs(s3), map::current()).expect("timeline");
    assert!(t3.events.iter().all(|e| e.kind != "ult"));
    let u = ults[0];
    assert_eq!(
        (
            u.t,
            u.team.as_deref(),
            u.slot,
            u.hero_id,
            u.x,
            u.ability.as_deref()
        ),
        (
            2,
            Some("sapphire"),
            Some(0),
            Some(12),
            Some(10),
            Some("ability_haze_bulletdance")
        )
    );
    assert_eq!(
        crate::timeline::validate(&serde_json::to_vec(&t).expect("json")).map(|_| ()),
        Ok(())
    );
}

#[test]
fn objective_health_by_key_changes_only() {
    let mut s = seconds(4);
    s[0].heroes = vec![hero(1, 2, true, [0.0, 0.0])];
    let walker = [-6272.0, -4736.0];
    let mut o = obs(s);
    o.objectives = vec![ObjObs {
        ent: (10, 1),
        kind: ObjKind::Walker,
        at: vec![
            (0, obj_state(walker, 3000, 3000, 0)),
            (2, obj_state(walker, 2970, 3000, 0)),
            (3, obj_state(walker, 1500, 3000, 0)),
        ],
    }];
    let t = derive(&o, map::current()).expect("timeline");
    let w = t
        .objective_health
        .iter()
        .find(|o| o.key == "walker:amber:lane1:1")
        .expect("walker");
    assert_eq!(w.at, [[0, 100], [2, 99], [3, 50]]);
}

#[test]
fn the_patron_has_stages_and_the_loser_s_falls_at_the_end() {
    let m = map::current();
    let site = m
        .sites
        .iter()
        .find(|x| x.kind == "patron" && x.team == "sapphire")
        .expect("patron");
    let at = [site.world[0] as f32, site.world[1] as f32];
    let mut s = seconds(4);
    s[0].heroes = vec![hero(1, 2, true, [0.0, 0.0])];
    let o = Obs {
        winner: 2,
        objectives: vec![ObjObs {
            ent: (40, 1),
            kind: ObjKind::Patron,
            at: vec![
                (0, obj_state(at, 1000, 2000, 0)),
                (1, obj_state(at, 500, 2000, 0)),
                (2, obj_state(at, 2000, 2000, 1)),
                (3, obj_state(at, 1000, 2000, 1)),
            ],
        }],
        ..obs(s)
    };
    let t = derive(&o, m).expect("timeline");
    let p = t
        .objective_health
        .iter()
        .find(|o| o.key == site.key)
        .expect("patron health");
    assert_eq!(p.at, [[0, 50], [1, 25], [2, 100], [3, 50]]);
    assert_eq!(p.stage, [[0, 1], [2, 2]]);
    // Amber won: Sapphire's patron falls at the end, though the parse never saw it at 0.
    let fell = t
        .objectives
        .iter()
        .find(|o| o.key == site.key)
        .expect("patron down");
    assert_eq!((fell.destroyed_s, fell.team.as_str()), (3, "sapphire"));
}

#[test]
fn a_revive_in_place_is_not_a_death() {
    let mut s = seconds(30);
    for (i, x) in s.iter_mut().enumerate() {
        // Down 3 s at 5 and back where it fell; down at 12 and back at the base 12 s later.
        let alive = !(5..8).contains(&i) && !(12..24).contains(&i);
        let pos = if i >= 24 {
            [-9000.0, -9000.0]
        } else {
            [100.0, 100.0]
        };
        x.heroes = vec![hero(1, 2, alive, pos)];
    }
    let t = derive(&obs(s), map::current()).expect("timeline");
    assert_eq!(t.players[0].deaths, [12]);
    assert_eq!(t.players[0].x[6], None, "still hidden while down");
    assert_eq!(
        t.events
            .iter()
            .filter(|e| e.kind == "death")
            .map(|e| e.t)
            .collect::<Vec<_>>(),
        [12]
    );
}

#[test]
fn a_dead_hero_has_no_health() {
    let mut s = seconds(2);
    s[0].heroes = vec![HeroObs {
        health: 300,
        max_health: 600,
        ..hero(1, 2, true, [0.0, 0.0])
    }];
    s[1].heroes = vec![HeroObs {
        health: 300,
        max_health: 600,
        ..hero(1, 2, false, [0.0, 0.0])
    }];
    let t = derive(&obs(s), map::current()).expect("timeline");
    assert_eq!(t.players[0].health, [50, 0]);
}

#[test]
fn troopers_are_packed_per_team_per_second_and_gaps_stay_empty() {
    let mut s = seconds(3);
    s[0].heroes = vec![hero(1, 2, true, [0.0, 0.0])];
    s[0].troopers = vec![
        TrooperObs {
            id: 70001,
            team: 2,
            lane: 4,
            pos: [100.4, -200.6],
            rift: false,
        },
        TrooperObs {
            id: 5,
            team: 3,
            lane: 1,
            pos: [9.0, 9.0],
            rift: false,
        },
    ];
    s[2].troopers = vec![TrooperObs {
        id: 70001,
        team: 2,
        lane: 4,
        pos: [150.0, -150.0],
        rift: false,
    }];
    let t = derive(&obs(s), map::current()).expect("timeline");
    let tr = t.troopers.expect("troopers");
    assert_eq!(tr.every_s, 1);
    assert_eq!(
        decode_troopers(&tr.amber[0]),
        Some(vec![(70001u32 as u16, 100, -201)])
    );
    assert_eq!(decode_troopers(&tr.sapphire[0]), Some(vec![(5, 9, 9)]));
    assert_eq!(tr.amber[1], "", "a gap is an empty sample");
    assert_eq!(
        decode_troopers(&tr.amber[2]),
        Some(vec![(70001u32 as u16, 150, -150)])
    );
}

#[test]
fn a_rift_trooper_carries_bit_15_of_its_id_and_others_never_do() {
    use crate::timeline::RIFT_TROOPER;
    let mut s = seconds(1);
    s[0].heroes = vec![hero(1, 2, true, [0.0, 0.0])];
    let t = |id, rift| TrooperObs {
        id,
        team: 2,
        lane: 1,
        pos: [0.0, 0.0],
        rift,
    };
    // 16,383 is the largest entity index; one at or above 32,768 must not read as a rift's.
    s[0].troopers = vec![t(16383, true), t(16383, false), t(7, true), t(40000, false)];
    let tr = derive(&obs(s), map::current())
        .expect("timeline")
        .troopers
        .expect("troopers");
    let ids: Vec<u16> = decode_troopers(&tr.amber[0])
        .expect("sample")
        .into_iter()
        .map(|(id, _, _)| id)
        .collect();
    assert_eq!(
        ids,
        [
            16383 | RIFT_TROOPER,
            16383,
            7 | RIFT_TROOPER,
            40000 & !RIFT_TROOPER
        ]
    );
}

#[test]
fn a_respawn_is_when_the_hero_is_back_else_the_pawn_s_timer() {
    let mut s = seconds(12);
    for (i, x) in s.iter_mut().enumerate() {
        // Dies at 2 and is back at the base at 6, though its timer said 8 (the game cut the
        // wait short: seen wins); dies again at 9 and the recording ends with it dead, its
        // timer at now 100 + 9 + 20.4 (second 29.4: back at 30).
        let alive = !(2..6).contains(&i) && i < 9;
        let mut h = hero(
            1,
            2,
            alive,
            if i >= 6 {
                [-9000.0, -9000.0]
            } else {
                [0.0, 0.0]
            },
        );
        h.respawn_at = if alive {
            0.0
        } else if i >= 9 {
            129.4
        } else {
            108.0
        };
        x.heroes = vec![h];
    }
    let t = derive(&obs(s), map::current()).expect("timeline");
    assert_eq!(t.players[0].deaths, [2, 9]);
    assert_eq!(t.players[0].respawn, [[2, 6], [9, 30]]);
}

#[test]
fn a_revive_in_place_has_no_respawn() {
    let mut s = seconds(8);
    for (i, x) in s.iter_mut().enumerate() {
        let mut h = hero(1, 2, !(3..5).contains(&i), [0.0, 0.0]);
        h.respawn_at = if (3..5).contains(&i) { 200.0 } else { 0.0 };
        x.heroes = vec![h];
    }
    let t = derive(&obs(s), map::current()).expect("timeline");
    assert_eq!(t.players[0].deaths, Vec::<u32>::new());
    assert_eq!(t.players[0].respawn, Vec::<[u32; 2]>::new());
}

/// The urn's life on 129738985 around 30:00, shortened: it spawns over the west site, the
/// east point opens as it lands, Amber picks it up, drops it, picks it up and delivers it.
#[test]
fn the_urn_spawns_is_carried_dropped_and_delivered() {
    let mut s = seconds(40);
    for x in &mut s {
        x.heroes = vec![
            hero(1, 2, true, [0.0, 0.0]),
            hero(3, 2, true, [0.0, 0.0]),
            hero(7, 3, true, [0.0, 0.0]),
        ];
    }
    let mut o = obs(s);
    let west = Some([-6584.0, 0.0]);
    let east = Some([6304.0, -96.0]);
    let u = |game: f32,
             ground: Option<[f32; 2]>,
             carrier_team: u8,
             carrier: Option<i32>,
             delivery: Option<[f32; 2]>| UrnObs {
        game,
        ground,
        carrier_team,
        carrier,
        delivery,
    };
    o.urn = vec![
        u(5.0, west, 0, None, None),
        u(17.5, west, 0, None, east),
        u(18.2, None, 2, Some(3), east),
        u(24.4, Some([4267.0, -3082.0]), 0, None, east),
        // Picked up again within the second the drop's: one entry, the later state.
        u(24.9, None, 2, Some(1), east),
        u(31.0, None, 0, None, None),
    ];
    let t = derive(&o, map::current()).expect("timeline");
    let urn = t.urn.as_ref().expect("urn");
    assert_eq!(
        urn.spawns,
        [UrnSpawn {
            t: 5,
            key: "urn:neutral:lane1:1".into()
        }]
    );
    type AtRow<'a> = (
        u32,
        &'a str,
        Option<i32>,
        Option<&'a str>,
        Option<u32>,
        Option<&'a str>,
    );
    type EvRow<'a> = (
        u32,
        &'a str,
        Option<&'a str>,
        Option<u32>,
        Option<u32>,
        Option<i32>,
        Option<&'a str>,
    );
    let at: Vec<AtRow> = urn
        .at
        .iter()
        .map(|a| {
            (
                a.t,
                a.state.as_str(),
                a.x,
                a.team.as_deref(),
                a.slot,
                a.delivery.as_deref(),
            )
        })
        .collect();
    let e = Some("urn:neutral:lane6:1");
    assert_eq!(
        at,
        [
            (5, "ground", Some(-6584), None, None, None),
            (17, "ground", Some(-6584), None, None, e),
            (18, "carried", None, Some("amber"), Some(1), e),
            (24, "carried", None, Some("amber"), Some(0), e),
            (31, "none", None, None, None, None),
        ]
    );
    let ev: Vec<EvRow> = t
        .events
        .iter()
        .filter(|e| e.kind.starts_with("urn_"))
        .map(|e| {
            (
                e.t,
                e.kind.as_str(),
                e.team.as_deref(),
                e.slot,
                e.hero_id,
                e.x,
                e.key.as_deref(),
            )
        })
        .collect();
    assert_eq!(
        ev,
        [
            (
                18,
                "urn_pickup",
                Some("amber"),
                Some(1),
                Some(13),
                Some(-6584),
                None
            ),
            (
                24,
                "urn_drop",
                Some("amber"),
                Some(1),
                Some(13),
                Some(4267),
                None
            ),
            (
                24,
                "urn_pickup",
                Some("amber"),
                Some(0),
                Some(11),
                Some(4267),
                None
            ),
            (
                31,
                "urn_delivered",
                Some("amber"),
                Some(0),
                Some(11),
                Some(6304),
                e
            ),
        ]
    );
    let bytes = serde_json::to_vec(&t).expect("json");
    assert_eq!(crate::timeline::validate(&bytes), Ok(t));
}

#[test]
fn an_urn_dropped_on_the_ground_is_the_dropper_s_colour() {
    let mut s = seconds(20);
    for x in &mut s {
        x.heroes = vec![hero(7, 3, true, [0.0, 0.0])];
    }
    let mut o = obs(s);
    let east = Some([6304.0, -96.0]);
    o.urn = vec![
        UrnObs {
            game: 2.0,
            ground: Some([-6584.0, 0.0]),
            ..Default::default()
        },
        UrnObs {
            game: 4.0,
            ground: None,
            carrier_team: 3,
            carrier: Some(7),
            delivery: east,
        },
        UrnObs {
            game: 6.0,
            ground: Some([100.0, 100.0]),
            delivery: east,
            ..Default::default()
        },
        UrnObs {
            game: 8.0,
            ground: Some([300.0, 100.0]),
            delivery: east,
            ..Default::default()
        },
    ];
    let t = derive(&o, map::current()).expect("timeline");
    let teams: Vec<(u32, &str, Option<&str>)> = t
        .urn
        .as_ref()
        .expect("urn")
        .at
        .iter()
        .map(|a| (a.t, a.state.as_str(), a.team.as_deref()))
        .collect();
    assert_eq!(
        teams,
        [
            (2, "ground", None),
            (4, "carried", Some("sapphire")),
            (6, "ground", Some("sapphire")),
            (8, "ground", Some("sapphire"))
        ]
    );
}

/// 129738985's first rift, shortened: its cash-in opens at 2.6 s (the second samples first
/// see it at 3), both teams push, Sapphire holds still a while, then captures at 7.4 s.
#[test]
fn an_open_rift_has_its_deadline_and_both_teams_progress() {
    let mut s = seconds(12);
    s[0].heroes = vec![hero(1, 2, true, [0.0, 0.0])];
    for x in &mut s[1..3] {
        x.rift_spawner = Some([-7648.0, 0.0]);
    }
    for x in &mut s[3..10] {
        x.rift_live_at = Some([-7612.0, 0.0]);
    }
    let mut o = obs(s);
    let k = |game: f32, amber: f32, sapphire: f32, give_up: Option<f32>| KothObs {
        game,
        amber,
        sapphire,
        give_up,
    };
    o.koth = vec![
        k(2.5, 0.0, 0.0, Some(63.1)),
        k(3.0, 0.02, 0.01, Some(63.1)),
        k(3.5, 0.05, 0.02, Some(63.1)),
        k(4.0, 0.10, 0.20, Some(63.1)),
        // Sapphire holds at 40% for 2 s: only the run's ends are kept.
        k(4.5, 0.10, 0.40, Some(63.1)),
        k(5.0, 0.10, 0.40, Some(63.1)),
        k(5.5, 0.10, 0.40, Some(63.1)),
        k(6.0, 0.10, 0.40, Some(63.1)),
        k(6.5, 0.10, 0.70, Some(63.1)),
        k(7.0, 0.12, 0.999, Some(63.1)),
        k(7.5, 0.12, 1.0, None),
        // Another rift's samples, much later: not this one's.
        k(40.0, 0.5, 0.5, Some(99.0)),
    ];
    let t = derive(&o, map::current()).expect("timeline");
    let r = &t.rifts[0];
    assert_eq!(
        (r.start_s, r.live_s, r.end_s, r.give_up_s),
        (1, Some(3), 10, Some(63))
    );
    assert_eq!(
        r.capture,
        [
            [25, 0, 0],
            [30, 2, 1],
            [35, 5, 2],
            [40, 10, 20],
            [45, 10, 40],
            [60, 10, 40],
            [65, 10, 70],
            [70, 12, 100],
            [75, 12, 100]
        ]
    );
    let bytes = serde_json::to_vec(&t).expect("json");
    assert_eq!(crate::timeline::validate(&bytes), Ok(t));
}

/// 129738985's Rejuvenators, shortened: Sapphire's three shards come within the second, two
/// revives (each charge goes at the death, the revive comes 3 s later), and it expires; then
/// Amber takes one the recording ends during.
#[test]
fn a_rejuvenator_is_taken_used_and_expires() {
    let mut s = seconds(40);
    for x in &mut s {
        x.heroes = vec![
            hero(1, 2, true, [100.0, 200.0]),
            hero(5, 3, true, [-300.0, 400.0]),
            hero(7, 3, true, [-500.0, 600.0]),
        ];
    }
    let mut o = obs(s);
    let m = |game: f32, what: RejuvWhat, team: u8, player: Option<i32>| RejuvObs {
        game,
        what,
        team,
        player,
    };
    let c = |game: f32, amber: u8, sapphire: u8| RejuvCount {
        game,
        amber,
        sapphire,
    };
    o.rejuv = vec![
        m(2.3, RejuvWhat::Taken, 3, Some(5)),
        m(2.5, RejuvWhat::Taken, 3, Some(7)),
        m(2.5, RejuvWhat::Taken, 3, Some(5)),
        // A revive message for a team without one is noise.
        m(4.0, RejuvWhat::Revive, 2, Some(1)),
        m(8.5, RejuvWhat::Revive, 3, Some(7)),
        m(12.7, RejuvWhat::Revive, 3, Some(5)),
        m(20.3, RejuvWhat::Expired, 3, Some(5)),
        m(20.3, RejuvWhat::Expired, 3, Some(7)),
        m(30.0, RejuvWhat::Taken, 2, Some(1)),
    ];
    o.rejuv_counts = vec![
        c(2.3, 0, 1),
        c(2.5, 0, 3),
        c(5.5, 0, 2),
        c(9.7, 0, 1),
        c(20.3, 0, 0),
        c(30.0, 1, 0),
        c(31.2, 2, 0),
    ];
    let t = derive(&o, map::current()).expect("timeline");
    assert_eq!(
        t.rejuv,
        [
            Rejuv {
                team: "sapphire".into(),
                taken_s: 2,
                ends_s: 20,
                left: vec![[2, 3], [5, 2], [9, 1]]
            },
            Rejuv {
                team: "amber".into(),
                taken_s: 30,
                ends_s: 30 + REJUV_S,
                left: vec![[30, 1], [31, 2]]
            },
        ]
    );
    type Row<'a> = (
        u32,
        &'a str,
        Option<&'a str>,
        Option<u32>,
        Option<u32>,
        Option<i32>,
    );
    let ev: Vec<Row> = t
        .events
        .iter()
        .filter(|e| e.kind.starts_with("rejuv_"))
        .map(|e| {
            (
                e.t,
                e.kind.as_str(),
                e.team.as_deref(),
                e.slot,
                e.hero_id,
                e.x,
            )
        })
        .collect();
    let s = Some("sapphire");
    assert_eq!(
        ev,
        [
            (2, "rejuv_taken", s, None, None, Some(0)),
            (8, "rejuv_revive", s, Some(1), Some(17), Some(-500)),
            (12, "rejuv_revive", s, Some(0), Some(15), Some(-300)),
            (20, "rejuv_expired", s, None, None, None),
            (30, "rejuv_taken", Some("amber"), None, None, Some(0)),
        ]
    );
    let bytes = serde_json::to_vec(&t).expect("json");
    assert_eq!(crate::timeline::validate(&bytes), Ok(t));
}

#[test]
fn heals_are_taken_and_back_and_drops_are_not_heals() {
    let m = map::current();
    let site = |k: &str| {
        m.sites
            .iter()
            .find(|s| s.key == k)
            .map(|s| [s.world[0] as f32, s.world[1] as f32])
            .expect("site")
    };
    let (a, b) = (site("heal:neutral:lane1:7"), site("heal:neutral:lane4:1"));
    let h = |game: f32, ent: i32, pos: [f32; 2], active: bool| HealObs {
        game,
        ent: (ent, 1),
        pos,
        active,
    };
    let heals = vec![
        // A drop from the pool comes up on site b once, then elsewhere: not b's pickup.
        h(40.0, 9, b, true),
        h(41.0, 9, b, false),
        h(60.0, 9, [0.0, 0.0], true),
        // The map's pickups come up at 2:30.
        h(149.7, 1, a, true),
        h(149.7, 2, b, true),
        // a: taken, back 180 s later, taken again as the recording ends.
        h(401.7, 1, a, false),
        h(582.2, 1, a, true),
        h(2600.0, 1, a, false),
    ];
    let mut s = seconds(2640);
    s[0].heroes = vec![hero(1, 2, true, [0.0, 0.0])];
    let t = derive(&Obs { heals, ..obs(s) }, m).expect("timeline");
    let got: Vec<(&str, u32, Vec<[u32; 2]>)> = t
        .heals
        .iter()
        .map(|c| (c.key.as_str(), c.first_s, c.cleared.clone()))
        .collect();
    assert_eq!(
        got,
        [
            ("heal:neutral:lane1:7", 150, vec![[402, 582], [2600, 2780]]),
            ("heal:neutral:lane4:1", 150, vec![])
        ]
    );
}

#[test]
fn tough_crates_break_and_are_back_on_their_own_sites() {
    let m = map::current();
    let site = |k: &str| {
        m.sites
            .iter()
            .find(|s| s.key == k)
            .map(|s| [s.world[0] as f32, s.world[1] as f32])
            .expect("site")
    };
    let (a, b) = (
        site("tough_crate:neutral:lane4:3"),
        site("tough_crate:neutral:lane1:1"),
    );
    // A crate stands within a unit of its built-in site; within the reach is enough.
    let (a, b) = ([a[0] + 20.0, a[1]], [b[0], b[1] - 20.0]);
    let c = |game: f32, ent: i32, pos: [f32; 2], active: bool| CrateObs {
        game,
        ent: (ent, 1),
        pos,
        active,
    };
    let crates = vec![
        // Up from the start; something up off every crate site isn't one, nor one just out
        // of a site's reach.
        c(0.0, 1, a, true),
        c(0.0, 2, b, true),
        c(0.0, 3, [0.0, 0.0], true),
        c(10.0, 3, [0.0, 0.0], false),
        c(0.0, 4, [a[0] + 20.0, a[1]], true),
        c(10.0, 4, [a[0] + 20.0, a[1]], false),
        // a: broken, back 180 s later; broken again as the recording ends.
        c(180.5, 1, a, false),
        c(360.5, 1, a, true),
        c(2630.0, 1, a, false),
    ];
    let mut s = seconds(2640);
    s[0].heroes = vec![hero(1, 2, true, [0.0, 0.0])];
    let t = derive(&Obs { crates, ..obs(s) }, m).expect("timeline");
    let got: Vec<(&str, u32, Vec<[u32; 2]>)> = t
        .crates
        .iter()
        .map(|c| (c.key.as_str(), c.first_s, c.cleared.clone()))
        .collect();
    assert_eq!(
        got,
        [
            ("tough_crate:neutral:lane1:1", 0, vec![]),
            (
                "tough_crate:neutral:lane4:3",
                0,
                vec![[181, 361], [2630, 2810]]
            )
        ]
    );
    assert!(t.heals.is_empty(), "a crate isn't a heal");
    assert_eq!(
        crate::timeline::validate(&serde_json::to_vec(&t).expect("json")).map(|v| v.crates.len()),
        Ok(2)
    );
}

#[test]
fn derived_timelines_pass_the_servers_checks() {
    let mut s = seconds(3);
    for x in &mut s {
        x.heroes = vec![
            hero(1, 2, true, [10.0, 10.0]),
            hero(2, 3, true, [10.0, 10.0]),
        ];
    }
    let t = derive(&obs(s), map::current()).expect("timeline");
    let bytes = serde_json::to_vec(&t).expect("json");
    assert_eq!(crate::timeline::validate(&bytes), Ok(t));
}

#[test]
fn seen_intervals_round_merge_short_gaps_and_run_to_the_end() {
    let iv = |c: &[(f32, bool)], end| seen_intervals(c.iter().copied(), end);
    // Tenths, rounded; a hide repeated or a hide before any sighting changes nothing.
    assert_eq!(
        iv(
            &[(0.5, false), (1.04, true), (2.26, false), (2.3, false)],
            100
        ),
        [[10, 23]]
    );
    // A gap of 0.4 s is merged; one of 0.5 s is kept.
    assert_eq!(
        iv(
            &[
                (1.0, true),
                (2.0, false),
                (2.4, true),
                (3.0, false),
                (3.5, true),
                (4.0, false)
            ],
            100
        ),
        [[10, 30], [35, 40]]
    );
    // A glimpse shorter than a tenth still counts as one.
    assert_eq!(iv(&[(5.0, true), (5.02, false)], 100), [[50, 51]]);
    // Still seen at the end: to the end; a change past the end is the end.
    assert_eq!(iv(&[(9.0, true)], 95), [[90, 95]]);
    assert_eq!(iv(&[(9.0, true), (12.0, false)], 95), [[90, 95]]);
    assert_eq!(iv(&[(9.6, true)], 95), Vec::<[u32; 2]>::new());
    // Merging chains: each short gap joins the next sighting on.
    assert_eq!(
        iv(
            &[
                (1.0, true),
                (1.1, false),
                (1.4, true),
                (1.5, false),
                (1.8, true),
                (2.0, false)
            ],
            100
        ),
        [[10, 20]]
    );
}

#[test]
fn each_hero_is_seen_when_the_enemy_team_saw_it() {
    let mut s = seconds(11);
    for x in &mut s {
        x.heroes = vec![hero(1, 2, true, [0.0, 0.0]), hero(2, 3, true, [100.0, 0.0])];
    }
    let v = |game: f32, player: i32, visible: bool| VisionObs {
        game,
        player,
        visible,
    };
    let vision = vec![
        v(0.0, 2, true),
        v(1.5, 1, true),
        v(3.0, 2, false),
        v(4.25, 1, false),
        v(6.0, 1, true),
        v(6.3, 1, false),
        v(6.6, 1, true),
        v(8.0, 1, false),
    ];
    let t = derive(&Obs { vision, ..obs(s) }, map::current()).expect("timeline");
    let seen: Vec<(&str, &[[u32; 2]])> = t
        .players
        .iter()
        .map(|p| (p.team.as_str(), p.seen.as_slice()))
        .collect();
    assert_eq!(
        seen,
        [
            ("amber", &[[15, 43], [60, 80]][..]),
            ("sapphire", &[[0, 30]][..])
        ]
    );
    let bytes = serde_json::to_vec(&t).expect("json");
    assert_eq!(crate::timeline::validate(&bytes), Ok(t));
}

#[test]
fn doors_derive_unpaired_linked_pairs_fow_and_clean_up_truncated_or_dangling() {
    let mut s = seconds(100);
    for x in &mut s {
        x.heroes = vec![hero(1, 2, true, [0.0, 0.0]), hero(2, 3, true, [100.0, 0.0])];
    }
    let doors = vec![
        // 0: valid unpaired sapphire door (10.0s .. 25.0s)
        DoorObs {
            team: 3,
            pos: [-1200.4, 800.6],
            start_s: 10.0,
            link_s: None,
            end_s: Some(25.0),
            partner: None,
        },
        // 1: invalid team -> dropped, forcing re-indexing of subsequent doors
        DoorObs {
            team: 9,
            pos: [0.0, 0.0],
            start_s: 12.0,
            link_s: None,
            end_s: Some(20.0),
            partner: None,
        },
        // 2 & 3: linked amber pair (30.0s -> linked 40.0s -> closed 55.2s; slightly skew end_s normalized)
        DoorObs {
            team: 2,
            pos: [100.0, -200.0],
            start_s: 30.0,
            link_s: Some(40.0),
            end_s: Some(55.2),
            partner: Some(3),
        },
        DoorObs {
            team: 2,
            pos: [3500.0, 2100.0],
            start_s: 40.0,
            link_s: Some(40.0),
            end_s: Some(55.1),
            partner: Some(2),
        },
        // 4: dangling partner (points to dropped door 1) -> degrades cleanly to unpaired
        DoorObs {
            team: 3,
            pos: [500.0, 500.0],
            start_s: 60.0,
            link_s: Some(61.0),
            end_s: Some(70.0),
            partner: Some(1),
        },
        // 5: cross-team mismatch with 6 -> both degrade to unpaired
        DoorObs {
            team: 2,
            pos: [600.0, 600.0],
            start_s: 75.0,
            link_s: Some(76.0),
            end_s: Some(80.0),
            partner: Some(6),
        },
        DoorObs {
            team: 3,
            pos: [700.0, 700.0],
            start_s: 76.0,
            link_s: Some(76.0),
            end_s: Some(80.0),
            partner: Some(5),
        },
        // 7: still open at match end (end_s = None -> clamped to duration_s = 99s)
        DoorObs {
            team: 3,
            pos: [-300.0, -400.0],
            start_s: 90.0,
            link_s: None,
            end_s: None,
            partner: None,
        },
        // 8: degenerate final-tick spawn at 99.0s with end_s 99.0s -> dropped
        DoorObs {
            team: 2,
            pos: [0.0, 0.0],
            start_s: 99.0,
            link_s: None,
            end_s: Some(99.0),
            partner: None,
        },
    ];
    let dv = |game: f32, door: usize, visible: bool| DoorVisionObs {
        game,
        door,
        visible,
    };
    let door_vision = vec![
        // Door 0: seen 12.0..15.0, brief 0.3s flicker off (merged by SEEN_MERGE_DS), back 15.3..18.0, then 20.0..28.0 (clamped to end_ds 250)
        dv(12.0, 0, true),
        dv(15.0, 0, false),
        dv(15.3, 0, true),
        dv(18.0, 0, false),
        dv(20.0, 0, true),
        // Door 2 & 3 (pair): seen together after link
        dv(41.0, 2, true),
        dv(45.0, 2, false),
        dv(41.0, 3, true),
        dv(45.0, 3, false),
    ];
    let t = derive(
        &Obs {
            doors,
            door_vision,
            ..obs(s)
        },
        map::current(),
    )
    .expect("timeline");
    assert_eq!(
        t.doors.len(),
        7,
        "dropped unknown-team door 1 and zero-duration door 8"
    );
    // Dense sequential IDs 0..7
    assert!(
        t.doors
            .iter()
            .enumerate()
            .all(|(i, d)| usize::from(d.id) == i)
    );
    // Door 0: unpaired, rounded coords, merged & clamped seen
    assert_eq!(
        t.doors[0],
        Doorway {
            id: 0,
            team: "sapphire".into(),
            x: -1200,
            y: 801,
            start_ds: 100,
            link_ds: None,
            end_ds: 250,
            partner: None,
            seen: vec![[120, 180], [200, 250]]
        }
    );
    // Doors 1 & 2 (were raw 2 & 3): remapped symmetric partner IDs, normalized end_ds = 552
    assert_eq!(
        t.doors[1],
        Doorway {
            id: 1,
            team: "amber".into(),
            x: 100,
            y: -200,
            start_ds: 300,
            link_ds: Some(400),
            end_ds: 552,
            partner: Some(2),
            seen: vec![[410, 450]]
        }
    );
    assert_eq!(
        t.doors[2],
        Doorway {
            id: 2,
            team: "amber".into(),
            x: 3500,
            y: 2100,
            start_ds: 400,
            link_ds: Some(400),
            end_ds: 552,
            partner: Some(1),
            seen: vec![[410, 450]]
        }
    );
    // Door 3 (was raw 4): dangling partner cleaned up
    assert_eq!((t.doors[3].partner, t.doors[3].link_ds), (None, None));
    // Doors 4 & 5 (were raw 5 & 6): cross-team link cleaned up
    assert_eq!(
        (
            t.doors[4].partner,
            t.doors[4].link_ds,
            t.doors[5].partner,
            t.doors[5].link_ds
        ),
        (None, None, None, None)
    );
    // Door 6 (was raw 7): open at match end closed to duration_s * 10 = 990
    assert_eq!((t.doors[6].start_ds, t.doors[6].end_ds), (900, 990));
    // Must pass strict server validator
    let bytes = serde_json::to_vec(&t).expect("json");
    assert_eq!(crate::timeline::validate(&bytes), Ok(t));
}

#[test]
fn base_guardian_pair_health_averages_only_visible_members_across_pvs_gaps() {
    let mut s = seconds(5);
    s[0].heroes = vec![hero(1, 2, true, [0.0, 0.0])];
    let mut o = obs(s);
    // Amber's mid base guardians: member 20 stays visible and falls at 2; member 21 leaves PVS
    // at 1..3, returns alive at 3 (80/100), and holds alive through 4.
    o.objectives = vec![
        ObjObs {
            ent: (20, 1),
            kind: ObjKind::BaseGuardian,
            at: vec![
                (0, obj_state([-1280.0, -5456.0], 100, 100, 0)),
                (1, obj_state([-1280.0, -5456.0], 40, 100, 0)),
                (2, obj_state([-1280.0, -5456.0], 0, 100, 0)),
            ],
        },
        ObjObs {
            ent: (21, 1),
            kind: ObjKind::BaseGuardian,
            at: vec![
                (0, obj_state([-1290.0, -5450.0], 100, 100, 0)),
                (1, None),
                (3, obj_state([-1290.0, -5450.0], 80, 100, 0)),
            ],
        },
    ];
    let t = derive(&o, map::current()).expect("timeline");
    assert!(
        t.objectives.is_empty(),
        "pair stays up while second member lives"
    );
    let bg = t
        .objective_health
        .iter()
        .find(|h| h.key == "base_guardian:amber:lane4")
        .expect("base guardian health");
    // s=0: (100+100)/200=100; s=1: 40/100=40 (21 out of PVS); s=2: 0/100=0; s=3..4: (0+80)/200=40.
    assert_eq!(bg.at, [[0, 100], [1, 40], [2, 0], [3, 40]]);
}

#[test]
fn player_names_clean_control_chars_and_omit_blank_or_missing_ids() {
    let mut s = seconds(2);
    for x in &mut s {
        x.heroes = vec![
            hero(1, 2, true, [0.0, 0.0]),
            hero(2, 2, true, [10.0, 0.0]),
            hero(3, 3, true, [20.0, 0.0]),
        ];
    }
    let mut o = obs(s);
    o.player_names.insert(1, "  Alpha\t\u{1b}  ".into());
    o.player_names.insert(2, " \n\r\u{0} ".into());
    // Player 3 omitted altogether.
    let t = derive(&o, map::current()).expect("timeline");
    let names: Vec<Option<&str>> = t.players.iter().map(|p| p.name.as_deref()).collect();
    assert_eq!(names, [Some("Alpha"), None, None]);
}
