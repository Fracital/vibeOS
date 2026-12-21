//! Freestanding Rust port of the OLE2 Compound File Binary (CFB) parser in
//! `src/nt/msiexec.ts`: header validation, DIFAT chain, FAT, MiniFAT, directory
//! table, and regular + mini-stream chain extraction.
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports and zero
//! heap allocations. Every field, bound, and error code matches `src/nt/msiexec.ts`.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
	loop {}
}

pub const CFB_WASM_VERSION: u32 = 1;

const CFB_SIGNATURE: [u8; 8] = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const FREESECT: u32 = 0xffff_ffff;
const ENDOFCHAIN: u32 = 0xffff_fffe;

pub const CFB_BUF_CAP: usize = 4 * 1024 * 1024; // 4 MiB
pub const MAX_FAT_SECTORS: usize = 8192;
pub const MAX_FAT_ENTRIES: usize = 65536;
pub const MAX_MINIFAT_ENTRIES: usize = 65536;
pub const DIR_BUF_CAP: usize = 512 * 1024;
pub const MINISTREAM_BUF_CAP: usize = 1024 * 1024;
pub const STREAM_POOL_CAP: usize = 4 * 1024 * 1024;
pub const MAX_DIR_ENTRIES: usize = 2048;

pub const ERR_NONE: u32 = 0;
pub const ERR_TOO_SMALL: u32 = 1;
pub const ERR_BAD_SIGNATURE: u32 = 2;
pub const ERR_BAD_BYTE_ORDER: u32 = 3;
pub const ERR_CAPACITY_EXCEEDED: u32 = 4;

#[repr(C)]
#[derive(Copy, Clone)]
pub struct CfbHeaderOut {
	pub major_version: u32,
	pub minor_version: u32,
	pub sector_size: u32,
	pub mini_sector_size: u32,
	pub fat_sector_count: u32,
	pub first_dir_sector: u32,
	pub mini_stream_cutoff: u32,
	pub first_mini_fat_sector: u32,
	pub mini_fat_sector_count: u32,
	pub first_difat_sector: u32,
	pub difat_sector_count: u32,
	pub entry_count: u32,
	pub stream_pool_used: u32,
	pub error_code: u32,
	pub error_arg: u32,
}

impl CfbHeaderOut {
	pub const fn zeroed() -> Self {
		Self {
			major_version: 0,
			minor_version: 0,
			sector_size: 0,
			mini_sector_size: 0,
			fat_sector_count: 0,
			first_dir_sector: 0,
			mini_stream_cutoff: 0,
			first_mini_fat_sector: 0,
			mini_fat_sector_count: 0,
			first_difat_sector: 0,
			difat_sector_count: 0,
			entry_count: 0,
			stream_pool_used: 0,
			error_code: 0,
			error_arg: 0,
		}
	}
}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct CfbDirEntryOut {
	pub index: u32,
	pub name_dir_off: u32,
	pub name_char_count: u32,
	pub object_type: u32,
	pub start_sector: u32,
	pub stream_size_lo: u32,
	pub stream_size_hi: u32,
	pub payload_off: u32,
	pub payload_len: u32,
}

impl CfbDirEntryOut {
	pub const fn zeroed() -> Self {
		Self {
			index: 0,
			name_dir_off: 0,
			name_char_count: 0,
			object_type: 0,
			start_sector: 0,
			stream_size_lo: 0,
			stream_size_hi: 0,
			payload_off: 0,
			payload_len: 0,
		}
	}
}

static mut CFB_BUF: [u8; CFB_BUF_CAP] = [0; CFB_BUF_CAP];
static mut FAT_SECTORS: [u32; MAX_FAT_SECTORS] = [0; MAX_FAT_SECTORS];
static mut FAT_TABLE: [u32; MAX_FAT_ENTRIES] = [0; MAX_FAT_ENTRIES];
static mut MINIFAT_TABLE: [u32; MAX_MINIFAT_ENTRIES] = [0; MAX_MINIFAT_ENTRIES];
static mut VISITED_BITS: [u64; 1024] = [0; 1024];
static mut DIR_BUF: [u8; DIR_BUF_CAP] = [0; DIR_BUF_CAP];
static mut MINISTREAM_BUF: [u8; MINISTREAM_BUF_CAP] = [0; MINISTREAM_BUF_CAP];
static mut STREAM_POOL: [u8; STREAM_POOL_CAP] = [0; STREAM_POOL_CAP];
static mut HEADER_OUT: CfbHeaderOut = CfbHeaderOut::zeroed();
static mut ENTRIES_OUT: [CfbDirEntryOut; MAX_DIR_ENTRIES] = [CfbDirEntryOut::zeroed(); MAX_DIR_ENTRIES];

