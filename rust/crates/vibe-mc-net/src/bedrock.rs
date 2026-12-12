//! Minecraft Bedrock Edition on the same server, over RakNet (raknet.rs) on a UDP socket and on
//! Wisp vLAN UDP streams: LAN discovery and server list pings (Unconnected Pong with the MOTD),
//! the RakNet connection, Request Network Settings and Network Settings (compression), and an
//! offline-mode Login whose identity is read from the client's JWT chain without verifying it.
//!
//! A client of the protocol in the generated tables (mcdata::BEDROCK_PROTOCOL) goes on to the
//! resource pack handshake and joins the world (bedrock_play.rs); any other is told which side is
//! outdated (Play Status 1 or 2) and the server logs the protocol and game version it asked for.

use std::collections::HashMap;
use std::io::{self, Read, Write};
use std::net::SocketAddr;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use flate2::Compression;
use flate2::read::DeflateDecoder;
use flate2::write::DeflateEncoder;
use tokio::net::UdpSocket;
use tokio::sync::mpsc;

use std::sync::atomic::AtomicBool;

use vibe_mc_core::Input;

use crate::auth;
use crate::bedrock_play::{self, BedrockSink, PeerTx, ToPeer};
use crate::mcdata;
use crate::net::Shared;
use crate::proto::{self, Reader, peek_varint, put_varint};
use crate::protodef::V;
use crate::session::Event;
use crate::raknet::{self, Session};
use crate::vlan::VlanSender;

pub const DEFAULT_PORT: u16 = 19132;

pub const ID_LOGIN: u32 = 0x01;
pub const ID_PLAY_STATUS: u32 = 0x02;
pub const ID_NETWORK_SETTINGS: u32 = 0x8F;
pub const ID_REQUEST_NETWORK_SETTINGS: u32 = 0xC1;

/// Play Status values.
pub const STATUS_LOGIN_SUCCESS: i32 = 0;
pub const STATUS_FAILED_SERVER: i32 = 2;

/// Bedrock 1.20.60 (protocol 649) put a compression algorithm byte in front of every batch
/// after Network Settings.
pub const ALGORITHM_HEADER_SINCE: i32 = 649;
/// Network Settings asks the client to compress batches of this many bytes or more.
pub const COMPRESSION_THRESHOLD: u16 = 256;

const ALG_DEFLATE: u8 = 0x00;
const ALG_NONE: u8 = 0xFF;

/// A batch never inflates past this: a peer cannot make the server allocate more.
const MAX_BATCH: u64 = 4 << 20;
const MAX_PEERS: usize = 1024;
const PEER_TIMEOUT: Duration = Duration::from_secs(15);

pub struct BedrockConfig {
	pub port: u16,
	/// the protocol number and game version the pong shows, by default the one that can play
	pub advertise_protocol: i32,
	pub advertise_version: String,
	pub guid: u64,
}

impl BedrockConfig {
	pub fn new(port: u16) -> Self {
		BedrockConfig { port, advertise_protocol: mcdata::BEDROCK_PROTOCOL, advertise_version: mcdata::BEDROCK_VERSION.into(), guid: rand::random() }
	}
}

/// Where answers to one peer go.
#[derive(Clone)]
pub enum Reply {
	Udp(Arc<UdpSocket>, SocketAddr),
	Vlan(VlanSender),
}

