**Date:** 2026-12-09
**Status:** active. A path, not a build order: nothing here is built, and every section is
`[provisional]` until a step is taken. Written at the operator's request ("can we start thinking
through a compatible design?") while traffic is far below needing it.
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
- **The caps are the old box's.** `MAX_OPEN_ROOMS` (256) and `ROOM_MEMORY_BYTES` (128 MiB) were
  sized for a 256 MB systemd unit and aren't overridden on Fly's 4 GB machine. They bind long
  before the hardware does.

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
| 0 | **Measure one machine's ceiling and set the caps from it.** Soak with the existing Node peers until commit latency or memory gives; set `MAX_OPEN_ROOMS`, `ROOM_MEMORY_BYTES` and the proxy's hard limit for the Fly machine; record the number | now: it is small, and every later trigger is a fraction of this number | yes: today's real wall is a constant, 256 open rooms |
| — | **A bigger machine** (`fly scale vm`, one command) | sustained use past half the measured ceiling, or CPU throttling | yes |
| 1 | **Blobs to Tigris** (§5.1) | blobs past ~2 GB (the growth plan's trigger), or before any second machine, whichever is first | yes |
| 2 | **Parser pool** (§5.2) | replay wait p95 over 2 min for a week; or commit latency rising while parses run; or wanting the board server back at ≤ 2 GB | yes |
| 3 | **Cells** (§3): the cell tag in new ids, `fly-replay` routing, the three session calls, per-cell backups and stats | regular users whose round trip to `sjc` is over ~150 ms; or one machine past half its ceiling at the largest size we'd pay for | no: this is the first step that needs a second machine |
| 4 | **Room machines that come and go** (§8) | a requirement that a host failure loses nothing and costs seconds, not minutes; or more cells than we want to place by hand | no |

Steps 1 and 2 are independent of each other. Step 3 needs step 1 (a cell must not need another
cell's files). Each step is one release.

List prices for scale (Fly is comped; this is stewardship): today's 4 GB machine is about $27 a
month awake all month, and a suspended machine costs its disk at $0.15 per GB. A 16-core,
32 GB machine is about $528 a month. A second cell adds a volume and nothing else while asleep.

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
