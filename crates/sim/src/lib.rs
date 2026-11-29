//! Deterministic simulation of the mapcro sync engine (spec §14, layer 1).
//!
//! One [`Authority`] and several [`Replica`]s talk over simulated connections: FIFO while up, and
//! a disconnect loses everything in flight, as WebSockets do (and as the Quint model assumes).
//! Every source of nondeterminism comes from one seeded RNG, so a failing seed replays exactly.
//!
//! The checks deliberately do not reuse engine logic where an independent statement exists:
//! the oracle replays the log from scratch, and the undo check compares raw field values instead
//! of trusting `SetIf`.

mod behaviour;
mod checks;

use behaviour::Behaviour;
use mapcro_engine::{Authority, ClientMsg, ConnId, Effect, Outgoing, Replica, Role, ServerMsg};
use mapcro_schema::{Admit, ClientId, Doc, RecordId, Reject, Tx, genesis};
use rand::{Rng, SeedableRng};
use rand_chacha::ChaCha8Rng;
use std::collections::VecDeque;
use std::fmt::Write as _;

#[derive(Clone, Debug)]
pub struct Config {
    /// Honest editing clients (each with a behaviour).
    pub editors: usize,
    /// Clients holding a view-only link. Honest ones only watch.
    pub viewers: usize,
    /// Raw clients that send hand-crafted, mostly invalid transactions.
    pub attackers: usize,
    pub steps: usize,
    /// Percent chance per step of a connection fault on some client.
    pub fault_rate: u32,
    /// What the authority admits (map-state spec §4.3). By default everything it reads, as the
    /// writer release will, so the registry's rows are synced and undone here before any build
    /// may write them. `Admit::DEPLOYED` is the server as built: it refuses the rows still ahead.
    pub admit: Admit,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            editors: 8,
            viewers: 1,
            attackers: 2,
            steps: 400,
            fault_rate: 4,
            admit: Admit::READS,
        }
    }
}

#[derive(Debug, Default, Clone)]
pub struct Stats {
    pub log_len: usize,
    pub edits: usize,
    pub undos: usize,
    pub rejected: usize,
    /// Rejections of honest editors' work: concurrent conflicts, not view-only refusals.
    pub editor_rejected: usize,
    pub disconnects: usize,
    pub server_restarts: usize,
    pub reloads: usize,
    /// Clients that cleared their storage and joined again from a snapshot.
    pub fresh_joins: usize,
    /// Times the server compacted its log, and rebases it sent clients older than that.
    pub compactions: usize,
    pub rebases: usize,
    pub undo_fields_checked: usize,
}

#[derive(Debug)]
pub struct Failure {
    pub seed: u64,
    pub step: usize,
    pub message: String,
    pub trace: Vec<String>,
}

impl std::fmt::Display for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        writeln!(
            f,
            "seed {:#x} failed at step {}: {}",
            self.seed, self.step, self.message
        )?;
        writeln!(f, "last steps:")?;
        for line in self.trace.iter().rev().take(40).rev() {
            writeln!(f, "  {line}")?;
        }
        write!(f, "replay: just sim --seed {:#x}", self.seed)
    }
}

pub(crate) enum Driver {
    Replica {
        replica: Box<Replica>,
        behaviour: Behaviour,
    },
    /// No replica: tracks its own cseq so it can send anything at all.
    Attacker {
        client: ClientId,
        next_cseq: u64,
        secret: String,
    },
}

pub(crate) struct SimClient {
    pub name: String,
    pub role: Role,
    pub driver: Driver,
    pub conn: Option<ConnId>,
    pub up: VecDeque<ClientMsg>,
    pub down: VecDeque<ServerMsg>,
}

pub struct World {
    pub(crate) seed: u64,
    pub(crate) rng: ChaCha8Rng,
    pub(crate) authority: Authority,
    pub(crate) admit: Admit,
    pub(crate) clients: Vec<SimClient>,
    pub(crate) next_conn: u64,
    pub(crate) step: usize,
    pub(crate) trace: Vec<String>,
    pub(crate) oracle: checks::Oracle,
    pub(crate) stats: Stats,
    /// What the real server would have on disk: genesis plus durable effects.
    pub(crate) genesis: Doc,
    pub(crate) stored_rejections: Vec<(ClientId, u64, Reject)>,
    pub(crate) stored_clients: Vec<(ClientId, [u8; 32])>,
    /// The log as the server stores it: every `Effect::Logged`, in order. The authority keeps
    /// none of it, so this is also what catch-up is served from.
    pub(crate) stored_log: Vec<Tx>,
    /// What compaction left on disk (spec §9): the board at a log position, the floor below
    /// which entries are gone, and each client's next expected cseq.
    pub(crate) stored_base: (Doc, u64),
    pub(crate) stored_floor: u64,
    pub(crate) stored_client_seqs: Vec<(ClientId, u64)>,
}