impl Reply {
	fn send(&self, d: Vec<u8>) {
		match self {
			// a full socket buffer drops the datagram, as UDP does; RakNet resends
			Reply::Udp(s, to) => drop(s.try_send_to(&d, *to)),
			Reply::Vlan(s) => s.send(d),
		}
	}
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum PeerId {
	Udp(SocketAddr),
	/// one vLAN UDP stream: a member's datagrams to our port, or its broadcasts
	Vlan(u32),
}

pub enum BedrockIn {
	Datagram { peer: PeerId, from: SocketAddr, data: Vec<u8>, reply: Reply },
	Closed(PeerId),
}

pub type BedrockTx = mpsc::Sender<BedrockIn>;

/// The channel the transports feed. Bounded: past it datagrams are dropped, as a full socket
/// buffer drops them.
pub fn channel() -> (BedrockTx, mpsc::Receiver<BedrockIn>) {
	mpsc::channel(4096)
}

pub fn b64url_decode(s: &str) -> Option<Vec<u8>> {
	let mut out = Vec::with_capacity(s.len() * 3 / 4);
	let (mut acc, mut bits) = (0u32, 0);
	for c in s.bytes() {
		let v = match c {
			b'A'..=b'Z' => c - b'A',
			b'a'..=b'z' => c - b'a' + 26,
			b'0'..=b'9' => c - b'0' + 52,
			b'-' | b'+' => 62,
			b'_' | b'/' => 63,
			b'=' => break,
			_ => return None,
		};
		acc = acc << 6 | v as u32;
		bits += 6;
		if bits >= 8 {
			bits -= 8;
			out.push((acc >> bits) as u8);
		}
	}
	Some(out)
}

pub fn b64url_encode(b: &[u8]) -> String {
	const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
	let mut out = String::with_capacity(b.len() * 4 / 3 + 3);
	for c in b.chunks(3) {
		let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
		for i in 0..=c.len() {
			out.push(A[(n >> (18 - 6 * i) & 63) as usize] as char);
		}
	}
	out
}

/// The claims of a JWT, unverified.
pub fn jwt_claims(jwt: &str) -> Option<serde_json::Value> {
	let payload = jwt.split('.').nth(1)?;
	serde_json::from_slice(&b64url_decode(payload)?).ok()
}

/// One game packet: the header VarInt (id in the low 10 bits) and its fields.
pub fn game_packet(id: u32, body: &[u8]) -> Vec<u8> {
	let mut p = Vec::with_capacity(body.len() + 2);
	put_varint(&mut p, id as i32);
	p.extend_from_slice(body);
	p
}

/// Splits a game packet into its id and fields.
pub fn split_packet(p: &[u8]) -> Option<(u32, &[u8])> {
	let (h, n) = peek_varint(p).ok()??;
	Some((h as u32 & 0x3FF, &p[n..]))
}

/// The compression a batch is framed with.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Framing {
	/// before Network Settings
	Plain,
	/// compressed, with the algorithm byte from protocol 649 on
	Deflate { header: bool },
}

/// A 0xFE batch of game packets.
pub fn encode_batch(framing: Framing, packets: &[Vec<u8>]) -> Vec<u8> {
	let mut payload = Vec::new();
	for p in packets {
		put_varint(&mut payload, p.len() as i32);
		payload.extend_from_slice(p);
	}
	let mut out = vec![raknet::ID_GAME];
	match framing {
		Framing::Plain => out.extend_from_slice(&payload),
		Framing::Deflate { header } => {
			if header && payload.len() < COMPRESSION_THRESHOLD as usize {
				out.push(ALG_NONE);
				out.extend_from_slice(&payload);
			} else {
				if header {
					out.push(ALG_DEFLATE);
				}
				let mut e = DeflateEncoder::new(out, Compression::fast());
				e.write_all(&payload).unwrap();
				out = e.finish().unwrap();
			}
		}
	}
	out
}

/// The game packets of a batch (without its 0xFE).
pub fn decode_batch(framing: Framing, d: &[u8]) -> io::Result<Vec<Vec<u8>>> {
	let inflate = |b: &[u8]| -> io::Result<Vec<u8>> {
		let mut out = Vec::new();
		DeflateDecoder::new(b).take(MAX_BATCH).read_to_end(&mut out)?;
		Ok(out)
	};
	let payload = match framing {
		Framing::Plain => d.to_vec(),
		Framing::Deflate { header: false } => inflate(d)?,
		Framing::Deflate { header: true } => match d.first() {
			Some(&ALG_NONE) => d[1..].to_vec(),
			Some(&ALG_DEFLATE) => inflate(&d[1..])?,
			Some(&a) => return Err(io::Error::other(format!("batch compressed with algorithm {a}, only deflate is offered"))),
			None => return Ok(Vec::new()),
		},
	};
	let mut out = Vec::new();
	let mut p = 0;
	while p < payload.len() {
		let (len, n) = peek_varint(&payload[p..]).map_err(|e| io::Error::other(e.0))?.ok_or_else(|| io::Error::other("batch ends inside a length"))?;
		let end = p + n + len as usize;
		if len < 0 || end > payload.len() {
			return Err(io::Error::other("batch entry runs past the batch"));
		}
		out.push(payload[p + n..end].to_vec());
		p = end;
	}
	Ok(out)
}

