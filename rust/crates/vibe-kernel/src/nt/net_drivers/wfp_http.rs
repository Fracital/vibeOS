//! `fwpkclnt.sys` (Windows Filtering Platform) and `http.sys` (Kernel HTTP Server).
//!
//! 100% `#![no_std]` + `alloc`:
//! - `WfpEngine`: layered packet and ALE filter engine (`ALE_AUTH_CONNECT_V4`,
//!   `ALE_AUTH_RECV_ACCEPT_V4`, `INBOUND_IPPACKET_V4`, `OUTBOUND_IPPACKET_V4`),
//!   priority-ordered `Permit`/`Block`/`Callout` rules by IP CIDR, port range,
//!   protocol, and app ID, plus stateful 5-tuple connection tracking.
//! - `HttpSysDriver`: URL group registration (`HttpAddUrlToUrlGroup` with
//!   `http://+:port/prefix/` longest-prefix matching), request queue routing,
//!   response fragment cache (`HttpAddFragmentToCache`), and HTTP/1.1 request
//!   parser + response serializer.

use alloc::collections::{BTreeMap, VecDeque};
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;

use super::{NetDriverError, NetResult};

// ============================================================================
// fwpkclnt.sys: Windows Filtering Platform (WFP)
// ============================================================================

/// WFP classification layer identifiers (IPv4 ALE and IP packet layers).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum WfpLayer {
	/// `FWPM_LAYER_ALE_AUTH_CONNECT_V4`: outbound connection authorization.
	AleAuthConnectV4,
	/// `FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V4`: inbound connection acceptance.
	AleAuthRecvAcceptV4,
	/// `FWPM_LAYER_INBOUND_IPPACKET_V4`: inbound IPv4 packet inspection.
	InboundIpPacketV4,
	/// `FWPM_LAYER_OUTBOUND_IPPACKET_V4`: outbound IPv4 packet inspection.
	OutboundIpPacketV4,
}

impl WfpLayer {
	pub const fn is_ale(self) -> bool {
		matches!(self, Self::AleAuthConnectV4 | Self::AleAuthRecvAcceptV4)
	}

	pub const fn is_inbound(self) -> bool {
		matches!(self, Self::AleAuthRecvAcceptV4 | Self::InboundIpPacketV4)
	}
}

/// Action taken by a WFP filter rule.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WfpAction {
	Permit,
	Block,
	/// Delegate inspection to a registered kernel callout driver by ID.
	Callout(u32),
}

/// IP protocol matcher for WFP filter conditions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IpProtocol {
	Any,
	Icmp,
	Tcp,
	Udp,
	Other(u8),
}

impl IpProtocol {
	pub const PROTO_ICMP: u8 = 1;
	pub const PROTO_TCP: u8 = 6;
	pub const PROTO_UDP: u8 = 17;

	pub const fn matches(self, proto: u8) -> bool {
		match self {
			Self::Any => true,
			Self::Icmp => proto == Self::PROTO_ICMP,
			Self::Tcp => proto == Self::PROTO_TCP,
			Self::Udp => proto == Self::PROTO_UDP,
			Self::Other(p) => proto == p,
		}
	}
}

/// IPv4 CIDR block for address matching.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ipv4Cidr {
	pub addr: [u8; 4],
	pub prefix_len: u8,
}

impl Ipv4Cidr {
	pub fn new(addr: [u8; 4], prefix_len: u8) -> NetResult<Self> {
		if prefix_len > 32 {
			return Err(NetDriverError::InvalidParameter);
		}
		Ok(Self { addr, prefix_len })
	}

	pub const fn any() -> Self {
		Self {
			addr: [0, 0, 0, 0],
			prefix_len: 0,
		}
	}

	pub const fn host(addr: [u8; 4]) -> Self {
		Self {
			addr,
			prefix_len: 32,
		}
	}

	pub const fn matches(self, ip: [u8; 4]) -> bool {
		if self.prefix_len == 0 {
			return true;
		}
		let mask: u32 = if self.prefix_len >= 32 {
			u32::MAX
		} else {
			u32::MAX << (32 - self.prefix_len)
		};
		let net = u32::from_be_bytes(self.addr);
		let cand = u32::from_be_bytes(ip);
		(net & mask) == (cand & mask)
	}
}

/// Inclusive TCP/UDP port range.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PortRange {
	pub min: u16,
	pub max: u16,
}

impl PortRange {
	pub fn new(min: u16, max: u16) -> NetResult<Self> {
		if min > max {
			return Err(NetDriverError::InvalidParameter);
		}
		Ok(Self { min, max })
	}

	pub const fn any() -> Self {
		Self { min: 0, max: 65535 }
	}

	pub const fn single(port: u16) -> Self {
		Self {
			min: port,
			max: port,
		}
	}

	pub const fn matches(self, port: u16) -> bool {
		port >= self.min && port <= self.max
	}
}

/// Match criteria for a WFP filter rule.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WfpFilterCondition {
	pub local_ip: Option<Ipv4Cidr>,
	pub remote_ip: Option<Ipv4Cidr>,
	pub local_port: Option<PortRange>,
	pub remote_port: Option<PortRange>,
	pub protocol: IpProtocol,
	/// Optional NT device path of the originating process (case-insensitive match).
	pub app_id: Option<String>,
}

