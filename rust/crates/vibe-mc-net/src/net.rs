//! Connections: one tokio task reads and parses, one writes (compression and encryption run there,
//! so they spread over the runtime's worker threads). The same port takes raw TCP, which is what
//! a Wisp relay opens, and WebSocket upgrades from browsers: a connection whose first bytes are
//! "GET " cannot be a Minecraft handshake, whose second byte is packet id 0.

use std::io::{self, Read, Write};
use std::net::SocketAddr;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Mutex, mpsc};
use std::time::Duration;

use flate2::Compression;
use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;
use futures_util::{SinkExt, StreamExt};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};
use tokio_tungstenite::tungstenite::http::HeaderValue;

use vibe_mc_core::{ChunkSnapshot, Input};

use crate::auth::{self, AuthMode, Cfb8, ServerKey};
use crate::chunk;
use crate::proto::{self, PROTOCOL_VERSION, Packet, Reader, peek_varint, put_varint};
use crate::session::{Event, NetSink, PendingTeleport};
use crate::version::{self, ChunkFormat, Sb, Version};

/// Longest packet accepted from a client, the vanilla limit of 2^21 bytes.
const MAX_PACKET: usize = 1 << 21;

pub struct Config {
	pub bind: SocketAddr,
	pub motd: String,
	pub max_players: usize,
	pub auth: AuthMode,
	pub view_distance: i32,
	pub compression: Option<usize>,
}

pub struct Shared {
	pub config: Config,
	pub key: Option<ServerKey>,
	pub online: AtomicUsize,
	pub sample: Mutex<Vec<(String, u128)>>,
	pub game: Mutex<mpsc::Sender<Event>>,
	pub(crate) next_conn: AtomicU64,
}

impl Shared {
	pub fn new(config: Config, game: mpsc::Sender<Event>) -> Arc<Self> {
		let key = (config.auth != AuthMode::Offline).then(ServerKey::generate);
		Arc::new(Shared { config, key, online: AtomicUsize::new(0), sample: Mutex::new(Vec::new()), game: Mutex::new(game), next_conn: AtomicU64::new(1) })
	}

	pub(crate) fn send(&self, ev: Event) {
		let _ = self.game.lock().unwrap().send(ev);
	}
}

pub enum Out {
	Packet(Vec<u8>),
	/// a chunk snapshot, encoded here on the first connection that needs it
	Chunk(Arc<ChunkSnapshot>),
	/// bytes written as they are, without packet framing (the legacy ping answer)
	Raw(Vec<u8>),
	Compression(usize),
	Encryption([u8; 16]),
	/// the chunk layout of the client's version, set at login
	Format(ChunkFormat),
	Close,
}

pub type OutTx = UnboundedSender<Out>;

fn chat_text(s: &str) -> serde_json::Value {
	serde_json::json!({ "text": s })
}

pub async fn serve(shared: Arc<Shared>) -> io::Result<()> {
	let listener = TcpListener::bind(shared.config.bind).await?;
	let modern: Vec<String> = crate::mcdata::JAVA_VERSIONS.iter().map(|(p, n)| format!("{n} ({p})")).collect();
	eprintln!("vibe-mc: listening on {} (Minecraft Java {}, protocols {}, and {}; TCP and WebSocket)", shared.config.bind, version::RANGE_NAME, version::protocol_list(), modern.join(", "));
	loop {
		let (stream, addr) = listener.accept().await?;
		let _ = stream.set_nodelay(true);
		let shared = shared.clone();
		tokio::spawn(async move {
			if let Err(e) = accept(shared, stream, addr).await {
				if e.kind() != io::ErrorKind::UnexpectedEof {
					eprintln!("vibe-mc: {addr}: {e}");
				}
			}
		});
	}
}

async fn accept(shared: Arc<Shared>, stream: TcpStream, addr: SocketAddr) -> io::Result<()> {
	let mut head = [0u8; 4];
	let n = tokio::time::timeout(Duration::from_secs(10), async {
		loop {
			let n = stream.peek(&mut head).await?;
			if n == 0 || n >= 4 || head[0] == 0xFE {
				return Ok::<usize, io::Error>(n);
			}
			tokio::time::sleep(Duration::from_millis(5)).await;
		}
	})
	.await
	.map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "no handshake in 10 s"))??;
	if n == 0 {
		return Ok(());
	}
	if &head[..n.min(4)] == b"GET " {
		return accept_websocket(shared, stream, addr).await;
	}
	let (r, w) = stream.into_split();
	connection(shared, r, w, addr).await
}