pub fn network_settings() -> Vec<u8> {
	let mut b = Vec::new();
	b.extend_from_slice(&COMPRESSION_THRESHOLD.to_le_bytes());
	// algorithm 0: deflate (zlib's raw form)
	b.extend_from_slice(&0u16.to_le_bytes());
	// no client throttling
	b.push(0);
	b.push(0);
	b.extend_from_slice(&0f32.to_le_bytes());
	game_packet(ID_NETWORK_SETTINGS, &b)
}

/// Who a Login says the player is.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Identity {
	pub protocol: i32,
	pub name: String,
	pub xuid: String,
	pub uuid: String,
	pub game_version: String,
	pub device_os: i64,
}

/// Reads a Login packet's fields: the protocol, then the connection request (a VarInt length,
/// the identity JSON and the client data JWT, each behind a little-endian i32 length). The
/// identity JSON is `{"chain":[JWT...]}`, or on newer clients an object whose `Certificate`
/// string holds that chain. Nothing is verified: this is offline mode.
pub fn parse_login(body: &[u8]) -> Option<Identity> {
	let mut r = Reader::new(body);
	let protocol = r.i32().ok()?;
	let n = r.varint().ok()?;
	let req = r.take(usize::try_from(n).ok()?).ok()?;
	let mut q = Reader::new(req);
	let le = |q: &mut Reader| -> Option<usize> { usize::try_from(i32::from_le_bytes(q.take(4).ok()?.try_into().ok()?)).ok() };
	let chain_len = le(&mut q)?;
	let chain: serde_json::Value = serde_json::from_slice(q.take(chain_len).ok()?).ok()?;
	let token_len = le(&mut q)?;
	let token = std::str::from_utf8(q.take(token_len).ok()?).ok()?;
	let list = match chain.get("chain") {
		Some(c) => c.clone(),
		None => chain.get("Certificate").and_then(|c| c.as_str()).and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok()).and_then(|v| v.get("chain").cloned()).unwrap_or_default(),
	};
	let mut id = Identity { protocol, ..Default::default() };
	for jwt in list.as_array().into_iter().flatten().filter_map(|j| j.as_str()) {
		if let Some(extra) = jwt_claims(jwt).and_then(|c| c.get("extraData").cloned()) {
			let s = |k: &str| extra.get(k).and_then(|v| v.as_str()).unwrap_or_default().to_string();
			id.name = s("displayName");
			id.xuid = s("XUID");
			id.uuid = s("identity");
		}
	}
	let client = jwt_claims(token).unwrap_or_default();
	let s = |k: &str| client.get(k).and_then(|v| v.as_str()).unwrap_or_default().to_string();
	if id.name.is_empty() {
		id.name = s("ThirdPartyName");
	}
	id.game_version = s("GameVersion");
	id.device_os = client.get("DeviceOS").and_then(|v| v.as_i64()).unwrap_or(-1);
	// gamertags may hold spaces; nothing else that is not printable reaches the log
	id.name = id.name.chars().filter(|c| !c.is_control()).take(32).collect();
	if id.name.is_empty() {
		return None;
	}
	Some(id)
}

/// The pong's MOTD line: edition, MOTD, protocol, version, players, max, server id, world name,
/// game mode and the IPv4 and IPv6 ports.
fn motd_line(shared: &Shared, cfg: &BedrockConfig) -> String {
	let clean = |s: &str| s.replace(';', ":");
	format!(
		"MCPE;{};{};{};{};{};{};{};Creative;1;{};{};0;",
		clean(&shared.config.motd),
		cfg.advertise_protocol,
		clean(&cfg.advertise_version),
		shared.online.load(Ordering::Relaxed),
		shared.config.max_players,
		cfg.guid,
		"vibeOS",
		cfg.port,
		cfg.port
	)
}

struct Conn {
	rak: Session,
	framing: Framing,
	protocol: Option<i32>,
	close_at: Option<Instant>,
	who: Option<Identity>,
	/// the game's connection id once the player joined the world
	joined: Option<u64>,
	last: Option<(f64, f64, f64, f32, f32)>,
	creative: Arc<AtomicBool>,
}

impl Conn {
	fn new(mtu: usize) -> Self {
		Conn { rak: Session::new(mtu), framing: Framing::Plain, protocol: None, close_at: None, who: None, joined: None, last: None, creative: Arc::new(AtomicBool::new(true)) }
	}
}

struct Peer {
	from: SocketAddr,
	reply: Reply,
	conn: Option<Conn>,
	last: Instant,
}

