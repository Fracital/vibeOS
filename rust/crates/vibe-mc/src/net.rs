//! Connections: one tokio task reads and parses, one writes (compression and encryption run there,
//! so they spread over the runtime's worker threads). The same port takes raw TCP, which is what
//! a Wisp relay opens, and WebSocket upgrades from browsers: a connection whose first bytes are
//! "GET " cannot be a Minecraft handshake, whose second byte is packet id 0.

use std::io::{self, Read, Write};
use std::net::SocketAddr;
use std::sync::Arc;
use std::sync::atomic::{AtomicI32, AtomicUsize, Ordering};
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

use crate::auth::{self, AuthMode, Cfb8, ServerKey};
use crate::proto::{self, BlockPos, PROTOCOL_VERSION, Packet, Reader, Slot, VERSION_NAME, peek_varint, put_varint};
use crate::world::Frame;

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
	next_id: AtomicI32,
}

impl Shared {
	pub fn new(config: Config, game: mpsc::Sender<Event>) -> Arc<Self> {
		let key = (config.auth != AuthMode::Offline).then(ServerKey::generate);
		Arc::new(Shared { config, key, online: AtomicUsize::new(0), sample: Mutex::new(Vec::new()), game: Mutex::new(game), next_id: AtomicI32::new(1) })
	}

	fn send(&self, ev: Event) {
		let _ = self.game.lock().unwrap().send(ev);
	}
}

pub enum Out {
	Packet(Vec<u8>),
	Shared(Arc<Frame>),
	/// bytes written as they are, without packet framing (the legacy ping answer)
	Raw(Vec<u8>),
	Compression(usize),
	Encryption([u8; 16]),
	Close,
}

pub type OutTx = UnboundedSender<Out>;

/// What a playing connection tells the game thread.
pub enum Event {
	Join { id: i32, name: String, uuid: u128, properties: Vec<(String, String, Option<String>)>, out: OutTx },
	Play { id: i32, p: Play },
	Leave { id: i32 },
}

#[derive(Debug)]
pub enum Play {
	TeleportConfirm(i32),
	Chat(String),
	Settings { view_distance: i8 },
	KeepAlive(i64),
	Move { x: f64, y: f64, z: f64, on_ground: bool },
	MoveLook { x: f64, y: f64, z: f64, yaw: f32, pitch: f32, on_ground: bool },
	Look { yaw: f32, pitch: f32, on_ground: bool },
	Ground(bool),
	Dig { status: i32, pos: BlockPos, face: i8 },
	Place { pos: BlockPos, face: i32, hand: i32 },
	HeldItem(i16),
	Creative { slot: i16, item: Slot },
	Swing(i32),
	Click { window: u8, slot: i16, button: i8, action: i16, mode: i32 },
	CloseWindow(u8),
	ClientStatus(i32),
	EntityAction(i32),
}

fn chat_text(s: &str) -> serde_json::Value {
	serde_json::json!({ "text": s })
}

