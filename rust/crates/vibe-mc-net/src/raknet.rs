//! RakNet as Minecraft Bedrock Edition uses it (RakNet protocol 11): the offline messages that
//! answer LAN discovery pings and open a connection, and the reliability layer of a connection
//! (frame sets, ACK and NACK, reliable ordered frames, split packets). It has no socket of its
//! own: the server feeds it datagrams from a UDP socket or a Wisp vLAN UDP stream, and so does
//! the test bot, so both sides share the wire format and only the server's handling differs.

use std::collections::{BTreeSet, HashMap, VecDeque};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::time::{Duration, Instant};

/// The "offline message" marker every unconnected RakNet packet carries.
pub const MAGIC: [u8; 16] = [0x00, 0xFF, 0xFF, 0x00, 0xFE, 0xFE, 0xFE, 0xFE, 0xFD, 0xFD, 0xFD, 0xFD, 0x12, 0x34, 0x56, 0x78];

/// The RakNet protocol version of current Bedrock clients.
pub const PROTOCOL: u8 = 11;

pub const ID_CONNECTED_PING: u8 = 0x00;
pub const ID_UNCONNECTED_PING: u8 = 0x01;
pub const ID_UNCONNECTED_PING_OPEN: u8 = 0x02;
pub const ID_CONNECTED_PONG: u8 = 0x03;
pub const ID_OPEN_REQUEST_1: u8 = 0x05;
pub const ID_OPEN_REPLY_1: u8 = 0x06;
pub const ID_OPEN_REQUEST_2: u8 = 0x07;
pub const ID_OPEN_REPLY_2: u8 = 0x08;
pub const ID_CONNECTION_REQUEST: u8 = 0x09;
pub const ID_CONNECTION_ACCEPTED: u8 = 0x10;
pub const ID_NEW_INCOMING: u8 = 0x13;
pub const ID_DISCONNECT: u8 = 0x15;
pub const ID_INCOMPATIBLE: u8 = 0x19;
pub const ID_UNCONNECTED_PONG: u8 = 0x1C;
pub const ID_GAME: u8 = 0xFE;
pub const ID_NACK: u8 = 0xA0;
pub const ID_ACK: u8 = 0xC0;
pub const ID_FRAME_SET: u8 = 0x84;

/// System addresses in Connection Request Accepted and New Incoming Connection. Bedrock sends 20,
/// where stock RakNet sends 10.
pub const SYSTEM_ADDRESSES: usize = 20;

/// Bytes a datagram loses to the IPv4 and UDP headers, which a client counts in its MTU.
const IP_UDP: usize = 28;
/// A frame set header: id and a 24-bit sequence number.
const SET_HEADER: usize = 4;
/// A reliable ordered frame header, and what a split adds to it.
const FRAME_HEADER: usize = 10;
const SPLIT_HEADER: usize = 10;

/// Splits in flight per connection and parts per split: a peer cannot make the server buffer
/// more than this many fragments.
const MAX_SPLITS: usize = 32;
const MAX_SPLIT_PARTS: u32 = 1024;
/// Frames that wait for an earlier ordered frame.
const MAX_ORDER_QUEUE: usize = 4096;

/// Resent when no ACK came in this long.
const RESEND_AFTER: Duration = Duration::from_millis(300);

pub fn u24(b: &[u8]) -> u32 {
	b[0] as u32 | (b[1] as u32) << 8 | (b[2] as u32) << 16
}

pub fn put_u24(out: &mut Vec<u8>, v: u32) {
	out.extend_from_slice(&v.to_le_bytes()[..3]);
}

/// A RakNet system address: IPv4 with each byte inverted, or the IPv6 sockaddr layout.
pub fn put_address(out: &mut Vec<u8>, a: SocketAddr) {
	match a {
		SocketAddr::V4(v4) => {
			out.push(4);
			out.extend(v4.ip().octets().iter().map(|b| !b));
			out.extend_from_slice(&v4.port().to_be_bytes());
		}
		SocketAddr::V6(v6) => {
			out.push(6);
			// AF_INET6 as Windows numbers it, little-endian
			out.extend_from_slice(&23u16.to_le_bytes());
			out.extend_from_slice(&v6.port().to_be_bytes());
			out.extend_from_slice(&v6.flowinfo().to_be_bytes());
			out.extend_from_slice(&v6.ip().octets());
			out.extend_from_slice(&v6.scope_id().to_be_bytes());
		}
	}
}

