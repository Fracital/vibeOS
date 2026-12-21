//! The in-worker Wisp v1 network stack of src/dos/wispNet.ts: ARP, IPv4, ICMP echo, UDP, a
//! DHCP server, DNS (synthetic answers and a TTL cache), a TCP endpoint per guest connection
//! and the HTTP/HTTPS proxy on 10.0.2.2:8080, with every guest flow carried as a Wisp stream
//! over one relay connection. Frames to the guest leave through `GuestNic`, Wisp packets
//! through `WispTransport`; nothing here opens a socket or reads a clock, so the same code
//! runs natively and in wasm32. Time comes in as milliseconds on every entry point, and
//! `poll` fires the retransmission and relay-probe timers the TS ran on setTimeout.
//!
//! Byte for byte on the wire this matches the TS (tests/wisp_parity.rs). Map iteration
//! order matters for that (teardown RSTs, stream flushes, UDP eviction), so the maps here
//! keep insertion order the way a JS Map does.

mod guest;
mod proxy;
pub mod relay;
mod tcp;
pub mod text;

use std::collections::{HashMap, VecDeque};

pub use relay::{RELAY_ENDPOINTS, RELAY_PROBE_TIMEOUT_MS, RelaySelector};

use crate::device::IrqSink;
use crate::ne2000::Ne2000;

pub const GUEST_IP: u32 = 0x0A00_020F;
pub const GATEWAY_IP: u32 = 0x0A00_0202;
pub const DNS_IP: u32 = 0x0A00_0203;
pub const HTTP_PROXY_PORT: u16 = 8080;
pub const SUBNET_MASK: u32 = 0xFFFF_FF00;
pub const UPSTREAM_DNS_IP_STR: &str = "1.1.1.1";
pub const SYNTHETIC_IP_BASE: u32 = 0xC612_0000;
const SYNTHETIC_IP_MASK: u32 = 0xFFFE_0000;
const SYNTHETIC_IP_COUNT: u32 = 0x20000;
const SYNTHETIC_DNS_TTL_SEC: u32 = 600;
pub const GATEWAY_MAC: [u8; 6] = [0x52, 0x55, 0x0A, 0x00, 0x02, 0x02];
const BROADCAST_MAC: [u8; 6] = [0xFF; 6];

const ETH_HDR_LEN: usize = 14;
const ETH_TYPE_IPV4: u16 = 0x0800;
const ETH_TYPE_ARP: u16 = 0x0806;
const IP_HDR_LEN: usize = 20;
const IP_PROTO_ICMP: u8 = 1;
const IP_PROTO_TCP: u8 = 6;
const IP_PROTO_UDP: u8 = 17;
const UDP_HDR_LEN: usize = 8;
const TCP_HDR_LEN: usize = 20;
const TCP_MSS: u32 = 1460;
const TCP_WINDOW: i64 = 65535;
const TCP_RTO_MIN_MS: f64 = 200.0;
const TCP_RTO_MAX_MS: f64 = 8000.0;
const TCP_LINGER_MS: f64 = 60_000.0;
const TCP_FLAG_FIN: u8 = 0x01;
const TCP_FLAG_SYN: u8 = 0x02;
const TCP_FLAG_RST: u8 = 0x04;
const TCP_FLAG_PSH: u8 = 0x08;
const TCP_FLAG_ACK: u8 = 0x10;

pub const WISP_CONNECT: u8 = 0x01;
pub const WISP_DATA: u8 = 0x02;
pub const WISP_CONTINUE: u8 = 0x03;
pub const WISP_CLOSE: u8 = 0x04;
pub const WISP_STREAM_TCP: u8 = 0x01;
pub const WISP_STREAM_UDP: u8 = 0x02;
const WISP_CLOSE_VOLUNTARY: u8 = 0x02;
const DEFAULT_WISP_BUFFER_SIZE: u32 = 127;
const MAX_PENDING_WISP_CHUNKS: usize = 2048;
/// Guest bytes a TCP stream may queue past the relay's CONTINUE credit; the advertised window
/// closes only over the last 64 KiB before it, and nothing the guest was ACKed for is dropped.
const WISP_TCP_BACKLOG_LIMIT: i64 = 16 * 1024 * 1024;
const MAX_DNS_CACHE_ENTRIES: usize = 2048;
const MAX_DNS_TTL_SEC: u32 = 300;
const MAX_UDP_FLOWS: usize = 512;
/// The TS scratch buffers are 2048-byte Uint8Arrays: writes past the end vanish, and frames or
/// Wisp packets that would not fit are refused or truncated exactly where the TS does.
const SCRATCH: usize = 2048;

/// The guest side: the NIC receive path (Ne2000Nic.receiveFrame and flushRxIrq).
pub trait GuestNic {
	/// False when the RX ring is full or the NIC is stopped.
	fn receive_frame(&mut self, frame: &[u8], defer_irq: bool) -> bool;
	fn flush_rx_irq(&mut self);
}

