//! A test stand-in for a holyWisp relay with the virtual LAN (0xE6, version 1) on, for exercising
//! vibe-mc's vLAN client before a relay release offers it. It follows the packet layouts of the
//! spec for the lobby only: JOIN, ASSIGN, ROOM, PEER, SERVICE, SYNCED, LISTEN, ANNOUNCE,
//! CONNECT to a vIP with ACCEPT and a byte bridge, and UDP broadcast fan-out with the src_vip and
//! src_port prefix on answers. It grants upload credit once, large, and ignores stream credit,
//! named rooms, owners, limits and the egress side: not a relay, a test fixture.
//!
//! ```text
//! cargo run --release -p vibe-mc-net --example vlan_mock_relay -- 127.0.0.1:6081
//! ```

use std::collections::{HashMap, HashSet};
use std::net::Ipv4Addr;
use std::sync::{Arc, Mutex};

use futures_util::{SinkExt, StreamExt};
use tokio::net::TcpListener;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};
use tokio_tungstenite::tungstenite::http::HeaderValue;

type Tx = mpsc::UnboundedSender<Vec<u8>>;

struct Member {
	member_id: u32,
	vip: Ipv4Addr,
	name: String,
	out: Tx,
	listeners: HashSet<(u8, u16)>,
	next_stream: u32,
	next_port: u16,
}

#[derive(Default)]
struct State {
	members: HashMap<u64, Member>,
	services: HashMap<(u32, u16), Vec<u8>>,
	/// (conn, stream) -> (conn, stream) for TCP and unicast UDP bridges, both directions
	bridge: HashMap<(u64, u32), (u64, u32)>,
	/// broadcast sender (conn, stream) -> (port, dst address, receiver conn -> receiver stream)
	bcast: HashMap<(u64, u32), (u16, Ipv4Addr, HashMap<u64, u32>)>,
	/// receiver (conn, stream) of a broadcast -> the sender's (conn, stream)
	answers: HashMap<(u64, u32), (u64, u32)>,
	next_member: u32,
}

fn frame(kind: u8, stream: u32, payload: &[u8]) -> Vec<u8> {
	let mut f = vec![kind];
	f.extend_from_slice(&stream.to_le_bytes());
	f.extend_from_slice(payload);
	f
}

fn peer_body(ev: u8, m: &Member) -> Vec<u8> {
	let mut b = vec![0x83, ev];
	b.extend_from_slice(&m.member_id.to_le_bytes());
	b.extend_from_slice(&m.vip.octets());
	b.extend_from_slice(&(m.member_id as u64).to_le_bytes());
	b.push(m.name.len() as u8);
	b.extend_from_slice(m.name.as_bytes());
	b
}

fn send(st: &State, conn: u64, f: Vec<u8>) {
	if let Some(m) = st.members.get(&conn) {
		let _ = m.out.send(f);
	}
}

/// Opens a relay stream to `to`'s listener and returns its id.
fn accept(st: &mut State, to: u64, proto: u8, src: (Ipv4Addr, u16), dst: (Ipv4Addr, u16)) -> u32 {
	let m = st.members.get_mut(&to).unwrap();
	let sid = m.next_stream;
	m.next_stream += 1;
	let mut b = vec![0x85, proto];
	b.extend_from_slice(&src.0.octets());
	b.extend_from_slice(&src.1.to_le_bytes());
	b.extend_from_slice(&dst.0.octets());
	b.extend_from_slice(&dst.1.to_le_bytes());
	let _ = m.out.send(frame(0xE6, sid, &b));
	if proto == 0x01 {
		let _ = m.out.send(frame(0xE4, sid, &(1u64 << 50).to_le_bytes()));
	}
	sid
}

fn is_broadcast(ip: Ipv4Addr) -> bool {
	ip.is_multicast() || ip == Ipv4Addr::BROADCAST || ip == Ipv4Addr::new(10, 66, 255, 255)
}

