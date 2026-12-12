//! Core NT networking, security/crypto, and kernel streaming / software bus drivers:
//! - `tdi.sys` + `ndis.sys` + `tcpip.sys` + `afd.sys` + `netbt.sys` + `mup.sys` +
//!   `rdbss.sys` + `mrxsmb.sys` (`TdiMupNetStack`)
//! - `ksecdd.sys` + `cng.sys` (`KsecCngDrivers`)
//! - `ks.sys` + `swenum.sys` (`KsSwenumDrivers`)

extern crate alloc;

use alloc::collections::{BTreeMap, VecDeque};
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use crate::nt::status::{
	STATUS_BAD_NETWORK_PATH, STATUS_BUFFER_TOO_SMALL, STATUS_INVALID_HANDLE,
	STATUS_INVALID_PARAMETER, STATUS_NO_SUCH_DEVICE, STATUS_NO_SUCH_FILE,
	STATUS_OBJECT_NAME_NOT_FOUND, STATUS_SUCCESS,
};

// ============================================================================
// 1. NDIS + TCPIP + TDI + AFD + NetBT + MUP + RDBSS + MRxSMB
// ============================================================================

pub const OID_GEN_LINK_SPEED: u32 = 0x0001_0107;
pub const OID_GEN_MEDIA_CONNECT_STATUS: u32 = 0x0001_0114;
pub const OID_802_3_CURRENT_ADDRESS: u32 = 0x0101_0102;

/// `ndis.sys` miniport adapter state.
#[derive(Debug, Clone)]
pub struct NdisAdapter {
	pub name: String,
	pub mac_address: [u8; 6],
	pub mtu: u32,
	pub link_speed_100bps: u32,
	pub media_connected: bool,
	pub tx_frames: VecDeque<Vec<u8>>,
	pub rx_frames: VecDeque<Vec<u8>>,
}

/// `ndis.sys` miniport & protocol binding manager.
#[derive(Debug, Clone, Default)]
pub struct NdisMiniportLayer {
	pub adapters: Vec<NdisAdapter>,
}

impl NdisMiniportLayer {
	pub const DRIVER_PATH: &'static str = r"\Driver\NDIS";
	pub const DEVICE_PATH: &'static str = r"\Device\Ndis";

	pub fn new() -> Self {
		let mut layer = Self::default();
		layer.register_adapter("vibeEth0", [0x52, 0x54, 0x00, 0x12, 0x34, 0x56], 1500, 10_000_000);
		layer
	}

	pub fn register_adapter(
		&mut self,
		name: &str,
		mac_address: [u8; 6],
		mtu: u32,
		link_speed_100bps: u32,
	) -> usize {
		let idx = self.adapters.len();
		self.adapters.push(NdisAdapter {
			name: name.to_string(),
			mac_address,
			mtu,
			link_speed_100bps,
			media_connected: true,
			tx_frames: VecDeque::new(),
			rx_frames: VecDeque::new(),
		});
		idx
	}

	pub fn query_oid(&self, adapter_index: usize, oid: u32) -> Result<Vec<u8>, u32> {
		let adapter = self.adapters.get(adapter_index).ok_or(STATUS_NO_SUCH_DEVICE)?;
		match oid {
			OID_802_3_CURRENT_ADDRESS => Ok(adapter.mac_address.to_vec()),
			OID_GEN_LINK_SPEED => Ok(adapter.link_speed_100bps.to_le_bytes().to_vec()),
			OID_GEN_MEDIA_CONNECT_STATUS => {
				let v: u32 = if adapter.media_connected { 0 } else { 1 };
				Ok(v.to_le_bytes().to_vec())
			}
			_ => Err(STATUS_INVALID_PARAMETER),
		}
	}

	pub fn send_frame(&mut self, adapter_index: usize, frame: Vec<u8>) -> u32 {
		let Some(adapter) = self.adapters.get_mut(adapter_index) else {
			return STATUS_NO_SUCH_DEVICE;
		};
		adapter.tx_frames.push_back(frame);
		STATUS_SUCCESS
	}

	pub fn inject_rx_frame(&mut self, adapter_index: usize, frame: Vec<u8>) -> u32 {
		let Some(adapter) = self.adapters.get_mut(adapter_index) else {
			return STATUS_NO_SUCH_DEVICE;
		};
		adapter.rx_frames.push_back(frame);
		STATUS_SUCCESS
	}
}

/// IPv4 interface entry owned by `tcpip.sys`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TcpipInterface {
	pub adapter_index: usize,
	pub ipv4: [u8; 4],
	pub netmask: [u8; 4],
	pub gateway: [u8; 4],
}

/// `tcpip.sys` IPv4 interface and route table.
#[derive(Debug, Clone, Default)]
pub struct TcpipDriver {
	pub interfaces: Vec<TcpipInterface>,
	pub bound_tcp_ports: BTreeMap<u16, u32>,
	pub bound_udp_ports: BTreeMap<u16, u32>,
}

