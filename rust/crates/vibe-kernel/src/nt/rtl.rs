//! `ntdll` `Rtl*` runtime primitives: Unicode strings, CRC32, LZNT1 compression and
//! decompression, Windows SIDs, SRW locks, Critical Sections, NT time, and NTSTATUS translation.

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;
use core::cmp::Ordering;

pub use super::status::rtl_nt_status_to_dos_error;
use super::status::*;

// ---- Unicode strings -----------------------------------------------------------------

pub const HASH_STRING_ALGORITHM_DEFAULT: u32 = 0;
pub const HASH_STRING_ALGORITHM_X65599: u32 = 1;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct UnicodeString {
	pub units: Vec<u16>,
	pub maximum_units: usize,
}

impl UnicodeString {
	pub fn from_str(s: &str) -> Self {
		let units: Vec<u16> = s.encode_utf16().collect();
		let maximum_units = units.len() + 1;
		Self { units, maximum_units }
	}

	pub fn length_bytes(&self) -> u16 {
		(self.units.len() * 2).min(u16::MAX as usize) as u16
	}

	pub fn maximum_length_bytes(&self) -> u16 {
		(self.maximum_units.max(self.units.len()) * 2).min(u16::MAX as usize) as u16
	}

	pub fn to_string_lossy(&self) -> String {
		String::from_utf16_lossy(&self.units)
	}

	pub fn append(&mut self, other: &UnicodeString) -> u32 {
		if self.units.len() + other.units.len() > self.maximum_units {
			return STATUS_BUFFER_TOO_SMALL;
		}
		self.units.extend_from_slice(&other.units);
		STATUS_SUCCESS
	}
}

pub fn rtl_upcase_unicode_char(ch: u16) -> u16 {
	if (b'a' as u16..=b'z' as u16).contains(&ch) {
		ch - 32
	} else {
		ch
	}
}

pub fn rtl_downcase_unicode_char(ch: u16) -> u16 {
	if (b'A' as u16..=b'Z' as u16).contains(&ch) {
		ch + 32
	} else {
		ch
	}
}

pub fn rtl_compare_unicode_string(
	a: &UnicodeString,
	b: &UnicodeString,
	case_insensitive: bool,
) -> Ordering {
	let n = a.units.len().min(b.units.len());
	for i in 0..n {
		let ca = if case_insensitive {
			rtl_upcase_unicode_char(a.units[i])
		} else {
			a.units[i]
		};
		let cb = if case_insensitive {
			rtl_upcase_unicode_char(b.units[i])
		} else {
			b.units[i]
		};
		if ca != cb {
			return ca.cmp(&cb);
		}
	}
	a.units.len().cmp(&b.units.len())
}

pub fn rtl_equal_unicode_string(
	a: &UnicodeString,
	b: &UnicodeString,
	case_insensitive: bool,
) -> bool {
	a.units.len() == b.units.len()
		&& rtl_compare_unicode_string(a, b, case_insensitive) == Ordering::Equal
}

pub fn rtl_hash_unicode_string(
	s: &UnicodeString,
	case_insensitive: bool,
	algorithm: u32,
) -> Result<u32, u32> {
	let mut hash = 0u32;
	match algorithm {
		HASH_STRING_ALGORITHM_DEFAULT | HASH_STRING_ALGORITHM_X65599 => {
			for &u in &s.units {
				let c = if case_insensitive {
					rtl_upcase_unicode_char(u)
				} else {
					u
				};
				hash = hash.wrapping_mul(65599).wrapping_add(c as u32);
			}
			Ok(hash)
		}
		_ => Err(STATUS_INVALID_PARAMETER),
	}
}

pub fn rtl_dos_path_to_nt_path(dos_path: &str) -> String {
	let trimmed = dos_path.trim().replace('/', "\\");
	if trimmed.starts_with("\\??\\") {
		return trimmed;
	}
	if let Some(rest) = trimmed.strip_prefix("\\\\?\\") {
		return format!("\\??\\{rest}");
	}
	if let Some(rest) = trimmed.strip_prefix("\\\\.\\") {
		return format!("\\??\\{rest}");
	}
	if let Some(rest) = trimmed.strip_prefix("\\\\") {
		return format!("\\??\\UNC\\{rest}");
	}
	format!("\\??\\{trimmed}")
}

// ---- CRC32 (IEEE 802.3, ntdll!RtlComputeCrc32) ---------------------------------------