impl Default for WfpFilterCondition {
	fn default() -> Self {
		Self {
			local_ip: None,
			remote_ip: None,
			local_port: None,
			remote_port: None,
			protocol: IpProtocol::Any,
			app_id: None,
		}
	}
}

impl WfpFilterCondition {
	pub fn matches(&self, meta: &WfpPacketMeta) -> bool {
		if !self.protocol.matches(meta.protocol) {
			return false;
		}
		if let Some(cidr) = self.local_ip {
			if !cidr.matches(meta.local_ip) {
				return false;
			}
		}
		if let Some(cidr) = self.remote_ip {
			if !cidr.matches(meta.remote_ip) {
				return false;
			}
		}
		if let Some(range) = self.local_port {
			if !range.matches(meta.local_port) {
				return false;
			}
		}
		if let Some(range) = self.remote_port {
			if !range.matches(meta.remote_port) {
				return false;
			}
		}
		if let Some(ref required_app) = self.app_id {
			match &meta.app_id {
				Some(actual) if actual.eq_ignore_ascii_case(required_app) => {}
				_ => return false,
			}
		}
		true
	}
}

/// A single WFP filter rule in a specific layer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WfpFilter {
	pub id: u64,
	pub name: String,
	pub layer: WfpLayer,
	/// Higher weight takes precedence (matching WFP `FWP_UINT64` filter weight).
	pub weight: u64,
	pub action: WfpAction,
	pub condition: WfpFilterCondition,
	pub enabled: bool,
}

/// Metadata extracted from a packet or ALE authorize event for classification.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WfpPacketMeta {
	pub layer: WfpLayer,
	pub local_ip: [u8; 4],
	pub remote_ip: [u8; 4],
	pub local_port: u16,
	pub remote_port: u16,
	pub protocol: u8,
	pub app_id: Option<String>,
}

/// 5-tuple flow key for stateful connection tracking.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct WfpFlowKey {
	pub local_ip: [u8; 4],
	pub remote_ip: [u8; 4],
	pub local_port: u16,
	pub remote_port: u16,
	pub protocol: u8,
}

impl WfpFlowKey {
	pub const fn from_meta(meta: &WfpPacketMeta) -> Self {
		Self {
			local_ip: meta.local_ip,
			remote_ip: meta.remote_ip,
			local_port: meta.local_port,
			remote_port: meta.remote_port,
			protocol: meta.protocol,
		}
	}
}

/// Lifecycle state of a stateful WFP tracked flow.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WfpConnState {
	Established,
	Closing,
	Blocked,
}

/// Stateful connection entry tracked by the WFP engine.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WfpTrackedFlow {
	pub key: WfpFlowKey,
	pub state: WfpConnState,
	pub app_id: Option<String>,
	pub packets_in: u64,
	pub packets_out: u64,
	pub bytes_in: u64,
	pub bytes_out: u64,
	pub matched_filter_id: Option<u64>,
}

/// Result of classifying a packet or ALE event.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WfpDecision {
	pub action: WfpAction,
	pub matched_filter_id: Option<u64>,
	pub callout_id: Option<u32>,
	pub stateful_hit: bool,
}

/// Aggregate WFP classification counters.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct WfpStats {
	pub permitted: u64,
	pub blocked: u64,
	pub callout_invoked: u64,
	pub stateful_hits: u64,
}

/// Registered callout callback signature for `WfpAction::Callout`.
pub type WfpCalloutFn = fn(&WfpPacketMeta) -> WfpAction;

/// Windows Filtering Platform (`fwpkclnt.sys`) kernel filter engine.
pub struct WfpEngine {
	next_filter_id: u64,
	filters: Vec<WfpFilter>,
	callouts: BTreeMap<u32, WfpCalloutFn>,
	flows: BTreeMap<WfpFlowKey, WfpTrackedFlow>,
	default_action: WfpAction,
	stats: WfpStats,
}

impl Default for WfpEngine {
	fn default() -> Self {
		Self::new()
	}
}

impl WfpEngine {
	pub fn new() -> Self {
		Self {
			next_filter_id: 1,
			filters: Vec::new(),
			callouts: BTreeMap::new(),
			flows: BTreeMap::new(),
			default_action: WfpAction::Permit,
			stats: WfpStats::default(),
		}
	}

	pub fn set_default_action(&mut self, action: WfpAction) {
		self.default_action = action;
	}

	pub fn register_callout(&mut self, callout_id: u32, handler: WfpCalloutFn) {
		self.callouts.insert(callout_id, handler);
	}

	pub fn unregister_callout(&mut self, callout_id: u32) -> bool {
		self.callouts.remove(&callout_id).is_some()
	}

	/// Adds a filter rule and maintains descending weight order (ascending ID tie-breaker).
	pub fn add_filter(
		&mut self,
		name: &str,
		layer: WfpLayer,
		weight: u64,
		action: WfpAction,
		condition: WfpFilterCondition,
	) -> u64 {
		let id = self.next_filter_id;
		self.next_filter_id += 1;
		self.filters.push(WfpFilter {
			id,
			name: name.to_string(),
			layer,
			weight,
			action,
			condition,
			enabled: true,
		});
		self.filters
			.sort_by(|a, b| b.weight.cmp(&a.weight).then_with(|| a.id.cmp(&b.id)));
		id
	}

	pub fn remove_filter(&mut self, filter_id: u64) -> NetResult<()> {
		let before = self.filters.len();
		self.filters.retain(|f| f.id != filter_id);
		if self.filters.len() == before {
			return Err(NetDriverError::NotFound);
		}
		Ok(())
	}