impl TcpipDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\Tcpip";
	pub const DEVICE_PATH: &'static str = r"\Device\Tcp";

	pub fn new() -> Self {
		let mut d = Self::default();
		d.interfaces.push(TcpipInterface {
			adapter_index: 0,
			ipv4: [10, 0, 2, 15],
			netmask: [255, 255, 255, 0],
			gateway: [10, 0, 2, 2],
		});
		d
	}

	pub fn bind_tcp_port(&mut self, port: u16, owner_id: u32) -> u32 {
		if self.bound_tcp_ports.contains_key(&port) {
			return STATUS_INVALID_PARAMETER;
		}
		self.bound_tcp_ports.insert(port, owner_id);
		STATUS_SUCCESS
	}

	pub fn bind_udp_port(&mut self, port: u16, owner_id: u32) -> u32 {
		if self.bound_udp_ports.contains_key(&port) {
			return STATUS_INVALID_PARAMETER;
		}
		self.bound_udp_ports.insert(port, owner_id);
		STATUS_SUCCESS
	}
}

/// `tdi.sys` Transport Device Interface address & connection state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TdiProtocol {
	Tcp,
	Udp,
}

#[derive(Debug, Clone)]
pub struct TdiEndpoint {
	pub id: u32,
	pub protocol: TdiProtocol,
	pub local_ip: [u8; 4],
	pub local_port: u16,
	pub remote_ip: Option<[u8; 4]>,
	pub remote_port: Option<u16>,
	pub connected: bool,
	pub recv_queue: VecDeque<Vec<u8>>,
}

#[derive(Debug, Clone, Default)]
pub struct TdiTransportLayer {
	pub endpoints: BTreeMap<u32, TdiEndpoint>,
	next_id: u32,
}

impl TdiTransportLayer {
	pub const DRIVER_PATH: &'static str = r"\Driver\TDI";
	pub const DEVICE_PATH: &'static str = r"\Device\Tdi";

	pub fn new() -> Self {
		Self {
			endpoints: BTreeMap::new(),
			next_id: 1,
		}
	}

	pub fn create_endpoint(
		&mut self,
		protocol: TdiProtocol,
		local_ip: [u8; 4],
		local_port: u16,
	) -> u32 {
		let id = self.next_id;
		self.next_id += 1;
		self.endpoints.insert(
			id,
			TdiEndpoint {
				id,
				protocol,
				local_ip,
				local_port,
				remote_ip: None,
				remote_port: None,
				connected: false,
				recv_queue: VecDeque::new(),
			},
		);
		id
	}

	pub fn connect(&mut self, id: u32, remote_ip: [u8; 4], remote_port: u16) -> u32 {
		let Some(ep) = self.endpoints.get_mut(&id) else {
			return STATUS_INVALID_HANDLE;
		};
		ep.remote_ip = Some(remote_ip);
		ep.remote_port = Some(remote_port);
		ep.connected = true;
		STATUS_SUCCESS
	}

	pub fn deliver_to_endpoint(&mut self, id: u32, payload: Vec<u8>) -> u32 {
		let Some(ep) = self.endpoints.get_mut(&id) else {
			return STATUS_INVALID_HANDLE;
		};
		ep.recv_queue.push_back(payload);
		STATUS_SUCCESS
	}

	pub fn receive(&mut self, id: u32) -> Result<Option<Vec<u8>>, u32> {
		let ep = self.endpoints.get_mut(&id).ok_or(STATUS_INVALID_HANDLE)?;
		Ok(ep.recv_queue.pop_front())
	}
}

/// `afd.sys` Ancillary Function Driver (Winsock kernel socket state).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AfdSocketState {
	Created,
	Bound,
	Listening,
	Connected,
	Closed,
}

#[derive(Debug, Clone)]
pub struct AfdSocket {
	pub handle: u32,
	pub protocol: TdiProtocol,
	pub state: AfdSocketState,
	pub local_addr: ([u8; 4], u16),
	pub remote_addr: Option<([u8; 4], u16)>,
	pub tdi_endpoint_id: Option<u32>,
	pub recv_buf: VecDeque<u8>,
	pub send_bytes_total: u64,
}

#[derive(Debug, Clone, Default)]
pub struct AfdDriver {
	pub sockets: BTreeMap<u32, AfdSocket>,
	next_handle: u32,
}