/// The server's authority on a stored board, as it is built at the start and again after every
/// restart: one place, so a restart can't come back admitting something else.
fn serve(base: Doc, base_seq: u64, admit: Admit) -> Authority {
    let mut authority = Authority::from_snapshot(base, base_seq, mapcro_engine::Quota::default());
    authority.set_admit(admit);
    authority
}

pub fn run(seed: u64, config: &Config) -> Result<Stats, Failure> {
    run_logged(seed, config).map(|(stats, _, _)| stats)
}

/// Like [`run`], also returning the board's genesis document and its log: realistic stored
/// data, for example to train the storage codec's dictionary (`just zdict`).
pub fn run_logged(seed: u64, config: &Config) -> Result<(Stats, Doc, Vec<Tx>), Failure> {
    let mut world = World::new(seed, config);
    for step in 0..config.steps {
        world.step = step;
        world.random_step(config).map_err(|m| world.fail(m))?;
        world.check_step().map_err(|m| world.fail(m))?;
    }
    world.step = config.steps;
    world.quiesce().map_err(|m| world.fail(m))?;
    world.check_quiescent().map_err(|m| world.fail(m))?;
    world.stats.log_len = world.stored_log.len();
    Ok((world.stats, world.genesis, world.stored_log))
}

impl World {
    fn new(seed: u64, config: &Config) -> World {
        let mut rng = ChaCha8Rng::seed_from_u64(seed);
        let doc: Doc = genesis(|| RecordId(rng.random()), "Sim board");
        let mut clients = Vec::new();
        for i in 0..config.editors {
            let behaviour = Behaviour::for_index(i);
            let replica = Replica::new(
                ClientId(rng.random()),
                format!("{:032x}", rng.random::<u128>()),
                doc.clone(),
                0,
            );
            clients.push(SimClient {
                name: format!("e{i}:{behaviour:?}"),
                role: Role::Edit,
                driver: Driver::Replica {
                    replica: Box::new(replica),
                    behaviour,
                },
                conn: None,
                up: VecDeque::new(),
                down: VecDeque::new(),
            });
        }
        for i in 0..config.viewers {
            let replica = Replica::new(
                ClientId(rng.random()),
                format!("{:032x}", rng.random::<u128>()),
                doc.clone(),
                0,
            );
            clients.push(SimClient {
                name: format!("v{i}"),
                role: Role::View,
                driver: Driver::Replica {
                    replica: Box::new(replica),
                    behaviour: Behaviour::Editor,
                },
                conn: None,
                up: VecDeque::new(),
                down: VecDeque::new(),
            });
        }
        for i in 0..config.attackers {
            // Odd attackers hold a view link, even ones an edit link.
            let role = if i % 2 == 1 { Role::View } else { Role::Edit };
            clients.push(SimClient {
                name: format!("x{i}:{role:?}"),
                role,
                driver: Driver::Attacker {
                    client: ClientId(rng.random()),
                    next_cseq: 0,
                    secret: format!("{:032x}", rng.random::<u128>()),
                },
                conn: None,
                up: VecDeque::new(),
                down: VecDeque::new(),
            });
        }
        let authority = serve(doc.clone(), 0, config.admit);
        let mut world = World {
            seed,
            rng,
            oracle: checks::Oracle::new(doc.clone()),
            genesis: doc.clone(),
            stored_rejections: Vec::new(),
            stored_clients: Vec::new(),
            stored_log: Vec::new(),
            stored_base: (doc.clone(), 0),
            stored_floor: 0,
            stored_client_seqs: Vec::new(),
            authority,
            admit: config.admit,
            clients,
            next_conn: 0,
            step: 0,
            trace: Vec::new(),
            stats: Stats::default(),
        };
        for i in 0..world.clients.len() {
            world.reconnect(i);
        }
        world
    }

    fn fail(&self, message: String) -> Failure {
        Failure {
            seed: self.seed,
            step: self.step,
            message,
            trace: self.trace.clone(),
        }
    }

    pub(crate) fn log(&mut self, line: impl AsRef<str>) {
        let mut s = String::new();
        let _ = write!(s, "{:>4} {}", self.step, line.as_ref());
        self.trace.push(s);
    }

