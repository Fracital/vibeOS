//! Kernel Security & Transaction Drivers (5 `#![no_std]` NT `.sys` drivers):
//! - `cng.sys` (`CngDriver`)
//! - `ksecdd.sys` (`KsecDdDriver`)
//! - `ksecpkg.sys` (`KsecPkgDriver`)
//! - `clfs.sys` (`ClfsDriver`)
//! - `tm.sys` (`TmDriver`)

use alloc::collections::BTreeMap;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use crate::nt::status::{
	STATUS_ACCESS_DENIED, STATUS_BUFFER_TOO_SMALL, STATUS_END_OF_FILE, STATUS_INVALID_HANDLE,
	STATUS_INVALID_PARAMETER, STATUS_NOT_FOUND, STATUS_NOT_SUPPORTED, STATUS_SUCCESS,
};

// ============================================================================
// 16. cng.sys (Kernel Cryptography Next Generation: SHA-256, AES-GCM, HMAC, RNG)
// ============================================================================

pub const BCRYPT_SHA256_ALGORITHM: &str = "SHA256";
pub const BCRYPT_AES_ALGORITHM: &str = "AES";
pub const BCRYPT_HMAC_SHA256_ALGORITHM: &str = "HMAC-SHA256";
pub const BCRYPT_RNG_ALGORITHM: &str = "RNG";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BcryptAlgKind {
	Sha256,
	AesGcm,
	HmacSha256,
	Rng,
}

#[derive(Debug, Clone)]
pub struct BcryptAlgProvider {
	pub handle: u32,
	pub name: String,
	pub kind: BcryptAlgKind,
}

#[derive(Debug, Clone)]
pub struct CngDriver {
	pub providers: BTreeMap<u32, BcryptAlgProvider>,
	rng_state: u64,
	next_handle: u32,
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
			providers: BTreeMap::new(),
			rng_state: 0x9E37_79B9_7F4A_7C15,
			next_handle: 1,
		}
	}

	/// Implements `BCryptOpenAlgorithmProvider`.
	pub fn bcrypt_open_algorithm_provider(&mut self, alg_id: &str) -> Result<u32, u32> {
		let kind = if alg_id.eq_ignore_ascii_case(BCRYPT_SHA256_ALGORITHM) {
			BcryptAlgKind::Sha256
		} else if alg_id.eq_ignore_ascii_case(BCRYPT_AES_ALGORITHM)
			|| alg_id.eq_ignore_ascii_case("AES-GCM")
		{
			BcryptAlgKind::AesGcm
		} else if alg_id.eq_ignore_ascii_case(BCRYPT_HMAC_SHA256_ALGORITHM) {
			BcryptAlgKind::HmacSha256
		} else if alg_id.eq_ignore_ascii_case(BCRYPT_RNG_ALGORITHM) {
			BcryptAlgKind::Rng
		} else {
			return Err(STATUS_NOT_SUPPORTED);
		};
		let handle = self.next_handle;
		self.next_handle += 1;
		self.providers.insert(
			handle,
			BcryptAlgProvider {
				handle,
				name: alg_id.to_string(),
				kind,
			},
		);
		Ok(handle)
	}

	pub fn bcrypt_close_algorithm_provider(&mut self, handle: u32) -> u32 {
		if self.providers.remove(&handle).is_some() {
			STATUS_SUCCESS
		} else {
			STATUS_INVALID_HANDLE
		}
	}

	pub fn bcrypt_hash_sha256(&self, alg_handle: u32, data: &[u8]) -> Result<[u8; 32], u32> {
		let prov = self.providers.get(&alg_handle).ok_or(STATUS_INVALID_HANDLE)?;
		if prov.kind != BcryptAlgKind::Sha256 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		Ok(sha256(data))
	}

	pub fn bcrypt_hmac_sha256(
		&self,
		alg_handle: u32,
		key: &[u8],
		data: &[u8],
	) -> Result<[u8; 32], u32> {
		let prov = self.providers.get(&alg_handle).ok_or(STATUS_INVALID_HANDLE)?;
		if prov.kind != BcryptAlgKind::HmacSha256 && prov.kind != BcryptAlgKind::Sha256 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		Ok(hmac_sha256(key, data))
	}

	pub fn bcrypt_aes128_gcm_encrypt(
		&self,
		alg_handle: u32,
		key: &[u8; 16],
		nonce: &[u8; 12],
		aad: &[u8],
		plaintext: &[u8],
	) -> Result<(Vec<u8>, [u8; 16]), u32> {
		let prov = self.providers.get(&alg_handle).ok_or(STATUS_INVALID_HANDLE)?;
		if prov.kind != BcryptAlgKind::AesGcm {
			return Err(STATUS_INVALID_PARAMETER);
		}
		Ok(aes128_gcm_encrypt(key, nonce, aad, plaintext))
	}

	pub fn bcrypt_aes128_gcm_decrypt(
		&self,
		alg_handle: u32,
		key: &[u8; 16],
		nonce: &[u8; 12],
		aad: &[u8],
		ciphertext: &[u8],
		tag: &[u8; 16],
	) -> Result<Vec<u8>, u32> {
		let prov = self.providers.get(&alg_handle).ok_or(STATUS_INVALID_HANDLE)?;
		if prov.kind != BcryptAlgKind::AesGcm {
			return Err(STATUS_INVALID_PARAMETER);
		}
		aes128_gcm_decrypt(key, nonce, aad, ciphertext, tag).ok_or(STATUS_ACCESS_DENIED)
	}

	/// Implements `BCryptGenRandom`.
	pub fn bcrypt_gen_random(&mut self, out: &mut [u8]) -> u32 {
		for chunk in out.chunks_mut(8) {
			let v = splitmix64_next(&mut self.rng_state).to_le_bytes();
			let n = chunk.len();
			chunk.copy_from_slice(&v[..n]);
		}
		STATUS_SUCCESS
	}
}