pub fn rtl_compute_crc32(partial_crc: u32, data: &[u8]) -> u32 {
	let mut crc = !partial_crc;
	for &b in data {
		crc ^= b as u32;
		for _ in 0..8 {
			if (crc & 1) != 0 {
				crc = (crc >> 1) ^ 0xedb8_8320;
			} else {
				crc >>= 1;
			}
		}
	}
	!crc
}

// ---- LZNT1 compression & decompression (MS-XCA / RtlCompressBuffer) ------------------

fn lznt1_split_bits(chunk_pos: usize) -> (u32, u32) {
	let mut disp_bits = 4u32;
	while disp_bits < 12 && (1usize << disp_bits) < chunk_pos {
		disp_bits += 1;
	}
	(disp_bits, 16 - disp_bits)
}

pub fn compress_lznt1(input: &[u8]) -> Vec<u8> {
	let mut out = Vec::new();
	let mut pos = 0usize;
	while pos < input.len() {
		let chunk_end = (pos + 4096).min(input.len());
		let chunk = &input[pos..chunk_end];
		let compressed = compress_lznt1_chunk(chunk);
		if compressed.len() < chunk.len() {
			let hdr = 0xb000u16 | ((compressed.len() - 1) as u16 & 0x0fff);
			out.extend_from_slice(&hdr.to_le_bytes());
			out.extend_from_slice(&compressed);
		} else {
			let hdr = 0x3000u16 | ((chunk.len() - 1) as u16 & 0x0fff);
			out.extend_from_slice(&hdr.to_le_bytes());
			out.extend_from_slice(chunk);
		}
		pos = chunk_end;
	}
	out
}

fn compress_lznt1_chunk(chunk: &[u8]) -> Vec<u8> {
	let mut out = Vec::with_capacity(chunk.len());
	let mut i = 0usize;
	while i < chunk.len() {
		let flag_pos = out.len();
		out.push(0);
		let mut flags = 0u8;

		for bit in 0..8 {
			if i >= chunk.len() {
				break;
			}
			let (disp_bits, len_bits) = lznt1_split_bits(i);
			let max_disp = (1usize << disp_bits).min(i);
			let max_len = ((1usize << len_bits) + 2).min(chunk.len() - i);

			let mut best_len = 0usize;
			let mut best_disp = 0usize;
			if max_len >= 3 && max_disp > 0 {
				let start = i - max_disp;
				for cand in start..i {
					if chunk[cand] != chunk[i] {
						continue;
					}
					let mut m = 1usize;
					while m < max_len && chunk[cand + m] == chunk[i + m] {
						m += 1;
					}
					if m >= 3 && m > best_len {
						best_len = m;
						best_disp = i - cand;
						if best_len == max_len {
							break;
						}
					}
				}
			}

			if best_len >= 3 {
				flags |= 1 << bit;
				let token = (((best_disp - 1) as u16) << len_bits) | ((best_len - 3) as u16);
				out.extend_from_slice(&token.to_le_bytes());
				i += best_len;
			} else {
				out.push(chunk[i]);
				i += 1;
			}
		}
		out[flag_pos] = flags;
	}
	out
}

pub fn decompress_lznt1(input: &[u8], max_output: usize) -> Result<Vec<u8>, u32> {
	let mut out = Vec::new();
	let mut pos = 0usize;

	while pos + 2 <= input.len() {
		let header = u16::from_le_bytes([input[pos], input[pos + 1]]);
		pos += 2;
		if header == 0 {
			break;
		}
		let chunk_len = ((header & 0x0fff) as usize) + 1;
		let is_compressed = (header & 0x8000) != 0;
		if pos + chunk_len > input.len() {
			return Err(STATUS_BAD_COMPRESSION_BUFFER);
		}
		let chunk_end = pos + chunk_len;

		if !is_compressed {
			if out.len() + chunk_len > max_output {
				return Err(STATUS_BUFFER_TOO_SMALL);
			}
			out.extend_from_slice(&input[pos..chunk_end]);
			pos = chunk_end;
			continue;
		}

		let chunk_out_start = out.len();
		while pos < chunk_end {
			let flags = input[pos];
			pos += 1;
			for bit in 0..8 {
				if pos >= chunk_end {
					break;
				}
				if (flags & (1 << bit)) == 0 {
					if out.len() >= max_output {
						return Err(STATUS_BUFFER_TOO_SMALL);
					}
					out.push(input[pos]);
					pos += 1;
				} else {
					if pos + 2 > chunk_end {
						return Err(STATUS_BAD_COMPRESSION_BUFFER);
					}
					let token = u16::from_le_bytes([input[pos], input[pos + 1]]);
					pos += 2;
					let chunk_pos = out.len() - chunk_out_start;
					let (_disp_bits, len_bits) = lznt1_split_bits(chunk_pos);
					let len_mask = (1u16 << len_bits) - 1;
					let length = ((token & len_mask) as usize) + 3;
					let displacement = ((token >> len_bits) as usize) + 1;
					if displacement > chunk_pos {
						return Err(STATUS_BAD_COMPRESSION_BUFFER);
					}
					if out.len() + length > max_output {
						return Err(STATUS_BUFFER_TOO_SMALL);
					}
					for _ in 0..length {
						let b = out[out.len() - displacement];
						out.push(b);
					}
				}
			}
		}
	}

	Ok(out)
}

