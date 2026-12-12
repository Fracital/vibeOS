//! Client of the Wisp virtual LAN (holyWisp extension 0xE6, version 1, docs/extensions.md in the
//! holyWisp repository). One WebSocket to the relay speaks Wisp v2 with stream credit (0xE2),
//! upload credit (0xE4) and the virtual LAN named back in INFO; on it the client joins a room,
//! gets a virtual IPv4 address, listens and announces services, receives the members' services,
//! and opens TCP or UDP streams to other members' addresses. The relay carries every byte.

use std::collections::HashMap;
use std::io;
use std::net::Ipv4Addr;
use std::sync::{Arc, Mutex};

use futures_util::{SinkExt, StreamExt};
use tokio::io::{AsyncReadExt, AsyncWriteExt, DuplexStream};
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;

const CONNECT: u8 = 0x01;
const DATA: u8 = 0x02;
const CONTINUE: u8 = 0x03;
const CLOSE: u8 = 0x04;
const INFO: u8 = 0x05;
const CREDIT: u8 = 0xE2;
const UPLOAD_CREDIT: u8 = 0xE4;
const VLAN: u8 = 0xE6;

const EXT_UDP: u8 = 0x01;
const EXT_CONFIRM: u8 = 0x05;
const EXT_CREDIT: u8 = 0xE2;
const EXT_STREAM_LIMIT: u8 = 0xE3;
const EXT_UPLOAD_CREDIT: u8 = 0xE4;
const EXT_VLAN: u8 = 0xE6;

pub const PROTO_TCP: u8 = 0x01;
pub const PROTO_UDP: u8 = 0x02;

/// Receive window per stream named in INFO (0xE2): what the relay may send ahead of our reads.
const RECV_WINDOW: u64 = 1 << 20;

/// Minecraft Java's LAN discovery group and port.
pub const MC_LAN_GROUP: Ipv4Addr = Ipv4Addr::new(224, 0, 2, 60);
pub const MC_LAN_PORT: u16 = 4445;

#[derive(Clone, Debug)]
pub struct Assign {
	pub vip: Ipv4Addr,
	pub member_id: u32,
	pub player_id: [u8; 8],
	pub members_max: u16,
	pub prefix: Ipv4Addr,
	pub prefix_len: u8,
}

#[derive(Clone, Debug)]
pub struct Service {
	pub member_id: u32,
	pub service_id: u16,
	pub proto: u8,
	pub port: u16,
	pub name: String,
	pub txt: Vec<(String, String)>,
}

impl Service {
	pub fn get(&self, key: &str) -> Option<&str> {
		self.txt.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str())
	}
}

#[derive(Clone, Debug)]
pub struct Peer {
	pub member_id: u32,
	pub vip: Ipv4Addr,
	pub player_id: [u8; 8],
	pub name: String,
}

/// A stream the relay opened to one of our listeners.
pub struct Accepted {
	pub proto: u8,
	pub src: (Ipv4Addr, u16),
	pub dst: (Ipv4Addr, u16),
	pub stream: VlanStream,
}

pub enum VlanEvent {
	Peer { joined: bool, peer: Peer },
	Service { up: bool, service: Service },
	Accept(Accepted),
	Room { flags: u8, owner_member_id: u32 },
	Synced,
	Refused { op: u8, reason: u8 },
	Left { reason: u8 },
}

/// One vLAN stream. For TCP, `into_io` gives an ordinary byte stream; for UDP, `send` and
/// `recv` move whole datagrams (on a broadcast stream each received datagram starts with the
/// answering member's `src_vip(4) src_port(u16 LE)`).
pub struct VlanStream {
	pub id: u32,
	pub proto: u8,
	rx: mpsc::UnboundedReceiver<Vec<u8>>,
	cmd: mpsc::UnboundedSender<Cmd>,
}

impl VlanStream {
	pub fn send(&self, data: Vec<u8>) {
		let _ = self.cmd.send(Cmd::Data(self.id, data));
	}

	/// The next datagram or chunk of bytes; None once the stream is closed.
	pub async fn recv(&mut self) -> Option<Vec<u8>> {
		self.rx.recv().await
	}

	pub fn close(&self) {
		let _ = self.cmd.send(Cmd::Close(self.id, 0x02));
	}

