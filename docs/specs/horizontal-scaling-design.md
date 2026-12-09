**Date:** 2026-12-09
**Status:** active. Step 0 measurements are complete (2026-12-09, §7.1); production VM size and
matching caps are staged for operator selection; steps 1–4 are `[provisional]` until their triggers
fire. Written at the operator's request ("can we start thinking through a compatible design?")
while traffic is far below needing it.
**Builds on:** architecture-design.md §3 (sync), §9 (persistence), §6a (replay worker and queue),
§13 (deploy shape), cited below as "arch §n"; sessions.md §3; the infra repo's storage growth
plan (`docs/reports/2026-12-08-storage-growth-plan.md`), whose step b is step 1 here.

# Running mapcro on more than one machine

## 1. The answer in short

mapcro is one Fly machine because three kinds of state sit on its one volume. Each kind scales a
different way, so the design is three answers, not one:

| State | Today | Scales by | Fly autoscales it? |
|---|---|---|---|
| **Bytes**: packs, timelines, match summaries | files on the volume | moving to Tigris, with a disk cache on each machine | nothing to scale: any machine can serve them |
| **Parsing**: the replay worker | a sandboxed process on the same machine, fed by a directory | a pool of stateless parser machines | yes: the proxy starts and stops them, 0 to N |
| **Rooms and their database** | in memory and in one SQLite file | first a bigger machine; then **cells**: several copies of today's machine, each owning its own boards | each cell sleeps and wakes on its own; the number of cells is ours to set |

A **cell** is one machine with its own volume, SQLite file and Litestream replica: exactly what
runs today. A board belongs to one cell for life, and its id says which.

Fly's autoscaling only ever adds or removes machines that are interchangeable. Bytes and parsing
can be made interchangeable. Rooms can't without replacing SQLite with a shared database, which
costs an always-on server and a rewrite of the most tested code we have. Load is unlikely to
force that choice. By the costs measured so far (256 small rooms in 87 MB, about 40 µs of CPU a
transaction, a 7-day peak of 11 connections and 329 MB), one machine should hold hundreds of
times today's peak; step 0 (§7) measures it. The likelier reasons for a second room machine are
**latency** (people far from `sjc`) and wanting a fault to take down only part of the service.
Cells answer both and keep scale-to-zero.

**Not chosen:** LiteFS, Managed Postgres (for now), fly-autoscaler (for now), a pub/sub fan-out
between machines. §4 and §6 say why.

## 2. What pins mapcro to one machine today

Checked in the code on 2026-12-09 (`crates/server`, infra `fly/apps.nix`):

- **The order of edits is the truth, and one task owns it.** Each open board is one tokio task
  holding the board's `Authority` (`room.rs`). It validates, numbers and commits each transaction
  to SQLite before anyone hears of it (arch §9, "durable before ack"). This is not a CRDT (arch §3): two
  machines can't both number a board's edits.
- **One SQLite file** (`mapcro.sqlite`, WAL, one writer connection). A Fly volume attaches to one
  machine on one host, and Litestream allows one writer per replica path.