/// What every peer's handling shares.
struct Ctx {
	shared: Arc<Shared>,
	cfg: BedrockConfig,
	start: Instant,
	peer_tx: PeerTx,
}

impl Ctx {
	fn leave(&self, p: &Peer) {
		if let Some(conn) = p.conn.as_ref().and_then(|c| c.joined) {
			self.shared.send(Event::Leave { conn });
		}
	}
}

/// Runs the Bedrock side: every peer's RakNet state on one task, fed by `rx`, and what the game
/// sends each Bedrock player.
pub async fn serve(shared: Arc<Shared>, cfg: BedrockConfig, mut rx: mpsc::Receiver<BedrockIn>) {
	let (peer_tx, mut peer_rx) = mpsc::unbounded_channel::<(PeerId, ToPeer)>();
	let ctx = Ctx { shared, cfg, start: Instant::now(), peer_tx };
	let mut peers: HashMap<PeerId, Peer> = HashMap::new();
	let mut tick = tokio::time::interval(Duration::from_millis(10));
	tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
	loop {
		tokio::select! {
			m = rx.recv() => match m {
				Some(BedrockIn::Datagram { peer, from, data, reply }) => {
					if !peers.contains_key(&peer) && peers.len() >= MAX_PEERS {
						continue;
					}
					let now = Instant::now();
					let p = peers.entry(peer).or_insert_with(|| Peer { from, reply, conn: None, last: now });
					p.last = now;
					datagram(&ctx, peer, p, &data, now);
					flush(p, now);
				}
				Some(BedrockIn::Closed(peer)) => {
					if let Some(p) = peers.remove(&peer) {
						ctx.leave(&p);
					}
				}
				None => return,
			},
			m = peer_rx.recv() => {
				let Some((peer, msg)) = m else { continue };
				let Some(p) = peers.get_mut(&peer) else { continue };
				let Some(c) = &mut p.conn else { continue };
				match msg {
					ToPeer::Packets(pk) => c.rak.send(&encode_batch(c.framing, &pk)),
					ToPeer::Chunk(snap) => {
						for f in crate::chunk::frames_as(&snap, crate::version::ChunkFormat::Bedrock).iter() {
							if !f.payload.is_empty() {
								c.rak.send(&encode_batch(c.framing, std::slice::from_ref(&f.payload)));
							}
						}
					}
					ToPeer::Close => c.close_at = Some(Instant::now() + Duration::from_millis(500)),
				}
			}
			_ = tick.tick() => {
				let now = Instant::now();
				peers.retain(|_, p| {
					let done = p.conn.as_ref().is_some_and(|c| c.close_at.is_some_and(|t| now >= t));
					if done {
						// tell the client it is over, without waiting for an ACK
						let mut d = Session::new(p.conn.as_ref().unwrap().rak.mtu);
						d.send_unreliable(&[raknet::ID_DISCONNECT]);
						for x in d.flush(now) {
							p.reply.send(x);
						}
					}
					let keep = !done && now.duration_since(p.last) < PEER_TIMEOUT;
					if !keep {
						ctx.leave(p);
					}
					keep
				});
				for p in peers.values_mut() {
					flush(p, now);
				}
			}
		}
	}
}

fn flush(p: &mut Peer, now: Instant) {
	if let Some(c) = &mut p.conn {
		for d in c.rak.flush(now) {
			p.reply.send(d);
		}
	}
}