	pub fn set_filter_enabled(&mut self, filter_id: u64, enabled: bool) -> NetResult<()> {
		let filter = self
			.filters
			.iter_mut()
			.find(|f| f.id == filter_id)
			.ok_or(NetDriverError::NotFound)?;
		filter.enabled = enabled;
		Ok(())
	}

	pub fn filter_count(&self) -> usize {
		self.filters.len()
	}

	pub fn stats(&self) -> WfpStats {
		self.stats
	}

	pub fn get_flow(&self, key: &WfpFlowKey) -> Option<&WfpTrackedFlow> {
		self.flows.get(key)
	}

	pub fn flow_count(&self) -> usize {
		self.flows.len()
	}

	/// Marks a tracked flow as closed and removes it from the active table.
	pub fn close_flow(&mut self, key: &WfpFlowKey) -> bool {
		self.flows.remove(key).is_some()
	}

	/// Classifies an ALE event or IPv4 packet against priority-ordered filters and
	/// the stateful 5-tuple connection table.
	pub fn classify(&mut self, meta: &WfpPacketMeta, payload_len: usize) -> WfpDecision {
		let flow_key = WfpFlowKey::from_meta(meta);

		// Scan enabled rules in the target layer in descending weight order.
		let matched = self
			.filters
			.iter()
			.find(|f| f.enabled && f.layer == meta.layer && f.condition.matches(meta))
			.map(|f| (f.id, f.action));

		if let Some((filter_id, raw_action)) = matched {
			let (final_action, callout_id) = match raw_action {
				WfpAction::Callout(cid) => {
					self.stats.callout_invoked += 1;
					if let Some(handler) = self.callouts.get(&cid).copied() {
						(handler(meta), Some(cid))
					} else {
						(WfpAction::Callout(cid), Some(cid))
					}
				}
				other => (other, None),
			};

			self.update_flow_and_stats(meta, flow_key, final_action, Some(filter_id), payload_len);
			return WfpDecision {
				action: final_action,
				matched_filter_id: Some(filter_id),
				callout_id,
				stateful_hit: false,
			};
		}

		// No explicit filter matched on a packet layer: consult stateful connection table.
		if !meta.layer.is_ale() {
			if let Some(flow) = self.flows.get_mut(&flow_key) {
				if flow.state == WfpConnState::Established {
					if meta.layer.is_inbound() {
						flow.packets_in += 1;
						flow.bytes_in += payload_len as u64;
					} else {
						flow.packets_out += 1;
						flow.bytes_out += payload_len as u64;
					}
					self.stats.permitted += 1;
					self.stats.stateful_hits += 1;
					return WfpDecision {
						action: WfpAction::Permit,
						matched_filter_id: flow.matched_filter_id,
						callout_id: None,
						stateful_hit: true,
					};
				}
			}
		}

		let fallback = self.default_action;
		self.update_flow_and_stats(meta, flow_key, fallback, None, payload_len);
		WfpDecision {
			action: fallback,
			matched_filter_id: None,
			callout_id: None,
			stateful_hit: false,
		}
	}

	fn update_flow_and_stats(
		&mut self,
		meta: &WfpPacketMeta,
		key: WfpFlowKey,
		action: WfpAction,
		filter_id: Option<u64>,
		payload_len: usize,
	) {
		match action {
			WfpAction::Permit => {
				self.stats.permitted += 1;
				if meta.layer.is_ale() {
					let entry = self.flows.entry(key).or_insert_with(|| WfpTrackedFlow {
						key,
						state: WfpConnState::Established,
						app_id: meta.app_id.clone(),
						packets_in: 0,
						packets_out: 0,
						bytes_in: 0,
						bytes_out: 0,
						matched_filter_id: filter_id,
					});
					entry.state = WfpConnState::Established;
					entry.matched_filter_id = filter_id;
				} else if let Some(flow) = self.flows.get_mut(&key) {
					if meta.layer.is_inbound() {
						flow.packets_in += 1;
						flow.bytes_in += payload_len as u64;
					} else {
						flow.packets_out += 1;
						flow.bytes_out += payload_len as u64;
					}
				}
			}
			WfpAction::Block => {
				self.stats.blocked += 1;
				if meta.layer.is_ale() {
					self.flows.insert(
						key,
						WfpTrackedFlow {
							key,
							state: WfpConnState::Blocked,
							app_id: meta.app_id.clone(),
							packets_in: 0,
							packets_out: 0,
							bytes_in: 0,
							bytes_out: 0,
							matched_filter_id: filter_id,
						},
					);
				}
			}
			WfpAction::Callout(_) => {}
		}
	}
}

// ============================================================================
// http.sys: Kernel-Mode HTTP Server Driver
// ============================================================================

/// URL scheme supported by `http.sys`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum HttpScheme {
	Http,
	Https,
}

impl HttpScheme {
	pub const fn as_str(self) -> &'static str {
		match self {
			Self::Http => "http",
			Self::Https => "https",
		}
	}
}

/// Host binding wildcard mode in `http.sys` URL prefixes.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum HttpHostBinding {
	/// `+` strong wildcard (highest precedence in `http.sys`).
	StrongWildcard,
	/// Explicit hostname or IP literal (case-insensitive, stored lowercase).
	Explicit(String),
	/// `*` weak wildcard (lowest precedence in `http.sys`).
	WeakWildcard,
}

