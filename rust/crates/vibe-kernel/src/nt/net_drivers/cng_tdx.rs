//! `cng.sys` (Kernel Cryptography Next Generation) and `tdx.sys` (Legacy TDI Transport Driver).
//!
//! 100% `#![no_std]` + `alloc`:
//! - `CngKernelProvider`: FIPS 180-4 SHA-256, RFC 2104/4231 HMAC-SHA256, RFC 8439
//!   ChaCha20 kernel CSPRNG (`BCryptGenRandom` safe at `DISPATCH_LEVEL`), and a
//!   key-object handle table.
//! - `TdxDriver`: legacy TDI transport address objects (`\Device\Tcp`, `\Device\Udp`)
//!   and connection endpoint state machine.

use alloc::collections::{BTreeMap, VecDeque};
use alloc::vec;
use alloc::vec::Vec;

use super::{NetDriverError, NetResult};

// ============================================================================
// cng.sys: FIPS 180-4 SHA-256
// ============================================================================

const SHA256_H0: [u32; 8] = [
	0x6a09_e667, 0xbb67_ae85, 0x3c6e_f372, 0xa54f_f53a, 0x510e_527f, 0x9b05_688c, 0x1f83_d9ab,
	0x5be0_cd19,
];

const SHA256_K: [u32; 64] = [
	0x428a_2f98, 0x7137_4491, 0xb5c0_fbcf, 0xe9b5_dba5, 0x3956_c25b, 0x59f1_11f1, 0x923f_82a4,
	0xab1c_5ed5, 0xd807_aa98, 0x1283_5b01, 0x2431_85be, 0x550c_7dc3, 0x72be_5d74, 0x80de_b1fe,
	0x9bdc_06a7, 0xc19b_f174, 0xe49b_69c1, 0xefbe_4786, 0x0fc1_9dc6, 0x240c_a1cc, 0x2de9_2c6f,
	0x4a74_84aa, 0x5cb0_a9dc, 0x76f9_88da, 0x983e_5152, 0xa831_c66d, 0xb003_27c8, 0xbf59_7fc7,
	0xc6e0_0bf3, 0xd5a7_9147, 0x06ca_6351, 0x1429_2967, 0x27b7_0a85, 0x2e1b_2138, 0x4d2c_6dfc,
	0x5338_0d13, 0x650a_7354, 0x766a_0abb, 0x81c2_c92e, 0x9272_2c85, 0xa2bf_e8a1, 0xa81a_664b,
	0xc24b_8b70, 0xc76c_51a3, 0xd192_e819, 0xd699_0624, 0xf40e_3585, 0x106a_a070, 0x19a4_c116,
	0x1e37_6c08, 0x2748_774c, 0x34b0_bcb5, 0x391c_0cb3, 0x4ed8_aa4a, 0x5b9c_ca4f, 0x682e_6ff3,
	0x748f_82ee, 0x78a5_636f, 0x84c8_7814, 0x8cc7_0208, 0x90be_fffa, 0xa450_6ceb, 0xbef9_a3f7,
	0xc671_78f2,
];

/// Streaming FIPS 180-4 SHA-256 hasher.
#[derive(Debug, Clone)]
pub struct Sha256 {
	state: [u32; 8],
	block: [u8; 64],
	block_len: usize,
	total_bits: u64,
}

impl Default for Sha256 {
	fn default() -> Self {
		Self::new()
	}
}

impl Sha256 {
	pub const DIGEST_LEN: usize = 32;
	pub const BLOCK_LEN: usize = 64;

	pub const fn new() -> Self {
		Self {
			state: SHA256_H0,
			block: [0u8; 64],
			block_len: 0,
			total_bits: 0,
		}
	}

	pub fn digest(data: &[u8]) -> [u8; 32] {
		let mut h = Self::new();
		h.update(data);
		h.finalize()
	}

	pub fn update(&mut self, mut data: &[u8]) {
		self.total_bits = self.total_bits.wrapping_add((data.len() as u64) * 8);

		if self.block_len > 0 {
			let take = (64 - self.block_len).min(data.len());
			self.block[self.block_len..self.block_len + take].copy_from_slice(&data[..take]);
			self.block_len += take;
			data = &data[take..];
			if self.block_len == 64 {
				let blk = self.block;
				self.compress(&blk);
				self.block_len = 0;
			}
		}

		while data.len() >= 64 {
			let mut blk = [0u8; 64];
			blk.copy_from_slice(&data[..64]);
			self.compress(&blk);
			data = &data[64..];
		}

		if !data.is_empty() {
			self.block[..data.len()].copy_from_slice(data);
			self.block_len = data.len();
		}
	}