/// A browser connection: each binary WebSocket message carries bytes of the ordinary Minecraft
/// stream, so the connection code below runs unchanged on a duplex pipe.
async fn accept_websocket(shared: Arc<Shared>, stream: TcpStream, addr: SocketAddr) -> io::Result<()> {
	// a browser that asks for a subprotocol drops the socket unless the server names one back
	let echo_protocol = |req: &Request, mut resp: Response| {
		if let Some(p) = req.headers().get("Sec-WebSocket-Protocol").and_then(|v| v.to_str().ok()) {
			if let Some(first) = p.split(',').next().map(str::trim).filter(|s| !s.is_empty()) {
				if let Ok(v) = HeaderValue::from_str(first) {
					resp.headers_mut().insert("Sec-WebSocket-Protocol", v);
				}
			}
		}
		Ok(resp)
	};
	let ws = tokio_tungstenite::accept_hdr_async(stream, echo_protocol).await.map_err(|e| io::Error::other(format!("websocket: {e}")))?;
	let (mut sink, mut source) = ws.split();
	let (game_side, pump_side) = tokio::io::duplex(1 << 16);
	let (mut pump_r, mut pump_w) = tokio::io::split(pump_side);
	let inbound = tokio::spawn(async move {
		while let Some(Ok(msg)) = source.next().await {
			let data = match msg {
				Message::Binary(b) => b,
				Message::Close(_) => break,
				_ => continue,
			};
			if pump_w.write_all(&data).await.is_err() {
				break;
			}
		}
		let _ = pump_w.shutdown().await;
	});
	let outbound = tokio::spawn(async move {
		let mut buf = vec![0u8; 1 << 16];
		loop {
			match pump_r.read(&mut buf).await {
				Ok(0) | Err(_) => break,
				Ok(n) => {
					if sink.send(Message::Binary(buf[..n].to_vec().into())).await.is_err() {
						break;
					}
				}
			}
		}
		let _ = sink.close().await;
	});
	let (r, w) = tokio::io::split(game_side);
	let res = connection(shared, r, w, addr).await;
	inbound.abort();
	let _ = outbound.await;
	res
}

pub(crate) struct PacketReader<R> {
	r: R,
	buf: Vec<u8>,
	start: usize,
	cipher: Option<Cfb8>,
	threshold: Option<usize>,
}

impl<R: AsyncRead + Unpin> PacketReader<R> {
	fn new(r: R) -> Self {
		PacketReader { r, buf: Vec::with_capacity(1 << 14), start: 0, cipher: None, threshold: None }
	}

	fn enable_encryption(&mut self, secret: &[u8; 16]) {
		let mut c = Cfb8::new(secret);
		// bytes already buffered past the Encryption Response are ciphertext too
		c.decrypt(&mut self.buf[self.start..]);
		self.cipher = Some(c);
	}

	async fn fill(&mut self) -> io::Result<()> {
		if self.start > (1 << 16) {
			self.buf.drain(..self.start);
			self.start = 0;
		}
		// read into a local buffer: the play loop polls this inside select!, and a cancelled read
		// must leave nothing half written in self.buf
		let mut tmp = [0u8; 1 << 14];
		let n = self.r.read(&mut tmp).await?;
		if n == 0 {
			return Err(io::ErrorKind::UnexpectedEof.into());
		}
		if let Some(c) = &mut self.cipher {
			c.decrypt(&mut tmp[..n]);
		}
		self.buf.extend_from_slice(&tmp[..n]);
		Ok(())
	}

	/// The next packet with framing and compression removed: VarInt id and fields.
	pub(crate) async fn next(&mut self) -> io::Result<Vec<u8>> {
		loop {
			let pending = &self.buf[self.start..];
			if let Some((len, n)) = peek_varint(pending).map_err(io::Error::other)? {
				if len < 0 || len as usize > MAX_PACKET {
					return Err(io::Error::other(format!("packet length {len}")));
				}
				let len = len as usize;
				if pending.len() >= n + len {
					let body = pending[n..n + len].to_vec();
					self.start += n + len;
					return self.decompress(body);
				}
			}
			self.fill().await?;
		}
	}