    fn random_step(&mut self, config: &Config) -> Result<(), String> {
        let n = self.clients.len();
        let i = self.rng.random_range(0..n);
        if self.rng.random_range(0..1000) < 2 {
            self.restart_server();
            return Ok(());
        }
        if self.rng.random_range(0..1000) < 5 {
            return self.reload(i);
        }
        if self.rng.random_range(0..1000) < 3 {
            return self.fresh_join(i);
        }
        if self.rng.random_range(0..1000) < 4 {
            self.compact();
            return Ok(());
        }
        if self.rng.random_range(0..100) < config.fault_rate {
            if self.clients[i].conn.is_some() {
                self.disconnect(i);
            } else {
                self.reconnect(i);
            }
            return Ok(());
        }
        match self.rng.random_range(0..10) {
            0..=2 => self.act(i),
            3..=5 => self.deliver_up(i),
            _ => self.deliver_down(i),
        }
    }

    pub(crate) fn disconnect(&mut self, i: usize) {
        let c = &mut self.clients[i];
        if let Some(conn) = c.conn.take() {
            self.authority.disconnect(conn);
        }
        c.up.clear();
        c.down.clear();
        if let Driver::Replica { replica, .. } = &mut c.driver {
            replica.disconnect();
        }
        self.stats.disconnects += 1;
        let name = self.clients[i].name.clone();
        self.log(format!("{name}: disconnect"));
    }

    /// The server process dies and comes back: every connection drops, and the authority is
    /// rebuilt from storage alone (genesis, the log, stored rejections), as the real server does.
    fn restart_server(&mut self) {
        let (base, base_seq) = self.stored_base.clone();
        let mut fresh = serve(base, base_seq, self.admit);
        for (client, h) in self.stored_clients.clone() {
            fresh.replay_client(client, h);
        }
        let mut failed = Vec::new();
        for tx in &self.stored_log[base_seq as usize..] {
            if let Err(r) = fresh.replay(tx, mapcro_engine::encoded_len(tx)) {
                // Surfaces as an oracle mismatch on the next check.
                failed.push(format!("replay failed: {r}"));
            }
        }
        for line in failed {
            self.log(line);
        }
        for (client, n) in self.stored_client_seqs.clone() {
            fresh.replay_next_cseq(client, n);
        }
        for (client, cseq, reason) in self.stored_rejections.clone() {
            fresh.replay_rejection(client, cseq, reason);
        }
        let kept: usize = self.stored_log[self.stored_floor as usize..]
            .iter()
            .map(mapcro_engine::encoded_len)
            .sum();
        fresh.compacted(self.stored_floor, kept);
        self.authority = fresh;
        for i in 0..self.clients.len() {
            let c = &mut self.clients[i];
            c.conn = None;
            c.up.clear();
            c.down.clear();
            if let Driver::Replica { replica, .. } = &mut c.driver {
                replica.disconnect();
            }
        }
        self.stats.server_restarts += 1;
        self.log("server restarted from storage");
    }

    /// The tab reloads: the replica is persisted as JSON (as to IndexedDB) and rebuilt from it.
    fn reload(&mut self, i: usize) -> Result<(), String> {
        if !matches!(self.clients[i].driver, Driver::Replica { .. }) {
            return Ok(());
        }
        self.disconnect(i);
        let Driver::Replica { replica, .. } = &mut self.clients[i].driver else {
            return Ok(());
        };
        let json = serde_json::to_string(&replica.state()).map_err(|e| format!("persist: {e}"))?;
        let state = serde_json::from_str(&json).map_err(|e| format!("restore: {e}"))?;
        let restored = Replica::from_state(state);
        if restored.view() != replica.view() || restored.status() != replica.status() {
            return Err("reloaded replica differs from the one persisted".into());
        }
        **replica = restored;
        self.stats.reloads += 1;
        let name = self.clients[i].name.clone();
        self.log(format!("{name}: reload from persisted state"));
        Ok(())
    }

    /// The server compacts (spec §9): it keeps the board as it is as the base, and the last few
    /// entries for clients slightly behind; older ones are gone, and a client whose copy is older
    /// gets a rebase. The sim keeps the whole log anyway, as the oracle.
    fn compact(&mut self) {
        let len = self.authority.log_len();
        let floor = len
            .saturating_sub(self.rng.random_range(0..=3))
            .max(self.stored_floor);
        self.stored_base = (self.authority.doc().clone(), len);
        self.stored_floor = floor;
        self.stored_client_seqs = self.authority.client_seqs().collect();
        let kept: usize = self.stored_log[floor as usize..]
            .iter()
            .map(mapcro_engine::encoded_len)
            .sum();
        self.authority.compacted(floor, kept);
        self.stats.compactions += 1;
        self.log(format!(
            "server compacts: base at {len}, entries up to {floor} gone"
        ));
    }

