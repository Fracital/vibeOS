//! Headless Java Edition client for testing servers: server list ping, offline login, chunk
//! reception and decoding, walking, and block breaking and placing, as any of protocols 47
//! (1.8.x), 107 to 110 (1.9.x), 210 (1.10.x), 315 and 316 (1.11.x), 338 and 340 (1.12.x), and
//! 754 (1.16.5), 763 (1.20.1), 765 (1.20.4), 766 (1.20.6), 767 (1.21.1), 769 (1.21.4) and 774
//! (1.21.11) through the generated protocol tables, with `--protocol N` (340 by default).
//!
//! ```text
//! cargo run --release -p vibe-mc-net --example bot -- ping tcp://127.0.0.1:25565
//! cargo run --release -p vibe-mc-net --example bot -- join ws://127.0.0.1:25565 --name Alice --walk 40 --build
//! cargo run --release -p vibe-mc-net --example bot -- ping wisp+wss://wisp.baby/play.example.net:25565
//! ```
//!
//! Transports: `tcp://host:port`, `ws://host:port` (raw stream bytes in binary WebSocket
//! messages, what vibe-mc accepts), `wisp+wss://relay/host:port` (a TCP stream opened through
//! a Wisp v1 relay) and `vlan+ws://relay/` (join the relay's virtual LAN lobby, find a Minecraft
//! server among the announced services or by its LAN broadcast to 224.0.2.60:4445, and connect
//! to its vIP). `join` prints how many of each packet arrived; `--stay N` keeps the bot in
//! the world N seconds to watch other players.

use std::collections::BTreeMap;
use std::io::{self, Read};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use flate2::read::ZlibDecoder;
use futures_util::{SinkExt, StreamExt};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio_tungstenite::tungstenite::Message;
use vibe_mc_net::mcdata::JavaData;
use vibe_mc_net::proto::{BlockPos, Packet, Reader, peek_varint, put_varint};
use vibe_mc_net::protodef::V;

/// Microseconds since the Unix epoch, for `--trace` lines two bots on one host can line up.
fn now_us() -> u128 {
	SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_micros()).unwrap_or(0)
}

type BoxR = Box<dyn AsyncRead + Unpin + Send>;
type BoxW = Box<dyn AsyncWrite + Unpin + Send>;

fn split_host_port(s: &str) -> (String, u16) {
	match s.rsplit_once(':') {
		Some((h, p)) => (h.to_string(), p.parse().unwrap_or(25565)),
		None => (s.to_string(), 25565),
	}
}

/// Bridges a WebSocket into a byte stream through a duplex pipe; `wisp` wraps each direction in
/// Wisp v1 frames for stream 1.
async fn websocket_stream(url: &str, wisp_target: Option<(String, u16)>) -> io::Result<(BoxR, BoxW)> {
	// small Minecraft packets behind Nagle wait 40 ms for the peer's delayed ACK
	let (ws, _) = tokio_tungstenite::connect_async_with_config(url, None, true).await.map_err(|e| io::Error::other(format!("{url}: {e}")))?;
	let (mut sink, mut source) = ws.split();
	if let Some((host, port)) = &wisp_target {
		// CONNECT: type 1, stream 1, TCP, port (LE), host
		let mut f = vec![0x01, 1, 0, 0, 0, 0x01];
		f.extend_from_slice(&port.to_le_bytes());
		f.extend_from_slice(host.as_bytes());
		sink.send(Message::Binary(f.into())).await.map_err(io::Error::other)?;
	}
	let wisp = wisp_target.is_some();
	let (mine, theirs) = tokio::io::duplex(1 << 20);
	let (mut tr, mut tw) = tokio::io::split(theirs);
	tokio::spawn(async move {
		while let Some(Ok(msg)) = source.next().await {
			let Message::Binary(b) = msg else { continue };
			let data: &[u8] = if wisp {
				if b.len() < 5 {
					continue;
				}
				match b[0] {
					0x02 => &b[5..],
					0x04 => {
						eprintln!("wisp: stream closed, reason 0x{:02X}", b.get(5).copied().unwrap_or(0));
						break;
					}
					_ => continue,
				}
			} else {
				&b
			};
			if tw.write_all(data).await.is_err() {
				break;
			}
		}
		let _ = tw.shutdown().await;
	});
	tokio::spawn(async move {
		let mut buf = vec![0u8; 1 << 15];
		loop {
			let n = match tr.read(&mut buf).await {
				Ok(0) | Err(_) => break,
				Ok(n) => n,
			};
			let frame = if wisp {
				let mut f = vec![0x02, 1, 0, 0, 0];
				f.extend_from_slice(&buf[..n]);
				f
			} else {
				buf[..n].to_vec()
			};
			if sink.send(Message::Binary(frame.into())).await.is_err() {
				break;
			}
		}
	});
	let (r, w) = tokio::io::split(mine);
	Ok((Box::new(r), Box::new(w)))
}