impl AfdDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\AFD";
	pub const DEVICE_PATH: &'static str = r"\Device\Afd";

	pub fn new() -> Self {
		Self {
			sockets: BTreeMap::new(),
			next_handle: 0x100,
		}
	}

	pub fn create_socket(&mut self, protocol: TdiProtocol) -> u32 {
		let h = self.next_handle;
		self.next_handle += 4;
		self.sockets.insert(
			h,
			AfdSocket {
				handle: h,
				protocol,
				state: AfdSocketState::Created,
				local_addr: ([0, 0, 0, 0], 0),
				remote_addr: None,
				tdi_endpoint_id: None,
				recv_buf: VecDeque::new(),
				send_bytes_total: 0,
			},
		);
		h
	}

	pub fn bind(&mut self, handle: u32, ip: [u8; 4], port: u16, tdi_id: u32) -> u32 {
		let Some(sock) = self.sockets.get_mut(&handle) else {
			return STATUS_INVALID_HANDLE;
		};
		sock.local_addr = (ip, port);
		sock.tdi_endpoint_id = Some(tdi_id);
		sock.state = AfdSocketState::Bound;
		STATUS_SUCCESS
	}

	pub fn listen(&mut self, handle: u32) -> u32 {
		let Some(sock) = self.sockets.get_mut(&handle) else {
			return STATUS_INVALID_HANDLE;
		};
		sock.state = AfdSocketState::Listening;
		STATUS_SUCCESS
	}

	pub fn connect(&mut self, handle: u32, ip: [u8; 4], port: u16) -> u32 {
		let Some(sock) = self.sockets.get_mut(&handle) else {
			return STATUS_INVALID_HANDLE;
		};
		sock.remote_addr = Some((ip, port));
		sock.state = AfdSocketState::Connected;
		STATUS_SUCCESS
	}

	pub fn send(&mut self, handle: u32, data: &[u8]) -> Result<usize, u32> {
		let sock = self.sockets.get_mut(&handle).ok_or(STATUS_INVALID_HANDLE)?;
		if sock.state != AfdSocketState::Connected {
			return Err(STATUS_INVALID_PARAMETER);
		}
		sock.send_bytes_total = sock.send_bytes_total.saturating_add(data.len() as u64);
		Ok(data.len())
	}

	pub fn enqueue_recv(&mut self, handle: u32, data: &[u8]) -> u32 {
		let Some(sock) = self.sockets.get_mut(&handle) else {
			return STATUS_INVALID_HANDLE;
		};
		sock.recv_buf.extend(data.iter().copied());
		STATUS_SUCCESS
	}

	pub fn recv(&mut self, handle: u32, max_len: usize) -> Result<Vec<u8>, u32> {
		let sock = self.sockets.get_mut(&handle).ok_or(STATUS_INVALID_HANDLE)?;
		let take = max_len.min(sock.recv_buf.len());
		let mut out = Vec::with_capacity(take);
		for _ in 0..take {
			if let Some(b) = sock.recv_buf.pop_front() {
				out.push(b);
			}
		}
		Ok(out)
	}
}

/// `netbt.sys` NetBIOS over TCP/IP name service cache & RFC 1001 encoder.
#[derive(Debug, Clone, Default)]
pub struct NetbtDriver {
	/// Key: `(15-char uppercase space-padded name, suffix byte)` -> IPv4.
	pub name_table: BTreeMap<([u8; 15], u8), [u8; 4]>,
}

impl NetbtDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\NetBT";
	pub const DEVICE_PATH: &'static str = r"\Device\NetBT_Tcpip";

	pub fn new() -> Self {
		Self::default()
	}

	pub fn normalize_name(name: &str) -> [u8; 15] {
		let mut out = [b' '; 15];
		for (i, b) in name.as_bytes().iter().take(15).enumerate() {
			out[i] = b.to_ascii_uppercase();
		}
		out
	}

	/// RFC 1001 first-level encoding: each byte is split into two nibbles + 'A' (0x41).
	pub fn rfc1001_encode(name: &str, suffix: u8) -> [u8; 32] {
		let norm = Self::normalize_name(name);
		let mut raw = [0u8; 16];
		raw[..15].copy_from_slice(&norm);
		raw[15] = suffix;
		let mut encoded = [0u8; 32];
		for (i, &b) in raw.iter().enumerate() {
			encoded[i * 2] = b'A' + ((b >> 4) & 0x0F);
			encoded[i * 2 + 1] = b'A' + (b & 0x0F);
		}
		encoded
	}

	pub fn register_name(&mut self, name: &str, suffix: u8, ipv4: [u8; 4]) {
		self.name_table.insert((Self::normalize_name(name), suffix), ipv4);
	}

	pub fn resolve_name(&self, name: &str, suffix: u8) -> Option<[u8; 4]> {
		self.name_table.get(&(Self::normalize_name(name), suffix)).copied()
	}
}

/// `mup.sys` Multiple UNC Provider (`\Device\Mup` -> `\Device\LanmanRedirector`).
#[derive(Debug, Clone)]
pub struct MupPrefixEntry {
	pub unc_prefix: String,
	pub redirector_device: String,
}

#[derive(Debug, Clone)]
pub struct MupDriver {
	pub providers: Vec<String>,
	pub prefix_cache: Vec<MupPrefixEntry>,
}

impl Default for MupDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl MupDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\Mup";
	pub const DEVICE_PATH: &'static str = r"\Device\Mup";
	pub const LANMAN_REDIRECTOR: &'static str = r"\Device\LanmanRedirector";

	pub fn new() -> Self {
		Self {
			providers: vec![Self::LANMAN_REDIRECTOR.to_string()],
			prefix_cache: Vec::new(),
		}
	}

	pub fn register_provider(&mut self, redirector_device: &str) {
		if !self
			.providers
			.iter()
			.any(|p| p.eq_ignore_ascii_case(redirector_device))
		{
			self.providers.push(redirector_device.to_string());
		}
	}

	pub fn add_prefix_cache(&mut self, unc_prefix: &str, redirector_device: &str) {
		self.prefix_cache
			.retain(|e| !e.unc_prefix.eq_ignore_ascii_case(unc_prefix));
		self.prefix_cache.push(MupPrefixEntry {
			unc_prefix: unc_prefix.to_string(),
			redirector_device: redirector_device.to_string(),
		});
	}

	/// Resolve `\Device\Mup\server\share\path` (or `\\server\share\path`) into
	/// `(redirector_device, relative_unc_path)`.
	pub fn resolve_unc(&self, path: &str) -> Result<(String, String), u32> {
		let rest = if let Some(stripped) = strip_prefix_ignore_ascii(path, r"\Device\Mup\") {
			stripped
		} else if let Some(stripped) = path.strip_prefix(r"\\") {
			stripped
		} else {
			return Err(STATUS_BAD_NETWORK_PATH);
		};
		if rest.is_empty() || !rest.contains('\\') {
			return Err(STATUS_BAD_NETWORK_PATH);
		}
		// Longest-prefix match in cache
		let mut best: Option<&MupPrefixEntry> = None;
		for entry in &self.prefix_cache {
			let pref = entry.unc_prefix.trim_start_matches('\\');
			if strip_prefix_ignore_ascii(rest, pref).is_some()
				&& best.is_none_or(|b| entry.unc_prefix.len() > b.unc_prefix.len())
			{
				best = Some(entry);
			}
		}
		let redir = best
			.map(|e| e.redirector_device.clone())
			.or_else(|| self.providers.first().cloned())
			.ok_or(STATUS_BAD_NETWORK_PATH)?;
		Ok((redir, format!(r"\{}", rest)))
	}
}