fn splitmix64_next(state: &mut u64) -> u64 {
	*state = state.wrapping_add(0x9E37_79B9_7F4A_7C15);
	let mut z = *state;
	z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
	z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
	z ^ (z >> 31)
}

/// FIPS 180-4 SHA-256.
pub fn sha256(data: &[u8]) -> [u8; 32] {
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
	let bit_len = (data.len() as u64) * 8;
	let mut msg = Vec::with_capacity(data.len() + 72);
	msg.extend_from_slice(data);
	msg.push(0x80);
	while (msg.len() % 64) != 56 {
		msg.push(0);
	}
	msg.extend_from_slice(&bit_len.to_be_bytes());

	for block in msg.chunks_exact(64) {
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

/// RFC 2104 HMAC-SHA256.
pub fn hmac_sha256(key: &[u8], data: &[u8]) -> [u8; 32] {
	let mut k_block = [0u8; 64];
	if key.len() > 64 {
		let h = sha256(key);
		k_block[..32].copy_from_slice(&h);
	} else {
		k_block[..key.len()].copy_from_slice(key);
	}
	let mut ipad = Vec::with_capacity(64 + data.len());
	let mut opad = Vec::with_capacity(64 + 32);
	for &b in &k_block {
		ipad.push(b ^ 0x36);
		opad.push(b ^ 0x5c);
	}
	ipad.extend_from_slice(data);
	let inner = sha256(&ipad);
	opad.extend_from_slice(&inner);
	sha256(&opad)
}

// AES-128 S-Box and block encryption for AES-128-GCM.
const AES_SBOX: [u8; 256] = [
	0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
	0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
	0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
	0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
	0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
	0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
	0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
	0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
	0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
	0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
	0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
	0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
	0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
	0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
	0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
	0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,
];

fn aes128_expand_key(key: &[u8; 16]) -> [[u8; 16]; 11] {
	const RCON: [u8; 10] = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36];
	let mut rk = [[0u8; 16]; 11];
	rk[0] = *key;
	for r in 1..=10 {
		let prev = rk[r - 1];
		let mut t = [
			AES_SBOX[prev[13] as usize] ^ RCON[r - 1],
			AES_SBOX[prev[14] as usize],
			AES_SBOX[prev[15] as usize],
			AES_SBOX[prev[12] as usize],
		];
		for i in 0..4 {
			rk[r][i] = prev[i] ^ t[i];
		}
		for i in 4..16 {
			rk[r][i] = prev[i] ^ rk[r][i - 4];
		}
		let _ = &mut t;
	}
	rk
}

fn xtime(a: u8) -> u8 {
	let hi = a & 0x80;
	let r = a << 1;
	if hi != 0 { r ^ 0x1b } else { r }
}

fn aes128_encrypt_block(rk: &[[u8; 16]; 11], input: &[u8; 16]) -> [u8; 16] {
	let mut s = *input;
	for i in 0..16 {
		s[i] ^= rk[0][i];
	}
	for r in 1..=10 {
		for b in &mut s {
			*b = AES_SBOX[*b as usize];
		}
		// ShiftRows
		s = [
			s[0], s[5], s[10], s[15], s[4], s[9], s[14], s[3], s[8], s[13], s[2], s[7], s[12],
			s[1], s[6], s[11],
		];
		if r < 10 {
			for c in 0..4 {
				let i = c * 4;
				let (a0, a1, a2, a3) = (s[i], s[i + 1], s[i + 2], s[i + 3]);
				let t = a0 ^ a1 ^ a2 ^ a3;
				s[i] ^= t ^ xtime(a0 ^ a1);
				s[i + 1] ^= t ^ xtime(a1 ^ a2);
				s[i + 2] ^= t ^ xtime(a2 ^ a3);
				s[i + 3] ^= t ^ xtime(a3 ^ a0);
			}
		}
		for i in 0..16 {
			s[i] ^= rk[r][i];
		}
	}
	s
}

fn gf128_mul(x: u128, y: u128) -> u128 {
	let mut z = 0u128;
	let mut v = y;
	for i in 0..128 {
		if (x & (1u128 << (127 - i))) != 0 {
			z ^= v;
		}
		let lsb = v & 1;
		v >>= 1;
		if lsb != 0 {
			v ^= 0xE100_0000_0000_0000_0000_0000_0000_0000u128;
		}
	}
	z
}

fn ghash(h: u128, aad: &[u8], ct: &[u8]) -> [u8; 16] {
	let mut y = 0u128;
	for chunk in aad.chunks(16) {
		let mut blk = [0u8; 16];
		blk[..chunk.len()].copy_from_slice(chunk);
		y = gf128_mul(y ^ u128::from_be_bytes(blk), h);
	}
	for chunk in ct.chunks(16) {
		let mut blk = [0u8; 16];
		blk[..chunk.len()].copy_from_slice(chunk);
		y = gf128_mul(y ^ u128::from_be_bytes(blk), h);
	}
	let mut len_blk = [0u8; 16];
	len_blk[..8].copy_from_slice(&((aad.len() as u64) * 8).to_be_bytes());
	len_blk[8..].copy_from_slice(&((ct.len() as u64) * 8).to_be_bytes());
	y = gf128_mul(y ^ u128::from_be_bytes(len_blk), h);
	y.to_be_bytes()
}

pub fn aes128_gcm_encrypt(
	key: &[u8; 16],
	nonce: &[u8; 12],
	aad: &[u8],
	plaintext: &[u8],
) -> (Vec<u8>, [u8; 16]) {
	let rk = aes128_expand_key(key);
	let h = u128::from_be_bytes(aes128_encrypt_block(&rk, &[0u8; 16]));
	let mut j0 = [0u8; 16];
	j0[..12].copy_from_slice(nonce);
	j0[15] = 1;
	let s0 = aes128_encrypt_block(&rk, &j0);

	let mut ct = Vec::with_capacity(plaintext.len());
	let mut ctr = 2u32;
	for chunk in plaintext.chunks(16) {
		let mut cb = j0;
		cb[12..16].copy_from_slice(&ctr.to_be_bytes());
		ctr = ctr.wrapping_add(1);
		let ks = aes128_encrypt_block(&rk, &cb);
		for (i, &b) in chunk.iter().enumerate() {
			ct.push(b ^ ks[i]);
		}
	}
	let mut tag = ghash(h, aad, &ct);
	for i in 0..16 {
		tag[i] ^= s0[i];
	}
	(ct, tag)
}

pub fn aes128_gcm_decrypt(
	key: &[u8; 16],
	nonce: &[u8; 12],
	aad: &[u8],
	ciphertext: &[u8],
	tag: &[u8; 16],
) -> Option<Vec<u8>> {
	let rk = aes128_expand_key(key);
	let h = u128::from_be_bytes(aes128_encrypt_block(&rk, &[0u8; 16]));
	let mut j0 = [0u8; 16];
	j0[..12].copy_from_slice(nonce);
	j0[15] = 1;
	let s0 = aes128_encrypt_block(&rk, &j0);

	let mut expected = ghash(h, aad, ciphertext);
	for i in 0..16 {
		expected[i] ^= s0[i];
	}
	let mut diff = 0u8;
	for i in 0..16 {
		diff |= expected[i] ^ tag[i];
	}
	if diff != 0 {
		return None;
	}
	let mut pt = Vec::with_capacity(ciphertext.len());
	let mut ctr = 2u32;
	for chunk in ciphertext.chunks(16) {
		let mut cb = j0;
		cb[12..16].copy_from_slice(&ctr.to_be_bytes());
		ctr = ctr.wrapping_add(1);
		let ks = aes128_encrypt_block(&rk, &cb);
		for (i, &b) in chunk.iter().enumerate() {
			pt.push(b ^ ks[i]);
		}
	}
	Some(pt)
}

// ============================================================================
// 17. ksecdd.sys (Kernel SSPI: \Device\KsecDD, SecLookupAccountSid, Entropy)
// ============================================================================

pub const IOCTL_KSEC_CONNECT_LSA: u32 = 0x0039_0008;
pub const IOCTL_KSEC_RANDOM_FILL_BUFFER: u32 = 0x0039_000E;
pub const IOCTL_KSEC_ENCRYPT_MEMORY: u32 = 0x0039_0014;
pub const IOCTL_KSEC_DECRYPT_MEMORY: u32 = 0x0039_0018;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SecurityInterfaceTable {
	pub version: u32,
	pub package_count: u32,
	pub lsa_connected: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SidAccountEntry {
	pub sid: String,
	pub account_name: String,
	pub domain_name: String,
}

#[derive(Debug, Clone)]
pub struct KsecDdDriver {
	pub sid_table: BTreeMap<String, SidAccountEntry>,
	pub lsa_connected: bool,
	entropy_pool: [u8; 32],
	entropy_counter: u64,
	mem_key: [u8; 16],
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
		let mut sid_table = BTreeMap::new();
		for (sid, acct, dom) in [
			("S-1-5-18", "SYSTEM", "NT AUTHORITY"),
			("S-1-5-19", "LOCAL SERVICE", "NT AUTHORITY"),
			("S-1-5-20", "NETWORK SERVICE", "NT AUTHORITY"),
			("S-1-5-32-544", "Administrators", "BUILTIN"),
		] {
			sid_table.insert(
				sid.to_string(),
				SidAccountEntry {
					sid: sid.to_string(),
					account_name: acct.to_string(),
					domain_name: dom.to_string(),
				},
			);
		}
		Self {
			sid_table,
			lsa_connected: false,
			entropy_pool: sha256(b"vibeOS-ksecdd-seed-2026"),
			entropy_counter: 1,
			mem_key: [0xA5; 16],
		}
	}

	/// Implements `SecLookupAccountSid`.
	pub fn sec_lookup_account_sid(&self, sid: &str) -> Result<&SidAccountEntry, u32> {
		self.sid_table.get(sid).ok_or(STATUS_NOT_FOUND)
	}

	/// Implements `InitSecurityInterfaceW`.
	pub fn init_security_interface_w(&self, package_count: u32) -> SecurityInterfaceTable {
		SecurityInterfaceTable {
			version: 1,
			package_count,
			lsa_connected: self.lsa_connected,
		}
	}

	pub fn mix_entropy(&mut self, input: &[u8]) {
		let mut buf = Vec::with_capacity(32 + input.len() + 8);
		buf.extend_from_slice(&self.entropy_pool);
		buf.extend_from_slice(input);
		buf.extend_from_slice(&self.entropy_counter.to_le_bytes());
		self.entropy_counter += 1;
		self.entropy_pool = sha256(&buf);
	}

	pub fn extract_random(&mut self, len: usize) -> Vec<u8> {
		let mut out = Vec::with_capacity(len);
		while out.len() < len {
			self.mix_entropy(&self.entropy_counter.to_le_bytes());
			let take = (len - out.len()).min(32);
			out.extend_from_slice(&self.entropy_pool[..take]);
		}
		out
	}

	pub fn dispatch_ioctl(&mut self, ioctl: u32, input: &[u8]) -> Result<Vec<u8>, u32> {
		match ioctl {
			IOCTL_KSEC_CONNECT_LSA => {
				self.lsa_connected = true;
				Ok(1u32.to_le_bytes().to_vec())
			}
			IOCTL_KSEC_RANDOM_FILL_BUFFER => {
				let len = if input.len() >= 4 {
					u32::from_le_bytes([input[0], input[1], input[2], input[3]]) as usize
				} else {
					32
				};
				Ok(self.extract_random(len.min(4096)))
			}
			IOCTL_KSEC_ENCRYPT_MEMORY | IOCTL_KSEC_DECRYPT_MEMORY => {
				if input.is_empty() {
					return Err(STATUS_BUFFER_TOO_SMALL);
				}
				let mut out = input.to_vec();
				for (i, b) in out.iter_mut().enumerate() {
					*b ^= self.mem_key[i % self.mem_key.len()];
				}
				Ok(out)
			}
			_ => Err(STATUS_NOT_SUPPORTED),
		}
	}
}

// ============================================================================
// 18. ksecpkg.sys (Kernel Security Packages: NTLM, Kerberos, Negotiate, Schannel)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum SecurityPackageKind {
	Ntlm,
	Kerberos,
	Negotiate,
	Schannel,
}