/// The NE2000 port as the stack's guest NIC.
pub struct NicPort<'a> {
	pub nic: &'a mut Ne2000,
	pub irq: &'a mut IrqSink,
}

impl GuestNic for NicPort<'_> {
	fn receive_frame(&mut self, frame: &[u8], defer_irq: bool) -> bool {
		self.nic.receive_frame(self.irq, frame, defer_irq)
	}
	fn flush_rx_irq(&mut self) {
		self.nic.flush_rx_irq(self.irq);
	}
}

/// The relay side: WebSocket-like connections to a Wisp relay. The host feeds the
/// connection's events back through `on_open`, `on_message` and `on_close` with the id that
/// `open` returned.
pub trait WispTransport {
	/// Starts connecting; None when the connection could not even be created (the TS
	/// WebSocket constructor threw).
	fn open(&mut self, url: &str) -> Option<u64>;
	/// WebSocket.readyState: 0 connecting, 1 open, 2 closing, 3 closed.
	fn ready_state(&self, id: u64) -> u8;
	/// Sends one binary message; false where WebSocket.send would throw.
	fn send(&mut self, id: u64, data: &[u8]) -> bool;
	fn close(&mut self, id: u64);
}

/// Cumulative counters (WispNetStats); callers take two samples to get rates.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct WispNetStats {
	pub frames_from_guest: u64,
	pub frames_to_guest: u64,
	pub bytes_from_guest: u64,
	pub bytes_to_guest: u64,
	pub bytes_to_relay: u64,
	pub bytes_from_relay: u64,
	pub tcp_active: u64,
	pub udp_active: u64,
	pub connects_total: u64,
	/// CONNECT to the first relay DATA on a guest TCP stream, smoothed (ms); 0 until one answers.
	pub relay_latency_ms: f64,
	pub frames_dropped_rx_full: u64,
}

impl WispNetStats {
	/// The TS getStats() object, for tests and diagnostics.
	pub fn to_json(&self) -> serde_json::Value {
		serde_json::json!({
			"framesFromGuest": self.frames_from_guest,
			"framesToGuest": self.frames_to_guest,
			"bytesFromGuest": self.bytes_from_guest,
			"bytesToGuest": self.bytes_to_guest,
			"bytesToRelay": self.bytes_to_relay,
			"bytesFromRelay": self.bytes_from_relay,
			"tcpActive": self.tcp_active,
			"udpActive": self.udp_active,
			"connectsTotal": self.connects_total,
			"relayLatencyMs": self.relay_latency_ms,
			"framesDroppedRxFull": self.frames_dropped_rx_full,
		})
	}
}

#[derive(Clone, Debug)]
pub struct WispNetOptions {
	/// A relay URL that is not one of RELAY_ENDPOINTS sticks; known ones fail over.
	pub wisp_url: Option<String>,
	/// Route guest TCP port 80 to the built-in proxy (default on).
	pub intercept_http: bool,
	/// Answer A queries with synthetic 198.18.0.0/15 addresses mapped back to names (default on).
	pub synthetic_dns: bool,
}

impl Default for WispNetOptions {
	fn default() -> Self {
		WispNetOptions { wisp_url: None, intercept_http: true, synthetic_dns: true }
	}
}