async fn open(target: &str) -> io::Result<(BoxR, BoxW, String, u16)> {
	if let Some(rest) = target.strip_prefix("tcp://") {
		let (h, p) = split_host_port(rest);
		let s = tokio::net::TcpStream::connect((h.as_str(), p)).await?;
		s.set_nodelay(true)?;
		let (r, w) = s.into_split();
		return Ok((Box::new(r), Box::new(w), h, p));
	}
	if target.starts_with("ws://") || target.starts_with("wss://") {
		let hp = target.split("://").nth(1).unwrap().split('/').next().unwrap();
		let (h, p) = split_host_port(hp);
		let (r, w) = websocket_stream(target, None).await?;
		return Ok((r, w, h, p));
	}
	if let Some(rest) = target.strip_prefix("wisp+") {
		// wisp+wss://relay/host:port
		let scheme_end = rest.find("://").ok_or_else(|| io::Error::other("bad wisp URL"))? + 3;
		let path_at = rest[scheme_end..].find('/').ok_or_else(|| io::Error::other("wisp URL needs /host:port"))? + scheme_end;
		let relay = format!("{}/", &rest[..path_at]);
		let (h, p) = split_host_port(&rest[path_at + 1..]);
		let (r, w) = websocket_stream(&relay, Some((h.clone(), p))).await?;
		return Ok((r, w, h, p));
	}
	if let Some(relay) = target.strip_prefix("vlan+") {
		return open_vlan(relay).await;
	}
	Err(io::Error::other(format!("unknown transport in {target}")))
}

/// Joins the lobby of the relay's virtual LAN and connects to the first Minecraft server found.
async fn open_vlan(relay: &str) -> io::Result<(BoxR, BoxW, String, u16)> {
	use vibe_mc_net::vlan::{self, PROTO_TCP, PROTO_UDP, Vlan, VlanEvent};
	let t0 = Instant::now();
	let name = vlan::random_name();
	let mut v = Vlan::join(relay, "", &name, rand::random()).await?;
	println!("vlan: joined the lobby as {name}, vIP {} (network {}/{}) after {:.1} ms", v.assign.vip, v.assign.prefix, v.assign.prefix_len, t0.elapsed().as_secs_f64() * 1e3);
	v.listen(PROTO_UDP, vlan::MC_LAN_PORT);
	let mut found: Option<(std::net::Ipv4Addr, u16)> = None;
	let mut lan_seen = false;
	let deadline = Instant::now() + Duration::from_secs(10);
	while Instant::now() < deadline && !(found.is_some() && lan_seen) {
		let ev = match tokio::time::timeout(Duration::from_millis(200), v.events.recv()).await {
			Ok(Some(ev)) => ev,
			Ok(None) => return Err(io::Error::other("vLAN session ended")),
			Err(_) => continue,
		};
		match ev {
			VlanEvent::Peer { joined: true, peer } => println!("vlan: member {} {} at {}", peer.member_id, peer.name, peer.vip),
			VlanEvent::Service { up: true, service } if service.get("game") == Some("minecraft") && service.proto == PROTO_TCP => {
				let vip = v.peers.lock().unwrap().get(&service.member_id).map(|p| p.vip);
				println!(
					"vlan: service \"{}\" from member {} ({}): version {} protocol {}, {}/{} players, after {:.1} ms",
					service.name,
					service.member_id,
					vip.map(|i| i.to_string()).unwrap_or("?".into()),
					service.get("version").unwrap_or("?"),
					service.get("protocol").unwrap_or("?"),
					service.get("players").unwrap_or("?"),
					service.get("max").unwrap_or("?"),
					t0.elapsed().as_secs_f64() * 1e3
				);
				if let (None, Some(vip)) = (found, vip) {
					found = Some((vip, service.port));
				}
			}
			VlanEvent::Accept(mut a) if a.proto == PROTO_UDP => {
				if let Ok(Some(d)) = tokio::time::timeout(Duration::from_secs(3), a.stream.recv()).await {
					println!("vlan: LAN broadcast from {}:{} to {}:{}: {} after {:.1} ms", a.src.0, a.src.1, a.dst.0, a.dst.1, String::from_utf8_lossy(&d), t0.elapsed().as_secs_f64() * 1e3);
					lan_seen = true;
				}
			}
			VlanEvent::Synced => println!("vlan: synced after {:.1} ms", t0.elapsed().as_secs_f64() * 1e3),
			VlanEvent::Refused { op, reason } => println!("vlan: refused op 0x{op:02X} reason 0x{reason:02X}"),
			_ => {}
		}
	}
	let (vip, port) = found.ok_or_else(|| io::Error::other("no Minecraft server announced on the virtual LAN"))?;
	let t1 = Instant::now();
	let stream = v.connect(PROTO_TCP, vip, port).await?;
	println!("vlan: connected to {vip}:{port} in {:.1} ms", t1.elapsed().as_secs_f64() * 1e3);
	// the session's driver task keeps running after `v` goes out of scope only while its streams live
	std::mem::forget(v);
	let (r, w) = tokio::io::split(stream.into_io());
	Ok((Box::new(r), Box::new(w), vip.to_string(), port))
}