#[derive(Debug, Clone)]
pub struct SecurityPackageInfo {
	pub kind: SecurityPackageKind,
	pub name: &'static str,
	pub max_token_bytes: u32,
	pub capabilities: u32,
}

#[derive(Debug, Clone)]
pub struct SecCredentialHandle {
	pub handle: u32,
	pub package: SecurityPackageKind,
	pub principal: String,
}

#[derive(Debug, Clone)]
pub struct SecContextHandle {
	pub handle: u32,
	pub package: SecurityPackageKind,
	pub target_spn: String,
	pub established: bool,
	pub session_key: [u8; 16],
}

#[derive(Debug, Clone)]
pub struct KsecPkgDriver {
	pub packages: Vec<SecurityPackageInfo>,
	pub credentials: BTreeMap<u32, SecCredentialHandle>,
	pub contexts: BTreeMap<u32, SecContextHandle>,
	next_handle: u32,
}

impl Default for KsecPkgDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl KsecPkgDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\ksecpkg";
	pub const DEVICE_PATH: &'static str = r"\Device\KsecPkg";

	pub fn new() -> Self {
		Self {
			packages: vec![
				SecurityPackageInfo {
					kind: SecurityPackageKind::Ntlm,
					name: "NTLM",
					max_token_bytes: 2888,
					capabilities: 0x0008_2B37,
				},
				SecurityPackageInfo {
					kind: SecurityPackageKind::Kerberos,
					name: "Kerberos",
					max_token_bytes: 48_000,
					capabilities: 0x000F_073F,
				},
				SecurityPackageInfo {
					kind: SecurityPackageKind::Negotiate,
					name: "Negotiate",
					max_token_bytes: 48_000,
					capabilities: 0x0008_3BBF,
				},
				SecurityPackageInfo {
					kind: SecurityPackageKind::Schannel,
					name: "Schannel",
					max_token_bytes: 24_576,
					capabilities: 0x0001_07B3,
				},
			],
			credentials: BTreeMap::new(),
			contexts: BTreeMap::new(),
			next_handle: 1,
		}
	}

	pub fn acquire_credentials_handle(
		&mut self,
		package: SecurityPackageKind,
		principal: &str,
	) -> u32 {
		let h = self.next_handle;
		self.next_handle += 1;
		self.credentials.insert(
			h,
			SecCredentialHandle {
				handle: h,
				package,
				principal: principal.to_string(),
			},
		);
		h
	}

	pub fn initialize_security_context(
		&mut self,
		cred_handle: u32,
		target_spn: &str,
	) -> Result<(u32, Vec<u8>), u32> {
		let cred = self.credentials.get(&cred_handle).ok_or(STATUS_INVALID_HANDLE)?;
		let pkg = cred.package;
		let digest = sha256(target_spn.as_bytes());
		let mut session_key = [0u8; 16];
		session_key.copy_from_slice(&digest[..16]);

		let ctx_h = self.next_handle;
		self.next_handle += 1;
		self.contexts.insert(
			ctx_h,
			SecContextHandle {
				handle: ctx_h,
				package: pkg,
				target_spn: target_spn.to_string(),
				established: false,
				session_key,
			},
		);
		let mut token = Vec::with_capacity(20);
		token.extend_from_slice(b"SSP!");
		token.extend_from_slice(&session_key);
		Ok((ctx_h, token))
	}

	pub fn accept_security_context(&mut self, ctx_handle: u32, client_token: &[u8]) -> u32 {
		let Some(ctx) = self.contexts.get_mut(&ctx_handle) else {
			return STATUS_INVALID_HANDLE;
		};
		if client_token.len() < 4 || &client_token[..4] != b"SSP!" {
			return STATUS_ACCESS_DENIED;
		}
		ctx.established = true;
		STATUS_SUCCESS
	}

	pub fn seal_message(&self, ctx_handle: u32, plaintext: &[u8]) -> Result<(Vec<u8>, [u8; 16]), u32> {
		let ctx = self.contexts.get(&ctx_handle).ok_or(STATUS_INVALID_HANDLE)?;
		if !ctx.established {
			return Err(STATUS_ACCESS_DENIED);
		}
		let nonce = [0x11u8; 12];
		Ok(aes128_gcm_encrypt(&ctx.session_key, &nonce, b"KSECPKG", plaintext))
	}

	pub fn unseal_message(
		&self,
		ctx_handle: u32,
		ciphertext: &[u8],
		tag: &[u8; 16],
	) -> Result<Vec<u8>, u32> {
		let ctx = self.contexts.get(&ctx_handle).ok_or(STATUS_INVALID_HANDLE)?;
		if !ctx.established {
			return Err(STATUS_ACCESS_DENIED);
		}
		let nonce = [0x11u8; 12];
		aes128_gcm_decrypt(&ctx.session_key, &nonce, b"KSECPKG", ciphertext, tag)
			.ok_or(STATUS_ACCESS_DENIED)
	}
}