// ---- Security Identifiers (SIDs) -----------------------------------------------------

pub const SID_REVISION: u8 = 1;
pub const SECURITY_NULL_SID_AUTHORITY: [u8; 6] = [0, 0, 0, 0, 0, 0];
pub const SECURITY_WORLD_SID_AUTHORITY: [u8; 6] = [0, 0, 0, 0, 0, 1];
pub const SECURITY_LOCAL_SID_AUTHORITY: [u8; 6] = [0, 0, 0, 0, 0, 2];
pub const SECURITY_CREATOR_SID_AUTHORITY: [u8; 6] = [0, 0, 0, 0, 0, 3];
pub const SECURITY_NT_AUTHORITY: [u8; 6] = [0, 0, 0, 0, 0, 5];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sid {
	pub revision: u8,
	pub authority: [u8; 6],
	pub sub_authorities: Vec<u32>,
}

impl Sid {
	pub fn new(authority: [u8; 6], sub_authorities: Vec<u32>) -> Self {
		Self {
			revision: SID_REVISION,
			authority,
			sub_authorities,
		}
	}

	pub fn local_system() -> Self {
		Self::new(SECURITY_NT_AUTHORITY, vec![18])
	}

	pub fn everyone() -> Self {
		Self::new(SECURITY_WORLD_SID_AUTHORITY, vec![0])
	}

	pub fn administrators() -> Self {
		Self::new(SECURITY_NT_AUTHORITY, vec![32, 544])
	}

	pub fn authority_u64(&self) -> u64 {
		let mut v = 0u64;
		for &b in &self.authority {
			v = (v << 8) | b as u64;
		}
		v
	}

	pub fn to_bytes(&self) -> Vec<u8> {
		let count = self.sub_authorities.len().min(15);
		let mut out = Vec::with_capacity(8 + count * 4);
		out.push(self.revision);
		out.push(count as u8);
		out.extend_from_slice(&self.authority);
		for &sa in self.sub_authorities.iter().take(count) {
			out.extend_from_slice(&sa.to_le_bytes());
		}
		out
	}

	pub fn from_bytes(data: &[u8]) -> Option<Self> {
		if data.len() < 8 || data[0] != SID_REVISION {
			return None;
		}
		let count = data[1] as usize;
		if count > 15 || data.len() < 8 + count * 4 {
			return None;
		}
		let mut authority = [0u8; 6];
		authority.copy_from_slice(&data[2..8]);
		let mut sub_authorities = Vec::with_capacity(count);
		for i in 0..count {
			let o = 8 + i * 4;
			sub_authorities.push(u32::from_le_bytes([data[o], data[o + 1], data[o + 2], data[o + 3]]));
		}
		Some(Self {
			revision: data[0],
			authority,
			sub_authorities,
		})
	}

	pub fn to_string_sid(&self) -> String {
		let auth = self.authority_u64();
		let mut s = if auth <= u32::MAX as u64 {
			format!("S-{}-{auth}", self.revision)
		} else {
			format!("S-{}-0x{auth:x}", self.revision)
		};
		for &sa in &self.sub_authorities {
			s.push('-');
			s.push_str(&sa.to_string());
		}
		s
	}

	pub fn from_string_sid(s: &str) -> Option<Self> {
		let mut parts = s.trim().split('-');
		if !parts.next()?.eq_ignore_ascii_case("S") {
			return None;
		}
		let revision = parts.next()?.parse::<u8>().ok()?;
		if revision != SID_REVISION {
			return None;
		}
		let auth_str = parts.next()?;
		let auth_val = if let Some(hex) = auth_str.strip_prefix("0x").or_else(|| auth_str.strip_prefix("0X")) {
			u64::from_str_radix(hex, 16).ok()?
		} else {
			auth_str.parse::<u64>().ok()?
		};
		if auth_val > 0xffff_ffff_ffff {
			return None;
		}
		let mut authority = [0u8; 6];
		for i in 0..6 {
			authority[5 - i] = ((auth_val >> (i * 8)) & 0xff) as u8;
		}
		let mut sub_authorities = Vec::new();
		for p in parts {
			if sub_authorities.len() >= 15 {
				return None;
			}
			sub_authorities.push(p.parse::<u32>().ok()?);
		}
		Some(Self {
			revision,
			authority,
			sub_authorities,
		})
	}

