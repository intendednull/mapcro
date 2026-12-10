//! Rotating public demo pool & endpoints (`GET/POST /api/demo`) against the real server binary:
//! - random pick across a multi-match pool with distinct boards/RecordIds and zero upstream calls;
//! - background scanner: strict public-only filtering (rejects PrivateLobby, CoopBot, Street Brawl),
//!   free `disable_steam=true` salt lookup, normal sandboxed worker inbox/outbox flow, auto-picked
//!   start timestamp, and eviction;
//! - low-priority queue gating: never downloads or queues while the replay inbox is busy;
//! - empty-pool status (`available: false`, `503 demo_unavailable`);
//! - creation rate limits (`429`), board caps (`507`), and Origin checks (`403`).

use serde_json::{Value, json};
use std::collections::HashSet;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::{Child, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

mod support;

fn minimal_timeline(match_id: u64, build: u32, events: Value) -> Value {
    json!({
        "match_id": match_id,
        "start_time": 0,
        "duration_s": 1800,
        "source": "replay",
        "tier": "replay",
        "build": build,
        "reanchored": 0,
        "format": mapcro_replay::timeline::FORMAT,
        "players": [],
        "objectives": [],
        "mid_boss": [],
        "rifts": [],
        "powerups": [],
        "events": events
    })
}

struct Server {
    child: Child,
    port: u16,
    _data: tempfile::TempDir,
    _replay: tempfile::TempDir,
}

impl Server {
    fn start(data: tempfile::TempDir, replay: tempfile::TempDir, env: &[(&str, &str)]) -> Server {
        let mut cmd = support::server();
        cmd.env("DATA_DIR", data.path())
            .env("REPLAY_DIR", replay.path())
            .env("PUBLIC_ORIGIN", "http://localhost:5173")
            .env("RUST_LOG", "warn")
            .envs(env.iter().copied())
            .stdout(Stdio::null());
        let s = support::start(cmd)
            .unwrap_or_else(|e| panic!("server exited ({}): {}", e.status, e.stderr));
        Server {
            child: s.child,
            port: s.port,
            _data: data,
            _replay: replay,
        }
    }

    fn url(&self, path: &str) -> String {
        format!("http://127.0.0.1:{}{path}", self.port)
    }

    fn get_status(&self) -> (u16, Value) {
        let mut r = ureq::get(&self.url("/api/demo"))
            .config()
            .http_status_as_error(false)
            .build()
            .call()
            .expect("get /api/demo");
        let status = r.status().as_u16();
        let body = r.body_mut().read_to_string().unwrap_or_default();
        (status, serde_json::from_str(&body).unwrap_or(Value::Null))
    }

    fn post_demo(&self, origin: Option<&str>) -> (u16, String) {
        let mut req = ureq::post(&self.url("/api/demo"));
        if let Some(o) = origin {
            req = req.header("origin", o);
        }
        let r = req
            .config()
            .http_status_as_error(false)
            .build()
            .send_empty();
        match r {
            Ok(mut r) => (
                r.status().as_u16(),
                r.body_mut().read_to_string().unwrap_or_default(),
            ),
            Err(e) => (0, e.to_string()),
        }
    }

    fn get_json(&self, path: &str, token: &str) -> (u16, Value) {
        let mut r = ureq::get(&self.url(path))
            .header("authorization", &format!("Bearer {token}"))
            .config()
            .http_status_as_error(false)
            .build()
            .call()
            .expect("http get");
        let status = r.status().as_u16();
        let body = r.body_mut().read_to_string().unwrap_or_default();
        (status, serde_json::from_str(&body).unwrap_or(Value::Null))
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn spawn_tripwire() -> (String, Arc<AtomicUsize>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind tripwire");
    let port = listener.local_addr().expect("local_addr").port();
    let hits = Arc::new(AtomicUsize::new(0));
    let hits_bg = hits.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            hits_bg.fetch_add(1, Ordering::SeqCst);
            let mut s = stream;
            let mut buf = [0u8; 512];
            let _ = s.read(&mut buf);
            let _ = s.write_all(b"HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\n\r\n");
        }
    });
    (format!("http://127.0.0.1:{port}"), hits)
}

