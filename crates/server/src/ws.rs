//! The WebSocket endpoint. Authenticates the first frame, joins the room, then pumps frames
//! both ways with size, rate and liveness limits.

use crate::AppState;
use crate::auth::{self, Credential, Denied, RoomKind};
use crate::links;
use crate::room::{Out, RoomCmd};
use axum::extract::State;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use futures_util::{SinkExt, StreamExt};
use mapcro_engine::wire::{CloseReason, WireIn, WireOut};
use std::time::Duration;

use tokio::time::{Instant, interval, timeout};

/// The largest frame a client may send: the largest legal transaction (`Limits::max_tx_bytes`)
/// plus the frame around it, `{"t":"msg","msg":{"Submit":…}}`, with room to spare for a
/// client's JSON being a little longer than ours. A tx over `max_tx_bytes` but under this gets a
/// typed `TxTooLarge` rejection; only a frame no honest client can produce closes the socket
/// (security review 2026-11-07, C1: it was 256 KiB, four times the largest legal tx).
pub const MAX_FRAME: usize = mapcro_schema::LIMITS.max_tx_bytes + 1024;
/// A send that can't complete in this long means the client stopped reading.
const SEND_TIMEOUT: Duration = Duration::from_secs(30);
/// Fresh-join base frames being built and sent at once, server-wide, in KiB: 32 MiB. Each
/// frame counts twice its size (the frame, and the socket's copy of it); joiners past it wait.
pub const BASE_SENDS_KIB: usize = 32 * 1024;
/// Catch-up is streamed in pages of about this many bytes, each read when the last is sent.
const CATCH_UP_PAGE_BYTES: usize = 64 * 1024;
const AUTH_TIMEOUT: Duration = Duration::from_secs(10);
const PING_EVERY: Duration = Duration::from_secs(15);
const DEAD_AFTER: Duration = Duration::from_secs(40);
/// Token bucket for inbound frames: sustained rate and burst.
const RATE_PER_SEC: f64 = 60.0;
const BURST: f64 = 300.0;

/// Open WebSockets per client address (security review M1). IPv6 counts per /64.
pub const MAX_SOCKETS_PER_IP: usize = 32;

/// Releases its slot in the per-IP count when the session ends, however it ends.
struct IpSlot(AppState, std::net::IpAddr);
impl Drop for IpSlot {
    fn drop(&mut self) {
        let mut m = self.0.sockets.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(n) = m.get_mut(&self.1) {
            *n -= 1;
            if *n == 0 {
                m.remove(&self.1);
            }
        }
    }
}

pub async fn upgrade(
    State(app): State<AppState>,
    axum::extract::ConnectInfo(peer): axum::extract::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    // Cross-site WebSocket hijacking: browsers always send Origin on upgrades; refuse others.
    let origin = headers
        .get("origin")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if !app.config.allowed_origins.iter().any(|o| o == origin) {
        return (StatusCode::FORBIDDEN, "origin not allowed").into_response();
    }
    let ip = crate::api::client_key(crate::api::client_ip(peer, &headers));
    {
        let mut m = app.sockets.lock().unwrap_or_else(|e| e.into_inner());
        let n = m.entry(ip).or_insert(0);
        if *n >= MAX_SOCKETS_PER_IP {
            crate::metrics::get()
                .ws_closes
                .inc((crate::metrics::WsEnd::TooMany,));
            return (StatusCode::TOO_MANY_REQUESTS, "too many connections").into_response();
        }
        *n += 1;
    }
    let slot = IpSlot(app.clone(), ip);
    crate::metrics::users::saw(ip);
    ws.max_message_size(MAX_FRAME)
        .max_frame_size(MAX_FRAME)
        .on_upgrade(move |socket| async move {
            let m = crate::metrics::get();
            m.ws_opens.inc(());
            m.connections_open.add((), 1.0);
            let end = session(app, socket).await;
            m.connections_open.add((), -1.0);
            m.ws_closes.inc((end.into(),));
            if end == Some(CloseReason::Outdated) {
                m.outdated_reloads.inc(());
            }
            drop(slot);
        })
}

/// Stream log entries `from..=to` page by page from storage, each sent before the next is
/// read, so a long history goes out at the client's pace, never sits in the outbox, and never
/// sits in the room's memory (security review 2026-11-07, H-A). Live entries queue behind this
/// in the outbox, so the client still sees rejections, then catch-up, then live traffic, the
/// order the sync model checks. Every entry in the range was durable before the range was
/// queued, so storage has all of it.
async fn catch_up(
    store: &crate::store::Store,
    board: &str,
    sink: &mut futures_util::stream::SplitSink<WebSocket, Message>,
    from: u64,
    to: u64,
) -> Result<(), Option<CloseReason>> {
    let mut next = from;
    while next <= to {
        crate::room::pause("catchup").await;
        let page = store
            .entry_frames(board.to_owned(), next, to, CATCH_UP_PAGE_BYTES)
            .await
            .map_err(|e| match e {
                // Compacted since the range was queued: the client reconnects and is rebased.
                crate::store::StoreError::Compacted => {
                    tracing::info!(
                        board,
                        from = next,
                        "catch-up overtaken by compaction; client will be rebased"
                    );
                    Some(CloseReason::TooSlow)
                }
                e => {
                    tracing::error!(board, error = %e, "catch-up read failed");
                    Some(CloseReason::StorageFailure)
                }
            })?;
        if page.is_empty() {
            return Err(Some(CloseReason::StorageFailure)); // the log is shorter than the hello said
        }
        next += page.len() as u64;
        for f in page {
            sink.feed(Message::Text(f.into())).await.map_err(|_| None)?;
        }
        if !matches!(timeout(SEND_TIMEOUT, sink.flush()).await, Ok(Ok(()))) {
            return Err(None);
        }
    }
    Ok(())
}