// ============================================================================
// 19. clfs.sys (Common Log File System: Log Files, Containers, LSN Records)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct ClfsLsn {
	pub container_id: u32,
	pub block_offset: u32,
	pub record_seq: u32,
}

#[derive(Debug, Clone)]
pub struct ClfsContainer {
	pub container_id: u32,
	pub path: String,
	pub size_bytes: u64,
}

#[derive(Debug, Clone)]
pub struct ClfsLogRecord {
	pub lsn: ClfsLsn,
	pub prev_lsn: Option<ClfsLsn>,
	pub data: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct ClfsLogFile {
	pub handle: u32,
	pub path: String,
	pub containers: Vec<ClfsContainer>,
	pub records: BTreeMap<ClfsLsn, ClfsLogRecord>,
	pub base_lsn: Option<ClfsLsn>,
	pub last_lsn: Option<ClfsLsn>,
	next_container_id: u32,
	next_seq: u32,
}

#[derive(Debug, Clone)]
pub struct ClfsDriver {
	pub logs: BTreeMap<u32, ClfsLogFile>,
	next_handle: u32,
}

impl Default for ClfsDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl ClfsDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\CLFS";
	pub const DEVICE_PATH: &'static str = r"\Device\CLFS";

	pub fn new() -> Self {
		Self {
			logs: BTreeMap::new(),
			next_handle: 1,
		}
	}