- **Rooms call each other in memory** in seven places, all through `Rooms`: `tab_live` (a
  session's grant check, `auth.rs`), `revoke_in`, `revoke_everywhere`, `live_tab_grants`,
  `snapshot`, `doc_bytes`, `close_deleted`.
- **Files beside the database:** `packs/`, `replays/` (timelines; a clone's carried upload is a
  hard link), `matches/`, and `attached/<board hash>.json`, each board's match list.
- **The replay queue is a directory** two processes share (`/data/mapcro-replay`), and the
  worker's sandbox has no network.
- **Limits live in process memory:** sockets per address, creation and feedback windows, the
  replay line.
- **The socket names its board only after the upgrade.** The client opens `/ws` and sends the
  board id in its first frame, so nothing in front of the server can route by board.
- **The caps were the old box's (measured in step 0, §7.1).** `MAX_OPEN_ROOMS` (256),
  `ROOM_MEMORY_BYTES` (128 MiB), `MAX_SOCKETS_PER_IP` (32, now env-configurable) and Fly proxy
  concurrency (500/1000) were sized for the old 256 MB systemd unit. Step 0 measured `shared-cpu-4x`,
  `performance-1x`, and `performance-2x` (all 4 GB) on a throwaway Fly app and found that
  `shared-cpu-4x`'s `0.25 vCPU` sustained baseline keeps realistic sustained load near today's
  256-room / 1,000-socket limits; raising caps safely pairs with the VM size the operator picks
  (§7.1).

What already helps: every acknowledged edit is on disk, so a room unloads, a machine suspends or
a process dies without flushing anything; clients reconnect and catch up or rebase (arch §5); a client
from another build is refused, so the wire protocol can change in any deploy.

## 3. Rooms: one owner each

**Every client of a board is routed to the one machine that owns it.** Presence, follow, undo and
the order of edits all happen inside one room task, as now, so none of them changes:

- **Presence** stays in the room's memory and never crosses machines.
- **Follow** is the follower's client reading the presenter's presence in the same room. Across
  tabs it uses the session room and the board room over two sockets, matched by `seat`
  (sessions.md §6.1); those rooms may be on different cells and the client doesn't care.
- **Undo and redo** are ordinary transactions (`set_if`, `restore`) that the owning room orders
  against everyone else's. There is no cross-machine conflict because there is one order.

**Rejected: a pub/sub fan-out between machines.** It would let any machine hold a board's
sockets, but one machine must still number the edits, so it adds a hop and a broker without
removing the single owner. Fly's proxy already carries a socket from the nearest edge to the
owning machine.

### 3.1 Cells

- **Ownership is a function of the id, with no lease and no lookup.** New board and session ids
  carry a cell tag; today's 22-character ids are cell 0, for ever. A cell refuses to open an id
  that isn't its own. Two machines can never both own a board, and no clock or lock is involved.
- **Routing.** A request that reaches the wrong machine is answered with Fly's `fly-replay`
  header naming the owning cell, and the proxy delivers it there. For that the socket must say
  where it's going before the upgrade: the client adds the cell to the URL (`/ws?cell=…`), and
  the server still checks the board in the first frame. Bodies over 1 MB can't be replayed, so
  uploads and board imports first make a small request that is routed, then send the body pinned
  to the machine that answered (`fly-force-instance-id`).
- **New boards** are created in the cell the operator's config names (later: the cell nearest
  the creator). A clone is created in its source's cell.
- **Each cell scales to zero by itself.** A cell nobody is using is suspended and costs its disk.
- **A cell is today's code.** Room, store, compaction, catch-up, Litestream and the failpoint
  tests are untouched. The new code is the routing and the session calls below.

### 3.2 When the owner sleeps, dies or moves

| Event | What happens | New? |
|---|---|---|
| Suspended (nobody connected) | The next request wakes it in about 0.6 s with its rooms still in memory. If Fly cold-starts it instead, rooms load from SQLite | no |
| Process crash or deploy | The supervisor restarts it. Clients reconnect with backoff, say `hello` from their last seq, and catch up or are rebased | no |
| Host or volume lost | That cell's boards are down until its volume is restored from Litestream on a new machine. Up to about a second of acknowledged edits can be lost. Other cells are unaffected | the blast radius is new; the exposure is today's |
| Moving a board to another cell | Not part of normal running. It would be an offline copy of the board's rows plus a forwarding row | later, if ever |

A cell is not highly available. If "no acknowledged edit lost and no minutes of downtime on a
host failure" becomes a requirement, that is the shared-database design in §8, not cells.

### 3.3 Sessions across cells

A session and the boards on its tabs may be in different cells. Only the session's server-side
checks cross; the session's own document, its presence and its follow don't.

- **The grant rows move to the board's cell**, beside the grant's `links` row, so adding a grant
  stays one transaction.
- **Three calls cross cells**, on the private network only, each safe to repeat:
  1. *Add or withdraw a grant*: the session's cell checks the session link, then asks the
     board's cell to write or revoke the grant.
  2. *Check a session credential* (`auth::resolve` steps 1 and 4): the board's cell asks the
     session's cell whether the link is live and the tab exists.
  3. *A session link was revoked*: the session's cell tells every awake cell to close
     connections that came through it.
- **Revocation stays durable first.** The revoke is committed before anyone is told, so a cell
  that was asleep or missed the call refuses the next open anyway. The gap is a connection that
  stays open on a cell that missed call 3; the board's cell closes it at its next check of the
  session credential, which must be periodic for that reason.

The rest of `Rooms`' cross-room calls (`snapshot`, `doc_bytes`, `close_deleted`) stay inside one
cell.

### 3.4 What becomes per cell

Sockets per address, creation and feedback windows, `MAX_BOARDS`, the metrics tables and `just
stats` all become per cell. The limits get looser by the number of cells, which is acceptable;
`just stats` must add cells up. Budgets that belong to an outside service (deadlock-api, GitHub)
must stay whole: those routes are served by cell 0 alone.