fn strip_prefix_ignore_ascii<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
	if s.len() < prefix.len() {
		return None;
	}
	let (head, tail) = s.split_at(prefix.len());
	if head.eq_ignore_ascii_case(prefix) {
		Some(tail)
	} else {
		None
	}
}

/// `rdbss.sys` + `mrxsmb.sys` SMB client redirector (`\Device\LanmanRedirector`).
#[derive(Debug, Clone, Default)]
pub struct RdbssMrxSmbClient {
	/// Virtual remote shares: key = normalized `\server\share\relpath` -> file bytes.
	pub remote_files: BTreeMap<String, Vec<u8>>,
	/// Active open file handles: fid -> normalized path.
	pub open_fids: BTreeMap<u32, String>,
	next_fid: u32,
}

impl RdbssMrxSmbClient {
	pub const RDBSS_DRIVER: &'static str = r"\Driver\Rdbss";
	pub const MRXSMB_DRIVER: &'static str = r"\Driver\MRxSmb";
	pub const DEVICE_PATH: &'static str = r"\Device\LanmanRedirector";

	pub fn new() -> Self {
		Self {
			remote_files: BTreeMap::new(),
			open_fids: BTreeMap::new(),
			next_fid: 1,
		}
	}

	fn normalize_key(unc_rel: &str) -> String {
		unc_rel.to_ascii_lowercase()
	}

	pub fn seed_remote_file(&mut self, unc_rel: &str, data: &[u8]) {
		self.remote_files
			.insert(Self::normalize_key(unc_rel), data.to_vec());
	}

	pub fn smb_open(&mut self, unc_rel: &str, create_if_missing: bool) -> Result<u32, u32> {
		let key = Self::normalize_key(unc_rel);
		if !self.remote_files.contains_key(&key) {
			if create_if_missing {
				self.remote_files.insert(key.clone(), Vec::new());
			} else {
				return Err(STATUS_NO_SUCH_FILE);
			}
		}
		let fid = self.next_fid;
		self.next_fid += 1;
		self.open_fids.insert(fid, key);
		Ok(fid)
	}

	pub fn smb_read(&self, fid: u32, offset: usize, len: usize) -> Result<Vec<u8>, u32> {
		let key = self.open_fids.get(&fid).ok_or(STATUS_INVALID_HANDLE)?;
		let data = self.remote_files.get(key).ok_or(STATUS_NO_SUCH_FILE)?;
		if offset >= data.len() {
			return Ok(Vec::new());
		}
		let end = offset.saturating_add(len).min(data.len());
		Ok(data[offset..end].to_vec())
	}

	pub fn smb_write(&mut self, fid: u32, offset: usize, bytes: &[u8]) -> Result<usize, u32> {
		let key = self.open_fids.get(&fid).ok_or(STATUS_INVALID_HANDLE)?.clone();
		let data = self.remote_files.get_mut(&key).ok_or(STATUS_NO_SUCH_FILE)?;
		let end = offset.saturating_add(bytes.len());
		if data.len() < end {
			data.resize(end, 0);
		}
		data[offset..end].copy_from_slice(bytes);
		Ok(bytes.len())
	}

	pub fn smb_close(&mut self, fid: u32) -> u32 {
		if self.open_fids.remove(&fid).is_some() {
			STATUS_SUCCESS
		} else {
			STATUS_INVALID_HANDLE
		}
	}
}

/// Unified 8-driver networking stack (`ndis`, `tcpip`, `tdi`, `afd`, `netbt`, `mup`, `rdbss`, `mrxsmb`).
#[derive(Debug, Clone, Default)]
pub struct TdiMupNetStack {
	pub ndis: NdisMiniportLayer,
	pub tcpip: TcpipDriver,
	pub tdi: TdiTransportLayer,
	pub afd: AfdDriver,
	pub netbt: NetbtDriver,
	pub mup: MupDriver,
	pub rdbss_mrxsmb: RdbssMrxSmbClient,
}

impl TdiMupNetStack {
	pub fn new() -> Self {
		Self {
			ndis: NdisMiniportLayer::new(),
			tcpip: TcpipDriver::new(),
			tdi: TdiTransportLayer::new(),
			afd: AfdDriver::new(),
			netbt: NetbtDriver::new(),
			mup: MupDriver::new(),
			rdbss_mrxsmb: RdbssMrxSmbClient::new(),
		}
	}