	pub fn equal_prefix(&self, other: &Self) -> bool {
		self.revision == other.revision
			&& self.authority == other.authority
			&& self.sub_authorities.len() == other.sub_authorities.len()
			&& self.sub_authorities.len() >= 1
			&& self.sub_authorities[..self.sub_authorities.len() - 1]
				== other.sub_authorities[..other.sub_authorities.len() - 1]
	}
}

// ---- SRW Lock & Critical Section -----------------------------------------------------

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct RtlSrwLock {
	exclusive_owner: Option<u32>,
	shared_count: u32,
}

impl RtlSrwLock {
	pub const fn new() -> Self {
		Self {
			exclusive_owner: None,
			shared_count: 0,
		}
	}

	pub fn try_acquire_exclusive(&mut self, tid: u32) -> bool {
		if self.exclusive_owner.is_none() && self.shared_count == 0 {
			self.exclusive_owner = Some(tid);
			true
		} else {
			false
		}
	}

	pub fn release_exclusive(&mut self, tid: u32) -> bool {
		if self.exclusive_owner == Some(tid) {
			self.exclusive_owner = None;
			true
		} else {
			false
		}
	}

	pub fn try_acquire_shared(&mut self) -> bool {
		if self.exclusive_owner.is_none() {
			self.shared_count = self.shared_count.saturating_add(1);
			true
		} else {
			false
		}
	}

	pub fn release_shared(&mut self) -> bool {
		if self.shared_count > 0 {
			self.shared_count -= 1;
			true
		} else {
			false
		}
	}

	pub fn is_locked(&self) -> bool {
		self.exclusive_owner.is_some() || self.shared_count > 0
	}

	pub fn shared_count(&self) -> u32 {
		self.shared_count
	}

	pub fn exclusive_owner(&self) -> Option<u32> {
		self.exclusive_owner
	}
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RtlCriticalSection {
	pub lock_count: i32,
	pub recursion_count: u32,
	pub owning_thread: u32,
	pub spin_count: u32,
}

impl Default for RtlCriticalSection {
	fn default() -> Self {
		Self::new(0)
	}
}

impl RtlCriticalSection {
	pub const fn new(spin_count: u32) -> Self {
		Self {
			lock_count: -1,
			recursion_count: 0,
			owning_thread: 0,
			spin_count,
		}
	}

	pub fn try_enter(&mut self, tid: u32) -> bool {
		if self.owning_thread == 0 || self.owning_thread == tid {
			self.owning_thread = tid;
			self.recursion_count += 1;
			self.lock_count += 1;
			true
		} else {
			false
		}
	}