/// An HTTP request the proxy hands to the host (fetchForGuest with the host's fetcher). The
/// host answers with `complete_http`.
#[derive(Clone, Debug, PartialEq)]
pub struct ProxyHttpRequest {
	pub id: u64,
	pub method: String,
	pub url: String,
	/// In the order the guest sent them; names lowercased, a repeated name keeps its first slot.
	pub headers: Vec<(String, String)>,
	pub body: Option<Vec<u8>>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ProxyHttpResponse {
	pub status: u16,
	pub status_text: String,
	pub headers: Vec<(String, String)>,
	pub body: Vec<u8>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TcpState {
	SynRcvd,
	Established,
	Closed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ProxyMode {
	Reading,
	Fetching,
	Tunnel,
}

#[derive(Clone, Debug)]
struct HttpProxyState {
	mode: ProxyMode,
	chunks: Vec<Vec<u8>>,
	buffered_bytes: usize,
	header_end: i64,
	content_length: f64,
	method: String,
	target: String,
	headers: Vec<(String, String)>,
	intercept_host: Option<String>,
}

type FlowKey = (u16, u32, u16);

#[derive(Clone, Debug)]
struct TcpConn {
	key: FlowKey,
	stream_id: u64,
	guest_ip: u32,
	guest_port: u16,
	remote_ip: u32,
	remote_port: u16,
	guest_seq: u32,
	host_seq: u32,
	state: TcpState,
	wisp_credit: u32,
	wisp_pending: VecDeque<Vec<u8>>,
	wisp_pending_bytes: i64,
	connect_at_ms: Option<f64>,
	answered: bool,
	snd_una: u32,
	snd_buf: VecDeque<Vec<u8>>,
	snd_buf_head_off: usize,
	snd_buf_bytes: i64,
	snd_sent: i64,
	snd_wnd: i64,
	mss: u32,
	queued_any_data: bool,
	fin_queued: bool,
	fin_sent: bool,
	guest_fin: bool,
	dup_acks: u32,
	rto_ms: f64,
	/// (due, sequence) of the armed retransmission timer.
	rto_timer: Option<(f64, u64)>,
	closed_at_ms: f64,
	proxy: Option<HttpProxyState>,
	/// Host fetches still outstanding; the slot stays allocated until they complete.
	pending_fetches: u32,
}

#[derive(Clone, Debug)]
struct UdpFlow {
	key: FlowKey,
	stream_id: u64,
	guest_ip: u32,
	guest_port: u16,
	remote_ip: u32,
	remote_port: u16,
	is_dns: bool,
	pending_dns_key: Option<(String, u16)>,
	wisp_credit: u32,
	wisp_pending: VecDeque<Vec<u8>>,
	last_used_ms: f64,
}

#[derive(Clone, Debug)]
enum Stream {
	Tcp(TcpConn),
	Udp(UdpFlow),
}

impl Stream {
	fn stream_id(&self) -> u64 {
		match self {
			Stream::Tcp(c) => c.stream_id,
			Stream::Udp(f) => f.stream_id,
		}
	}
}

/// A JS Map: lookups by key, iteration in insertion order, set on an existing key keeps its
/// position.
#[derive(Clone, Debug)]
struct OMap<K, V> {
	v: Vec<(K, V)>,
}

impl<K: PartialEq + Clone, V: Clone> OMap<K, V> {
	fn new() -> Self {
		OMap { v: Vec::new() }
	}
	fn get(&self, k: &K) -> Option<&V> {
		self.v.iter().find(|e| e.0 == *k).map(|e| &e.1)
	}
	fn has(&self, k: &K) -> bool {
		self.v.iter().any(|e| e.0 == *k)
	}
	fn set(&mut self, k: K, val: V) {
		match self.v.iter_mut().find(|e| e.0 == k) {
			Some(e) => e.1 = val,
			None => self.v.push((k, val)),
		}
	}
	fn delete(&mut self, k: &K) -> bool {
		match self.v.iter().position(|e| e.0 == *k) {
			Some(i) => {
				self.v.remove(i);
				true
			}
			None => false,
		}
	}
	fn len(&self) -> usize {
		self.v.len()
	}
	fn clear(&mut self) {
		self.v.clear();
	}
	fn values(&self) -> Vec<V> {
		self.v.iter().map(|e| e.1.clone()).collect()
	}
	fn first_key(&self) -> Option<K> {
		self.v.first().map(|e| e.0.clone())
	}
}

struct DnsCacheEntry {
	response: Vec<u8>,
	expires_at_ms: f64,
}

/// A relay connection's probe timer and whether it ever opened.
struct WsInfo {
	opened: bool,
	open_timer: Option<(f64, u64)>,
}

pub struct WispNetworkStack {
	fixed_wisp_url: Option<String>,
	connected_wisp_url: Option<String>,
	failover_attempts: usize,
	/// Endpoint selection shared with the host's probe (relayEndpoints.ts state).
	pub relay: RelaySelector,
	link: Box<dyn WispTransport>,
	ws: Option<u64>,
	ws_open: bool,
	ws_info: HashMap<u64, WsInfo>,
	closed: bool,
	initial_buffer_size: u32,
	next_stream_id: u64,
	next_ip_id: u64,
	tx: Vec<u8>,
	guest_mac: [u8; 6],
	pending_wire: VecDeque<Vec<u8>>,
	slab: Vec<Option<Stream>>,
	free_slots: Vec<usize>,
	gc_candidates: Vec<usize>,
	tcp_by_key: OMap<FlowKey, usize>,
	udp_by_key: OMap<FlowKey, usize>,
	streams_by_id: OMap<u64, usize>,
	dns_cache: OMap<(String, u16), std::rc::Rc<DnsCacheEntry>>,
	intercept_http: bool,
	synthetic_dns: bool,
	synthetic_ip_by_name: HashMap<String, u32>,
	synthetic_name_by_ip: HashMap<u32, String>,
	next_synthetic_index: u32,
	st: WispNetStats,
	timer_seq: u64,
	now: f64,
	next_http_id: u64,
	/// (request id, connection slot) of fetches the host still owes an answer.
	http_pending: Vec<(u64, usize)>,
	/// Requests for the host to fetch; drain with `take_http_requests`.
	http_out: Vec<ProxyHttpRequest>,
}

fn format_ipv4(ip: u32) -> String {
	format!("{}.{}.{}.{}", ip >> 24, (ip >> 16) & 0xFF, (ip >> 8) & 0xFF, ip & 0xFF)
}

/// checksumAccum: big-endian 16-bit words, an odd tail byte as the high half.
pub fn checksum_accum(buf: &[u8], off: usize, len: usize, initial: u32) -> u32 {
	let mut sum = initial as u64;
	let mut i = off;
	let end2 = off + (len & !1);
	while i < end2 {
		sum += ((buf[i] as u64) << 8) | buf[i + 1] as u64;
		i += 2;
	}
	if len & 1 != 0 {
		sum += (buf[i] as u64) << 8;
	}
	sum as u32
}

pub fn checksum_finish(sum: u32) -> u16 {
	let mut s = sum;
	while s >> 16 != 0 {
		s = (s & 0xFFFF) + (s >> 16);
	}
	!(s as u16)
}

pub fn ipv4_checksum(buf: &[u8], ip_off: usize, ihl: usize) -> u16 {
	checksum_finish(checksum_accum(buf, ip_off, ihl, 0))
}

pub fn transport_checksum(buf: &[u8], src: u32, dst: u32, proto: u8, l4_off: usize, l4_len: usize) -> u16 {
	let pseudo = (src >> 16) + (src & 0xFFFF) + (dst >> 16) + (dst & 0xFFFF) + proto as u32 + (l4_len as u32 & 0xFFFF);
	checksum_finish(checksum_accum(buf, l4_off, l4_len, pseudo))
}

fn be16(b: &[u8], o: usize) -> u16 {
	u16::from_be_bytes([b[o], b[o + 1]])
}

fn be32(b: &[u8], o: usize) -> u32 {
	u32::from_be_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]])
}