	/// Implements `ClfsCreateLogFile`.
	pub fn clfs_create_log_file(&mut self, path: &str) -> u32 {
		let handle = self.next_handle;
		self.next_handle += 1;
		self.logs.insert(
			handle,
			ClfsLogFile {
				handle,
				path: path.to_string(),
				containers: Vec::new(),
				records: BTreeMap::new(),
				base_lsn: None,
				last_lsn: None,
				next_container_id: 1,
				next_seq: 1,
			},
		);
		handle
	}

	/// Implements `ClfsAddLogContainer`.
	pub fn clfs_add_log_container(
		&mut self,
		log_handle: u32,
		container_path: &str,
		size_bytes: u64,
	) -> Result<u32, u32> {
		let log = self.logs.get_mut(&log_handle).ok_or(STATUS_INVALID_HANDLE)?;
		if size_bytes < 512 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let cid = log.next_container_id;
		log.next_container_id += 1;
		log.containers.push(ClfsContainer {
			container_id: cid,
			path: container_path.to_string(),
			size_bytes,
		});
		Ok(cid)
	}

	/// Implements `ClfsReserveAndAppendLog`.
	pub fn clfs_reserve_and_append_log(
		&mut self,
		log_handle: u32,
		data: Vec<u8>,
	) -> Result<ClfsLsn, u32> {
		let log = self.logs.get_mut(&log_handle).ok_or(STATUS_INVALID_HANDLE)?;
		let active_cid = log
			.containers
			.last()
			.map(|c| c.container_id)
			.ok_or(STATUS_INVALID_PARAMETER)?;
		let seq = log.next_seq;
		log.next_seq += 1;
		let lsn = ClfsLsn {
			container_id: active_cid,
			block_offset: seq * 512,
			record_seq: seq,
		};
		let prev = log.last_lsn;
		log.records.insert(
			lsn,
			ClfsLogRecord {
				lsn,
				prev_lsn: prev,
				data,
			},
		);
		if log.base_lsn.is_none() {
			log.base_lsn = Some(lsn);
		}
		log.last_lsn = Some(lsn);
		Ok(lsn)
	}