struct Conn {
	r: BoxR,
	w: BoxW,
	buf: Vec<u8>,
	threshold: Option<usize>,
}

impl Conn {
	async fn send(&mut self, payload: Vec<u8>) -> io::Result<()> {
		let mut out = Vec::new();
		match self.threshold {
			None => {
				put_varint(&mut out, payload.len() as i32);
				out.extend_from_slice(&payload);
			}
			Some(_) => {
				// below-threshold form for every packet: always valid for the receiver
				put_varint(&mut out, payload.len() as i32 + 1);
				out.push(0);
				out.extend_from_slice(&payload);
			}
		}
		self.w.write_all(&out).await
	}

	async fn recv(&mut self) -> io::Result<Vec<u8>> {
		loop {
			if let Some((len, n)) = peek_varint(&self.buf).map_err(io::Error::other)? {
				let len = len as usize;
				if self.buf.len() >= n + len {
					let body: Vec<u8> = self.buf[n..n + len].to_vec();
					self.buf.drain(..n + len);
					if self.threshold.is_none() {
						return Ok(body);
					}
					let (dl, m) = peek_varint(&body).map_err(io::Error::other)?.unwrap();
					if dl == 0 {
						return Ok(body[m..].to_vec());
					}
					let mut out = Vec::with_capacity(dl as usize);
					ZlibDecoder::new(&body[m..]).read_to_end(&mut out)?;
					return Ok(out);
				}
			}
			let mut tmp = [0u8; 1 << 15];
			let n = self.r.read(&mut tmp).await?;
			if n == 0 {
				return Err(io::ErrorKind::UnexpectedEof.into());
			}
			self.buf.extend_from_slice(&tmp[..n]);
		}
	}
}

async fn connect(target: &str, next_state: i32, protocol: i32) -> io::Result<Conn> {
	let (r, w, host, port) = open(target).await?;
	let mut c = Conn { r, w, buf: Vec::new(), threshold: None };
	c.send(Packet::new(0x00).varint(protocol).string(&host).u16(port).varint(next_state).build()).await?;
	Ok(c)
}

async fn ping(target: &str, protocol: i32) -> io::Result<()> {
	let t0 = Instant::now();
	let mut c = connect(target, 1, protocol).await?;
	c.send(Packet::new(0x00).build()).await?;
	let p = c.recv().await?;
	let mut r = Reader::new(&p);
	r.varint().map_err(io::Error::other)?;
	let json = r.string(1 << 16).map_err(io::Error::other)?;
	let t1 = Instant::now();
	c.send(Packet::new(0x01).i64(42).build()).await?;
	let p = c.recv().await?;
	let rtt = t1.elapsed();
	let v: serde_json::Value = serde_json::from_str(&json).unwrap_or_default();
	println!(
		"status: version {} (protocol {}), players {}/{}, ping {} ms, total {} ms, pong ok {}",
		v["version"]["name"],
		v["version"]["protocol"],
		v["players"]["online"],
		v["players"]["max"],
		rtt.as_millis(),
		t0.elapsed().as_millis(),
		p.len() == 9
	);
	println!("description: {}", v["description"]);
	Ok(())
}

/// Packet ids and layouts of one client version, written out here rather than taken from the
/// server's tables so a mistake in those shows up as a failed join.
struct Ver {
	protocol: i32,
	// clientbound
	keep_alive: i32,
	chat: i32,
	position: i32,
	spawn_player: i32,
	chunk: i32,
	block_change: i32,
	player_list: i32,
	disconnect: i32,
	teleport: i32,
	// serverbound
	s_keep_alive: i32,
	s_chat: i32,
	s_settings: i32,
	s_position: i32,
	s_position_look: i32,
	s_dig: i32,
	s_place: i32,
}