	pub fn finalize(mut self) -> [u8; 32] {
		self.block[self.block_len] = 0x80;
		self.block_len += 1;

		if self.block_len > 56 {
			self.block[self.block_len..64].fill(0);
			let blk = self.block;
			self.compress(&blk);
			self.block.fill(0);
		} else {
			self.block[self.block_len..56].fill(0);
		}

		self.block[56..64].copy_from_slice(&self.total_bits.to_be_bytes());
		let blk = self.block;
		self.compress(&blk);

		let mut out = [0u8; 32];
		for (i, word) in self.state.iter().enumerate() {
			out[i * 4..(i + 1) * 4].copy_from_slice(&word.to_be_bytes());
		}
		out
	}

	fn compress(&mut self, block: &[u8; 64]) {
		let mut w = [0u32; 64];
		for i in 0..16 {
			w[i] = u32::from_be_bytes([
				block[i * 4],
				block[i * 4 + 1],
				block[i * 4 + 2],
				block[i * 4 + 3],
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

		let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = self.state;

		for i in 0..64 {
			let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
			let ch = (e & f) ^ ((!e) & g);
			let temp1 = h
				.wrapping_add(s1)
				.wrapping_add(ch)
				.wrapping_add(SHA256_K[i])
				.wrapping_add(w[i]);
			let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
			let maj = (a & b) ^ (a & c) ^ (b & c);
			let temp2 = s0.wrapping_add(maj);

			h = g;
			g = f;
			f = e;
			e = d.wrapping_add(temp1);
			d = c;
			c = b;
			b = a;
			a = temp1.wrapping_add(temp2);
		}

		self.state[0] = self.state[0].wrapping_add(a);
		self.state[1] = self.state[1].wrapping_add(b);
		self.state[2] = self.state[2].wrapping_add(c);
		self.state[3] = self.state[3].wrapping_add(d);
		self.state[4] = self.state[4].wrapping_add(e);
		self.state[5] = self.state[5].wrapping_add(f);
		self.state[6] = self.state[6].wrapping_add(g);
		self.state[7] = self.state[7].wrapping_add(h);
	}
}

// ============================================================================
// cng.sys: HMAC-SHA256 (RFC 2104 / RFC 4231)
// ============================================================================

/// Streaming HMAC-SHA256 message authentication code.
#[derive(Debug, Clone)]
pub struct HmacSha256 {
	inner: Sha256,
	outer_key_pad: [u8; 64],
}

impl HmacSha256 {
	pub fn new(key: &[u8]) -> Self {
		let mut key_block = [0u8; 64];
		if key.len() > 64 {
			let hashed = Sha256::digest(key);
			key_block[..32].copy_from_slice(&hashed);
		} else {
			key_block[..key.len()].copy_from_slice(key);
		}

		let mut inner_pad = [0x36u8; 64];
		let mut outer_pad = [0x5Cu8; 64];
		for i in 0..64 {
			inner_pad[i] ^= key_block[i];
			outer_pad[i] ^= key_block[i];
		}

		let mut inner = Sha256::new();
		inner.update(&inner_pad);
		Self {
			inner,
			outer_key_pad: outer_pad,
		}
	}

	pub fn update(&mut self, data: &[u8]) {
		self.inner.update(data);
	}

	pub fn finalize(self) -> [u8; 32] {
		let inner_hash = self.inner.finalize();
		let mut outer = Sha256::new();
		outer.update(&self.outer_key_pad);
		outer.update(&inner_hash);
		outer.finalize()
	}

	pub fn mac(key: &[u8], data: &[u8]) -> [u8; 32] {
		let mut h = Self::new(key);
		h.update(data);
		h.finalize()
	}

	/// Constant-time MAC verification.
	pub fn verify(key: &[u8], data: &[u8], expected: &[u8; 32]) -> bool {
		let actual = Self::mac(key, data);
		let mut diff = 0u8;
		for i in 0..32 {
			diff |= actual[i] ^ expected[i];
		}
		diff == 0
	}
}

// ============================================================================
// cng.sys: RFC 8439 ChaCha20 Kernel CSPRNG
// ============================================================================

const CHACHA20_CONSTANTS: [u32; 4] = [0x6170_7865, 0x3320_646e, 0x7962_2d32, 0x6b20_6574];

#[inline]
fn quarter_round(s: &mut [u32; 16], a: usize, b: usize, c: usize, d: usize) {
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

/// Computes one 64-byte RFC 8439 ChaCha20 block.
pub fn chacha20_block(key: &[u8; 32], counter: u32, nonce: &[u8; 12]) -> [u8; 64] {
	let mut initial = [0u32; 16];
	initial[0..4].copy_from_slice(&CHACHA20_CONSTANTS);
	for i in 0..8 {
		initial[4 + i] = u32::from_le_bytes([
			key[i * 4],
			key[i * 4 + 1],
			key[i * 4 + 2],
			key[i * 4 + 3],
		]);
	}
	initial[12] = counter;
	for i in 0..3 {
		initial[13 + i] = u32::from_le_bytes([
			nonce[i * 4],
			nonce[i * 4 + 1],
			nonce[i * 4 + 2],
			nonce[i * 4 + 3],
		]);
	}

	let mut working = initial;
	for _ in 0..10 {
		// Column rounds
		quarter_round(&mut working, 0, 4, 8, 12);
		quarter_round(&mut working, 1, 5, 9, 13);
		quarter_round(&mut working, 2, 6, 10, 14);
		quarter_round(&mut working, 3, 7, 11, 15);
		// Diagonal rounds
		quarter_round(&mut working, 0, 5, 10, 15);
		quarter_round(&mut working, 1, 6, 11, 12);
		quarter_round(&mut working, 2, 7, 8, 13);
		quarter_round(&mut working, 3, 4, 9, 14);
	}

	let mut out = [0u8; 64];
	for i in 0..16 {
		let word = working[i].wrapping_add(initial[i]);
		out[i * 4..(i + 1) * 4].copy_from_slice(&word.to_le_bytes());
	}
	out
}

/// ChaCha20-based kernel CSPRNG with fast key erasure on every call.
#[derive(Debug, Clone)]
pub struct ChaCha20Csprng {
	key: [u8; 32],
	nonce: [u8; 12],
	counter: u32,
	bytes_generated: u64,
}

impl ChaCha20Csprng {
	pub fn from_seed(seed: [u8; 32], nonce: [u8; 12]) -> Self {
		Self {
			key: seed,
			nonce,
			counter: 1,
			bytes_generated: 0,
		}
	}

	/// Mixes fresh entropy into the internal key using SHA-256.
	pub fn reseed(&mut self, entropy: &[u8]) {
		let mut h = Sha256::new();
		h.update(&self.key);
		h.update(&self.nonce);
		h.update(entropy);
		self.key = h.finalize();
		self.counter = self.counter.wrapping_add(1);
	}

	/// Fills `dest` with cryptographically strong pseudorandom bytes and ratchets
	/// the internal key forward for backtracking resistance.
	pub fn fill_bytes(&mut self, dest: &mut [u8]) {
		let mut offset = 0usize;
		while offset < dest.len() {
			let block = chacha20_block(&self.key, self.counter, &self.nonce);
			self.counter = self.counter.wrapping_add(1);
			let take = (dest.len() - offset).min(64);
			dest[offset..offset + take].copy_from_slice(&block[..take]);
			offset += take;
		}
		self.bytes_generated += dest.len() as u64;

		// Fast key erasure: replace key with next block's first 32 bytes.
		let ratchet = chacha20_block(&self.key, self.counter, &self.nonce);
		self.key.copy_from_slice(&ratchet[..32]);
		self.counter = self.counter.wrapping_add(1);
	}

	pub fn bytes_generated(&self) -> u64 {
		self.bytes_generated
	}
}

// ============================================================================
// cng.sys: Kernel Cryptography Next Generation Provider
// ============================================================================

/// NT kernel IRQL levels relevant to `cng.sys` (`BCryptGenRandom` runs up to `DISPATCH_LEVEL`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
#[repr(u8)]
pub enum KernelIrql {
	PassiveLevel = 0,
	ApcLevel = 1,
	DispatchLevel = 2,
	Dirql = 3,
}

/// Algorithm identifiers supported by `CngKernelProvider`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CngAlgorithm {
	Sha256,
	HmacSha256,
	ChaCha20Rng,
	SymmetricRaw,
}

/// Stored key object inside the CNG kernel handle table.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CngKeyObject {
	pub handle: u64,
	pub algorithm: CngAlgorithm,
	pub key_material: Vec<u8>,
	pub exportable: bool,
}

/// `cng.sys` kernel cryptographic provider and key-object handle table.
pub struct CngKernelProvider {
	next_handle: u64,
	alg_handles: BTreeMap<u64, CngAlgorithm>,
	key_handles: BTreeMap<u64, CngKeyObject>,
	csprng: ChaCha20Csprng,
}

impl Default for CngKernelProvider {
	fn default() -> Self {
		Self::new([0x42u8; 32], [0x24u8; 12])
	}
}

impl CngKernelProvider {
	pub fn new(rng_seed: [u8; 32], rng_nonce: [u8; 12]) -> Self {
		Self {
			next_handle: 1,
			alg_handles: BTreeMap::new(),
			key_handles: BTreeMap::new(),
			csprng: ChaCha20Csprng::from_seed(rng_seed, rng_nonce),
		}
	}

	fn alloc_handle(&mut self) -> u64 {
		let h = self.next_handle;
		self.next_handle += 1;
		h
	}

	/// `BCryptOpenAlgorithmProvider`.
	pub fn open_algorithm_provider(&mut self, algorithm: CngAlgorithm) -> u64 {
		let h = self.alloc_handle();
		self.alg_handles.insert(h, algorithm);
		h
	}

	/// `BCryptCloseAlgorithmProvider`.
	pub fn close_algorithm_provider(&mut self, alg_handle: u64) -> NetResult<()> {
		self.alg_handles
			.remove(&alg_handle)
			.map(|_| ())
			.ok_or(NetDriverError::InvalidHandle)
	}

	/// `BCryptGenerateSymmetricKey`: creates a key object in the kernel handle table.
	pub fn generate_symmetric_key(
		&mut self,
		alg_handle: u64,
		secret: &[u8],
		exportable: bool,
	) -> NetResult<u64> {
		let alg = *self
			.alg_handles
			.get(&alg_handle)
			.ok_or(NetDriverError::InvalidHandle)?;
		if secret.is_empty() {
			return Err(NetDriverError::InvalidParameter);
		}
		let key_handle = self.alloc_handle();
		self.key_handles.insert(
			key_handle,
			CngKeyObject {
				handle: key_handle,
				algorithm: alg,
				key_material: secret.to_vec(),
				exportable,
			},
		);
		Ok(key_handle)
	}

	/// `BCryptDestroyKey`: zeroes key bytes and removes the handle.
	pub fn destroy_key(&mut self, key_handle: u64) -> NetResult<()> {
		let mut obj = self
			.key_handles
			.remove(&key_handle)
			.ok_or(NetDriverError::InvalidHandle)?;
		obj.key_material.fill(0);
		Ok(())
	}

	/// `BCryptExportKey`: exports raw key bytes if the key was created exportable.
	pub fn export_key(&self, key_handle: u64) -> NetResult<Vec<u8>> {
		let obj = self
			.key_handles
			.get(&key_handle)
			.ok_or(NetDriverError::InvalidHandle)?;
		if !obj.exportable {
			return Err(NetDriverError::AccessDenied);
		}
		Ok(obj.key_material.clone())
	}

	pub fn active_key_count(&self) -> usize {
		self.key_handles.len()
	}

	/// Computes SHA-256 or HMAC-SHA256 using an opened algorithm handle and optional key handle.
	pub fn hash_data(
		&self,
		alg_handle: u64,
		key_handle: Option<u64>,
		data: &[u8],
	) -> NetResult<[u8; 32]> {
		let alg = *self
			.alg_handles
			.get(&alg_handle)
			.ok_or(NetDriverError::InvalidHandle)?;
		match alg {
			CngAlgorithm::Sha256 => Ok(Sha256::digest(data)),
			CngAlgorithm::HmacSha256 => {
				let kh = key_handle.ok_or(NetDriverError::InvalidParameter)?;
				let key_obj = self
					.key_handles
					.get(&kh)
					.ok_or(NetDriverError::InvalidHandle)?;
				Ok(HmacSha256::mac(&key_obj.key_material, data))
			}
			_ => Err(NetDriverError::Unsupported),
		}
	}

	/// `BCryptGenRandom`: non-paged ChaCha20 CSPRNG safe at `PASSIVE_LEVEL`, `APC_LEVEL`,
	/// and `DISPATCH_LEVEL`.
	pub fn bcrypt_gen_random(&mut self, buf: &mut [u8], irql: KernelIrql) -> NetResult<()> {
		if irql > KernelIrql::DispatchLevel {
			return Err(NetDriverError::InvalidState);
		}
		self.csprng.fill_bytes(buf);
		Ok(())
	}

	pub fn reseed_rng(&mut self, entropy: &[u8]) {
		self.csprng.reseed(entropy);
	}
}

// ============================================================================
// tdx.sys: Legacy TDI Transport Driver (\Device\Tcp, \Device\Udp)
// ============================================================================

pub const TDX_TCP_DEVICE: &str = "\\Device\\Tcp";
pub const TDX_UDP_DEVICE: &str = "\\Device\\Udp";

/// TDI transport kind.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum TdiTransport {
	Tcp,
	Udp,
}

impl TdiTransport {
	pub fn from_device_name(device: &str) -> NetResult<Self> {
		if device.eq_ignore_ascii_case(TDX_TCP_DEVICE) {
			Ok(Self::Tcp)
		} else if device.eq_ignore_ascii_case(TDX_UDP_DEVICE) {
			Ok(Self::Udp)
		} else {
			Err(NetDriverError::InvalidName)
		}
	}
}

/// TDI connection endpoint state machine.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TdiConnState {
	Unassociated,
	Associated,
	Listening,
	Connecting,
	Connected,
	Disconnecting,
	Closed,
}