	/// End-to-end MUP -> RDBSS/MRxSMB open for `\Device\Mup\server\share\file`.
	pub fn open_unc_file(&mut self, mup_path: &str, create_if_missing: bool) -> Result<(String, u32), u32> {
		let (redirector, rel) = self.mup.resolve_unc(mup_path)?;
		if !redirector.eq_ignore_ascii_case(MupDriver::LANMAN_REDIRECTOR) {
			return Err(STATUS_NO_SUCH_DEVICE);
		}
		let fid = self.rdbss_mrxsmb.smb_open(&rel, create_if_missing)?;
		Ok((redirector, fid))
	}
}

// ============================================================================
// 2. ksecdd.sys + cng.sys (Kernel Security & Cryptography)
// ============================================================================

pub const IOCTL_KSEC_CONNECT_LSA: u32 = 0x0039_0000;
pub const IOCTL_KSEC_RANDOM_FILL_BUFFER: u32 = 0x0039_0004;
pub const IOCTL_KSEC_ENCRYPT_MEMORY: u32 = 0x0039_000C;
pub const IOCTL_KSEC_DECRYPT_MEMORY: u32 = 0x0039_0010;

/// Minimal zero-dep ChaCha20 quarter-round + block function for `cng.sys` / `ksecdd.sys`.
fn chacha20_block(key: &[u8; 32], counter: u32, nonce: &[u8; 12]) -> [u8; 64] {
	let mut state = [0u32; 16];
	state[0] = 0x6170_7865;
	state[1] = 0x3320_646E;
	state[2] = 0x7962_2D32;
	state[3] = 0x6B20_6574;
	for i in 0..8 {
		state[4 + i] = u32::from_le_bytes([
			key[i * 4],
			key[i * 4 + 1],
			key[i * 4 + 2],
			key[i * 4 + 3],
		]);
	}
	state[12] = counter;
	for i in 0..3 {
		state[13 + i] = u32::from_le_bytes([
			nonce[i * 4],
			nonce[i * 4 + 1],
			nonce[i * 4 + 2],
			nonce[i * 4 + 3],
		]);
	}

	let mut w = state;
	for _ in 0..10 {
		qr(&mut w, 0, 4, 8, 12);
		qr(&mut w, 1, 5, 9, 13);
		qr(&mut w, 2, 6, 10, 14);
		qr(&mut w, 3, 7, 11, 15);
		qr(&mut w, 0, 5, 10, 15);
		qr(&mut w, 1, 6, 11, 12);
		qr(&mut w, 2, 7, 8, 13);
		qr(&mut w, 3, 4, 9, 14);
	}
	let mut out = [0u8; 64];
	for i in 0..16 {
		let b = w[i].wrapping_add(state[i]).to_le_bytes();
		out[i * 4..i * 4 + 4].copy_from_slice(&b);
	}
	out
}

#[inline]
fn qr(s: &mut [u32; 16], a: usize, b: usize, c: usize, d: usize) {
	s[a] = s[a].wrapping_add(s[b]);
	s[d] ^= s[a];
	s[d] = s[d].rotate_left(16);
	s[c] = s[c].wrapping_add(s[d]);
	s[b] ^= s[c];
	s[b] = s[b].rotate_left(12);
	s[a] = s[a].wrapping_add(s[b]);
	s[d] ^= s[a];
	s[d] = s[d].rotate_left(8);
	s[c] = s[c].wrapping_add(s[d]);
	s[b] ^= s[c];
	s[b] = s[b].rotate_left(7);
}

/// FIPS 180-4 SHA-256 for `cng.sys`.
pub fn cng_sha256(data: &[u8]) -> [u8; 32] {
	const K: [u32; 64] = [
		0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
		0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
		0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
		0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
		0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
		0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
		0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
		0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
	];
	let mut h: [u32; 8] = [
		0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
		0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
	];

	let bit_len = (data.len() as u64).wrapping_mul(8);
	let mut padded = data.to_vec();
	padded.push(0x80);
	while (padded.len() % 64) != 56 {
		padded.push(0);
	}
	padded.extend_from_slice(&bit_len.to_be_bytes());

	for chunk in padded.chunks_exact(64) {
		let mut w = [0u32; 64];
		for i in 0..16 {
			w[i] = u32::from_be_bytes([
				chunk[i * 4],
				chunk[i * 4 + 1],
				chunk[i * 4 + 2],
				chunk[i * 4 + 3],
			]);
		}
		for i in 16..64 {
			let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
			let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
			w[i] = w[i - 16]
				.wrapping_add(s0)
				.wrapping_add(w[i - 7])
				.wrapping_add(s1);
		}
		let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
		for i in 0..64 {
			let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
			let ch = (e & f) ^ ((!e) & g);
			let temp1 = hh
				.wrapping_add(s1)
				.wrapping_add(ch)
				.wrapping_add(K[i])
				.wrapping_add(w[i]);
			let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
			let maj = (a & b) ^ (a & c) ^ (b & c);
			let temp2 = s0.wrapping_add(maj);

			hh = g;
			g = f;
			f = e;
			e = d.wrapping_add(temp1);
			d = c;
			c = b;
			b = a;
			a = temp1.wrapping_add(temp2);
		}
		h[0] = h[0].wrapping_add(a);
		h[1] = h[1].wrapping_add(b);
		h[2] = h[2].wrapping_add(c);
		h[3] = h[3].wrapping_add(d);
		h[4] = h[4].wrapping_add(e);
		h[5] = h[5].wrapping_add(f);
		h[6] = h[6].wrapping_add(g);
		h[7] = h[7].wrapping_add(hh);
	}

	let mut out = [0u8; 32];
	for (i, word) in h.iter().enumerate() {
		out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
	}
	out
}

