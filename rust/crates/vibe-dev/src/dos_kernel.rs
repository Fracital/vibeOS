//! The MS-DOS 5.0 kernel of src/dos/dosKernel.ts: MCB allocator, PSP and environment,
//! .COM / MZ loader, INT 20h/21h/27h/2Fh and the virtual drives behind them.
//!
//! The kernel reaches the guest through `DosEnv`, which has the Cpu16 register surface and
//! the DosMemory accessors the TS uses (read8/write8 with A20, ROM protection and MMIO,
//! writeRom8, the BIOS teletype and the wall clock). `CpuEnv` implements it over the
//! native machine; the parity test implements it over a plain register file.

use std::collections::BTreeMap;
use std::sync::Arc;

use serde_json::{Value, json};

use crate::dos_extenders::DosExtenders;

pub const CB_INT20: u8 = 0x40;
pub const CB_INT21: u8 = 0x41;
pub const CB_INT27: u8 = 0x42;
pub const CB_INT2F: u8 = 0x43;

pub const MCB_FIRST_SEG: u32 = 0x0800;
pub const MCB_END_SEG: u32 = 0x9FFF;

pub const DOS_ERR_INVALID_FUNC: u16 = 0x01;
pub const DOS_ERR_FILE_NOT_FOUND: u16 = 0x02;
pub const DOS_ERR_PATH_NOT_FOUND: u16 = 0x03;
pub const DOS_ERR_TOO_MANY_FILES: u16 = 0x04;
pub const DOS_ERR_ACCESS_DENIED: u16 = 0x05;
pub const DOS_ERR_INVALID_HANDLE: u16 = 0x06;
pub const DOS_ERR_INSUFFICIENT_MEM: u16 = 0x08;
pub const DOS_ERR_INVALID_BLOCK: u16 = 0x09;
pub const DOS_ERR_BAD_FORMAT: u16 = 0x0B;
pub const DOS_ERR_INVALID_DRIVE: u16 = 0x0F;
pub const DOS_ERR_NO_MORE_FILES: u16 = 0x12;

pub const DOS_ATTR_READONLY: u16 = 0x01;
pub const DOS_ATTR_HIDDEN: u16 = 0x02;
pub const DOS_ATTR_SYSTEM: u16 = 0x04;
pub const DOS_ATTR_VOLUME: u16 = 0x08;
pub const DOS_ATTR_DIRECTORY: u16 = 0x10;
pub const DOS_ATTR_ARCHIVE: u16 = 0x20;

/// memory.ts constants for the HLE callback stubs in the BIOS ROM.
pub const BIOS_ROM_SEG: u32 = 0xF000;
pub const CALLBACK_BASE_OFF: u32 = 0x1000;
pub const CALLBACK_STRIDE: u32 = 8;
pub const TOTAL_RAM_SIZE: u32 = 0x11_0000;

const FLAG_CF: u32 = 0x0001;
const FLAG_ZF: u32 = 0x0040;
const FLAGS_FIXED_ON: u32 = 0x0002;
const FLAGS_MASK_16: u32 = 0x7FD5;
const EFLAGS_MASK: u32 = 0x0027_7FD5;

pub const AX: usize = 0;
pub const CX: usize = 1;
pub const DX: usize = 2;
pub const BX: usize = 3;
pub const SP: usize = 4;
pub const BP: usize = 5;
pub const SI: usize = 6;
pub const DI: usize = 7;
pub const S_ES: usize = 0;
pub const S_CS: usize = 1;
pub const S_SS: usize = 2;
pub const S_DS: usize = 3;
pub const S_FS: usize = 4;
pub const S_GS: usize = 5;

/// The guest as dosKernel.ts and dosExtenders.ts see it: a real-mode Cpu16 plus DosMemory.
pub trait DosEnv {
	/// EAX..EDI in Cpu16 order (AX, CX, DX, BX, SP, BP, SI, DI).
	fn reg32(&self, i: usize) -> u32;
	fn set_reg32(&mut self, i: usize, v: u32);
	/// ES, CS, SS, DS, FS, GS.
	fn sreg(&self, i: usize) -> u16;
	fn set_sreg(&mut self, i: usize, v: u16);
	fn ip(&self) -> u16;
	fn set_ip(&mut self, v: u16);
	fn eflags(&self) -> u32;
	fn set_eflags(&mut self, v: u32);
	fn set_halted(&mut self, on: bool);
	/// cpu.terminated and cpu.exitCode, for hosts that track them on the CPU.
	fn set_terminated(&mut self, _on: bool) {}
	fn set_exit_code(&mut self, _code: u8) {}

	/// DosMemory.read8 / write8: A20 masking, the read-only BIOS ROM, video and MMIO.
	fn read8(&mut self, addr: u32) -> u8;
	fn write8(&mut self, addr: u32, v: u8);
	/// writeRom8: straight into RAM below 1 MiB, past the ROM write protection.
	fn write_rom8(&mut self, addr: u32, v: u8);
	fn a20(&self) -> bool;
	fn set_a20(&mut self, on: bool);
	fn ram_size(&self) -> u32;
	/// PcBios.teletypeChar.
	fn teletype(&mut self, ch: u8);
	/// Local wall clock in milliseconds since 1970 (new Date() in the TS).
	fn now_ms(&self) -> i64;

	// ---- Cpu16 accessors ----

	fn r16(&self, i: usize) -> u16 {
		self.reg32(i) as u16
	}
	fn set16(&mut self, i: usize, v: u16) {
		let r = self.reg32(i);
		self.set_reg32(i, (r & 0xFFFF_0000) | v as u32);
	}
	fn lo8(&self, i: usize) -> u8 {
		self.reg32(i) as u8
	}
	fn hi8(&self, i: usize) -> u8 {
		(self.reg32(i) >> 8) as u8
	}
	fn set_lo8(&mut self, i: usize, v: u8) {
		let r = self.reg32(i);
		self.set_reg32(i, (r & 0xFFFF_FF00) | v as u32);
	}
	fn set_hi8(&mut self, i: usize, v: u8) {
		let r = self.reg32(i);
		self.set_reg32(i, (r & 0xFFFF_00FF) | (v as u32) << 8);
	}
	fn flags(&self) -> u16 {
		self.eflags() as u16
	}
	/// Cpu16 `set flags`: the high half stays, reserved bits are forced.
	fn set_flags(&mut self, v: u16) {
		let e = self.eflags();
		self.set_eflags((e & 0xFFFF_0000) | ((v as u32 & FLAGS_MASK_16) | FLAGS_FIXED_ON));
	}
	fn set_flag(&mut self, mask: u32, on: bool) {
		let mut e = self.eflags();
		if on {
			e |= mask;
		} else {
			e &= !mask;
		}
		self.set_eflags((e & EFLAGS_MASK) | FLAGS_FIXED_ON);
	}

	/// setInterruptCarry: CF live and on the IRET frame at SS:SP+4, so it survives the IRET.
	fn set_int_carry(&mut self, cf: bool) {
		self.set_stacked_flag(FLAG_CF, cf);
	}
	fn set_int_zero(&mut self, zf: bool) {
		self.set_stacked_flag(FLAG_ZF, zf);
	}
	fn set_stacked_flag(&mut self, mask: u32, on: bool) {
		self.set_flag(mask, on);
		let ss = self.sreg(S_SS);
		let off = self.r16(SP).wrapping_add(4);
		let mut f = self.seg_read16(ss, off);
		if on {
			f |= mask as u16;
		} else {
			f &= !(mask as u16);
		}
		self.seg_write16(ss, off, f);
	}
	/// Cpu16.push16 with a 16-bit stack.
	fn push16(&mut self, v: u16) {
		let sp = self.r16(SP).wrapping_sub(2);
		let a = ((self.sreg(S_SS) as u32) << 4).wrapping_add(sp as u32);
		self.write16(a, v);
		self.set16(SP, sp);
	}

	// ---- DosMemory helpers ----

	fn phys_addr(&self, seg: u16, off: u16) -> u32 {
		let lin = ((seg as u32) << 4) + off as u32;
		if self.a20() {
			if lin < TOTAL_RAM_SIZE { lin } else { lin & 0xFFFFF }
		} else {
			lin & 0xFFFFF
		}
	}
	fn read16(&mut self, a: u32) -> u16 {
		self.read8(a) as u16 | (self.read8(a.wrapping_add(1)) as u16) << 8
	}
	fn write16(&mut self, a: u32, v: u16) {
		self.write8(a, v as u8);
		self.write8(a.wrapping_add(1), (v >> 8) as u8);
	}
	fn read32(&mut self, a: u32) -> u32 {
		self.read16(a) as u32 | (self.read16(a.wrapping_add(2)) as u32) << 16
	}
	fn write32(&mut self, a: u32, v: u32) {
		self.write16(a, v as u16);
		self.write16(a.wrapping_add(2), (v >> 16) as u16);
	}
	fn seg_read8(&mut self, seg: u16, off: u16) -> u8 {
		let a = self.phys_addr(seg, off);
		self.read8(a)
	}
	fn seg_write8(&mut self, seg: u16, off: u16, v: u8) {
		let a = self.phys_addr(seg, off);
		self.write8(a, v);
	}
	fn seg_read16(&mut self, seg: u16, off: u16) -> u16 {
		self.seg_read8(seg, off) as u16 | (self.seg_read8(seg, off.wrapping_add(1)) as u16) << 8
	}
	fn seg_write16(&mut self, seg: u16, off: u16, v: u16) {
		self.seg_write8(seg, off, v as u8);
		self.seg_write8(seg, off.wrapping_add(1), (v >> 8) as u8);
	}
	/// readAsciiZ: bytes become Latin-1 chars, as String.fromCharCode does.
	fn read_asciiz(&mut self, seg: u16, off: u16) -> String {
		let mut s = String::new();
		for i in 0..256u16 {
			let b = self.seg_read8(seg, off.wrapping_add(i));
			if b == 0 {
				break;
			}
			s.push(b as char);
		}
		s
	}
	fn read_dollar(&mut self, seg: u16, off: u16) -> Vec<u8> {
		let mut s = Vec::new();
		for i in 0..4096u32 {
			let b = self.seg_read8(seg, off.wrapping_add(i as u16));
			if b == 0x24 {
				break;
			}
			s.push(b);
		}
		s
	}
	fn get_vector(&mut self, v: u8) -> (u16, u16) {
		let a = v as u32 * 4;
		let off = self.read16(a);
		(self.read16(a + 2), off)
	}
	fn set_vector(&mut self, v: u8, seg: u16, off: u16) {
		let a = v as u32 * 4;
		self.write16(a, off);
		self.write16(a + 2, seg);
	}
	/// registerCallback: `FE 38 id` then IRET or RETF at F000:1000 + id * 8.
	fn register_callback(&mut self, id: u8, iret: bool) -> (u16, u16) {
		let off = CALLBACK_BASE_OFF + id as u32 * CALLBACK_STRIDE;
		let phys = (BIOS_ROM_SEG << 4) + off;
		self.write_rom8(phys, 0xFE);
		self.write_rom8(phys + 1, 0x38);
		self.write_rom8(phys + 2, id);
		self.write_rom8(phys + 3, if iret { 0xCF } else { 0xCB });
		(BIOS_ROM_SEG as u16, off as u16)
	}
	fn install_int_callback(&mut self, vec: u8, id: u8) -> (u16, u16) {
		let (seg, off) = self.register_callback(id, true);
		self.set_vector(vec, seg, off);
		(seg, off)
	}
}