impl HttpHostBinding {
	const fn precedence_rank(&self) -> u8 {
		match self {
			Self::StrongWildcard => 3,
			Self::Explicit(_) => 2,
			Self::WeakWildcard => 1,
		}
	}

	fn matches_host(&self, host: &str) -> bool {
		match self {
			Self::StrongWildcard | Self::WeakWildcard => true,
			Self::Explicit(expected) => expected.eq_ignore_ascii_case(host),
		}
	}
}

/// Parsed `http.sys` URL prefix (for example `http://+:80/api/v1/`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HttpUrlPrefix {
	pub scheme: HttpScheme,
	pub host: HttpHostBinding,
	pub port: u16,
	/// Normalized path prefix, always starting and ending with `/`.
	pub path: String,
	pub raw: String,
}

impl HttpUrlPrefix {
	/// Parses a Windows `http.sys` URL prefix such as `http://+:80/api/` or
	/// `https://*:443/app/`.
	pub fn parse(raw: &str) -> NetResult<Self> {
		let (scheme, rest) = if let Some(r) = raw.strip_prefix("http://") {
			(HttpScheme::Http, r)
		} else if let Some(r) = raw.strip_prefix("https://") {
			(HttpScheme::Https, r)
		} else {
			return Err(NetDriverError::InvalidName);
		};

		let slash_idx = rest.find('/').ok_or(NetDriverError::InvalidName)?;
		let authority = &rest[..slash_idx];
		let path_part = &rest[slash_idx..];

		let colon_idx = authority.rfind(':').ok_or(NetDriverError::InvalidName)?;
		let host_str = &authority[..colon_idx];
		let port_str = &authority[colon_idx + 1..];
		if host_str.is_empty() || port_str.is_empty() {
			return Err(NetDriverError::InvalidName);
		}
		let port: u16 = port_str
			.parse()
			.map_err(|_| NetDriverError::InvalidParameter)?;
		if port == 0 {
			return Err(NetDriverError::InvalidParameter);
		}

		let host = match host_str {
			"+" => HttpHostBinding::StrongWildcard,
			"*" => HttpHostBinding::WeakWildcard,
			other => HttpHostBinding::Explicit(other.to_ascii_lowercase()),
		};

		if !path_part.starts_with('/') || !path_part.ends_with('/') {
			return Err(NetDriverError::InvalidName);
		}

		Ok(Self {
			scheme,
			host,
			port,
			path: path_part.to_string(),
			raw: raw.to_string(),
		})
	}

	/// Checks whether `request_path` falls under this prefix on a segment boundary.
	pub fn matches_path(&self, request_path: &str) -> bool {
		let path_only = request_path.split('?').next().unwrap_or(request_path);
		if self.path == "/" {
			return path_only.starts_with('/');
		}
		if path_only.starts_with(self.path.as_str()) {
			return true;
		}
		// Match `/api` against `/api/` as an exact segment match.
		let trimmed = self.path.trim_end_matches('/');
		path_only == trimmed
	}
}

/// Parsed HTTP/1.1 request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HttpRequest {
	pub method: String,
	pub target: String,
	pub version: String,
	pub headers: Vec<(String, String)>,
	pub body: Vec<u8>,
}

impl HttpRequest {
	pub fn header(&self, name: &str) -> Option<&str> {
		self.headers
			.iter()
			.find(|(k, _)| k.eq_ignore_ascii_case(name))
			.map(|(_, v)| v.as_str())
	}

	/// Extracts the hostname (without optional `:port`) from the `Host` header.
	pub fn host_name(&self) -> Option<&str> {
		let host = self.header("Host")?;
		Some(host.split(':').next().unwrap_or(host))
	}
}

/// HTTP/1.1 response ready to serialize on the wire.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HttpResponse {
	pub status_code: u16,
	pub reason: String,
	pub headers: Vec<(String, String)>,
	pub body: Vec<u8>,
}

impl HttpResponse {
	pub fn ok_text(body: &str) -> Self {
		Self {
			status_code: 200,
			reason: "OK".to_string(),
			headers: alloc::vec![("Content-Type".to_string(), "text/plain".to_string())],
			body: body.as_bytes().to_vec(),
		}
	}

	pub fn new(status_code: u16, reason: &str, body: Vec<u8>) -> Self {
		Self {
			status_code,
			reason: reason.to_string(),
			headers: Vec::new(),
			body,
		}
	}

	pub fn with_header(mut self, name: &str, value: &str) -> Self {
		self.headers.push((name.to_string(), value.to_string()));
		self
	}
}