impl WispNetworkStack {
	pub fn new(guest_mac: [u8; 6], link: Box<dyn WispTransport>, opts: WispNetOptions) -> WispNetworkStack {
		let relay = RelaySelector::new();
		let fixed = opts.wisp_url.filter(|u| !u.is_empty() && !relay.is_known(u));
		WispNetworkStack {
			fixed_wisp_url: fixed,
			connected_wisp_url: None,
			failover_attempts: 0,
			relay,
			link,
			ws: None,
			ws_open: false,
			ws_info: HashMap::new(),
			closed: false,
			initial_buffer_size: DEFAULT_WISP_BUFFER_SIZE,
			next_stream_id: 1,
			next_ip_id: 1,
			tx: vec![0; SCRATCH],
			guest_mac,
			pending_wire: VecDeque::new(),
			slab: Vec::new(),
			free_slots: Vec::new(),
			gc_candidates: Vec::new(),
			tcp_by_key: OMap::new(),
			udp_by_key: OMap::new(),
			streams_by_id: OMap::new(),
			dns_cache: OMap::new(),
			intercept_http: opts.intercept_http,
			synthetic_dns: opts.synthetic_dns,
			synthetic_ip_by_name: HashMap::new(),
			synthetic_name_by_ip: HashMap::new(),
			next_synthetic_index: 1,
			st: WispNetStats::default(),
			timer_seq: 0,
			now: 0.0,
			next_http_id: 1,
			http_pending: Vec::new(),
			http_out: Vec::new(),
		}
	}

	pub fn transport(&mut self) -> &mut dyn WispTransport {
		&mut *self.link
	}

	/// The relay in use: a fixed one, else the one connected to, else the current selection.
	pub fn wisp_url(&self) -> String {
		self.fixed_wisp_url.clone().or_else(|| self.connected_wisp_url.clone()).unwrap_or_else(|| self.relay.url().to_string())
	}

	pub fn stats(&self) -> WispNetStats {
		WispNetStats { tcp_active: self.tcp_by_key.len() as u64, udp_active: self.udp_by_key.len() as u64, ..self.st.clone() }
	}

	pub fn dns_cache_size(&self) -> usize {
		self.dns_cache.len()
	}

	pub fn clear_dns_cache(&mut self) {
		self.dns_cache.clear();
	}

	/// The host name behind a synthetic DNS address, or None for any other address.
	pub fn synthetic_host_for_ip(&self, ip: u32) -> Option<&str> {
		self.synthetic_name_by_ip.get(&ip).map(|s| s.as_str())
	}

	/// HTTP requests the proxy wants fetched since the last call.
	pub fn take_http_requests(&mut self) -> Vec<ProxyHttpRequest> {
		std::mem::take(&mut self.http_out)
	}

	// slab of streams referenced from tcp_by_key / udp_by_key / streams_by_id, as the TS
	// objects are shared between those maps

	fn alloc(&mut self, s: Stream) -> usize {
		match self.free_slots.pop() {
			Some(i) => {
				self.slab[i] = Some(s);
				i
			}
			None => {
				self.slab.push(Some(s));
				self.slab.len() - 1
			}
		}
	}