/// Reads a system address; returns it and the bytes it took.
pub fn read_address(b: &[u8]) -> Option<(SocketAddr, usize)> {
	match *b.first()? {
		4 if b.len() >= 7 => {
			let ip = Ipv4Addr::new(!b[1], !b[2], !b[3], !b[4]);
			Some((SocketAddr::new(IpAddr::V4(ip), u16::from_be_bytes([b[5], b[6]])), 7))
		}
		6 if b.len() >= 29 => {
			let port = u16::from_be_bytes([b[3], b[4]]);
			let ip: [u8; 16] = b[9..25].try_into().ok()?;
			Some((SocketAddr::new(IpAddr::V6(ip.into()), port), 29))
		}
		_ => None,
	}
}

pub fn put_string(out: &mut Vec<u8>, s: &str) {
	out.extend_from_slice(&(s.len() as u16).to_be_bytes());
	out.extend_from_slice(s.as_bytes());
}

/// Unconnected Pong: the answer to a LAN or server list ping, carrying the MOTD line.
pub fn unconnected_pong(ping_time: i64, server_guid: u64, motd: &str) -> Vec<u8> {
	let mut b = vec![ID_UNCONNECTED_PONG];
	b.extend_from_slice(&ping_time.to_be_bytes());
	b.extend_from_slice(&server_guid.to_be_bytes());
	b.extend_from_slice(&MAGIC);
	put_string(&mut b, motd);
	b
}

pub fn unconnected_ping(time: i64, client_guid: u64) -> Vec<u8> {
	let mut b = vec![ID_UNCONNECTED_PING];
	b.extend_from_slice(&time.to_be_bytes());
	b.extend_from_slice(&MAGIC);
	b.extend_from_slice(&client_guid.to_be_bytes());
	b
}

/// One frame of a frame set. Only the fields its reliability uses are on the wire.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Frame {
	pub reliability: u8,
	pub reliable_index: u32,
	pub sequence_index: u32,
	pub order_index: u32,
	pub order_channel: u8,
	/// count, id and index of a split packet's part
	pub split: Option<(u32, u16, u32)>,
	pub body: Vec<u8>,
}

pub const UNRELIABLE: u8 = 0;
pub const RELIABLE_ORDERED: u8 = 3;

fn is_reliable(r: u8) -> bool {
	matches!(r, 2 | 3 | 4 | 6 | 7)
}

fn is_sequenced(r: u8) -> bool {
	matches!(r, 1 | 4)
}

fn is_ordered(r: u8) -> bool {
	matches!(r, 1 | 3 | 4 | 7)
}

impl Frame {
	fn encoded_len(&self) -> usize {
		3 + if is_reliable(self.reliability) { 3 } else { 0 }
			+ if is_sequenced(self.reliability) { 3 } else { 0 }
			+ if is_ordered(self.reliability) { 4 } else { 0 }
			+ if self.split.is_some() { SPLIT_HEADER } else { 0 }
			+ self.body.len()
	}

	fn encode(&self, out: &mut Vec<u8>) {
		out.push(self.reliability << 5 | if self.split.is_some() { 0x10 } else { 0 });
		out.extend_from_slice(&((self.body.len() * 8) as u16).to_be_bytes());
		if is_reliable(self.reliability) {
			put_u24(out, self.reliable_index);
		}
		if is_sequenced(self.reliability) {
			put_u24(out, self.sequence_index);
		}
		if is_ordered(self.reliability) {
			put_u24(out, self.order_index);
			out.push(self.order_channel);
		}
		if let Some((count, id, index)) = self.split {
			out.extend_from_slice(&count.to_be_bytes());
			out.extend_from_slice(&id.to_be_bytes());
			out.extend_from_slice(&index.to_be_bytes());
		}
		out.extend_from_slice(&self.body);
	}
}

pub fn encode_frame_set(seq: u32, frames: &[Frame]) -> Vec<u8> {
	let mut out = vec![ID_FRAME_SET];
	put_u24(&mut out, seq);
	for f in frames {
		f.encode(&mut out);
	}
	out
}