/// Registered TDI event callback flags on a transport address object.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct TdiEventHandlers {
	pub on_connect: bool,
	pub on_disconnect: bool,
	pub on_receive: bool,
	pub on_receive_datagram: bool,
}

/// Inbound or outbound UDP datagram queued on a TDI transport address.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TdiDatagram {
	pub src_ip: [u8; 4],
	pub src_port: u16,
	pub dst_ip: [u8; 4],
	pub dst_port: u16,
	pub payload: Vec<u8>,
}

/// TDI transport address object (`TDI_TRANSPORT_ADDRESS_FILE`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TdiAddressObject {
	pub id: u64,
	pub transport: TdiTransport,
	pub local_ip: [u8; 4],
	pub local_port: u16,
	pub events: TdiEventHandlers,
	pub associated_connections: Vec<u64>,
	pub rx_datagrams: VecDeque<TdiDatagram>,
	pub tx_datagrams: VecDeque<TdiDatagram>,
}

/// TDI connection endpoint object (`TDI_CONNECTION_FILE`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TdiConnectionObject {
	pub id: u64,
	pub transport: TdiTransport,
	pub context: u64,
	pub address_id: Option<u64>,
	pub state: TdiConnState,
	pub remote_ip: Option<[u8; 4]>,
	pub remote_port: Option<u16>,
	pub tx_buf: VecDeque<u8>,
	pub rx_buf: VecDeque<u8>,
}