	fn decompress(&self, body: Vec<u8>) -> io::Result<Vec<u8>> {
		if self.threshold.is_none() {
			return Ok(body);
		}
		let (data_len, n) = peek_varint(&body).map_err(io::Error::other)?.ok_or_else(|| io::Error::other("empty compressed packet"))?;
		if data_len == 0 {
			return Ok(body[n..].to_vec());
		}
		if data_len < 0 || data_len as usize > MAX_PACKET {
			return Err(io::Error::other(format!("decompressed length {data_len}")));
		}
		let mut out = Vec::with_capacity(data_len as usize);
		ZlibDecoder::new(&body[n..]).take(data_len as u64).read_to_end(&mut out)?;
		if out.len() != data_len as usize {
			return Err(io::Error::other("decompressed length mismatch"));
		}
		Ok(out)
	}
}

fn zlib(data: &[u8]) -> Vec<u8> {
	let mut e = ZlibEncoder::new(Vec::with_capacity(data.len() / 4 + 64), Compression::fast());
	e.write_all(data).unwrap();
	e.finish().unwrap()
}

fn frame_into(out: &mut Vec<u8>, payload: &[u8], cached: Option<&std::sync::OnceLock<Vec<u8>>>, threshold: Option<usize>) {
	match threshold {
		None => {
			put_varint(out, payload.len() as i32);
			out.extend_from_slice(payload);
		}
		Some(t) if payload.len() < t => {
			put_varint(out, payload.len() as i32 + 1);
			out.push(0);
			out.extend_from_slice(payload);
		}
		Some(_) => {
			let owned;
			let z: &[u8] = match cached {
				Some(c) => c.get_or_init(|| zlib(payload)),
				None => {
					owned = zlib(payload);
					&owned
				}
			};
			let dl = payload.len() as i32;
			put_varint(out, (proto::varint_len(dl) + z.len()) as i32);
			put_varint(out, dl);
			out.extend_from_slice(z);
		}
	}
}

async fn writer<W: AsyncWrite + Unpin>(mut w: W, mut rx: UnboundedReceiver<Out>) {
	let mut threshold = None;
	let mut cipher: Option<Cfb8> = None;
	let mut format = ChunkFormat::V1_12;
	let mut buf = Vec::with_capacity(1 << 16);
	'outer: while let Some(first) = rx.recv().await {
		let mut next = Some(first);
		// batch whatever is queued into one write
		while let Some(msg) = next.take() {
			let mark = buf.len();
			match msg {
				Out::Packet(p) => frame_into(&mut buf, &p, None, threshold),
				Out::Chunk(c) => {
					for f in chunk::frames_as(&c, format).iter() {
						frame_into(&mut buf, &f.payload, Some(&f.compressed), threshold);
					}
				}
				Out::Raw(b) => buf.extend_from_slice(&b),
				Out::Compression(t) => threshold = Some(t),
				Out::Encryption(k) => cipher = Some(Cfb8::new(&k)),
				Out::Format(f) => format = f,
				Out::Close => {
					if let Some(c) = &mut cipher {
						c.encrypt(&mut buf[mark..]);
					}
					let _ = w.write_all(&buf).await;
					break 'outer;
				}
			}
			if let Some(c) = &mut cipher {
				c.encrypt(&mut buf[mark..]);
			}
			if buf.len() < (1 << 20) {
				next = rx.try_recv().ok();
			}
		}
		if w.write_all(&buf).await.is_err() {
			break;
		}
		buf.clear();
	}
	let _ = w.flush().await;
	let _ = w.shutdown().await;
}

async fn connection<R, W>(shared: Arc<Shared>, r: R, w: W, addr: SocketAddr) -> io::Result<()>
where
	R: AsyncRead + Unpin + Send + 'static,
	W: AsyncWrite + Unpin + Send + 'static,
{
	let (tx, rx) = unbounded_channel();
	let writer_task = tokio::spawn(writer(w, rx));
	let mut reader = PacketReader::new(r);
	let res = handle(&shared, &mut reader, &tx, addr).await;
	let _ = tx.send(Out::Close);
	drop(tx);
	let _ = writer_task.await;
	res
}