## 4. The database

| Option | Verdict |
|---|---|
| **SQLite per cell, Litestream per cell** | **Chosen.** No migration, no new cost, the same durability and tests. Sharding is by board, which is how every table is already keyed. Its limits are §3.2's |
| LiteFS (one primary, read replicas) | **No.** Fly's docs: outside their support, replication is asynchronous, and "Don't use LiteFS with autostop/autostart" (a stale machine can take the lease and roll the database back). It also wouldn't help: every edit is a write, so every room would still need the primary |
| Fly Managed Postgres | **Not now.** It removes the single owner's disk, so room machines could come and go (§8). But Basic is $38 a month, never pauses, and needs `store.rs` rewritten. The $4 Developer plan pauses, takes 15 to 25 s to wake and keeps 1 day of backups |
| libSQL / Turso | **No.** A second vendor and a network hop on every commit, to solve a problem cells solve without either |
| One SQLite file per board, in Tigris | **Not now.** The most elastic shape and the most new code: a storage engine of our own under "durable before ack". §8 keeps it as a later option |

## 5. Bytes and parsing

### 5.1 Blobs to Tigris (the growth plan's step b)

- **One interface, two stores:** a directory (development, tests, today) and a Tigris bucket with
  a size-capped disk cache on the machine.
- **Content-addressed.** Pack manifests already name each file's sha256, so pack files are stored
  once by hash: 243 MB becomes about 43 MB. Timelines and match summaries are stored zstd (about
  3×). A clone's carried upload becomes a second reference to the same hash, not a hard link.
- **Served through the app,** so the CSP and same-origin headers don't change, with the
  `immutable` cache headers packs already have. A machine that wakes with a warm cache makes no
  Tigris call.
- **Each board's match list** (`attached/`) moves into the database: it is board state, and it
  must travel with the board.
- **Deploying a pack** becomes an upload to the bucket, not a copy onto the volume.
- **The bucket needs its own protection.** Old packs can't be extracted again and Valve drops
  replays after about three weeks, and restic no longer sees these files. Turn on object
  versioning or snapshots before the volume's copies are deleted.

Useful on one machine: the volume holds only the database, a lost machine is rebuilt from
Litestream plus the bucket, and packs deploy without touching the machine.

### 5.2 The parser pool

- **The server keeps the queue.** Fairness, budgets, reservations and the checks on every result
  stay in `replay_queue.rs` and `replays/`. Only the hand-off changes: instead of writing a demo
  into a shared directory, the server sends it to a parser machine over Fly's private proxy
  (Flycast) and gets the timeline or a reason code back.
- **A parser machine** has no volume, no database, no secrets and no public address. A small
  receiver takes the job and runs today's worker in today's sandbox (no network, own uid,
  rlimits), so the directory contract survives inside the machine, and a virtual machine
  boundary is added around it.
- **Fly's proxy scales it.** Each parser machine accepts 2 jobs (`REPLAY_WORKERS`); when every
  running one is full the proxy starts another from a pre-created pool, and stops idle ones, down
  to zero. This is the proxy-driven pool, used as designed.
- **Fetches from Valve's CDN can move too,** so a 330 MB demo never touches the board server:
  the server passes the numbers the URL is built from, as it validates them today.
- **To settle in a spike:** the proxy's idle timeout against a 300 s parse, and streaming a
  500 MB upload through the server without touching its disk.

Useful on one machine: untrusted parsing leaves the machine that holds the database and the
feedback token, and the board server no longer needs the 4 GB that was bought for two parses. At
1 to 2 GB it is back inside the size Fly recommends for suspend.

It is less urgent than it looks: the desktop app and the browser's own parser already send
timelines, not demos, and those take no parse.

## 6. How Fly scales each part