	fn tcp(&mut self, h: usize) -> &mut TcpConn {
		match self.slab[h].as_mut() {
			Some(Stream::Tcp(c)) => c,
			_ => panic!("wisp_net: slot {} is not a TCP connection", h),
		}
	}

	fn tcp_ref(&self, h: usize) -> &TcpConn {
		match self.slab[h].as_ref() {
			Some(Stream::Tcp(c)) => c,
			_ => panic!("wisp_net: slot {} is not a TCP connection", h),
		}
	}

	fn is_tcp(&self, h: usize) -> bool {
		matches!(self.slab[h], Some(Stream::Tcp(_)))
	}

	fn udp(&mut self, h: usize) -> &mut UdpFlow {
		match self.slab[h].as_mut() {
			Some(Stream::Udp(f)) => f,
			_ => panic!("wisp_net: slot {} is not a UDP flow", h),
		}
	}

	/// Frees slots nothing refers to any more (the TS objects the garbage collector would take).
	fn gc(&mut self) {
		for h in std::mem::take(&mut self.gc_candidates) {
			let Some(s) = self.slab[h].as_ref() else { continue };
			let sid = s.stream_id();
			if self.streams_by_id.get(&sid) == Some(&h) {
				continue;
			}
			let live = match s {
				Stream::Tcp(c) => self.tcp_by_key.get(&c.key) == Some(&h) || c.rto_timer.is_some() || c.pending_fetches > 0,
				Stream::Udp(f) => self.udp_by_key.get(&f.key) == Some(&h),
			};
			if !live {
				self.slab[h] = None;
				self.free_slots.push(h);
			}
		}
	}

	fn forget(&mut self, h: usize) {
		self.gc_candidates.push(h);
	}

	fn begin(&mut self, now: f64) {
		self.now = now;
	}

	fn finish(&mut self) {
		self.gc();
	}

	fn to_guest(&mut self, nic: &mut dyn GuestNic, len: usize, defer: bool) -> bool {
		let ok = nic.receive_frame(&self.tx[..len], defer);
		if ok {
			self.st.frames_to_guest += 1;
			self.st.bytes_to_guest += len as u64;
		} else {
			self.st.frames_dropped_rx_full += 1;
		}
		ok
	}

	/// The full window unless the relay stopped draining this stream for a few MiB.
	fn guest_rx_window(&self, guest_port: u16, remote_ip: u32, remote_port: u16) -> i64 {
		let backlog = match self.tcp_by_key.get(&(guest_port, remote_ip, remote_port)) {
			Some(&h) => self.tcp_ref(h).wisp_pending_bytes,
			None => 0,
		};
		(WISP_TCP_BACKLOG_LIMIT - backlog).clamp(0, TCP_WINDOW)
	}

	fn synthetic_ip_for(&mut self, name: &str) -> u32 {
		if let Some(&ip) = self.synthetic_ip_by_name.get(name) {
			return ip;
		}
		let index = self.next_synthetic_index;
		self.next_synthetic_index = if index + 1 >= SYNTHETIC_IP_COUNT - 1 { 1 } else { index + 1 };
		let ip = SYNTHETIC_IP_BASE + index;
		if let Some(prev) = self.synthetic_name_by_ip.get(&ip).cloned() {
			self.synthetic_ip_by_name.remove(&prev);
		}
		self.synthetic_ip_by_name.insert(name.to_string(), ip);
		self.synthetic_name_by_ip.insert(ip, name.to_string());
		ip
	}

	fn is_synthetic_ip(ip: u32) -> bool {
		ip & SYNTHETIC_IP_MASK == SYNTHETIC_IP_BASE
	}

	/// Relay target for a guest destination: the looked-up name for synthetic addresses.
	fn relay_host_for(&self, ip: u32) -> Option<String> {
		if Self::is_synthetic_ip(ip) {
			return self.synthetic_name_by_ip.get(&ip).cloned();
		}
		Some(format_ipv4(ip))
	}

	/// Shuts the stack down: streams dropped without telling the guest, the relay closed.
	pub fn close(&mut self, nic: &mut dyn GuestNic, now: f64) {
		self.begin(now);
		self.closed = true;
		self.teardown_streams(nic, false);
		self.pending_wire.clear();
		if let Some(id) = self.ws.take() {
			// the TS drops the socket's handlers first, so its probe timer can never act
			if let Some(info) = self.ws_info.get_mut(&id) {
				info.open_timer = None;
			}
			self.link.close(id);
			self.ws_open = false;
		}
		self.finish();
	}

	pub fn is_closed(&self) -> bool {
		self.closed
	}

	fn next_timer_seq(&mut self) -> u64 {
		self.timer_seq += 1;
		self.timer_seq
	}