fn legacy_ping<R: AsyncRead + Unpin>(shared: &Shared, reader: &mut PacketReader<R>, tx: &OutTx) -> io::Result<()> {
	// 1.4 to 1.6 server list ping: answer with the kick packet that carries version, MOTD and counts
	let s = format!(
		"\u{a7}1\0{}\0{}\0{}\0{}\0{}",
		127,
		version::RANGE_NAME,
		shared.config.motd,
		shared.online.load(Ordering::Relaxed),
		shared.config.max_players
	);
	let units: Vec<u16> = s.encode_utf16().collect();
	let mut raw = vec![0xFF];
	raw.extend_from_slice(&(units.len() as u16).to_be_bytes());
	for u in units {
		raw.extend_from_slice(&u.to_be_bytes());
	}
	reader.buf.clear();
	let _ = tx.send(Out::Raw(raw));
	Ok(())
}

async fn handle<R: AsyncRead + Unpin>(shared: &Arc<Shared>, reader: &mut PacketReader<R>, tx: &OutTx, addr: SocketAddr) -> io::Result<()> {
	reader.fill().await?;
	if reader.buf.first() == Some(&0xFE) {
		return legacy_ping(shared, reader, tx);
	}
	let hs = reader.next().await?;
	let mut r = Reader::new(&hs);
	let bad = |e: proto::ProtoError| io::Error::other(e.0);
	if r.varint().map_err(bad)? != 0 {
		return Err(io::Error::other("first packet is not a handshake"));
	}
	let protocol = r.varint().map_err(bad)?;
	let _host = r.string(255).map_err(bad)?;
	let _port = r.u16().map_err(bad)?;
	match r.varint().map_err(bad)? {
		1 => status(shared, reader, tx, protocol).await,
		2 => login(shared, reader, tx, protocol, addr).await,
		n => Err(io::Error::other(format!("handshake asks for state {n}"))),
	}
}

async fn status<R: AsyncRead + Unpin>(shared: &Shared, reader: &mut PacketReader<R>, tx: &OutTx, protocol: i32) -> io::Result<()> {
	// a supported client sees its own version, so the server list shows it as compatible; any
	// other is told the range and shown as incompatible
	let modern = crate::mcdata::JAVA_VERSIONS.iter().find(|(p, _)| *p == protocol);
	let (vname, vproto) = match (version::lookup(protocol), modern) {
		(Some(v), _) => (v.name, v.protocol),
		(None, Some((p, n))) => (*n, *p),
		(None, None) => (version::RANGE_NAME, PROTOCOL_VERSION),
	};
	for _ in 0..2 {
		let p = reader.next().await?;
		let mut r = Reader::new(&p);
		match r.varint().map_err(|e| io::Error::other(e.0))? {
			0 => {
				let sample: Vec<serde_json::Value> = shared
					.sample
					.lock()
					.unwrap()
					.iter()
					.take(12)
					.map(|(name, uuid)| serde_json::json!({ "name": name, "id": proto::uuid_string(*uuid) }))
					.collect();
				let json = serde_json::json!({
					"version": { "name": vname, "protocol": vproto },
					"players": { "max": shared.config.max_players, "online": shared.online.load(Ordering::Relaxed), "sample": sample },
					"description": { "text": shared.config.motd },
				});
				let _ = tx.send(Out::Packet(Packet::new(0x00).chat(&json).build()));
			}
			1 => {
				let v = r.i64().map_err(|e| io::Error::other(e.0))?;
				let _ = tx.send(Out::Packet(Packet::new(0x01).i64(v).build()));
				return Ok(());
			}
			_ => return Err(io::Error::other("unexpected status packet")),
		}
	}
	Ok(())
}

fn unsupported_message(protocol: i32) -> String {
	let names: Vec<&str> = version::SUPPORTED.iter().map(|v| v.name).chain(crate::mcdata::JAVA_VERSIONS.iter().map(|(_, n)| *n)).collect();
	format!("This server accepts Minecraft {} ({}); your client speaks protocol {protocol}.", version::RANGE_NAME, names.join(", "))
}