impl Ver {
	fn of(protocol: i32) -> Option<Ver> {
		let v = match protocol {
			47 => Ver { protocol, keep_alive: 0x00, chat: 0x02, position: 0x08, spawn_player: 0x0C, chunk: 0x21, block_change: 0x23, player_list: 0x38, disconnect: 0x40, teleport: 0x18, s_keep_alive: 0x00, s_chat: 0x01, s_settings: 0x15, s_position: 0x04, s_position_look: 0x06, s_dig: 0x07, s_place: 0x08 },
			107..=109 | 110 | 210 | 315 | 316 => Ver {
				protocol,
				keep_alive: 0x1F,
				chat: 0x0F,
				position: 0x2E,
				spawn_player: 0x05,
				chunk: 0x20,
				block_change: 0x0B,
				player_list: 0x2D,
				disconnect: 0x1A,
				teleport: if protocol < 110 { 0x4A } else { 0x49 },
				s_keep_alive: 0x0B,
				s_chat: 0x02,
				s_settings: 0x04,
				s_position: 0x0C,
				s_position_look: 0x0D,
				s_dig: 0x13,
				s_place: 0x1C,
			},
			338 | 340 => Ver { protocol, keep_alive: 0x1F, chat: 0x0F, position: 0x2F, spawn_player: 0x05, chunk: 0x20, block_change: 0x0B, player_list: 0x2E, disconnect: 0x1A, teleport: 0x4C, s_keep_alive: 0x0B, s_chat: 0x02, s_settings: 0x04, s_position: 0x0D, s_position_look: 0x0E, s_dig: 0x14, s_place: 0x1F },
			_ => return None,
		};
		Some(v)
	}

	fn old(&self) -> bool {
		self.protocol == 47
	}
}

/// The block state at (x, y, z) inside a Chunk Data packet's data, in the version's layout.
fn chunk_block(v: &Ver, mask: u32, data: &[u8], x: usize, y: usize, z: usize) -> Option<u16> {
	let sy = y >> 4;
	if mask & (1 << sy) == 0 {
		return Some(0);
	}
	let idx = ((y & 15) << 8) | (z << 4) | x;
	if v.old() {
		let nth = (mask & ((1 << sy) - 1)).count_ones() as usize;
		let at = nth * 8192 + idx * 2;
		return Some(u16::from_le_bytes([*data.get(at)?, *data.get(at + 1)?]));
	}
	let mut r = Reader::new(data);
	for s in 0..=sy {
		if mask & (1 << s) == 0 {
			continue;
		}
		let bits = r.u8().ok()? as usize;
		let plen = r.varint().ok()?;
		let palette: Vec<i32> = (0..plen).map(|_| r.varint().unwrap_or(0)).collect();
		let longs = r.varint().ok()? as usize;
		let packed: Vec<u64> = (0..longs).map(|_| r.i64().unwrap_or(0) as u64).collect();
		r.take(4096).ok()?;
		if s == sy {
			let bit = idx * bits;
			let (li, off) = (bit / 64, bit % 64);
			let mut val = packed.get(li)? >> off;
			if off + bits > 64 {
				val |= packed.get(li + 1)? << (64 - off);
			}
			let val = (val & ((1 << bits) - 1)) as i32;
			return Some(if bits <= 8 { *palette.get(val as usize)? as u16 } else { val as u16 });
		}
	}
	None
}