	fn ensure_web_socket(&mut self, nic: &mut dyn GuestNic) {
		if self.closed {
			return;
		}
		if let Some(id) = self.ws {
			let rs = self.link.ready_state(id);
			if rs == 0 || rs == 1 {
				return;
			}
		}
		let url = self.fixed_wisp_url.clone().unwrap_or_else(|| self.relay.url().to_string());
		let Some(id) = self.link.open(&url) else {
			self.ws = None;
			self.ws_open = false;
			return;
		};
		self.ws = Some(id);
		self.connected_wisp_url = Some(url);
		self.ws_open = self.link.ready_state(id) == 1;
		let opened = self.ws_open;
		// a relay that is down can leave the handshake hanging for the browser's full timeout
		let open_timer = if !opened && self.fixed_wisp_url.is_none() {
			let seq = self.next_timer_seq();
			Some((self.now + RELAY_PROBE_TIMEOUT_MS, seq))
		} else {
			None
		};
		self.ws_info.insert(id, WsInfo { opened, open_timer });
		if self.ws_open {
			self.flush_pending_wire_frames(nic);
		}
	}

	/// The relay connection `id` finished its handshake.
	pub fn on_open(&mut self, nic: &mut dyn GuestNic, id: u64, now: f64) {
		self.begin(now);
		if let Some(info) = self.ws_info.get_mut(&id) {
			info.open_timer = None;
		}
		if self.ws != Some(id) || self.closed {
			self.finish();
			return;
		}
		if let Some(info) = self.ws_info.get_mut(&id) {
			info.opened = true;
		}
		self.ws_open = true;
		self.failover_attempts = 0;
		self.flush_pending_wire_frames(nic);
		self.finish();
	}

	/// A binary message arrived on relay connection `id`.
	pub fn on_message(&mut self, nic: &mut dyn GuestNic, id: u64, data: &[u8], now: f64) {
		self.begin(now);
		if self.ws == Some(id) && !self.closed {
			self.handle_wisp_packet(nic, data);
		}
		self.finish();
	}

	/// Relay connection `id` closed (or failed to open).
	pub fn on_close(&mut self, nic: &mut dyn GuestNic, id: u64, now: f64) {
		self.begin(now);
		self.ws_closed(nic, id);
		self.finish();
	}

	fn ws_closed(&mut self, nic: &mut dyn GuestNic, id: u64) {
		let opened = match self.ws_info.get_mut(&id) {
			Some(info) => {
				info.open_timer = None;
				info.opened
			}
			None => false,
		};
		if self.ws != Some(id) {
			return;
		}
		self.ws_info.remove(&id);
		self.ws = None;
		self.ws_open = false;
		if self.fixed_wisp_url.is_none() && !self.closed {
			let url = self.connected_wisp_url.clone().unwrap_or_default();
			let next = self.relay.report_failure(&url, self.now);
			// never opened: retry queued CONNECTs on the next endpoint instead of failing them
			if !opened && next != url && self.failover_attempts < self.relay.endpoints.len() - 1 {
				self.failover_attempts += 1;
				self.ensure_web_socket(nic);
				return;
			}
		}
		self.failover_attempts = 0;
		self.pending_wire.clear();
		self.teardown_streams(nic, true);
	}

	/// Fires every timer due at or before `now` (TCP retransmission, zero window probes,
	/// relay handshake timeouts), each at its own due time, then sets the clock to `now`.
	pub fn poll(&mut self, nic: &mut dyn GuestNic, now: f64) {
		loop {
			let mut best: Option<(f64, u64, Option<usize>, Option<u64>)> = None;
			for (h, s) in self.slab.iter().enumerate() {
				if let Some(Stream::Tcp(c)) = s {
					if let Some((due, seq)) = c.rto_timer {
						if due <= now && best.is_none_or(|b| (due, seq) < (b.0, b.1)) {
							best = Some((due, seq, Some(h), None));
						}
					}
				}
			}
			for (&id, info) in self.ws_info.iter() {
				if let Some((due, seq)) = info.open_timer {
					if due <= now && best.is_none_or(|b| (due, seq) < (b.0, b.1)) {
						best = Some((due, seq, None, Some(id)));
					}
				}
			}
			let Some((due, _, conn, ws)) = best else { break };
			if due > self.now {
				self.now = due;
			}
			if let Some(h) = conn {
				self.tcp(h).rto_timer = None;
				self.forget(h);
				self.on_tcp_timeout(nic, h);
			} else if let Some(id) = ws {
				let opened = {
					let info = self.ws_info.get_mut(&id).unwrap();
					info.open_timer = None;
					info.opened
				};
				if self.ws == Some(id) && !opened {
					self.link.close(id);
					self.ws_closed(nic, id);
				}
			}
			self.gc();
		}
		if now > self.now {
			self.now = now;
		}
		self.finish();
	}

