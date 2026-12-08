# Deploying mapcro

> **Production deploy path (Fly.io):** mapcro production now runs on Fly.io (app `mapcro`, org
> `intendednull-infra`, at `https://mapcro.dmgdeadlock.com`) and deploys from the **infra** repo via
> `just fly-deploy mapcro`. The Hetzner `web` / systemd notes below are historical reference for the
> NixOS module (`services.mapcro`) and pre-Fly setup; do not deploy production through the old
> Hetzner `just deploy web` path.

mapcro runs on the operator's fleet as an `infra` registry app: `runtime = "systemd"` on the `web`
host, at `https://mapcro.dmgdeadlock.com`. This page covers what the flake ships, how the service
is wired, and the operator steps the deploy does not do on its own: DNS, asset packs, and checks.
The fleet's contract and runbook live in the infra repo's `ONBOARDING.md`.

## What the flake ships

| output | what it is |
|---|---|
| `packages.default` (= `server`) | the `mapcro-server` binary (cargo package `mapcro-server`, bin `mapcro-server`) |
| `packages.replay` | the `mapcro-replay` worker binary (cargo package `mapcro-replay`), which parses demos for match import's replay tier; never linked into the server |
| `packages.wasm` | the browser replica: `cargo build -p mapcro-wasm --target wasm32-unknown-unknown`, then `wasm-bindgen --target web` (the build fails if the CLI differs from the crate's `=0.2.121` pin), then `wasm-opt -O2` |
| `packages.web` | the Vite client built over that replica: `index.html`, `assets/`, and the fonts from `web/public/fonts` with their OFL licences. It carries no game art. |
| `packages.oci`, `apps.<system>.oci` | a `streamLayeredImage` script holding the server and client (`nix run .#oci \| docker load`) |
| `nixosModules.default` | `services.mapcro` |
| `checks.<system>.service` | a NixOS VM test of the module |

The web build is hermetic. npm dependencies come from `web/package-lock.json` as a fixed-output
derivation (`npmDepsHash` in `flake.nix`), and the build runs `vite build` alone, the same as
`just e2e`. Type checking stays in CI. **When `web/package-lock.json` changes, update
`npmDepsHash`:** set it to `pkgs.lib.fakeHash`, run `nix build .#web`, and copy the `got:` hash.

The client's closure is self-contained, about 0.8 MB. Panic messages embed toolchain and vendored
source paths in the WASM, and crane's `buildPackage` hooks strip them, so the Rust toolchain does
not ride along to the box.

## The service (`nix/module.nix`)

infra's `mkApp` sets `enable` and `port` from the registry, and adds `MemoryMax` (default 256M).
The host sets `publicOrigin`. The module sets:

| env | value |
|---|---|
| `HOST`, `PORT` | `127.0.0.1`, the registry port |
| `DATA_DIR` | `/var/lib/mapcro` (the SQLite database) |
| `WEB_DIR` | `services.mapcro.webDir`, default `packages.web`; `null` serves the API alone |
| `PACKS_DIR` | `services.mapcro.packsDir`, default `/var/lib/mapcro/packs`; `null` disables packs |
| `PUBLIC_ORIGIN` | `services.mapcro.publicOrigin`, required |
| `MALLOC_ARENA_MAX` | `2`, which the room memory budget is calibrated against |
| `REPLAY_DIR` | `/var/lib/mapcro-replay`, the replay worker's queue, when `services.mapcro.replay.enable` (default true) |
| `REPLAY_WORKERS` | `replay.workers` (2): the worker's parses at once, for the wait estimate |
| `REPLAY_MAX_QUEUE_BYTES`, `REPLAY_MAX_QUEUED` | `replay.queueBytes` (8 GiB), `replay.queuedJobs` (24): the queue's budget |
| `REPLAY_UPLOADS_AT_ONCE`, `REPLAY_DOWNLOADS_AT_ONCE` | `replay.uploadsAtOnce` (4), `replay.downloadsAtOnce` (2) |
| `REPLAY_MAX_WAITING` | `replay.maxWaiting` (64): past this many waiting in line, a new upload or fetch is refused |
| `DEADLOCK_API_KEY_FILE` | `%d/deadlock-api-key`, when `services.mapcro.deadlockApiKeyFile` is set (default null): a deadlock-api key, below |
| `FEEDBACK_GITHUB_TOKEN_FILE` | `%d/feedback-github-token`, when `services.mapcro.feedbackGithubTokenFile` is set (default null): turns the feedback form on, below |
| `FEEDBACK_GITHUB_REPO` | `feedbackGithubRepo`, default `intendednull/mapcro`: where feedback issues go |
| `FEEDBACK_PER_CLIENT_PER_HOUR`, `FEEDBACK_GLOBAL_PER_DAY` | `feedbackPerClientPerHour` (3), `feedbackGlobalPerDay` (30) |
| `METRICS_ADDR` | `services.mapcro.metricsAddr`, default `127.0.0.1:9464`: `/metrics` (Prometheus text) on a loopback listener of its own, which Caddy never proxies; `null` turns it off |

**deadlock-api key (optional).** Without one, deadlock-api's salts endpoint allows 3
Steam-sourced lookups an hour per address, which the replay fetch on open (spec §6a) can meet.
With one it's 300 an hour. Put the key in a root-only file outside the repo and the store, and
set `services.mapcro.deadlockApiKeyFile` to its path: systemd hands it to the unit as a
credential (`LoadCredential`), and the server reads it once at start from the path in
`DEADLOCK_API_KEY_FILE` and sends it as `X-API-KEY`. The value never enters the environment,
the logs or the repo. An unreadable or empty file logs a warning and the server calls
deadlock-api without a key. Restart `mapcro` after changing the file.

**The feedback form (optional, off by default).** With a token, the "Feedback" button opens
public issues on `intendednull/mapcro` (architecture spec §11a). To turn it on:

1. On GitHub, as `intendednull`: Settings → Developer settings → Personal access tokens →
   Fine-grained tokens → Generate new token. Resource owner `intendednull`; Repository access
   "Only select repositories" → `intendednull/mapcro`; Repository permissions: **Issues: Read
   and write**, nothing else (Metadata: Read-only is added by GitHub and required). Pick an
   expiry and note the date: when it lapses, sends fail with 502 and `github_error` counts rise.
2. In the repository, create the label `feedback` (Issues → Labels → New label). Without it,
   GitHub may refuse the label and the server retries without one, so issues arrive unlabelled.
3. On `web`, put the token in a root-only file outside the repo and the nix store, without
   it passing through shell history: run
   `sudo install -d -m 700 /var/lib/secrets`, then
   `sudo install -m 600 -o root -g root /dev/stdin /var/lib/secrets/mapcro-feedback-github-token`,
   paste the token, press Enter and Ctrl-D. (Any root-only path works; it's only ever named.)
4. In infra's mapcro host config, set
   `services.mapcro.feedbackGithubTokenFile = "/var/lib/secrets/mapcro-feedback-github-token";`
   and deploy. systemd hands the file to the unit as a credential (`LoadCredential`); the
   server reads it once at start. Changing the file needs `systemctl restart mapcro`.
5. Check: `curl -s https://mapcro.dmgdeadlock.com/api/feedback` answers `{"enabled":true}`,
   and the button shows on the landing and boards. Sending one real test issue is the only
   end-to-end check of the token; close it afterwards.

An unreadable or empty token file logs a warning and leaves the form off; it never stops the
server. `mapcro-stats summary` shows "feedback sent" and refusals by reason; a GitHub failure is
also in `mapcro-stats failures` as `github issues <result>`. To turn it off, set the option back
to null (or delete the file) and redeploy; revoke the token on GitHub if it may have leaked.

`StateDirectory = mapcro mapcro/packs` creates both directories at start, owned by `mapcro` with
mode 0700, so the packs directory exists even when empty. The server fails fast if `PACKS_DIR` is
missing. Memory stays at the 256M default: the server budgets open rooms by memory
(`ROOM_MEMORY_BYTES`, 128 MiB), and 32 full rooms measured 155 MB peak (spec §11).

**Metrics and `mapcro-stats`.** Every minute the server writes a snapshot of its metrics to its
own database (docs/specs/observability.md). The module puts `mapcro-stats` on the system path:
a wrapper for `mapcro-server stats --data-dir /var/lib/mapcro`, which only reads. Run it as the
service's user, e.g. `ssh deploy@100.96.92.104 'sudo -u mapcro mapcro-stats summary'`, or from the
dev box `just stats summary` (also `failures`, `funnel`, `limits`, `usage`, `series <metric>`,
each with `--json`). `/metrics` answers only on `metricsAddr`; the public port serves the client
there instead, as the VM test checks. If another service on the host holds 9464, set
`metricsAddr` to a free loopback port: a bind failure only logs, and the snapshots and
`mapcro-stats` keep working.

## The replay worker (`mapcro-replay.service`)

Match import's replay tier (spec §6a) parses demos in a second unit from the same module, never
in the board server. It runs as user `mapcro-replay` with no network, only its queue visible
under `/var/lib`, and the rest of the sandbox listed in spec §11. It parses
`services.mapcro.replay.workers` demos at once (default 2, for the 3-core `web` host), each in
its own child under a 300 s wall clock (`jobTimeoutSec`). Its caps follow the worker count
unless set: `memoryMax` 192M a parse (384M) and `cpuQuota` a core a parse (200%), at a low CPU
weight; `TasksMax` is 8 + 4 a parse. A parse of the largest demos costs a core and ~26 MB of
anonymous memory; the rest is the demo's own pages, which the cap reclaims (journal
2026-11-08-replay-capacity). On a box with more cores, raise `workers` and the caps follow. The queue directory `/var/lib/mapcro-replay` is made by tmpfiles, setgid
`mapcro-replay`; the board server's user joins that group and may write only there besides its
own state. The board server's `/healthz` doesn't look at the worker, so a crashed or stopped
worker can't fail the deploy gate: uploads queue until it's back, and jobs queued for an hour
fail as `timeout`. `systemctl status mapcro-replay` and its journal show each job's outcome and
time.

The queue (spec §6a, The queue) is fair across clients, and when it's full an upload waits in
the browser for its turn ("Waiting for a slot · N ahead") rather than being refused. Its budget:
`replay.queueBytes` (8 GiB) and `replay.queuedJobs` (24) on disk, plus one expanded demo
(≤ 1 GiB) a worker in `work/`: about 10 GiB at the peak, of `web`'s 32 GB free. Timelines are
cached under `/var/lib/mapcro/replays`, capped at 1 GiB. Lower `queueBytes` on a smaller disk;
the line only grows longer. `replay.uploadsAtOnce` (4) and `replay.downloadsAtOnce` (2) bound
the transfers, and `replay.maxWaiting` (64) is the line past which a new one is refused ("Busy.
Try again in a few minutes."); a client may hold 4 uploads and 4 fetches waiting. Two server
settings the module leaves at their defaults: `REPLAY_RESERVE_TTL_S` (90), how long a place in
line is kept without being asked about (past a hidden tab's minute between timers), and
`REPLAY_GRANT_USE_S` (75), how soon a turn given must be used. Each turn given counts against
`REPLAY_PER_CLIENT_PER_HOUR` (6), used or not. A worker restarted mid-parse (a deploy) puts the
job back once rather than failing it. Timelines parsed on the user's machine (`POST
…/timeline`, spec §6a) take no queue room: `REPLAY_MAX_TIMELINE_BYTES` (4 MiB) caps one as sent
(decoded, 6 MiB, fixed), and `REPLAY_TIMELINES_PER_CLIENT_PER_HOUR` (30) is their own hourly
count; the module leaves both at their defaults. `REPLAY_SALT_PASS_S` (7800, 2 h 10 min) is
how long after a match's end its salts are read only for free, and when a match with no replay
salt yet is tried again on open (spec §6a, Remembered failures); left at its default too.

## Behind Caddy

The infra vhost is `encode zstd gzip` + `reverse_proxy 127.0.0.1:<port>` + HSTS. Checked against
the Caddy in infra's nixpkgs (2.11.3):

- **WebSockets need no `caddyExtra`.** `reverse_proxy` passes upgrades through, and `encode`
  skips any request carrying `Sec-WebSocket-Key`.
- **The Origin check works.** Caddy forwards `Origin` unchanged, so `/ws` sees
  `https://mapcro.dmgdeadlock.com`, which matches `PUBLIC_ORIGIN`.
- **The per-IP limits see the client.** infra sets no `trusted_proxies`, so Caddy *replaces*
  any incoming `X-Forwarded-For` with the TCP peer's address. It appends only for trusted proxies.
  The server trusts the rightmost value, and only from a loopback peer, so a client cannot spoof
  it. This holds only while Caddy is the first hop. **Don't put a CDN proxy in front**, such as an
  orange-cloud Cloudflare record: every client would then show as a CDN address, and the
  board-creation limits would apply per CDN node.
- **Replay uploads need no `caddyExtra`.** They are up to 800 MiB (`REPLAY_MAX_UPLOAD_BYTES`)
  and can take minutes. infra's vhost sets no `request_body` limit, and Caddy's defaults have no
  body size limit, no body read or write timeout, and stream the request to the upstream
  (`request_buffers` off), so nothing at the edge stops them. The server enforces its own caps.
  Checked against infra's `lib/mkApp.nix` and `hosts/web`; confirm once after the first deploy
  with a real 400–500 MB upload.
- **The timeline route's validator passes through, and no longer hangs on who compresses.**
  `GET /api/boards/{board}/matches/{id}` answers a cached replay with a validator, which the
  client holds and sends back (sessions.md §4.3).
  - **As deployed, `encode` doesn't touch this route.** The server compresses the timeline
    itself (`main.rs` `compression`, gzip or zstd: 1.50 MiB to 0.50 MiB with zstd on the
    reference replay), and `encode` leaves an answer that is already encoded alone. The `ETag`
    arrives as the server sent it, on the 200 and on the 304, and an `If-None-Match` list reaches
    the server whole (checked 2026-11-13 with 2.11.3 and 2.11.4, and again 2026-11-14 with
    2.11.4 for `Accept-Encoding` zstd, gzip, both, br and none, the debug server behind
    `encode zstd gzip` + `reverse_proxy`).
  - **When `encode` does the compressing, it rewrites the `ETag`.** For an upstream that
    answers plain, it appends the encoding on the 200 (`"…-zstd"`), and of an `If-None-Match`
    list sent back it takes the suffix off the last validator only; the 304 comes back with the
    `ETag` unsuffixed (2.11.3, 2.11.4 and 2.11.7, a stub upstream: the adversarial review's
    run, 2026-11-14). A client comparing `ETag`s then never sees a match and asks again,
    plainly, on every open: four requests and two whole timelines a tab switch. That is one
    change away: dropping the server's compression layer, or `encode` gaining an encoding the
    server lacks.
  - **So the client's cache uses headers of our own**: the validator in `X-Mapcro-Timeline`,
    what the client holds in `X-Mapcro-Held`. A proxy passes them through untouched whoever
    compresses. The server still sends the validator as its `ETag` and still honours
    `If-None-Match`; the client reads neither (it sends `If-None-Match` beside its own header,
    so its request is a conditional one).
  - Tested through a real Caddy (the dev shell's, 2.11.7), both ways:
    `crates/server/tests/replays.rs` `the_validator_passes_a_compressing_proxy_both_ways` (the
    deployed stack, and the proxy compressing: `header_up -Accept-Encoding`), and
    `web/e2e/caddy-timeline.spec.ts` (the real client through the rewriting proxy: sent once,
    then 304s). **Any other proxy put in front must pass `X-Mapcro-Timeline` and
    `X-Mapcro-Held` through.**
- **A Caddy reload drops open WebSockets on every vhost.** `stream_close_delay` is 0, so the
  deploy that adds this vhost disconnects live sockets once (paseo-relay and willow-relay clients
  too), and they reconnect. Later mapcro-only deploys don't change the Caddyfile and don't reload
  Caddy.

### Test proxies left behind

The two tests that go through a real Caddy start one of their own (`caddy run --adapter
caddyfile --config <temp dir>/Caddyfile`, `admin off`, on free loopback ports) and kill it when
they end: `crates/server/tests/replays.rs` and `web/e2e/caddy-timeline.spec.ts`. A run killed
hard (a gate cancelled, a restart mid-test) can leave one running. It holds one or two loopback
ports and nothing else. List them with `pgrep -af 'caddy run --adapter caddyfile'`, check that
the command line names a Caddyfile under a temp directory, and kill those by pid. Their temp
directories (`/tmp/mapcro-e2e-caddy-*`, and the cargo test's own) can go with them. Each writes
what Caddy said to `caddy.log` beside its Caddyfile, and shows it if Caddy never answers.

## First deploy (operator)

From the infra repo, on the branch that adds mapcro:

1. Push mapcro's `main`. infra fetches `github:intendednull/mapcro`, which is public, so no
   token is needed.
2. `nix flake update mapcro`, then the preflight:
   `nix eval .#nixosConfigurations.web.config.systemd.services.mapcro.serviceConfig.ExecStart`
3. DNS: an `A` record `mapcro.dmgdeadlock.com` → the `web` box's **public** IPv4. This is not
   the tailnet address in `registry.nix`, and the record must not be CDN-proxied. Confirm it with
   `dig +short mapcro.dmgdeadlock.com` before the deploy, or ACME fails.
4. `just deploy web`. The healthz gate probes `127.0.0.1:<port>/healthz`.
5. Check:
   `just wait-200 https://mapcro.dmgdeadlock.com/healthz`, then
   `curl -fsS https://mapcro.dmgdeadlock.com/ | grep -q 'id="root"'`, then
   `curl -fsS https://mapcro.dmgdeadlock.com/api/packs` (`[]` until a pack is placed).
6. Commit `flake.lock`.

Without a pack, boards render on the built-in placeholder map.

## Rollbacks and backups

The database is `/var/lib/mapcro/mapcro.sqlite` (WAL mode). A server migrates it forwards on start
when its schema is older, and never backwards (spec §9, §10).

**Rolled back to the previous release, new board files may be refused.** A rollback reads every
stored board, but the older build admits rows by its own statuses: a board file exported by the
newer build, a copy of one of its scenes (Duplicate, New scene), or a pending edit a reloaded tab
resends can carry a row the older build still holds `Ahead`, and is refused whole (`WrongField`).
For v10 → v9 (1dcbd31): kills, deaths, assists and max health. Roll forward to import them.
For the sides writer (v13) → v12 (18b41c6, the last v12 build, with sessions phase 4; 3aa59af
would drop that too) or v11 (ce1ec0c): a scene name over 24 characters, a comment's side
or a stroke's colour, refused as `TextTooLong` or `WrongField`. A board file holding a long
scene name or a side says version 3, so v12 and v11 (which read up to 2) answer "Newer file" for it
rather than "Bad file"; any other file the writer exports is version 2 and imports there.
**After that rollback, a board holding a long name or a side exports as version 2 from the older
build, and that same build refuses the file as "Bad file"** (`Admit::DEPLOYED` there holds the
three `Ahead`). Nothing is lost: v13 imports it. Roll forward to move such a board by file.
For the heroes writer (v14) → v13 (8efbfac) or v12 (18b41c6): anything naming `has_heroes`,
refused as `WrongField`, which includes a copy (Duplicate, New scene) of a scene v14 saved. A
board file holding it says version 4, which both answer "Newer file" for. **The same holds
after that rollback for that build's own export of such a board**: it writes version 3 or 2,
and refuses it as "Bad file" (the row is `Ahead` there). v14 imports it.

**Map-state rows: lock them at each deploy.** After a deploy is live, check out the deployed
commit with nothing else in the tree, run `just rows-lock`, and commit `crates/schema/rows.lock`.
It lists the map-state rows the deployed build reads (`docs/specs/map-state.md` §4.3).

- **What the lock holds still.** A row may be written only by a build that follows one that reads
  it. The schema's test refuses a row that is written (`Live`) but not in the lock, a locked row
  that moved, was removed or was narrowed, and `SceneState` written before a lock lists a row of
  the scene's.
- **`just rows-lock` checks before it writes.** It compares this build's rows with the lock
  already there (the last deploy's) and rewrites the file only if every locked row is kept. It
  refuses a tree with uncommitted changes, a build that breaks a locked row, and a missing lock;
  the file is then untouched. Never edit the file by hand to get past it: a refusal means the
  build can't read what the last one may have stored.
- **What a reader release admits.** While a row is `Ahead`, the server reads it from a stored
  board and refuses it from outside: a client's transaction or an imported file that carries the
  row, or a `SceneState`, is rejected (`Admit`, `crates/schema/src/map_state.rs`). So after the
  reader's deploy the database holds nothing the build before it can't load, and a rollback is
  safe. That guarantee ends when a row goes `Live`.
- Schema v8 is the reader (additive: a v7 server still opens the database). v9 is the first
  writer: its step adds no SQL and sets the floor to 8 (`Step::NeedsReader` in `store.rs`), so
  the v8 reader is the rollback target and nothing older starts. v10 is the second writer (the
  rows `kills`, `deaths`, `assists`, `max_health`, and the unfit undo below): the same kind of
  step, floor 9, so **the rollback target from v10 is the v9 build (`1dcbd31`) and nothing
  older**.
- **`has_heroes`** (map-state D2: a scene that holds its own heroes) follows the same two steps.
  - **v12 is its reader**: the row `Ahead`, with an additive store step (v11 → v12, no SQL,
    floor 9). Nothing a v9 to v11 server can't load is stored, so **the rollback targets from
    v12 are still the v11 build (`ce1ec0c`), the v10 build and the v9 build**. One thing is
    stored differently: a save from the metadata tier stores no `health` on a hero's record
    (fewer keys, nothing new). Those builds read the missing key as a hero alive at full
    health; no scene draws a hero's health, but the stat calculator counts a life-threshold
    item (Battle Vest, Hollow Point) as active there (`docs/specs/map-state.md` §4.5). A test in `store.rs` held the row
    `Ahead` while v12 was the newest version; since v14 it is history
    (`the_v9_to_v11_servers_open_the_v12_database`). After its deploy `just rows-lock` locked
    16 rows, `has_heroes` among them (86d619a).
  - **v14 is its writer** (`HEROES_WRITER` in `store.rs`, branch `d2-writer`):
    `row("has_heroes", ...)` in `crates/schema/src/map_state.rs`, and the store step 13 → 14
    `Step::NeedsReader { reader: 12 }` (`HEROES_READER`), no SQL. **From it the rollback targets
    are the v13 build (`8efbfac`, prod before it) and the v12 build (`18b41c6`), nothing
    older**: the floor is 12. The v11 server (`ce1ec0c`) refuses to start on it (it can't parse
    a `more` that names the row). `just reader-check` (reader `8efbfac`, the justfile's) loads
    every board and log this build stores, `has_heroes` included; it was also run on `18b41c6`.
  - **What a coach sees from the deploy:** Save as scene stores each slot's hero in the scene
    and `has_heroes`, and leaves the board's roster alone: the roster, hand-made scenes and
    scenes saved before keep their heroes. A pick in such a scene sets that scene's hero and
    clears the old hero's build in one undo step ("No hero" is not offered there). A scene saved
    before the deploy (no flag) is exactly as before: it draws the roster's hero, and a pick in
    it writes the roster for every such scene. **A save no longer fills the board's roster.** A
    board made in the app still gets its random roster on the device that made it
    (`randomRosterOps`, `FRESH_BOARD`), so hand-made scenes there show those heroes; only a board
    whose roster was never filled (made through the API) has empty slots until someone picks.
  - **The two must-fixes from the reader's review, as built:**
    - **A save with no room for its heroes is not made** (`matchSceneOps` returns no ops; the
      page says "Not saved", or "Saved N of M" for many). Chosen over falling back to the
      roster's sets: such a fallback scene would be the only one this build saves without the
      flag, so a pick in it would write the roster for every old scene; the roster's sets are
      the larger write (up to twelve ops of about 55 bytes against one state op and about 20
      bytes a hero), so where the heroes don't fit they mostly don't either; and the case is not
      reachable on a real match (a save's own records are a few KB of the 64 KiB).
    - **One health tier** (`holdsHealth` in `build.ts`): Save captures a hero's health by the
      scene's `source.tier`, Retake by the scene's `source.tier`, and the scene reads it by the
      same. A scene saved from the replay is retaken only with the replay open (`canRetake`).
  - **Board files:** a file holding `has_heroes` (true or false) says **version 4**
    (`boardfile.rs`, `holds_own_heroes` in `map_state.rs`). The v13 build reads up to version 3
    and the v12 build up to 2, so both say "Newer file" for it, never "Bad file". A board with
    no such scene is version 3 (a long name or a side) or 2, as before. Since every scene this
    build saves from a match holds the flag, most of its boards export as version 4 (TD-108).
  - **Rolled back from v14 to v13 or v12:** every board loads, and a scene saved by v14 looks
    and edits the same there: both clients read the flag (a pick in it writes the scene; its
    ops name `hero` and the build rows, which those builds admit). What they refuse
    (`WrongField`) is anything naming `has_heroes` from outside: **Duplicate and New scene of a
    scene saved by v14** (the copy carries its state), a pending save a reloaded tab resends,
    and the v14 board files above ("Newer file"). A copy that fits one transaction is refused
    whole; a large one (with ink) is chunked by `addSceneOps`, so its scene, heroes and builds
    land and only its state is refused: an unflagged copy there, which draws the roster's heroes
    and hides its builds. A refused resent save is gone (the tab drops it). Saves made there are
    unflagged and set the roster, as before v14. Stored boards are untouched; roll forward to
    copy or import the rest.
  - **Deploy note:** the flip changes the schema sources, so the build id changes and every
    open tab of the v13 client closes as `Outdated` and reloads. Back up the database first
    (`pre-v14`, below). After the deploy, `just rows-lock`: the lock lists rows, not statuses,
    so it should come back unchanged (16 rows); commit it only if it changed. Then set `reader`
    in the justfile to the deployed v14 commit.
  - The five tests that said what the reader build did changed on purpose with the flip:
    `scene-heroes.test.ts` (now "is written by this build"), the two Save pins in
    `map-state-pins.test.ts` with `web/test/pins/save-as-scene.json` (each of the three saves
    lost its six roster writes and its state gained `has_heroes`; nothing else moved),
    `board_file.rs` ("no row is still ahead"), and `store.rs`'s v12 test (history now; the row's
    status is held by "has_heroes is live only from its writer's version").
- **Map-state phase 5, R1 (readers A & B, store v15):** appends rows 16–26 (Group A: sight/unseen,
  cc, movement, lane edges, skulls) and rows 27–39 (Group B: camps, powerups, obj_health, rift,
  urn, rejuv) as `Ahead` (40 rows total; `written_rows() == 16`, `boardfile::READS == 4`). Store
  step 14 → 15 is `Step::Additive` with no SQL, so the floor stays **12**.
  - **Rollback target from v15 (R1):** v14 (prod), v13 (`8efbfac`), and v12 (`18b41c6`), nothing
    older. Because every new row is `Ahead`, `Admit::DEPLOYED` refuses rows 16–39 in transactions
    and board files, and the client writes nothing new (`WRITTEN = 16`), so v14 opens the v15
    database untouched.
  - **Deploy note:** adding rows changes the schema sources, so the build id changes and open v14
    tabs close as `Outdated` and reload. Back up SQLite first (`pre-v15`, below). After R1 is live,
    run `just rows-lock` on the deployed commit (locks 40 rows: adds rows 16–39), commit
    `crates/schema/rows.lock`, and set `reader` in `justfile` to the deployed R1 commit before
    landing R2 (v16).
- **Map-state phase 5, R2 (writer A, store v16):** flips Group A rows **16–26** (`has_sight`,
  `unseen`, `has_cc`, `cc`, `has_movement`, `height`, `zipline`, `has_lanes`, `edges`,
  `has_skulls`, `skulls`) from `Ahead` to `Live`, leaving Group B rows **27–39** `Ahead`
  (`written_rows() == 27`, `boardfile::READS == 5`). Store step 15 → 16 is
  `Step::NeedsReader { reader: 15 }` with no SQL, moving the floor to **15**.
  - **Rollback target from v16 (R2):** **R1 (v15) only**, nothing older. v14 and earlier refuse to
    start (floor 15). R1 opens the v16 database cleanly and preserves/serves all Group A records
    without loss (R1 already ships both schema/client readers A and B); R1's older web client does
    not show Q3 scene health arcs or TD-162 scene-only Vision/layer controls until R2 is
    re-deployed.
  - **On rollback to R1 (v15):**
    - Board files exported by R2 carry the compatible `(version, rows)` pair for their records:
      v2 exports `rows == 15` (imports on v11+), v3 exports `rows == 15` (imports on v13+),
      v4 (`has_heroes`) exports `rows == 16` (imports on v14+), and Group A exports **version 5**
      (`rows == 27`, imports on R2+, says "Newer file" on R1 `READS == 4`).
    - Copies (`Duplicate` / `New scene`) made on R1 of R2 scenes drop Group A keys (`index >= 16`)
      and lower `SceneState.more.rows` to `16`. Because R2 leaves `visible: true` on saved heroes,
      copied heroes do **not** become faded for all viewers (manual `visible: false` marks from
      pre-R2 scenes stay intact).
    - Editing sight ("Mark not seen" / "Mark in vision") on an R2 scene with `has_sight` while
      rolled back to R1 is refused (`WrongField`, since `unseen` is `Ahead` on R1).
    - **R3 → R2 forward-compat copy rule:** `addSceneOps` already materializes `ObjectiveState`s
      for any dropped Group B baseline (`camps`, `powerups`, `rifts`, `urn`, `obj_health` Patron
      stage 2) when copying an R3 scene on R2, so R2 is ready as the rollback target for R3.
  - **Deploy note:** flipping rows 16–26 changes the schema sources, so the build id changes and
    every open R1 tab closes as `Outdated` and reloads. Back up SQLite first (`pre-v16`, below).
    After R2 is live, verify `just rows-lock` is unchanged (still 40 rows — statuses aren't in the
    lock) and set `reader` in `justfile` to the deployed R2 commit before landing R3 (v17).
  - **Intentional pin updates in R2:** `web/test/pins/save-as-scene.json` (waves gained `edges`,
    `SceneState` moved `rows: 16 → 27` and gained `has_lanes`/`has_skulls`/`skulls`),
    `web/test/map-state-pins.test.ts`, `web/test/map-state-save.test.ts`,
    `web/test/scene-heroes.test.ts`, `web/test/scene-hero-pick.test.ts`,
    `web/test/scene-hero-undo.test.ts`, `web/test/from-scene.test.ts`,
    `web/test/map-state-phase5.test.ts`, and `web/e2e/scene-builds.spec.ts` (living scene tokens
    now draw `tok-health` arcs per Q3; exported R2 replay scene is board file version 5).
- **Map-state phase 5, R3 (writer B, store v17):** flips Group B rows **27–39** (`has_camps`,
  `camps`, `has_powerups`, `powerups`, `has_obj_health`, `obj_health`, `has_rifts`, `rift`,
  `has_urn`, `urn`, `urn_at`, `has_rejuv`, `rejuv`) from `Ahead` to `Live` (all 40 rows are now
  `Live`; `written_rows() == 40`, `boardfile::READS == 6`). Store step 16 → 17 is
  `Step::NeedsReader { reader: 16 }` with no SQL, moving the floor to **16**.
  - **Rollback target from v17 (R3):** **R2.1 (v16, `9d1f206`) only**, nothing older. R1 (v15) and
    earlier refuse to start (floor 16); unpatched R2 (`01e29a8`) lacks the R2.1 reader updates for
    announced pre-live rifts (`open === 0` slot 1) and sparse `obj_health` (`pct === -1`). R2.1
    opens the v17 database cleanly and preserves/renders all Group B records identically to R3.
  - **On rollback to R2.1 (v16):**
    - Board files exported by R3 carry the compatible `(version, rows)` pair for their records:
      v2/v3 export `rows == 15` (import on v11+/v13+), v4 (`has_heroes`) exports `rows == 16`
      (imports on v14+), v5 (Group A only) exports `rows == 27` (imports on R2+), and Group B
      exports **version 6** (`rows == 40`, imports on R3, says "Newer file" on R2.1 `READS == 5`).
    - Copies (`Duplicate` / `New scene`) made on R2.1 of R3 scenes drop Group B keys (`index >= 27`),
      lower `SceneState.more.rows` to `27`, and invoke R2.1's `materializeDroppedBaseline` rule to
      materialize non-default `ObjectiveState`s (cleared/unspawned camps/heals/crates/Mid-Boss,
      down powerups, active/announced rifts, open urn delivery points, Stage 2 Patrons) without duplicating
      existing overrides, so copied scenes never silently reset markers to default (only timers,
      active powerup buff identity, closed lane shops — which depend on `has_camps` even when the
      destroyed Guardian `ObjectiveState` survives — objective health %, rift capture %, urn
      position, and Rejuvenator are lost in the copy).
    - Resent pending edits naming Group B keys (`index >= 27`) are refused as `WrongField` on R2.1.
  - **Deploy note:** flipping rows 27–39 changes the schema sources, so the build id changes and
    every open R2 tab closes as `Outdated` and reloads. Back up SQLite first (`pre-v17`, below).
    After R3 is live, verify `just rows-lock` is unchanged (still 40 rows — statuses aren't in the
    lock) and set `reader` in `justfile` to the deployed R3 commit.
  - **Intentional pin updates in R3:** `web/test/pins/save-as-scene.json` (replay scenes omit
    baseline-covered `ObjectiveState`s for camps/Mid-Boss/rifts while keeping destroyed structural
    objectives and uncovered sites; `SceneState` moves `rows: 27 → 40` and gains Group B rows),
    `web/test/map-state-pins.test.ts`, `web/test/scene-heroes.test.ts`,
    `web/test/from-scene.test.ts`, `web/test/map-state-phase5.test.ts`,
    `web/test/scene-hero-undo.test.ts`, `web/test/scene-hero-pick.test.ts`,
    `web/test/replay-timeline.test.ts`, `web/e2e/scene-builds.spec.ts`, and
    `web/e2e/scene-phase5-r2.spec.ts` (exported replay scenes
    now hold `version: 6, rows: 40`; pre-`SceneState` DOM/marker pins are untouched).
- **Doorman doorways, R1 (Player + Scene Reader, store v18, `d1db21f`):** appends rows 40–41
  (`has_doors`, `doors`) as `Ahead` (42 rows total; `written_rows() == 40`,
  `boardfile::READS == 6`) and bumps `timeline::FORMAT` `10 → 11` (`desktop-v0.2.5`). Store step
  17 → 18 is `Step::Additive` with no SQL, keeping the floor at **16**.
  - **Rollback target from v18 (R1):** v17 (`c94cdac`) and v16 (`9d1f206`). Because rows 40–41 are
    `Ahead`, `Admit::DEPLOYED` refuses them in transactions and board files, and the client writes
    nothing new (`WRITTEN = 40`). After R1 went live (`d1db21f`), `crates/schema/rows.lock` was
    locked at 42 rows and `justfile` `reader` was set to `d1db21f`.
- **Doorman doorways, R2 (Scene Writer + manual Scene placement, store v19, `539bbcd`):** flips
  rows 40–41 (`has_doors`, `doors`) from `Ahead` to `Live` (all 42 rows live;
  `written_rows() == 42`, `boardfile::READS == 7`). Store step 18 → 19 is
  `Step::NeedsReader { reader: 18 }` with no SQL, moving the floor to **18**.
  - **Rollback target from v19 (R2):** **R1 (v18, `d1db21f`) only**, nothing older. v17 and earlier
    refuse to start (floor 18). Online SQLite backup verified before deploy at
    `/var/lib/mapcro/mapcro.sqlite.pre-v19` (`32M`, `0600`, `PRAGMA integrity_check: ok`).
  - **On rollback to R1 (v18, `d1db21f`):**
    - Verified live against the deployed R1 binary & web bundle on a v19 SQLite database: R1 boots
      cleanly, preserves `schema_version=19` / `compat_floor=18` untouched, and renders saved &
      manually-placed paired/unpaired doors and link arcs pixel-identically.
    - **Cosmetic D5 nuance on rollback:** R2 fades `!inSight` doors on scenes without `has_sight`
      (e.g., blank boards where a coach used `door-menu` → "Mark not seen", `shown.ts` Amendment
      #4), whereas R1 renders no-sight doors as seen (data, positions, links, and replay `has_sight`
      doors are unaffected).
    - Board files holding `has_doors` (including a Doorman-match Save at a 0-door timestamp, which
      writes `has_doors: true` with no `doors` payload) export **version 7** (`rows == 42`); R1
      (`READS == 6`) refuses them cleanly as `Newer` (`422 {"error":"newer"}`), while boards without
      doors still export v6 or lower and import on R1.
    - Pending client writes naming `has_doors`/`doors` are refused as `WrongField` on R1, and
      `Duplicate`/`New scene` on R1 drops rows `>= 40` and lowers `rows` to `40`.
  - **Deploy note:** flipping rows 40–41 changes the schema sources, so the build id changes and
    open R1 tabs close as `Outdated` and reload. After R2 is live, verify `just rows-lock` stays
    unchanged at 42 rows and set `reader` in `justfile` to the deployed R2 commit (`539bbcd`).
- **Session grant housekeeping (`GRANT_SWEEP`, store v20):** adds nullable
  `session_grants.unreferenced_since INTEGER` for daily 30-day cleanup of removed-tab and orphan
  grants (sessions spec §3.7, `TD-55`/`TD-62`). Store step 19 → 20 is `Step::Additive` (with an
  idempotent `pragma_table_info` guard), keeping `compat_floor` at **18**.
  - **Rollback target from v20:** v19 (`539bbcd`) and v18 (`d1db21f`). Older servers never read
    `unreferenced_since` and `INSERT INTO session_grants` leaves it `NULL`, so rolling back to v19
    or v18 opens the v20 database untouched. Back up SQLite (`pre-v20`) before deploying as usual.
- **`just reader-check`** (in `just test`) loads what this build's server stores on the reader
  release's own code. Its reader is `reader` in the justfile: **set it to the deployed commit
  at each deploy that changes what is stored**, with `just rows-lock`.
- **`just rows-lock` is the only way to write the lock.** The test rewrites it only when the
  recipe names the commit it checked (`MAPCRO_ROWS_LOCK_COMMIT`); the flag alone fails.
- **A looser validation rule is gated like a row.** `UNFIT_UNDO` (`map_state.rs`): the v9 build
  skips an undo whose list no longer fits when it replays a log, and still refuses it from a
  client. v10 makes it `Live` (admitted, logged, skipped), with the store step that sets the
  floor to 9.
  **Deploy note for v10:** every client must be on a build that skips such an entry, or its
  replica would call the board diverged. Clients of the v9 build (`1dcbd31`) do, and this
  deploy closes every older tab as `Outdated` (the build id hashes the schema sources, which
  the flip changes), so they reload. After the deploy, check that the served client's build
  id changed.

- **Typed fields are gated the same way.** Feedback #56, #59 and #60 added three things a log
  may hold that the v10 build can't load (prod is `3423072`; its schema, engine and store are
  `e878c30`'s, the commit `just reader-check` reads): a scene name over 24 characters (up to 48),
  a comment's side (`Callout::side`, `FieldValue::CalloutSide`) and a stroke's colour as a field
  (`FieldValue::StrokeColor`). Each has a status in `map_state.rs` (`LONG_SCENE_NAME`,
  `CALLOUT_SIDE`, `STROKE_COLOR`) that `Admit` asks, as it asks a row's.
  - **v11 is their reader**: all three `Ahead`. Its step adds no SQL and is additive (floor 9):
    it stores nothing new, so **the rollback targets from v11 are still the v10 build
    (prod, `3423072`) and the v9 build**. A test in `store.rs` holds the three `Ahead` while v11 is
    the newest version (until the writer, v12's test held them).
  - **Their writer is v13** (`SIDES_WRITER` in `store.rs`), after map-state D2's reader (v12,
    `3aa59af`): its step is `Step::NeedsReader { reader: 11 }`, no SQL, and makes the three
    `Live`. **From it the rollback targets are the v12 build (`18b41c6`, the last v12 deploy; `3aa59af` would drop sessions phase 4) and the v11 build
    (`ce1ec0c`), nothing older**: the floor is 11, because a writer's step names its reader
    rather than "the version before" (steps 8 and 9 are readers 8 and 9). The v10 server
    refuses to start on it. `just reader-check` (reader `3aa59af`, which has v11's reader
    code) loads every board and log this build stores, each of the three included.
  - The bytes that writer stores are the ones pinned by the reader
    (`crates/schema/tests/golden/sides-colours-*`): the v11 reader reads exactly those.
  - **Board files**: a file holding a scene name over 24 characters or a comment's side says
    version 3 (`boardfile.rs`, `holds_typed_field`); the v11 and v12 builds read up to version
    2 and say "Newer file". Any other file is still version 2. (A stroke's colour is a field
    write; a file holds a stroke with its colour, which every build reads.)
  - **Deploy note for the writer:** the flip changes the schema sources, so the build id
    changes and every open tab of the older client closes as `Outdated` and reloads. An older
    client would read the three (its replica is the reader) but draws a comment above whatever
    its side, and its scene name inputs stop at 24.

**Rolling back after a schema bump.** `meta` holds two numbers: `schema_version` and
`compat_floor`, the oldest server schema version that can still use the database. An additive
migration (one that only adds tables or columns older servers never read) keeps the floor; any
other raises it to the new version. A server whose own version is older than the database's
opens it if its version is at least the floor, logs a warning ("database schema is newer than
this server"), and leaves it as it is. Otherwise it refuses to start (`database schema N (opens
with servers from F), this server knows M`, exit 2), and systemd's restart limit stops it after
8 tries. A refused rollback needs the backup below.

- v6 (the metrics tables) is additive: its floor is 5, so a v5 server that knows about the floor
  opens a v6 database. Every step before v6 raised the floor.
- **The server deployed before v6 predates the floor and ignores it**: it refuses any newer
  database. So for the deploy that first reaches v6, the rollback is restoring the pre-deploy
  backup, which loses the boards and edits made since. Later rollbacks to a floor-aware server
  can use the floor.

**Before a deploy that bumps the schema** (`SCHEMA_VERSION` in `crates/server/src/store.rs`
changed), copy the database. `.backup` is safe while the server runs:

```sh
ssh deploy@100.96.92.104 'set -e; f=/var/lib/mapcro/mapcro.sqlite; sudo nix shell nixpkgs#sqlite -c sqlite3 $f ".backup $f.pre-vN"; sudo chown mapcro:mapcro $f.pre-vN'
```

Replace `N` with the new version. If `nix shell` isn't usable there, stop the service, copy the
file, and start it again: `sudo systemctl stop mapcro && sudo -u mapcro cp /var/lib/mapcro/mapcro.sqlite /var/lib/mapcro/mapcro.sqlite.pre-vN && sudo systemctl start mapcro`.

**Restoring it** (with the old binary deployed and the service stopped):
`sudo -u mapcro mv /var/lib/mapcro/mapcro.sqlite.pre-vN /var/lib/mapcro/mapcro.sqlite`, delete
`mapcro.sqlite-wal` and `mapcro.sqlite-shm` beside it, then `sudo systemctl reset-failed mapcro`
and start it. There is no off-box backup yet (spec §9, Backups).

## Asset packs

A pack is one `mapcro-extract --out <dir>` directory: `pack.json` and `blobs/`. Extract it on a
machine that has the game (`just extract <citadel dir> <out dir>`). The server indexes
`PACKS_DIR/*/pack.json` **once, at start**. Each pack's id is the SHA-256 of its `pack.json`, and
every blob is hash-checked before it is listed.

**Does a new pack need a restart? Yes.** A pack copied in while the server runs is not listed
until `systemctl restart mapcro`; the VM test asserts this. The restart is brief and touches only
mapcro: boards are durable in SQLite, and open clients reconnect. A pack that fails validation is
skipped with an error in the journal, so a bad copy never half-serves. Keep old packs: boards
record the pack they were made on (spec §12).

**Stat tables** (calculated hero stats, spec §6b): a pack carries the install's own patch's table
always, and older patches' only when extracted with boon-data: `just stat-data <dir outside the
repo>` (about 460 MB, hash-checked; re-runs fetch only new snapshots), then
`just extract <citadel dir> <out dir> --stat-data <dir>`. They're JSON blobs (about 2.3 MB for
28 patches), so like schema 4 they need a server that serves `application/json`. A replay whose
build the newest pack has no table for shows "—".

**Schema 4 packs need the server first.** A pack from schema 4 on carries the items, abilities and
modifiers names table as an `application/json` blob (spec §12). A server from before that change
serves only image types, so it skips the whole pack as invalid ("type \"application/json\" not
served" in the journal). Deploy the server, then place the pack.

`deploy` is in `wheel` with passwordless sudo, and `/var/lib/mapcro` is `mapcro`-owned 0700, so
the copy goes through `sudo`. The commands below run unchanged in bash or fish. Replace
`OUT_DIR` with the extractor's output directory, and `NAME` with a new directory name, such as
the pack's `client_version`. The `mv -T` refuses to overwrite an existing pack.

```sh
# 1. Stream the pack into a staging dir, hand it to mapcro, then move it into place in one step.
tar -C OUT_DIR -cf - . | ssh deploy@100.96.92.104 'set -e; d=/var/lib/mapcro/packs; sudo install -d -o mapcro -g mapcro -m 0700 $d/.incoming-NAME; sudo tar -C $d/.incoming-NAME --no-same-owner -xf -; sudo chown -R mapcro:mapcro $d/.incoming-NAME; sudo mv -T $d/.incoming-NAME $d/NAME'

# 2. Load it, and run the fleet's health gate.
ssh deploy@100.96.92.104 'sudo systemctl restart mapcro && sudo systemctl start --wait healthz-check.service'

# 3. Confirm it is listed, and that nothing was skipped.
curl -fsS https://mapcro.dmgdeadlock.com/api/packs
ssh deploy@100.96.92.104 'sudo journalctl -u mapcro -b --since -5min --no-pager | grep -i pack'
```

If step 1 fails, for example because `NAME` already exists, remove the staging dir before any
restart: `ssh deploy@100.96.92.104 'sudo rm -rf /var/lib/mapcro/packs/.incoming-NAME'`. The
server indexes every subdirectory that holds a `pack.json`, dot-named ones included.

`100.96.92.104` is `web`'s tailnet address (`targetHost` in infra's `registry.nix`); ssh to the
box is tailnet-only. `tar` is on the box (`gnutar` is in the system path).

## Watching production

`tools/prod-watch/watch.py` runs every 15 minutes on the dev box (`just watch-install`, a
transient user timer; re-run it after a reboot). It checks:
- `/healthz`, whose body must start with `ok`, since any unknown path answers 200 with the app
- `just stats summary`, `failures` and `limits` for the last 20 minutes

It alerts the lead agent through Paseo when one of these opens:
- server errors
- failures on our side (users' own replay problems, such as not a replay, an old map or a
  Brawl match, don't count)
- an OOM kill
- deadlock-api backoff over 30 minutes
- any limit at 85% of its cap
- the stats host unreachable

It alerts once when a problem opens, again at most every 6 hours while it stays open, and once
when it clears. A site-down alert also goes to the concierge.

The lead's Paseo agent id is read from `~/.config/mapcro-watch/lead`; update it when a new lead
session takes over. Open alerts are kept in `~/.local/state/mapcro-watch.json`. To check by hand,
run `python3 -I tools/prod-watch/watch.py --dry-run` inside `nix develop`.

## Looking up a match from feedback

A feedback issue names the match its sender had open ("Match 134623152 at 28:55 (full replay)"),
not the board. An upload is cached under its board's scope, so the match id alone doesn't find
it through the app. To see what they saw:

1. `just stats timelines 134623152` lists every cached timeline of the match on production:
   source (`cdn` fetched from Valve, `upload`, `client` parsed on the user's machine), scope and
   board id, format, current or stale, and the worker's check. Rows with the same `#n` are one
   file (a clone's carried upload). "open on" says what each board with the match sees: its own
   upload first, else the `cdn` one, else the metadata. Nothing in the output comes from inside a
   timeline. Add `--json` for the data, or `just stats local timelines <id>` for the dev cache.
2. `just pull-timeline 134623152 <cdn | scope | board id>` copies that one (the `cdn` one by
   default) over the deploy SSH, read-only as the mapcro user, to
   `~/.local/share/mapcro-lead/timelines/<id>-<scope>.json` (0600). It's never printed:
   timelines hold in-game names, so don't cat it, paste it or commit it.
3. To see it in Player, add `--dev`: the file also goes to the dev cache as `<id>-cdn.json`
   (`~/.local/share/mapcro/data/replays/`, or `MAPCRO_DATA_DIR`), moving a local one aside to
   `mapcro-lead/timelines/displaced/`, and the local lookup shows it with its check. The dev server
   serves cached timelines only with `REPLAY_DIR` set (no worker is needed to serve one), so start
   it as `REPLAY_DIR=$HOME/.local/share/mapcro/replays/qa just dev`, then open the match on any
   local board (Open match by id). The server reads the file on each open, so no restart is
   needed; it checks nothing on read. A pull from a server on an older format than the local tree
   reads as stale, and an editor's open then tries a re-fetch (only when the match's metadata is
   cached locally); a local board's own upload of the match is served before it.
