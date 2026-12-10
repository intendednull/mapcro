use super::cache::{trim_cache, trim_cache_keeping};
use super::state::{Jobs, NEGATIVE_FOR, SALT_PASS_S, fresh, line_place, no_replay_for};
use super::{job_name, scope_of, settings};
use crate::replay_queue::{Kind, Waiting};
use std::time::{Duration, Instant, SystemTime};

/// A match with no replay salt yet is held until the salts pass (2 h 10 min after its end),
/// then 6 h; with no end known, 6 h. Only before the pass is it fresh (no Steam lookup).
#[test]
fn no_replay_holds_until_the_salts_pass_then_six_hours() {
    let end = 1_000_000;
    assert_eq!(
        no_replay_for(Some(end), end + 60),
        Duration::from_secs(SALT_PASS_S - 60)
    );
    assert_eq!(
        no_replay_for(Some(end), end + 30 * 60),
        Duration::from_secs(100 * 60)
    );
    assert_eq!(no_replay_for(Some(end), end + SALT_PASS_S), NEGATIVE_FOR);
    assert_eq!(no_replay_for(Some(end), end + 3 * 86_400), NEGATIVE_FOR);
    assert_eq!(no_replay_for(None, end), NEGATIVE_FOR);
    // A clock behind the match's end reads as just ended.
    assert_eq!(
        no_replay_for(Some(end), end - 100),
        Duration::from_secs(SALT_PASS_S)
    );
    assert!(fresh(Some(end), end + SALT_PASS_S - 1));
    assert!(!fresh(Some(end), end + SALT_PASS_S));
    assert!(!fresh(None, end));
}

#[test]
fn job_names_fit_the_workers_rules() {
    let scope = scope_of("AAAAAAAAAAAAAAAAAAAAAA");
    assert_eq!(scope.len(), 16);
    assert!(mapcro_replay::valid_job(&job_name("130816395", &scope)));
    assert!(mapcro_replay::valid_job(&job_name("130816395", "cdn")));
    assert_ne!(
        scope_of("AAAAAAAAAAAAAAAAAAAAAA"),
        scope_of("AAAAAAAAAAAAAAAAAAAAAB")
    );
}

/// A hidden tab's timers run about once a minute (Chrome's intensive throttling): its place
/// must outlast that between two asks, and so must a turn given between two asks, or a
/// tab in the background starts over at the back for ever. A turn still lapses unused
/// before a place would (finding 2026-11-08, queue review).
#[test]
fn places_and_turns_outlast_a_hidden_tabs_minute() {
    let s = settings();
    assert!(
        s.reserve_ttl >= Duration::from_secs(80),
        "{:?}",
        s.reserve_ttl
    );
    assert!(
        s.grant_use > Duration::from_secs(65) && s.grant_use < s.reserve_ttl,
        "{:?}",
        s.grant_use
    );
}

#[test]
fn a_place_in_line_counts_the_fetches_ahead() {
    let w = |job: &str, kind: Kind| Waiting {
        job: job.into(),
        client: job.into(),
        kind,
        seq: 0,
        bytes: 1,
        touched: Instant::now(),
    };
    let j = Jobs {
        line: vec![
            w("1-cdn", Kind::Fetch),
            w("2-aaaaaaaaaaaaaaaa", Kind::Upload),
            w("3-cdn", Kind::Fetch),
            w("4-cdn", Kind::Fetch),
        ],
        line_order: ["2-aaaaaaaaaaaaaaaa", "1-cdn", "3-cdn", "4-cdn"]
            .map(String::from)
            .to_vec(),
        ..Jobs::default()
    };
    assert_eq!(line_place(&j, "2-aaaaaaaaaaaaaaaa"), Some((0, 0)));
    assert_eq!(line_place(&j, "3-cdn"), Some((2, 1)));
    assert_eq!(line_place(&j, "4-cdn"), Some((3, 2)));
    assert_eq!(line_place(&j, "9-cdn"), None);
}

#[test]
fn the_cache_trims_oldest_first() {
    let dir = tempfile::tempdir().expect("dir");
    for (i, name) in ["a", "b", "c"].iter().enumerate() {
        let p = dir.path().join(format!("{name}.json"));
        std::fs::write(&p, vec![0u8; 100]).expect("write");
        let t = SystemTime::now() - Duration::from_secs(100 - i as u64 * 10);
        std::fs::File::options()
            .write(true)
            .open(&p)
            .and_then(|f| f.set_modified(t))
            .expect("mtime");
    }
    trim_cache(dir.path(), 250);
    assert!(!dir.path().join("a.json").exists());
    assert!(dir.path().join("b.json").exists() && dir.path().join("c.json").exists());
}

/// A clone's upload, hard-linked to its source's, counts once: two names of one 100-byte
/// timeline beside a 100-byte one fit a 250-byte cap, and nothing goes.
#[test]
fn the_cache_counts_a_linked_timeline_once() {
    let dir = tempfile::tempdir().expect("dir");
    std::fs::write(dir.path().join("a.json"), vec![0u8; 100]).expect("write");
    std::fs::hard_link(dir.path().join("a.json"), dir.path().join("a2.json")).expect("link");
    std::fs::write(dir.path().join("b.json"), vec![0u8; 100]).expect("write");
    trim_cache(dir.path(), 250);
    assert!(
        ["a", "a2", "b"]
            .iter()
            .all(|n| dir.path().join(format!("{n}.json")).exists())
    );
    // Past the cap, the older timeline's names both go before the bytes count as freed.
    let t = SystemTime::now() - Duration::from_secs(100);
    std::fs::File::options()
        .write(true)
        .open(dir.path().join("a.json"))
        .and_then(|f| f.set_modified(t))
        .expect("mtime");
    trim_cache(dir.path(), 150);
    assert!(!dir.path().join("a.json").exists() && !dir.path().join("a2.json").exists());
    assert!(dir.path().join("b.json").exists());
}

#[test]
fn trim_cache_keeping_protects_the_demo_timeline() {
    let dir = tempfile::tempdir().expect("dir");
    let now = SystemTime::now();
    for (name, age_s) in [
        ("demo-cdn.json", 300),
        ("older.json", 200),
        ("newer.json", 100),
    ] {
        let p = dir.path().join(name);
        std::fs::write(&p, vec![0u8; 100]).expect("write");
        let t = now - Duration::from_secs(age_s);
        std::fs::File::options()
            .write(true)
            .open(&p)
            .and_then(|f| f.set_modified(t))
            .expect("mtime");
    }
    let keep: std::collections::HashSet<String> =
        ["demo-cdn.json".to_owned()].into_iter().collect();
    trim_cache_keeping(dir.path(), 200, &keep);
    assert!(dir.path().join("demo-cdn.json").exists());
    assert!(!dir.path().join("older.json").exists());
    assert!(dir.path().join("newer.json").exists());
}