	/// The earliest pending timer, for a host that sleeps until something is due.
	pub fn next_deadline(&self) -> Option<f64> {
		let tcp = self.slab.iter().filter_map(|s| match s {
			Some(Stream::Tcp(c)) => c.rto_timer.map(|t| t.0),
			_ => None,
		});
		let ws = self.ws_info.values().filter_map(|i| i.open_timer.map(|t| t.0));
		tcp.chain(ws).fold(None, |a: Option<f64>, d| Some(a.map_or(d, |x| x.min(d))))
	}

	fn teardown_streams(&mut self, nic: &mut dyn GuestNic, notify_rst: bool) {
		let conns = self.tcp_by_key.values();
		for &h in &conns {
			self.tcp(h).rto_timer = None;
		}
		if notify_rst {
			for &h in &conns {
				let c = self.tcp_ref(h);
				// connections answered by the in-worker proxy do not depend on the relay
				if c.proxy.as_ref().is_some_and(|p| p.mode != ProxyMode::Tunnel) {
					continue;
				}
				let (ri, rp, gi, gp, hs, gs) = (c.remote_ip, c.remote_port, c.guest_ip, c.guest_port, c.host_seq, c.guest_seq);
				self.send_tcp_segment(nic, ri, rp, gi, gp, hs, gs, TCP_FLAG_RST | TCP_FLAG_ACK, None, false, false);
			}
			for (key, h) in self.tcp_by_key.v.clone() {
				let c = self.tcp(h);
				if c.proxy.as_ref().is_none_or(|p| p.mode == ProxyMode::Tunnel) {
					c.state = TcpState::Closed;
					self.tcp_by_key.delete(&key);
				}
			}
		} else {
			self.tcp_by_key.clear();
		}
		for &h in &conns {
			self.forget(h);
		}
		let held: Vec<usize> = self.udp_by_key.v.iter().map(|e| e.1).chain(self.streams_by_id.v.iter().map(|e| e.1)).collect();
		self.gc_candidates.extend(held);
		self.udp_by_key.clear();
		self.streams_by_id.clear();
	}

	fn flush_pending_wire_frames(&mut self, nic: &mut dyn GuestNic) {
		let Some(id) = self.ws else { return };
		if !self.ws_open {
			return;
		}
		while let Some(frame) = self.pending_wire.pop_front() {
			if !self.link.send(id, &frame) {
				break;
			}
		}
		for h in self.streams_by_id.values() {
			if self.slab[h].is_some() {
				self.flush_stream_pending(nic, h);
			}
		}
	}

	fn send_wisp_connect(&mut self, nic: &mut dyn GuestNic, stream_id: u64, stream_type: u8, port: u16, host: &str) {
		self.ensure_web_socket(nic);
		let units = text::utf16(host);
		let mut pkt = Vec::with_capacity(8 + units.len());
		pkt.push(WISP_CONNECT);
		pkt.extend_from_slice(&(stream_id as u32).to_le_bytes());
		pkt.push(stream_type);
		pkt.extend_from_slice(&port.to_le_bytes());
		pkt.extend(units.iter().map(|u| (*u & 0x7F) as u8));
		// writes past the 2048-byte scratch buffer are lost in the TS
		pkt.truncate(SCRATCH);
		match self.ws {
			Some(id) if self.ws_open => {
				self.link.send(id, &pkt);
			}
			_ => {
				if self.pending_wire.len() < MAX_PENDING_WISP_CHUNKS {
					self.pending_wire.push_back(pkt);
				}
			}
		}
	}

	fn wisp_data_packet(stream_id: u64, payload: &[u8]) -> Vec<u8> {
		let mut pkt = Vec::with_capacity(5 + payload.len());
		pkt.push(WISP_DATA);
		pkt.extend_from_slice(&(stream_id as u32).to_le_bytes());
		pkt.extend_from_slice(payload);
		pkt
	}

	fn stream_parts(&mut self, h: usize) -> (u64, &mut u32, &mut VecDeque<Vec<u8>>, bool) {
		match self.slab[h].as_mut().unwrap() {
			Stream::Tcp(c) => (c.stream_id, &mut c.wisp_credit, &mut c.wisp_pending, true),
			Stream::Udp(f) => (f.stream_id, &mut f.wisp_credit, &mut f.wisp_pending, false),
		}
	}

	fn send_wisp_data(&mut self, nic: &mut dyn GuestNic, h: usize, payload: &[u8]) {
		if payload.is_empty() {
			return;
		}
		self.ensure_web_socket(nic);
		self.st.bytes_to_relay += payload.len() as u64;
		let ws = if self.ws_open { self.ws } else { None };
		let (sid, credit, pending, is_tcp) = self.stream_parts(h);
		if let Some(id) = ws {
			if *credit > 0 && pending.is_empty() && 5 + payload.len() <= SCRATCH {
				*credit -= 1;
				let pkt = Self::wisp_data_packet(sid, payload);
				self.link.send(id, &pkt);
				return;
			}
		}
		if is_tcp {
			// the guest already has its ACK for these bytes, so they must reach the relay
			pending.push_back(payload.to_vec());
			self.tcp(h).wisp_pending_bytes += payload.len() as i64;
		} else if pending.len() < MAX_PENDING_WISP_CHUNKS {
			pending.push_back(payload.to_vec());
		}
	}