fn handle(st: &mut State, conn: u64, kind: u8, sid: u32, p: &[u8]) {
	match kind {
		0xE6 if sid == 0 && !p.is_empty() => match p[0] {
			0x01 => {
				// JOIN: room_len room name_len name client_key; the mock keeps everyone in one lobby
				let rl = p[1] as usize;
				let nl = p[2 + rl] as usize;
				let name = String::from_utf8_lossy(&p[3 + rl..3 + rl + nl]).into_owned();
				st.next_member += 1;
				let id = st.next_member;
				let vip = Ipv4Addr::new(10, 66, 0, (id + 1) as u8);
				let m = st.members.get_mut(&conn).unwrap();
				m.member_id = id;
				m.vip = vip;
				m.name = name;
				let mut a = vec![0x81];
				a.extend_from_slice(&vip.octets());
				a.extend_from_slice(&id.to_le_bytes());
				a.extend_from_slice(&(id as u64).to_le_bytes());
				a.extend_from_slice(&1024u16.to_le_bytes());
				send(st, conn, frame(0xE6, 0, &a));
				send(st, conn, frame(0xE6, 0, &[0x87, 0, 0, 0, 0, 0]));
				let others: Vec<Vec<u8>> = st.members.iter().filter(|(c, o)| **c != conn && o.member_id != 0).map(|(_, o)| peer_body(1, o)).collect();
				for b in others {
					send(st, conn, frame(0xE6, 0, &b));
				}
				let svcs: Vec<Vec<u8>> = st.services.values().cloned().collect();
				for b in svcs {
					send(st, conn, frame(0xE6, 0, &b));
				}
				send(st, conn, frame(0xE6, 0, &[0x86]));
				let me = peer_body(1, &st.members[&conn]);
				for (c, o) in &st.members {
					if *c != conn && o.member_id != 0 {
						let _ = o.out.send(frame(0xE6, 0, &me));
					}
				}
			}
			0x03 => {
				let port = u16::from_le_bytes([p[2], p[3]]);
				st.members.get_mut(&conn).unwrap().listeners.insert((p[1], port));
			}
			0x05 => {
				// ANNOUNCE -> SERVICE event 1 to everyone, the announcer included
				let mid = st.members[&conn].member_id;
				let service_id = u16::from_le_bytes([p[1], p[2]]);
				let mut b = vec![0x84, 1];
				b.extend_from_slice(&mid.to_le_bytes());
				b.extend_from_slice(&p[1..]);
				st.services.insert((mid, service_id), b.clone());
				for o in st.members.values() {
					if o.member_id != 0 {
						let _ = o.out.send(frame(0xE6, 0, &b));
					}
				}
			}
			_ => {}
		},
		0x01 => {
			// CONNECT: type, port, dotted quad
			let proto = p[0];
			let port = u16::from_le_bytes([p[1], p[2]]);
			let Ok(ip) = String::from_utf8_lossy(&p[3..]).parse::<Ipv4Addr>() else {
				return send(st, conn, frame(0x04, sid, &[0x42]));
			};
			if is_broadcast(ip) {
				if proto != 0x02 {
					return send(st, conn, frame(0x04, sid, &[0x41]));
				}
				st.bcast.insert((conn, sid), (port, ip, HashMap::new()));
				return;
			}
			let Some(to) = st.members.iter().find(|(_, m)| m.vip == ip).map(|(c, _)| *c) else {
				return send(st, conn, frame(0x04, sid, &[0x42]));
			};
			if !st.members[&to].listeners.contains(&(proto, port)) {
				return send(st, conn, frame(0x04, sid, &[if proto == 0x01 { 0x44 } else { 0x42 }]));
			}
			let me = st.members.get_mut(&conn).unwrap();
			let src = (me.vip, me.next_port);
			me.next_port += 1;
			let rsid = accept(st, to, proto, src, (ip, port));
			st.bridge.insert((conn, sid), (to, rsid));
			st.bridge.insert((to, rsid), (conn, sid));
			if proto == 0x01 {
				send(st, conn, frame(0xE4, sid, &(1u64 << 50).to_le_bytes()));
				send(st, conn, frame(0x03, sid, &128u32.to_le_bytes()));
			}
		}
		0x02 => {
			if let Some(&(c, s)) = st.bridge.get(&(conn, sid)) {
				return send(st, c, frame(0x02, s, p));
			}
			if let Some(&(sc, ss)) = st.answers.get(&(conn, sid)) {
				let m = &st.members[&conn];
				let mut d = m.vip.octets().to_vec();
				d.extend_from_slice(&4445u16.to_le_bytes());
				d.extend_from_slice(p);
				return send(st, sc, frame(0x02, ss, &d));
			}
			let Some((port, dst, _)) = st.bcast.get(&(conn, sid)).map(|(a, b, c)| (*a, *b, c.clone())) else { return };
			let src = (st.members[&conn].vip, 49152);
			let targets: Vec<u64> = st.members.iter().filter(|(c, m)| **c != conn && m.listeners.contains(&(0x02, port))).map(|(c, _)| *c).collect();
			for t in targets {
				let existing = st.bcast[&(conn, sid)].2.get(&t).copied();
				let rs = match existing {
					Some(rs) => rs,
					None => {
						let rs = accept(st, t, 0x02, src, (dst, port));
						st.bcast.get_mut(&(conn, sid)).unwrap().2.insert(t, rs);
						st.answers.insert((t, rs), (conn, sid));
						rs
					}
				};
				send(st, t, frame(0x02, rs, p));
			}
		}
		0x04 => {
			if let Some((c, s)) = st.bridge.remove(&(conn, sid)) {
				st.bridge.remove(&(c, s));
				let r = if p.first() == Some(&0x02) { 0x02 } else { 0x03 };
				send(st, c, frame(0x04, s, &[r]));
			}
		}
		_ => {}
	}
}