- **The proxy pool** (autostop and autostart on each machine's soft limit) is the only mechanism
  used. It starts and stops machines that already exist; it never creates one.
  - *Parsers:* a pool of 0 to N, `soft_limit` = `hard_limit` = 2 requests.
  - *Each cell:* a pool of one, so "scaling" is asleep or awake. Its hard limit is a refusal
    backstop, set from the measured ceiling (§7), not the 1000 set today.
- **fly-autoscaler: not now.** It is its own app on one always-running machine, reconciling every
  15 s from a Prometheus query, and in create-and-destroy mode it never scales to zero. Sending
  jobs through the proxy lets the proxy see the load directly, so nothing needs it yet. It would
  come back if parsers had to be created by queue depth beyond a fixed pool.
- **A stateless front pool** (same binary, no cell, serving the client, packs and timelines and
  replaying the rest) becomes possible after step 1. Nothing asks for it: static bytes are
  cached for a year in the browser.

## 7. Steps, each with its trigger

| # | Step | Trigger | Helps on one machine? |
|---|---|---|---|
| 0 | **Measured (2026-12-09, §7.1).** Built `tools/load-bench/bench.mjs`, made `MAX_SOCKETS_PER_IP` env-configurable (default 32), and measured `shared-cpu-4x`, `performance-1x`, and `performance-2x` (all 4 GB) on a throwaway Fly app. Caps deploy to prod together with the VM size the operator picks (§7.1) | done (measurements); caps staged on VM choice | yes: replaces guessed 256 MB caps with measured ceilings |
| — | **A bigger machine** (`fly scale vm`, `shared-cpu-4x` → `performance-1x` → `performance-2x`) | `fly_app_concurrency` past half the chosen size's sustained ceiling for 15 m (§7.1: `500` on `shared-cpu-4x`, `1,024` on `performance-1x`, `1,536` on `performance-2x` → Step 3 Cells, since >2 vCPU won't help `mapcro`'s 1-core commit path); or `rate(fly_instance_cpu_throttle[5m]) > 0` for 5 m; or VM memory used `>= 75%` for 10 m (§7.1) | yes (up to `performance-2x`) |
| 1 | **Blobs to Tigris** (§5.1) | blobs past ~2 GB (the growth plan's trigger), or before any second machine, whichever is first | yes |
| 2 | **Parser pool** (§5.2) | replay wait p95 over 2 min for a week; or commit latency rising while parses run; or wanting the board server back at ≤ 2 GB | yes |
| 3 | **Cells** (§3): the cell tag in new ids, `fly-replay` routing, the three session calls, per-cell backups and stats | regular users whose round trip to `sjc` is over ~150 ms; or one machine past half its ceiling at the largest size we'd pay for | no: this is the first step that needs a second machine |
| 4 | **Room machines that come and go** (§8) | a requirement that a host failure loses nothing and costs seconds, not minutes; or more cells than we want to place by hand | no |

Steps 1 and 2 are independent of each other. Step 3 needs step 1 (a cell must not need another
cell's files). Each step is one release.

List prices for scale (Fly is comped; this is stewardship): today's `shared-cpu-4x` / 4 GB is about
$27 a month awake all month (~$0.037/awake hr), `performance-1x` / 4 GB is ~$0.063/awake hr, and
`performance-2x` / 4 GB is ~$0.092/awake hr; a suspended machine costs only its disk at $0.15 per
GB. A 16-core, 32 GB machine is about $528 a month. A second cell adds a volume and nothing else
while asleep.

### 7.1 Step 0 measurements, caps by VM size, and triggers (2026-12-09)

Measured on a throwaway Fly app (`mapcro-lt-49c5a5`, destroyed after testing; 4 GB RAM, no swap,
`sjc`, Caddy front proxy `:8080` → `mapcro-server` `127.0.0.1:8095`, empty 3 GB volume,
`MALLOC_ARENA_MAX=2`) driven from `fly-dispatch` Sprites using `tools/load-bench/bench.mjs` (never
against production). Each room ran 2 editors + 2 followers (4 WebSockets/room), 3 scenes + 8 strokes
initial board weight, steady edits (1 per 3 s per editor ≈ 0.67 edits/s/room), presence + follow
mode (2 Hz presenter, 1 Hz co-editor, 0.5 Hz followers), scene switches every 15 s, and periodic
synthetic format-11 replay timeline fetches (200 gzipped and 304 conditional) on 10 boards. Baseline
Sprite → `sjc` network RTT was ~70 ms on the `shared-cpu-4x` Sprite and ~82 ms on the
`performance-*` Sprite. Linux `mem_total` inside the 4 GB VM was 3,919 MB.

#### Sweep A: `shared-cpu-4x` / 4 GB uncapped ramp (5,000 rooms / 3 GiB / proxy 5,000–10,000)

| Rooms | Sockets (`proxy_conns`) | Edits/s | Edit RTT p50 / p95 | Server commit p95 | `mapcro` RSS | VM RAM used | `mapcro` CPU | VM CPU (`cpu_busy_vcpu`) | `cpu_balance` | Throttle/s | Errors |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 0 (idle) | 0 | 0 | — | — | 10.4 MB | 259 MB (7%) | 0.001c | 0.01c | 21,194 | 0 | — |
| 32 | 128 | 21.5 | 71 / 94 ms | 1.8 ms | 36.7 MB | 306 MB (8%) | 0.063c | 0.128 | 21,675 (↑) | 0 | 0% |
| 64 | 256 | 42.7 | 71 / 93 ms | 1.9 ms | 57.0 MB | 349 MB (9%) | 0.107c | 0.240 | 21,726 (flat) | 0 | 0% |
| 128 | 512 | 85.3 | 73 / 92 ms | 1.9 ms | 98.0 MB | 440 MB (11%) | 0.186c | 0.398 | 21,313 (↓) | 0 | 0% |
| 256 | 1,024 | 170.2 | 74 / 90 ms | 2.9 ms | 180.3 MB | 600 MB (15%) | 0.344c | 0.681 | 19,725 (↓) | 0 | 0% |
| 384 | 1,536 | 254.7 | 75 / 94 ms | 3.8 ms | 265.8 MB | 750 MB (19%) | 0.470c | 0.894 | 16,856 (↓) | 0 | 0% |
| 512 | 2,048 | 338.3 | 79 / 102 ms | 5.2 ms | 352.6 MB | 912 MB (23%) | 0.623c | 1.153 | 13,543 (↓) | 0 | 0% |
| **768** | **3,072** | **520.5** | **86 / 172 ms** | **16.1 ms** | **527.8 MB** | **1,227 MB (31%)** | **0.903c** | **1.667** | **6,180 (↓)** | **0** | **0%** |
| 1,024 | 3,573 / 4,096 | 396.5 (27% ack) | 221 / 53,476 ms | 14,115 ms | 789.5 MB | 1,722 MB (44%) | 0.283c | 1.86 → 0.37 | 2 (empty) | 348/s | 12.8% (523 drops) |

**Pass 2 cap-enforcement check (`shared-cpu-4x`, `MAX_OPEN_ROOMS=512`, `ROOM_MEMORY_BYTES=1 GiB`,
proxy `1500/2200`):** 64 → 512 rooms (256 → 2,048 sockets) ran with 0% errors, 100% acks, 341
edits/s, commit p95 4.3 ms, edit RTT p95 106.3 ms, `mapcro` RSS 349 MB, VM RAM 910 MB (23%), VM CPU
1.08 vCPU, and zero throttling while burst credit lasted. Pushing to 560 rooms refused the 48 excess
rooms cleanly as `closed:busy` with 0 dropped live connections and 100% edit acks on all 512 live
rooms (edit RTT p95 119.3 ms, VM RAM 921 MB). However, `shared-cpu-4x`'s `0.25 vCPU` sustained
baseline drained `cpu_balance` at ~4,000/min at 512 active rooms (~1.05 vCPU). The freshly
redeployed throwaway started at ~20,000 balance (~5 min of burst); **prod idles at the maximum
200,000 balance**, which buys **~50 minutes** at 512 continuously active rooms before throttling
collapses commit latency to seconds (as in Sweep A).

#### Pass 3 (`performance-1x` / 4 GB, 1 dedicated vCPU) & Pass 4 (`performance-2x` / 4 GB, 2 dedicated vCPUs)

Dedicated CPUs have no burst depletion (`cpu_baseline = 1` or `2`, `cpu_balance` rising, zero
throttling throughout):

| VM size | Rooms | Sockets | Hold | Edits/s | Edit RTT p50 / p95 | Server commit p95 | `mapcro` RSS | VM RAM used | `mapcro` CPU | VM CPU (`cpu_busy_vcpu`) | Errors |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `performance-1x` | 256 | 1,024 | 1 min | 168.8 | 82 / 101 ms | 7.5 ms | 178.6 MB | 590 MB (15%) | 0.28c | 0.48–0.50 (49%) | 0% |
| `performance-1x` | 384 | 1,536 | 1 min | 255.3 | 86 / 112 ms | 8.2 ms | 261.3 MB | 748 MB (19%) | 0.39c | 0.66–0.67 (66%) | 0% |
| **`performance-1x`** | **512** | **2,048** | **10 min soak** | **339** | **94–105 / 134–215 ms** | **9.7–37.2 ms** | **361→419 MB (flat)** | **918→955 MB (24%)** | **0.44–0.50c** | **0.79–0.85 (82%)** | **0%** |
| `performance-2x` | 512 | 2,048 | 1 min | 339.0 | 86 / 155 ms | 13.5 ms | 343.8 MB | 909 MB (23%) | 0.58c | 0.97–1.02 (50%) | 0% |
| **`performance-2x`** | **768** | **3,072** | **2 min** | **507.0** | **91–92 / 199–235 ms** | **20.0–20.9 ms** | **525→545 MB** | **1,200→1,249 MB (32%)** | **0.77c** | **1.20–1.36 (64%)** | **0%** |
| `performance-2x` | 1,024 | 4,096 | 3 min | 679 | 111–114 / 280–312 ms | 73.2–94.1 ms | 734→802 MB | 1,541→1,622 MB (41%) | 0.94–1.00c | 1.57–1.69 (81%) | 0% |

#### Measured per-unit costs

- **Per active room (4 peers, 3 scenes + 8 strokes, 0.67 edits/s + 4 pres/s):**
  - Memory: **`~683 KiB`** `mapcro-server` RSS (`~0.67 MB`), **`~1.25 MB`** whole-VM RAM (adding
    `~0.58 MB` in Caddy front proxy + kernel TCP/socket buffers). Note: glibc retains freed heap
    arenas after idle room unload until process restart (reusing them for later rooms without
    growing RSS).
  - CPU: **`~1.17 mCPU`** in `mapcro-server` / **`~2.14 mCPU`** whole-VM on `shared-cpu-4x`; on
    dedicated `performance-1x`/`2x` cores, **`~0.95 mCPU`** `mapcro-server` / **`~1.60–1.90 mCPU`**
    whole-VM (Machine `cpu_busy_vcpu` is the source of truth for sizing, not the sum of per-process
    figures). In-Machine Caddy + kernel accounts for ~40–45% of total VM CPU and RAM per room;
    trimming Caddy's WebSocket overhead (skipping `encode` on `/ws`, or letting `mapcro` read
    `Fly-Client-IP` directly) is a separate infra follow-up that could lift every size's ceiling.
- **Per additional socket (Sweep B: 64 active rooms, constant 32 edits/s, varying 1 → 8 → 16
  peers/room = 64 → 512 → 1,024 sockets):**
  - Memory: **`~112–152 KiB`** whole-VM RAM per socket (consistent with `~145 KiB/socket` in
    Sweep A).
  - CPU: **`~0.33–0.49 mCPU`** `mapcro-server` (`~0.65–0.80 mCPU` whole-VM on `shared-cpu-4x`),
    growing slightly super-linearly with peers/room due to O(N²) intra-room presence fan-out
    (`~0.53 mCPU/socket` whole-VM at 4 peers/room).
- **Bottleneck order & single-machine wall:** CPU (and `shared-cpu-4x`'s `0.25 vCPU` baseline) hits
  long before memory on a 4 GB VM (even 1,024 rooms used only 41% of 4 GB). On `performance-2x` at
  1,024 rooms / 4,096 sockets (~680 edits/s), the Machine still had ~20% CPU spare (1.62 of 2.0
  vCPU), but **`mapcro` itself pinned ~0.94–1.00 core and SQLite `commit95` jumped 4× from 20 ms →
  73–94 ms**. That ~1-core commit loop sets the single-machine clean ceiling at **~768 rooms /
  ~3,072 sockets** on `performance-2x`; **going wider than `performance-2x` (e.g. `performance-4x`)
  will not help** until that path parallelises — beyond `performance-2x`, the next step is **Step 3
  (Cells)**.

#### Comparison by VM size: sustained ceilings, ~70% caps, cost, and Fly alert triggers

Fly Prometheus does not export `mapcro_rooms_open`, and polling `/healthz` or `mapcro-stats` wakes
a suspended machine. Use **`fly_app_concurrency{app="mapcro"}`** as the zero-wakeup proxy for room
load: it tracked `mapcro_connections_open` 1:1 to the integer across all sweeps, reads 0/absent when
suspended, and maps to active rooms as `≈ fly_app_concurrency / 4` at typical 4-peer coaching
occupancy (and is a strict upper bound at 1 peer/room).

Caps are sized to ~70% of each VM's sustained ceiling (keeping `ROOM_MEMORY_BYTES <= 1 GiB` on all
4 GB no-swap VMs so worst-case RSS ~1.3–1.4 GiB with `MALLOC_ARENA_MAX=2` always leaves ~2.6 GiB for
OS/Caddy/Litestream and two 1 GiB-capped replay workers, and `MAX_SOCKETS_PER_IP=64` so ~20–30
people in Sessions behind one NAT work cleanly):

| VM size (all 4 GB, suspend) | Cost / awake hr | Sustained ceiling (continuous 2ed+2fw) | Proposed caps (~70% of sustained) | Fly alert: **Getting busy** | Fly alert: **Time to scale** |
|---|---|---|---|---|---|
| **`shared-cpu-4x`** (today; `0.25 vCPU` baseline + 200k prod burst balance) | ~$0.037 | **~65–75 rooms / ~260–300 socks** continuous (`0.24 vCPU`, 9% RAM); **~180–260 rooms / ~720–1,040 socks** at 25–35% coaching duty cycle *(burst from full 200k prod balance holds 512 active rooms for ~50 min)* | Keep **`MAX_OPEN_ROOMS=256`**, raise **`ROOM_MEMORY_BYTES=512 MiB`**, **`MAX_SOCKETS_PER_IP=64`**, keep proxy **`500 / 1,000`** *(already at realistic sustained envelope; 512 rooms / 2,048 socks is burst-only)* | `fly_app_concurrency >= 350` (15 m); or `cpu_balance < 100000` (<50% of prod's 200k max, 5 m); or VM RAM `>= 60%` (15 m) | `fly_app_concurrency >= 500` (15 m); or `rate(fly_instance_cpu_throttle[5m]) > 0` (5 m); or VM RAM `>= 75%` (10 m); or `mem_pressure_some > 0` → scale to `performance-1x` |
| **`performance-1x`** (1 dedicated vCPU; **recommended step-up**) | ~$0.063 | **~512 rooms / ~2,048 socks** (10-min soak at 0.82 vCPU, 24% RAM, 0% err, 0 throttle; hard 1.0 vCPU wall ~600–625 rooms / ~2,500 socks) | **`MAX_OPEN_ROOMS=384`–`430`**, **`ROOM_MEMORY_BYTES=1 GiB`**, **`MAX_SOCKETS_PER_IP=64`**, proxy **`1,100 / 1,750`** *(384 rooms measured at 0.66 vCPU, RTT p95 112 ms, commit p95 8.2 ms; 1,750 socks = 70% of 2,500 CPU wall)* | `fly_app_concurrency >= 750` (15 m); or VM RAM `>= 60%` (15 m) | `fly_app_concurrency >= 1,024` (15 m, half sustained ≈ 256 rooms); or `rate(fly_instance_cpu_throttle[5m]) > 0` (5 m); or `cpu_busy_vcpu >= 0.75` (15 m); or VM RAM `>= 75%` (10 m); or `mem_pressure_some > 0` → scale to `performance-2x` |
| **`performance-2x`** (2 dedicated vCPUs; single-machine ceiling) | ~$0.092 | **~768 rooms / ~3,072 socks** clean (`mapcro` 0.77 core, VM 1.27/2.0 vCPU, 32% RAM, commit p95 20 ms); **1,024 rooms / 4,096 socks** hits `mapcro`'s 1-core commit loop (`commit95 73–94 ms`, VM still 81%) | **`MAX_OPEN_ROOMS=560`**, **`ROOM_MEMORY_BYTES=1 GiB`**, **`MAX_SOCKETS_PER_IP=64`**, proxy **`1,500 / 2,300`** *(~73% of 768-room / 3,072-socket clean ceiling)* | `fly_app_concurrency >= 1,100` (15 m); or VM RAM `>= 60%` (15 m) | `fly_app_concurrency >= 1,536` (15 m, half of 3,072 clean ceiling ≈ 384 rooms); or `rate(fly_instance_cpu_throttle[5m]) > 0` (5 m); or `cpu_busy_vcpu >= 1.50` (15 m); or VM RAM `>= 75%` (10 m); or `mem_pressure_some > 0` → **Step 3 (Cells)** *(wider VM won't help)* |

Exact Fly Prometheus expressions (all scoped to `app="mapcro"`):
- Connections proxy: `sum(fly_app_concurrency{app="mapcro"})`
- Memory % used: `1 - sum(fly_instance_memory_mem_available{app="mapcro"}) / sum(fly_instance_memory_mem_total{app="mapcro"})`
- CPU throttle rate: `sum(rate(fly_instance_cpu_throttle{app="mapcro"}[5m]))` (any `> 0` sustained 5 m fires)
- Shared-CPU burst credit (`shared-cpu-4x` only, prod max 200,000): `sum(fly_instance_cpu_balance{app="mapcro"})`
- Memory pressure: `sum(fly_instance_memory_pressure_some{app="mapcro"}) > 0`

Steps 1–3 triggers remain unchanged: **Step 1 (Tigris)** at >2 GB volume blobs or before any second
machine; **Step 2 (Parser pool)** at replay wait p95 > 2 min for a week, commit latency rising
during parses, or wanting ≤ 2 GB board server; **Step 3 (Cells)** at regular users > ~150 ms RTT to
`sjc` or sustained load past half the ceiling of the largest single VM we'd pay for.

## 8. Beyond cells

Two designs make room machines interchangeable, so Fly could add and remove them. Both keep one
owner per room and differ in where the board's log lives:

- **A shared Postgres with a lease per board.** Any machine may claim a room; the claim carries a
  number that every commit checks, so a machine that lost its claim can't write. Fly's proxy
  spreads new rooms, and a dead machine's rooms reopen elsewhere in seconds with nothing lost.
  Cost: an always-on database, `store.rs` on Postgres, and commits that cross a region if rooms
  ever run far from the database.
- **A board as an object in Tigris.** Each board's log is its own small file, claimed with a
  conditional write and uploaded before the acknowledgement. No database server and no volumes,
  and a board can live near its users. Cost: we would own a storage engine.

Cells don't block either. A cell's boards are already separate rows keyed by board, which is
what both designs need as input.

## 9. Rules to hold from now

These cost nothing today and keep every step above open:

1. **Rooms reach other rooms only through `Rooms`,** and a new cross-room call must work as a
   repeatable message whose effect is committed before it is sent.
2. **No new SQL that joins one board's rows to another's.** The existing joins (session grants,
   their sweep, delete cascades) are step 3's work list.
3. **No new files beside the database.** New bytes go behind the blob interface once step 1
   exists; board state goes in the board's rows.
4. **A limit held in memory is per machine.** If it guards an outside service's budget, say so
   where it is defined.
5. **Don't put a board id's meaning in its length.** `plausible_board_id` will accept a second
   shape.

## 10. Risks, and what to measure first

**Measure first** (step 0, and from the metrics we already keep):

- One machine's ceiling: rooms and sockets against commit latency and resident memory, on the
  Fly machine, with presence on. This number sets every trigger.
- Commit latency and CPU while two parses run, to know whether parsing disturbs rooms at all.
- Restore time for the whole database from Litestream (the restore drill): it is each cell's
  downtime after a host failure.

**Risks:**

- **Fly behaviour the docs don't state.** Whether `fly-replay` to a named, suspended machine
  wakes it; what an open socket sees when its machine suspends. Spike both before step 3.
- **Build skew.** A client from another build is refused. With one machine a deploy flips
  everything at once; with several, a tab can load from a new machine and reach an old cell.
  Deploys must take all cells together, and the client's reload guard (arch §10) must hold for
  the gap.
- **The session calls are a security boundary.** A missed revoke call must fail closed (§3.3).
  They need the state-change treatment: characterisation tests first, mutation testing, an
  adversarial review.
- **Suspend above 2 GB** is discouraged by Fly and works today by measurement (4 s to suspend).
  Step 2 removes the reason for 4 GB.
- **Building early.** Every step past 0 adds moving parts to a service that peaks at 11
  connections. The triggers are the guard: no step without its trigger.

## 11. Decisions for the operator

1. **The direction for rooms: cells, not a shared database.** Recommended. It keeps SQLite,
   Litestream, scale-to-zero and the tested room code, and it fits the likely reason for a second
   machine (distance). The price is that a cell is not highly available and the number of cells
   is set by us. Choosing Postgres instead means about $38 a month always on and a store rewrite,
   and buys failover with nothing lost.
2. **What to build now: step 0 only, and step 1 when the next storage work is scheduled.**
   Recommended. Step 0 is a measurement and three constants. Everything else waits for its
   trigger.
3. **Whether the parser pool should go ahead of its load trigger for isolation's sake.**
   Recommended: no. The sandbox was security-reviewed (2026-11-08) and rebuilt on Fly with the
   same properties, and the browser and desktop parsers are shrinking the server's share of
   parses. Revisit if server-side parsing grows again.

## Sources checked (2026-12-09)

Fly docs: dynamic request routing (`fly-replay` fields, the 1 MB limit, the upgrade rule),
autostop/autostart, suspend and resume, Flycast, autoscale by metric, load balancing, volumes,
LiteFS, Managed Postgres, pricing. Tigris: conditional requests and bucket locations (conditional
writes are strongly consistent everywhere only on single- and multi-region buckets). Litestream:
tips (one writer per replica path). Measurements: infra `fly/apps.nix` (2026-12-08 scale-up
note) and the storage growth plan.