	pub fn leave(&mut self, tid: u32) -> bool {
		if self.owning_thread != tid || self.recursion_count == 0 {
			return false;
		}
		self.recursion_count -= 1;
		self.lock_count -= 1;
		if self.recursion_count == 0 {
			self.owning_thread = 0;
		}
		true
	}
}

// ---- NT Time & PRNG ------------------------------------------------------------------

/// 100-nanosecond ticks between 1601-01-01 and 1970-01-01.
pub const NT_EPOCH_BIAS_100NS: u64 = 116_444_736_000_000_000;

pub fn seconds_since_1970_to_nt_time(secs: u64) -> u64 {
	secs.saturating_mul(10_000_000).saturating_add(NT_EPOCH_BIAS_100NS)
}

pub fn nt_time_to_seconds_since_1970(nt_time: u64) -> Option<u64> {
	nt_time.checked_sub(NT_EPOCH_BIAS_100NS).map(|d| d / 10_000_000)
}

pub fn rtl_uniform_step(seed: &mut u32) -> u32 {
	let next = (*seed as u64)
		.wrapping_mul(0x7fff_ffed)
		.wrapping_add(0x7fff_ffc3)
		% 0x7fff_ffff;
	*seed = next as u32;
	*seed
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn ntstatus_to_win32_mapping() {
		assert_eq!(rtl_nt_status_to_dos_error(STATUS_SUCCESS), ERROR_SUCCESS);
		assert_eq!(rtl_nt_status_to_dos_error(STATUS_OBJECT_NAME_NOT_FOUND), ERROR_FILE_NOT_FOUND);
		assert_eq!(rtl_nt_status_to_dos_error(STATUS_OBJECT_PATH_NOT_FOUND), ERROR_PATH_NOT_FOUND);
		assert_eq!(rtl_nt_status_to_dos_error(STATUS_ACCESS_DENIED), ERROR_ACCESS_DENIED);
		assert_eq!(rtl_nt_status_to_dos_error(STATUS_TOO_MANY_LINKS), ERROR_TOO_MANY_LINKS);
		assert_eq!(rtl_nt_status_to_dos_error(0xc007_0005), ERROR_ACCESS_DENIED);
	}

	#[test]
	fn crc32_matches_ieee_standard() {
		assert_eq!(rtl_compute_crc32(0, b"123456789"), 0xcbf4_3926);
		let part = rtl_compute_crc32(0, b"1234");
		assert_eq!(rtl_compute_crc32(part, b"56789"), 0xcbf4_3926);
	}

	#[test]
	fn lznt1_round_trips_compressible_and_incompressible_data() {
		let mut repeated = Vec::new();
		for _ in 0..200 {
			repeated.extend_from_slice(b"vibeOS NT kernel LZNT1 compression test! ");
		}
		let compressed = compress_lznt1(&repeated);
		assert!(compressed.len() < repeated.len() / 2);
		let decompressed = decompress_lznt1(&compressed, repeated.len() + 64).unwrap();
		assert_eq!(decompressed, repeated);

		// Pseudo-random incompressible bytes (raw chunk fallback)
		let mut seed = 12345u32;
		let random: Vec<u8> = (0..5000).map(|_| (rtl_uniform_step(&mut seed) & 0xff) as u8).collect();
		let comp_r = compress_lznt1(&random);
		let decomp_r = decompress_lznt1(&comp_r, random.len() + 64).unwrap();
		assert_eq!(decomp_r, random);
	}

	#[test]
	fn sid_string_and_binary_round_trip() {
		let sys = Sid::local_system();
		assert_eq!(sys.to_string_sid(), "S-1-5-18");
		let admins = Sid::administrators();
		assert_eq!(admins.to_string_sid(), "S-1-5-32-544");

		let domain_str = "S-1-5-21-3623811015-3361044348-30300820-1013";
		let parsed = Sid::from_string_sid(domain_str).unwrap();
		assert_eq!(parsed.to_string_sid(), domain_str);
		let bytes = parsed.to_bytes();
		assert_eq!(Sid::from_bytes(&bytes).unwrap(), parsed);

		let other_user = Sid::from_string_sid("S-1-5-21-3623811015-3361044348-30300820-500").unwrap();
		assert!(parsed.equal_prefix(&other_user));
	}

	#[test]
	fn srw_lock_and_critical_section_semantics() {
		let mut srw = RtlSrwLock::new();
		assert!(srw.try_acquire_shared());
		assert!(srw.try_acquire_shared());
		assert_eq!(srw.shared_count(), 2);
		assert!(!srw.try_acquire_exclusive(10));
		assert!(srw.release_shared());
		assert!(srw.release_shared());
		assert!(srw.try_acquire_exclusive(10));
		assert!(!srw.try_acquire_shared());
		assert!(!srw.release_exclusive(11));
		assert!(srw.release_exclusive(10));
		assert!(!srw.is_locked());

		let mut cs = RtlCriticalSection::new(4000);
		assert!(cs.try_enter(7));
		assert!(cs.try_enter(7));
		assert_eq!(cs.recursion_count, 2);
		assert!(!cs.try_enter(8));
		assert!(cs.leave(7));
		assert_eq!(cs.owning_thread, 7);
		assert!(cs.leave(7));
		assert_eq!(cs.owning_thread, 0);
		assert!(cs.try_enter(8));
	}

	#[test]
	fn unicode_string_compare_hash_and_dos_path() {
		let a = UnicodeString::from_str("Kernel32.dll");
		let b = UnicodeString::from_str("KERNEL32.DLL");
		assert!(!rtl_equal_unicode_string(&a, &b, false));
		assert!(rtl_equal_unicode_string(&a, &b, true));
		assert_eq!(
			rtl_hash_unicode_string(&a, true, HASH_STRING_ALGORITHM_X65599),
			rtl_hash_unicode_string(&b, true, HASH_STRING_ALGORITHM_X65599)
		);
		assert_eq!(
			rtl_dos_path_to_nt_path("C:\\Windows\\System32"),
			"\\??\\C:\\Windows\\System32"
		);
	}
}