fn datagram(ctx: &Ctx, peer: PeerId, p: &mut Peer, d: &[u8], now: Instant) {
	let (shared, cfg) = (&ctx.shared, &ctx.cfg);
	let Some(&id) = d.first() else { return };
	let magic_at = |at: usize| d.get(at..at + 16) == Some(&raknet::MAGIC[..]);
	match id {
		raknet::ID_UNCONNECTED_PING | raknet::ID_UNCONNECTED_PING_OPEN if d.len() >= 25 && magic_at(9) => {
			let time = i64::from_be_bytes(d[1..9].try_into().unwrap());
			p.reply.send(raknet::unconnected_pong(time, cfg.guid, &motd_line(shared, cfg)));
		}
		raknet::ID_OPEN_REQUEST_1 if d.len() >= 18 && magic_at(1) => {
			if d[17] != raknet::PROTOCOL {
				let mut b = vec![raknet::ID_INCOMPATIBLE, raknet::PROTOCOL];
				b.extend_from_slice(&raknet::MAGIC);
				b.extend_from_slice(&cfg.guid.to_be_bytes());
				p.reply.send(b);
				return;
			}
			// the request is padded to the MTU the client tries; it counts the IP and UDP headers
			let mtu = (d.len() + 28).clamp(576, 1492) as u16;
			let mut b = vec![raknet::ID_OPEN_REPLY_1];
			b.extend_from_slice(&raknet::MAGIC);
			b.extend_from_slice(&cfg.guid.to_be_bytes());
			b.push(0);
			b.extend_from_slice(&mtu.to_be_bytes());
			p.reply.send(b);
		}
		raknet::ID_OPEN_REQUEST_2 if d.len() >= 17 && magic_at(1) => {
			let Some((_, n)) = raknet::read_address(&d[17..]) else { return };
			let Some(m) = d.get(17 + n..17 + n + 2) else { return };
			let mtu = u16::from_be_bytes([m[0], m[1]]).clamp(576, 1492);
			let mut b = vec![raknet::ID_OPEN_REPLY_2];
			b.extend_from_slice(&raknet::MAGIC);
			b.extend_from_slice(&cfg.guid.to_be_bytes());
			raknet::put_address(&mut b, p.from);
			b.extend_from_slice(&mtu.to_be_bytes());
			b.push(0);
			p.reply.send(b);
			// a resent request (our reply was lost) keeps the session it already has
			if p.conn.is_none() {
				p.conn = Some(Conn::new(mtu as usize));
			}
		}
		_ if id & 0x80 != 0 => {
			let from = p.from;
			let Some(c) = &mut p.conn else { return };
			for pkt in c.rak.receive(d, now) {
				connected(ctx, peer, c, from, &pkt);
			}
		}
		_ => {}
	}
}

fn ms(start: Instant) -> i64 {
	start.elapsed().as_millis() as i64
}

fn connected(ctx: &Ctx, peer: PeerId, c: &mut Conn, from: SocketAddr, pkt: &[u8]) {
	let Some(&id) = pkt.first() else { return };
	match id {
		raknet::ID_CONNECTED_PING if pkt.len() >= 9 => {
			let mut b = vec![raknet::ID_CONNECTED_PONG];
			b.extend_from_slice(&pkt[1..9]);
			b.extend_from_slice(&ms(ctx.start).to_be_bytes());
			c.rak.send_unreliable(&b);
		}
		raknet::ID_CONNECTION_REQUEST if pkt.len() >= 17 => {
			let mut b = vec![raknet::ID_CONNECTION_ACCEPTED];
			raknet::put_address(&mut b, from);
			b.extend_from_slice(&0u16.to_be_bytes());
			let any: SocketAddr = "0.0.0.0:0".parse().unwrap();
			for _ in 0..raknet::SYSTEM_ADDRESSES {
				raknet::put_address(&mut b, any);
			}
			b.extend_from_slice(&pkt[9..17]);
			b.extend_from_slice(&ms(ctx.start).to_be_bytes());
			c.rak.send(&b);
		}
		raknet::ID_NEW_INCOMING => {}
		raknet::ID_DISCONNECT => c.close_at = Some(Instant::now()),
		raknet::ID_GAME => {
			let packets = match decode_batch(c.framing, &pkt[1..]) {
				Ok(p) => p,
				Err(e) => {
					eprintln!("vibe-mc: bedrock {from}: {e}");
					c.close_at = Some(Instant::now());
					return;
				}
			};
			for gp in packets {
				game(ctx, peer, c, from, &gp);
			}
		}
		_ => {}
	}
}

/// A name Java clients accept: letters, digits and underscores, 16 at most.
fn java_name(s: &str) -> String {
	let n: String = s.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '_' }).take(16).collect();
	if n.is_empty() { "BedrockPlayer".into() } else { n }
}

fn status(c: &mut Conn, which: &str) {
	if let Some(p) = bedrock_play::encode("play_status", &V::obj([("status", which.into())])) {
		c.rak.send(&encode_batch(c.framing, &[p]));
	}
}