    /// The tab clears its storage (only with nothing pending: clearing unsynced work loses it, by
    /// the user's choice) and joins again as a new client, from a snapshot of the board, as the
    /// server sends one (spec §5): the board at a log position the room took it at, the current
    /// one or up to a few entries stale, and hello from there. Entries after it come as catch-up.
    fn fresh_join(&mut self, i: usize) -> Result<(), String> {
        let Driver::Replica { replica, .. } = &self.clients[i].driver else {
            return Ok(());
        };
        if replica.pending().next().is_some() {
            return Ok(());
        }
        self.disconnect(i);
        let len = self.authority.log_len();
        let seq = len.saturating_sub(self.rng.random_range(0..=3));
        let doc = if seq == len {
            self.authority.doc().clone()
        } else {
            self.oracle.at(seq).cloned().ok_or("no oracle state")?
        };
        let id = ClientId(self.rng.random());
        let secret = format!("{:032x}", self.rng.random::<u128>());
        if let Driver::Replica { replica, .. } = &mut self.clients[i].driver {
            **replica = Replica::new(id, secret, doc, seq);
        }
        self.stats.fresh_joins += 1;
        let name = self.clients[i].name.clone();
        self.log(format!(
            "{name}: cleared storage; joins fresh from a snapshot at {seq} of {len}"
        ));
        self.reconnect(i);
        Ok(())
    }

    pub(crate) fn reconnect(&mut self, i: usize) {
        if self.clients[i].conn.is_some() {
            return;
        }
        let conn = ConnId(self.next_conn);
        self.next_conn += 1;
        let role = self.clients[i].role;
        self.authority.connect(conn, role);
        let c = &mut self.clients[i];
        c.conn = Some(conn);
        c.up.clear();
        c.down.clear();
        match &mut c.driver {
            Driver::Replica { replica, .. } => c.up.extend(replica.connect()),
            Driver::Attacker {
                client,
                next_cseq,
                secret,
            } => {
                c.up.push_back(ClientMsg::Hello(mapcro_engine::Hello {
                    client: *client,
                    secret: secret.clone(),
                    last_seq: 0,
                    pending_from: *next_cseq,
                }));
            }
        }
        let name = self.clients[i].name.clone();
        self.log(format!("{name}: connect {conn:?}"));
    }

    /// The client does something locally (edit, undo, redo, or an attack).
    fn act(&mut self, i: usize) -> Result<(), String> {
        behaviour::act(self, i)
    }