/// The sequence number and frames of a frame set, or None if it is malformed.
pub fn decode_frame_set(d: &[u8]) -> Option<(u32, Vec<Frame>)> {
	if d.len() < SET_HEADER || d[0] & 0x80 == 0 {
		return None;
	}
	let seq = u24(&d[1..4]);
	let mut p = 4;
	let mut frames = Vec::new();
	while p < d.len() {
		let flags = d[p];
		let reliability = flags >> 5;
		let bits = u16::from_be_bytes([*d.get(p + 1)?, *d.get(p + 2)?]) as usize;
		p += 3;
		let mut f = Frame { reliability, reliable_index: 0, sequence_index: 0, order_index: 0, order_channel: 0, split: None, body: Vec::new() };
		if is_reliable(reliability) {
			f.reliable_index = u24(d.get(p..p + 3)?);
			p += 3;
		}
		if is_sequenced(reliability) {
			f.sequence_index = u24(d.get(p..p + 3)?);
			p += 3;
		}
		if is_ordered(reliability) {
			f.order_index = u24(d.get(p..p + 3)?);
			f.order_channel = *d.get(p + 3)?;
			p += 4;
		}
		if flags & 0x10 != 0 {
			let s = d.get(p..p + 10)?;
			f.split = Some((u32::from_be_bytes(s[0..4].try_into().unwrap()), u16::from_be_bytes([s[4], s[5]]), u32::from_be_bytes(s[6..10].try_into().unwrap())));
			p += 10;
		}
		let n = bits.div_ceil(8);
		f.body = d.get(p..p + n)?.to_vec();
		p += n;
		frames.push(f);
	}
	Some((seq, frames))
}

/// ACK or NACK of `seqs`, with runs of consecutive numbers as ranges.
pub fn encode_ack(id: u8, seqs: &BTreeSet<u32>) -> Vec<u8> {
	let mut records: Vec<(u32, u32)> = Vec::new();
	for &s in seqs {
		match records.last_mut() {
			Some((_, end)) if *end + 1 == s => *end = s,
			_ => records.push((s, s)),
		}
	}
	let mut out = vec![id];
	out.extend_from_slice(&(records.len() as u16).to_be_bytes());
	for (a, b) in records {
		if a == b {
			out.push(1);
			put_u24(&mut out, a);
		} else {
			out.push(0);
			put_u24(&mut out, a);
			put_u24(&mut out, b);
		}
	}
	out
}

pub fn decode_ack(d: &[u8]) -> Vec<u32> {
	let mut out = Vec::new();
	let Some(n) = d.get(1..3).map(|b| u16::from_be_bytes([b[0], b[1]])) else { return out };
	let mut p = 3;
	for _ in 0..n {
		let Some(&single) = d.get(p) else { break };
		let Some(a) = d.get(p + 1..p + 4).map(u24) else { break };
		if single != 0 {
			out.push(a);
			p += 4;
		} else {
			let Some(b) = d.get(p + 4..p + 7).map(u24) else { break };
			// a peer acks what it got; a range wider than a few thousand is not real
			out.extend(a..=b.min(a.saturating_add(4096)));
			p += 7;
		}
	}
	out
}

type SplitParts = (u32, Vec<Option<Vec<u8>>>);

/// The reliability layer of one connection, either side. Datagrams in go to `receive`, which
/// returns the complete packets in order; `flush` returns the datagrams to send (ACKs, resends
/// and queued frames).
pub struct Session {
	pub mtu: usize,
	send_seq: u32,
	reliable_index: u32,
	order_index: u32,
	split_id: u16,
	queued: VecDeque<Frame>,
	unacked: HashMap<u32, (Vec<Frame>, Instant)>,
	to_ack: BTreeSet<u32>,
	resend_now: Vec<Frame>,
	/// every reliable index below `seen_base` has arrived; `seen` holds the ones above it
	seen_base: u32,
	seen: BTreeSet<u32>,
	/// split id to part count and the parts that arrived
	splits: HashMap<u16, SplitParts>,
	order_expected: [u32; 32],
	order_waiting: [HashMap<u32, Vec<u8>>; 32],
	pub last_heard: Instant,
}

impl Session {
	pub fn new(mtu: usize) -> Self {
		Session {
			mtu: mtu.clamp(400, 1500),
			send_seq: 0,
			reliable_index: 0,
			order_index: 0,
			split_id: 0,
			queued: VecDeque::new(),
			unacked: HashMap::new(),
			to_ack: BTreeSet::new(),
			resend_now: Vec::new(),
			seen_base: 0,
			seen: BTreeSet::new(),
			splits: HashMap::new(),
			order_expected: [0; 32],
			order_waiting: std::array::from_fn(|_| HashMap::new()),
			last_heard: Instant::now(),
		}
	}

	fn room(&self) -> usize {
		self.mtu - IP_UDP - SET_HEADER
	}