fn game(ctx: &Ctx, peer: PeerId, c: &mut Conn, from: SocketAddr, gp: &[u8]) {
	let Some((id, body)) = split_packet(gp) else { return };
	match id {
		ID_REQUEST_NETWORK_SETTINGS if body.len() >= 4 => {
			let protocol = i32::from_be_bytes(body[..4].try_into().unwrap());
			c.protocol = Some(protocol);
			// Network Settings itself goes out uncompressed; everything after it is compressed
			c.rak.send(&encode_batch(Framing::Plain, &[network_settings()]));
			c.framing = Framing::Deflate { header: protocol >= ALGORITHM_HEADER_SINCE };
		}
		ID_LOGIN if c.who.is_none() => {
			let Some(who) = parse_login(body) else {
				eprintln!("vibe-mc: bedrock {from}: Login without a readable identity");
				c.close_at = Some(Instant::now());
				return;
			};
			let playable = who.protocol == mcdata::BEDROCK_PROTOCOL;
			eprintln!(
				"vibe-mc: bedrock: {} (xuid {}, client {} protocol {}, device {}) logged in from {from}, offline{}",
				who.name,
				if who.xuid.is_empty() { "none" } else { &who.xuid },
				who.game_version,
				who.protocol,
				who.device_os,
				if playable { String::new() } else { format!("; this server plays Bedrock {} (protocol {}) only, so it is refused", mcdata::BEDROCK_VERSION, mcdata::BEDROCK_PROTOCOL) }
			);
			if !playable {
				// status 2 tells a newer client the server is outdated, 1 tells an older one that it is
				let code = if who.protocol > mcdata::BEDROCK_PROTOCOL { STATUS_FAILED_SERVER } else { 1 };
				c.rak.send(&encode_batch(c.framing, &[game_packet(ID_PLAY_STATUS, &code.to_be_bytes())]));
				c.close_at = Some(Instant::now() + Duration::from_millis(500));
				return;
			}
			c.who = Some(who);
			status(c, "login_success");
			if let Some(p) = bedrock_play::encode("resource_packs_info", &V::obj([])) {
				c.rak.send(&encode_batch(c.framing, &[p]));
			}
		}
		_ if c.who.is_some() => {
			let (name, v) = match mcdata::bedrock().proto.decode("game", "both", gp) {
				Ok(x) => x,
				// packets the server has no use for are not in its tables
				Err(_) => return,
			};
			match name.as_str() {
				"resource_pack_client_response" => match v.get("response_status").and_then(V::s) {
					Some("have_all_packs") | Some("send_packs") => {
						if let Some(p) = bedrock_play::encode("resource_pack_stack", &V::obj([("game_version", "*".into())])) {
							c.rak.send(&encode_batch(c.framing, &[p]));
						}
					}
					Some("completed") if c.joined.is_none() => {
						let who = c.who.as_ref().unwrap();
						let jname = java_name(&who.name);
						let uuid = auth::offline_uuid(&jname);
						let conn = ctx.shared.next_conn.fetch_add(1, Ordering::Relaxed);
						c.joined = Some(conn);
						eprintln!("vibe-mc: bedrock: {} joined the world as {jname} ({}) from {from} with Bedrock {}", who.name, proto::uuid_string(uuid), mcdata::BEDROCK_VERSION);
						let sink = BedrockSink::new(peer, ctx.peer_tx.clone(), uuid, jname.clone(), ctx.shared.config.view_distance.min(12), ctx.shared.config.motd.clone(), c.creative.clone());
						ctx.shared.send(Event::Join { conn, name: jname, uuid, properties: Vec::new(), sink: Box::new(sink) });
					}
					_ => {}
				},
				"request_chunk_radius" => {
					let r = v.get("chunk_radius").and_then(V::i).unwrap_or(8).clamp(2, ctx.shared.config.view_distance as i64);
					if let Some(p) = bedrock_play::encode("chunk_radius_update", &V::obj([("chunk_radius", r.into())])) {
						c.rak.send(&encode_batch(c.framing, &[p]));
					}
					if let Some(conn) = c.joined {
						ctx.shared.send(Event::Input { conn, input: Input::ViewDistance(r as i32) });
					}
				}
				_ => {
					if let Some(conn) = c.joined {
						for input in bedrock_play::input(&name, &v, &mut c.last, c.creative.load(Ordering::Relaxed)) {
							ctx.shared.send(Event::Input { conn, input });
						}
					}
				}
			}
		}
		_ => {}
	}
}