	/// Implements `ClfsReadLogRecord`.
	pub fn clfs_read_log_record(&self, log_handle: u32, lsn: ClfsLsn) -> Result<&ClfsLogRecord, u32> {
		let log = self.logs.get(&log_handle).ok_or(STATUS_INVALID_HANDLE)?;
		log.records.get(&lsn).ok_or(STATUS_END_OF_FILE)
	}
}

// ============================================================================
// 20. tm.sys (Kernel Transaction Manager: 2PC Prepare / Commit / Rollback)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KtmTxState {
	Active,
	Preparing,
	Prepared,
	Committing,
	Committed,
	RollingBack,
	RolledBack,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EnlistmentVote {
	Pending,
	Prepared,
	Committed,
	Aborted,
}

#[derive(Debug, Clone)]
pub struct KtmEnlistment {
	pub enlistment_id: u32,
	pub tx_id: u32,
	pub resource_manager_name: String,
	pub vote: EnlistmentVote,
}

#[derive(Debug, Clone)]
pub struct KtmTransaction {
	pub tx_id: u32,
	pub description: String,
	pub state: KtmTxState,
	pub enlistments: Vec<u32>,
}

#[derive(Debug, Clone)]
pub struct TmDriver {
	pub transactions: BTreeMap<u32, KtmTransaction>,
	pub enlistments: BTreeMap<u32, KtmEnlistment>,
	next_tx_id: u32,
	next_enlistment_id: u32,
}