/// Legacy TDI transport driver (`tdx.sys`).
pub struct TdxDriver {
	next_id: u64,
	next_ephemeral_port: u16,
	addresses: BTreeMap<u64, TdiAddressObject>,
	connections: BTreeMap<u64, TdiConnectionObject>,
}

impl Default for TdxDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl TdxDriver {
	pub fn new() -> Self {
		Self {
			next_id: 1,
			next_ephemeral_port: 49152,
			addresses: BTreeMap::new(),
			connections: BTreeMap::new(),
		}
	}

	fn alloc_id(&mut self) -> u64 {
		let id = self.next_id;
		self.next_id += 1;
		id
	}

	fn port_in_use(&self, transport: TdiTransport, ip: [u8; 4], port: u16) -> bool {
		self.addresses.values().any(|a| {
			a.transport == transport
				&& a.local_port == port
				&& (a.local_ip == ip || a.local_ip == [0, 0, 0, 0] || ip == [0, 0, 0, 0])
		})
	}

	fn alloc_ephemeral_port(&mut self, transport: TdiTransport, ip: [u8; 4]) -> NetResult<u16> {
		for _ in 0..16384 {
			let port = self.next_ephemeral_port;
			self.next_ephemeral_port = if port == 65535 { 49152 } else { port + 1 };
			if !self.port_in_use(transport, ip, port) {
				return Ok(port);
			}
		}
		Err(NetDriverError::AddressInUse)
	}