#[inline]
fn read_u16_le(bytes: &[u8], off: usize) -> u16 {
	u16::from_le_bytes([bytes[off], bytes[off + 1]])
}

#[inline]
fn read_u32_le(bytes: &[u8], off: usize) -> u32 {
	u32::from_le_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]])
}

#[inline]
fn clear_visited(bits: &mut [u64; 1024]) {
	for w in bits.iter_mut() {
		*w = 0;
	}
}

#[inline]
fn mark_visited(bits: &mut [u64; 1024], sec: u32) -> bool {
	if (sec as usize) >= 65536 {
		return false;
	}
	let idx = (sec as usize) >> 6;
	let mask = 1u64 << (sec & 63);
	if (bits[idx] & mask) != 0 {
		return false;
	}
	bits[idx] |= mask;
	true
}

fn read_fat_chain(
	bytes: &[u8],
	sector_size: usize,
	fat: &[u32],
	visited: &mut [u64; 1024],
	start_sector: u32,
	max_len: Option<usize>,
	out: &mut [u8],
) -> Result<usize, u32> {
	if start_sector == ENDOFCHAIN || start_sector == FREESECT {
		return Ok(0);
	}
	clear_visited(visited);
	let mut pos = 0usize;
	let mut cur = start_sector;
	let cap = match max_len {
		Some(m) => {
			if m > out.len() {
				return Err(ERR_CAPACITY_EXCEEDED);
			}
			m
		}
		None => out.len(),
	};

	while cur != ENDOFCHAIN && cur != FREESECT {
		if !mark_visited(visited, cur) {
			break;
		}
		let off = (cur as usize).saturating_add(1).saturating_mul(sector_size);
		if off.saturating_add(sector_size) > bytes.len() {
			break;
		}
		if max_len.is_none() && pos + sector_size > out.len() {
			return Err(ERR_CAPACITY_EXCEEDED);
		}
		let remain = cap.saturating_sub(pos);
		let take = if sector_size < remain { sector_size } else { remain };
		if take > 0 {
			out[pos..pos + take].copy_from_slice(&bytes[off..off + take]);
			pos += take;
		}
		if let Some(m) = max_len {
			if pos >= m {
				break;
			}
		}
		if (cur as usize) >= fat.len() {
			break;
		}
		cur = fat[cur as usize];
	}
	Ok(pos)
}

fn read_mini_chain(
	mini_stream: &[u8],
	mini_sector_size: usize,
	mini_fat: &[u32],
	visited: &mut [u64; 1024],
	start_sector: u32,
	size: usize,
	out: &mut [u8],
) -> Result<usize, u32> {
	if size > out.len() {
		return Err(ERR_CAPACITY_EXCEEDED);
	}
	for b in out[..size].iter_mut() {
		*b = 0;
	}
	clear_visited(visited);
	let mut pos = 0usize;
	let mut cur = start_sector;
	while cur != ENDOFCHAIN && cur != FREESECT && pos < size {
		if !mark_visited(visited, cur) {
			break;
		}
		let off = (cur as usize).saturating_mul(mini_sector_size);
		let avail = mini_stream.len().saturating_sub(off);
		let mut take = mini_sector_size;
		if size - pos < take {
			take = size - pos;
		}
		if avail < take {
			take = avail;
		}
		if take == 0 {
			break;
		}
		out[pos..pos + take].copy_from_slice(&mini_stream[off..off + take]);
		pos += take;
		cur = if (cur as usize) < mini_fat.len() {
			mini_fat[cur as usize]
		} else {
			ENDOFCHAIN
		};
	}
	Ok(size)
}