	/// A handle that sends on this stream from elsewhere while `recv` stays here, for UDP
	/// streams whose answers come from another task.
	pub fn sender(&self) -> VlanSender {
		VlanSender { id: self.id, cmd: self.cmd.clone() }
	}

	/// Bridges the stream to a duplex pipe, for code that wants AsyncRead and AsyncWrite.
	pub fn into_io(self) -> DuplexStream {
		let (mine, theirs) = tokio::io::duplex(1 << 18);
		let (mut r, mut w) = tokio::io::split(theirs);
		let VlanStream { id, mut rx, cmd, .. } = self;
		let cmd2 = cmd.clone();
		tokio::spawn(async move {
			while let Some(d) = rx.recv().await {
				if w.write_all(&d).await.is_err() {
					break;
				}
			}
			let _ = w.shutdown().await;
		});
		tokio::spawn(async move {
			let mut buf = vec![0u8; 1 << 15];
			loop {
				match r.read(&mut buf).await {
					Ok(0) | Err(_) => break,
					Ok(n) => {
						if cmd2.send(Cmd::Data(id, buf[..n].to_vec())).is_err() {
							break;
						}
					}
				}
			}
			let _ = cmd2.send(Cmd::Close(id, 0x02));
		});
		mine
	}
}

/// The sending half of a `VlanStream`.
#[derive(Clone)]
pub struct VlanSender {
	id: u32,
	cmd: mpsc::UnboundedSender<Cmd>,
}

impl VlanSender {
	pub fn send(&self, data: Vec<u8>) {
		let _ = self.cmd.send(Cmd::Data(self.id, data));
	}
}

enum Cmd {
	Data(u32, Vec<u8>),
	Close(u32, u8),
	Connect { proto: u8, vip: Ipv4Addr, port: u16, reply: oneshot::Sender<io::Result<VlanStream>> },
	Op(u8, Vec<u8>),
}

struct StreamState {
	tx: mpsc::UnboundedSender<Vec<u8>>,
	proto: u8,
	/// upload credit (0xE4): payload bytes sent and the limit the relay granted
	sent: u64,
	limit: u64,
	queued: std::collections::VecDeque<Vec<u8>>,
	/// stream credit (0xE2): payload bytes received and the limit we granted
	received: u64,
	granted: u64,
	/// a CONNECT waiting for its CONTINUE (stream-open confirmation, 0x05) or CLOSE
	pending: Option<oneshot::Sender<io::Result<VlanStream>>>,
	pending_stream: Option<VlanStream>,
}

/// A joined vLAN session. Commands go through `Vlan`; pushes arrive on `events`.
pub struct Vlan {
	pub assign: Assign,
	pub events: mpsc::UnboundedReceiver<VlanEvent>,
	cmd: mpsc::UnboundedSender<Cmd>,
	pub peers: Arc<Mutex<HashMap<u32, Peer>>>,
}

fn frame(kind: u8, stream: u32, payload: &[u8]) -> Vec<u8> {
	let mut f = Vec::with_capacity(5 + payload.len());
	f.push(kind);
	f.extend_from_slice(&stream.to_le_bytes());
	f.extend_from_slice(payload);
	f
}

fn put_str8(b: &mut Vec<u8>, s: &str) {
	b.push(s.len() as u8);
	b.extend_from_slice(s.as_bytes());
}

/// DNS-SD TXT data: entries of `len(u8) key=value`.
pub fn encode_txt(entries: &[(&str, String)]) -> Vec<u8> {
	let mut out = Vec::new();
	for (k, v) in entries {
		let e = format!("{k}={v}");
		let e = &e.as_bytes()[..e.len().min(255)];
		out.push(e.len() as u8);
		out.extend_from_slice(e);
	}
	out
}

pub fn decode_txt(mut b: &[u8]) -> Vec<(String, String)> {
	let mut out = Vec::new();
	while let Some((&n, rest)) = b.split_first() {
		let n = (n as usize).min(rest.len());
		let e = String::from_utf8_lossy(&rest[..n]);
		match e.split_once('=') {
			Some((k, v)) => out.push((k.to_string(), v.to_string())),
			None => out.push((e.to_string(), String::new())),
		}
		b = &rest[n..];
	}
	out
}

struct Cursor<'a>(&'a [u8]);