	/// Opens a TDI transport address on `\Device\Tcp` or `\Device\Udp`.
	pub fn open_address(
		&mut self,
		device: &str,
		local_ip: [u8; 4],
		local_port: u16,
	) -> NetResult<u64> {
		let transport = TdiTransport::from_device_name(device)?;
		let port = if local_port == 0 {
			self.alloc_ephemeral_port(transport, local_ip)?
		} else {
			if self.port_in_use(transport, local_ip, local_port) {
				return Err(NetDriverError::AddressInUse);
			}
			local_port
		};

		let id = self.alloc_id();
		self.addresses.insert(
			id,
			TdiAddressObject {
				id,
				transport,
				local_ip,
				local_port: port,
				events: TdiEventHandlers::default(),
				associated_connections: Vec::new(),
				rx_datagrams: VecDeque::new(),
				tx_datagrams: VecDeque::new(),
			},
		);
		Ok(id)
	}

	pub fn get_address(&self, addr_id: u64) -> Option<&TdiAddressObject> {
		self.addresses.get(&addr_id)
	}

	pub fn set_event_handlers(&mut self, addr_id: u64, events: TdiEventHandlers) -> NetResult<()> {
		let addr = self
			.addresses
			.get_mut(&addr_id)
			.ok_or(NetDriverError::InvalidHandle)?;
		addr.events = events;
		Ok(())
	}

	pub fn close_address(&mut self, addr_id: u64) -> NetResult<()> {
		let addr = self
			.addresses
			.get(&addr_id)
			.ok_or(NetDriverError::InvalidHandle)?;
		if !addr.associated_connections.is_empty() {
			return Err(NetDriverError::InvalidState);
		}
		self.addresses.remove(&addr_id);
		Ok(())
	}

	/// Opens a TDI connection endpoint on `\Device\Tcp`.
	pub fn open_connection(&mut self, device: &str, context: u64) -> NetResult<u64> {
		let transport = TdiTransport::from_device_name(device)?;
		if transport != TdiTransport::Tcp {
			return Err(NetDriverError::Unsupported);
		}
		let id = self.alloc_id();
		self.connections.insert(
			id,
			TdiConnectionObject {
				id,
				transport,
				context,
				address_id: None,
				state: TdiConnState::Unassociated,
				remote_ip: None,
				remote_port: None,
				tx_buf: VecDeque::new(),
				rx_buf: VecDeque::new(),
			},
		);
		Ok(id)
	}

	pub fn get_connection(&self, conn_id: u64) -> Option<&TdiConnectionObject> {
		self.connections.get(&conn_id)
	}