// ---- JS string semantics the kernel depends on ----

/// String.prototype.toUpperCase (full Unicode mapping: 'ß' becomes "SS").
pub fn js_upper(s: &str) -> String {
	s.to_uppercase()
}

/// String.prototype.trim: JS WhiteSpace and LineTerminator only (U+0085 is not one).
pub fn js_trim(s: &str) -> &str {
	let ws = |c: char| matches!(c, '\t' | '\n' | '\u{0B}' | '\u{0C}' | '\r' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'..='\u{200A}' | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}');
	s.trim_matches(ws)
}

/// localeCompare under the default (root) collation for the names a MemoryDosFs holds:
/// primary weights of ASCII in ICU order, compared lexicographically, shorter first.
/// Characters outside ASCII sort after it by code point (an approximation).
pub fn locale_compare(a: &str, b: &str) -> std::cmp::Ordering {
	const ORDER: &str = " _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
	// lowercase letters share their capital's primary weight
	let w = |c: char| -> u32 { ORDER.find(c.to_ascii_uppercase()).map(|i| i as u32).unwrap_or(0x1000 + c as u32) };
	let (ac, bc): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
	for (x, y) in ac.iter().zip(&bc) {
		let (p, q) = (w(*x), w(*y));
		if p != q {
			return p.cmp(&q);
		}
	}
	ac.len().cmp(&bc.len()).then_with(|| a.cmp(b))
}

/// Local wall clock fields of a millisecond timestamp (the TS getFullYear, getHours, ...).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct DateParts {
	pub year: i64,
	pub month: u32,
	pub day: u32,
	pub weekday: u32,
	pub hour: u32,
	pub minute: u32,
	pub second: u32,
	pub ms: u32,
}

pub fn date_parts(ms: i64) -> DateParts {
	let days = ms.div_euclid(86_400_000);
	let rem = ms.rem_euclid(86_400_000);
	let z = days + 719_468;
	let era = z.div_euclid(146_097);
	let doe = z - era * 146_097;
	let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
	let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
	let mp = (5 * doy + 2) / 153;
	let d = doy - (153 * mp + 2) / 5 + 1;
	let m = if mp < 10 { mp + 3 } else { mp - 9 };
	let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
	DateParts {
		year: y,
		month: m as u32,
		day: d as u32,
		weekday: (days + 4).rem_euclid(7) as u32,
		hour: (rem / 3_600_000) as u32,
		minute: (rem / 60_000 % 60) as u32,
		second: (rem / 1000 % 60) as u32,
		ms: (rem % 1000) as u32,
	}
}

pub fn encode_dos_time(ms: i64) -> u16 {
	let p = date_parts(ms);
	(((p.hour & 0x1F) << 11) | ((p.minute & 0x3F) << 5) | ((p.second >> 1) & 0x1F)) as u16
}

pub fn encode_dos_date(ms: i64) -> u16 {
	let p = date_parts(ms);
	let yr = ((p.year - 1980).max(0) & 0x7F) as u32;
	((yr << 9) | ((p.month & 0x0F) << 5) | (p.day & 0x1F)) as u16
}

/// Host wall clock in local milliseconds (VIBEBOX_UTC_OFFSET hours east, as memory.rs).
pub fn system_now_ms() -> i64 {
	// crate::clock: std::time::SystemTime panics on wasm32-unknown-unknown
	let ms = crate::clock::wall_ms() as i64;
	let off = std::env::var("VIBEBOX_UTC_OFFSET").ok().and_then(|s| s.parse::<i64>().ok()).unwrap_or(0);
	ms + off * 3_600_000
}

// ---- virtual file systems ----

#[derive(Clone, Debug, PartialEq)]
pub struct DosFileStat {
	pub name: String,
	pub size: u64,
	/// A number in the TS: INT 21h 4301h stores all of CX.
	pub attributes: u16,
	/// Local milliseconds since 1970.
	pub mtime: i64,
}

/// DosFsLike: a drive the kernel mounts. Paths are relative to the drive root.
pub trait DosFsLike: Send {
	fn stat(&self, rel: &str) -> Option<DosFileStat>;
	fn read_file(&self, rel: &str) -> Option<Vec<u8>>;
	/// `attributes` None is the TS default (archive).
	fn write_file(&mut self, rel: &str, data: &[u8], attributes: Option<u16>) -> bool;
	fn delete_file(&mut self, rel: &str) -> bool;
	fn mkdir(&mut self, rel: &str) -> bool;
	fn rmdir(&mut self, rel: &str) -> bool;
	fn rename(&mut self, old: &str, new: &str) -> bool;
	fn list_dir(&self, rel: &str) -> Option<Vec<DosFileStat>>;
	fn set_attributes(&mut self, rel: &str, attributes: u16) -> bool;
	/// Every entry by normalized path, for state dumps.
	fn export_state(&self) -> Value {
		Value::Null
	}
}

/// normalizeRelPath: forward slashes, no "." or empty parts, ".." pops, upper case.
pub fn normalize_rel_path(p: &str) -> String {
	let p = p.replace('\\', "/");
	let mut out: Vec<String> = Vec::new();
	for part in p.split('/').filter(|s| !s.is_empty() && *s != ".") {
		if part == ".." {
			out.pop();
		} else {
			out.push(js_upper(part));
		}
	}
	out.join("/")
}

pub fn parent_dir_of(norm: &str) -> &str {
	match norm.rfind('/') {
		Some(i) => &norm[..i],
		None => "",
	}
}

pub fn base_name_of(norm: &str) -> &str {
	match norm.rfind('/') {
		Some(i) => &norm[i + 1..],
		None => norm,
	}
}

#[derive(Clone, Debug)]
struct MemFsEntry {
	name: String,
	is_dir: bool,
	attributes: u16,
	data: Vec<u8>,
	mtime: i64,
}

pub type Clock = Arc<dyn Fn() -> i64 + Send + Sync>;

/// MemoryDosFs: an in-memory drive. Entry order does not matter (listDir sorts), so a
/// BTreeMap stands in for the TS Map.
pub struct MemoryDosFs {
	entries: BTreeMap<String, MemFsEntry>,
	clock: Clock,
}

impl Default for MemoryDosFs {
	fn default() -> Self {
		Self::new()
	}
}

impl MemoryDosFs {
	pub fn new() -> MemoryDosFs {
		Self::with_clock(Arc::new(system_now_ms))
	}

	pub fn with_clock(clock: Clock) -> MemoryDosFs {
		let mut entries = BTreeMap::new();
		entries.insert(String::new(), MemFsEntry { name: String::new(), is_dir: true, attributes: DOS_ATTR_DIRECTORY, data: Vec::new(), mtime: clock() });
		MemoryDosFs { entries, clock }
	}

	fn stat_of(e: &MemFsEntry) -> DosFileStat {
		DosFileStat { name: e.name.clone(), size: if e.is_dir { 0 } else { e.data.len() as u64 }, attributes: e.attributes, mtime: e.mtime }
	}

	fn parent_is_dir(&self, norm: &str) -> bool {
		self.entries.get(parent_dir_of(norm)).map(|e| e.is_dir).unwrap_or(false)
	}
}

impl DosFsLike for MemoryDosFs {
	fn stat(&self, rel: &str) -> Option<DosFileStat> {
		self.entries.get(&normalize_rel_path(rel)).map(Self::stat_of)
	}

	fn read_file(&self, rel: &str) -> Option<Vec<u8>> {
		let e = self.entries.get(&normalize_rel_path(rel))?;
		if e.is_dir { None } else { Some(e.data.clone()) }
	}

	fn write_file(&mut self, rel: &str, data: &[u8], attributes: Option<u16>) -> bool {
		let norm = normalize_rel_path(rel);
		if norm.is_empty() || !self.parent_is_dir(&norm) {
			return false;
		}
		let attributes = attributes.unwrap_or(DOS_ATTR_ARCHIVE);
		let e = MemFsEntry { name: base_name_of(&norm).to_string(), is_dir: false, attributes: attributes & !DOS_ATTR_DIRECTORY, data: data.to_vec(), mtime: (self.clock)() };
		self.entries.insert(norm, e);
		true
	}

	fn delete_file(&mut self, rel: &str) -> bool {
		let norm = normalize_rel_path(rel);
		match self.entries.get(&norm) {
			Some(e) if !e.is_dir => self.entries.remove(&norm).is_some(),
			_ => false,
		}
	}

	fn mkdir(&mut self, rel: &str) -> bool {
		let norm = normalize_rel_path(rel);
		if norm.is_empty() || self.entries.contains_key(&norm) || !self.parent_is_dir(&norm) {
			return false;
		}
		let e = MemFsEntry { name: base_name_of(&norm).to_string(), is_dir: true, attributes: DOS_ATTR_DIRECTORY, data: Vec::new(), mtime: (self.clock)() };
		self.entries.insert(norm, e);
		true
	}

	fn rmdir(&mut self, rel: &str) -> bool {
		let norm = normalize_rel_path(rel);
		if norm.is_empty() {
			return false;
		}
		match self.entries.get(&norm) {
			Some(e) if e.is_dir => {}
			_ => return false,
		}
		let prefix = format!("{}/", norm);
		if self.entries.keys().any(|k| k.starts_with(&prefix)) {
			return false;
		}
		self.entries.remove(&norm).is_some()
	}