impl<'a> Cursor<'a> {
	fn take(&mut self, n: usize) -> Option<&'a [u8]> {
		if self.0.len() < n {
			return None;
		}
		let (a, b) = self.0.split_at(n);
		self.0 = b;
		Some(a)
	}
	fn u8(&mut self) -> Option<u8> {
		self.take(1).map(|b| b[0])
	}
	fn u16(&mut self) -> Option<u16> {
		self.take(2).map(|b| u16::from_le_bytes([b[0], b[1]]))
	}
	fn u32(&mut self) -> Option<u32> {
		self.take(4).map(|b| u32::from_le_bytes(b.try_into().unwrap()))
	}
	fn u64(&mut self) -> Option<u64> {
		self.take(8).map(|b| u64::from_le_bytes(b.try_into().unwrap()))
	}
	fn ip(&mut self) -> Option<Ipv4Addr> {
		self.take(4).map(|b| Ipv4Addr::new(b[0], b[1], b[2], b[3]))
	}
	fn str8(&mut self) -> Option<String> {
		let n = self.u8()? as usize;
		self.take(n).map(|b| String::from_utf8_lossy(b).into_owned())
	}
}

/// Reads a client key from `path`, making and saving a random one on first use: the key is the
/// player's identity on the relay, and keeping it keeps the same vIP in a room.
pub fn load_client_key(path: &std::path::Path) -> [u8; 16] {
	if let Ok(b) = std::fs::read(path) {
		if let Ok(k) = <[u8; 16]>::try_from(b.as_slice()) {
			return k;
		}
	}
	let k: [u8; 16] = rand::random();
	if let Some(dir) = path.parent() {
		let _ = std::fs::create_dir_all(dir);
	}
	let _ = std::fs::write(path, k);
	k
}

/// A display name for a first launch: an adjective, an animal and two digits.
pub fn random_name() -> String {
	const A: &[&str] = &["Swift", "Quiet", "Lucky", "Brave", "Mossy", "Pixel", "Frosty", "Sunny", "Rusty", "Cosmic"];
	const B: &[&str] = &["Fox", "Otter", "Creeper", "Panda", "Wolf", "Squid", "Llama", "Golem", "Bee", "Parrot"];
	let r: u32 = rand::random();
	format!("{}{}{:02}", A[r as usize % A.len()], B[(r / 16) as usize % B.len()], r % 100)
}