fn frame(out: &WireOut) -> Message {
    Message::Text(serde_json::to_string(out).unwrap_or_default().into())
}

/// Close with `reason`, and say it's how the session ended.
async fn send_closed(socket: &mut WebSocket, reason: CloseReason) -> Option<CloseReason> {
    let _ = socket.send(frame(&WireOut::Closed { reason })).await;
    let _ = socket.close().await;
    Some(reason)
}

/// One WebSocket's life. Returns why the server closed it, or `None` if the client went away.
async fn session(app: AppState, mut socket: WebSocket) -> Option<CloseReason> {
    // 1. Authenticate.
    let first = match timeout(AUTH_TIMEOUT, socket.recv()).await {
        Ok(Some(Ok(Message::Text(t)))) => t,
        // A slow first frame says nothing about the link: a briefly frozen tab must be able to
        // retry, so this is transient, not `Unauthorized` (soak 2026-11-07).
        Err(_) => return send_closed(&mut socket, CloseReason::TooSlow).await,
        Ok(None | Some(Err(_))) => return None,
        Ok(Some(Ok(_))) => return send_closed(&mut socket, CloseReason::Unauthorized).await,
    };
    let Ok(WireIn::Auth {
        board,
        token,
        known_seq,
        build,
        via,
    }) = serde_json::from_str::<WireIn>(&first)
    else {
        return send_closed(&mut socket, CloseReason::Unauthorized).await;
    };
    // A tab from before a deploy reads this build's messages wrong: tell it to reload.
    if build
        .as_deref()
        .is_some_and(|b| b != mapcro_schema::BUILD_ID)
    {
        return send_closed(&mut socket, CloseReason::Outdated).await;
    }
    // Through a session only a board opens (sessions spec §3.6); a link alone opens its own room.
    let kind = via.is_some().then_some(RoomKind::Board);
    let Some(cred) = links::plausible_board_id(&board)
        .then(|| Credential::from_auth(token, via))
        .flatten()
    else {
        return send_closed(&mut socket, CloseReason::Unauthorized).await;
    };
    let access = match auth::resolve(&app, &board, kind, &cred).await {
        Ok(a) => a,
        Err(Denied::Missing | Denied::Refused) => {
            return send_closed(&mut socket, CloseReason::Unauthorized).await;
        }
        Err(Denied::Unavailable) => return send_closed(&mut socket, CloseReason::Busy).await,
        Err(Denied::Storage(e)) => {
            tracing::error!(error = %e, "link lookup failed");
            return send_closed(&mut socket, CloseReason::StorageFailure).await;
        }
    };
    let role = access.role;

    // 2. Join the room.
    let (room, joined) = match app
        .rooms
        .join(
            &board,
            access.link_hash.clone(),
            access.via.clone(),
            role,
            known_seq.is_none(),
        )
        .await
    {
        Ok(j) => j,
        Err(crate::room::RoomError::Busy) => {
            return send_closed(&mut socket, CloseReason::Busy).await;
        }
        Err(e) => {
            tracing::error!(board, error = %e, "room failed to open");
            return send_closed(&mut socket, CloseReason::StorageFailure).await;
        }
    };
    let (conn, mut outbox, queued, base, head) = match joined {
        Ok(j) => j,
        Err(reason) => return send_closed(&mut socket, reason).await,
    };
    // Revocation race (security review M5): a revoke that landed between the first check and
    // the join reached the store but maybe not this room. Check again now that we're in it;
    // any revoke after this point finds the room open and closes us through it. Through a
    // session the whole chain is checked again, the tab included: a removal after this point
    // is durable before its `Revoke` is sent, and that finds us here.
    if auth::resolve(&app, &board, kind, &cred).await.is_err() {
        let _ = room.send(RoomCmd::Leave { conn }).await;
        return send_closed(&mut socket, CloseReason::Revoked).await;
    }
    // A client with no copy gets the board as it is now, at the log position the room took it
    // at (spec §5, fresh join). It says hello from there and catches up only what came after.
    // A board too big for one frame sends the stored base instead, and catch-up from there.
    let base = match base {
        Some(crate::room::FreshBase::Snapshot(seq, doc)) => Some((doc, seq)),
        Some(crate::room::FreshBase::Stored) => match app.store.base_json(board.clone()).await {
            Ok((doc, seq)) => Some((std::sync::Arc::new(doc), seq)),
            Err(e) => {
                tracing::error!(board, error = %e, "base document read failed");
                let _ = room.send(RoomCmd::Leave { conn }).await;
                return send_closed(&mut socket, CloseReason::StorageFailure).await;
            }
        },
        None => None,
    };
    let permit; // held until the base frame is sent: base frames in flight are bounded
    let ready = match base {
        Some((doc, seq)) => {
            let kib = (2 * doc.len() / 1024 + 1).min(BASE_SENDS_KIB) as u32;
            permit = app.base_sends.clone().acquire_many_owned(kib).await.ok();
            Message::Text(
                crate::store::ready_frame(role, &doc, seq, conn.0, head, access.kind).into(),
            )
        }
        None => {
            permit = None;
            frame(&WireOut::Ready {
                role,
                base: None,
                peer: conn.0,
                head: Some(head),
                kind: Some(access.kind),
            })
        }
    };
    let sent = socket.send(ready).await;
    drop(permit);
    if sent.is_err() {
        let _ = room.send(RoomCmd::Leave { conn }).await;
        return None;
    }

    // 3. Pump.
    let (mut sink, mut stream) = socket.split();
    let mut ping = interval(PING_EVERY);
    let mut last_heard = Instant::now();
    let mut tokens = BURST;
    let mut refilled = Instant::now();
    // A close the room asked for (its frame already sent).
    let mut by_room = None;
    let reason = loop {
        tokio::select! {
            out = outbox.recv() => match out {
                Some(Out::Frame(f)) => {
                    queued.fetch_sub(f.len(), std::sync::atomic::Ordering::Relaxed);
                    if !matches!(timeout(SEND_TIMEOUT, sink.send(Message::Text(f.as_ref().into()))).await, Ok(Ok(()))) { break None; }
                }
                Some(Out::Rebase {
                    doc,
                    seq,
                    decided_below,
                }) => {
                    // A rebase: build the wire frame and send it only while holding the
                    // server-wide cap on big frames in flight (TD-4).
                    let kib = (2 * doc.len() / 1024 + 1).min(BASE_SENDS_KIB) as u32;
                    let permit = app.base_sends.clone().acquire_many_owned(kib).await.ok();
                    let frame = crate::store::rebase_frame(&doc, seq, decided_below);
                    drop(doc);
                    let sent = timeout(SEND_TIMEOUT, sink.send(Message::Text(frame.into()))).await;
                    drop(permit);
                    if !matches!(sent, Ok(Ok(()))) { break None; }
                    // Waiting for a permit and sending a large rebase may take a while; the client
                    // wasn't idle, we were busy (matches `Out::CatchUp` below).
                    last_heard = Instant::now();
                }
                Some(Out::Closed(reason)) => {
                    let _ = sink.send(frame(&WireOut::Closed { reason })).await;
                    by_room = Some(reason);
                    break None;
                }
                Some(Out::CatchUp { from, to }) => {
                    if let Err(reason) = catch_up(&app.store, &board, &mut sink, from, to).await {
                        break reason;
                    }
                    // The catch-up may have taken a while; the client wasn't idle, we were busy.
                    last_heard = Instant::now();
                }
                None => break Some(CloseReason::ShuttingDown),
            },
            incoming = stream.next() => {
                last_heard = Instant::now();
                match incoming {
                    Some(Ok(Message::Text(t))) => {
                        let now = Instant::now();
                        tokens = (tokens + now.duration_since(refilled).as_secs_f64() * RATE_PER_SEC).min(BURST);
                        refilled = now;
                        if tokens < 1.0 { break Some(CloseReason::Abuse); }
                        tokens -= 1.0;
                        match serde_json::from_str::<WireIn>(&t) {
                            Ok(WireIn::Msg { msg }) => {
                                if room.send(RoomCmd::Msg { conn, msg }).await.is_err() {
                                    break Some(CloseReason::StorageFailure);
                                }
                            }
                            Ok(WireIn::Presence { state }) if state.is_valid() => {
                                crate::metrics::get().presence_bytes.observe((), t.len() as f64);
                                if room.send(RoomCmd::Presence { conn, state }).await.is_err() {
                                    break Some(CloseReason::StorageFailure);
                                }
                            }
                            _ => break Some(CloseReason::Abuse),
                        }
                    }
                    Some(Ok(Message::Pong(_) | Message::Ping(_))) => {}
                    Some(Ok(Message::Binary(_))) => break Some(CloseReason::Abuse),
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break None,
                }
            }
            _ = ping.tick() => {
                if last_heard.elapsed() > DEAD_AFTER { break None; }
                if sink.send(Message::Ping(Vec::new().into())).await.is_err() { break None; }
            }
        }
    };
    let _ = room.send(RoomCmd::Leave { conn }).await;
    if let Some(reason) = reason {
        let _ = sink.send(frame(&WireOut::Closed { reason })).await;
    }
    let _ = sink.close().await;
    reason.or(by_room)
}
