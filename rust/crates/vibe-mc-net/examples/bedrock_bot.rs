//! Headless Minecraft Bedrock client for testing the server's Bedrock side: LAN discovery, the
//! RakNet connection, Network Settings and an offline Login.
//!
//! ```text
//! cargo run --release -p vibe-mc-net --example bedrock_bot -- ping udp://127.0.0.1:19132
//! cargo run --release -p vibe-mc-net --example bedrock_bot -- ping vlan+ws://127.0.0.1:6017/
//! cargo run --release -p vibe-mc-net --example bedrock_bot -- join vlan+ws://127.0.0.1:6017/ --name Steve --protocol 800
//! ```
//!
//! `join` then plays when the protocol is the server's (the default, from the generated tables):
//! resource packs, Start Game, chunks (decoded here to check the block hashes), Player Spawn,
//! then `--walk N` steps, `--build` (break, place, chat) and `--stay SECS` watching others.
//!
//! `vlan+ws://relay/` joins the relay's virtual LAN lobby and pings 255.255.255.255:19132 as a
//! Bedrock client's LAN discovery does; the relay hands back each answer with the address it came
//! from, and `join` connects to the first server that answered. The Login carries a JWT chain
//! with unsigned tokens, which an offline server accepts.

use std::net::{Ipv4Addr, SocketAddr};
use std::time::{Duration, Instant};

use vibe_mc_net::bedrock::{self, Framing};
use vibe_mc_net::mcdata;
use vibe_mc_net::protodef::V;
use vibe_mc_net::proto::put_varint;
use vibe_mc_net::raknet::{self, Session};
use vibe_mc_net::vlan::{self, PROTO_UDP, Vlan, VlanStream};

enum Link {
	Udp(tokio::net::UdpSocket),
	Vlan(VlanStream),
}

impl Link {
	async fn send(&self, d: Vec<u8>) {
		match self {
			Link::Udp(s) => drop(s.send(&d).await),
			Link::Vlan(s) => s.send(d),
		}
	}

	async fn recv(&mut self, wait: Duration) -> Option<Vec<u8>> {
		match self {
			Link::Udp(s) => {
				let mut buf = vec![0u8; 2048];
				match tokio::time::timeout(wait, s.recv(&mut buf)).await {
					Ok(Ok(n)) => Some(buf[..n].to_vec()),
					_ => None,
				}
			}
			Link::Vlan(s) => tokio::time::timeout(wait, s.recv()).await.ok().flatten(),
		}
	}
}

fn ms(t: Instant) -> f64 {
	t.elapsed().as_secs_f64() * 1e3
}

fn show_pong(d: &[u8]) -> String {
	if d.len() < 35 || d[0] != raknet::ID_UNCONNECTED_PONG {
		return format!("not a pong (0x{:02X}, {} bytes)", d.first().copied().unwrap_or(0), d.len());
	}
	let n = u16::from_be_bytes([d[33], d[34]]) as usize;
	String::from_utf8_lossy(d.get(35..35 + n).unwrap_or(&[])).into_owned()
}

/// Pings for Bedrock servers; returns the first one that answered and keeps the vLAN session
/// alive in the returned value.
async fn discover(target: &str, t0: Instant) -> Result<(SocketAddr, Option<Vlan>), String> {
	let guid: u64 = rand::random();
	if let Some(rest) = target.strip_prefix("udp://") {
		let addr: SocketAddr = rest.parse().map_err(|e| format!("{rest}: {e}"))?;
		let sock = tokio::net::UdpSocket::bind("0.0.0.0:0").await.map_err(|e| e.to_string())?;
		sock.connect(addr).await.map_err(|e| e.to_string())?;
		let mut l = Link::Udp(sock);
		l.send(raknet::unconnected_ping(0, guid)).await;
		let d = l.recv(Duration::from_secs(3)).await.ok_or("no pong in 3 s")?;
		println!("pong from {addr} after {:.1} ms: {}", ms(t0), show_pong(&d));
		return Ok((addr, None));
	}
	let relay = target.strip_prefix("vlan+").ok_or_else(|| format!("unknown transport in {target}"))?;
	let name = vlan::random_name();
	let v = Vlan::join(relay, "", &name, rand::random()).await.map_err(|e| e.to_string())?;
	println!("vlan: joined the lobby as {name}, vIP {} after {:.1} ms", v.assign.vip, ms(t0));
	let mut b = v.connect(PROTO_UDP, Ipv4Addr::BROADCAST, bedrock::DEFAULT_PORT).await.map_err(|e| e.to_string())?;
	b.send(raknet::unconnected_ping(0, guid));
	let deadline = Instant::now() + Duration::from_secs(3);
	let mut found = None;
	while let Some(d) = tokio::time::timeout(deadline.saturating_duration_since(Instant::now()), b.recv()).await.ok().flatten() {
		// answers on a broadcast stream start with the answering member's vIP and port
		if d.len() < 6 {
			continue;
		}
		let from = SocketAddr::from((Ipv4Addr::new(d[0], d[1], d[2], d[3]), u16::from_le_bytes([d[4], d[5]])));
		println!("vlan: LAN pong from {from} after {:.1} ms: {}", ms(t0), show_pong(&d[6..]));
		if found.is_none() {
			found = Some(from);
			break;
		}
	}
	let from = found.ok_or("no Bedrock server answered the LAN ping")?;
	Ok((from, Some(v)))
}