impl Vlan {
	/// Connects to the relay at `url`, negotiates the virtual LAN and joins `room` ("" is the
	/// lobby) as `name` with `client_key`. Returns once the relay answered ASSIGN.
	pub async fn join(url: &str, room: &str, name: &str, client_key: [u8; 16]) -> io::Result<Vlan> {
		let mut req = url.into_client_request().map_err(io::Error::other)?;
		req.headers_mut().insert("Sec-WebSocket-Protocol", HeaderValue::from_static("wisp-v2"));
		// small Minecraft packets behind Nagle wait 40 ms for the peer's delayed ACK
		let (ws, resp) = tokio_tungstenite::connect_async_with_config(req, None, true).await.map_err(|e| io::Error::other(format!("{url}: {e}")))?;
		if resp.headers().get("Sec-WebSocket-Protocol").and_then(|v| v.to_str().ok()) != Some("wisp-v2") {
			return Err(io::Error::other("relay does not speak Wisp v2, so it has no virtual LAN"));
		}
		let (mut sink, mut source) = ws.split();
		let next_bin = |m: Option<Result<Message, _>>| -> io::Result<Option<Vec<u8>>> {
			match m {
				Some(Ok(Message::Binary(b))) => Ok(Some(b.to_vec())),
				Some(Ok(_)) => Ok(None),
				Some(Err(e)) => Err(io::Error::other(e)),
				None => Err(io::Error::other("relay closed during the handshake")),
			}
		};
		// the server's INFO comes first
		let info = loop {
			if let Some(b) = next_bin(source.next().await)? {
				if b.len() >= 7 && b[0] == INFO {
					break b;
				}
			}
		};
		let mut c = Cursor(&info[7..]);
		let mut exts: HashMap<u8, Vec<u8>> = HashMap::new();
		while let (Some(id), Some(len)) = (c.u8(), c.u32()) {
			let Some(meta) = c.take(len as usize) else { break };
			exts.insert(id, meta.to_vec());
		}
		let vlan_meta = exts.get(&EXT_VLAN).filter(|m| m.len() >= 7).cloned();
		let (Some(vm), true, Some(up)) = (vlan_meta, exts.contains_key(&EXT_CREDIT), exts.get(&EXT_UPLOAD_CREDIT).filter(|m| m.len() >= 4)) else {
			return Err(io::Error::other("relay does not offer the virtual LAN (0xE6 with 0xE2 and 0xE4); holyWisp needs vlan on"));
		};
		let upload_window = u32::from_le_bytes(up[..4].try_into().unwrap()) as u64;
		let server_flags = vm[1];
		let prefix = Ipv4Addr::new(vm[2], vm[3], vm[4], vm[5]);
		let prefix_len = vm[6];
		let mut reply = vec![INFO, 0, 0, 0, 0, 2, 1];
		let mut ext = |id: u8, meta: &[u8]| {
			reply.push(id);
			reply.extend_from_slice(&(meta.len() as u32).to_le_bytes());
			reply.extend_from_slice(meta);
		};
		if exts.contains_key(&EXT_UDP) {
			ext(EXT_UDP, &[]);
		}
		ext(EXT_CONFIRM, &[]);
		ext(EXT_CREDIT, &(RECV_WINDOW as u32).to_le_bytes());
		ext(EXT_UPLOAD_CREDIT, &[]);
		if exts.contains_key(&EXT_STREAM_LIMIT) {
			ext(EXT_STREAM_LIMIT, &[]);
		}
		ext(EXT_VLAN, &[1, server_flags & 0x01]);
		sink.send(Message::Binary(reply.into())).await.map_err(io::Error::other)?;
		let mut body = vec![0x01];
		put_str8(&mut body, room);
		put_str8(&mut body, name);
		body.extend_from_slice(&client_key);
		sink.send(Message::Binary(frame(VLAN, 0, &body).into())).await.map_err(io::Error::other)?;
		// the CONTINUE on stream 0 ends the handshake; ASSIGN or REFUSED answers the JOIN
		let assign = loop {
			let Some(b) = next_bin(source.next().await)? else { continue };
			if b.len() < 6 || b[0] != VLAN {
				continue;
			}
			let mut c = Cursor(&b[6..]);
			match b[5] {
				0x81 => {
					let (Some(vip), Some(member_id), Some(pid), Some(members_max)) = (c.ip(), c.u32(), c.take(8), c.u16()) else {
						return Err(io::Error::other("short ASSIGN"));
					};
					break Assign { vip, member_id, player_id: pid.try_into().unwrap(), members_max, prefix, prefix_len };
				}
				0x82 => {
					let (op, reason) = (c.u8().unwrap_or(0), c.u8().unwrap_or(0));
					return Err(io::Error::other(format!("JOIN refused: op 0x{op:02X} reason 0x{reason:02X}")));
				}
				_ => {}
			}
		};
		let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
		let (ev_tx, ev_rx) = mpsc::unbounded_channel();
		let peers = Arc::new(Mutex::new(HashMap::new()));
		tokio::spawn(drive(sink, source, cmd_rx, cmd_tx.clone(), ev_tx, upload_window, peers.clone()));
		Ok(Vlan { assign, events: ev_rx, cmd: cmd_tx, peers })
	}

	fn op(&self, op: u8, body: Vec<u8>) {
		let _ = self.cmd.send(Cmd::Op(op, body));
	}

	pub fn listen(&self, proto: u8, port: u16) {
		let mut b = vec![proto];
		b.extend_from_slice(&port.to_le_bytes());
		self.op(0x03, b);
	}

	pub fn announce(&self, service_id: u16, proto: u8, port: u16, name: &str, txt: &[u8]) {
		let mut b = service_id.to_le_bytes().to_vec();
		b.push(proto);
		b.extend_from_slice(&port.to_le_bytes());
		put_str8(&mut b, &name[..name.len().min(64)]);
		b.extend_from_slice(&(txt.len() as u16).to_le_bytes());
		b.extend_from_slice(txt);
		self.op(0x05, b);
	}

	pub fn withdraw(&self, service_id: u16) {
		self.op(0x06, service_id.to_le_bytes().to_vec());
	}

	pub fn rename(&self, name: &str) {
		let mut b = Vec::new();
		put_str8(&mut b, name);
		self.op(0x07, b);
	}