	/// Queues `body` reliable and ordered on channel 0, split when it does not fit one datagram.
	pub fn send(&mut self, body: &[u8]) {
		let order_index = self.order_index;
		self.order_index += 1;
		let whole = self.room() - FRAME_HEADER;
		if body.len() <= whole {
			let reliable_index = self.next_reliable();
			self.queued.push_back(Frame { reliability: RELIABLE_ORDERED, reliable_index, sequence_index: 0, order_index, order_channel: 0, split: None, body: body.to_vec() });
			return;
		}
		let part = whole - SPLIT_HEADER;
		let count = body.len().div_ceil(part) as u32;
		let id = self.split_id;
		self.split_id = self.split_id.wrapping_add(1);
		for (i, chunk) in body.chunks(part).enumerate() {
			let reliable_index = self.next_reliable();
			self.queued.push_back(Frame { reliability: RELIABLE_ORDERED, reliable_index, sequence_index: 0, order_index, order_channel: 0, split: Some((count, id, i as u32)), body: chunk.to_vec() });
		}
	}

	/// Queues `body` unreliable, for pings and pongs.
	pub fn send_unreliable(&mut self, body: &[u8]) {
		self.queued.push_back(Frame { reliability: UNRELIABLE, reliable_index: 0, sequence_index: 0, order_index: 0, order_channel: 0, split: None, body: body.to_vec() });
	}

	fn next_reliable(&mut self) -> u32 {
		let i = self.reliable_index;
		self.reliable_index = (self.reliable_index + 1) & 0xFF_FFFF;
		i
	}

	/// Takes one datagram of a connected peer: an ACK, a NACK or a frame set. Returns the packets
	/// it completed, in order.
	pub fn receive(&mut self, d: &[u8], now: Instant) -> Vec<Vec<u8>> {
		self.last_heard = now;
		let Some(&id) = d.first() else { return Vec::new() };
		if id & 0xE0 == ID_ACK {
			for s in decode_ack(d) {
				self.unacked.remove(&s);
			}
			return Vec::new();
		}
		if id & 0xE0 == ID_NACK {
			for s in decode_ack(d) {
				if let Some((frames, _)) = self.unacked.remove(&s) {
					self.resend_now.extend(frames);
				}
			}
			return Vec::new();
		}
		let Some((seq, frames)) = decode_frame_set(d) else { return Vec::new() };
		self.to_ack.insert(seq);
		let mut out = Vec::new();
		for f in frames {
			if is_reliable(f.reliability) && !self.first_time(f.reliable_index) {
				continue;
			}
			let Some(body) = self.reassemble(&f) else { continue };
			if f.reliability == RELIABLE_ORDERED || f.reliability == 7 {
				self.order(f.order_channel, f.order_index, body, &mut out);
			} else {
				out.push(body);
			}
		}
		out
	}

	fn first_time(&mut self, index: u32) -> bool {
		if index < self.seen_base || !self.seen.insert(index) {
			return false;
		}
		while self.seen.remove(&self.seen_base) {
			self.seen_base += 1;
		}
		// a peer that skips indices for ever would grow the set; past a window, give up on the gap
		if self.seen.len() > 8192 {
			self.seen_base = *self.seen.iter().next().unwrap();
		}
		true
	}

	fn reassemble(&mut self, f: &Frame) -> Option<Vec<u8>> {
		let Some((count, id, index)) = f.split else { return Some(f.body.clone()) };
		if count == 0 || count > MAX_SPLIT_PARTS || index >= count {
			return None;
		}
		if !self.splits.contains_key(&id) && self.splits.len() >= MAX_SPLITS {
			return None;
		}
		let entry = self.splits.entry(id).or_insert_with(|| (count, vec![None; count as usize]));
		if entry.0 != count {
			return None;
		}
		entry.1[index as usize] = Some(f.body.clone());
		if entry.1.iter().any(Option::is_none) {
			return None;
		}
		let (_, parts) = self.splits.remove(&id).unwrap();
		Some(parts.into_iter().flatten().flatten().collect())
	}

	fn order(&mut self, channel: u8, index: u32, body: Vec<u8>, out: &mut Vec<Vec<u8>>) {
		let c = (channel & 31) as usize;
		if index < self.order_expected[c] {
			return;
		}
		if index > self.order_expected[c] {
			if self.order_waiting[c].len() < MAX_ORDER_QUEUE {
				self.order_waiting[c].insert(index, body);
			}
			return;
		}
		out.push(body);
		self.order_expected[c] += 1;
		while let Some(b) = self.order_waiting[c].remove(&self.order_expected[c]) {
			out.push(b);
			self.order_expected[c] += 1;
		}
	}

