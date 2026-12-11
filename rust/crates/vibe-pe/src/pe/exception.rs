//! Exception directory (.pdata) and x64 unwind data (.xdata).
//!
//! x64 RUNTIME_FUNCTION and UNWIND_INFO follow Microsoft's "x64 exception handling"
//! documentation; ARM64 and ARMNT entries follow "ARM64 exception handling" and "ARM
//! exception handling" (packed and .xdata forms, decoded to function extents only).

use super::loadconfig::ChpeMetadata;
use super::{machine, HybridKind, PeImage, DIR_EXCEPTION};

const MAX_ENTRIES: u32 = 1 << 21;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExceptionFormat {
	/// AMD64 RUNTIME_FUNCTION, 12 bytes.
	X64,
	/// ARM64 IMAGE_ARM64_RUNTIME_FUNCTION_ENTRY, 8 bytes.
	Arm64,
	/// ARMNT (Thumb-2) IMAGE_ARM_RUNTIME_FUNCTION_ENTRY, 8 bytes.
	ArmNt,
}

impl ExceptionFormat {
	pub fn name(self) -> &'static str {
		match self {
			ExceptionFormat::X64 => "x64",
			ExceptionFormat::Arm64 => "arm64",
			ExceptionFormat::ArmNt => "armnt",
		}
	}
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct RuntimeFunction {
	pub begin: u32,
	/// Exclusive end RVA (x64 stores it; ARM forms compute it from the function length,
	/// 0 when the .xdata record is unreadable).
	pub end: u32,
	/// x64: UNWIND_INFO RVA (bit 0 set means it points at another RUNTIME_FUNCTION).
	/// ARM64/ARMNT: the raw UnwindData word (low two bits: 0 = .xdata RVA, 1-2 = packed).
	pub unwind: u32,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct UnwindCode {
	pub code_offset: u8,
	pub op: u8,
	pub op_info: u8,
	/// Decoded operand: allocation size for ALLOC_*, stack offset for SAVE_*, 0 otherwise.
	pub value: u32,
}

pub const UWOP_PUSH_NONVOL: u8 = 0;
pub const UWOP_ALLOC_LARGE: u8 = 1;
pub const UWOP_ALLOC_SMALL: u8 = 2;
pub const UWOP_SET_FPREG: u8 = 3;
pub const UWOP_SAVE_NONVOL: u8 = 4;
pub const UWOP_SAVE_NONVOL_FAR: u8 = 5;
pub const UWOP_EPILOG: u8 = 6;
pub const UWOP_SPARE_CODE: u8 = 7;
pub const UWOP_SAVE_XMM128: u8 = 8;
pub const UWOP_SAVE_XMM128_FAR: u8 = 9;
pub const UWOP_PUSH_MACHFRAME: u8 = 10;

pub const UNW_FLAG_EHANDLER: u8 = 1;
pub const UNW_FLAG_UHANDLER: u8 = 2;
pub const UNW_FLAG_CHAININFO: u8 = 4;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct UnwindInfo {
	pub rva: u32,
	pub version: u8,
	pub flags: u8,
	pub size_of_prolog: u8,
	pub count_of_codes: u8,
	pub frame_register: u8,
	/// Scaled offset (multiply by 16 for bytes).
	pub frame_offset: u8,
	pub codes: Vec<UnwindCode>,
	/// Language-specific handler RVA (EHANDLER or UHANDLER flag).
	pub handler: Option<u32>,
	/// RVA of the handler data that follows the handler RVA.
	pub handler_data: Option<u32>,
	/// The parent function of a chained unwind record (CHAININFO flag).
	pub chained: Option<RuntimeFunction>,
	/// The code array or trailer ran past mapped memory.
	pub truncated: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ExceptionTable {
	pub format: Option<ExceptionFormat>,
	pub functions: Vec<RuntimeFunction>,
	/// Decoded x64 unwind records, sorted by RVA, one per distinct UNWIND_INFO.
	pub unwind: Vec<UnwindInfo>,
	/// ARM64EC/ARM64X: x64 RUNTIME_FUNCTIONs for the AMD64 code ranges (ExtraRFETable).
	pub extra_x64: Vec<RuntimeFunction>,
}

impl ExceptionTable {
	pub fn unwind_at(&self, rva: u32) -> Option<&UnwindInfo> {
		self.unwind.binary_search_by_key(&rva, |u| u.rva).ok().map(|i| &self.unwind[i])
	}
	/// The function containing `rva`, for sorted tables (binary search, as RtlLookupFunctionEntry does).
	pub fn lookup(&self, rva: u32) -> Option<&RuntimeFunction> {
		let i = self.functions.partition_point(|f| f.begin <= rva);
		let f = self.functions.get(i.checked_sub(1)?)?;
		(rva < f.end || f.end == 0).then_some(f)
	}
}

fn slots(op: u8, info: u8) -> usize {
	match op {
		UWOP_ALLOC_LARGE => {
			if info == 0 {
				2
			} else {
				3
			}
		}
		UWOP_SAVE_NONVOL | UWOP_SAVE_XMM128 | UWOP_EPILOG => 2,
		UWOP_SAVE_NONVOL_FAR | UWOP_SAVE_XMM128_FAR | UWOP_SPARE_CODE => 3,
		_ => 1,
	}
}

pub fn parse_unwind_info(img: &PeImage<'_>, rva: u32) -> Option<UnwindInfo> {
	let mut h = [0u8; 4];
	if !img.read_into(rva, &mut h) {
		return None;
	}
	let mut u = UnwindInfo {
		rva,
		version: h[0] & 7,
		flags: h[0] >> 3,
		size_of_prolog: h[1],
		count_of_codes: h[2],
		frame_register: h[3] & 0xf,
		frame_offset: h[3] >> 4,
		..Default::default()
	};
	let n = u.count_of_codes as usize;
	let Some(raw) = img.bytes_rva(rva + 4, n * 2) else {
		u.truncated = true;
		return Some(u);
	};
	let slot = |i: usize| u16::from_le_bytes([raw[i * 2], raw[i * 2 + 1]]);
	let mut i = 0;
	while i < n {
		let s = slot(i);
		let code_offset = s as u8;
		let op = ((s >> 8) & 0xf) as u8;
		let op_info = (s >> 12) as u8;
		let used = slots(op, op_info);
		if i + used > n {
			u.truncated = true;
			break;
		}
		let value = match op {
			UWOP_ALLOC_LARGE if op_info == 0 => slot(i + 1) as u32 * 8,
			UWOP_ALLOC_LARGE => slot(i + 1) as u32 | ((slot(i + 2) as u32) << 16),
			UWOP_ALLOC_SMALL => op_info as u32 * 8 + 8,
			UWOP_SAVE_NONVOL => slot(i + 1) as u32 * 8,
			UWOP_SAVE_XMM128 => slot(i + 1) as u32 * 16,
			UWOP_SAVE_NONVOL_FAR | UWOP_SAVE_XMM128_FAR => slot(i + 1) as u32 | ((slot(i + 2) as u32) << 16),
			UWOP_EPILOG => slot(i + 1) as u32,
			_ => 0,
		};
		u.codes.push(UnwindCode { code_offset, op, op_info, value });
		i += used;
	}
	// the code array is padded to an even number of slots
	let trailer = rva as u64 + 4 + (((n + 1) & !1) * 2) as u64;
	if trailer <= u32::MAX as u64 {
		let t = trailer as u32;
		if u.flags & UNW_FLAG_CHAININFO != 0 {
			match (img.read_u32(t), img.read_u32(t.wrapping_add(4)), img.read_u32(t.wrapping_add(8))) {
				(Some(begin), Some(end), Some(unwind)) => u.chained = Some(RuntimeFunction { begin, end, unwind }),
				_ => u.truncated = true,
			}
		} else if u.flags & (UNW_FLAG_EHANDLER | UNW_FLAG_UHANDLER) != 0 {
			match img.read_u32(t) {
				Some(h) => {
					u.handler = Some(h);
					u.handler_data = Some(t.wrapping_add(4));
				}
				None => u.truncated = true,
			}
		}
	}
	Some(u)
}

fn read_x64_table(img: &PeImage<'_>, rva: u32, size: u32) -> Vec<RuntimeFunction> {
	let n = (size / 12).min(MAX_ENTRIES);
	let mut out = Vec::with_capacity(n as usize);
	if let Some(b) = img.bytes_rva(rva, n as usize * 12) {
		for c in b.chunks_exact(12) {
			let d = |o: usize| u32::from_le_bytes([c[o], c[o + 1], c[o + 2], c[o + 3]]);
			out.push(RuntimeFunction { begin: d(0), end: d(4), unwind: d(8) });
		}
		return out;
	}
	for i in 0..n {
		let at = rva.wrapping_add(i * 12);
		let (Some(b), Some(e), Some(u)) = (img.read_u32(at), img.read_u32(at.wrapping_add(4)), img.read_u32(at.wrapping_add(8))) else { break };
		out.push(RuntimeFunction { begin: b, end: e, unwind: u });
	}
	out
}

fn read_arm_table(img: &PeImage<'_>, rva: u32, size: u32, arm64: bool) -> Vec<RuntimeFunction> {
	let n = (size / 8).min(MAX_ENTRIES);
	let mut out = Vec::with_capacity(n as usize);
	for i in 0..n {
		let at = rva.wrapping_add(i * 8);
		let (Some(begin), Some(unwind)) = (img.read_u32(at), img.read_u32(at.wrapping_add(4))) else { break };
		let start = if arm64 { begin } else { begin & !1 };
		let len = match unwind & 3 {
			0 => img.read_u32(unwind).map(|w| if arm64 { (w & 0x3ffff) * 4 } else { (w & 0x3ffff) * 2 }),
			_ => Some(if arm64 { ((unwind >> 2) & 0x7ff) * 4 } else { ((unwind >> 2) & 0x7ff) * 2 }),
		};
		let end = len.map(|l| start.wrapping_add(l)).unwrap_or(0);
		out.push(RuntimeFunction { begin: start, end, unwind });
	}
	out
}

/// Unwind codes decoded per table: 2M distinct records of 255 codes each would be gigabytes.
const MAX_TOTAL_CODES: usize = 1 << 22;

fn decode_unwind(img: &PeImage<'_>, funcs: &[RuntimeFunction]) -> Vec<UnwindInfo> {
	let mut rvas: Vec<u32> = funcs.iter().filter(|f| f.unwind & 1 == 0 && f.unwind != 0).map(|f| f.unwind).collect();
	rvas.sort_unstable();
	rvas.dedup();
	let mut budget = MAX_TOTAL_CODES;
	let mut out = Vec::new();
	for r in rvas {
		if budget == 0 {
			break;
		}
		if let Some(u) = parse_unwind_info(img, r) {
			budget = budget.saturating_sub(u.codes.len().max(1));
			out.push(u);
		}
	}
	out
}

pub fn parse_exceptions(img: &PeImage<'_>, unwind: bool) -> Option<ExceptionTable> {
	let dir = img.directory(DIR_EXCEPTION);
	let chpe: Option<&ChpeMetadata> = img.chpe.as_ref().filter(|c| c.arm64ec);
	if dir.is_none() && chpe.is_none_or(|c| c.extra_rfe_table == 0) {
		return None;
	}
	// ARM64EC images keep ARM64 entries in .pdata even under the AMD64 machine type
	let format = match (img.coff.machine, img.hybrid) {
		(_, Some(HybridKind::Arm64ec | HybridKind::Arm64ecAmd64 | HybridKind::Arm64x)) => Some(ExceptionFormat::Arm64),
		(machine::AMD64, _) => Some(ExceptionFormat::X64),
		(machine::ARM64 | machine::ARM64EC | machine::ARM64X, _) => Some(ExceptionFormat::Arm64),
		(machine::ARMNT | machine::ARM | machine::THUMB, _) => Some(ExceptionFormat::ArmNt),
		_ => None,
	};
	let mut t = ExceptionTable { format, ..Default::default() };
	if let Some(d) = dir {
		t.functions = match format {
			Some(ExceptionFormat::X64) => read_x64_table(img, d.virtual_address, d.size),
			Some(ExceptionFormat::Arm64) => read_arm_table(img, d.virtual_address, d.size, true),
			Some(ExceptionFormat::ArmNt) => read_arm_table(img, d.virtual_address, d.size, false),
			None => Vec::new(),
		};
	}
	if let Some(c) = chpe
		&& c.extra_rfe_table != 0
	{
		t.extra_x64 = read_x64_table(img, c.extra_rfe_table, c.extra_rfe_table_size);
	}
	if unwind {
		if format == Some(ExceptionFormat::X64) {
			t.unwind = decode_unwind(img, &t.functions);
		} else if !t.extra_x64.is_empty() {
			t.unwind = decode_unwind(img, &t.extra_x64);
		}
	}
	Some(t)
}