	/// `TDI_ASSOCIATE_ADDRESS`: binds a connection endpoint to a transport address.
	pub fn associate_address(&mut self, conn_id: u64, addr_id: u64) -> NetResult<()> {
		let conn_transport = {
			let conn = self
				.connections
				.get(&conn_id)
				.ok_or(NetDriverError::InvalidHandle)?;
			if conn.state != TdiConnState::Unassociated {
				return Err(NetDriverError::InvalidState);
			}
			conn.transport
		};
		let addr = self
			.addresses
			.get_mut(&addr_id)
			.ok_or(NetDriverError::InvalidHandle)?;
		if addr.transport != conn_transport {
			return Err(NetDriverError::InvalidParameter);
		}
		addr.associated_connections.push(conn_id);

		let conn = self.connections.get_mut(&conn_id).unwrap();
		conn.address_id = Some(addr_id);
		conn.state = TdiConnState::Associated;
		Ok(())
	}

	/// `TDI_DISASSOCIATE_ADDRESS`.
	pub fn disassociate_address(&mut self, conn_id: u64) -> NetResult<()> {
		let addr_id = {
			let conn = self
				.connections
				.get(&conn_id)
				.ok_or(NetDriverError::InvalidHandle)?;
			if !matches!(conn.state, TdiConnState::Associated | TdiConnState::Closed) {
				return Err(NetDriverError::InvalidState);
			}
			conn.address_id.ok_or(NetDriverError::InvalidState)?
		};
		if let Some(addr) = self.addresses.get_mut(&addr_id) {
			addr.associated_connections.retain(|&c| c != conn_id);
		}
		let conn = self.connections.get_mut(&conn_id).unwrap();
		conn.address_id = None;
		conn.state = TdiConnState::Unassociated;
		Ok(())
	}

	/// `TDI_LISTEN`: puts an associated TCP endpoint into listening state.
	pub fn listen(&mut self, conn_id: u64) -> NetResult<()> {
		let conn = self
			.connections
			.get_mut(&conn_id)
			.ok_or(NetDriverError::InvalidHandle)?;
		if conn.state != TdiConnState::Associated {
			return Err(NetDriverError::InvalidState);
		}
		conn.state = TdiConnState::Listening;
		Ok(())
	}

	/// `TDI_CONNECT`: transitions an associated endpoint to `Connecting` -> `Connected`.
	pub fn connect(
		&mut self,
		conn_id: u64,
		remote_ip: [u8; 4],
		remote_port: u16,
	) -> NetResult<()> {
		if remote_port == 0 {
			return Err(NetDriverError::InvalidParameter);
		}
		let conn = self
			.connections
			.get_mut(&conn_id)
			.ok_or(NetDriverError::InvalidHandle)?;
		if conn.state != TdiConnState::Associated {
			return Err(NetDriverError::InvalidState);
		}
		conn.state = TdiConnState::Connecting;
		conn.remote_ip = Some(remote_ip);
		conn.remote_port = Some(remote_port);
		conn.state = TdiConnState::Connected;
		Ok(())
	}

	/// `TDI_ACCEPT`: accepts an inbound connection on a listening endpoint.
	pub fn accept(
		&mut self,
		listen_conn_id: u64,
		remote_ip: [u8; 4],
		remote_port: u16,
	) -> NetResult<()> {
		let conn = self
			.connections
			.get_mut(&listen_conn_id)
			.ok_or(NetDriverError::InvalidHandle)?;
		if conn.state != TdiConnState::Listening {
			return Err(NetDriverError::InvalidState);
		}
		conn.remote_ip = Some(remote_ip);
		conn.remote_port = Some(remote_port);
		conn.state = TdiConnState::Connected;
		Ok(())
	}

	/// `TDI_SEND`: queues outbound stream bytes on a connected endpoint.
	pub fn send(&mut self, conn_id: u64, data: &[u8]) -> NetResult<usize> {
		let conn = self
			.connections
			.get_mut(&conn_id)
			.ok_or(NetDriverError::InvalidHandle)?;
		if conn.state != TdiConnState::Connected {
			return Err(NetDriverError::Disconnected);
		}
		conn.tx_buf.extend(data.iter().copied());
		Ok(data.len())
	}

	/// Delivers inbound stream bytes from the lower transport into a connected endpoint.
	pub fn deliver_inbound_stream(&mut self, conn_id: u64, data: &[u8]) -> NetResult<usize> {
		let conn = self
			.connections
			.get_mut(&conn_id)
			.ok_or(NetDriverError::InvalidHandle)?;
		if conn.state != TdiConnState::Connected {
			return Err(NetDriverError::Disconnected);
		}
		conn.rx_buf.extend(data.iter().copied());
		Ok(data.len())
	}

	/// Moves pending `tx_buf` bytes from `src_conn_id` into `dst_conn_id`'s `rx_buf`.
	pub fn pump_loopback(&mut self, src_conn_id: u64, dst_conn_id: u64) -> NetResult<usize> {
		let drained: Vec<u8> = {
			let src = self
				.connections
				.get_mut(&src_conn_id)
				.ok_or(NetDriverError::InvalidHandle)?;
			if src.state != TdiConnState::Connected {
				return Err(NetDriverError::Disconnected);
			}
			src.tx_buf.drain(..).collect()
		};
		self.deliver_inbound_stream(dst_conn_id, &drained)
	}

