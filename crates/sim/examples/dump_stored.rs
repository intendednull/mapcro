//! `dump_stored <dir> [seeds]`: what the server as built stores, for the rollback check
//! (`just reader-check`; docs/deploy.md). Each seed's board is run against `Admit::DEPLOYED`
//! and written as its genesis, its log (one transaction a line) and the board the log gives,
//! as the JSON the store holds. `load_stored` reads them back, built from the reader release.
use mapcro_schema::{Admit, apply_tx};
use mapcro_sim::{Config, ahead_of_v10, run_logged, unfit_undos};

fn main() {
    let mut args = std::env::args().skip(1);
    let dir = args.next().expect("usage: dump_stored <dir> [seeds]");
    let seeds: u64 = args.next().map_or(40, |n| n.parse().expect("seeds"));
    std::fs::create_dir_all(&dir).expect("dir");
    let config = Config {
        admit: Admit::DEPLOYED,
        steps: 1500,
        ..Config::default()
    };
    let (mut logged, mut registry, mut unfit, mut own) = (0, 0, 0, 0);
    // Transactions holding a long scene name, a comment's side, a stroke's colour as a field.
    let mut typed = [0usize; 3];
    for seed in 0..seeds {
        let (_, genesis, log) = run_logged(seed, &config).unwrap_or_else(|f| panic!("{f}"));
        let mut doc = genesis.clone();
        let mut lines = String::new();
        for tx in &log {
            apply_tx(&mut doc, tx).expect("replays on this build");
            let line = serde_json::to_string(tx).expect("json");
            registry += usize::from(
                ["\"More\":", "\"SceneState\":", "\"more\":"]
                    .iter()
                    .any(|k| line.contains(k)),
            );
            // A scene's state that says it holds its heroes (map-state D2), as a field or a record.
            own += usize::from(line.contains("\"has_heroes\""));
            for (n, hit) in typed.iter_mut().zip(ahead_of_v10(tx)) {
                *n += usize::from(hit);
            }
            lines.push_str(&line);
            lines.push('\n');
        }
        logged += log.len();
        unfit += unfit_undos(&genesis, &log);
        let write = |what: &str, text: String| {
            std::fs::write(format!("{dir}/{seed}.{what}"), text).expect("write")
        };
        write(
            "genesis.json",
            serde_json::to_string(&genesis).expect("json"),
        );
        write("log.jsonl", lines);
        write("final.json", serde_json::to_string(&doc).expect("json"));
        // What a board file exported by this build says it needs (`rows`, boardfile.rs).
        write("file-rows", mapcro_schema::written_rows().to_string());
    }
    // Once a row is written, the check is of the registry's stored shapes: say so if none is.
    let written =
        mapcro_schema::RowId::all().any(|r| r.row().status != mapcro_schema::Status::Ahead);
    assert!(
        !written || registry > 100,
        "rows are written by this build, but the dump holds {registry} registry transactions"
    );
    // Once the unfit undo is admitted, the check is also that the reader skips it: say so if
    // no board met one (the default 40 seeds do).
    let admitted = mapcro_schema::UNFIT_UNDO != mapcro_schema::Status::Ahead;
    assert!(
        !admitted || unfit > 0 || seeds < 40,
        "the unfit undo is admitted by this build, but no dumped log holds one"
    );
    // Once feedback #56, #59 and #60 are written, the check is that the v11 reader loads each:
    // say so if the dump holds none of one.
    let statuses = [
        mapcro_schema::LONG_SCENE_NAME,
        mapcro_schema::CALLOUT_SIDE,
        mapcro_schema::STROKE_COLOR,
    ];
    for ((what, n), status) in ["a long scene name", "a comment's side", "a stroke's colour"]
        .iter()
        .zip(typed)
        .zip(statuses)
    {
        assert!(
            status == mapcro_schema::Status::Ahead || n > 0 || seeds < 40,
            "{what} is written by this build, but no dumped log holds one"
        );
    }
    // Once `has_heroes` is written, the check is that the v12 reader and the v13 server load it.
    let heroes = mapcro_schema::RowId::of("has_heroes")
        .expect("the row")
        .row()
        .status;
    assert!(
        heroes == mapcro_schema::Status::Ahead || own > 0 || seeds < 40,
        "`has_heroes` is written by this build, but no dumped log holds it"
    );
    println!(
        "dumped {seeds} boards: {logged} logged transactions, {registry} holding registry values or a scene's state, {unfit} an undo that no longer fits, {} a long scene name, {} a comment's side, {} a stroke's colour, {own} a scene's own heroes",
        typed[0], typed[1], typed[2]
    );
}