	/// The datagrams to send now: the ACK of what arrived, frames a NACK or a timeout asks for
	/// again, and the queued frames packed into as few frame sets as fit.
	pub fn flush(&mut self, now: Instant) -> Vec<Vec<u8>> {
		let mut out = Vec::new();
		if !self.to_ack.is_empty() {
			out.push(encode_ack(ID_ACK, &self.to_ack));
			self.to_ack.clear();
		}
		let late: Vec<u32> = self.unacked.iter().filter(|(_, (_, at))| now.duration_since(*at) >= RESEND_AFTER).map(|(s, _)| *s).collect();
		for s in late {
			if let Some((frames, _)) = self.unacked.remove(&s) {
				self.resend_now.extend(frames);
			}
		}
		let mut frames: VecDeque<Frame> = self.resend_now.drain(..).collect();
		frames.extend(self.queued.drain(..));
		let room = self.room();
		while !frames.is_empty() {
			let mut set = Vec::new();
			let mut used = 0;
			while let Some(f) = frames.front() {
				if !set.is_empty() && used + f.encoded_len() > room {
					break;
				}
				used += f.encoded_len();
				set.push(frames.pop_front().unwrap());
			}
			let seq = self.send_seq;
			self.send_seq = (self.send_seq + 1) & 0xFF_FFFF;
			out.push(encode_frame_set(seq, &set));
			let reliable: Vec<Frame> = set.into_iter().filter(|f| is_reliable(f.reliability)).collect();
			if !reliable.is_empty() {
				self.unacked.insert(seq, (reliable, now));
			}
		}
		out
	}

	/// Whether everything sent has been acknowledged.
	pub fn idle(&self) -> bool {
		self.unacked.is_empty() && self.queued.is_empty() && self.resend_now.is_empty()
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn magic_and_ping_layout() {
		let p = unconnected_ping(0x0102030405060708, 0xAABB);
		assert_eq!(p[0], 0x01);
		assert_eq!(&p[1..9], &[1, 2, 3, 4, 5, 6, 7, 8]);
		assert_eq!(&p[9..25], &MAGIC);
		assert_eq!(p.len(), 33);
		let pong = unconnected_pong(7, 9, "MCPE;x;");
		assert_eq!(pong[0], 0x1C);
		assert_eq!(&pong[17..33], &MAGIC);
		assert_eq!(&pong[33..35], &[0, 7]);
	}

	#[test]
	fn address_round_trip_inverts_ipv4() {
		let a: SocketAddr = "10.66.1.2:19132".parse().unwrap();
		let mut b = Vec::new();
		put_address(&mut b, a);
		assert_eq!(b, [4, !10, !66, !1, !2, 0x4A, 0xBC]);
		assert_eq!(read_address(&b), Some((a, 7)));
		let a6: SocketAddr = "[::1]:19133".parse().unwrap();
		let mut b = Vec::new();
		put_address(&mut b, a6);
		assert_eq!(read_address(&b), Some((a6, 29)));
	}

	#[test]
	fn acks_use_ranges() {
		let s: BTreeSet<u32> = [1, 2, 3, 7, 9, 10].into_iter().collect();
		let a = encode_ack(ID_ACK, &s);
		assert_eq!(&a[..3], &[0xC0, 0, 3]);
		assert_eq!(decode_ack(&a), vec![1, 2, 3, 7, 9, 10]);
	}

	#[test]
	fn big_packets_split_and_come_back_in_order_through_loss() {
		let now = Instant::now();
		let mut a = Session::new(1400);
		let mut b = Session::new(1400);
		let big: Vec<u8> = (0..10_000u32).map(|i| i as u8).collect();
		a.send(b"first");
		a.send(&big);
		a.send(b"third");
		let sets = a.flush(now);
		assert!(sets.len() >= 8, "10 kB in 1400-byte datagrams");
		assert!(sets.iter().all(|s| s.len() <= 1400 - 28));
		// lose the second datagram, deliver the rest twice and out of order
		let mut got = Vec::new();
		for s in sets.iter().enumerate().filter(|(i, _)| *i != 1).map(|(_, s)| s).rev() {
			got.extend(b.receive(s, now));
			got.extend(b.receive(s, now));
		}
		assert_eq!(got, vec![b"first".to_vec()], "the big packet and the one after it wait for the lost part");
		// b's ACK tells a what arrived; a resends the rest after its timeout
		for d in b.flush(now) {
			a.receive(&d, now);
		}
		let resent = a.flush(now + RESEND_AFTER);
		assert_eq!(resent.len(), 1);
		for s in &resent {
			got.extend(b.receive(s, now));
		}
		assert_eq!(got, vec![b"first".to_vec(), big, b"third".to_vec()]);
		for d in b.flush(now) {
			a.receive(&d, now);
		}
		assert!(a.idle());
	}
}