fn login_disconnect(tx: &OutTx, msg: &str) -> io::Error {
	let _ = tx.send(Out::Packet(Packet::new(0x00).chat(&chat_text(msg)).build()));
	io::Error::other(format!("login refused: {msg}"))
}

fn valid_name(name: &str) -> bool {
	(1..=16).contains(&name.len()) && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

async fn login<R: AsyncRead + Unpin>(shared: &Arc<Shared>, reader: &mut PacketReader<R>, tx: &OutTx, protocol: i32, addr: SocketAddr) -> io::Result<()> {
	let p = reader.next().await?;
	let mut r = Reader::new(&p);
	if r.varint().ok() != Some(0) {
		return Err(io::Error::other("expected Login Start"));
	}
	let name = r.string(16).map_err(|e| io::Error::other(e.0))?;
	let legacy = version::lookup(protocol);
	let modern = if legacy.is_none() { crate::mcdata::java(protocol) } else { None };
	if legacy.is_none() && modern.is_none() {
		return Err(login_disconnect(tx, &unsupported_message(protocol)));
	}
	if !valid_name(&name) {
		return Err(login_disconnect(tx, "Invalid player name"));
	}
	if shared.online.load(Ordering::Relaxed) >= shared.config.max_players {
		return Err(login_disconnect(tx, "The server is full!"));
	}
	let must_auth = match shared.config.auth {
		AuthMode::Offline => false,
		AuthMode::Online => true,
		AuthMode::Hybrid => {
			let n = name.clone();
			tokio::task::spawn_blocking(move || auth::name_is_premium(&n)).await.ok().flatten().unwrap_or(false)
		}
	};
	let (uuid, name, properties) = if must_auth {
		let key = shared.key.as_ref().expect("server key exists when auth is not offline");
		let verify: [u8; 4] = rand::random();
		let req = Packet::new(0x01).string("").prefixed(&key.public_der).prefixed(&verify);
		// 1.20.5 added "should authenticate" at the end
		let req = if protocol >= 766 { req.bool(true) } else { req };
		let _ = tx.send(Out::Packet(req.build()));
		let p = reader.next().await?;
		let mut r = Reader::new(&p);
		if r.varint().ok() != Some(1) {
			return Err(io::Error::other("expected Encryption Response"));
		}
		let secret_enc = r.prefixed(256).map_err(|e| io::Error::other(e.0))?.to_vec();
		let verify_enc = r.prefixed(256).map_err(|e| io::Error::other(e.0))?.to_vec();
		let secret = key.decrypt(&secret_enc).filter(|s| s.len() == 16).ok_or_else(|| io::Error::other("bad shared secret"))?;
		if key.decrypt(&verify_enc).as_deref() != Some(&verify[..]) {
			return Err(io::Error::other("verify token mismatch"));
		}
		let secret: [u8; 16] = secret.try_into().unwrap();
		reader.enable_encryption(&secret);
		let _ = tx.send(Out::Encryption(secret));
		let hash = auth::minecraft_digest(&[b"", &secret, &key.public_der]);
		let n = name.clone();
		let profile = tokio::task::spawn_blocking(move || auth::has_joined(&n, &hash)).await.map_err(io::Error::other)?;
		match profile {
			Ok(pr) => (pr.uuid, pr.name, pr.properties),
			Err(e) => {
				let why = if shared.config.auth == AuthMode::Hybrid {
					format!("{name} is a premium Minecraft name, so it must log in with that account ({e}). Pick another name to play offline.")
				} else {
					format!("Failed to verify username ({e})")
				};
				return Err(login_disconnect(tx, &why));
			}
		}
	} else {
		(auth::offline_uuid(&name), name, Vec::new())
	};
	if let Some(t) = shared.config.compression {
		let _ = tx.send(Out::Packet(Packet::new(0x03).varint(t as i32).build()));
		let _ = tx.send(Out::Compression(t));
		reader.threshold = Some(t);
	}
	let Some(ver) = legacy else {
		return crate::modern::session(shared, reader, tx, modern.unwrap(), uuid, name, properties, addr, must_auth).await;
	};
	let _ = tx.send(Out::Packet(Packet::new(0x02).string(&proto::uuid_string(uuid)).string(&name).build()));
	let _ = tx.send(Out::Format(ver.chunk));
	let conn = shared.next_conn.fetch_add(1, Ordering::Relaxed);
	eprintln!(
		"vibe-mc: {name} ({}) joined from {addr} with Minecraft {} (protocol {protocol}){}",
		proto::uuid_string(uuid),
		ver.name,
		if must_auth { ", authenticated" } else { ", offline" }
	);
	let teleport = Arc::new(Mutex::new(None));
	let sink = NetSink::new(tx.clone(), ver, teleport.clone());
	shared.send(Event::Join { conn, name, uuid, properties, sink: Box::new(sink) });
	let res = play(shared, reader, tx, conn, ver, &teleport).await;
	shared.send(Event::Leave { conn });
	res
}

enum Parsed {
	Input(Input),
	KeepAlive(i64),
}

/// Reads one play packet of version `v` into the 1.12.2 model. A 1.8 client has no Teleport
/// Confirm; its echo of a teleport's position confirms it instead, so the core sees the same
/// sequence from every version.
fn parse_play(v: &Version, p: &[u8], teleport: &Mutex<Option<PendingTeleport>>) -> proto::Result<Vec<Parsed>> {
	let mut r = Reader::new(p);
	let id = r.varint()?;
	let Some(kind) = usize::try_from(id).ok().and_then(|i| v.sb.get(i).copied().flatten()) else { return Ok(Vec::new()) };
	let old = v.is_1_8();
	let one = |i: Input| Ok(vec![Parsed::Input(i)]);
	match kind {
		Sb::TeleportConfirm => one(Input::TeleportConfirm(r.varint()?)),
		Sb::Chat => one(Input::Chat(r.string(v.chat_max())?)),
		Sb::ClientStatus => match r.varint()? {
			0 => one(Input::Respawn),
			_ => Ok(Vec::new()),
		},
		Sb::Settings => {
			let _locale = r.string(16)?;
			one(Input::ViewDistance(r.i8()? as i32))
		}
		Sb::Click => {
			let window = r.u8()?;
			let slot = r.i16()?;
			let button = r.i8()?;
			let action = r.i16()?;
			let mode = if old { r.i8()? as i32 } else { r.varint()? };
			one(Input::Click { window, slot, button, action, mode })
		}
		Sb::CloseWindow => one(Input::CloseWindow),
		Sb::KeepAlive => Ok(vec![Parsed::KeepAlive(if v.long_keep_alive() { r.i64()? } else { r.varint()? as i64 })]),
		Sb::Ground => one(Input::Ground(r.bool()?)),
		Sb::Position => one(Input::Move { x: r.f64()?, y: r.f64()?, z: r.f64()?, on_ground: r.bool()? }),
		Sb::PositionLook => {
			let (x, y, z) = (r.f64()?, r.f64()?, r.f64()?);
			let mv = Parsed::Input(Input::MoveLook { x, y, z, yaw: r.f32()?, pitch: r.f32()?, on_ground: r.bool()? });
			if old {
				let mut t = teleport.lock().unwrap();
				if let Some(pt) = *t
					&& (pt.x - x).abs() < 1e-3
					&& (pt.y - y).abs() < 1e-3
					&& (pt.z - z).abs() < 1e-3
				{
					*t = None;
					return Ok(vec![Parsed::Input(Input::TeleportConfirm(pt.id)), mv]);
				}
			}
			Ok(vec![mv])
		}
		Sb::Look => one(Input::Look { yaw: r.f32()?, pitch: r.f32()?, on_ground: r.bool()? }),
		Sb::Dig => {
			let status = if old { r.i8()? as i32 } else { r.varint()? };
			let pos = r.pos()?;
			let _face = r.i8()?;
			one(Input::Dig { status, pos })
		}
		Sb::EntityAction => {
			let _eid = r.varint()?;
			match r.varint()? {
				0 => one(Input::Sneak(true)),
				1 => one(Input::Sneak(false)),
				_ => Ok(Vec::new()),
			}
		}
		Sb::HeldItem => one(Input::HeldItem(r.i16()?)),
		Sb::Creative => one(Input::Creative { slot: r.i16()?, item: r.slot()? }),
		Sb::Swing => one(Input::Swing { offhand: !old && r.varint()? == 1 }),
		Sb::Place => {
			let pos = r.pos()?;
			if old {
				// face 255 at (-1, -1, -1) is 1.8's use-item, not a placement
				let face = r.u8()?;
				if face == 255 {
					return Ok(Vec::new());
				}
				one(Input::Place { pos, face: face as i32, offhand: false })
			} else {
				let face = r.varint()?;
				one(Input::Place { pos, face, offhand: r.varint()? == 1 })
			}
		}
	}
}

const KEEPALIVE_EVERY: Duration = Duration::from_secs(15);
const KEEPALIVE_TIMEOUT: Duration = Duration::from_secs(30);

/// Reads play packets for the game thread. Keep alive is answered here: it is a property of the
/// connection, and the game never sees it.
async fn play<R: AsyncRead + Unpin>(shared: &Shared, reader: &mut PacketReader<R>, tx: &OutTx, conn: u64, v: &'static Version, teleport: &Mutex<Option<PendingTeleport>>) -> io::Result<()> {
	let mut timer = tokio::time::interval(KEEPALIVE_EVERY);
	timer.tick().await;
	let mut outstanding: Option<(i64, std::time::Instant)> = None;
	loop {
		let p = tokio::select! {
			p = reader.next() => p?,
			_ = timer.tick() => {
				match outstanding {
					Some((_, at)) if at.elapsed() > KEEPALIVE_TIMEOUT => {
						let _ = tx.send(Out::Packet(Packet::new(v.cb.disconnect).chat(&chat_text("Timed out")).build()));
						return Err(io::Error::other("keep alive timed out"));
					}
					Some(_) => {}
					None => {
						let ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0);
						// before 1.12.2 the id is a VarInt, so it has to fit in an i32
						let id = if v.long_keep_alive() { ms } else { ms & 0x7FFF_FFFF };
						let p = Packet::new(v.cb.keep_alive);
						let p = if v.long_keep_alive() { p.i64(id) } else { p.varint(id as i32) };
						outstanding = Some((id, std::time::Instant::now()));
						let _ = tx.send(Out::Packet(p.build()));
					}
				}
				continue;
			}
		};
		match parse_play(v, &p, teleport) {
			Ok(parsed) => {
				for x in parsed {
					match x {
						Parsed::Input(input) => shared.send(Event::Input { conn, input }),
						Parsed::KeepAlive(k) => {
							if matches!(outstanding, Some((id, _)) if id == k) {
								outstanding = None;
							}
						}
					}
				}
			}
			Err(e) => return Err(io::Error::other(format!("bad play packet 0x{:02X}: {e}", p.first().copied().unwrap_or(0)))),
		}
	}
}