/// Parses a raw HTTP/1.1 (or HTTP/1.0) request byte buffer.
pub fn parse_http_request(raw: &[u8]) -> NetResult<HttpRequest> {
	let header_end = find_subslice(raw, b"\r\n\r\n").ok_or(NetDriverError::MalformedPacket)?;
	let head_bytes = &raw[..header_end];
	let body_bytes = &raw[header_end + 4..];

	let head_str = core::str::from_utf8(head_bytes).map_err(|_| NetDriverError::MalformedPacket)?;
	let mut lines = head_str.split("\r\n");

	let request_line = lines.next().ok_or(NetDriverError::MalformedPacket)?;
	let mut parts = request_line.split(' ');
	let method = parts.next().ok_or(NetDriverError::MalformedPacket)?;
	let target = parts.next().ok_or(NetDriverError::MalformedPacket)?;
	let version = parts.next().ok_or(NetDriverError::MalformedPacket)?;
	if parts.next().is_some() || method.is_empty() || !target.starts_with('/') {
		return Err(NetDriverError::MalformedPacket);
	}
	if version != "HTTP/1.1" && version != "HTTP/1.0" {
		return Err(NetDriverError::Unsupported);
	}

	let mut headers = Vec::new();
	let mut content_length: usize = 0;
	for line in lines {
		if line.is_empty() {
			continue;
		}
		let colon = line.find(':').ok_or(NetDriverError::MalformedPacket)?;
		let name = line[..colon].trim();
		let value = line[colon + 1..].trim();
		if name.is_empty() {
			return Err(NetDriverError::MalformedPacket);
		}
		if name.eq_ignore_ascii_case("Content-Length") {
			content_length = value
				.parse::<usize>()
				.map_err(|_| NetDriverError::MalformedPacket)?;
		}
		headers.push((name.to_string(), value.to_string()));
	}

	if body_bytes.len() < content_length {
		return Err(NetDriverError::BufferTooSmall);
	}

	let body = if content_length > 0 {
		body_bytes[..content_length].to_vec()
	} else {
		body_bytes.to_vec()
	};

	Ok(HttpRequest {
		method: method.to_string(),
		target: target.to_string(),
		version: version.to_string(),
		headers,
		body,
	})
}

/// Serializes an `HttpResponse` into an HTTP/1.1 wire buffer.
pub fn serialize_http_response(resp: &HttpResponse) -> Vec<u8> {
	let mut out = Vec::new();
	let status_line = format!("HTTP/1.1 {} {}\r\n", resp.status_code, resp.reason);
	out.extend_from_slice(status_line.as_bytes());

	let mut has_content_length = false;
	for (k, v) in &resp.headers {
		if k.eq_ignore_ascii_case("Content-Length") {
			has_content_length = true;
		}
		out.extend_from_slice(k.as_bytes());
		out.extend_from_slice(b": ");
		out.extend_from_slice(v.as_bytes());
		out.extend_from_slice(b"\r\n");
	}
	if !has_content_length {
		let cl = format!("Content-Length: {}\r\n", resp.body.len());
		out.extend_from_slice(cl.as_bytes());
	}
	out.extend_from_slice(b"\r\n");
	out.extend_from_slice(&resp.body);
	out
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
	if needle.is_empty() || needle.len() > haystack.len() {
		return None;
	}
	haystack.windows(needle.len()).position(|w| w == needle)
}

/// Entry stored in the `http.sys` kernel response fragment cache.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HttpCacheFragment {
	pub status_code: u16,
	pub reason: String,
	pub content_type: String,
	pub body: Vec<u8>,
	pub ttl_seconds: u32,
}

impl HttpCacheFragment {
	pub fn to_http_response(&self) -> HttpResponse {
		HttpResponse {
			status_code: self.status_code,
			reason: self.reason.clone(),
			headers: alloc::vec![
				("Content-Type".to_string(), self.content_type.clone()),
				("X-HttpSys-Cache".to_string(), "HIT".to_string()),
			],
			body: self.body.clone(),
		}
	}
}

/// A request queued in an `http.sys` request queue waiting for user-mode dequeue.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QueuedHttpRequest {
	pub request_id: u64,
	pub url_group_id: u64,
	pub url_context: u64,
	pub matched_prefix: String,
	pub request: HttpRequest,
}

/// Outcome of dispatching an incoming raw HTTP request through `HttpSysDriver`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HttpDispatchOutcome {
	/// Served directly from the kernel fragment cache without waking user-mode.
	CacheHit(Vec<u8>),
	/// Routed to a bound request queue for user-mode processing.
	Queued {
		queue_id: u64,
		request_id: u64,
		url_context: u64,
	},
}

#[derive(Debug, Clone)]
struct UrlRegistration {
	prefix: HttpUrlPrefix,
	context: u64,
}

#[derive(Debug, Clone)]
struct UrlGroup {
	#[allow(dead_code)]
	id: u64,
	#[allow(dead_code)]
	session_id: u64,
	queue_id: Option<u64>,
	urls: Vec<UrlRegistration>,
}

#[derive(Debug, Clone)]
struct RequestQueue {
	#[allow(dead_code)]
	id: u64,
	#[allow(dead_code)]
	name: String,
	pending: VecDeque<QueuedHttpRequest>,
	in_flight: BTreeMap<u64, QueuedHttpRequest>,
}

/// Kernel HTTP server driver (`http.sys`).
pub struct HttpSysDriver {
	next_id: u64,
	next_request_id: u64,
	sessions: Vec<u64>,
	url_groups: BTreeMap<u64, UrlGroup>,
	queues: BTreeMap<u64, RequestQueue>,
	fragment_cache: BTreeMap<String, HttpCacheFragment>,
	cache_hits: u64,
	cache_misses: u64,
}

impl Default for HttpSysDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl HttpSysDriver {
	pub fn new() -> Self {
		Self {
			next_id: 1,
			next_request_id: 1,
			sessions: Vec::new(),
			url_groups: BTreeMap::new(),
			queues: BTreeMap::new(),
			fragment_cache: BTreeMap::new(),
			cache_hits: 0,
			cache_misses: 0,
		}
	}

	fn alloc_id(&mut self) -> u64 {
		let id = self.next_id;
		self.next_id += 1;
		id
	}