    fn deliver_up(&mut self, i: usize) -> Result<(), String> {
        let Some(conn) = self.clients[i].conn else {
            return Ok(());
        };
        let Some(msg) = self.clients[i].up.pop_front() else {
            return Ok(());
        };
        let before = self.authority.doc().clone();
        let log_before = self.stored_log.len();
        let label = describe_client_msg(&msg);
        let (out, effects) = self.authority.handle(conn, msg);
        for effect in effects {
            match effect {
                Effect::Rejected {
                    client,
                    cseq,
                    reason,
                } => self.stored_rejections.push((client, cseq, reason)),
                Effect::ClientRegistered {
                    client,
                    secret_hash,
                } => self.stored_clients.push((client, secret_hash)),
                // As the room stores it (`Write::PruneRejections`): the rejections go, and the
                // client's next cseq is kept in their place. Without it a client whose every
                // transaction so far was rejected would restart at 0 after a server restart,
                // and its next one would be a sequence gap (found by running the server as
                // built, which refuses a Filler's every write while its rows are ahead).
                Effect::RejectionsResolved { client, below } => {
                    self.stored_rejections
                        .retain(|(c, k, _)| *c != client || *k >= below);
                    let next = self.authority.next_cseq(client);
                    match self
                        .stored_client_seqs
                        .iter_mut()
                        .find(|(c, _)| *c == client)
                    {
                        Some((_, n)) => *n = (*n).max(next),
                        None => self.stored_client_seqs.push((client, next)),
                    }
                }
                Effect::Logged { seq, tx } => {
                    if seq != self.stored_log.len() as u64 + 1 {
                        return Err(format!("logged seq {seq} after {}", self.stored_log.len()));
                    }
                    self.stored_log.push(tx);
                }
            }
        }
        let name = self.clients[i].name.clone();
        self.log(format!("server <- {name}: {label}"));

        // New log entries: feed the oracle and run the undo check.
        if self.authority.log_len() != self.stored_log.len() as u64 {
            return Err("the authority's log length differs from what it reported logging".into());
        }
        let new: Vec<Tx> = self.stored_log[log_before..].to_vec();
        for tx in &new {
            self.oracle.append(tx)?;
            self.stats.undo_fields_checked += checks::check_undo_did_not_clobber(
                &before,
                self.authority.doc(),
                tx,
                &self.stored_log,
            )?;
        }
        if self.oracle.head() != self.authority.doc() {
            return Err("authority state differs from replaying its own log".into());
        }

        // A catch-up range is the log entries it names, delivered in its place (the server
        // streams them; here the link is a queue, so expanding them is the same thing).
        let log = &self.stored_log;
        let doc = self.authority.doc();
        let out: Vec<(ConnId, ServerMsg)> = out
            .into_iter()
            .flat_map(|(to, o)| match o {
                Outgoing::Msg(m) => vec![(to, m)],
                Outgoing::Rebase { seq, decided_below } => vec![(
                    to,
                    ServerMsg::Rebase {
                        doc: doc.clone(),
                        seq,
                        decided_below,
                    },
                )],
                Outgoing::CatchUp { from, to: last } => (from..=last)
                    .map(|seq| {
                        (
                            to,
                            ServerMsg::Entry {
                                seq,
                                tx: log[seq as usize - 1].clone(),
                            },
                        )
                    })
                    .collect(),
            })
            .collect();
        for (to, msg) in out {
            let Some(j) = self.clients.iter().position(|c| c.conn == Some(to)) else {
                continue;
            };
            if let ServerMsg::Fatal(why) = &msg {
                let is_attacker = matches!(self.clients[j].driver, Driver::Attacker { .. });
                if !is_attacker {
                    return Err(format!(
                        "server sent Fatal to honest client {}: {why}",
                        self.clients[j].name
                    ));
                }
                // The authority already forgot the connection; mirror that.
                self.clients[j].conn = None;
                self.clients[j].up.clear();
                self.clients[j].down.clear();
                let n = self.clients[j].name.clone();
                self.log(format!("{n}: fatal ({why})"));
                continue;
            }
            self.clients[j].down.push_back(msg);
        }
        Ok(())
    }

    fn deliver_down(&mut self, i: usize) -> Result<(), String> {
        let Some(msg) = self.clients[i].down.pop_front() else {
            return Ok(());
        };
        let label = describe_server_msg(&msg);
        let name = self.clients[i].name.clone();
        let is_editor = self.clients[i].role == Role::Edit;
        self.log(format!("{name} <- server: {label}"));
        match &mut self.clients[i].driver {
            Driver::Replica { replica, .. } => {
                if let ServerMsg::Rebase { .. } = msg {
                    self.stats.rebases += 1;
                }
                if let ServerMsg::Rejected { .. } = msg {
                    self.stats.rejected += 1;
                    if is_editor {
                        self.stats.editor_rejected += 1;
                    }
                }
                replica
                    .receive(msg)
                    .map_err(|e| format!("{name}: protocol error: {e}"))
            }
            Driver::Attacker { .. } => Ok(()),
        }
    }

    /// Reconnect everyone and deliver until nothing is in flight.
    fn quiesce(&mut self) -> Result<(), String> {
        self.log("--- quiesce ---");
        for i in 0..self.clients.len() {
            if matches!(self.clients[i].driver, Driver::Replica { .. }) {
                self.reconnect(i);
            }
        }
        for _round in 0..10_000 {
            let mut moved = false;
            for i in 0..self.clients.len() {
                if !self.clients[i].up.is_empty() {
                    self.deliver_up(i)?;
                    moved = true;
                }
                if !self.clients[i].down.is_empty() {
                    self.deliver_down(i)?;
                    moved = true;
                }
            }
            if !moved {
                return Ok(());
            }
            // Honest clients that were thrown off (e.g. superseded) come back; attackers that
            // were cut off stay off.
            for i in 0..self.clients.len() {
                if matches!(self.clients[i].driver, Driver::Replica { .. }) {
                    self.reconnect(i);
                }
            }
        }
        Err("did not quiesce".into())
    }
}

fn describe_client_msg(m: &ClientMsg) -> String {
    match m {
        ClientMsg::Hello(h) => format!(
            "hello(last_seq {}, pending_from {})",
            h.last_seq, h.pending_from
        ),
        ClientMsg::Submit(tx) => format!("submit #{} {:?} {} ops", tx.cseq, tx.kind, tx.ops.len()),
    }
}