impl Default for TmDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl TmDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\tm";
	pub const DEVICE_PATH: &'static str = r"\Device\KtmRm";

	pub fn new() -> Self {
		Self {
			transactions: BTreeMap::new(),
			enlistments: BTreeMap::new(),
			next_tx_id: 1,
			next_enlistment_id: 1,
		}
	}

	/// Implements `TmCreateTransaction`.
	pub fn tm_create_transaction(&mut self, description: &str) -> u32 {
		let tx_id = self.next_tx_id;
		self.next_tx_id += 1;
		self.transactions.insert(
			tx_id,
			KtmTransaction {
				tx_id,
				description: description.to_string(),
				state: KtmTxState::Active,
				enlistments: Vec::new(),
			},
		);
		tx_id
	}

	/// Implements `TmCreateEnlistment`.
	pub fn tm_create_enlistment(&mut self, tx_id: u32, rm_name: &str) -> Result<u32, u32> {
		let tx = self.transactions.get_mut(&tx_id).ok_or(STATUS_INVALID_HANDLE)?;
		if tx.state != KtmTxState::Active {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let eid = self.next_enlistment_id;
		self.next_enlistment_id += 1;
		tx.enlistments.push(eid);
		self.enlistments.insert(
			eid,
			KtmEnlistment {
				enlistment_id: eid,
				tx_id,
				resource_manager_name: rm_name.to_string(),
				vote: EnlistmentVote::Pending,
			},
		);
		Ok(eid)
	}

	/// Phase 1 of 2PC: initiate prepare.
	pub fn tm_prepare_transaction(&mut self, tx_id: u32) -> u32 {
		let Some(tx) = self.transactions.get_mut(&tx_id) else {
			return STATUS_INVALID_HANDLE;
		};
		if tx.state != KtmTxState::Active {
			return STATUS_INVALID_PARAMETER;
		}
		tx.state = if tx.enlistments.is_empty() {
			KtmTxState::Prepared
		} else {
			KtmTxState::Preparing
		};
		STATUS_SUCCESS
	}

	/// Resource manager reports `TmPrepareComplete`.
	pub fn tm_prepare_complete(&mut self, enlistment_id: u32) -> u32 {
		let tx_id = match self.enlistments.get_mut(&enlistment_id) {
			Some(e) => {
				e.vote = EnlistmentVote::Prepared;
				e.tx_id
			}
			None => return STATUS_INVALID_HANDLE,
		};
		let all_prepared = self
			.transactions
			.get(&tx_id)
			.map(|tx| {
				tx.enlistments.iter().all(|eid| {
					self.enlistments
						.get(eid)
						.map(|e| e.vote == EnlistmentVote::Prepared)
						.unwrap_or(false)
				})
			})
			.unwrap_or(false);
		if all_prepared {
			if let Some(tx) = self.transactions.get_mut(&tx_id) {
				tx.state = KtmTxState::Prepared;
			}
		}
		STATUS_SUCCESS
	}

	/// Phase 2 of 2PC: commit a prepared (or empty active) transaction.
	pub fn tm_commit_transaction(&mut self, tx_id: u32) -> u32 {
		let eids = match self.transactions.get_mut(&tx_id) {
			Some(tx) => {
				if tx.state != KtmTxState::Prepared && !(tx.state == KtmTxState::Active && tx.enlistments.is_empty()) {
					return STATUS_INVALID_PARAMETER;
				}
				tx.state = KtmTxState::Committing;
				tx.enlistments.clone()
			}
			None => return STATUS_INVALID_HANDLE,
		};
		for eid in eids {
			if let Some(e) = self.enlistments.get_mut(&eid) {
				e.vote = EnlistmentVote::Committed;
			}
		}
		if let Some(tx) = self.transactions.get_mut(&tx_id) {
			tx.state = KtmTxState::Committed;
		}
		STATUS_SUCCESS
	}

	/// Rolls back an active, preparing, or prepared transaction.
	pub fn tm_rollback_transaction(&mut self, tx_id: u32) -> u32 {
		let eids = match self.transactions.get_mut(&tx_id) {
			Some(tx) => {
				if tx.state == KtmTxState::Committed {
					return STATUS_INVALID_PARAMETER;
				}
				tx.state = KtmTxState::RollingBack;
				tx.enlistments.clone()
			}
			None => return STATUS_INVALID_HANDLE,
		};
		for eid in eids {
			if let Some(e) = self.enlistments.get_mut(&eid) {
				e.vote = EnlistmentVote::Aborted;
			}
		}
		if let Some(tx) = self.transactions.get_mut(&tx_id) {
			tx.state = KtmTxState::RolledBack;
		}
		STATUS_SUCCESS
	}
}

/// Combined state for the 5 Kernel Security & Transaction drivers.
#[derive(Debug, Clone)]
pub struct SecTxDrivers {
	pub cng: CngDriver,
	pub ksecdd: KsecDdDriver,
	pub ksecpkg: KsecPkgDriver,
	pub clfs: ClfsDriver,
	pub tm: TmDriver,
}

impl Default for SecTxDrivers {
	fn default() -> Self {
		Self::new()
	}
}

impl SecTxDrivers {
	pub fn new() -> Self {
		Self {
			cng: CngDriver::new(),
			ksecdd: KsecDdDriver::new(),
			ksecpkg: KsecPkgDriver::new(),
			clfs: ClfsDriver::new(),
			tm: TmDriver::new(),
		}
	}
}