/// HMAC-SHA256 for `cng.sys`.
pub fn cng_hmac_sha256(key: &[u8], msg: &[u8]) -> [u8; 32] {
	let mut k_block = [0u8; 64];
	if key.len() > 64 {
		k_block[..32].copy_from_slice(&cng_sha256(key));
	} else {
		k_block[..key.len()].copy_from_slice(key);
	}
	let mut i_pad = Vec::with_capacity(64 + msg.len());
	let mut o_pad = Vec::with_capacity(64 + 32);
	for b in k_block {
		i_pad.push(b ^ 0x36);
		o_pad.push(b ^ 0x5C);
	}
	i_pad.extend_from_slice(msg);
	let inner = cng_sha256(&i_pad);
	o_pad.extend_from_slice(&inner);
	cng_sha256(&o_pad)
}

/// `cng.sys` Kernel Cryptography Next Generation provider (`\Device\CNG`).
#[derive(Debug, Clone)]
pub struct CngDriver {
	pub rng_key: [u8; 32],
	pub rng_nonce: [u8; 12],
	pub rng_counter: u32,
	pub open_algorithms: BTreeMap<u32, String>,
	next_alg_handle: u32,
}

impl Default for CngDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl CngDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\CNG";
	pub const DEVICE_PATH: &'static str = r"\Device\CNG";

	pub fn new() -> Self {
		Self {
			rng_key: cng_sha256(b"vibeOS-cng.sys-kernel-entropy-seed-v1"),
			rng_nonce: [0x56, 0x49, 0x42, 0x45, 0x43, 0x4E, 0x47, 0x00, 0x01, 0x02, 0x03, 0x04],
			rng_counter: 1,
			open_algorithms: BTreeMap::new(),
			next_alg_handle: 1,
		}
	}

	pub fn open_algorithm_provider(&mut self, alg_id: &str) -> Result<u32, u32> {
		match alg_id {
			"SHA256" | "HMAC-SHA256" | "RNG" | "AES" => {
				let h = self.next_alg_handle;
				self.next_alg_handle += 1;
				self.open_algorithms.insert(h, alg_id.to_string());
				Ok(h)
			}
			_ => Err(STATUS_OBJECT_NAME_NOT_FOUND),
		}
	}

	pub fn reseed(&mut self, entropy: &[u8]) {
		let mut mix = Vec::with_capacity(32 + entropy.len());
		mix.extend_from_slice(&self.rng_key);
		mix.extend_from_slice(entropy);
		self.rng_key = cng_sha256(&mix);
		self.rng_counter = self.rng_counter.wrapping_add(1);
	}

	pub fn bcrypt_gen_random(&mut self, out: &mut [u8]) -> u32 {
		let mut pos = 0usize;
		while pos < out.len() {
			let block = chacha20_block(&self.rng_key, self.rng_counter, &self.rng_nonce);
			self.rng_counter = self.rng_counter.wrapping_add(1);
			let take = (out.len() - pos).min(64);
			out[pos..pos + take].copy_from_slice(&block[..take]);
			pos += take;
		}
		STATUS_SUCCESS
	}

	pub fn hash_sha256(&self, data: &[u8]) -> [u8; 32] {
		cng_sha256(data)
	}

	pub fn hmac_sha256(&self, key: &[u8], data: &[u8]) -> [u8; 32] {
		cng_hmac_sha256(key, data)
	}
}

/// `ksecdd.sys` Kernel Security Support Provider Interface (`\Device\KsecDD`).
#[derive(Debug, Clone)]
pub struct KsecDdDriver {
	pub lsa_connected: bool,
	pub security_packages: Vec<String>,
	pub memory_key: [u8; 32],
	pub memory_nonce: [u8; 12],
	pub rng_ioctl_calls: u64,
}