async fn join(target: &str, name: &str, protocol: i32, walk: u32, build: bool, stay: u64, trace: bool) -> io::Result<()> {
	let v = Ver::of(protocol).ok_or_else(|| io::Error::other(format!("the bot has no packet table for protocol {protocol}")))?;
	let t0 = Instant::now();
	let mut c = connect(target, 2, protocol).await?;
	c.send(Packet::new(0x00).string(name).build()).await?;
	loop {
		let p = c.recv().await?;
		let mut r = Reader::new(&p);
		match r.varint().map_err(io::Error::other)? {
			0x00 => return Err(io::Error::other(format!("disconnected during login: {}", r.string(1 << 16).unwrap_or_default()))),
			0x01 => return Err(io::Error::other("server is in online mode (Encryption Request); this bot logs in offline only")),
			0x02 => {
				let uuid = r.string(36).map_err(io::Error::other)?;
				println!("login success as {} ({uuid}) with protocol {protocol} after {:.1} ms", r.string(16).unwrap_or_default(), t0.elapsed().as_secs_f64() * 1e3);
				break;
			}
			0x03 => c.threshold = Some(r.varint().map_err(io::Error::other)? as usize),
			id => println!("login: unexpected packet 0x{id:02X}"),
		}
	}
	let settings = Packet::new(v.s_settings).string("en_us").i8(8);
	let settings = if v.old() { settings.i8(0).bool(true).u8(0x7F) } else { settings.varint(0).bool(true).u8(0x7F).varint(1) };
	c.send(settings.build()).await?;
	let mut counts: BTreeMap<u8, u32> = BTreeMap::new();
	let (mut x, mut y, mut z) = (0.0f64, 0.0f64, 0.0f64);
	let mut have_pos = false;
	let mut first_chunk_ms: Option<f64> = None;
	let mut last_chunk_ms = 0.0;
	let mut walked = 0u32;
	let mut built = !build;
	let mut last_step = Instant::now();
	let deadline = Instant::now() + Duration::from_secs(stay.max(5) + 10);
	let mut stay_until: Option<Instant> = None;
	while Instant::now() < deadline {
		let p = match tokio::time::timeout(Duration::from_millis(50), c.recv()).await {
			Ok(r) => r?,
			Err(_) => Vec::new(),
		};
		if !p.is_empty() {
			let mut r = Reader::new(&p);
			let id = r.varint().map_err(io::Error::other)?;
			*counts.entry(id as u8).or_default() += 1;
			if id == v.disconnect {
				return Err(io::Error::other(format!("kicked: {}", r.string(1 << 16).unwrap_or_default())));
			} else if id == v.keep_alive {
				let k = if v.protocol >= 340 { Packet::new(v.s_keep_alive).i64(r.i64().map_err(io::Error::other)?) } else { Packet::new(v.s_keep_alive).varint(r.varint().map_err(io::Error::other)?) };
				c.send(k.build()).await?;
			} else if id == v.chunk {
				if first_chunk_ms.is_none() {
					first_chunk_ms = Some(t0.elapsed().as_secs_f64() * 1e3);
				}
				last_chunk_ms = t0.elapsed().as_secs_f64() * 1e3;
				let (cx, cz) = (r.i32().unwrap(), r.i32().unwrap());
				let _full = r.bool().unwrap();
				let mask = if v.old() { r.u16().unwrap() as u32 } else { r.varint().unwrap() as u32 };
				let data = r.prefixed(1 << 21).map_err(io::Error::other)?;
				if (cx, cz) == (0, 0) {
					let column: Vec<String> = (0..6).map(|yy| chunk_block(&v, mask, data, 0, yy, 0).map(|s| format!("{}:{}", s >> 4, s & 15)).unwrap_or("?".into())).collect();
					println!("chunk (0, 0): section mask 0x{mask:04X}, {} data bytes, blocks at x 0 z 0 from y 0 up: {}", data.len(), column.join(" "));
				}
			} else if id == v.teleport && trace {
				let eid = r.varint().unwrap();
				println!("trace recv-teleport {eid} {} {}", if v.old() { r.i32().unwrap() as f64 / 32.0 } else { r.f64().unwrap() }, now_us());
			} else if id == v.position {
				x = r.f64().unwrap();
				y = r.f64().unwrap();
				z = r.f64().unwrap();
				let (yaw, pitch) = (r.f32().unwrap(), r.f32().unwrap());
				let _flags = r.u8().unwrap();
				if v.old() {
					println!("position ({x:.2}, {y:.2}, {z:.2})");
				} else {
					let tid = r.varint().unwrap();
					c.send(Packet::new(0x00).varint(tid).build()).await?;
					println!("position ({x:.2}, {y:.2}, {z:.2}) teleport {tid}");
				}
				c.send(Packet::new(v.s_position_look).f64(x).f64(y).f64(z).f32(yaw).f32(pitch).bool(true).build()).await?;
				have_pos = true;
			} else if id == v.block_change {
				let pos = r.pos().unwrap();
				let st = r.varint().unwrap();
				println!("block change at ({}, {}, {}) to state {st} ({}:{})", pos.x, pos.y, pos.z, st >> 4, st & 15);
				if trace {
					println!("trace recv-block {}", now_us());
				}
			} else if id == v.chat {
				println!("chat: {}", r.string(1 << 16).unwrap_or_default());
				if trace {
					println!("trace recv-chat {}", now_us());
				}
			} else if id == v.spawn_player {
				println!("player entity {} spawned", r.varint().unwrap());
			} else if id == v.player_list {
				// Player List Item add: the name a client shows over the player's head
				if r.varint().unwrap() == 0 && r.varint().unwrap() > 0 {
					let _uuid = r.uuid().unwrap();
					println!("player list adds {}", r.string(16).unwrap_or_default());
				}
			}
		}
		if !have_pos || last_step.elapsed() < Duration::from_millis(50) {
			continue;
		}
		last_step = Instant::now();
		if walked < walk {
			x += 0.2;
			walked += 1;
			c.send(Packet::new(v.s_position).f64(x).f64(y).f64(z).bool(true).build()).await?;
			if trace {
				println!("trace send-move {x:.2} {}", now_us());
			}
			if walked == walk {
				println!("walked to ({x:.2}, {y:.2}, {z:.2})");
			}
			continue;
		}
		if !built {
			built = true;
			let below = BlockPos::new(x.floor() as i32 + 2, y as i32 - 1, z.floor() as i32);
			// creative: status 0 breaks at once; then place the held block back on the block under it
			if trace {
				println!("trace send-break {}", now_us());
			}
			let dig = Packet::new(v.s_dig);
			let dig = if v.old() { dig.i8(0) } else { dig.varint(0) };
			c.send(dig.pos(below).i8(1).build()).await?;
			let place = |at: BlockPos| {
				let p = Packet::new(v.s_place).pos(at);
				if v.old() {
					// face up, an empty held item, cursor in sixteenths
					p.i8(1).i16(-1).u8(8).u8(16).u8(8)
				} else if v.protocol < 315 {
					p.varint(1).varint(0).u8(8).u8(16).u8(8)
				} else {
					p.varint(1).varint(0).f32(0.5).f32(1.0).f32(0.5)
				}
			};
			let under = BlockPos::new(below.x, below.y - 1, below.z);
			c.send(place(under).build()).await?;
			let tower = BlockPos::new(below.x + 1, below.y, below.z);
			c.send(place(tower).build()).await?;
			if trace {
				println!("trace send-chat {}", now_us());
			}
			c.send(Packet::new(v.s_chat).string(&format!("built a block with protocol {protocol}")).build()).await?;
			println!("broke ({}, {}, {}), placed it back and placed one on ({}, {}, {})", below.x, below.y, below.z, tower.x, tower.y, tower.z);
			continue;
		}
		let until = *stay_until.get_or_insert_with(|| Instant::now() + Duration::from_secs(stay));
		if Instant::now() >= until {
			break;
		}
	}
	println!("first chunk after {} ms, last chunk after {last_chunk_ms:.1} ms", first_chunk_ms.map(|m| format!("{m:.1}")).unwrap_or("-".into()));
	let summary: Vec<String> = counts.iter().map(|(k, v)| format!("0x{k:02X}x{v}")).collect();
	println!("packets: {}", summary.join(" "));
	println!("chunks received: {}", counts.get(&(v.chunk as u8)).copied().unwrap_or(0));
	Ok(())
}