fn describe_server_msg(m: &ServerMsg) -> String {
    match m {
        ServerMsg::Entry { seq, tx } => {
            format!("entry [{seq}] {:?}#{} {:?}", tx.client, tx.cseq, tx.kind)
        }
        ServerMsg::Rejected { cseq, reason } => format!("rejected #{cseq}: {reason}"),
        ServerMsg::Fatal(w) => format!("fatal: {w}"),
        ServerMsg::Rebase {
            seq, decided_below, ..
        } => format!("rebase to the board at {seq}, decided below #{decided_below}"),
    }
}

/// How many logged transactions a server that doesn't skip the unfit undo (the store v8
/// reader) would refuse on replay: an undo whose list no longer fits its record (review F4),
/// which a build from store v9 on skips and that one refuses whole.
pub fn unfit_undos(genesis: &Doc, log: &[Tx]) -> usize {
    let old_reader = Admit {
        unfit_undo: mapcro_schema::Status::Ahead,
        ..Admit::READS
    };
    let mut doc = genesis.clone();
    log.iter()
        .filter(|tx| {
            let refused = mapcro_schema::apply_tx_admitted(&mut doc.clone(), tx, &old_reader)
                == Err(Reject::TxTooLarge);
            mapcro_schema::apply_tx(&mut doc, tx).expect("a logged transaction replays");
            refused
        })
        .count()
}