impl Default for KsecDdDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl KsecDdDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\KSecDD";
	pub const DEVICE_PATH: &'static str = r"\Device\KsecDD";

	pub fn new() -> Self {
		Self {
			lsa_connected: false,
			security_packages: vec![
				"NTLM".to_string(),
				"Kerberos".to_string(),
				"Negotiate".to_string(),
				"Schannel".to_string(),
			],
			memory_key: cng_sha256(b"vibeOS-ksecdd-rtl-encrypt-memory-key"),
			memory_nonce: [0x4B, 0x53, 0x45, 0x43, 0x44, 0x44, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01],
			rng_ioctl_calls: 0,
		}
	}

	pub fn device_control(&mut self, cng: &mut CngDriver, ioctl: u32, buf: &mut [u8]) -> u32 {
		match ioctl {
			IOCTL_KSEC_CONNECT_LSA => {
				self.lsa_connected = true;
				STATUS_SUCCESS
			}
			IOCTL_KSEC_RANDOM_FILL_BUFFER => {
				self.rng_ioctl_calls = self.rng_ioctl_calls.saturating_add(1);
				cng.bcrypt_gen_random(buf)
			}
			IOCTL_KSEC_ENCRYPT_MEMORY | IOCTL_KSEC_DECRYPT_MEMORY => {
				if buf.is_empty() || !buf.len().is_multiple_of(8) {
					return STATUS_BUFFER_TOO_SMALL;
				}
				self.xor_memory_keystream(buf);
				STATUS_SUCCESS
			}
			_ => STATUS_INVALID_PARAMETER,
		}
	}

	fn xor_memory_keystream(&self, buf: &mut [u8]) {
		let mut counter = 0u32;
		let mut pos = 0usize;
		while pos < buf.len() {
			let block = chacha20_block(&self.memory_key, counter, &self.memory_nonce);
			counter = counter.wrapping_add(1);
			let take = (buf.len() - pos).min(64);
			for i in 0..take {
				buf[pos + i] ^= block[i];
			}
			pos += take;
		}
	}
}

/// Combined `ksecdd.sys` + `cng.sys` kernel security subsystem.
#[derive(Debug, Clone, Default)]
pub struct KsecCngDrivers {
	pub ksecdd: KsecDdDriver,
	pub cng: CngDriver,
}

impl KsecCngDrivers {
	pub fn new() -> Self {
		Self {
			ksecdd: KsecDdDriver::new(),
			cng: CngDriver::new(),
		}
	}

	pub fn ksec_ioctl(&mut self, ioctl: u32, buf: &mut [u8]) -> u32 {
		self.ksecdd.device_control(&mut self.cng, ioctl, buf)
	}
}

// ============================================================================
// 3. ks.sys + swenum.sys (Kernel Streaming + Software Device Enumerator)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KsDataFlow {
	Input,
	Output,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KsState {
	Stop,
	Acquire,
	Pause,
	Run,
}

#[derive(Debug, Clone)]
pub struct KsPin {
	pub pin_id: u32,
	pub filter_id: u32,
	pub flow: KsDataFlow,
	pub media_category: String,
	pub state: KsState,
	pub connected_to: Option<(u32, u32)>, // (peer_filter_id, peer_pin_id)
	pub frame_queue: VecDeque<Vec<u8>>,
}

#[derive(Debug, Clone)]
pub struct KsFilter {
	pub filter_id: u32,
	pub name: String,
	pub pins: BTreeMap<u32, KsPin>,
}

/// `ks.sys` Kernel Streaming filter/pin graph driver.
#[derive(Debug, Clone, Default)]
pub struct KsDriver {
	pub filters: BTreeMap<u32, KsFilter>,
	next_filter_id: u32,
}

impl KsDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\KS";
	pub const DEVICE_PATH: &'static str = r"\Device\Ks";

	pub fn new() -> Self {
		Self {
			filters: BTreeMap::new(),
			next_filter_id: 1,
		}
	}

	pub fn create_filter(&mut self, name: &str) -> u32 {
		let id = self.next_filter_id;
		self.next_filter_id += 1;
		self.filters.insert(
			id,
			KsFilter {
				filter_id: id,
				name: name.to_string(),
				pins: BTreeMap::new(),
			},
		);
		id
	}

	pub fn add_pin(
		&mut self,
		filter_id: u32,
		pin_id: u32,
		flow: KsDataFlow,
		media_category: &str,
	) -> u32 {
		let Some(filter) = self.filters.get_mut(&filter_id) else {
			return STATUS_NO_SUCH_DEVICE;
		};
		filter.pins.insert(
			pin_id,
			KsPin {
				pin_id,
				filter_id,
				flow,
				media_category: media_category.to_string(),
				state: KsState::Stop,
				connected_to: None,
				frame_queue: VecDeque::new(),
			},
		);
		STATUS_SUCCESS
	}

	pub fn connect_pins(
		&mut self,
		src_filter: u32,
		src_pin: u32,
		dst_filter: u32,
		dst_pin: u32,
	) -> u32 {
		let src_ok = self
			.filters
			.get(&src_filter)
			.and_then(|f| f.pins.get(&src_pin))
			.is_some_and(|p| p.flow == KsDataFlow::Output);
		let dst_ok = self
			.filters
			.get(&dst_filter)
			.and_then(|f| f.pins.get(&dst_pin))
			.is_some_and(|p| p.flow == KsDataFlow::Input);
		if !src_ok || !dst_ok {
			return STATUS_INVALID_PARAMETER;
		}
		if let Some(pin) = self
			.filters
			.get_mut(&src_filter)
			.and_then(|f| f.pins.get_mut(&src_pin))
		{
			pin.connected_to = Some((dst_filter, dst_pin));
		}
		if let Some(pin) = self
			.filters
			.get_mut(&dst_filter)
			.and_then(|f| f.pins.get_mut(&dst_pin))
		{
			pin.connected_to = Some((src_filter, src_pin));
		}
		STATUS_SUCCESS
	}

	pub fn set_pin_state(&mut self, filter_id: u32, pin_id: u32, state: KsState) -> u32 {
		let Some(pin) = self
			.filters
			.get_mut(&filter_id)
			.and_then(|f| f.pins.get_mut(&pin_id))
		else {
			return STATUS_NO_SUCH_DEVICE;
		};
		pin.state = state;
		STATUS_SUCCESS
	}

	/// Push a stream frame into an Output pin; automatically forwards it to the connected Input pin.
	pub fn push_frame(&mut self, src_filter: u32, src_pin: u32, frame: Vec<u8>) -> u32 {
		let target = self
			.filters
			.get(&src_filter)
			.and_then(|f| f.pins.get(&src_pin))
			.and_then(|p| {
				if p.state == KsState::Run {
					p.connected_to
				} else {
					None
				}
			});
		let Some((dst_f, dst_p)) = target else {
			return STATUS_INVALID_PARAMETER;
		};
		if let Some(dst) = self
			.filters
			.get_mut(&dst_f)
			.and_then(|f| f.pins.get_mut(&dst_p))
		{
			dst.frame_queue.push_back(frame);
			STATUS_SUCCESS
		} else {
			STATUS_NO_SUCH_DEVICE
		}
	}

	pub fn pull_frame(&mut self, dst_filter: u32, dst_pin: u32) -> Option<Vec<u8>> {
		self.filters
			.get_mut(&dst_filter)
			.and_then(|f| f.pins.get_mut(&dst_pin))
			.and_then(|p| p.frame_queue.pop_front())
	}
}