	/// `TDI_RECEIVE`: reads up to `max_len` bytes from the endpoint's receive queue.
	pub fn receive(&mut self, conn_id: u64, max_len: usize) -> NetResult<Vec<u8>> {
		let conn = self
			.connections
			.get_mut(&conn_id)
			.ok_or(NetDriverError::InvalidHandle)?;
		if !matches!(
			conn.state,
			TdiConnState::Connected | TdiConnState::Disconnecting
		) {
			return Err(NetDriverError::Disconnected);
		}
		let count = max_len.min(conn.rx_buf.len());
		let mut out = vec![0u8; count];
		for slot in &mut out {
			*slot = conn.rx_buf.pop_front().unwrap();
		}
		Ok(out)
	}

	/// `TDI_DISCONNECT`: graceful (`abortive = false`) or abortive disconnect.
	pub fn disconnect(&mut self, conn_id: u64, abortive: bool) -> NetResult<()> {
		let conn = self
			.connections
			.get_mut(&conn_id)
			.ok_or(NetDriverError::InvalidHandle)?;
		if !matches!(
			conn.state,
			TdiConnState::Connected | TdiConnState::Disconnecting | TdiConnState::Listening
		) {
			return Err(NetDriverError::InvalidState);
		}
		if abortive {
			conn.tx_buf.clear();
			conn.rx_buf.clear();
			conn.state = TdiConnState::Closed;
		} else if conn.state == TdiConnState::Connected {
			conn.state = TdiConnState::Disconnecting;
		} else {
			conn.state = TdiConnState::Closed;
		}
		Ok(())
	}

	pub fn close_connection(&mut self, conn_id: u64) -> NetResult<()> {
		let conn = self
			.connections
			.remove(&conn_id)
			.ok_or(NetDriverError::InvalidHandle)?;
		if let Some(addr_id) = conn.address_id {
			if let Some(addr) = self.addresses.get_mut(&addr_id) {
				addr.associated_connections.retain(|&c| c != conn_id);
			}
		}
		Ok(())
	}

	/// `TDI_SEND_DATAGRAM` on a `\Device\Udp` address object.
	pub fn send_datagram(
		&mut self,
		addr_id: u64,
		dst_ip: [u8; 4],
		dst_port: u16,
		payload: &[u8],
	) -> NetResult<usize> {
		let addr = self
			.addresses
			.get_mut(&addr_id)
			.ok_or(NetDriverError::InvalidHandle)?;
		if addr.transport != TdiTransport::Udp {
			return Err(NetDriverError::Unsupported);
		}
		addr.tx_datagrams.push_back(TdiDatagram {
			src_ip: addr.local_ip,
			src_port: addr.local_port,
			dst_ip,
			dst_port,
			payload: payload.to_vec(),
		});
		Ok(payload.len())
	}

	/// Delivers an inbound UDP datagram to a `\Device\Udp` address object.
	pub fn deliver_datagram(
		&mut self,
		addr_id: u64,
		src_ip: [u8; 4],
		src_port: u16,
		payload: &[u8],
	) -> NetResult<()> {
		let addr = self
			.addresses
			.get_mut(&addr_id)
			.ok_or(NetDriverError::InvalidHandle)?;
		if addr.transport != TdiTransport::Udp {
			return Err(NetDriverError::Unsupported);
		}
		addr.rx_datagrams.push_back(TdiDatagram {
			src_ip,
			src_port,
			dst_ip: addr.local_ip,
			dst_port: addr.local_port,
			payload: payload.to_vec(),
		});
		Ok(())
	}