fn jwt(claims: &serde_json::Value) -> String {
	format!("{}.{}.{}", bedrock::b64url_encode(br#"{"alg":"ES384","x5u":"offline"}"#), bedrock::b64url_encode(claims.to_string().as_bytes()), bedrock::b64url_encode(b"unsigned"))
}

fn login_packet(name: &str, protocol: i32, version: &str) -> Vec<u8> {
	let chain = serde_json::json!({ "chain": [jwt(&serde_json::json!({ "extraData": { "displayName": name, "XUID": "", "identity": "00000000-0000-3000-8000-000000000001" } }))] }).to_string();
	let token = jwt(&serde_json::json!({ "ThirdPartyName": name, "GameVersion": version, "DeviceOS": 7, "LanguageCode": "en_US" }));
	let mut req = Vec::new();
	req.extend_from_slice(&(chain.len() as i32).to_le_bytes());
	req.extend_from_slice(chain.as_bytes());
	req.extend_from_slice(&(token.len() as i32).to_le_bytes());
	req.extend_from_slice(token.as_bytes());
	let mut body = protocol.to_be_bytes().to_vec();
	put_varint(&mut body, req.len() as i32);
	body.extend_from_slice(&req);
	bedrock::game_packet(bedrock::ID_LOGIN, &body)
}

/// Pumps the link until `want` returns Some for a received packet, sending what the session
/// queues (ACKs and resends included) on the way.
async fn until<T>(link: &mut Link, s: &mut Session, left: &mut Vec<Vec<u8>>, what: &str, mut want: impl FnMut(&[u8]) -> Option<T>) -> Result<T, String> {
	let deadline = Instant::now() + Duration::from_secs(5);
	loop {
		for d in s.flush(Instant::now()) {
			link.send(d).await;
		}
		if Instant::now() > deadline {
			return Err(format!("no {what} in 5 s"));
		}
		let Some(d) = link.recv(Duration::from_millis(20)).await else { continue };
		let mut got = s.receive(&d, Instant::now()).into_iter();
		while let Some(p) = got.next() {
			if p.first() == Some(&raknet::ID_DISCONNECT) {
				return Err(format!("disconnected while waiting for {what}"));
			}
			if let Some(t) = want(&p) {
				// what came in with it is for whoever reads next
				left.extend(got);
				for d in s.flush(Instant::now()) {
					link.send(d).await;
				}
				return Ok(t);
			}
		}
	}
}

async fn join(target: &str, name: &str, protocol: i32, version: &str, walk: u32, build: bool, stay: u64) -> Result<(), String> {
	let t0 = Instant::now();
	let (server, vlan_session) = discover(target, t0).await?;
	let mut link = match &vlan_session {
		None => {
			let sock = tokio::net::UdpSocket::bind("0.0.0.0:0").await.map_err(|e| e.to_string())?;
			sock.connect(server).await.map_err(|e| e.to_string())?;
			Link::Udp(sock)
		}
		Some(v) => {
			let SocketAddr::V4(s4) = server else { return Err("a vLAN address is IPv4".into()) };
			Link::Vlan(v.connect(PROTO_UDP, *s4.ip(), s4.port()).await.map_err(|e| e.to_string())?)
		}
	};
	let guid: u64 = rand::random();
	let t1 = Instant::now();
	// Open Connection Request 1, padded to the MTU tried (counting 28 bytes of IP and UDP)
	let mut mtu = 0u16;
	for tried in [1400usize, 1200, 576] {
		let mut r1 = vec![raknet::ID_OPEN_REQUEST_1];
		r1.extend_from_slice(&raknet::MAGIC);
		r1.push(raknet::PROTOCOL);
		r1.resize(tried - 28, 0);
		link.send(r1).await;
		if let Some(d) = link.recv(Duration::from_secs(1)).await {
			if d.first() == Some(&raknet::ID_OPEN_REPLY_1) && d.len() >= 28 {
				mtu = u16::from_be_bytes([d[26], d[27]]);
				break;
			}
			return Err(format!("Open Connection Request 1 answered 0x{:02X}", d[0]));
		}
	}
	if mtu == 0 {
		return Err("no Open Connection Reply 1".into());
	}
	let mut r2 = vec![raknet::ID_OPEN_REQUEST_2];
	r2.extend_from_slice(&raknet::MAGIC);
	raknet::put_address(&mut r2, server);
	r2.extend_from_slice(&mtu.to_be_bytes());
	r2.extend_from_slice(&guid.to_be_bytes());
	link.send(r2).await;
	let d = link.recv(Duration::from_secs(2)).await.ok_or("no Open Connection Reply 2")?;
	if d.first() != Some(&raknet::ID_OPEN_REPLY_2) {
		return Err(format!("Open Connection Request 2 answered 0x{:02X}", d[0]));
	}
	let (seen_as, _) = raknet::read_address(&d[25..]).ok_or("bad address in Open Connection Reply 2")?;
	println!("raknet: open connection with MTU {mtu} after {:.1} ms; the server sees us as {seen_as}", ms(t1));
	let mut s = Session::new(mtu as usize);
	let mut left: Vec<Vec<u8>> = Vec::new();
	let mut cr = vec![raknet::ID_CONNECTION_REQUEST];
	cr.extend_from_slice(&guid.to_be_bytes());
	cr.extend_from_slice(&1i64.to_be_bytes());
	cr.push(0);
	s.send(&cr);
	until(&mut link, &mut s, &mut left, "Connection Request Accepted", |p| (p.first() == Some(&raknet::ID_CONNECTION_ACCEPTED)).then_some(())).await?;
	let mut ni = vec![raknet::ID_NEW_INCOMING];
	raknet::put_address(&mut ni, server);
	for _ in 0..raknet::SYSTEM_ADDRESSES {
		raknet::put_address(&mut ni, "0.0.0.0:0".parse().unwrap());
	}
	ni.extend_from_slice(&1i64.to_be_bytes());
	ni.extend_from_slice(&2i64.to_be_bytes());
	s.send(&ni);
	println!("raknet: connected after {:.1} ms", ms(t1));
	let mut ping = vec![raknet::ID_CONNECTED_PING];
	ping.extend_from_slice(&42i64.to_be_bytes());
	s.send_unreliable(&ping);
	until(&mut link, &mut s, &mut left, "Connected Pong", |p| (p.first() == Some(&raknet::ID_CONNECTED_PONG) && p.get(1..9) == Some(&42i64.to_be_bytes()[..])).then_some(())).await?;
	println!("raknet: connected ping answered after {:.1} ms", ms(t1));
	let t2 = Instant::now();
	s.send(&bedrock::encode_batch(Framing::Plain, &[bedrock::game_packet(bedrock::ID_REQUEST_NETWORK_SETTINGS, &protocol.to_be_bytes())]));
	let ns = until(&mut link, &mut s, &mut left, "Network Settings", |p| {
		if p.first() != Some(&raknet::ID_GAME) {
			return None;
		}
		let pk = bedrock::decode_batch(Framing::Plain, &p[1..]).ok()?;
		pk.into_iter().find(|g| bedrock::split_packet(g).map(|(id, _)| id) == Some(bedrock::ID_NETWORK_SETTINGS))
	})
	.await?;
	let body = bedrock::split_packet(&ns).unwrap().1;
	let threshold = u16::from_le_bytes([body[0], body[1]]);
	let algorithm = u16::from_le_bytes([body[2], body[3]]);
	println!("bedrock: Network Settings after {:.1} ms: compression threshold {threshold}, algorithm {algorithm}", ms(t2));
	let framing = Framing::Deflate { header: protocol >= bedrock::ALGORITHM_HEADER_SINCE };
	s.send(&bedrock::encode_batch(framing, &[login_packet(name, protocol, version)]));
	let status = until(&mut link, &mut s, &mut left, "Play Status", |p| {
		if p.first() != Some(&raknet::ID_GAME) {
			return None;
		}
		let pk = bedrock::decode_batch(framing, &p[1..]).ok()?;
		pk.iter().filter_map(|g| bedrock::split_packet(g)).find(|(id, b)| *id == bedrock::ID_PLAY_STATUS && b.len() >= 4).map(|(_, b)| i32::from_be_bytes(b[..4].try_into().unwrap()))
	})
	.await?;
	let what = match status {
		0 => "login success",
		1 => "failed: client outdated",
		2 => "failed: server outdated",
		3 => "player spawn",
		_ => "other",
	};
	println!("bedrock: Play Status {status} ({what}) after {:.1} ms from Network Settings", ms(t2));
	if status != 0 {
		match until(&mut link, &mut s, &mut left, "RakNet disconnect", |_| None::<()>).await {
			Err(e) if e.starts_with("disconnected") => println!("raknet: server disconnected after {:.1} ms in all", ms(t0)),
			Err(e) => println!("raknet: {e}"),
			Ok(()) => {}
		}
		return Ok(());
	}
	play(&mut link, &mut s, framing, name, walk, build, stay, t0, left).await?;
	drop(vlan_session);
	Ok(())
}

fn enc(name: &str, v: V) -> Vec<u8> {
	mcdata::bedrock().proto.encode("game", "both", name, &v).unwrap_or_else(|e| panic!("{name}: {e}"))
}

/// The block hash at x 0, z 0, y `y` (0 to 15) of sub-chunk `index` in a Level Chunk payload,
/// read with this bot's own decoder.
fn chunk_hash(payload: &[u8], index: usize, y: usize) -> Option<i32> {
	let mut p = 0;
	let uvar = |p: &mut usize| -> Option<u64> {
		let mut v = 0u64;
		for i in 0..10 {
			let b = *payload.get(*p)?;
			*p += 1;
			v |= ((b & 0x7F) as u64) << (7 * i);
			if b & 0x80 == 0 {
				return Some(v);
			}
		}
		None
	};
	let zz = |u: u64| ((u >> 1) as i32) ^ -((u & 1) as i32);
	for sy in 0..24 {
		if payload.get(p)? != &9 {
			return None;
		}
		p += 3;
		let bits = (payload[p] >> 1) as usize;
		p += 1;
		let mut idx_of = 0usize;
		if bits > 0 {
			let per = 32 / bits;
			let words = 4096usize.div_ceil(per);
			if sy == index {
				let i = y;
				let w = u32::from_le_bytes(payload.get(p + (i / per) * 4..p + (i / per) * 4 + 4)?.try_into().ok()?);
				idx_of = ((w >> ((i % per) * bits)) & ((1 << bits) - 1)) as usize;
			}
			p += words * 4;
			let n = zz(uvar(&mut p)?) as usize;
			let mut pal = Vec::new();
			for _ in 0..n {
				pal.push(zz(uvar(&mut p)?));
			}
			if sy == index {
				return pal.get(idx_of).copied();
			}
		} else {
			let v = zz(uvar(&mut p)?);
			if sy == index {
				return Some(v);
			}
		}
	}
	None
}

#[allow(clippy::too_many_arguments)]
async fn play(link: &mut Link, s: &mut Session, framing: Framing, name: &str, walk: u32, build: bool, stay: u64, t0: Instant, left: Vec<Vec<u8>>) -> Result<(), String> {
	let mut queue: std::collections::VecDeque<Vec<u8>> = left.into();
	let send = |pk: Vec<Vec<u8>>, s: &mut Session| s.send(&bedrock::encode_batch(framing, &pk));
	let mut eid = 0i64;
	let (mut x, mut y, mut z) = (0.0f64, 0.0f64, 0.0f64);
	let mut spawned = false;
	let mut counts: std::collections::BTreeMap<String, u32> = Default::default();
	let mut walked = 0u32;
	let mut built = !build;
	let mut tick = 0i64;
	let mut last_step = Instant::now();
	let deadline = Instant::now() + Duration::from_secs(stay + 30);
	let mut stay_until: Option<Instant> = None;
	let d = mcdata::bedrock();
	while Instant::now() < deadline {
		for dg in s.flush(Instant::now()) {
			link.send(dg).await;
		}
		if queue.is_empty() {
			if let Some(dg) = link.recv(Duration::from_millis(10)).await {
				queue.extend(s.receive(&dg, Instant::now()));
			}
		}
		{
			for p in queue.drain(..).collect::<Vec<_>>() {
				if p.first() == Some(&raknet::ID_DISCONNECT) {
					return Err("the server disconnected".into());
				}
				if p.first() != Some(&raknet::ID_GAME) {
					continue;
				}
				for g in bedrock::decode_batch(framing, &p[1..]).map_err(|e| e.to_string())? {
					let Ok((n, v)) = d.proto.decode("game", "both", &g) else { continue };
					*counts.entry(n.clone()).or_default() += 1;
					match n.as_str() {
						"resource_packs_info" => send(vec![enc("resource_pack_client_response", V::obj([("response_status", "have_all_packs".into())]))], s),
						"resource_pack_stack" => {
							send(vec![enc("resource_pack_client_response", V::obj([("response_status", "completed".into())])), enc("request_chunk_radius", V::obj([("chunk_radius", 4.into()), ("max_radius", 4.into())]))], s);
						}
						"start_game" => {
							eid = v.get("runtime_entity_id").and_then(V::i).unwrap_or(0);
							x = v.at("player_position/x").and_then(V::f).unwrap_or(0.0);
							y = v.at("player_position/y").and_then(V::f).unwrap_or(0.0);
							z = v.at("player_position/z").and_then(V::f).unwrap_or(0.0);
							println!("start game after {:.1} ms: entity {eid}, eyes at ({x:.2}, {y:.2}, {z:.2}), hashed block ids {:?}", ms(t0), v.get("block_network_ids_are_hashes"));
						}
						"item_registry" => println!("item registry: {} items", match v.get("itemstates") { Some(V::A(a)) => a.len(), _ => 0 }),
						"level_chunk" => {
							if (v.get("x"), v.get("z")) == (Some(&V::I(0)), Some(&V::I(0))) {
								if let Some(V::B(pl)) = v.get("payload") {
									let col: Vec<Option<i32>> = (0..5).map(|yy| chunk_hash(pl, 4, yy)).collect();
									println!(
										"level chunk (0, 0): {} bytes; hashes at x 0 z 0 from y 0 up: {col:?}; the table says bedrock {}, dirt {}, grass {}, air {}",
										pl.len(),
										d.block(7 << 4),
										d.block(3 << 4),
										d.block(2 << 4),
										d.block(0)
									);
								}
							}
						}
						"play_status" => {
							if v.get("status").and_then(V::s) == Some("player_spawn") {
								println!("player spawn after {:.1} ms, {} chunks so far", ms(t0), counts.get("level_chunk").copied().unwrap_or(0));
								spawned = true;
								send(vec![enc("set_local_player_as_initialized", V::obj([("runtime_entity_id", eid.into())]))], s);
							}
						}
						"add_player" => println!("player {} ({}) added at ({:.1}, {:.1}, {:.1})", v.get("username").and_then(V::s).unwrap_or(""), v.get("runtime_id").and_then(V::i).unwrap_or(0), v.at("position/x").and_then(V::f).unwrap_or(0.0), v.at("position/y").and_then(V::f).unwrap_or(0.0), v.at("position/z").and_then(V::f).unwrap_or(0.0)),
						"update_block" => println!("update block at ({}, {}, {}) to {}", v.at("position/x").and_then(V::i).unwrap_or(0), v.at("position/y").and_then(V::i).unwrap_or(0), v.at("position/z").and_then(V::i).unwrap_or(0), v.get("block_runtime_id").and_then(V::i).unwrap_or(0) as u32 as i32),
						"text" => println!("text: {}", v.get("message").and_then(V::s).unwrap_or("")),
						"remove_entity" => println!("entity {} removed", v.get("entity_id_self").and_then(V::i).unwrap_or(0)),
						"disconnect" => return Err(format!("disconnected: {:?}", v.get("message"))),
						_ => {}
					}
				}
			}
		}
		if !spawned || last_step.elapsed() < Duration::from_millis(50) {
			continue;
		}
		last_step = Instant::now();
		tick += 1;
		let auth = |x: f64, y: f64, z: f64, tick: i64, extra: Vec<(&str, V)>| {
			let mut v = V::obj([("position", V::obj([("x", x.into()), ("y", y.into()), ("z", z.into())])), ("tick", tick.into())]);
			for (k, val) in extra {
				v.set(k, val);
			}
			enc("player_auth_input", v)
		};
		if walked < walk {
			walked += 1;
			x += 0.2;
			send(vec![auth(x, y, z, tick, vec![])], s);
			if walked == walk {
				println!("walked to ({x:.2}, {:.2}, {z:.2}) (feet)", y - 1.62);
			}
			continue;
		}
		if !built {
			built = true;
			// eyes minus 1.62 lands a hair under a whole number, so round
			let feet = (y - 1.62).round();
			let below = (x.floor() as i64 + 2, feet as i64 - 1, z.floor() as i64);
			let bp = |p: (i64, i64, i64)| V::obj([("x", p.0.into()), ("y", p.1.into()), ("z", p.2.into())]);
			let breaking = V::A(vec![V::obj([("action", "start_break".into()), ("position", bp(below)), ("face", 1.into())])]);
			let place_on = |p: (i64, i64, i64)| V::obj([("data", V::obj([("action_type", "click_block".into()), ("block_position", bp(p)), ("face", 1.into())]))]);
			send(vec![auth(x, y, z, tick, vec![("block_action", breaking)])], s);
			send(vec![auth(x, y, z, tick + 1, vec![("transaction", place_on((below.0, below.1 - 1, below.2)))])], s);
			send(vec![auth(x, y, z, tick + 2, vec![("transaction", place_on((below.0 + 1, below.1, below.2)))])], s);
			tick += 2;
			send(vec![enc("text", V::obj([("type", "chat".into()), ("source_name", name.into()), ("message", format!("built a block with Bedrock {}", mcdata::BEDROCK_VERSION).into())]))], s);
			println!("broke ({}, {}, {}), placed it back and placed one on ({}, {}, {})", below.0, below.1, below.2, below.0 + 1, below.1, below.2);
			continue;
		}
		let until = *stay_until.get_or_insert_with(|| Instant::now() + Duration::from_secs(stay));
		if Instant::now() >= until {
			break;
		}
	}
	let summary: Vec<String> = counts.iter().map(|(k, v)| format!("{k}x{v}")).collect();
	println!("packets: {}", summary.join(" "));
	println!("chunks received: {}", counts.get("level_chunk").copied().unwrap_or(0));
	Ok(())
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
	let args: Vec<String> = std::env::args().skip(1).collect();
	let opt = |k: &str| args.iter().position(|a| a == k).and_then(|i| args.get(i + 1)).cloned();
	let res = match (args.first().map(String::as_str), args.get(1)) {
		(Some("ping"), Some(t)) => discover(t, Instant::now()).await.map(|_| ()),
		(Some("join"), Some(t)) => {
			let name = opt("--name").unwrap_or_else(|| "BedrockBot".into());
			let protocol = opt("--protocol").and_then(|v| v.parse().ok()).unwrap_or(mcdata::BEDROCK_PROTOCOL);
			let version = opt("--version").unwrap_or_else(|| mcdata::BEDROCK_VERSION.into());
			let walk = opt("--walk").and_then(|v| v.parse().ok()).unwrap_or(10);
			let stay = opt("--stay").and_then(|v| v.parse().ok()).unwrap_or(0);
			join(t, &name, protocol, &version, walk, args.iter().any(|a| a == "--build"), stay).await
		}
		_ => {
			eprintln!("usage: bedrock_bot ping|join <udp://host:port | vlan+ws://relay/> [--name N] [--protocol N] [--version TEXT] [--walk N] [--build] [--stay SECS]");
			std::process::exit(2);
		}
	};
	if let Err(e) = res {
		eprintln!("bedrock_bot: {e}");
		std::process::exit(1);
	}
}