pub const IOCTL_SWENUM_INSTALL_INTERFACE: u32 = 0x002A_0000;
pub const IOCTL_SWENUM_REMOVE_INTERFACE: u32 = 0x002A_0004;
pub const IOCTL_SWENUM_GET_BUS_ID: u32 = 0x002A_0008;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SwEnumDevice {
	pub device_guid: String,
	pub reference_string: String,
	pub pdo_name: String,
	pub loaded: bool,
	pub ref_count: u32,
}

/// `swenum.sys` Demand-Load Plug and Play Software Device Enumerator (`SW\{GUID}\Ref`).
#[derive(Debug, Clone, Default)]
pub struct SwEnumDriver {
	pub bus_id: String,
	pub devices: Vec<SwEnumDevice>,
}

impl SwEnumDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\swenum";
	pub const DEVICE_PATH: &'static str = r"\Device\SwEnum";

	pub fn new() -> Self {
		Self {
			bus_id: "SW".to_string(),
			devices: Vec::new(),
		}
	}

	pub fn install_interface(&mut self, device_guid: &str, reference_string: &str) -> u32 {
		if device_guid.is_empty() || reference_string.is_empty() {
			return STATUS_INVALID_PARAMETER;
		}
		if self.devices.iter().any(|d| {
			d.device_guid.eq_ignore_ascii_case(device_guid)
				&& d.reference_string.eq_ignore_ascii_case(reference_string)
		}) {
			return STATUS_SUCCESS;
		}
		let pdo_name = format!(r"\Device\SW\{}\{}", device_guid, reference_string);
		self.devices.push(SwEnumDevice {
			device_guid: device_guid.to_string(),
			reference_string: reference_string.to_string(),
			pdo_name,
			loaded: false,
			ref_count: 0,
		});
		STATUS_SUCCESS
	}

	pub fn remove_interface(&mut self, device_guid: &str, reference_string: &str) -> u32 {
		let before = self.devices.len();
		self.devices.retain(|d| {
			!(d.device_guid.eq_ignore_ascii_case(device_guid)
				&& d.reference_string.eq_ignore_ascii_case(reference_string))
		});
		if self.devices.len() == before {
			STATUS_OBJECT_NAME_NOT_FOUND
		} else {
			STATUS_SUCCESS
		}
	}

	/// Demand-load a software device PDO by GUID + reference string.
	pub fn reference_device(&mut self, device_guid: &str, reference_string: &str) -> Result<String, u32> {
		let dev = self
			.devices
			.iter_mut()
			.find(|d| {
				d.device_guid.eq_ignore_ascii_case(device_guid)
					&& d.reference_string.eq_ignore_ascii_case(reference_string)
			})
			.ok_or(STATUS_OBJECT_NAME_NOT_FOUND)?;
		dev.ref_count = dev.ref_count.saturating_add(1);
		dev.loaded = true;
		Ok(dev.pdo_name.clone())
	}

	/// Release a reference; unloads the software PDO when `ref_count` reaches 0.
	pub fn dereference_device(&mut self, device_guid: &str, reference_string: &str) -> u32 {
		let Some(dev) = self.devices.iter_mut().find(|d| {
			d.device_guid.eq_ignore_ascii_case(device_guid)
				&& d.reference_string.eq_ignore_ascii_case(reference_string)
		}) else {
			return STATUS_OBJECT_NAME_NOT_FOUND;
		};
		dev.ref_count = dev.ref_count.saturating_sub(1);
		if dev.ref_count == 0 {
			dev.loaded = false;
		}
		STATUS_SUCCESS
	}
}

/// Combined `ks.sys` + `swenum.sys` subsystem.
#[derive(Debug, Clone, Default)]
pub struct KsSwenumDrivers {
	pub ks: KsDriver,
	pub swenum: SwEnumDriver,
}

impl KsSwenumDrivers {
	pub fn new() -> Self {
		Self {
			ks: KsDriver::new(),
			swenum: SwEnumDriver::new(),
		}
	}
}