/// Joins as a Java client from 1.13 on (1.16.5 to 1.21.11), speaking through the same protocol
/// tables the server reads (generated from minecraft-data), so this checks the server's use of
/// them: login, configuration, Join Game, chunks, movement, digging, placing and chat.
async fn modern_join(target: &str, name: &str, d: &'static JavaData, walk: u32, build: bool, stay: u64) -> io::Result<()> {
	let bad = |e: vibe_mc_net::proto::ProtoError| io::Error::other(e.0);
	let t0 = Instant::now();
	let mut c = connect(target, 2, d.protocol).await?;
	let enc = |state: &str, name: &str, v: V| d.proto.encode(state, "toServer", name, &v);
	c.send(enc("login", "login_start", V::obj([("username", name.into()), ("playerUUID", V::U128(vibe_mc_net::auth::offline_uuid(name)))])).map_err(bad)?).await?;
	loop {
		let p = c.recv().await?;
		let (n, v) = d.proto.decode("login", "toClient", &p).map_err(bad)?;
		match n.as_str() {
			"compress" => c.threshold = Some(v.get("threshold").and_then(V::i).unwrap_or(0) as usize),
			"disconnect" => return Err(io::Error::other(format!("disconnected during login: {:?}", v.get("reason")))),
			"success" => {
				println!("login success as {} with Minecraft {} (protocol {}) after {:.1} ms", v.get("username").and_then(V::s).unwrap_or(""), d.name, d.protocol, t0.elapsed().as_secs_f64() * 1e3);
				break;
			}
			_ => {}
		}
	}
	let settings = V::obj([("locale", "en_us".into()), ("viewDistance", 8.into()), ("chatColors", true.into()), ("skinParts", 0x7F.into()), ("mainHand", 1.into())]);
	if d.has("configuration", "toClient", "finish_configuration") {
		c.send(enc("login", "login_acknowledged", V::obj([])).map_err(bad)?).await?;
		c.send(enc("configuration", "settings", settings.clone()).map_err(bad)?).await?;
		let mut registries = 0;
		loop {
			let p = c.recv().await?;
			let (n, v) = d.proto.decode("configuration", "toClient", &p).map_err(bad)?;
			match n.as_str() {
				"select_known_packs" => c.send(enc("configuration", "select_known_packs", v).map_err(bad)?).await?,
				"registry_data" => registries += 1,
				"feature_flags" => println!("configuration: feature flags {:?}", v.get("features")),
				"keep_alive" => c.send(enc("configuration", "keep_alive", v).map_err(bad)?).await?,
				"disconnect" => return Err(io::Error::other(format!("disconnected during configuration: {:?}", v.get("reason")))),
				"finish_configuration" => {
					println!("configuration: {registries} registry packets, finished after {:.1} ms", t0.elapsed().as_secs_f64() * 1e3);
					c.send(enc("configuration", "finish_configuration", V::obj([])).map_err(bad)?).await?;
					break;
				}
				_ => {}
			}
		}
	} else {
		c.send(enc("play", "settings", settings).map_err(bad)?).await?;
	}
	let mut counts: BTreeMap<String, u32> = BTreeMap::new();
	let (mut x, mut y, mut z) = (0.0f64, 0.0f64, 0.0f64);
	let mut have_pos = false;
	let mut walked = 0u32;
	let mut built = !build;
	let mut seq = 1i64;
	let mut last_step = Instant::now();
	let deadline = Instant::now() + Duration::from_secs(stay.max(5) + 10);
	let mut stay_until: Option<Instant> = None;
	let with_ground = |mut v: V| {
		v.set("onGround", true.into());
		v.set("flags", V::obj([("onGround", true.into())]));
		v
	};
	while Instant::now() < deadline {
		let p = match tokio::time::timeout(Duration::from_millis(50), c.recv()).await {
			Ok(r) => r?,
			Err(_) => Vec::new(),
		};
		if !p.is_empty() {
			let (n, v) = match d.proto.decode("play", "toClient", &p) {
				Ok(x) => x,
				Err(_) => continue,
			};
			*counts.entry(n.clone()).or_default() += 1;
			match n.as_str() {
				"kick_disconnect" => return Err(io::Error::other(format!("kicked: {:?}", v.get("reason")))),
				"keep_alive" => c.send(enc("play", "keep_alive", v).map_err(bad)?).await?,
				"login" => println!("join game: entity {}", v.get("entityId").and_then(V::i).unwrap_or(0)),
				"position" => {
					x = v.get("x").and_then(V::f).unwrap_or(0.0);
					y = v.get("y").and_then(V::f).unwrap_or(0.0);
					z = v.get("z").and_then(V::f).unwrap_or(0.0);
					let tid = v.get("teleportId").and_then(V::i).unwrap_or(0);
					c.send(enc("play", "teleport_confirm", V::obj([("teleportId", tid.into())])).map_err(bad)?).await?;
					c.send(enc("play", "position_look", with_ground(V::obj([("x", x.into()), ("y", y.into()), ("z", z.into()), ("yaw", 0.0f32.into()), ("pitch", 0.0f32.into())]))).map_err(bad)?).await?;
					println!("position ({x:.2}, {y:.2}, {z:.2}) teleport {tid}");
					have_pos = true;
				}
				"map_chunk" => {
					if (v.get("x"), v.get("z")) == (Some(&V::I(0)), Some(&V::I(0))) {
						if let Some(V::B(data)) = v.get("chunkData") {
							let column = modern_column(d, data);
							println!("chunk (0, 0): {} data bytes, state ids at x 0 z 0 from y 0 up: {column:?}; the server's table says bedrock {}, dirt {}, grass {}", data.len(), d.block(7 << 4), d.block(3 << 4), d.block(2 << 4));
						}
					}
				}
				"block_change" => println!("block change at ({}, {}, {}) to state {}", v.at("location/x").and_then(V::i).unwrap_or(0), v.at("location/y").and_then(V::i).unwrap_or(0), v.at("location/z").and_then(V::i).unwrap_or(0), v.get("type").and_then(V::i).unwrap_or(-1)),
				"system_chat" | "chat" => {
					let t = v.get("content").or_else(|| v.get("message")).cloned().unwrap_or_default();
					let t = match t {
						V::S(s) => s,
						V::Nbt(Some(tag)) => format!("{tag:?}"),
						other => format!("{other:?}"),
					};
					println!("chat: {t}");
				}
				"named_entity_spawn" | "spawn_entity" => println!("player entity {} spawned", v.get("entityId").and_then(V::i).unwrap_or(0)),
				"player_info" => {
					if let Some(V::A(items)) = v.get("data") {
						for it in items {
							if let Some(nm) = it.get("name").or_else(|| it.at("player/name")).and_then(V::s) {
								println!("player list adds {nm}");
							}
						}
					}
				}
				_ => {}
			}
		}
		if !have_pos || last_step.elapsed() < Duration::from_millis(50) {
			continue;
		}
		last_step = Instant::now();
		if walked < walk {
			x += 0.2;
			walked += 1;
			c.send(enc("play", "position", with_ground(V::obj([("x", x.into()), ("y", y.into()), ("z", z.into())]))).map_err(bad)?).await?;
			if walked == walk {
				println!("walked to ({x:.2}, {y:.2}, {z:.2})");
			}
			continue;
		}
		if !built {
			built = true;
			let below = BlockPos::new(x.floor() as i32 + 2, y as i32 - 1, z.floor() as i32);
			let loc = |p: BlockPos| V::obj([("x", p.x.into()), ("y", p.y.into()), ("z", p.z.into())]);
			c.send(enc("play", "block_dig", V::obj([("status", 0.into()), ("location", loc(below)), ("face", 1.into()), ("sequence", seq.into())])).map_err(bad)?).await?;
			seq += 1;
			for at in [BlockPos::new(below.x, below.y - 1, below.z), BlockPos::new(below.x + 1, below.y, below.z)] {
				let place = V::obj([("hand", 0.into()), ("location", loc(at)), ("direction", 1.into()), ("cursorX", 0.5f32.into()), ("cursorY", 1.0f32.into()), ("cursorZ", 0.5f32.into()), ("sequence", seq.into())]);
				c.send(enc("play", "block_place", place).map_err(bad)?).await?;
				seq += 1;
			}
			let msg = format!("built a block with Minecraft {}", d.name);
			let chat = if d.has("play", "toServer", "chat_message") {
				enc("play", "chat_message", V::obj([("message", msg.as_str().into()), ("timestamp", 0.into()), ("salt", 0.into())]))
			} else {
				enc("play", "chat", V::obj([("message", msg.as_str().into())]))
			};
			c.send(chat.map_err(bad)?).await?;
			println!("broke ({}, {}, {}), placed it back and placed one on ({}, {}, {})", below.x, below.y, below.z, below.x + 1, below.y, below.z);
			continue;
		}
		let until = *stay_until.get_or_insert_with(|| Instant::now() + Duration::from_secs(stay));
		if Instant::now() >= until {
			break;
		}
	}
	let summary: Vec<String> = counts.iter().map(|(k, v)| format!("{k}x{v}")).collect();
	println!("packets: {}", summary.join(" "));
	println!("chunks received: {}", counts.get("map_chunk").copied().unwrap_or(0));
	Ok(())
}