#[allow(clippy::too_many_arguments)]
fn parse_cfb_into(
	bytes: &[u8],
	hdr: &mut CfbHeaderOut,
	fat_sectors: &mut [u32],
	fat_table: &mut [u32],
	minifat_table: &mut [u32],
	visited: &mut [u64; 1024],
	dir_buf: &mut [u8],
	ministream_buf: &mut [u8],
	stream_pool: &mut [u8],
	entries_out: &mut [CfbDirEntryOut],
) -> u32 {
	*hdr = CfbHeaderOut::zeroed();

	if bytes.len() < 512 {
		hdr.error_code = ERR_TOO_SMALL;
		return ERR_TOO_SMALL;
	}
	for i in 0..8 {
		if bytes[i] != CFB_SIGNATURE[i] {
			hdr.error_code = ERR_BAD_SIGNATURE;
			return ERR_BAD_SIGNATURE;
		}
	}

	let minor_version = read_u16_le(bytes, 24) as u32;
	let major_version = read_u16_le(bytes, 26) as u32;
	let byte_order = read_u16_le(bytes, 28) as u32;
	if byte_order != 0xfffe {
		hdr.error_code = ERR_BAD_BYTE_ORDER;
		hdr.error_arg = byte_order;
		return ERR_BAD_BYTE_ORDER;
	}

	let sector_shift = read_u16_le(bytes, 30) as u32;
	let mini_sector_shift = read_u16_le(bytes, 32) as u32;
	let sector_size = 1usize.wrapping_shl(sector_shift & 31);
	let mini_sector_size = 1usize.wrapping_shl(mini_sector_shift & 31);
	if sector_size < 64 || mini_sector_size == 0 {
		hdr.error_code = ERR_CAPACITY_EXCEEDED;
		return ERR_CAPACITY_EXCEEDED;
	}

	let fat_sector_count = read_u32_le(bytes, 44);
	let first_dir_sector = read_u32_le(bytes, 48);
	let mini_stream_cutoff = read_u32_le(bytes, 56);
	let first_mini_fat_sector = read_u32_le(bytes, 60);
	let mini_fat_sector_count = read_u32_le(bytes, 64);
	let first_difat_sector = read_u32_le(bytes, 68);
	let difat_sector_count = read_u32_le(bytes, 72);

	hdr.major_version = major_version;
	hdr.minor_version = minor_version;
	hdr.sector_size = sector_size as u32;
	hdr.mini_sector_size = mini_sector_size as u32;
	hdr.fat_sector_count = fat_sector_count;
	hdr.first_dir_sector = first_dir_sector;
	hdr.mini_stream_cutoff = mini_stream_cutoff;
	hdr.first_mini_fat_sector = first_mini_fat_sector;
	hdr.mini_fat_sector_count = mini_fat_sector_count;
	hdr.first_difat_sector = first_difat_sector;
	hdr.difat_sector_count = difat_sector_count;

	// 1. Collect FAT sector numbers from the 109 header DIFAT entries + DIFAT chain
	let mut fat_sec_n = 0usize;
	for i in 0..109 {
		let s = read_u32_le(bytes, 76 + i * 4);
		if s != FREESECT && s != ENDOFCHAIN {
			if fat_sec_n >= fat_sectors.len() {
				hdr.error_code = ERR_CAPACITY_EXCEEDED;
				return ERR_CAPACITY_EXCEEDED;
			}
			fat_sectors[fat_sec_n] = s;
			fat_sec_n += 1;
		}
	}
	let mut difat_sec = first_difat_sector;
	let mut difat_guard = 0u64;
	let difat_limit = (difat_sector_count as u64).saturating_add(4);
	while difat_sec != ENDOFCHAIN && difat_sec != FREESECT && difat_guard < difat_limit {
		difat_guard += 1;
		let off = (difat_sec as usize).saturating_add(1).saturating_mul(sector_size);
		if off.saturating_add(sector_size) > bytes.len() {
			break;
		}
		let entries_per_sec = sector_size / 4 - 1;
		for i in 0..entries_per_sec {
			let s = read_u32_le(bytes, off + i * 4);
			if s != FREESECT && s != ENDOFCHAIN {
				if fat_sec_n >= fat_sectors.len() {
					hdr.error_code = ERR_CAPACITY_EXCEEDED;
					return ERR_CAPACITY_EXCEEDED;
				}
				fat_sectors[fat_sec_n] = s;
				fat_sec_n += 1;
			}
		}
		difat_sec = read_u32_le(bytes, off + entries_per_sec * 4);
	}

	// 2. Build FAT table
	let mut fat_n = 0usize;
	for idx in 0..fat_sec_n {
		let sec = fat_sectors[idx];
		let off = (sec as usize).saturating_add(1).saturating_mul(sector_size);
		if off.saturating_add(sector_size) > bytes.len() {
			break;
		}
		let mut i = 0usize;
		while i < sector_size {
			if fat_n >= fat_table.len() {
				hdr.error_code = ERR_CAPACITY_EXCEEDED;
				return ERR_CAPACITY_EXCEEDED;
			}
			fat_table[fat_n] = read_u32_le(bytes, off + i);
			fat_n += 1;
			i += 4;
		}
	}
	let fat = &fat_table[..fat_n];

	// 3. Read directory stream
	let dir_len = match read_fat_chain(bytes, sector_size, fat, visited, first_dir_sector, None, dir_buf) {
		Ok(n) => n,
		Err(e) => {
			hdr.error_code = e;
			return e;
		}
	};

	let raw_entry_count = dir_len / 128;
	let mut out_entry_n = 0usize;
	let mut root_start_sector = ENDOFCHAIN;
	let mut root_stream_size = 0usize;
	let mut has_root = false;

	for i in 0..raw_entry_count {
		let base = i * 128;
		let object_type = dir_buf[base + 66] as u32;
		if object_type == 0 {
			continue;
		}
		if out_entry_n >= entries_out.len() {
			hdr.error_code = ERR_CAPACITY_EXCEEDED;
			return ERR_CAPACITY_EXCEEDED;
		}
		let name_len = read_u16_le(dir_buf, base + 64) as usize;
		let raw_chars = (name_len / 2).saturating_sub(1);
		let char_count = if raw_chars > 32 { 32 } else { raw_chars };
		let start_sector = read_u32_le(dir_buf, base + 116);
		let low_size = read_u32_le(dir_buf, base + 120);
		let high_size = if major_version >= 4 { read_u32_le(dir_buf, base + 124) } else { 0 };

		if object_type == 5 && !has_root {
			has_root = true;
			root_start_sector = start_sector;
			if high_size > 0 {
				hdr.error_code = ERR_CAPACITY_EXCEEDED;
				return ERR_CAPACITY_EXCEEDED;
			}
			root_stream_size = low_size as usize;
		}

		entries_out[out_entry_n] = CfbDirEntryOut {
			index: i as u32,
			name_dir_off: base as u32,
			name_char_count: char_count as u32,
			object_type,
			start_sector,
			stream_size_lo: low_size,
			stream_size_hi: high_size,
			payload_off: 0,
			payload_len: 0,
		};
		out_entry_n += 1;
	}

	// 4. Build mini-stream and mini-FAT if present
	let mini_stream_len = if has_root && root_stream_size > 0 {
		match read_fat_chain(
			bytes,
			sector_size,
			fat,
			visited,
			root_start_sector,
			Some(root_stream_size),
			ministream_buf,
		) {
			Ok(n) => n,
			Err(e) => {
				hdr.error_code = e;
				return e;
			}
		}
	} else {
		0
	};
	let mini_stream = &ministream_buf[..mini_stream_len];

	let mut minifat_n = 0usize;
	if first_mini_fat_sector != ENDOFCHAIN && first_mini_fat_sector != FREESECT {
		// Reuse stream_pool temporarily for miniFat raw bytes, then decode into minifat_table
		let mf_bytes_len = match read_fat_chain(
			bytes,
			sector_size,
			fat,
			visited,
			first_mini_fat_sector,
			None,
			stream_pool,
		) {
			Ok(n) => n,
			Err(e) => {
				hdr.error_code = e;
				return e;
			}
		};
		let mut i = 0usize;
		while i + 4 <= mf_bytes_len {
			if minifat_n >= minifat_table.len() {
				hdr.error_code = ERR_CAPACITY_EXCEEDED;
				return ERR_CAPACITY_EXCEEDED;
			}
			minifat_table[minifat_n] = read_u32_le(stream_pool, i);
			minifat_n += 1;
			i += 4;
		}
	}
	let mini_fat = &minifat_table[..minifat_n];

	// 5. Extract stream payloads into stream_pool
	let mut pool_pos = 0usize;
	for idx in 0..out_entry_n {
		if entries_out[idx].object_type != 2 {
			continue;
		}
		if entries_out[idx].stream_size_hi > 0 {
			hdr.error_code = ERR_CAPACITY_EXCEEDED;
			return ERR_CAPACITY_EXCEEDED;
		}
		let size = entries_out[idx].stream_size_lo as usize;
		let start = entries_out[idx].start_sector;
		let use_mini =
			(size as u64) < (mini_stream_cutoff as u64) && !mini_stream.is_empty() && !mini_fat.is_empty();
		let written = if use_mini {
			match read_mini_chain(
				mini_stream,
				mini_sector_size,
				mini_fat,
				visited,
				start,
				size,
				&mut stream_pool[pool_pos..],
			) {
				Ok(n) => n,
				Err(e) => {
					hdr.error_code = e;
					return e;
				}
			}
		} else {
			match read_fat_chain(
				bytes,
				sector_size,
				fat,
				visited,
				start,
				Some(size),
				&mut stream_pool[pool_pos..],
			) {
				Ok(n) => n,
				Err(e) => {
					hdr.error_code = e;
					return e;
				}
			}
		};
		entries_out[idx].payload_off = pool_pos as u32;
		entries_out[idx].payload_len = written as u32;
		pool_pos += written;
	}

	hdr.entry_count = out_entry_n as u32;
	hdr.stream_pool_used = pool_pos as u32;
	ERR_NONE
}