	fn flush_stream_pending(&mut self, nic: &mut dyn GuestNic, h: usize) {
		let Some(id) = self.ws else { return };
		if !self.ws_open {
			return;
		}
		let tcp_window = |s: &Self| {
			let c = s.tcp_ref(h);
			s.guest_rx_window(c.guest_port, c.remote_ip, c.remote_port)
		};
		let is_tcp = self.is_tcp(h);
		let was_closed = is_tcp && tcp_window(self) < TCP_MSS as i64;
		loop {
			let (sid, credit, pending, _) = self.stream_parts(h);
			if *credit == 0 || pending.is_empty() {
				break;
			}
			let chunk = pending.pop_front().unwrap();
			let fits = 5 + chunk.len() <= SCRATCH;
			if fits {
				*credit -= 1;
			}
			if is_tcp {
				let c = self.tcp(h);
				c.wisp_pending_bytes = (c.wisp_pending_bytes - chunk.len() as i64).max(0);
			}
			// a chunk too big for the scratch buffer is dropped, as in the TS
			if fits {
				let pkt = Self::wisp_data_packet(sid, &chunk);
				self.link.send(id, &pkt);
			}
		}
		// a guest that saw a closed window waits for a window update before it sends again
		if was_closed && self.tcp_ref(h).state != TcpState::Closed && tcp_window(self) >= TCP_MSS as i64 {
			self.send_tcp_ack(nic, h);
		}
	}

	fn send_wisp_close(&mut self, stream_id: u64, reason: u8) {
		let Some(id) = self.ws else { return };
		if !self.ws_open {
			return;
		}
		let mut pkt = vec![WISP_CLOSE];
		pkt.extend_from_slice(&(stream_id as u32).to_le_bytes());
		pkt.push(reason);
		self.link.send(id, &pkt);
	}

	fn handle_wisp_packet(&mut self, nic: &mut dyn GuestNic, pkt: &[u8]) {
		if pkt.len() < 5 {
			return;
		}
		let ty = pkt[0];
		let stream_id = u32::from_le_bytes([pkt[1], pkt[2], pkt[3], pkt[4]]) as u64;
		match ty {
			WISP_CONTINUE => {
				if pkt.len() < 9 {
					return;
				}
				let remaining = u32::from_le_bytes([pkt[5], pkt[6], pkt[7], pkt[8]]);
				if stream_id == 0 {
					self.initial_buffer_size = remaining.max(1);
					return;
				}
				if let Some(&h) = self.streams_by_id.get(&stream_id) {
					*self.stream_parts(h).1 = remaining;
					self.flush_stream_pending(nic, h);
				}
			}
			WISP_DATA => {
				let Some(&h) = self.streams_by_id.get(&stream_id) else { return };
				if pkt.len() <= 5 {
					return;
				}
				let payload = &pkt[5..];
				self.st.bytes_from_relay += payload.len() as u64;
				if self.is_tcp(h) {
					let now = self.now;
					let c = self.tcp(h);
					if !c.answered {
						if let Some(at) = c.connect_at_ms {
							c.answered = true;
							let ms = (now - at).max(0.0);
							let l = self.st.relay_latency_ms;
							self.st.relay_latency_ms = if l == 0.0 { ms } else { l * 0.8 + ms * 0.2 };
						}
					}
					self.queue_tcp_to_guest(nic, h, payload);
				} else {
					self.deliver_udp_payload_from_wisp(nic, h, payload);
				}
			}
			WISP_CLOSE => {
				let Some(&h) = self.streams_by_id.get(&stream_id) else { return };
				self.streams_by_id.delete(&stream_id);
				self.forget(h);
				if self.is_tcp(h) {
					if self.tcp_ref(h).state != TcpState::Closed {
						let reason = if pkt.len() >= 6 { pkt[5] } else { WISP_CLOSE_VOLUNTARY };
						self.close_tcp_to_guest(nic, h, reason != WISP_CLOSE_VOLUNTARY);
					} else {
						let key = self.tcp_ref(h).key;
						if let Some(&o) = self.tcp_by_key.get(&key) {
							self.forget(o);
						}
						self.tcp_by_key.delete(&key);
					}
				} else {
					let key = self.udp(h).key;
					if let Some(&o) = self.udp_by_key.get(&key) {
						self.forget(o);
					}
					self.udp_by_key.delete(&key);
				}
			}
			_ => {}
		}
	}
}