/// State ids at x 0, z 0 for y 0 to 5 from a Chunk Data payload, decoded independently of the
/// server's encoder: section by section, palettes and packed longs.
fn modern_column(d: &JavaData, data: &[u8]) -> Vec<u32> {
	let mut r = Reader::new(data);
	let old = d.protocol < 757;
	let prefixed = d.protocol < 770;
	let skip = if old { 0 } else { ((0 - d.min_y) / 16) as usize };
	let read_container = |r: &mut Reader, entries: usize, keep: bool| -> Option<Vec<u32>> {
		let bits = r.u8().ok()? as usize;
		if bits == 0 {
			let v = r.varint().ok()? as u32;
			if prefixed {
				r.varint().ok()?;
			}
			return Some(vec![v; entries]);
		}
		let palette: Option<Vec<u32>> = if bits <= 8 { Some((0..r.varint().ok()?).map(|_| r.varint().unwrap_or(0) as u32).collect()) } else { None };
		let per = 64 / bits;
		let longs = if prefixed { r.varint().ok()? as usize } else { entries.div_ceil(per) };
		let packed: Vec<u64> = (0..longs).map(|_| r.i64().unwrap_or(0) as u64).collect();
		if !keep {
			return Some(Vec::new());
		}
		Some((0..entries).map(|i| {
			let e = ((packed[i / per] >> ((i % per) * bits)) & ((1 << bits) - 1)) as u32;
			palette.as_ref().map(|p| p.get(e as usize).copied().unwrap_or(u32::MAX)).unwrap_or(e)
		}).collect())
	};
	for i in 0..=skip {
		let _count = r.i16().ok();
		let blocks = read_container(&mut r, 4096, i == skip).unwrap_or_default();
		if !old {
			read_container(&mut r, 64, false);
		}
		if i == skip {
			return (0..6).map(|y| blocks.get(y << 8).copied().unwrap_or(u32::MAX)).collect();
		}
	}
	Vec::new()
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
	let args: Vec<String> = std::env::args().skip(1).collect();
	let opt = |k: &str| args.iter().position(|a| a == k).and_then(|i| args.get(i + 1)).cloned();
	let protocol: i32 = opt("--protocol").and_then(|v| v.parse().ok()).unwrap_or(340);
	let res = match (args.first().map(String::as_str), args.get(1)) {
		(Some("ping"), Some(t)) => ping(t, protocol).await,
		(Some("join"), Some(t)) => {
			let name = opt("--name").unwrap_or_else(|| "vibebot".into());
			let walk = opt("--walk").and_then(|v| v.parse().ok()).unwrap_or(20);
			let stay = opt("--stay").and_then(|v| v.parse().ok()).unwrap_or(0);
			match vibe_mc_net::mcdata::java(protocol) {
				Some(d) => modern_join(t, &name, d, walk, args.iter().any(|a| a == "--build"), stay).await,
				None => join(t, &name, protocol, walk, args.iter().any(|a| a == "--build"), stay, args.iter().any(|a| a == "--trace")).await,
			}
		}
		_ => {
			eprintln!("usage: bot ping|join <tcp://host:port | ws://host:port | wisp+wss://relay/host:port> [--name N] [--walk STEPS] [--build] [--stay SECS] [--protocol N] [--trace]");
			std::process::exit(2);
		}
	};
	if let Err(e) = res {
		eprintln!("bot: {e}");
		std::process::exit(1);
	}
}