	fn rename(&mut self, old: &str, new: &str) -> bool {
		let (o, n) = (normalize_rel_path(old), normalize_rel_path(new));
		if o.is_empty() || n.is_empty() || self.entries.contains_key(&n) || !self.entries.contains_key(&o) || !self.parent_is_dir(&n) {
			return false;
		}
		let mut e = self.entries.remove(&o).unwrap();
		e.name = base_name_of(&n).to_string();
		self.entries.insert(n, e);
		true
	}

	fn list_dir(&self, rel: &str) -> Option<Vec<DosFileStat>> {
		let norm = normalize_rel_path(rel);
		if !self.entries.get(&norm)?.is_dir {
			return None;
		}
		let prefix = if norm.is_empty() { String::new() } else { format!("{}/", norm) };
		let mut out: Vec<DosFileStat> = self.entries.iter().filter(|(k, _)| !k.is_empty() && k.starts_with(&prefix) && !k[prefix.len()..].contains('/')).map(|(_, e)| Self::stat_of(e)).collect();
		out.sort_by(|a, b| locale_compare(&a.name, &b.name));
		Some(out)
	}

	fn set_attributes(&mut self, rel: &str, attributes: u16) -> bool {
		match self.entries.get_mut(&normalize_rel_path(rel)) {
			Some(e) => {
				e.attributes = if e.is_dir { attributes | DOS_ATTR_DIRECTORY } else { attributes & !DOS_ATTR_DIRECTORY };
				true
			}
			None => false,
		}
	}

	fn export_state(&self) -> Value {
		Value::Array(self.entries.iter().map(|(k, e)| json!([k, e.name, e.is_dir, e.attributes, e.data.len(), fnv(&e.data), e.mtime])).collect())
	}
}

/// FNV-1a, the hash the parity dumps use for byte blobs.
pub fn fnv(bytes: &[u8]) -> u32 {
	let mut h = 0x811C_9DC5u32;
	for &b in bytes {
		h ^= b as u32;
		h = h.wrapping_mul(0x0100_0193);
	}
	h
}

// ---- executable headers ----

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MzHeader {
	pub signature: u16,
	pub last_page_bytes: u16,
	pub page_count: u16,
	pub reloc_count: u16,
	pub header_paras: u16,
	pub min_alloc: u16,
	pub max_alloc: u16,
	pub init_ss: u16,
	pub init_sp: u16,
	pub checksum: u16,
	pub init_ip: u16,
	pub init_cs: u16,
	pub reloc_table_offset: u16,
	pub overlay_number: u16,
	pub new_header_offset: u32,
}

fn le16(b: &[u8], o: usize) -> u16 {
	u16::from_le_bytes([b[o], b[o + 1]])
}

fn le32(b: &[u8], o: usize) -> u32 {
	u32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]])
}

pub fn parse_mz_header(b: &[u8]) -> Option<MzHeader> {
	if b.len() < 28 {
		return None;
	}
	let sig = le16(b, 0);
	if sig != 0x5A4D && sig != 0x4D5A {
		return None;
	}
	Some(MzHeader {
		signature: sig,
		last_page_bytes: le16(b, 2),
		page_count: le16(b, 4),
		reloc_count: le16(b, 6),
		header_paras: le16(b, 8),
		min_alloc: le16(b, 10),
		max_alloc: le16(b, 12),
		init_ss: le16(b, 14),
		init_sp: le16(b, 16),
		checksum: le16(b, 18),
		init_ip: le16(b, 20),
		init_cs: le16(b, 22),
		reloc_table_offset: le16(b, 24),
		overlay_number: le16(b, 26),
		new_header_offset: if b.len() >= 64 { le32(b, 60) } else { 0 },
	})
}