#[unsafe(no_mangle)]
pub extern "C" fn cfb_get_version() -> u32 {
	CFB_WASM_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn cfb_buf_ptr() -> u32 {
	core::ptr::addr_of_mut!(CFB_BUF) as usize as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn cfb_buf_cap() -> u32 {
	CFB_BUF_CAP as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn cfb_header_out_ptr() -> u32 {
	core::ptr::addr_of!(HEADER_OUT) as usize as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn cfb_entries_out_ptr() -> u32 {
	core::ptr::addr_of!(ENTRIES_OUT) as usize as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn cfb_dir_buf_ptr() -> u32 {
	core::ptr::addr_of!(DIR_BUF) as usize as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn cfb_stream_pool_ptr() -> u32 {
	core::ptr::addr_of!(STREAM_POOL) as usize as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn cfb_parse(len: u32) -> u32 {
	let n = len as usize;
	if n > CFB_BUF_CAP {
		unsafe {
			HEADER_OUT = CfbHeaderOut::zeroed();
			HEADER_OUT.error_code = ERR_CAPACITY_EXCEEDED;
		}
		return ERR_CAPACITY_EXCEEDED;
	}
	unsafe {
		let bytes = core::slice::from_raw_parts(core::ptr::addr_of!(CFB_BUF) as *const u8, n);
		let hdr = &mut *core::ptr::addr_of_mut!(HEADER_OUT);
		let fat_sectors = &mut *core::ptr::addr_of_mut!(FAT_SECTORS);
		let fat_table = &mut *core::ptr::addr_of_mut!(FAT_TABLE);
		let minifat_table = &mut *core::ptr::addr_of_mut!(MINIFAT_TABLE);
		let visited = &mut *core::ptr::addr_of_mut!(VISITED_BITS);
		let dir_buf = &mut *core::ptr::addr_of_mut!(DIR_BUF);
		let ministream_buf = &mut *core::ptr::addr_of_mut!(MINISTREAM_BUF);
		let stream_pool = &mut *core::ptr::addr_of_mut!(STREAM_POOL);
		let entries_out = &mut *core::ptr::addr_of_mut!(ENTRIES_OUT);
		parse_cfb_into(
			bytes,
			hdr,
			fat_sectors,
			fat_table,
			minifat_table,
			visited,
			dir_buf,
			ministream_buf,
			stream_pool,
			entries_out,
		)
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	fn write_u16(buf: &mut [u8], off: usize, v: u16) {
		buf[off..off + 2].copy_from_slice(&v.to_le_bytes());
	}

	fn write_u32(buf: &mut [u8], off: usize, v: u32) {
		buf[off..off + 4].copy_from_slice(&v.to_le_bytes());
	}

	fn write_dir_name(buf: &mut [u8], base: usize, name: &str) {
		for (i, ch) in name.encode_utf16().enumerate() {
			write_u16(buf, base + i * 2, ch);
		}
		write_u16(buf, base + 64, ((name.len() + 1) * 2) as u16);
	}

	#[test]
	fn parses_v3_cfb_with_fat_and_minifat_streams() {
		// 512-byte sectors:
		// header: 0..512
		// sector 0 (512..1024): directory (Root, StreamA in FAT, StreamB in MiniFAT)
		// sector 1 (1024..1536): StreamA payload (600 bytes -> spans sector 1..2)
		// sector 2 (1536..2048): StreamA payload cont.
		// sector 3 (2048..2560): Root mini-stream (128 bytes: mini-sector 0 + mini-sector 1)
		// sector 4 (2560..3072): MiniFAT
		// sector 5 (3072..3584): FAT
		let mut buf = vec![0u8; 7 * 512];
		buf[0..8].copy_from_slice(&CFB_SIGNATURE);
		write_u16(&mut buf, 24, 0x003e);
		write_u16(&mut buf, 26, 3); // v3
		write_u16(&mut buf, 28, 0xfffe);
		write_u16(&mut buf, 30, 9); // 512
		write_u16(&mut buf, 32, 6); // 64
		write_u32(&mut buf, 44, 1); // fatSectorCount
		write_u32(&mut buf, 48, 0); // firstDirSector
		write_u32(&mut buf, 56, 4096); // miniStreamCutoff
		write_u32(&mut buf, 60, 4); // firstMiniFatSector
		write_u32(&mut buf, 64, 1); // miniFatSectorCount
		write_u32(&mut buf, 68, ENDOFCHAIN);
		write_u32(&mut buf, 72, 0);
		for i in 0..109 {
			write_u32(&mut buf, 76 + i * 4, FREESECT);
		}
		write_u32(&mut buf, 76, 5); // FAT at sector 5

		// Directory at sector 0 (offset 512)
		let dir = 512;
		write_dir_name(&mut buf, dir, "Root Entry");
		buf[dir + 66] = 5;
		write_u32(&mut buf, dir + 116, 3); // mini-stream at sector 3
		write_u32(&mut buf, dir + 120, 128);

		write_dir_name(&mut buf, dir + 128, "BigStream");
		buf[dir + 128 + 66] = 2;
		write_u32(&mut buf, dir + 128 + 116, 1);
		write_u32(&mut buf, dir + 128 + 120, 600);
		// Make miniStreamCutoff = 256 so 600 >= 256 uses FAT, 70 < 256 uses MiniFAT
		write_u32(&mut buf, 56, 256);

		write_dir_name(&mut buf, dir + 256, "MiniStream");
		buf[dir + 256 + 66] = 2;
		write_u32(&mut buf, dir + 256 + 116, 0);
		write_u32(&mut buf, dir + 256 + 120, 70);

		// StreamA data (600 bytes)
		for i in 0..600 {
			buf[1024 + i] = (i & 0xff) as u8;
		}
		// Mini-stream data at sector 3 (offset 2048): 70 bytes spanning mini-sectors 0 and 1
		for i in 0..70 {
			buf[2048 + i] = (0xa0u8).wrapping_add(i as u8);
		}

		// MiniFAT at sector 4 (offset 2560): 0 -> 1 -> ENDOFCHAIN
		write_u32(&mut buf, 2560, 1);
		write_u32(&mut buf, 2564, ENDOFCHAIN);

		// FAT at sector 5 (offset 3072): 0=EOF, 1=2, 2=EOF, 3=EOF, 4=EOF, 5=FATSECT
		let fat = 3072;
		write_u32(&mut buf, fat, ENDOFCHAIN);
		write_u32(&mut buf, fat + 4, 2);
		write_u32(&mut buf, fat + 8, ENDOFCHAIN);
		write_u32(&mut buf, fat + 12, ENDOFCHAIN);
		write_u32(&mut buf, fat + 16, ENDOFCHAIN);
		write_u32(&mut buf, fat + 20, 0xffff_fffd);

		let mut hdr = CfbHeaderOut::zeroed();
		let mut fat_secs = vec![0u32; MAX_FAT_SECTORS];
		let mut fat_tbl = vec![0u32; MAX_FAT_ENTRIES];
		let mut mf_tbl = vec![0u32; MAX_MINIFAT_ENTRIES];
		let mut vis = [0u64; 1024];
		let mut dbuf = vec![0u8; DIR_BUF_CAP];
		let mut mbuf = vec![0u8; MINISTREAM_BUF_CAP];
		let mut spool = vec![0u8; STREAM_POOL_CAP];
		let mut eout = vec![CfbDirEntryOut::zeroed(); MAX_DIR_ENTRIES];

		let err = parse_cfb_into(
			&buf,
			&mut hdr,
			&mut fat_secs,
			&mut fat_tbl,
			&mut mf_tbl,
			&mut vis,
			&mut dbuf,
			&mut mbuf,
			&mut spool,
			&mut eout,
		);
		assert_eq!(err, ERR_NONE);
		assert_eq!(hdr.entry_count, 3);
		assert_eq!(eout[1].payload_len, 600);
		assert_eq!(eout[2].payload_len, 70);
		assert_eq!(spool[eout[1].payload_off as usize + 599], (599 & 0xff) as u8);
		assert_eq!(spool[eout[2].payload_off as usize + 69], 0xa0u8.wrapping_add(69));
	}
}