fn seed_pool(data: &tempfile::TempDir, ids: &[(u64, u32, u32)]) {
    let replays = data.path().join("replays");
    std::fs::create_dir_all(&replays).expect("replays dir");
    let mut entries = Vec::new();
    for &(id, build, start_s) in ids {
        std::fs::write(
            replays.join(format!("{id}-cdn.json")),
            minimal_timeline(id, build, json!([])).to_string(),
        )
        .expect("write cached timeline");
        entries.push(json!({
            "match_id": id,
            "start_time": 1_796_800_000u64,
            "duration_s": 1800,
            "build": build,
            "start_s": start_s,
            "added_at": 1_796_800_100u64
        }));
    }
    std::fs::write(
        data.path().join("demo-pool.json"),
        serde_json::to_vec(&entries).expect("pool json"),
    )
    .expect("write demo-pool.json");
}

#[test]
fn demo_picks_randomly_from_pool_creates_personal_copies_and_makes_zero_upstream_calls() {
    let (tripwire, hits) = spawn_tripwire();
    let data = tempfile::tempdir().expect("data");
    let replay = tempfile::tempdir().expect("replay");
    seed_pool(
        &data,
        &[(201, 6899, 610), (202, 6899, 720), (203, 6899, 830)],
    );
    let srv = Server::start(
        data,
        replay,
        &[
            ("DEMO_SCAN_INTERVAL_S", "0"),
            ("DEMO_SEED_MATCH_ID", "none"),
            ("CREATE_PER_HOUR", "50"),
            ("MATCH_API_BASE", &tripwire),
            ("REPLAY_CDN_BASE", &tripwire),
        ],
    );

    let (st, st_json) = srv.get_status();
    assert_eq!(st, 200);
    assert_eq!(st_json, json!({ "available": true, "pool_size": 3 }));

    let mut seen_matches = HashSet::new();
    let mut first_board = None;
    let mut second_board = None;
    for i in 0..20 {
        let (s, body) = srv.post_demo(Some("http://localhost:5173"));
        assert_eq!(s, 201, "{body}");
        let v: Value = serde_json::from_str(&body).expect("json");
        let mid = v["match_id"].as_u64().expect("match_id");
        seen_matches.insert(mid);
        if i == 0 {
            first_board = Some((
                v["board"].as_str().expect("board").to_owned(),
                v["owner_token"].as_str().expect("tok").to_owned(),
                mid,
            ));
        } else if i == 1 {
            second_board = Some((
                v["board"].as_str().expect("board").to_owned(),
                v["owner_token"].as_str().expect("tok").to_owned(),
            ));
        }
    }
    assert!(
        seen_matches.len() >= 2,
        "random pool selection should pick multiple distinct matches: {seen_matches:?}"
    );

    let (b1, t1, m1) = first_board.expect("first");
    let (b2, t2) = second_board.expect("second");
    assert_ne!(b1, b2);
    let (tl_s, tl_v) = srv.get_json(&format!("/api/boards/{b1}/matches/{m1}"), &t1);
    assert_eq!(tl_s, 200);
    assert_eq!(tl_v["tier"], "replay");
    let (_, e1) = srv.get_json(&format!("/api/boards/{b1}/export"), &t1);
    let (_, e2) = srv.get_json(&format!("/api/boards/{b2}/export"), &t2);
    assert_ne!(e1["records"][0][0], e2["records"][0][0]);

    assert_eq!(hits.load(Ordering::SeqCst), 0);
}