impl MzHeader {
	pub fn to_json(&self) -> Value {
		json!({
			"signature": self.signature, "lastPageBytes": self.last_page_bytes, "pageCount": self.page_count,
			"relocCount": self.reloc_count, "headerParas": self.header_paras, "minAlloc": self.min_alloc,
			"maxAlloc": self.max_alloc, "initSs": self.init_ss, "initSp": self.init_sp, "checksum": self.checksum,
			"initIp": self.init_ip, "initCs": self.init_cs, "relocTableOffset": self.reloc_table_offset,
			"overlayNumber": self.overlay_number, "newHeaderOffset": self.new_header_offset,
		})
	}
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct NeSegmentEntry {
	pub sector_offset: u16,
	pub length: u16,
	pub flags: u16,
	pub min_alloc: u16,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct NeHeader {
	pub linker_version: u8,
	pub linker_revision: u8,
	pub entry_table_offset: u16,
	pub entry_table_length: u16,
	pub flags: u16,
	pub auto_data_seg: u16,
	pub heap_size: u16,
	pub stack_size: u16,
	pub init_ip: u16,
	pub init_cs: u16,
	pub init_sp: u16,
	pub init_ss: u16,
	pub segment_count: u16,
	pub module_ref_count: u16,
	pub non_res_name_table_size: u16,
	pub seg_table_offset: u16,
	pub res_table_offset: u16,
	pub res_name_table_offset: u16,
	pub mod_ref_table_offset: u16,
	pub imp_name_table_offset: u16,
	pub align_shift: u16,
	pub target_os: u8,
	pub expected_win_version: u16,
	pub module_name: String,
	pub segments: Vec<NeSegmentEntry>,
}

pub fn parse_ne_header(b: &[u8]) -> Option<NeHeader> {
	let mz = parse_mz_header(b)?;
	let base = mz.new_header_offset as usize;
	if base == 0 || base as u64 + 64 > b.len() as u64 {
		return None;
	}
	if le16(b, base) != 0x454E {
		return None;
	}
	let seg_count = le16(b, base + 0x1C);
	let seg_table_offset = le16(b, base + 0x22);
	let res_name_table_offset = le16(b, base + 0x26);
	let mut segments = Vec::new();
	for i in 0..seg_count as usize {
		let off = base + seg_table_offset as usize + i * 8;
		if off + 8 > b.len() {
			break;
		}
		segments.push(NeSegmentEntry { sector_offset: le16(b, off), length: le16(b, off + 2), flags: le16(b, off + 4), min_alloc: le16(b, off + 6) });
	}
	let mut module_name = String::new();
	let name_pos = base + res_name_table_offset as usize;
	if name_pos < b.len() {
		let len = b[name_pos] as usize;
		for i in 0..len {
			if name_pos + 1 + i >= b.len() {
				break;
			}
			module_name.push(b[name_pos + 1 + i] as char);
		}
	}
	let align = le16(b, base + 0x32);
	Some(NeHeader {
		linker_version: b[base + 2],
		linker_revision: b[base + 3],
		entry_table_offset: le16(b, base + 4),
		entry_table_length: le16(b, base + 6),
		flags: le16(b, base + 0x0C),
		auto_data_seg: le16(b, base + 0x0E),
		heap_size: le16(b, base + 0x10),
		stack_size: le16(b, base + 0x12),
		init_ip: le16(b, base + 0x14),
		init_cs: le16(b, base + 0x16),
		init_sp: le16(b, base + 0x18),
		init_ss: le16(b, base + 0x1A),
		segment_count: seg_count,
		module_ref_count: le16(b, base + 0x1E),
		non_res_name_table_size: le16(b, base + 0x20),
		seg_table_offset,
		res_table_offset: le16(b, base + 0x24),
		res_name_table_offset,
		mod_ref_table_offset: le16(b, base + 0x28),
		imp_name_table_offset: le16(b, base + 0x2A),
		align_shift: if align == 0 { 9 } else { align },
		target_os: b[base + 0x36],
		expected_win_version: le16(b, base + 0x3E),
		module_name,
		segments,
	})
}

impl NeHeader {
	pub fn to_json(&self) -> Value {
		json!({
			"linkerVersion": self.linker_version, "linkerRevision": self.linker_revision,
			"entryTableOffset": self.entry_table_offset, "entryTableLength": self.entry_table_length,
			"flags": self.flags, "autoDataSeg": self.auto_data_seg, "heapSize": self.heap_size,
			"stackSize": self.stack_size, "initIp": self.init_ip, "initCs": self.init_cs, "initSp": self.init_sp,
			"initSs": self.init_ss, "segmentCount": self.segment_count, "moduleRefCount": self.module_ref_count,
			"nonResNameTableSize": self.non_res_name_table_size, "segTableOffset": self.seg_table_offset,
			"resTableOffset": self.res_table_offset, "resNameTableOffset": self.res_name_table_offset,
			"modRefTableOffset": self.mod_ref_table_offset, "impNameTableOffset": self.imp_name_table_offset,
			"alignShift": self.align_shift, "targetOs": self.target_os, "expectedWinVersion": self.expected_win_version,
			"moduleName": self.module_name,
			"segments": self.segments.iter().map(|s| json!({"sectorOffset": s.sector_offset, "length": s.length, "flags": s.flags, "minAlloc": s.min_alloc})).collect::<Vec<_>>(),
		})
	}
}

// ---- the kernel ----

#[derive(Clone, Debug, PartialEq)]
enum HandleKind {
	Console,
	File,
}

/// OpenFileHandle. DUP and DUP2 alias one entry under several handle numbers (a shared
/// file position, as in the TS where both map to the same object), so handles index
/// into `files`.
#[derive(Clone, Debug)]
struct OpenFile {
	kind: HandleKind,
	drive: u8,
	rel_path: String,
	mode: u8,
	pos: u64,
	data: Vec<u8>,
	dirty: bool,
	mtime: i64,
}

#[derive(Clone, Debug)]
struct SavedParent {
	/// Cpu16 copies regs into a Uint16Array, so only the low 16 bits come back.
	regs: [u16; 8],
	sregs: [u16; 6],
	ip: u16,
	flags: u16,
	psp_seg: u16,
	dta_seg: u16,
	dta_off: u16,
	child_psp_seg: u16,
	child_env_seg: u16,
}

#[derive(Clone, Debug)]
struct FindState {
	results: Vec<DosFileStat>,
	index: usize,
}

#[derive(Clone, Copy, Debug)]
struct Mcb {
	kind: u8,
	owner: u16,
	size: u16,
}

/// A command run in place of a guest binary by EXEC (INTERLNK and friends): gets the
/// trimmed argument string, writes through `write_console`, returns the exit code.
pub type HostProgram = Box<dyn FnMut(&str, &mut dyn DosEnv) -> i32 + Send>;

pub struct DosKernel {
	pub drives: BTreeMap<u8, Box<dyn DosFsLike>>,
	pub cwd_by_drive: BTreeMap<u8, String>,
	pub current_drive: u8,
	pub current_psp: u16,
	pub dta_seg: u16,
	pub dta_off: u16,
	pub alloc_strategy: u16,
	pub last_exit_code: u8,
	pub verify_flag: bool,
	pub break_check: bool,
	/// Mirrors of cpu.terminated / cpu.exitCode, set where the TS sets them.
	pub terminated: bool,
	pub exit_code: u8,
	pub host_programs: BTreeMap<String, HostProgram>,
	handles: BTreeMap<u16, usize>,
	files: Vec<Option<OpenFile>>,
	max_handles: u16,
	process_stack: Vec<SavedParent>,
	find_state: Option<FindState>,
}

pub struct LoadResult {
	pub ok: bool,
	pub error_code: u16,
	pub psp_seg: u16,
}

/// writeConsole: newlines become CR LF, each UTF-16 unit goes out as its low byte.
pub fn write_console(env: &mut dyn DosEnv, text: &str) {
	let t = text.replace("\r\n", "\n").replace('\n', "\r\n");
	// for...of walks code points and charCodeAt(0) keeps the first UTF-16 unit of each
	for c in t.chars() {
		let mut b = [0u16; 2];
		env.teletype(c.encode_utf16(&mut b)[0] as u8);
	}
}

fn div_ceil(a: i64, b: i64) -> i64 {
	(a + b - 1).div_euclid(b)
}

impl DosKernel {
	/// The TS constructor: mounts `root` as C:, writes the single free MCB, opens the five
	/// standard handles and installs INT 20h/21h/27h/2Fh.
	pub fn new(env: &mut dyn DosEnv, root: Box<dyn DosFsLike>) -> DosKernel {
		let mut k = DosKernel {
			drives: BTreeMap::new(),
			cwd_by_drive: BTreeMap::new(),
			current_drive: 2,
			current_psp: 0x0008,
			dta_seg: 0x0080,
			dta_off: 0x0080,
			alloc_strategy: 0,
			last_exit_code: 0,
			verify_flag: false,
			break_check: false,
			terminated: false,
			exit_code: 0,
			host_programs: BTreeMap::new(),
			handles: BTreeMap::new(),
			files: Vec::new(),
			max_handles: 64,
			process_stack: Vec::new(),
			find_state: None,
		};
		k.mount_drive('C', root);
		k.write_mcb(env, MCB_FIRST_SEG, 0x5A, 0, (MCB_END_SEG - MCB_FIRST_SEG) as i64);
		let now = env.now_ms();
		for h in 0..5u16 {
			let f = OpenFile { kind: HandleKind::Console, drive: k.current_drive, rel_path: String::new(), mode: 2, pos: 0, data: Vec::new(), dirty: false, mtime: now };
			let idx = k.new_file(f);
			k.handles.insert(h, idx);
		}
		env.install_int_callback(0x20, CB_INT20);
		env.install_int_callback(0x21, CB_INT21);
		env.install_int_callback(0x27, CB_INT27);
		env.install_int_callback(0x2F, CB_INT2F);
		k
	}

	fn new_file(&mut self, f: OpenFile) -> usize {
		if let Some(i) = self.files.iter().position(|x| x.is_none()) {
			self.files[i] = Some(f);
			return i;
		}
		self.files.push(Some(f));
		self.files.len() - 1
	}

	/// Drops a file slot no handle refers to any more.
	fn release_unreferenced(&mut self, idx: usize) {
		if !self.handles.values().any(|&i| i == idx) {
			self.files[idx] = None;
		}
	}

	fn file(&mut self, h: u16) -> Option<&mut OpenFile> {
		let idx = *self.handles.get(&h)?;
		self.files[idx].as_mut()
	}

	/// Dispatches the kernel's callback ids; false for ids it does not own.
	pub fn callback(&mut self, env: &mut dyn DosEnv, ext: Option<&mut DosExtenders>, id: u8) -> bool {
		match id {
			CB_INT20 => self.terminate_process(env, 0, 0),
			CB_INT21 => self.int21(env, ext),
			CB_INT27 => {
				let paras = div_ceil(env.r16(DX) as i64 + 15, 16);
				self.terminate_process(env, 0, paras.max(0x10));
			}
			CB_INT2F => self.int2f(env, ext),
			_ => return false,
		}
		true
	}

	// ---- MCB chain ----

	fn write_mcb(&self, env: &mut dyn DosEnv, seg: u32, kind: u8, owner: u16, size: i64) {
		let a = seg << 4;
		env.write8(a, kind);
		env.write16(a + 1, owner);
		env.write16(a + 3, size as u16);
		for i in 0..8 {
			env.write8(a + 8 + i, 0);
		}
	}

	fn read_mcb(&self, env: &mut dyn DosEnv, seg: u32) -> Option<Mcb> {
		let a = seg << 4;
		let kind = env.read8(a);
		if kind != 0x4D && kind != 0x5A {
			return None;
		}
		Some(Mcb { kind, owner: env.read16(a + 1), size: env.read16(a + 3) })
	}

	fn coalesce_free(&self, env: &mut dyn DosEnv) {
		let mut seg = MCB_FIRST_SEG;
		for _ in 0..1024 {
			let Some(m) = self.read_mcb(env, seg) else { break };
			if m.owner == 0 && m.kind == 0x4D {
				let next_seg = seg + 1 + m.size as u32;
				if let Some(n) = self.read_mcb(env, next_seg) {
					if n.owner == 0 {
						self.write_mcb(env, seg, n.kind, 0, m.size as i64 + 1 + n.size as i64);
						continue;
					}
				}
			}
			if m.kind == 0x5A {
				break;
			}
			seg += 1 + m.size as u32;
		}
	}

	/// allocateMemory: (segment or 0, largest free block).
	pub fn allocate_memory(&self, env: &mut dyn DosEnv, paras: u32, owner: u16) -> (u16, u16) {
		self.coalesce_free(env);
		let mut seg = MCB_FIRST_SEG;
		let mut max_avail = 0u16;
		let mut chosen: Option<(u32, u16)> = None;
		for _ in 0..1024 {
			let Some(m) = self.read_mcb(env, seg) else { break };
			if m.owner == 0 {
				max_avail = max_avail.max(m.size);
				if m.size as u32 >= paras {
					match self.alloc_strategy {
						0 => {
							chosen = Some((seg, m.size));
							break;
						}
						1 => {
							if chosen.map(|c| m.size < c.1).unwrap_or(true) {
								chosen = Some((seg, m.size));
							}
						}
						_ => chosen = Some((seg, m.size)),
					}
				}
			}
			if m.kind == 0x5A {
				break;
			}
			seg += 1 + m.size as u32;
		}
		let Some((cseg, _)) = chosen else { return (0, max_avail) };
		let m = self.read_mcb(env, cseg).unwrap();
		if m.size as u32 > paras {
			let rem = m.size as i64 - paras as i64 - 1;
			self.write_mcb(env, cseg + 1 + paras, m.kind, 0, rem);
			self.write_mcb(env, cseg, 0x4D, owner, paras as i64);
		} else {
			self.write_mcb(env, cseg, m.kind, owner, m.size as i64);
		}
		((cseg + 1) as u16, max_avail)
	}

	pub fn free_memory(&self, env: &mut dyn DosEnv, block: u16) -> bool {
		if block as u32 <= MCB_FIRST_SEG {
			return false;
		}
		let mseg = block as u32 - 1;
		let Some(m) = self.read_mcb(env, mseg) else { return false };
		self.write_mcb(env, mseg, m.kind, 0, m.size as i64);
		self.coalesce_free(env);
		true
	}

	/// resizeMemory: (ok, largest size the block could take).
	pub fn resize_memory(&self, env: &mut dyn DosEnv, block: u16, new_paras: u32) -> (bool, u32) {
		if block as u32 <= MCB_FIRST_SEG {
			return (false, 0);
		}
		self.coalesce_free(env);
		let mseg = block as u32 - 1;
		let Some(m) = self.read_mcb(env, mseg) else { return (false, 0) };
		if new_paras == m.size as u32 {
			return (true, m.size as u32);
		}
		if new_paras < m.size as u32 {
			let rem = m.size as i64 - new_paras as i64 - 1;
			self.write_mcb(env, mseg + 1 + new_paras, m.kind, 0, rem);
			self.write_mcb(env, mseg, 0x4D, m.owner, new_paras as i64);
			self.coalesce_free(env);
			return (true, new_paras);
		}
		let mut avail = m.size as u32;
		let mut tail = m.kind;
		let mut next_seg = mseg + 1 + m.size as u32;
		while tail == 0x4D {
			let Some(n) = self.read_mcb(env, next_seg) else { break };
			if n.owner != 0 {
				break;
			}
			avail += 1 + n.size as u32;
			tail = n.kind;
			next_seg += 1 + n.size as u32;
			if avail >= new_paras {
				break;
			}
		}
		if avail < new_paras {
			return (false, avail);
		}
		if avail > new_paras {
			let rem = avail as i64 - new_paras as i64 - 1;
			self.write_mcb(env, mseg + 1 + new_paras, tail, 0, rem);
			self.write_mcb(env, mseg, 0x4D, m.owner, new_paras as i64);
		} else {
			self.write_mcb(env, mseg, tail, m.owner, avail as i64);
		}
		(true, new_paras)
	}

	pub fn free_process_blocks(&self, env: &mut dyn DosEnv, owner: u16) {
		let mut seg = MCB_FIRST_SEG;
		for _ in 0..1024 {
			let Some(m) = self.read_mcb(env, seg) else { break };
			if m.owner == owner {
				self.write_mcb(env, seg, m.kind, 0, m.size as i64);
			}
			if m.kind == 0x5A {
				break;
			}
			seg += 1 + m.size as u32;
		}
		self.coalesce_free(env);
	}

	// ---- drives and paths ----

	pub fn mount_drive(&mut self, letter: char, fs: Box<dyn DosFsLike>) {
		let idx = letter.to_ascii_uppercase() as i64 - 65;
		if !(0..=25).contains(&idx) {
			return;
		}
		self.drives.insert(idx as u8, fs);
		self.cwd_by_drive.entry(idx as u8).or_default();
	}

	pub fn unmount_drive(&mut self, letter: char) -> bool {
		let idx = letter.to_ascii_uppercase() as i64 - 65;
		if !(0..=25).contains(&idx) || self.drives.remove(&(idx as u8)).is_none() {
			return false;
		}
		self.cwd_by_drive.remove(&(idx as u8));
		true
	}

	/// findHostProgram's name key: last path part, no drive, no .EXE/.COM, upper case.
	fn host_program_key(path: &str) -> String {
		let p = js_trim(path).replace('/', "\\");
		let mut base = p.rsplit('\\').next().unwrap_or("").to_string();
		let b = base.as_bytes();
		if b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':' {
			base = base[2..].to_string();
		}
		let up = base.to_ascii_uppercase();
		if up.ends_with(".EXE") || up.ends_with(".COM") {
			base.truncate(base.len() - 4);
		}
		js_upper(&base)
	}

	pub fn run_host_program(&mut self, env: &mut dyn DosEnv, path: &str, args: &str) -> Option<u8> {
		let key = Self::host_program_key(path);
		let prog = self.host_programs.get_mut(&key)?;
		let code = prog(js_trim(args), env);
		self.last_exit_code = (code & 0xFF) as u8;
		Some(self.last_exit_code)
	}

	/// resolveDosPath: (drive, normalized path) when the drive is mounted.
	pub fn resolve_dos_path(&self, raw: &str) -> Option<(u8, String)> {
		let p = js_trim(raw).replace('/', "\\");
		let mut drive = self.current_drive as i64;
		let chars: Vec<char> = p.chars().collect();
		let mut rest: String = p.clone();
		if chars.len() >= 2 && chars[1] == ':' {
			let up: Vec<char> = js_upper(&chars[0].to_string()).chars().collect();
			drive = up[0] as i64 - 65;
			rest = chars[2..].iter().collect();
		}
		if !(0..=255).contains(&drive) || !self.drives.contains_key(&(drive as u8)) {
			return None;
		}
		let drive = drive as u8;
		let cwd = self.cwd_by_drive.get(&drive).cloned().unwrap_or_default();
		let combined = if let Some(r) = rest.strip_prefix('\\') {
			r.to_string()
		} else if !cwd.is_empty() {
			format!("{}\\{}", cwd, rest)
		} else {
			rest
		};
		Some((drive, normalize_rel_path(&combined)))
	}

	fn fs(&mut self, drive: u8) -> &mut Box<dyn DosFsLike> {
		self.drives.get_mut(&drive).expect("resolved drive is mounted")
	}

	fn build_env_block(&self, env: &mut dyn DosEnv, prog_path: &str, owner: u16) -> u16 {
		let mut bytes: Vec<u8> = Vec::new();
		for s in ["COMSPEC=C:\\COMMAND.COM", "PATH=C:\\"] {
			bytes.extend_from_slice(s.as_bytes());
			bytes.push(0);
		}
		bytes.push(0);
		bytes.extend_from_slice(&[1, 0]);
		for u in js_upper(prog_path).encode_utf16() {
			bytes.push(u as u8);
		}
		bytes.push(0);
		let paras = div_ceil(bytes.len() as i64, 16).max(16) as u32;
		let (seg, _) = self.allocate_memory(env, paras, owner);
		if seg == 0 {
			return 0;
		}
		let a = (seg as u32) << 4;
		for (i, b) in bytes.iter().enumerate() {
			env.write8(a + i as u32, *b);
		}
		seg
	}

	fn build_psp(&self, env: &mut dyn DosEnv, psp: u16, top: u32, env_seg: u16, parent: u16, tail: &str) {
		let base = (psp as u32) << 4;
		for i in 0..0x100 {
			env.write8(base + i, 0);
		}
		env.write8(base, 0xCD);
		env.write8(base + 1, 0x20);
		env.write16(base + 2, top as u16);
		env.write16(base + 0x16, parent);
		for i in 0..20u32 {
			env.write8(base + 0x18 + i, if i < 5 { i as u8 } else { 0xFF });
		}
		env.write16(base + 0x2C, env_seg);
		env.write16(base + 0x32, 20);
		env.write16(base + 0x34, 0x0018);
		env.write16(base + 0x36, psp);
		env.write8(base + 0x50, 0xCD);
		env.write8(base + 0x51, 0x21);
		env.write8(base + 0x52, 0xCB);
		let t: Vec<u16> = tail.encode_utf16().take(126).collect();
		env.write8(base + 0x80, t.len() as u8);
		for (i, u) in t.iter().enumerate() {
			env.write8(base + 0x81 + i as u32, *u as u8);
		}
		env.write8(base + 0x81 + t.len() as u32, 0x0D);
	}

	/// loadProgram: builds environment and PSP, loads a .COM or MZ image, points the CPU at
	/// it; `as_child` saves the caller for the matching terminate.
	pub fn load_program(&mut self, env: &mut dyn DosEnv, path: &str, args: &str, as_child: bool) -> LoadResult {
		let fail = |code| LoadResult { ok: false, error_code: code, psp_seg: 0 };
		let Some((drive, rel)) = self.resolve_dos_path(path) else { return fail(DOS_ERR_PATH_NOT_FOUND) };
		let Some(bytes) = self.fs(drive).read_file(&rel) else { return fail(DOS_ERR_FILE_NOT_FOUND) };
		let mz = parse_mz_header(&bytes);
		let parent_psp = self.current_psp;
		let saved = as_child.then(|| {
			let mut regs = [0u16; 8];
			let mut sregs = [0u16; 6];
			for (i, r) in regs.iter_mut().enumerate() {
				*r = env.reg32(i) as u16;
			}
			for (i, s) in sregs.iter_mut().enumerate() {
				*s = env.sreg(i);
			}
			SavedParent { regs, sregs, ip: env.ip(), flags: env.flags(), psp_seg: self.current_psp, dta_seg: self.dta_seg, dta_off: self.dta_off, child_psp_seg: 0, child_env_seg: 0 }
		});
		let env_seg = self.build_env_block(env, path, 0xFFFF);
		if env_seg == 0 {
			return fail(DOS_ERR_INSUFFICIENT_MEM);
		}
		let psp: u16;
		if let Some(mz) = mz {
			let header_bytes = mz.header_paras as i64 * 16;
			let mut image = mz.page_count as i64 * 512;
			if mz.last_page_bytes > 0 {
				image = (mz.page_count as i64 - 1) * 512 + mz.last_page_bytes as i64;
			}
			let image = (bytes.len() as i64).min(image) - header_bytes;
			if image < 0 {
				self.free_memory(env, env_seg);
				return fail(DOS_ERR_BAD_FORMAT);
			}
			let image_paras = div_ceil(image, 16);
			let min_paras = 0x10 + image_paras + mz.min_alloc as i64;
			let (_, max_avail) = self.allocate_memory(env, 0xFFFF, 0xFFFF);
			if (max_avail as i64) < min_paras {
				self.free_memory(env, env_seg);
				return fail(DOS_ERR_INSUFFICIENT_MEM);
			}
			let want = if mz.max_alloc == 0xFFFF { max_avail as i64 } else { (max_avail as i64).min(0x10 + image_paras + mz.max_alloc as i64) };
			let (seg, _) = self.allocate_memory(env, want as u32, 0xFFFF);
			psp = seg;
			env.write16((((env_seg as u32).wrapping_sub(1)) << 4) + 1, psp);
			env.write16((((psp as u32).wrapping_sub(1)) << 4) + 1, psp);
			self.build_psp(env, psp, psp as u32 + want as u32, env_seg, parent_psp, args);
			let load_seg = psp.wrapping_add(0x10);
			let load_addr = (load_seg as u32) << 4;
			for i in 0..image as usize {
				env.write8(load_addr + i as u32, bytes[header_bytes as usize + i]);
			}
			for i in 0..mz.reloc_count as usize {
				let r = mz.reloc_table_offset as usize + i * 4;
				if r + 4 > bytes.len() {
					break;
				}
				let target = load_seg.wrapping_add(le16(&bytes, r + 2));
				let off = le16(&bytes, r);
				let orig = env.seg_read16(target, off);
				env.seg_write16(target, off, orig.wrapping_add(load_seg));
			}
			env.set_sreg(S_DS, psp);
			env.set_sreg(S_ES, psp);
			env.set_sreg(S_CS, load_seg.wrapping_add(mz.init_cs));
			env.set_ip(mz.init_ip);
			env.set_sreg(S_SS, load_seg.wrapping_add(mz.init_ss));
			env.set16(SP, mz.init_sp);
			env.set16(AX, 0);
			env.set16(BX, 0);
			env.set16(CX, 0x00FF);
			env.set16(DX, psp);
			let ip = env.ip();
			env.set16(SI, ip);
			let sp = env.r16(SP);
			env.set16(DI, sp);
		} else {
			let (_, max_avail) = self.allocate_memory(env, 0xFFFF, 0xFFFF);
			let need = div_ceil(bytes.len() as i64 + 0x100, 16).max(0x100);
			if (max_avail as i64) < need {
				self.free_memory(env, env_seg);
				return fail(DOS_ERR_INSUFFICIENT_MEM);
			}
			let (seg, _) = self.allocate_memory(env, max_avail as u32, 0xFFFF);
			psp = seg;
			env.write16((((env_seg as u32).wrapping_sub(1)) << 4) + 1, psp);
			env.write16((((psp as u32).wrapping_sub(1)) << 4) + 1, psp);
			self.build_psp(env, psp, psp as u32 + max_avail as u32, env_seg, parent_psp, args);
			let load = ((psp as u32) << 4) + 0x100;
			for (i, b) in bytes.iter().enumerate() {
				env.write8(load + i as u32, *b);
			}
			for s in [S_CS, S_DS, S_ES, S_SS] {
				env.set_sreg(s, psp);
			}
			env.set_ip(0x0100);
			env.set16(SP, 0xFFFE);
			env.seg_write16(psp, 0xFFFE, 0);
			env.set16(AX, 0);
			env.set16(BX, 0);
			env.set16(CX, 0x00FF);
			env.set16(DX, psp);
			env.set16(SI, 0x0100);
			env.set16(DI, 0xFFFE);
		}
		self.current_psp = psp;
		self.dta_seg = psp;
		self.dta_off = 0x0080;
		env.set_halted(false);
		env.set_terminated(false);
		self.terminated = false;
		if let Some(mut s) = saved {
			s.child_psp_seg = psp;
			s.child_env_seg = env_seg;
			self.process_stack.push(s);
		}
		LoadResult { ok: true, error_code: 0, psp_seg: psp }
	}

	fn terminate_process(&mut self, env: &mut dyn DosEnv, code: u8, keep_paras: i64) {
		self.last_exit_code = code;
		let ending = self.current_psp;
		if keep_paras > 0 {
			self.resize_memory(env, ending, keep_paras as u32);
		} else {
			self.free_process_blocks(env, ending);
		}
		if let Some(p) = self.process_stack.pop() {
			for (i, r) in p.regs.iter().enumerate() {
				env.set_reg32(i, *r as u32);
			}
			for (i, s) in p.sregs.iter().enumerate() {
				env.set_sreg(i, *s);
			}
			env.set_ip(p.ip);
			env.set_flags(p.flags);
			self.current_psp = p.psp_seg;
			self.dta_seg = p.dta_seg;
			self.dta_off = p.dta_off;
			env.set_int_carry(false);
			return;
		}
		self.exit_code = self.last_exit_code;
		self.terminated = true;
		env.set_exit_code(self.last_exit_code);
		env.set_terminated(true);
	}

	fn int2f(&mut self, env: &mut dyn DosEnv, ext: Option<&mut DosExtenders>) {
		if let Some(x) = ext {
			if x.handle_int2f(env) {
				return;
			}
		}
		match env.r16(AX) {
			0x1600 | 0x4300 | 0x1680 => env.set_lo8(AX, 0),
			_ => {}
		}
	}

	fn alloc_handle(&mut self, idx: usize) -> Option<u16> {
		for h in 5..self.max_handles {
			if let std::collections::btree_map::Entry::Vacant(e) = self.handles.entry(h) {
				e.insert(idx);
				return Some(h);
			}
		}
		None
	}

	fn write_dta_find_entry(&self, env: &mut dyn DosEnv, st: &DosFileStat) {
		let (seg, off) = (self.dta_seg, self.dta_off);
		env.seg_write8(seg, off.wrapping_add(0x15), st.attributes as u8);
		env.seg_write16(seg, off.wrapping_add(0x16), encode_dos_time(st.mtime));
		env.seg_write16(seg, off.wrapping_add(0x18), encode_dos_date(st.mtime));
		env.seg_write16(seg, off.wrapping_add(0x1A), st.size as u16);
		env.seg_write16(seg, off.wrapping_add(0x1C), (st.size >> 16) as u16);
		let name: Vec<u16> = js_upper(&st.name).encode_utf16().take(12).collect();
		for i in 0..13usize {
			env.seg_write8(seg, off.wrapping_add(0x1E + i as u16), if i < name.len() { name[i] as u8 } else { 0 });
		}
	}
}

/// PcBios.peekBiosKey / popBiosKey over the BDA keyboard ring.
pub fn peek_bios_key(env: &mut dyn DosEnv) -> Option<u16> {
	let head = env.read16(0x41A);
	let tail = env.read16(0x41C);
	if head == tail {
		return None;
	}
	Some(env.read16(0x400 + head as u32))
}

pub fn pop_bios_key(env: &mut dyn DosEnv) -> Option<u16> {
	let start = env.read16(0x480);
	let end = env.read16(0x482);
	let head = env.read16(0x41A);
	let tail = env.read16(0x41C);
	if head == tail {
		return None;
	}
	let word = env.read16(0x400 + head as u32);
	let mut next = head as u32 + 2;
	if next >= end as u32 {
		next = start as u32;
	}
	env.write16(0x41A, next as u16);
	Some(word)
}

/// matchDosWildcard: name and extension matched separately, '*' ends a part, '?' takes
/// one char or none at the end.
pub fn match_dos_wildcard(name: &str, pattern: &str) -> bool {
	let n = js_upper(name);
	let p = js_upper(pattern);
	if p == "*" || p == "*.*" {
		return true;
	}
	let split = |s: &str| -> (Vec<char>, Vec<char>) {
		match s.rfind('.') {
			Some(i) => (s[..i].chars().collect(), s[i + 1..].chars().collect()),
			None => (s.chars().collect(), Vec::new()),
		}
	};
	let part = |st: &[char], pat: &[char]| -> bool {
		let (mut si, mut pi) = (0, 0);
		while pi < pat.len() {
			let pc = pat[pi];
			if pc == '*' {
				return true;
			}
			if pc == '?' {
				if si < st.len() {
					si += 1;
				}
				pi += 1;
				continue;
			}
			if si >= st.len() || st[si] != pc {
				return false;
			}
			si += 1;
			pi += 1;
		}
		si == st.len()
	};
	let (ns, ne) = split(&n);
	let (ps, pe) = split(&p);
	part(&ns, &ps) && part(&ne, &pe)
}

impl DosKernel {
	fn err(env: &mut dyn DosEnv, code: u16) {
		env.set16(AX, code);
		env.set_int_carry(true);
	}

	/// INT 21h, dispatched on AH.
	pub fn int21(&mut self, env: &mut dyn DosEnv, ext: Option<&mut DosExtenders>) {
		let _ = &ext;
		let ah = env.hi8(AX);
		let al = env.lo8(AX);
		let (ds, dx, bx, cx) = (env.sreg(S_DS), env.r16(DX), env.r16(BX), env.r16(CX));
		match ah {
			0x00 => self.terminate_process(env, 0, 0),
			0x01 | 0x07 | 0x08 => {
				let Some(k) = pop_bios_key(env) else {
					let ip = env.ip().wrapping_sub(3);
					env.set_ip(ip);
					env.set_halted(true);
					return;
				};
				if ah == 0x01 {
					env.teletype(k as u8);
				}
				env.set_lo8(AX, k as u8);
			}
			0x02 => {
				let dl = env.lo8(DX);
				env.teletype(dl);
				env.set_lo8(AX, dl);
			}
			0x06 => {
				let dl = env.lo8(DX);
				if dl == 0xFF {
					match pop_bios_key(env) {
						None => {
							env.set_lo8(AX, 0);
							env.set_int_zero(true);
						}
						Some(k) => {
							env.set_lo8(AX, k as u8);
							env.set_int_zero(false);
						}
					}
				} else {
					env.teletype(dl);
					env.set_lo8(AX, dl);
				}
			}
			0x09 => {
				for b in env.read_dollar(ds, dx) {
					env.teletype(b);
				}
				env.set_lo8(AX, 0x24);
			}
			0x0A => {
				let max = env.seg_read8(ds, dx) as i32;
				let mut count = 0i32;
				while count < (max - 1).max(0) {
					let Some(k) = pop_bios_key(env) else { break };
					let ch = k as u8;
					if ch == 0x0D {
						break;
					}
					env.seg_write8(ds, dx.wrapping_add(2 + count as u16), ch);
					env.teletype(ch);
					count += 1;
				}
				env.seg_write8(ds, dx.wrapping_add(1), count as u8);
				env.seg_write8(ds, dx.wrapping_add(2 + count as u16), 0x0D);
			}
			0x0B => {
				let v = if peek_bios_key(env).is_some() { 0xFF } else { 0 };
				env.set_lo8(AX, v);
			}
			0x0C => {
				while pop_bios_key(env).is_some() {}
				if matches!(al, 0x01 | 0x06 | 0x07 | 0x08 | 0x0A) {
					env.set_hi8(AX, al);
					self.int21(env, ext);
				}
			}
			0x0D => {}
			0x0E => {
				let dl = env.lo8(DX);
				if self.drives.contains_key(&dl) {
					self.current_drive = dl;
				}
				env.set_lo8(AX, 26);
			}
			0x19 => env.set_lo8(AX, self.current_drive),
			0x1A => {
				self.dta_seg = ds;
				self.dta_off = dx;
			}
			0x25 => env.set_vector(al, ds, dx),
			0x2A => {
				let p = date_parts(env.now_ms());
				env.set16(CX, p.year as u16);
				env.set_hi8(DX, p.month as u8);
				env.set_lo8(DX, p.day as u8);
				env.set_lo8(AX, p.weekday as u8);
			}
			0x2B | 0x2D => env.set_lo8(AX, 0),
			0x2C => {
				let p = date_parts(env.now_ms());
				env.set_hi8(CX, p.hour as u8);
				env.set_lo8(CX, p.minute as u8);
				env.set_hi8(DX, p.second as u8);
				env.set_lo8(DX, (p.ms / 10) as u8);
			}
			0x2E => self.verify_flag = al != 0,
			0x2F => {
				env.set_sreg(S_ES, self.dta_seg);
				env.set16(BX, self.dta_off);
			}
			0x30 => {
				env.set_lo8(AX, 5);
				env.set_hi8(AX, 0);
				env.set_hi8(BX, 0xFF);
				env.set_lo8(BX, 0);
				env.set16(CX, 0);
			}
			0x33 => match al {
				0x00 => env.set_lo8(DX, self.break_check as u8),
				0x01 => self.break_check = env.lo8(DX) != 0,
				0x05 => env.set_lo8(DX, 3),
				0x06 => {
					env.set_lo8(BX, 5);
					env.set_hi8(BX, 0);
					env.set_lo8(DX, 0);
					env.set_hi8(DX, 0x10);
				}
				_ => {}
			},
			0x35 => {
				let (seg, off) = env.get_vector(al);
				env.set_sreg(S_ES, seg);
				env.set16(BX, off);
			}
			0x36 => {
				let dl = env.lo8(DX);
				let drv = if dl == 0 { self.current_drive as i32 } else { dl as i32 - 1 };
				if drv < 0 || !self.drives.contains_key(&(drv as u8)) {
					env.set16(AX, 0xFFFF);
					return;
				}
				env.set16(AX, 8);
				env.set16(BX, 8192);
				env.set16(CX, 512);
				env.set16(DX, 16384);
			}
			0x39 | 0x3A => {
				let path = env.read_asciiz(ds, dx);
				let ok = match self.resolve_dos_path(&path) {
					Some((d, rel)) => {
						if ah == 0x39 {
							self.fs(d).mkdir(&rel)
						} else {
							self.fs(d).rmdir(&rel)
						}
					}
					None => false,
				};
				if ok {
					env.set_int_carry(false);
				} else {
					Self::err(env, DOS_ERR_PATH_NOT_FOUND);
				}
			}
			0x3B => {
				let path = env.read_asciiz(ds, dx);
				let r = self.resolve_dos_path(&path);
				let dir = r.as_ref().and_then(|(d, rel)| self.drives[d].stat(rel)).map(|st| st.attributes & DOS_ATTR_DIRECTORY != 0).unwrap_or(false);
				match r {
					Some((d, rel)) if dir => {
						self.cwd_by_drive.insert(d, rel);
						env.set_int_carry(false);
					}
					_ => Self::err(env, DOS_ERR_PATH_NOT_FOUND),
				}
			}
			0x3C => {
				let path = env.read_asciiz(ds, dx);
				let Some((d, rel)) = self.resolve_dos_path(&path) else { return Self::err(env, DOS_ERR_PATH_NOT_FOUND) };
				if !self.fs(d).write_file(&rel, &[], Some(cx & 0x3F)) {
					return Self::err(env, DOS_ERR_PATH_NOT_FOUND);
				}
				let f = OpenFile { kind: HandleKind::File, drive: d, rel_path: rel, mode: 2, pos: 0, data: Vec::new(), dirty: true, mtime: env.now_ms() };
				self.open_handle(env, f);
			}
			0x3D => {
				let path = env.read_asciiz(ds, dx);
				let Some((d, rel)) = self.resolve_dos_path(&path) else { return Self::err(env, DOS_ERR_FILE_NOT_FOUND) };
				let data = self.fs(d).read_file(&rel);
				let st = self.fs(d).stat(&rel);
				let (Some(data), Some(st)) = (data, st) else { return Self::err(env, DOS_ERR_FILE_NOT_FOUND) };
				let f = OpenFile { kind: HandleKind::File, drive: d, rel_path: rel, mode: al & 3, pos: 0, data, dirty: false, mtime: st.mtime };
				self.open_handle(env, f);
			}
			0x3E => {
				let Some(&idx) = self.handles.get(&bx) else { return Self::err(env, DOS_ERR_INVALID_HANDLE) };
				let f = self.files[idx].clone().unwrap();
				if f.kind == HandleKind::File {
					if f.dirty {
						if let Some(fs) = self.drives.get_mut(&f.drive) {
							fs.write_file(&f.rel_path, &f.data, None);
						}
					}
					self.handles.remove(&bx);
					self.release_unreferenced(idx);
				}
				env.set_int_carry(false);
			}
			0x3F => {
				let Some(&idx) = self.handles.get(&bx) else { return Self::err(env, DOS_ERR_INVALID_HANDLE) };
				if self.files[idx].as_ref().unwrap().kind == HandleKind::Console {
					let mut read = 0u16;
					while read < cx {
						let Some(k) = pop_bios_key(env) else { break };
						env.seg_write8(ds, dx.wrapping_add(read), k as u8);
						read += 1;
					}
					env.set16(AX, read);
					env.set_int_carry(false);
					return;
				}
				let f = self.files[idx].as_mut().unwrap();
				let avail = (f.data.len() as i64 - f.pos as i64).max(0);
				let n = (cx as i64).min(avail) as usize;
				for i in 0..n {
					env.seg_write8(ds, dx.wrapping_add(i as u16), f.data[f.pos as usize + i]);
				}
				f.pos += n as u64;
				env.set16(AX, n as u16);
				env.set_int_carry(false);
			}
			0x40 => {
				let Some(&idx) = self.handles.get(&bx) else { return Self::err(env, DOS_ERR_INVALID_HANDLE) };
				let f = self.files[idx].as_mut().unwrap();
				if f.kind == HandleKind::Console {
					for i in 0..cx {
						let b = env.seg_read8(ds, dx.wrapping_add(i));
						env.teletype(b);
					}
					env.set16(AX, cx);
					env.set_int_carry(false);
					return;
				}
				if f.mode == 0 {
					return Self::err(env, DOS_ERR_ACCESS_DENIED);
				}
				if cx == 0 {
					let keep = (f.pos as usize).min(f.data.len());
					f.data.truncate(keep);
					f.dirty = true;
					let (d, rel, data) = (f.drive, f.rel_path.clone(), f.data.clone());
					if let Some(fs) = self.drives.get_mut(&d) {
						fs.write_file(&rel, &data, None);
					}
					env.set16(AX, 0);
					env.set_int_carry(false);
					return;
				}
				let end = f.pos as usize + cx as usize;
				if end > f.data.len() {
					f.data.resize(end, 0);
				}
				for i in 0..cx as usize {
					f.data[f.pos as usize + i] = env.seg_read8(ds, dx.wrapping_add(i as u16));
				}
				f.pos = end as u64;
				f.dirty = true;
				f.mtime = env.now_ms();
				let (d, rel, data) = (f.drive, f.rel_path.clone(), f.data.clone());
				if let Some(fs) = self.drives.get_mut(&d) {
					fs.write_file(&rel, &data, None);
				}
				env.set16(AX, cx);
				env.set_int_carry(false);
			}
			0x41 => {
				let path = env.read_asciiz(ds, dx);
				let ok = match self.resolve_dos_path(&path) {
					Some((d, rel)) => self.fs(d).delete_file(&rel),
					None => false,
				};
				if ok {
					env.set_int_carry(false);
				} else {
					Self::err(env, DOS_ERR_FILE_NOT_FOUND);
				}
			}
			0x42 => {
				let Some(f) = self.file(bx) else { return Self::err(env, DOS_ERR_INVALID_HANDLE) };
				let raw = (((cx as u32) << 16) | dx as u32) as i32 as i64;
				let new = match al {
					0 => raw,
					1 => f.pos as i64 + raw,
					2 => f.data.len() as i64 + raw,
					_ => return Self::err(env, DOS_ERR_INVALID_FUNC),
				}
				.max(0);
				f.pos = new as u64;
				env.set16(DX, (new >> 16) as u16);
				env.set16(AX, new as u16);
				env.set_int_carry(false);
			}
			0x43 => {
				let path = env.read_asciiz(ds, dx);
				let Some((d, rel)) = self.resolve_dos_path(&path) else { return Self::err(env, DOS_ERR_FILE_NOT_FOUND) };
				match al {
					0 => match self.fs(d).stat(&rel) {
						Some(st) => {
							env.set16(CX, st.attributes);
							env.set_int_carry(false);
						}
						None => Self::err(env, DOS_ERR_FILE_NOT_FOUND),
					},
					1 => {
						if self.fs(d).set_attributes(&rel, cx) {
							env.set_int_carry(false);
						} else {
							Self::err(env, DOS_ERR_FILE_NOT_FOUND);
						}
					}
					_ => Self::err(env, DOS_ERR_INVALID_FUNC),
				}
			}
			0x44 => match al {
				0x00 => {
					let Some(f) = self.file(bx) else { return Self::err(env, DOS_ERR_INVALID_HANDLE) };
					let v = if f.kind == HandleKind::Console { 0x0083 } else { (f.drive & 0x3F) as u16 };
					env.set16(DX, v);
					env.set_int_carry(false);
				}
				0x08 => {
					let bl = env.lo8(BX);
					let drv = if bl == 0 { self.current_drive as i32 } else { bl as i32 - 1 };
					if drv < 0 || !self.drives.contains_key(&(drv as u8)) {
						return Self::err(env, DOS_ERR_INVALID_DRIVE);
					}
					env.set16(AX, if drv < 2 { 0 } else { 1 });
					env.set_int_carry(false);
				}
				0x09 => {
					env.set16(DX, 0);
					env.set_int_carry(false);
				}
				_ => {
					env.set16(AX, 0);
					env.set_int_carry(false);
				}
			},
			0x45 => {
				let Some(&idx) = self.handles.get(&bx) else { return Self::err(env, DOS_ERR_INVALID_HANDLE) };
				match self.alloc_handle(idx) {
					Some(h) => {
						env.set16(AX, h);
						env.set_int_carry(false);
					}
					None => Self::err(env, DOS_ERR_TOO_MANY_FILES),
				}
			}
			0x46 => {
				let Some(&idx) = self.handles.get(&bx) else { return Self::err(env, DOS_ERR_INVALID_HANDLE) };
				if let Some(old) = self.handles.insert(cx, idx) {
					if old != idx {
						self.release_unreferenced(old);
					}
				}
				env.set_int_carry(false);
			}
			0x47 => {
				let dl = env.lo8(DX);
				let drv = if dl == 0 { self.current_drive as i32 } else { dl as i32 - 1 };
				if drv < 0 || !self.drives.contains_key(&(drv as u8)) {
					return Self::err(env, DOS_ERR_INVALID_DRIVE);
				}
				let cwd: Vec<u16> = self.cwd_by_drive.get(&(drv as u8)).cloned().unwrap_or_default().replace('/', "\\").encode_utf16().collect();
				let si = env.r16(SI);
				for (i, u) in cwd.iter().enumerate().take(63) {
					env.seg_write8(ds, si.wrapping_add(i as u16), *u as u8);
				}
				env.seg_write8(ds, si.wrapping_add(cwd.len().min(63) as u16), 0);
				env.set16(AX, 0x0100);
				env.set_int_carry(false);
			}
			0x48 => {
				let (seg, max) = self.allocate_memory(env, bx as u32, self.current_psp);
				if seg == 0 {
					env.set16(AX, DOS_ERR_INSUFFICIENT_MEM);
					env.set16(BX, max);
					env.set_int_carry(true);
				} else {
					env.set16(AX, seg);
					env.set_int_carry(false);
				}
			}
			0x49 => {
				let es = env.sreg(S_ES);
				if self.free_memory(env, es) {
					env.set_int_carry(false);
				} else {
					Self::err(env, DOS_ERR_INVALID_BLOCK);
				}
			}
			0x4A => {
				let es = env.sreg(S_ES);
				let (ok, max) = self.resize_memory(env, es, bx as u32);
				if ok {
					env.set_int_carry(false);
				} else {
					env.set16(AX, DOS_ERR_INSUFFICIENT_MEM);
					env.set16(BX, max as u16);
					env.set_int_carry(true);
				}
			}
			0x4B => self.exec(env, al, ds, dx, bx),
			0x4C => self.terminate_process(env, al, 0),
			0x4D => env.set16(AX, self.last_exit_code as u16),
			0x4E => {
				let raw = env.read_asciiz(ds, dx);
				let Some((d, rel)) = self.resolve_dos_path(&raw) else { return Self::err(env, DOS_ERR_FILE_NOT_FOUND) };
				let dir = parent_dir_of(&rel).to_string();
				let pat = match base_name_of(&rel) {
					"" => "*.*".to_string(),
					b => b.to_string(),
				};
				let Some(entries) = self.fs(d).list_dir(&dir) else { return Self::err(env, DOS_ERR_PATH_NOT_FOUND) };
				let mask = cx & 0xFF;
				let matched: Vec<DosFileStat> = entries
					.into_iter()
					.filter(|e| {
						for bit in [DOS_ATTR_DIRECTORY, DOS_ATTR_HIDDEN, DOS_ATTR_SYSTEM] {
							if e.attributes & bit != 0 && mask & bit == 0 {
								return false;
							}
						}
						match_dos_wildcard(&e.name, &pat)
					})
					.collect();
				if matched.is_empty() {
					self.find_state = None;
					return Self::err(env, DOS_ERR_NO_MORE_FILES);
				}
				self.write_dta_find_entry(env, &matched[0]);
				self.find_state = Some(FindState { results: matched, index: 1 });
				env.set16(AX, 0);
				env.set_int_carry(false);
			}
			0x4F => {
				let next = match &mut self.find_state {
					Some(fs) if fs.index < fs.results.len() => {
						fs.index += 1;
						Some(fs.results[fs.index - 1].clone())
					}
					_ => None,
				};
				let Some(e) = next else {
					self.find_state = None;
					return Self::err(env, DOS_ERR_NO_MORE_FILES);
				};
				self.write_dta_find_entry(env, &e);
				env.set16(AX, 0);
				env.set_int_carry(false);
			}
			0x50 => self.current_psp = bx,
			0x51 | 0x62 => env.set16(BX, self.current_psp),
			0x56 => {
				let old = env.read_asciiz(ds, dx);
				let es = env.sreg(S_ES);
				let di = env.r16(DI);
				let new = env.read_asciiz(es, di);
				let ok = match (self.resolve_dos_path(&old), self.resolve_dos_path(&new)) {
					(Some((d1, r1)), Some((d2, r2))) if d1 == d2 => self.fs(d1).rename(&r1, &r2),
					_ => false,
				};
				if ok {
					env.set_int_carry(false);
				} else {
					Self::err(env, DOS_ERR_FILE_NOT_FOUND);
				}
			}
			0x57 => {
				let Some(f) = self.file(bx) else { return Self::err(env, DOS_ERR_INVALID_HANDLE) };
				let mtime = f.mtime;
				match al {
					0 => {
						env.set16(CX, encode_dos_time(mtime));
						env.set16(DX, encode_dos_date(mtime));
						env.set_int_carry(false);
					}
					1 => env.set_int_carry(false),
					_ => Self::err(env, DOS_ERR_INVALID_FUNC),
				}
			}
			0x58 => match al {
				0 => {
					env.set16(AX, self.alloc_strategy);
					env.set_int_carry(false);
				}
				1 => {
					self.alloc_strategy = bx & 3;
					env.set_int_carry(false);
				}
				_ => Self::err(env, DOS_ERR_INVALID_FUNC),
			},
			0x67 => {
				self.max_handles = bx.clamp(20, 255);
				env.set_int_carry(false);
			}
			_ => {
				env.set_lo8(AX, 0);
				env.set_int_carry(false);
			}
		}
	}

	fn open_handle(&mut self, env: &mut dyn DosEnv, f: OpenFile) {
		let idx = self.new_file(f);
		match self.alloc_handle(idx) {
			Some(h) => {
				env.set16(AX, h);
				env.set_int_carry(false);
			}
			None => {
				self.files[idx] = None;
				Self::err(env, DOS_ERR_TOO_MANY_FILES);
			}
		}
	}

	fn exec(&mut self, env: &mut dyn DosEnv, al: u8, ds: u16, dx: u16, bx: u16) {
		if al != 0 {
			return Self::err(env, DOS_ERR_INVALID_FUNC);
		}
		let filename = env.read_asciiz(ds, dx);
		let es = env.sreg(S_ES);
		let cmd_off = env.seg_read16(es, bx.wrapping_add(2));
		let cmd_seg = env.seg_read16(es, bx.wrapping_add(4));
		let mut args = String::new();
		if cmd_seg != 0 || cmd_off != 0 {
			let len = env.seg_read8(cmd_seg, cmd_off);
			for i in 0..(len as u16).min(126) {
				args.push(env.seg_read8(cmd_seg, cmd_off.wrapping_add(1 + i)) as char);
			}
		}
		if self.run_host_program(env, &filename, &args).is_some() {
			env.set16(AX, 0);
			env.set_int_carry(false);
			return;
		}
		let r = self.load_program(env, &filename, &args, true);
		if !r.ok {
			return Self::err(env, r.error_code);
		}
		// a fake frame for the IRET at the end of the INT 21h stub, which then lands on the
		// child's entry point instead of popping the child's stack
		let flags = env.flags();
		env.push16(flags);
		let cs = env.sreg(S_CS);
		env.push16(cs);
		let ip = env.ip();
		env.push16(ip);
		let (seg, off) = env.get_vector(0x21);
		env.set_sreg(S_CS, seg);
		env.set_ip(off.wrapping_add(3));
	}

	/// Kernel state in the shape of tests/ts/dos_trace.mjs kernelState().
	pub fn export_state(&self, env: &mut dyn DosEnv) -> Value {
		let mut mcb = Vec::new();
		let mut seg = MCB_FIRST_SEG;
		for _ in 0..1024 {
			let Some(m) = self.read_mcb(env, seg) else { break };
			mcb.push(json!([seg, m.kind, m.owner, m.size]));
			if m.kind == 0x5A {
				break;
			}
			seg += 1 + m.size as u32;
		}
		let handles: Vec<Value> = self
			.handles
			.iter()
			.map(|(h, &i)| {
				let f = self.files[i].as_ref().unwrap();
				json!([h, {
					"kind": if f.kind == HandleKind::Console { "console" } else { "file" },
					"drive": f.drive, "relPath": f.rel_path, "mode": f.mode, "pos": f.pos,
					"size": f.data.len(), "fnv": fnv(&f.data), "dirty": f.dirty, "mtime": f.mtime,
				}])
			})
			.collect();
		let stack: Vec<Value> = self
			.process_stack
			.iter()
			.map(|p| json!({"regs": p.regs, "sregs": p.sregs, "ip": p.ip, "flags": p.flags, "pspSeg": p.psp_seg, "dtaSeg": p.dta_seg, "dtaOff": p.dta_off, "childPspSeg": p.child_psp_seg, "childEnvSeg": p.child_env_seg}))
			.collect();
		let find = self.find_state.as_ref().map(|f| json!({"names": f.results.iter().map(|r| r.name.clone()).collect::<Vec<_>>(), "index": f.index}));
		json!({
			"currentDrive": self.current_drive,
			"currentPsp": self.current_psp,
			"dtaSeg": self.dta_seg,
			"dtaOff": self.dta_off,
			"allocStrategy": self.alloc_strategy,
			"lastExitCode": self.last_exit_code,
			"verifyFlag": self.verify_flag,
			"breakCheck": self.break_check,
			"maxHandles": self.max_handles,
			"cwd": self.cwd_by_drive.iter().map(|(d, c)| json!([d, c])).collect::<Vec<_>>(),
			"drives": self.drives.iter().map(|(d, fs)| json!([d, fs.export_state()])).collect::<Vec<_>>(),
			"handles": handles,
			"processStack": stack,
			"findState": find,
			"mcb": mcb,
		})
	}
}

// ---- the native machine as a DosEnv ----

/// DosEnv over the native machine: vibe-cpu registers, `Hw` memory through the `Bus`
/// decode (A20, VGA, read-only ROM, SVGA), the EMS page frame when one is installed, and
/// the BIOS teletype.
pub struct CpuEnv<'a> {
	pub cpu: &'a mut vibe_cpu::Cpu,
	pub hw: &'a mut crate::machine::Hw,
	pub bios: &'a mut crate::bios::Bios,
	pub ems: Option<crate::dos_extenders::EmsFrame>,
}

impl CpuEnv<'_> {
	fn masked(&self, a: u32) -> u32 {
		if self.hw.chip.a20 { a } else { a & 0xFFEF_FFFF }
	}