	/// `HttpCreateServerSession`.
	pub fn create_server_session(&mut self) -> u64 {
		let id = self.alloc_id();
		self.sessions.push(id);
		id
	}

	/// `HttpCreateUrlGroup`.
	pub fn create_url_group(&mut self, session_id: u64) -> NetResult<u64> {
		if !self.sessions.contains(&session_id) {
			return Err(NetDriverError::InvalidHandle);
		}
		let id = self.alloc_id();
		self.url_groups.insert(
			id,
			UrlGroup {
				id,
				session_id,
				queue_id: None,
				urls: Vec::new(),
			},
		);
		Ok(id)
	}

	/// `HttpCreateRequestQueue`.
	pub fn create_request_queue(&mut self, name: &str) -> NetResult<u64> {
		let id = self.alloc_id();
		self.queues.insert(
			id,
			RequestQueue {
				id,
				name: name.to_string(),
				pending: VecDeque::new(),
				in_flight: BTreeMap::new(),
			},
		);
		Ok(id)
	}

	/// Binds a URL group to a request queue (`HttpSetUrlGroupProperty` / `HttpServerBindingProperty`).
	pub fn bind_url_group_to_queue(&mut self, url_group_id: u64, queue_id: u64) -> NetResult<()> {
		if !self.queues.contains_key(&queue_id) {
			return Err(NetDriverError::InvalidHandle);
		}
		let group = self
			.url_groups
			.get_mut(&url_group_id)
			.ok_or(NetDriverError::InvalidHandle)?;
		group.queue_id = Some(queue_id);
		Ok(())
	}

	/// `HttpAddUrlToUrlGroup`: registers a URL prefix (e.g. `http://+:80/api/`) on a URL group.
	pub fn add_url_to_url_group(
		&mut self,
		url_group_id: u64,
		url_prefix: &str,
		context: u64,
	) -> NetResult<()> {
		let parsed = HttpUrlPrefix::parse(url_prefix)?;
		// Reject exact duplicate registrations across all URL groups.
		for group in self.url_groups.values() {
			if group.urls.iter().any(|u| {
				u.prefix.scheme == parsed.scheme
					&& u.prefix.host == parsed.host
					&& u.prefix.port == parsed.port
					&& u.prefix.path == parsed.path
			}) {
				return Err(NetDriverError::AlreadyExists);
			}
		}

		let group = self
			.url_groups
			.get_mut(&url_group_id)
			.ok_or(NetDriverError::InvalidHandle)?;
		group.urls.push(UrlRegistration {
			prefix: parsed,
			context,
		});
		Ok(())
	}

	/// `HttpRemoveUrlFromUrlGroup`.
	pub fn remove_url_from_url_group(
		&mut self,
		url_group_id: u64,
		url_prefix: &str,
	) -> NetResult<()> {
		let parsed = HttpUrlPrefix::parse(url_prefix)?;
		let group = self
			.url_groups
			.get_mut(&url_group_id)
			.ok_or(NetDriverError::InvalidHandle)?;
		let before = group.urls.len();
		group.urls.retain(|u| {
			!(u.prefix.scheme == parsed.scheme
				&& u.prefix.host == parsed.host
				&& u.prefix.port == parsed.port
				&& u.prefix.path == parsed.path)
		});
		if group.urls.len() == before {
			return Err(NetDriverError::NotFound);
		}
		Ok(())
	}

	/// `HttpAddFragmentToCache`: stores a pre-built response fragment in the kernel cache.
	pub fn add_fragment_to_cache(
		&mut self,
		cache_url: &str,
		fragment: HttpCacheFragment,
	) -> NetResult<()> {
		if cache_url.is_empty() {
			return Err(NetDriverError::InvalidParameter);
		}
		self.fragment_cache
			.insert(cache_url.to_ascii_lowercase(), fragment);
		Ok(())
	}

	/// `HttpFlushResponseCache`: removes a cached URL or an entire prefix tree.
	pub fn flush_response_cache(&mut self, url_prefix: &str, recursive: bool) -> usize {
		let key = url_prefix.to_ascii_lowercase();
		if !recursive {
			return usize::from(self.fragment_cache.remove(&key).is_some());
		}
		let before = self.fragment_cache.len();
		self.fragment_cache.retain(|k, _| !k.starts_with(&key));
		before - self.fragment_cache.len()
	}

	pub fn cache_stats(&self) -> (u64, u64) {
		(self.cache_hits, self.cache_misses)
	}

	/// Finds the best matching URL group and queue for `(scheme, host, port, path)`
	/// using `http.sys` host precedence (strong wildcard `+` > explicit host > weak `*`)
	/// and longest path prefix matching.
	pub fn route_url(
		&self,
		scheme: HttpScheme,
		host: &str,
		port: u16,
		target_path: &str,
	) -> Option<(u64, u64, u64, String)> {
		let mut best: Option<(u8, usize, u64, u64, u64, String)> = None;

		for (&group_id, group) in &self.url_groups {
			let Some(queue_id) = group.queue_id else {
				continue;
			};
			for reg in &group.urls {
				if reg.prefix.scheme != scheme || reg.prefix.port != port {
					continue;
				}
				if !reg.prefix.host.matches_host(host) {
					continue;
				}
				if !reg.prefix.matches_path(target_path) {
					continue;
				}
				let host_rank = reg.prefix.host.precedence_rank();
				let path_len = reg.prefix.path.len();
				let replace = match &best {
					None => true,
					Some((best_rank, best_len, ..)) => {
						(host_rank, path_len) > (*best_rank, *best_len)
					}
				};
				if replace {
					best = Some((
						host_rank,
						path_len,
						group_id,
						queue_id,
						reg.context,
						reg.prefix.raw.clone(),
					));
				}
			}
		}

		best.map(|(_, _, gid, qid, ctx, raw)| (gid, qid, ctx, raw))
	}