#[test]
fn demo_background_scanner_filters_public_only_parses_via_worker_and_evicts_old() {
    let now_s = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("time")
        .as_secs();
    let private_id = 300_001u64;
    let brawl_id = 300_002u64;
    let bot_id = 300_003u64;
    let pub_old = 300_004u64;
    let pub_new = 300_005u64;

    let bad_salt_hit = Arc::new(AtomicBool::new(false));
    let missing_disable_steam = Arc::new(AtomicBool::new(false));
    let bad_clone = bad_salt_hit.clone();
    let ds_clone = missing_disable_steam.clone();

    let listener = TcpListener::bind("127.0.0.1:0").expect("bind fake api");
    let port = listener.local_addr().expect("local_addr").port();
    let api_base = format!("http://127.0.0.1:{port}");
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let mut s = stream;
            let mut buf = [0u8; 2048];
            let n = s.read(&mut buf).unwrap_or(0);
            let req = String::from_utf8_lossy(&buf[..n]);
            let path = req
                .lines()
                .next()
                .and_then(|l| l.split_whitespace().nth(1))
                .unwrap_or("");
            let (status, ctype, body): (&str, &str, Vec<u8>) = if path
                == "/v1/matches/recently-fetched"
            {
                let payload = json!([
                    // Private lobby (match_mode 2) — MUST BE REJECTED
                    { "match_id": private_id, "start_time": now_s - 600, "duration_s": 1800, "match_mode": 2, "game_mode": 1, "average_badge": 99 },
                    // Street Brawl (game_mode 4) — MUST BE REJECTED
                    { "match_id": brawl_id, "start_time": now_s - 600, "duration_s": 1800, "match_mode": 1, "game_mode": 4, "average_badge": 99 },
                    // CoopBot (match_mode 3) — MUST BE REJECTED
                    { "match_id": bot_id, "start_time": now_s - 600, "duration_s": 1800, "match_mode": 3, "game_mode": 1, "average_badge": 99 },
                    // Public Ranked (match_mode 4) — ELIGIBLE
                    { "match_id": pub_new, "start_time": now_s - 1200, "duration_s": 1800, "match_mode": 4, "game_mode": 1, "average_badge": 70 },
                    // Public Unranked (match_mode 1) — ELIGIBLE
                    { "match_id": pub_old, "start_time": now_s - 3600, "duration_s": 1800, "match_mode": 1, "game_mode": 1, "average_badge": 40 }
                ]);
                (
                    "200 OK",
                    "application/json",
                    payload.to_string().into_bytes(),
                )
            } else if path.contains("/salts") {
                if !path.contains("disable_steam=true") {
                    ds_clone.store(true, Ordering::SeqCst);
                }
                if path.contains(&private_id.to_string())
                    || path.contains(&brawl_id.to_string())
                    || path.contains(&bot_id.to_string())
                {
                    bad_clone.store(true, Ordering::SeqCst);
                }
                (
                    "200 OK",
                    "application/json",
                    json!({ "cluster_id": 1, "replay_salt": 424242 })
                        .to_string()
                        .into_bytes(),
                )
            } else if path.ends_with(".dem.bz2") {
                // Valid bzip2 magic bytes ("BZh9") so download() accepts it and writes inbox/<job>.bz2.
                (
                    "200 OK",
                    "application/octet-stream",
                    b"BZh901234567890".to_vec(),
                )
            } else {
                ("404 Not Found", "text/plain", Vec::new())
            };
            let head = format!(
                "HTTP/1.1 {status}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\n\r\n",
                body.len()
            );
            let _ = s.write_all(head.as_bytes());
            let _ = s.write_all(&body);
        }
    });

    let data = tempfile::tempdir().expect("data");
    let replay = tempfile::tempdir().expect("replay");
    // Seed an older-patch entry (build 6865) to confirm eviction when build 6899 arrives!
    seed_pool(&data, &[(299_001, 6865, 600)]);

    // Fake sandboxed worker: watches inbox/<id>-cdn.bz2 and writes outbox/<id>-cdn.json.
    let stop_worker = Arc::new(AtomicBool::new(false));
    let stop_bg = stop_worker.clone();
    let replay_root: PathBuf = replay.path().to_path_buf();
    std::thread::spawn(move || {
        let inbox = replay_root.join("inbox");
        let outbox = replay_root.join("outbox");
        while !stop_bg.load(Ordering::SeqCst) {
            if let Ok(rd) = std::fs::read_dir(&inbox) {
                for e in rd.flatten() {
                    let name = e.file_name().to_string_lossy().into_owned();
                    if let Some(job) = name.strip_suffix(".bz2") {
                        let out = outbox.join(format!("{job}.json"));
                        if !out.exists()
                            && let Some(id) =
                                job.strip_suffix("-cdn").and_then(|s| s.parse::<u64>().ok())
                        {
                            // Include a 3-kill teamfight at t=660..672 -> auto-picked start_s = 650!
                            let evs = json!([
                                { "t": 660, "kind": "death", "team": "amber", "slot": 0, "hero_id": 1 },
                                { "t": 665, "kind": "death", "team": "sapphire", "slot": 0, "hero_id": 2 },
                                { "t": 672, "kind": "death", "team": "amber", "slot": 1, "hero_id": 3 }
                            ]);
                            let _ =
                                std::fs::write(&out, minimal_timeline(id, 6899, evs).to_string());
                        }
                    }
                }
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    });

    let srv = Server::start(
        data,
        replay,
        &[
            ("DEMO_POOL_SIZE", "1"),
            ("DEMO_SCAN_INTERVAL_S", "2"),
            ("DEMO_SEED_MATCH_ID", "none"),
            ("MATCH_API_BASE", &api_base),
            ("REPLAY_CDN_BASE", &api_base),
        ],
    );

    // Wait for the scanner + fake worker to replace old build 6865 with pub_new (build 6899).
    let mut picked_new = None;
    for _ in 0..80 {
        let (s, body) = srv.post_demo(None);
        if s == 201 {
            let v: Value = serde_json::from_str(&body).expect("json");
            if v["match_id"].as_u64() == Some(pub_new) {
                picked_new = Some(v);
                break;
            }
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    stop_worker.store(true, Ordering::SeqCst);

    let v = picked_new.expect("scanner should have fetched pub_new and evicted older build 6865");
    assert_eq!(v["match_id"], pub_new);
    assert_eq!(v["t"], 650, "auto-picked 10s before the 660..672 teamfight");
    assert!(
        !bad_salt_hit.load(Ordering::SeqCst),
        "private/brawl/bot matches must never be fetched"
    );
    assert!(
        !missing_disable_steam.load(Ordering::SeqCst),
        "scanner must only call salts with disable_steam=true"
    );
}

#[test]
fn demo_scanner_never_starves_busy_replay_queue() {
    let (tripwire, hits) = spawn_tripwire();
    let data = tempfile::tempdir().expect("data");
    let replay = tempfile::tempdir().expect("replay");
    std::fs::create_dir_all(replay.path().join("inbox")).expect("inbox");
    // Simulate a real user's queued demo waiting in inbox/.
    std::fs::write(
        replay.path().join("inbox/999999-0123456789abcdef.dem"),
        b"PBDEMS2\0",
    )
    .expect("user demo");

    let _srv = Server::start(
        data,
        replay,
        &[
            ("DEMO_POOL_SIZE", "2"),
            ("DEMO_SCAN_INTERVAL_S", "1"),
            ("DEMO_SEED_MATCH_ID", "none"),
            ("MATCH_API_BASE", &tripwire),
            ("REPLAY_CDN_BASE", &tripwire),
        ],
    );
    std::thread::sleep(Duration::from_millis(600));
    assert_eq!(
        hits.load(Ordering::SeqCst),
        0,
        "demo scanner must stay completely idle while a user parse is in the queue"
    );
}

#[test]
fn demo_returns_unavailable_when_pool_is_empty() {
    let (tripwire, hits) = spawn_tripwire();
    let data = tempfile::tempdir().expect("data");
    let replay = tempfile::tempdir().expect("replay");
    let srv = Server::start(
        data,
        replay,
        &[
            ("DEMO_SCAN_INTERVAL_S", "0"),
            ("DEMO_SEED_MATCH_ID", "none"),
            ("MATCH_API_BASE", &tripwire),
            ("REPLAY_CDN_BASE", &tripwire),
        ],
    );
    let (st, st_v) = srv.get_status();
    assert_eq!(st, 200);
    assert_eq!(st_v, json!({ "available": false, "pool_size": 0 }));

    let (status, body) = srv.post_demo(Some("http://localhost:5173"));
    assert_eq!(status, 503, "{body}");
    let v: Value = serde_json::from_str(&body).expect("json");
    assert_eq!(v["error"], "demo_unavailable");
    assert_eq!(hits.load(Ordering::SeqCst), 0);
}

#[test]
fn demo_enforces_create_rate_limit_max_boards_and_origin() {
    let data = tempfile::tempdir().expect("data");
    let replay = tempfile::tempdir().expect("replay");
    seed_pool(&data, &[(201, 6899, 600)]);
    let srv = Server::start(
        data,
        replay,
        &[
            ("DEMO_SCAN_INTERVAL_S", "0"),
            ("DEMO_SEED_MATCH_ID", "none"),
            ("CREATE_PER_HOUR", "2"),
            ("MAX_BOARDS", "10"),
        ],
    );
    assert_eq!(srv.post_demo(Some("https://evil.example")).0, 403);
    assert_eq!(srv.post_demo(None).0, 201);
    assert_eq!(srv.post_demo(None).0, 201);
    let (s, body) = srv.post_demo(None);
    assert_eq!(s, 429, "{body}");
    assert_eq!(
        serde_json::from_str::<Value>(&body).expect("json")["error"],
        "rate_limited"
    );

    let data2 = tempfile::tempdir().expect("data2");
    let replay2 = tempfile::tempdir().expect("replay2");
    seed_pool(&data2, &[(201, 6899, 600)]);
    let capped = Server::start(
        data2,
        replay2,
        &[
            ("DEMO_SCAN_INTERVAL_S", "0"),
            ("DEMO_SEED_MATCH_ID", "none"),
            ("MAX_BOARDS", "1"),
        ],
    );
    assert_eq!(capped.post_demo(None).0, 201);
    assert_eq!(capped.post_demo(None).0, 507);
}