/// What the store v10 server can't load of feedback #56, #59 and #60: a comment's side, a
/// stroke's colour as a field, a scene name over 24 characters. The first two as JSON
/// keys, so this reads the stored bytes and not the engine's own idea of what it admitted.
pub fn ahead_of_v10(tx: &Tx) -> [bool; 3] {
    use mapcro_schema::{FieldValue, Op, Record};
    let json = serde_json::to_string(tx).expect("json");
    let long = |name: &str| name.chars().count() > mapcro_schema::LIMITS.max_name;
    let long_name = tx.ops.iter().any(|op| match op {
        Op::Set {
            value: FieldValue::SceneName(n),
            ..
        } => long(n),
        Op::SetIf {
            expect: FieldValue::SceneName(e),
            value: FieldValue::SceneName(n),
            ..
        } => long(e) || long(n),
        Op::Create {
            record: Record::Scene(s),
            ..
        } => long(&s.name),
        _ => false,
    });
    [
        long_name,
        json.contains("\"CalloutSide\":") || json.contains("\"side\":"),
        json.contains("\"StrokeColor\":"),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What a server from before the map-state reader can't load (docs/specs/map-state.md
    /// §4.3): a `More` field value, a `SceneState`, a record's `more`. As JSON keys, so this
    /// reads the stored bytes and not the engine's own idea of what it admitted.
    fn ahead_of_the_old_reader(tx: &Tx) -> bool {
        let json = serde_json::to_string(tx).expect("json");
        ["\"More\":", "\"SceneState\":", "\"more\":"]
            .iter()
            .any(|key| json.contains(key))
    }

    /// The behaviours fill a hero's lists to the record's cap, so an undo meets a record with
    /// no room for what it puts back. Admitted, such undos are logged (skipped, with every
    /// property holding), and the server as built admits them: the build deployed before it
    /// (store v9) skips them on replay (`just reader-check` loads such a log on it). A server
    /// that doesn't admit them logs none.
    #[test]
    fn an_undo_that_no_longer_fits_is_met_and_logged_only_where_admitted() {
        let count = |admit: Admit| -> usize {
            (0..40).fold(0, |n, seed| {
                let (_, genesis, log) = run_logged(
                    seed,
                    &Config {
                        admit,
                        ..Config::default()
                    },
                )
                .unwrap_or_else(|f| panic!("{f}"));
                n + unfit_undos(&genesis, &log)
            })
        };
        assert!(
            count(Admit::READS) > 0,
            "no seed met an undo that no longer fits: the behaviours don't reach F4"
        );
        assert!(
            count(Admit::DEPLOYED) > 0,
            "the server as built admits them (`UNFIT_UNDO` is live)"
        );
        assert_eq!(
            count(Admit {
                unfit_undo: mapcro_schema::Status::Ahead,
                ..Admit::READS
            }),
            0,
            "a server that refuses them logged one"
        );
    }

    /// What `ahead_of_v10` counts (it reads the stored bytes for `reader-check`'s dump and the
    /// test below): a scene name over 24 characters in any op that carries one, a side, a
    /// stroke's colour as a field; nothing else.
    #[test]
    fn ahead_of_v10_finds_each_gated_field_and_nothing_else() {
        use mapcro_schema::{
            Callout, FieldValue, Op, OrderKey, Record, RecordId, Scene, Side, TxKind, WorldPos,
        };
        let tx = |ops: Vec<Op>| Tx {
            client: mapcro_schema::ClientId(1),
            cseq: 0,
            kind: TxKind::Edit,
            ops,
        };
        let id = RecordId(5);
        let name = |n: usize| FieldValue::SceneName("é".repeat(n));
        let scene = |n: usize| {
            Record::Scene(Scene {
                name: "é".repeat(n),
                order: OrderKey::first(),
                clock: None,
                source: None,
                live: false,
                parent: None,
            })
        };
        let comment = |side| {
            Record::Callout(Callout {
                scene: id,
                pos: WorldPos::default(),
                text: "x".into(),
                color: None,
                side,
            })
        };
        let (fits, long) = (
            mapcro_schema::LIMITS.max_name,
            mapcro_schema::LIMITS.max_name + 1,
        );
        for (what, ops, found) in [
            (
                "a name that fits",
                vec![Op::Set {
                    id,
                    value: name(fits),
                }],
                [false, false, false],
            ),
            (
                "a long name",
                vec![Op::Set {
                    id,
                    value: name(long),
                }],
                [true, false, false],
            ),
            (
                "an undo to a long name",
                vec![Op::SetIf {
                    id,
                    expect: name(fits),
                    value: name(long),
                }],
                [true, false, false],
            ),
            (
                "an undo from a long name",
                vec![Op::SetIf {
                    id,
                    expect: name(long),
                    value: name(fits),
                }],
                [true, false, false],
            ),
            (
                "an undo between names that fit",
                vec![Op::SetIf {
                    id,
                    expect: name(fits),
                    value: name(fits),
                }],
                [false, false, false],
            ),
            (
                "a scene made with a long name",
                vec![Op::Create {
                    id,
                    record: scene(long),
                }],
                [true, false, false],
            ),
            (
                "a scene made with a name that fits",
                vec![Op::Create {
                    id,
                    record: scene(fits),
                }],
                [false, false, false],
            ),
            (
                "a side",
                vec![Op::Set {
                    id,
                    value: FieldValue::CalloutSide(Side::Above),
                }],
                [false, true, false],
            ),
            (
                "a comment made on a side",
                vec![Op::Create {
                    id,
                    record: comment(Side::Left),
                }],
                [false, true, false],
            ),
            (
                "a comment made above",
                vec![Op::Create {
                    id,
                    record: comment(Side::Above),
                }],
                [false, false, false],
            ),
            (
                "a stroke's colour",
                vec![Op::Set {
                    id,
                    value: FieldValue::StrokeColor(3),
                }],
                [false, false, true],
            ),
        ] {
            assert_eq!(ahead_of_v10(&tx(ops)), found, "{what}");
        }
    }

    /// The gated typed fields under every behaviour and attacker: admitted, each is written
    /// (and undone: an Undoer's conditional write carries it too) with every property holding;
    /// by the server as built, none that is still `Ahead` reaches the log, so a rollback to
    /// store v10 loads every board.
    /// TD-145: Undoers and Fillers send some steps as re-decided from their view (`undo_as`,
    /// `redo_as`): some ops left out, some written whole with plain `Set`s, some steps dropped,
    /// assertions carried. The runs hold every property with them, and they reach the log.
    #[test]
    fn steps_re_decided_from_the_view_are_logged_and_every_property_holds() {
        let (mut whole, mut decided, mut carried) = (0, 0, 0);
        for seed in 0..40 {
            let (_, _, log) =
                run_logged(seed, &Config::default()).unwrap_or_else(|f| panic!("{f}"));
            for tx in log
                .iter()
                .filter(|t| !matches!(t.kind, mapcro_schema::TxKind::Edit))
            {
                decided += 1;
                whole += usize::from(
                    tx.ops
                        .iter()
                        .any(|o| matches!(o, mapcro_schema::Op::Set { .. })),
                );
                carried += usize::from(tx.ops.iter().any(|o| matches!(o, mapcro_schema::Op::SetIf { expect, value, .. } if expect == value)));
            }
        }
        assert!(
            whole > 0,
            "no undo or redo was written whole ({decided} logged)"
        );
        assert!(
            carried > 0,
            "no carried assertion was sent by a plain undo or redo"
        );
    }

    #[test]
    fn the_gated_typed_fields_are_written_when_admitted_and_never_logged_while_ahead() {
        let count = |admit: Admit| -> [usize; 3] {
            (0..12).fold([0; 3], |mut n, seed| {
                let (_, _, log) = run_logged(
                    seed,
                    &Config {
                        admit,
                        ..Config::default()
                    },
                )
                .unwrap_or_else(|f| panic!("{f}"));
                for tx in &log {
                    for (total, hit) in n.iter_mut().zip(ahead_of_v10(tx)) {
                        *total += usize::from(hit);
                    }
                }
                n
            })
        };
        let written = count(Admit::READS);
        assert!(
            written.iter().all(|n| *n >= 3),
            "the behaviours write each gated field when it is admitted: {written:?}"
        );
        // Rarer: someone's last edit was one of them, and they undid it. The first seed that
        // does is enough.
        let undone = (0..300).any(|seed| {
            let (_, _, log) = run_logged(
                seed,
                &Config {
                    admit: Admit::READS,
                    ..Config::default()
                },
            )
            .unwrap_or_else(|f| panic!("{f}"));
            log.iter().any(|tx| {
                matches!(tx.kind, mapcro_schema::TxKind::Undo { .. })
                    && ahead_of_v10(tx).iter().any(|hit| *hit)
            })
        });
        assert!(undone, "no seed undid a write of a gated field");
        let logged = count(Admit::DEPLOYED);
        let statuses = [
            mapcro_schema::LONG_SCENE_NAME,
            mapcro_schema::CALLOUT_SIDE,
            mapcro_schema::STROKE_COLOR,
        ];
        for ((field, logged), status) in
            ["a long scene name", "a comment's side", "a stroke's colour"]
                .iter()
                .zip(logged)
                .zip(statuses)
        {
            if status == mapcro_schema::Status::Ahead {
                assert_eq!(
                    logged, 0,
                    "{field} is ahead, and the server as built logged it"
                );
            } else {
                assert!(
                    logged > 0,
                    "{field} is live, and the server as built logged none"
                );
            }
        }
        assert_eq!(count(Admit::AHEAD), [0; 3]);
    }

    /// A reader release, where every registry write is refused: a Filler's every transaction is
    /// a rejection, so nothing in the log shows its next cseq. The room keeps it when the
    /// rejections are resolved (`Write::PruneRejections`), and so must the simulation's
    /// storage, or the client restarts at 0 after a server restart (seed 0x29 found it).
    #[test]
    fn a_client_whose_every_write_was_refused_keeps_its_place_across_a_restart() {
        let reader = Admit {
            row: |_| mapcro_schema::Status::Ahead,
            scene_state: mapcro_schema::Status::Ahead,
            unfit_undo: mapcro_schema::Status::Ahead,
            ..Admit::AHEAD
        };
        for seed in 0..60 {
            run(
                seed,
                &Config {
                    admit: reader,
                    ..Config::default()
                },
            )
            .unwrap_or_else(|f| panic!("{f}"));
        }
    }

    /// The server as built, under every behaviour and attacker: the simulation's properties
    /// hold with the rows refused, and nothing ahead of the old reader reaches the log, so a
    /// rollback still loads every board. (The same seeds do write them once admitted: the
    /// refusal is what keeps them out, not the behaviours.)
    #[test]
    fn the_server_as_built_logs_nothing_a_rollback_could_not_load() {
        let seeds = 0..12;
        let run_with = |admit: Admit| -> (usize, usize) {
            let config = Config {
                admit,
                ..Config::default()
            };
            seeds.clone().fold((0, 0), |(ahead, rejected), seed| {
                let (stats, _, log) = run_logged(seed, &config).unwrap_or_else(|f| panic!("{f}"));
                (
                    ahead + log.iter().filter(|tx| ahead_of_the_old_reader(tx)).count(),
                    rejected + stats.rejected,
                )
            })
        };
        let (written, rejected_when_admitted) = run_with(Admit::READS);
        assert!(
            written > 100,
            "the behaviours write registry values when they are admitted: {written}"
        );
        let ahead =
            mapcro_schema::RowId::all().any(|r| r.row().status == mapcro_schema::Status::Ahead);
        let (logged, rejected) = run_with(Admit::DEPLOYED);
        if ahead {
            assert!(
                rejected > rejected_when_admitted,
                "{rejected} against {rejected_when_admitted}"
            );
        }
        if mapcro_schema::RowId::all().all(|r| r.row().status == mapcro_schema::Status::Ahead)
            && mapcro_schema::SCENE_STATE == mapcro_schema::Status::Ahead
        {
            assert_eq!(
                logged, 0,
                "with every row and SceneState ahead, none is logged"
            );
        }
    }
}