	/// Parses an inbound HTTP/1.1 request, checks the kernel response fragment cache
	/// for `GET`/`HEAD`, and otherwise routes it to the matching request queue.
	pub fn receive_raw_request(
		&mut self,
		scheme: HttpScheme,
		local_port: u16,
		raw: &[u8],
	) -> NetResult<HttpDispatchOutcome> {
		let req = parse_http_request(raw)?;
		let host = req.host_name().unwrap_or("localhost").to_string();

		// Check kernel fragment cache for cacheable methods.
		if req.method == "GET" || req.method == "HEAD" {
			let cache_key = format!(
				"{}://{}:{}{}",
				scheme.as_str(),
				host.to_ascii_lowercase(),
				local_port,
				req.target
			);
			let wildcard_key = format!(
				"{}://+:{}{}",
				scheme.as_str(),
				local_port,
				req.target
			);
			if let Some(frag) = self
				.fragment_cache
				.get(&cache_key)
				.or_else(|| self.fragment_cache.get(&wildcard_key))
			{
				self.cache_hits += 1;
				let mut resp = frag.to_http_response();
				if req.method == "HEAD" {
					let len = resp.body.len();
					resp.headers
						.push(("Content-Length".to_string(), format!("{len}")));
					resp.body.clear();
				}
				return Ok(HttpDispatchOutcome::CacheHit(serialize_http_response(&resp)));
			}
			self.cache_misses += 1;
		}

		let (url_group_id, queue_id, url_context, matched_prefix) = self
			.route_url(scheme, &host, local_port, &req.target)
			.ok_or(NetDriverError::NotFound)?;

		let request_id = self.next_request_id;
		self.next_request_id += 1;

		let queued = QueuedHttpRequest {
			request_id,
			url_group_id,
			url_context,
			matched_prefix,
			request: req,
		};

		let queue = self
			.queues
			.get_mut(&queue_id)
			.ok_or(NetDriverError::InvalidHandle)?;
		queue.pending.push_back(queued);

		Ok(HttpDispatchOutcome::Queued {
			queue_id,
			request_id,
			url_context,
		})
	}

	/// `HttpReceiveHttpRequest`: dequeues the next pending request from a request queue.
	pub fn dequeue_request(&mut self, queue_id: u64) -> NetResult<Option<QueuedHttpRequest>> {
		let queue = self
			.queues
			.get_mut(&queue_id)
			.ok_or(NetDriverError::InvalidHandle)?;
		let Some(req) = queue.pending.pop_front() else {
			return Ok(None);
		};
		queue.in_flight.insert(req.request_id, req.clone());
		Ok(Some(req))
	}