	fn frame(&self, a: u32) -> Option<&crate::dos_extenders::EmsFrame> {
		self.ems.as_ref().filter(|f| f.lock().map(|s| s.owns(a)).unwrap_or(false))
	}
}

impl DosEnv for CpuEnv<'_> {
	fn reg32(&self, i: usize) -> u32 {
		self.cpu.gpr[i] as u32
	}
	fn set_reg32(&mut self, i: usize, v: u32) {
		self.cpu.gpr[i] = v as u64;
	}
	fn sreg(&self, i: usize) -> u16 {
		self.cpu.seg[i].selector
	}
	fn set_sreg(&mut self, i: usize, v: u16) {
		// the kernel runs in real or V86 mode, where the base follows the selector
		self.cpu.seg[i].selector = v;
		self.cpu.seg[i].base = (v as u64) << 4;
	}
	fn ip(&self) -> u16 {
		self.cpu.rip as u16
	}
	fn set_ip(&mut self, v: u16) {
		self.cpu.rip = v as u64;
	}
	fn eflags(&self) -> u32 {
		self.cpu.rflags as u32
	}
	fn set_eflags(&mut self, v: u32) {
		self.cpu.rflags = (self.cpu.rflags & !0xFFFF_FFFF) | v as u64;
	}
	fn set_halted(&mut self, on: bool) {
		self.cpu.sys.halted = on;
	}
	fn read8(&mut self, addr: u32) -> u8 {
		let a = self.masked(addr);
		if let Some(f) = self.frame(a) {
			return f.lock().map(|s| s.frame_read(a - crate::dos_extenders::EMS_PAGE_FRAME_PHYS)).unwrap_or(0xFF);
		}
		let mut b = [0u8];
		vibe_cpu::Bus::read(self.hw, addr as u64, &mut b);
		b[0]
	}
	fn write8(&mut self, addr: u32, v: u8) {
		let a = self.masked(addr);
		if let Some(f) = self.frame(a) {
			if let Ok(mut s) = f.lock() {
				s.frame_write(a - crate::dos_extenders::EMS_PAGE_FRAME_PHYS, v);
			}
			return;
		}
		vibe_cpu::Bus::write(self.hw, addr as u64, &[v]);
	}
	fn write_rom8(&mut self, addr: u32, v: u8) {
		let a = (addr & 0xFFFFF) as usize;
		if a < self.hw.ram.len() {
			self.hw.ram[a] = v;
		}
	}
	fn a20(&self) -> bool {
		self.hw.chip.a20
	}
	fn set_a20(&mut self, on: bool) {
		self.hw.chip.a20 = on;
	}
	fn ram_size(&self) -> u32 {
		self.hw.ram.len() as u32
	}
	fn teletype(&mut self, ch: u8) {
		self.bios.teletype(self.hw, ch);
	}
	fn now_ms(&self) -> i64 {
		system_now_ms()
	}
}