fn leave(st: &mut State, conn: u64) {
	let Some(m) = st.members.remove(&conn) else { return };
	let gone: Vec<(u32, u16)> = st.services.keys().filter(|(mid, _)| *mid == m.member_id).copied().collect();
	for k in gone {
		let mut b = st.services.remove(&k).unwrap();
		b[1] = 0;
		for o in st.members.values() {
			let _ = o.out.send(frame(0xE6, 0, &b));
		}
	}
	let pb = peer_body(0, &m);
	for o in st.members.values() {
		let _ = o.out.send(frame(0xE6, 0, &pb));
	}
	let legs: Vec<((u64, u32), (u64, u32))> = st.bridge.iter().filter(|(k, _)| k.0 == conn).map(|(k, v)| (*k, *v)).collect();
	for (k, (c, s)) in legs {
		st.bridge.remove(&k);
		st.bridge.remove(&(c, s));
		send(st, c, frame(0x04, s, &[0x03]));
	}
}

#[tokio::main]
async fn main() {
	let addr = std::env::args().nth(1).unwrap_or_else(|| "127.0.0.1:6081".into());
	let listener = TcpListener::bind(&addr).await.expect("bind");
	eprintln!("vlan mock relay on ws://{addr}/");
	let state = Arc::new(Mutex::new(State::default()));
	let mut next_conn = 1u64;
	loop {
		let (tcp, _) = listener.accept().await.expect("accept");
		let _ = tcp.set_nodelay(true);
		let conn = next_conn;
		next_conn += 1;
		let state = state.clone();
		tokio::spawn(async move {
			let v2 = |req: &Request, mut resp: Response| {
				if req.headers().get("Sec-WebSocket-Protocol").and_then(|v| v.to_str().ok()).is_some_and(|p| p.contains("wisp-v2")) {
					resp.headers_mut().insert("Sec-WebSocket-Protocol", HeaderValue::from_static("wisp-v2"));
				}
				Ok(resp)
			};
			let Ok(ws) = tokio_tungstenite::accept_hdr_async(tcp, v2).await else { return };
			let (mut sink, mut source) = ws.split();
			let mut info = frame(0x05, 0, &[2, 1]);
			for (id, meta) in [(0x01u8, vec![]), (0xE2, vec![]), (0xE4, (1u32 << 20).to_le_bytes().to_vec()), (0xE6, vec![1, 1, 10, 66, 0, 0, 16])] {
				info.push(id);
				info.extend_from_slice(&(meta.len() as u32).to_le_bytes());
				info.extend_from_slice(&meta);
			}
			if sink.send(Message::Binary(info.into())).await.is_err() {
				return;
			}
			// the client's INFO, then the CONTINUE on stream 0 that ends the handshake
			let Some(Ok(Message::Binary(_client_info))) = source.next().await else { return };
			if sink.send(Message::Binary(frame(0x03, 0, &128u32.to_le_bytes()).into())).await.is_err() {
				return;
			}
			let (tx, mut rx) = mpsc::unbounded_channel::<Vec<u8>>();
			state.lock().unwrap().members.insert(conn, Member { member_id: 0, vip: Ipv4Addr::UNSPECIFIED, name: String::new(), out: tx, listeners: HashSet::new(), next_stream: 0x8000_0001, next_port: 49152 });
			let writer = tokio::spawn(async move {
				while let Some(f) = rx.recv().await {
					if sink.send(Message::Binary(f.into())).await.is_err() {
						break;
					}
				}
			});
			while let Some(Ok(msg)) = source.next().await {
				let Message::Binary(b) = msg else { continue };
				if b.len() < 5 {
					continue;
				}
				let sid = u32::from_le_bytes(b[1..5].try_into().unwrap());
				handle(&mut state.lock().unwrap(), conn, b[0], sid, &b[5..]);
			}
			leave(&mut state.lock().unwrap(), conn);
			writer.abort();
		});
	}
}