	/// `HttpSendHttpResponse`: completes an in-flight request and serializes the HTTP/1.1 response.
	pub fn send_response(
		&mut self,
		queue_id: u64,
		request_id: u64,
		response: &HttpResponse,
	) -> NetResult<Vec<u8>> {
		let queue = self
			.queues
			.get_mut(&queue_id)
			.ok_or(NetDriverError::InvalidHandle)?;
		if queue.in_flight.remove(&request_id).is_none() {
			return Err(NetDriverError::NotFound);
		}
		Ok(serialize_http_response(response))
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	fn test_callout_block_port_4444(meta: &WfpPacketMeta) -> WfpAction {
		if meta.remote_port == 4444 {
			WfpAction::Block
		} else {
			WfpAction::Permit
		}
	}

	#[test]
	fn wfp_priority_cidr_port_app_and_stateful_tracking() {
		let mut wfp = WfpEngine::new();
		wfp.set_default_action(WfpAction::Block);
		wfp.register_callout(7, test_callout_block_port_4444);

		// Low-weight allow for 10.0.0.0/8 on TCP 80..443 for browser.exe.
		let allow_id = wfp.add_filter(
			"allow_corp_web",
			WfpLayer::AleAuthConnectV4,
			100,
			WfpAction::Permit,
			WfpFilterCondition {
				remote_ip: Some(Ipv4Cidr::new([10, 0, 0, 0], 8).unwrap()),
				remote_port: Some(PortRange::new(80, 443).unwrap()),
				protocol: IpProtocol::Tcp,
				app_id: Some("\\Device\\HarddiskVolume1\\browser.exe".to_string()),
				..Default::default()
			},
		);

		// Higher-weight block for a single host 10.1.2.3/32.
		let block_id = wfp.add_filter(
			"block_bad_host",
			WfpLayer::AleAuthConnectV4,
			500,
			WfpAction::Block,
			WfpFilterCondition {
				remote_ip: Some(Ipv4Cidr::host([10, 1, 2, 3])),
				..Default::default()
			},
		);

		// Callout rule for port 4444.
		let callout_filter = wfp.add_filter(
			"inspect_4444",
			WfpLayer::AleAuthConnectV4,
			600,
			WfpAction::Callout(7),
			WfpFilterCondition {
				remote_port: Some(PortRange::single(4444)),
				..Default::default()
			},
		);

		// Permitted connection establishes stateful flow.
		let good_ale = WfpPacketMeta {
			layer: WfpLayer::AleAuthConnectV4,
			local_ip: [192, 168, 1, 10],
			remote_ip: [10, 20, 30, 40],
			local_port: 50000,
			remote_port: 443,
			protocol: IpProtocol::PROTO_TCP,
			app_id: Some("\\device\\harddiskvolume1\\BROWSER.EXE".to_string()),
		};
		let dec = wfp.classify(&good_ale, 0);
		assert_eq!(dec.action, WfpAction::Permit);
		assert_eq!(dec.matched_filter_id, Some(allow_id));

		// Subsequent inbound packet matches stateful flow without any packet-layer rule.
		let in_pkt = WfpPacketMeta {
			layer: WfpLayer::InboundIpPacketV4,
			..good_ale.clone()
		};
		let pkt_dec = wfp.classify(&in_pkt, 1200);
		assert_eq!(pkt_dec.action, WfpAction::Permit);
		assert!(pkt_dec.stateful_hit);

		let flow = wfp.get_flow(&WfpFlowKey::from_meta(&good_ale)).unwrap();
		assert_eq!(flow.state, WfpConnState::Established);
		assert_eq!(flow.packets_in, 1);
		assert_eq!(flow.bytes_in, 1200);

		// Higher-weight block overrides lower-weight allow.
		let bad_ale = WfpPacketMeta {
			remote_ip: [10, 1, 2, 3],
			..good_ale.clone()
		};
		let bad_dec = wfp.classify(&bad_ale, 0);
		assert_eq!(bad_dec.action, WfpAction::Block);
		assert_eq!(bad_dec.matched_filter_id, Some(block_id));

		// Callout rule executes callback.
		let callout_ale = WfpPacketMeta {
			remote_port: 4444,
			..good_ale
		};
		let c_dec = wfp.classify(&callout_ale, 0);
		assert_eq!(c_dec.action, WfpAction::Block);
		assert_eq!(c_dec.matched_filter_id, Some(callout_filter));
		assert_eq!(c_dec.callout_id, Some(7));
		assert_eq!(wfp.stats().callout_invoked, 1);
		assert_eq!(wfp.stats().stateful_hits, 1);
	}

	#[test]
	fn http_sys_longest_prefix_routing_and_fragment_cache() {
		let mut http = HttpSysDriver::new();
		let sess = http.create_server_session();
		let g_root = http.create_url_group(sess).unwrap();
		let g_api = http.create_url_group(sess).unwrap();
		let q_root = http.create_request_queue("root_q").unwrap();
		let q_api = http.create_request_queue("api_q").unwrap();

		http.bind_url_group_to_queue(g_root, q_root).unwrap();
		http.bind_url_group_to_queue(g_api, q_api).unwrap();

		http.add_url_to_url_group(g_root, "http://+:80/", 1)
			.unwrap();
		http.add_url_to_url_group(g_api, "http://+:80/api/v1/", 2)
			.unwrap();

		// Request to /api/v1/users routes to g_api (longest prefix).
		let raw_api = b"GET /api/v1/users?limit=10 HTTP/1.1\r\nHost: example.com\r\n\r\n";
		let outcome = http
			.receive_raw_request(HttpScheme::Http, 80, raw_api)
			.unwrap();
		match outcome {
			HttpDispatchOutcome::Queued {
				queue_id,
				request_id,
				url_context,
			} => {
				assert_eq!(queue_id, q_api);
				assert_eq!(url_context, 2);
				let dequeued = http.dequeue_request(q_api).unwrap().unwrap();
				assert_eq!(dequeued.request_id, request_id);
				assert_eq!(dequeued.request.target, "/api/v1/users?limit=10");
				let wire = http
					.send_response(q_api, request_id, &HttpResponse::ok_text("[]"))
					.unwrap();
				let wire_str = core::str::from_utf8(&wire).unwrap();
				assert!(wire_str.starts_with("HTTP/1.1 200 OK\r\n"));
				assert!(wire_str.contains("Content-Length: 2\r\n"));
				assert!(wire_str.ends_with("\r\n\r\n[]"));
			}
			_ => panic!("expected queued request"),
		}

		// Populate kernel fragment cache and verify direct cache hit.
		http.add_fragment_to_cache(
			"http://+:80/static/logo.txt",
			HttpCacheFragment {
				status_code: 200,
				reason: "OK".to_string(),
				content_type: "text/plain".to_string(),
				body: b"vibeOS".to_vec(),
				ttl_seconds: 60,
			},
		)
		.unwrap();

		let raw_cached = b"GET /static/logo.txt HTTP/1.1\r\nHost: any.local\r\n\r\n";
		let cached_outcome = http
			.receive_raw_request(HttpScheme::Http, 80, raw_cached)
			.unwrap();
		match cached_outcome {
			HttpDispatchOutcome::CacheHit(wire) => {
				let text = core::str::from_utf8(&wire).unwrap();
				assert!(text.contains("X-HttpSys-Cache: HIT\r\n"));
				assert!(text.ends_with("\r\n\r\nvibeOS"));
			}
			_ => panic!("expected kernel cache hit"),
		}
		assert_eq!(http.cache_stats().0, 1);
		assert_eq!(http.flush_response_cache("http://+:80/static/", true), 1);
	}
}