/// Receives Bedrock datagrams on a UDP socket for `serve`.
pub async fn listen_udp(bind: SocketAddr, tx: BedrockTx) -> io::Result<()> {
	let sock = Arc::new(UdpSocket::bind(bind).await?);
	eprintln!("vibe-mc: listening on UDP {bind} (Minecraft Bedrock {}, protocol {}: LAN discovery, RakNet, offline login)", mcdata::BEDROCK_VERSION, mcdata::BEDROCK_PROTOCOL);
	let mut buf = vec![0u8; 2048];
	loop {
		let (n, from) = match sock.recv_from(&mut buf).await {
			Ok(x) => x,
			// an ICMP unreachable from an earlier send shows up here on some systems
			Err(_) => continue,
		};
		let _ = tx.try_send(BedrockIn::Datagram { peer: PeerId::Udp(from), from, data: buf[..n].to_vec(), reply: Reply::Udp(sock.clone(), from) });
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn base64url_round_trip() {
		for s in [&b""[..], b"f", b"fo", b"foo", b"foob", b"fooba", b"foobar", &[0xFF, 0xFE, 0x00]] {
			assert_eq!(b64url_decode(&b64url_encode(s)).unwrap(), s);
		}
		assert_eq!(b64url_encode(b"foobar"), "Zm9vYmFy");
		assert_eq!(b64url_decode("eyJhIjoxfQ").unwrap(), br#"{"a":1}"#);
	}

	#[test]
	fn batches_round_trip_in_every_framing() {
		let small = vec![game_packet(ID_PLAY_STATUS, &[0, 0, 0, 2])];
		let big = vec![game_packet(0x0B, &[7u8; 4000]), game_packet(ID_PLAY_STATUS, &[0, 0, 0, 3])];
		for framing in [Framing::Plain, Framing::Deflate { header: false }, Framing::Deflate { header: true }] {
			for packets in [&small, &big] {
				let b = encode_batch(framing, packets);
				assert_eq!(b[0], 0xFE);
				assert_eq!(&decode_batch(framing, &b[1..]).unwrap(), packets);
			}
		}
		// under the threshold a 1.20.60 batch says "no compression" instead of deflating
		assert_eq!(encode_batch(Framing::Deflate { header: true }, &small)[1], ALG_NONE);
		assert_eq!(encode_batch(Framing::Deflate { header: true }, &big)[1], ALG_DEFLATE);
	}

	fn login_body(identity_json: &str, token: &str, protocol: i32) -> Vec<u8> {
		let mut req = Vec::new();
		req.extend_from_slice(&(identity_json.len() as i32).to_le_bytes());
		req.extend_from_slice(identity_json.as_bytes());
		req.extend_from_slice(&(token.len() as i32).to_le_bytes());
		req.extend_from_slice(token.as_bytes());
		let mut b = protocol.to_be_bytes().to_vec();
		put_varint(&mut b, req.len() as i32);
		b.extend_from_slice(&req);
		b
	}

	fn jwt(claims: &str) -> String {
		format!("{}.{}.sig", b64url_encode(br#"{"alg":"ES384"}"#), b64url_encode(claims.as_bytes()))
	}

	#[test]
	fn login_identity_from_either_chain_form() {
		let chain = jwt(r#"{"extraData":{"displayName":"Steve Bedrock","XUID":"2535","identity":"0000-1"}}"#);
		let token = jwt(r#"{"GameVersion":"1.21.0","DeviceOS":7,"ThirdPartyName":"ignored"}"#);
		let old = format!(r#"{{"chain":["{}","{chain}"]}}"#, jwt("{}"));
		let id = parse_login(&login_body(&old, &token, 800)).unwrap();
		assert_eq!(id, Identity { protocol: 800, name: "Steve Bedrock".into(), xuid: "2535".into(), uuid: "0000-1".into(), game_version: "1.21.0".into(), device_os: 7 });
		let inner = serde_json::json!({ "chain": [chain] }).to_string();
		let new = serde_json::json!({ "AuthenticationType": 2, "Certificate": inner, "Token": "" }).to_string();
		assert_eq!(parse_login(&login_body(&new, &token, 900)).unwrap().name, "Steve Bedrock");
		let bare = parse_login(&login_body(r#"{"chain":[]}"#, &jwt(r#"{"ThirdPartyName":"Alex"}"#), 900)).unwrap();
		assert_eq!(bare.name, "Alex");
		assert!(parse_login(&login_body(r#"{"chain":[]}"#, &jwt("{}"), 900)).is_none());
	}
}