	/// `TDI_RECEIVE_DATAGRAM`: pops the next queued UDP datagram.
	pub fn receive_datagram(&mut self, addr_id: u64) -> NetResult<Option<TdiDatagram>> {
		let addr = self
			.addresses
			.get_mut(&addr_id)
			.ok_or(NetDriverError::InvalidHandle)?;
		if addr.transport != TdiTransport::Udp {
			return Err(NetDriverError::Unsupported);
		}
		Ok(addr.rx_datagrams.pop_front())
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	fn to_hex(bytes: &[u8]) -> alloc::string::String {
		const HEX: &[u8; 16] = b"0123456789abcdef";
		let mut s = alloc::string::String::with_capacity(bytes.len() * 2);
		for &b in bytes {
			s.push(HEX[(b >> 4) as usize] as char);
			s.push(HEX[(b & 0xF) as usize] as char);
		}
		s
	}

	#[test]
	fn fips_180_4_sha256_vectors() {
		assert_eq!(
			to_hex(&Sha256::digest(b"")),
			"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
		);
		assert_eq!(
			to_hex(&Sha256::digest(b"abc")),
			"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
		);
		assert_eq!(
			to_hex(&Sha256::digest(
				b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"
			)),
			"248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
		);
	}

	#[test]
	fn rfc_4231_hmac_sha256_vectors() {
		// Test Case 1
		let key1 = [0x0bu8; 20];
		assert_eq!(
			to_hex(&HmacSha256::mac(&key1, b"Hi There")),
			"b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"
		);
		// Test Case 2
		assert_eq!(
			to_hex(&HmacSha256::mac(
				b"Jefe",
				b"what do ya want for nothing?"
			)),
			"5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
		);
		// Constant-time verify
		let tag = HmacSha256::mac(b"secret", b"payload");
		assert!(HmacSha256::verify(b"secret", b"payload", &tag));
		assert!(!HmacSha256::verify(b"secret", b"tampered", &tag));
	}

	#[test]
	fn rfc_8439_chacha20_block_and_cng_provider() {
		// RFC 8439 Section 2.3.2 test vector
		let mut key = [0u8; 32];
		for (i, b) in key.iter_mut().enumerate() {
			*b = i as u8;
		}
		let nonce = [0x00, 0x00, 0x00, 0x09, 0x00, 0x00, 0x00, 0x4a, 0x00, 0x00, 0x00, 0x00];
		let block = chacha20_block(&key, 1, &nonce);
		assert_eq!(
			to_hex(&block[0..16]),
			"10f1e7e4d13b5915500fdd1fa32071c4"
		);

		let mut cng = CngKernelProvider::new(key, nonce);
		let mut r1 = [0u8; 32];
		let mut r2 = [0u8; 32];
		cng.bcrypt_gen_random(&mut r1, KernelIrql::DispatchLevel)
			.unwrap();
		cng.bcrypt_gen_random(&mut r2, KernelIrql::DispatchLevel)
			.unwrap();
		assert_ne!(r1, r2);
		assert_eq!(
			cng.bcrypt_gen_random(&mut r1, KernelIrql::Dirql),
			Err(NetDriverError::InvalidState)
		);

		// Key-object handle table + HMAC
		let alg = cng.open_algorithm_provider(CngAlgorithm::HmacSha256);
		let kh = cng.generate_symmetric_key(alg, b"Jefe", true).unwrap();
		assert_eq!(cng.export_key(kh).unwrap(), b"Jefe");
		let mac = cng
			.hash_data(alg, Some(kh), b"what do ya want for nothing?")
			.unwrap();
		assert_eq!(
			to_hex(&mac),
			"5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
		);
		cng.destroy_key(kh).unwrap();
		assert_eq!(cng.active_key_count(), 0);
	}

	#[test]
	fn tdx_tcp_state_machine_and_udp_datagrams() {
		let mut tdx = TdxDriver::new();

		let srv_addr = tdx.open_address(TDX_TCP_DEVICE, [127, 0, 0, 1], 8080).unwrap();
		// Duplicate bind rejected.
		assert_eq!(
			tdx.open_address(TDX_TCP_DEVICE, [127, 0, 0, 1], 8080),
			Err(NetDriverError::AddressInUse)
		);
		let cli_addr = tdx.open_address(TDX_TCP_DEVICE, [127, 0, 0, 1], 0).unwrap();
		assert!(tdx.get_address(cli_addr).unwrap().local_port >= 49152);

		let srv_conn = tdx.open_connection(TDX_TCP_DEVICE, 1).unwrap();
		let cli_conn = tdx.open_connection(TDX_TCP_DEVICE, 2).unwrap();
		tdx.associate_address(srv_conn, srv_addr).unwrap();
		tdx.associate_address(cli_conn, cli_addr).unwrap();

		tdx.listen(srv_conn).unwrap();
		tdx.connect(cli_conn, [127, 0, 0, 1], 8080).unwrap();
		let cli_port = tdx.get_address(cli_addr).unwrap().local_port;
		tdx.accept(srv_conn, [127, 0, 0, 1], cli_port).unwrap();

		tdx.send(cli_conn, b"ping via tdx").unwrap();
		tdx.pump_loopback(cli_conn, srv_conn).unwrap();
		assert_eq!(tdx.receive(srv_conn, 64).unwrap(), b"ping via tdx");

		tdx.disconnect(cli_conn, false).unwrap();
		assert_eq!(
			tdx.get_connection(cli_conn).unwrap().state,
			TdiConnState::Disconnecting
		);
		tdx.disconnect(cli_conn, true).unwrap();
		assert_eq!(
			tdx.get_connection(cli_conn).unwrap().state,
			TdiConnState::Closed
		);

		// UDP datagram path
		let udp_addr = tdx.open_address(TDX_UDP_DEVICE, [0, 0, 0, 0], 5353).unwrap();
		tdx.send_datagram(udp_addr, [224, 0, 0, 251], 5353, b"mdns")
			.unwrap();
		tdx.deliver_datagram(udp_addr, [192, 168, 1, 5], 5353, b"reply")
			.unwrap();
		let dgram = tdx.receive_datagram(udp_addr).unwrap().unwrap();
		assert_eq!(dgram.payload, b"reply");
	}
}
