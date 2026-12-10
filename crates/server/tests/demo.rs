//! One-click demo endpoint (`POST /api/demo`) against the real server binary:
//! - creates a personal copy per visitor with fresh record ids and the pre-cached match attached;
//! - serves the cached replay (Full replay tier) without ever hitting MATCH_API_BASE or REPLAY_CDN_BASE;
//! - refuses cleanly with 503 when the cached replay is missing (never creating a board or fetching);
//! - enforces existing creation rate limits (429), board caps (507), and Origin checks (403).

use serde_json::Value;
use std::io::Read;
use std::net::TcpListener;
use std::process::{Child, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

mod support;

const DEMO_MATCH_ID: u64 = 147_692_438;

struct Server {
    child: Child,
    port: u16,
    _data: tempfile::TempDir,
    _replay: Option<tempfile::TempDir>,
}

impl Server {
    fn start(with_cached_replay: bool, env: &[(&str, &str)]) -> Server {
        let data = tempfile::tempdir().expect("data tempdir");
        let replay = tempfile::tempdir().expect("replay tempdir");
        if with_cached_replay {
            let replays = data.path().join("replays");
            std::fs::create_dir_all(&replays).expect("replays dir");
            let minimal_timeline = serde_json::json!({
                "match_id": DEMO_MATCH_ID,
                "start_time": 0,
                "duration_s": 1758,
                "source": "replay",
                "tier": "replay",
                "build": 6895,
                "reanchored": 0,
                "format": mapcro_replay::timeline::FORMAT,
                "players": [],
                "objectives": [],
                "mid_boss": [],
                "rifts": [],
                "powerups": []
            });
            std::fs::write(
                replays.join(format!("{DEMO_MATCH_ID}-cdn.json")),
                minimal_timeline.to_string(),
            )
            .expect("write cached timeline");
        }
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
            _replay: Some(replay),
        }
    }

    fn url(&self, path: &str) -> String {
        format!("http://127.0.0.1:{}{path}", self.port)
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

/// A local sink HTTP listener that counts any unexpected outbound call (e.g. Steam/CDN or deadlock-api).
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
            let _ = std::io::Write::write_all(
                &mut s,
                b"HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\n\r\n",
            );
        }
    });
    (format!("http://127.0.0.1:{port}"), hits)
}

#[test]
fn demo_creates_distinct_personal_copies_and_serves_cached_replay_with_zero_upstream_calls() {
    let (tripwire, hits) = spawn_tripwire();
    let srv = Server::start(
        true,
        &[
            ("MATCH_API_BASE", &tripwire),
            ("REPLAY_CDN_BASE", &tripwire),
        ],
    );

    let (s1, b1) = srv.post_demo(Some("http://localhost:5173"));
    assert_eq!(s1, 201, "{b1}");
    let v1: Value = serde_json::from_str(&b1).expect("json 1");

    let (s2, b2) = srv.post_demo(Some("http://localhost:5173"));
    assert_eq!(s2, 201, "{b2}");
    let v2: Value = serde_json::from_str(&b2).expect("json 2");

    let board1 = v1["board"].as_str().expect("board1");
    let token1 = v1["owner_token"].as_str().expect("token1");
    let board2 = v2["board"].as_str().expect("board2");
    let token2 = v2["owner_token"].as_str().expect("token2");
    assert_ne!(board1, board2, "each visitor must get their own board");
    assert_ne!(token1, token2);
    assert_eq!(v1["title"], "Demo match");
    assert_eq!(v1["match_id"], DEMO_MATCH_ID);
    assert_eq!(v1["t"], 730);

    // Attached match list holds the demo match, and fetching its timeline serves the cached replay.
    let (ms_status, ms_json) = srv.get_json(&format!("/api/boards/{board1}/matches"), token1);
    assert_eq!(ms_status, 200);
    assert_eq!(ms_json["matches"], serde_json::json!([DEMO_MATCH_ID]));

    let (tl_status, tl_json) = srv.get_json(
        &format!("/api/boards/{board1}/matches/{DEMO_MATCH_ID}"),
        token1,
    );
    assert_eq!(tl_status, 200);
    assert_eq!(tl_json["tier"], "replay");
    assert_eq!(tl_json["match_id"], DEMO_MATCH_ID);

    // Exported records on the two copies have distinct RecordIds (no shared state).
    let (e1_status, e1_json) = srv.get_json(&format!("/api/boards/{board1}/export"), token1);
    let (e2_status, e2_json) = srv.get_json(&format!("/api/boards/{board2}/export"), token2);
    assert_eq!(e1_status, 200);
    assert_eq!(e2_status, 200);
    assert_ne!(e1_json["records"][0][0], e2_json["records"][0][0]);

    assert_eq!(
        hits.load(Ordering::SeqCst),
        0,
        "demo flow must never call MATCH_API_BASE or REPLAY_CDN_BASE"
    );
}

#[test]
fn demo_returns_503_when_cached_replay_is_missing_without_fetching() {
    let (tripwire, hits) = spawn_tripwire();
    let srv = Server::start(
        false,
        &[
            ("MATCH_API_BASE", &tripwire),
            ("REPLAY_CDN_BASE", &tripwire),
        ],
    );
    let (status, body) = srv.post_demo(Some("http://localhost:5173"));
    assert_eq!(status, 503, "{body}");
    let v: Value = serde_json::from_str(&body).expect("json");
    assert_eq!(v["error"], "demo_unavailable");
    assert_eq!(hits.load(Ordering::SeqCst), 0);
}

#[test]
fn demo_enforces_create_rate_limit_max_boards_and_origin() {
    // Disallowed origin -> 403
    let srv = Server::start(true, &[("CREATE_PER_HOUR", "2"), ("MAX_BOARDS", "10")]);
    let (s, _) = srv.post_demo(Some("https://evil.example"));
    assert_eq!(s, 403);

    // Rate limit (2/hr) -> third returns 429
    assert_eq!(srv.post_demo(None).0, 201);
    assert_eq!(srv.post_demo(None).0, 201);
    let (s, body) = srv.post_demo(None);
    assert_eq!(s, 429, "{body}");
    let v: Value = serde_json::from_str(&body).expect("json");
    assert_eq!(v["error"], "rate_limited");

    // Board cap (MAX_BOARDS=1) -> second returns 507
    let capped = Server::start(true, &[("MAX_BOARDS", "1")]);
    assert_eq!(capped.post_demo(None).0, 201);
    assert_eq!(capped.post_demo(None).0, 507);
}