	/// Opens a stream to `vip:port` (or, for UDP, to a broadcast or multicast address).
	pub async fn connect(&self, proto: u8, vip: Ipv4Addr, port: u16) -> io::Result<VlanStream> {
		let (tx, rx) = oneshot::channel();
		self.cmd.send(Cmd::Connect { proto, vip, port, reply: tx }).map_err(|_| io::Error::other("vLAN session ended"))?;
		rx.await.map_err(|_| io::Error::other("vLAN session ended"))?
	}
}

type WsSink = futures_util::stream::SplitSink<tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>, Message>;
type WsSource = futures_util::stream::SplitStream<tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>>;

async fn drive(
	mut sink: WsSink,
	mut source: WsSource,
	mut cmds: mpsc::UnboundedReceiver<Cmd>,
	cmd_tx: mpsc::UnboundedSender<Cmd>,
	events: mpsc::UnboundedSender<VlanEvent>,
	upload_window: u64,
	peers: Arc<Mutex<HashMap<u32, Peer>>>,
) {
	let mut streams: HashMap<u32, StreamState> = HashMap::new();
	let mut next_id: u32 = 1;
	let mut out: Vec<Vec<u8>> = Vec::new();
	loop {
		tokio::select! {
			msg = source.next() => {
				let b = match msg {
					Some(Ok(Message::Binary(b))) => b,
					Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
					Some(Ok(_)) => continue,
				};
				if b.len() < 5 {
					continue;
				}
				let sid = u32::from_le_bytes(b[1..5].try_into().unwrap());
				let payload = &b[5..];
				match b[0] {
					DATA => {
						if let Some(s) = streams.get_mut(&sid) {
							let _ = s.tx.send(payload.to_vec());
							if s.proto == PROTO_TCP {
								s.received += payload.len() as u64;
								// grant early, half a window ahead, so the relay never waits on us
								if s.received + RECV_WINDOW / 2 > s.granted {
									s.granted = s.received + RECV_WINDOW;
									out.push(frame(CREDIT, sid, &s.granted.to_le_bytes()));
								}
							}
						}
					}
					CONTINUE => {
						// stream-open confirmation: the CONNECT reached a listener
						if let Some(s) = streams.get_mut(&sid) {
							if let (Some(reply), Some(st)) = (s.pending.take(), s.pending_stream.take()) {
								let _ = reply.send(Ok(st));
							}
						}
					}
					CLOSE => {
						if let Some(mut s) = streams.remove(&sid) {
							if let Some(reply) = s.pending.take() {
								let reason = payload.first().copied().unwrap_or(0);
								let why = match reason {
									0x42 => "no member holds that address (0x42)".to_string(),
									0x44 => "the member does not listen on that port (0x44)".to_string(),
									0x48 => "not in a room (0x48)".to_string(),
									0x49 => "a vLAN limit (0x49)".to_string(),
									r => format!("closed 0x{r:02X}"),
								};
								let _ = reply.send(Err(io::Error::other(why)));
							}
						}
					}
					UPLOAD_CREDIT => {
						if let (Some(s), Some(limit)) = (streams.get_mut(&sid), Cursor(payload).u64()) {
							if limit > s.limit {
								s.limit = limit;
								while s.sent < s.limit {
									let Some(d) = s.queued.pop_front() else { break };
									s.sent += d.len() as u64;
									out.push(frame(DATA, sid, &d));
								}
							}
						}
					}
					VLAN if !payload.is_empty() => {
						let mut c = Cursor(&payload[1..]);
						match payload[0] {
							0x82 => {
								let _ = events.send(VlanEvent::Refused { op: c.u8().unwrap_or(0), reason: c.u8().unwrap_or(0) });
							}
							0x83 => {
								let (Some(ev), Some(member_id), Some(vip), Some(pid), Some(name)) = (c.u8(), c.u32(), c.ip(), c.take(8), c.str8()) else { continue };
								let peer = Peer { member_id, vip, player_id: pid.try_into().unwrap(), name };
								if ev == 1 {
									peers.lock().unwrap().insert(member_id, peer.clone());
								} else {
									peers.lock().unwrap().remove(&member_id);
								}
								let _ = events.send(VlanEvent::Peer { joined: ev == 1, peer });
							}
							0x84 => {
								let (Some(ev), Some(member_id), Some(service_id), Some(proto), Some(port), Some(name), Some(tl)) = (c.u8(), c.u32(), c.u16(), c.u8(), c.u16(), c.str8(), c.u16()) else { continue };
								let txt = decode_txt(c.take(tl as usize).unwrap_or(&[]));
								let _ = events.send(VlanEvent::Service { up: ev == 1, service: Service { member_id, service_id, proto, port, name, txt } });
							}
							0x85 => {
								let (Some(proto), Some(sv), Some(sp), Some(dv), Some(dp)) = (c.u8(), c.ip(), c.u16(), c.ip(), c.u16()) else { continue };
								let (tx, rx) = mpsc::unbounded_channel();
								streams.insert(sid, StreamState { tx, proto, sent: 0, limit: upload_window, queued: Default::default(), received: 0, granted: RECV_WINDOW, pending: None, pending_stream: None });
								let stream = VlanStream { id: sid, proto, rx, cmd: cmd_tx.clone() };
								let _ = events.send(VlanEvent::Accept(Accepted { proto, src: (sv, sp), dst: (dv, dp), stream }));
							}
							0x86 => {
								let _ = events.send(VlanEvent::Synced);
							}
							0x87 => {
								let _ = events.send(VlanEvent::Room { flags: c.u8().unwrap_or(0), owner_member_id: c.u32().unwrap_or(0) });
							}
							0x88 => {
								let _ = events.send(VlanEvent::Left { reason: c.u8().unwrap_or(0) });
							}
							_ => {}
						}
					}
					_ => {}
				}
			}
			cmd = cmds.recv() => {
				let Some(cmd) = cmd else { break };
				match cmd {
					Cmd::Data(sid, d) => {
						let Some(s) = streams.get_mut(&sid) else { continue };
						// UDP has no credit; a TCP packet may start while sent is under the limit
						if s.proto == PROTO_UDP || (s.sent < s.limit && s.queued.is_empty()) {
							s.sent += d.len() as u64;
							out.push(frame(DATA, sid, &d));
						} else {
							s.queued.push_back(d);
						}
					}
					Cmd::Close(sid, reason) => {
						if streams.remove(&sid).is_some() {
							out.push(frame(CLOSE, sid, &[reason]));
						}
					}
					Cmd::Connect { proto, vip, port, reply } => {
						let sid = next_id;
						// ids with the top bit set are the relay's (ACCEPT)
						next_id = (next_id + 1) & 0x7FFF_FFFF;
						let mut p = vec![proto];
						p.extend_from_slice(&port.to_le_bytes());
						p.extend_from_slice(vip.to_string().as_bytes());
						out.push(frame(CONNECT, sid, &p));
						let (tx, rx) = mpsc::unbounded_channel();
						let stream = VlanStream { id: sid, proto, rx, cmd: cmd_tx.clone() };
						let mut st = StreamState { tx, proto, sent: 0, limit: upload_window, queued: Default::default(), received: 0, granted: RECV_WINDOW, pending: None, pending_stream: None };
						if proto == PROTO_UDP {
							// a UDP stream is never confirmed; it is usable at once
							let _ = reply.send(Ok(stream));
						} else {
							st.pending = Some(reply);
							st.pending_stream = Some(stream);
						}
						streams.insert(sid, st);
					}
					Cmd::Op(op, body) => {
						let mut p = vec![op];
						p.extend_from_slice(&body);
						out.push(frame(VLAN, 0, &p));
					}
				}
			}
		}
		for f in out.drain(..) {
			if sink.send(Message::Binary(f.into())).await.is_err() {
				return;
			}
		}
	}
	let _ = events.send(VlanEvent::Left { reason: 0 });
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn txt_round_trip() {
		let t = encode_txt(&[("game", "minecraft".into()), ("players", "3".into()), ("motd", "a=b".into())]);
		let d = decode_txt(&t);
		assert_eq!(d, vec![("game".into(), "minecraft".into()), ("players".into(), "3".into()), ("motd".into(), "a=b".into())]);
	}

	#[test]
	fn random_names_fit_the_limits() {
		for _ in 0..100 {
			let n = random_name();
			assert!((1..=16).contains(&n.len()) && n.bytes().all(|b| b.is_ascii_alphanumeric()), "{n}");
		}
	}
}