pub async fn serve(shared: Arc<Shared>) -> io::Result<()> {
	let listener = TcpListener::bind(shared.config.bind).await?;
	eprintln!("vibe-mc: listening on {} (Minecraft {VERSION_NAME}, protocol {PROTOCOL_VERSION}, TCP and WebSocket)", shared.config.bind);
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

struct PacketReader<R> {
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
		let old = self.buf.len();
		self.buf.resize(old + (1 << 14), 0);
		let n = self.r.read(&mut self.buf[old..]).await?;
		self.buf.truncate(old + n);
		if n == 0 {
			return Err(io::ErrorKind::UnexpectedEof.into());
		}
		if let Some(c) = &mut self.cipher {
			c.decrypt(&mut self.buf[old..]);
		}
		Ok(())
	}

	/// The next packet with framing and compression removed: VarInt id and fields.
	async fn next(&mut self) -> io::Result<Vec<u8>> {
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
	let mut buf = Vec::with_capacity(1 << 16);
	'outer: while let Some(first) = rx.recv().await {
		let mut next = Some(first);
		// batch whatever is queued into one write
		while let Some(msg) = next.take() {
			let mark = buf.len();
			match msg {
				Out::Packet(p) => frame_into(&mut buf, &p, None, threshold),
				Out::Shared(f) => frame_into(&mut buf, &f.payload, Some(&f.compressed), threshold),
				Out::Raw(b) => buf.extend_from_slice(&b),
				Out::Compression(t) => threshold = Some(t),
				Out::Encryption(k) => cipher = Some(Cfb8::new(&k)),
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
		VERSION_NAME,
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
		1 => status(shared, reader, tx).await,
		2 => login(shared, reader, tx, protocol, addr).await,
		n => Err(io::Error::other(format!("handshake asks for state {n}"))),
	}
}

async fn status<R: AsyncRead + Unpin>(shared: &Shared, reader: &mut PacketReader<R>, tx: &OutTx) -> io::Result<()> {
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
					"version": { "name": VERSION_NAME, "protocol": PROTOCOL_VERSION },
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
	if protocol != PROTOCOL_VERSION {
		return Err(login_disconnect(tx, &format!("This server runs Minecraft {VERSION_NAME} (protocol {PROTOCOL_VERSION}); your client speaks protocol {protocol}.")));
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
		let _ = tx.send(Out::Packet(Packet::new(0x01).string("").prefixed(&key.public_der).prefixed(&verify).build()));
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
	let _ = tx.send(Out::Packet(Packet::new(0x02).string(&proto::uuid_string(uuid)).string(&name).build()));
	let id = shared.next_id.fetch_add(1, Ordering::Relaxed);
	eprintln!("vibe-mc: {name} ({}) joined from {addr}{}", proto::uuid_string(uuid), if must_auth { ", authenticated" } else { ", offline" });
	shared.send(Event::Join { id, name, uuid, properties, out: tx.clone() });
	let res = play(shared, reader, id).await;
	shared.send(Event::Leave { id });
	res
}

fn parse_play(p: &[u8]) -> proto::Result<Option<Play>> {
	let mut r = Reader::new(p);
	let id = r.varint()?;
	Ok(Some(match id {
		0x00 => Play::TeleportConfirm(r.varint()?),
		0x02 => Play::Chat(r.string(256)?),
		0x03 => Play::ClientStatus(r.varint()?),
		0x04 => {
			let _locale = r.string(16)?;
			Play::Settings { view_distance: r.i8()? }
		}
		0x07 => {
			let window = r.u8()?;
			let slot = r.i16()?;
			let button = r.i8()?;
			let action = r.i16()?;
			let mode = r.varint()?;
			Play::Click { window, slot, button, action, mode }
		}
		0x08 => Play::CloseWindow(r.u8()?),
		0x0B => Play::KeepAlive(r.i64()?),
		0x0C => Play::Ground(r.bool()?),
		0x0D => Play::Move { x: r.f64()?, y: r.f64()?, z: r.f64()?, on_ground: r.bool()? },
		0x0E => Play::MoveLook { x: r.f64()?, y: r.f64()?, z: r.f64()?, yaw: r.f32()?, pitch: r.f32()?, on_ground: r.bool()? },
		0x0F => Play::Look { yaw: r.f32()?, pitch: r.f32()?, on_ground: r.bool()? },
		0x14 => Play::Dig { status: r.varint()?, pos: r.pos()?, face: r.i8()? },
		0x15 => {
			let _eid = r.varint()?;
			Play::EntityAction(r.varint()?)
		}
		0x1A => Play::HeldItem(r.i16()?),
		0x1B => Play::Creative { slot: r.i16()?, item: r.slot()? },
		0x1D => Play::Swing(r.varint()?),
		0x1F => Play::Place { pos: r.pos()?, face: r.varint()?, hand: r.varint()? },
		_ => return Ok(None),
	}))
}

async fn play<R: AsyncRead + Unpin>(shared: &Shared, reader: &mut PacketReader<R>, id: i32) -> io::Result<()> {
	loop {
		let p = reader.next().await?;
		match parse_play(&p) {
			Ok(Some(play)) => shared.send(Event::Play { id, p: play }),
			Ok(None) => {}
			Err(e) => return Err(io::Error::other(format!("bad play packet 0x{:02X}: {e}", p.first().copied().unwrap_or(0)))),
		}
	}
}