/// Where the server stands on a Wisp virtual LAN, for the host's own chat line.
pub struct VlanHosting {
	pub vip: std::net::Ipv4Addr,
	pub port: u16,
}

/// Hosts the server on a Wisp virtual LAN: joins `room` ("" is the public lobby), listens on TCP
/// `port` of the assigned vIP, announces the server as a service whose TXT carries game, version,
/// protocol, MOTD and player counts, keeps the counts current, and sends Minecraft's own LAN
/// announcement to 224.0.2.60:4445 every 1.5 s so vanilla LAN discovery finds it too. With
/// `bedrock` (a UDP port and the Bedrock server's input) the same vIP also listens on that UDP
/// port, announces a second service for Bedrock, and hands every datagram to the Bedrock server,
/// broadcasts included, so a Bedrock client's LAN ping to 255.255.255.255:19132 finds it.
pub async fn serve_vlan(shared: Arc<Shared>, url: String, room: String, name: String, key: [u8; 16], port: u16, bedrock: Option<(u16, crate::bedrock::BedrockTx)>) -> io::Result<()> {
	use crate::bedrock::{BedrockIn, PeerId, Reply};
	use crate::vlan::{self, PROTO_TCP, PROTO_UDP, Vlan, VlanEvent};
	let mut v = Vlan::join(&url, &room, &name, key).await?;
	eprintln!(
		"vibe-mc: on the virtual LAN of {url} as {name}: {}:{port} (network {}/{}), member {}",
		v.assign.vip, v.assign.prefix, v.assign.prefix_len, v.assign.member_id
	);
	v.listen(PROTO_TCP, port);
	if let Some((bport, _)) = &bedrock {
		v.listen(PROTO_UDP, *bport);
		eprintln!("vibe-mc: Bedrock on the virtual LAN at {}:{bport} (UDP)", v.assign.vip);
	}
	let bedrock_txt = |s: &Shared| {
		vlan::encode_txt(&[
			("game", "minecraft".into()),
			("edition", "bedrock".into()),
			("version", crate::mcdata::BEDROCK_VERSION.into()),
			("protocol", crate::mcdata::BEDROCK_PROTOCOL.to_string()),
			("motd", s.config.motd.clone()),
			("players", s.online.load(Ordering::Relaxed).to_string()),
			("max", s.config.max_players.to_string()),
		])
	};
	let txt = |s: &Shared| {
		vlan::encode_txt(&[
			("game", "minecraft".into()),
			("edition", "java".into()),
			("version", "1.8-1.21.11".into()),
			("protocol", PROTOCOL_VERSION.to_string()),
			("protocols", format!("{},{}", version::protocol_list(), crate::mcdata::JAVA_VERSIONS.iter().map(|(p, _)| p.to_string()).collect::<Vec<_>>().join(","))),
			("motd", s.config.motd.clone()),
			("players", s.online.load(Ordering::Relaxed).to_string()),
			("max", s.config.max_players.to_string()),
		])
	};
	let announced = shared.online.load(Ordering::Relaxed);
	v.announce(1, PROTO_TCP, port, &shared.config.motd, &txt(&shared));
	if let Some((bport, _)) = &bedrock {
		v.announce(2, PROTO_UDP, *bport, &shared.config.motd, &bedrock_txt(&shared));
	}
	let lan = v.connect(PROTO_UDP, vlan::MC_LAN_GROUP, vlan::MC_LAN_PORT).await?;
	let ad = format!("[MOTD]{}[/MOTD][AD]{port}[/AD]", shared.config.motd);
	let mut beacon = tokio::time::interval(Duration::from_millis(1500));
	let mut last = announced;
	loop {
		tokio::select! {
			_ = beacon.tick() => {
				lan.send(ad.clone().into_bytes());
				// the relay allows 60 announces a minute; at most one per beacon stays far under it
				let now = shared.online.load(Ordering::Relaxed);
				if now != last {
					last = now;
					v.announce(1, PROTO_TCP, port, &shared.config.motd, &txt(&shared));
					if let Some((bport, _)) = &bedrock {
						v.announce(2, PROTO_UDP, *bport, &shared.config.motd, &bedrock_txt(&shared));
					}
				}
			}
			ev = v.events.recv() => match ev {
				Some(VlanEvent::Accept(a)) if a.proto == PROTO_TCP && a.dst.1 == port => {
					let addr = SocketAddr::from((a.src.0, a.src.1));
					let io = a.stream.into_io();
					let shared = shared.clone();
					tokio::spawn(async move {
						let (r, w) = tokio::io::split(io);
						if let Err(e) = connection(shared, r, w, addr).await {
							if e.kind() != io::ErrorKind::UnexpectedEof {
								eprintln!("vibe-mc: vLAN {addr}: {e}");
							}
						}
					});
				}
				Some(VlanEvent::Accept(mut a)) if a.proto == PROTO_UDP && bedrock.as_ref().is_some_and(|(bp, _)| *bp == a.dst.1) => {
					let tx = bedrock.as_ref().unwrap().1.clone();
					let from = SocketAddr::from((a.src.0, a.src.1));
					let peer = PeerId::Vlan(a.stream.id);
					let reply = Reply::Vlan(a.stream.sender());
					tokio::spawn(async move {
						while let Some(data) = a.stream.recv().await {
							let _ = tx.try_send(BedrockIn::Datagram { peer, from, data, reply: reply.clone() });
						}
						let _ = tx.send(BedrockIn::Closed(peer)).await;
					});
				}
				Some(VlanEvent::Accept(a)) => a.stream.close(),
				Some(VlanEvent::Refused { op, reason }) => eprintln!("vibe-mc: relay refused vLAN op 0x{op:02X} (0x{reason:02X})"),
				Some(VlanEvent::Left { reason }) => return Err(io::Error::other(format!("left the virtual LAN (reason 0x{reason:02X})"))),
				Some(_) => {}
				None => return Err(io::Error::other("virtual LAN session ended")),
			}
		}
	}
}
