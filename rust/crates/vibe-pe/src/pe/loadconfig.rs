//! Load configuration directory (IMAGE_LOAD_CONFIG_DIRECTORY32/64) with the tables it
//! points at: SafeSEH handlers, CFG function table, address-taken IAT, long jump and EH
//! continuation targets, the dynamic value relocation table, and the CHPE / ARM64EC
//! metadata of hybrid images.

use super::{machine, PeImage, DIR_LOAD_CONFIG};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum K {
	U16,
	U32,
	Ptr,
}

/// Field order and widths from winnt.h; pointer-sized fields are 4 bytes in PE32 and 8 in
/// PE32+. The structure has no padding in either layout.
const FIELDS: &[(&str, K)] = &[
	("size", K::U32),
	("timeDateStamp", K::U32),
	("majorVersion", K::U16),
	("minorVersion", K::U16),
	("globalFlagsClear", K::U32),
	("globalFlagsSet", K::U32),
	("criticalSectionDefaultTimeout", K::U32),
	("deCommitFreeBlockThreshold", K::Ptr),
	("deCommitTotalFreeThreshold", K::Ptr),
	("lockPrefixTable", K::Ptr),
	("maximumAllocationSize", K::Ptr),
	("virtualMemoryThreshold", K::Ptr),
	("processAffinityMask", K::Ptr),
	("processHeapFlags", K::U32),
	("csdVersion", K::U16),
	("dependentLoadFlags", K::U16),
	("editList", K::Ptr),
	("securityCookie", K::Ptr),
	("seHandlerTable", K::Ptr),
	("seHandlerCount", K::Ptr),
	("guardCfCheckFunctionPointer", K::Ptr),
	("guardCfDispatchFunctionPointer", K::Ptr),
	("guardCfFunctionTable", K::Ptr),
	("guardCfFunctionCount", K::Ptr),
	("guardFlags", K::U32),
	("codeIntegrityFlags", K::U16),
	("codeIntegrityCatalog", K::U16),
	("codeIntegrityCatalogOffset", K::U32),
	("codeIntegrityReserved", K::U32),
	("guardAddressTakenIatEntryTable", K::Ptr),
	("guardAddressTakenIatEntryCount", K::Ptr),
	("guardLongJumpTargetTable", K::Ptr),
	("guardLongJumpTargetCount", K::Ptr),
	("dynamicValueRelocTable", K::Ptr),
	("chpeMetadataPointer", K::Ptr),
	("guardRfFailureRoutine", K::Ptr),
	("guardRfFailureRoutineFunctionPointer", K::Ptr),
	("dynamicValueRelocTableOffset", K::U32),
	("dynamicValueRelocTableSection", K::U16),
	("reserved2", K::U16),
	("guardRfVerifyStackPointerFunctionPointer", K::Ptr),
	("hotPatchTableOffset", K::U32),
	("reserved3", K::U32),
	("enclaveConfigurationPointer", K::Ptr),
	("volatileMetadataPointer", K::Ptr),
	("guardEhContinuationTable", K::Ptr),
	("guardEhContinuationCount", K::Ptr),
	("guardXfgCheckFunctionPointer", K::Ptr),
	("guardXfgDispatchFunctionPointer", K::Ptr),
	("guardXfgTableDispatchFunctionPointer", K::Ptr),
	("castGuardOsDeterminedFailureMode", K::Ptr),
	("guardMemcpyFunctionPointer", K::Ptr),
	("umaFunctionPointers", K::Ptr),
];

pub const GUARD_CF_INSTRUMENTED: u32 = 0x0000_0100;
pub const GUARD_CFW_INSTRUMENTED: u32 = 0x0000_0200;
pub const GUARD_CF_FUNCTION_TABLE_PRESENT: u32 = 0x0000_0400;
pub const GUARD_SECURITY_COOKIE_UNUSED: u32 = 0x0000_0800;
pub const GUARD_PROTECT_DELAYLOAD_IAT: u32 = 0x0000_1000;
pub const GUARD_DELAYLOAD_IAT_IN_ITS_OWN_SECTION: u32 = 0x0000_2000;
pub const GUARD_CF_EXPORT_SUPPRESSION_INFO_PRESENT: u32 = 0x0000_4000;
pub const GUARD_CF_ENABLE_EXPORT_SUPPRESSION: u32 = 0x0000_8000;
pub const GUARD_CF_LONGJUMP_TABLE_PRESENT: u32 = 0x0001_0000;
pub const GUARD_RF_INSTRUMENTED: u32 = 0x0002_0000;
pub const GUARD_EH_CONTINUATION_TABLE_PRESENT: u32 = 0x0040_0000;
pub const GUARD_XFG_ENABLED: u32 = 0x0080_0000;

const MAX_TABLE: u64 = 1 << 22;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct GuardEntry {
	pub rva: u32,
	/// The metadata byte that follows the RVA when the stride is above 4 (0 otherwise).
	pub flags: u8,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct DynamicRelocation {
	/// IMAGE_DYNAMIC_RELOCATION_* symbol (1 RF prologue, 2 RF epilogue, 3 import control
	/// transfer, 4 indirect control transfer, 5 switchable branch, 6 ARM64X, ...).
	pub symbol: u64,
	pub size: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LoadConfig {
	/// Every field the structure's Size covers, in winnt.h order, by camelCase name.
	pub fields: Vec<(&'static str, u64)>,
	pub size: u32,
	pub security_cookie: u64,
	pub guard_flags: u32,
	pub chpe_metadata_pointer: u64,
	/// SafeSEH handler RVAs (PE32).
	pub se_handlers: Vec<u32>,
	pub guard_cf_functions: Vec<GuardEntry>,
	pub guard_address_taken_iat: Vec<GuardEntry>,
	pub guard_long_jump_targets: Vec<GuardEntry>,
	pub guard_eh_continuations: Vec<GuardEntry>,
	pub dynamic_reloc_version: u32,
	pub dynamic_relocations: Vec<DynamicRelocation>,
}

impl LoadConfig {
	pub fn field(&self, name: &str) -> Option<u64> {
		self.fields.iter().find(|(n, _)| *n == name).map(|(_, v)| *v)
	}
	/// Bytes per CFG table entry: 4 plus the count in GuardFlags bits 28-31.
	pub fn guard_stride(&self) -> u32 {
		4 + (self.guard_flags >> 28)
	}
}

fn guard_table(img: &PeImage<'_>, va: u64, count: u64, stride: u32) -> Vec<GuardEntry> {
	let mut out = Vec::new();
	if va == 0 || count == 0 {
		return out;
	}
	let Some(rva) = img.va_to_rva(va) else { return out };
	let n = count.min(MAX_TABLE) as u32;
	let total = n as u64 * stride as u64;
	if let Some(bytes) = img.bytes_rva(rva, total.min(u32::MAX as u64) as usize) {
		out.reserve(n as usize);
		for i in 0..n as usize {
			let o = i * stride as usize;
			let r = u32::from_le_bytes([bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]]);
			let flags = if stride > 4 { bytes[o + 4] } else { 0 };
			out.push(GuardEntry { rva: r, flags });
		}
		return out;
	}
	for i in 0..n {
		let Some(at) = rva.checked_add(i * stride) else { break };
		let Some(r) = img.read_u32(at) else { break };
		let mut fb = [0u8; 1];
		let flags = if stride > 4 && img.read_into(at.wrapping_add(4), &mut fb) { fb[0] } else { 0 };
		out.push(GuardEntry { rva: r, flags });
	}
	out
}

pub fn parse_load_config(img: &PeImage<'_>) -> Option<LoadConfig> {
	let dir = img.directory(DIR_LOAD_CONFIG)?;
	let a = dir.virtual_address;
	let declared = img.read_u32(a)?;
	// Windows trusts the structure's own Size; a zero or absurd Size falls back to the
	// directory size so old images with Size=0 still show their fields
	let size = if declared >= 4 && declared <= 0x1000 { declared } else { dir.size.min(0x1000) };
	let psz = img.pointer_size();
	let mut fields = Vec::new();
	let mut off = 0usize;
	for &(name, k) in FIELDS {
		let w = match k {
			K::U16 => 2,
			K::U32 => 4,
			K::Ptr => psz,
		};
		if off + w > size as usize {
			break;
		}
		let at = a.checked_add(off as u32)?;
		let v = match w {
			2 => img.read_u16(at)? as u64,
			4 => img.read_u32(at)? as u64,
			_ => img.read_u64(at)?,
		};
		fields.push((name, v));
		off += w;
	}
	let get = |n: &str| fields.iter().find(|(f, _)| *f == n).map(|(_, v)| *v).unwrap_or(0);
	let mut lc = LoadConfig {
		size: declared,
		security_cookie: get("securityCookie"),
		guard_flags: get("guardFlags") as u32,
		chpe_metadata_pointer: get("chpeMetadataPointer"),
		..Default::default()
	};
	let stride = lc.guard_stride();
	let seh_va = get("seHandlerTable");
	let seh_n = get("seHandlerCount");
	if seh_va != 0 && seh_n != 0 && !img.is_pe32_plus() {
		lc.se_handlers = guard_table(img, seh_va, seh_n, 4).into_iter().map(|e| e.rva).collect();
	}
	lc.guard_cf_functions = guard_table(img, get("guardCfFunctionTable"), get("guardCfFunctionCount"), stride);
	lc.guard_address_taken_iat = guard_table(img, get("guardAddressTakenIatEntryTable"), get("guardAddressTakenIatEntryCount"), stride);
	lc.guard_long_jump_targets = guard_table(img, get("guardLongJumpTargetTable"), get("guardLongJumpTargetCount"), stride);
	lc.guard_eh_continuations = guard_table(img, get("guardEhContinuationTable"), get("guardEhContinuationCount"), stride);

	let dvrt_off = get("dynamicValueRelocTableOffset") as u32;
	let dvrt_sec = get("dynamicValueRelocTableSection") as usize;
	let dvrt_rva = if dvrt_sec != 0 && dvrt_sec <= img.sections.len() {
		img.sections[dvrt_sec - 1].virtual_address.checked_add(dvrt_off)
	} else {
		img.va_to_rva(get("dynamicValueRelocTable")).filter(|r| *r != 0)
	};
	if let Some(r) = dvrt_rva {
		parse_dvrt(img, r, &mut lc);
	}
	lc.fields = fields;
	Some(lc)
}

fn parse_dvrt(img: &PeImage<'_>, rva: u32, lc: &mut LoadConfig) {
	let (Some(version), Some(size)) = (img.read_u32(rva), img.read_u32(rva + 4)) else { return };
	lc.dynamic_reloc_version = version;
	let psz = img.pointer_size() as u32;
	let start = rva as u64 + 8;
	let end = start + size as u64;
	let mut p = start;
	while p < end && lc.dynamic_relocations.len() < 256 {
		let at = p as u32;
		if version == 1 {
			let (Some(symbol), Some(sz)) = (img.read_ptr(at), img.read_u32(at + psz)) else { break };
			lc.dynamic_relocations.push(DynamicRelocation { symbol, size: sz });
			p += psz as u64 + 4 + sz as u64;
		} else if version == 2 {
			let (Some(hdr), Some(fix)) = (img.read_u32(at), img.read_u32(at + 4)) else { break };
			let Some(symbol) = img.read_ptr(at + 8) else { break };
			lc.dynamic_relocations.push(DynamicRelocation { symbol, size: fix });
			if hdr == 0 {
				break;
			}
			p += hdr as u64 + fix as u64;
		} else {
			break;
		}
	}
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CodeType {
	Arm64,
	Arm64ec,
	Amd64,
	/// CHPE x86 images: x86 code.
	X86,
}

impl CodeType {
	pub fn name(self) -> &'static str {
		match self {
			CodeType::Arm64 => "arm64",
			CodeType::Arm64ec => "arm64ec",
			CodeType::Amd64 => "amd64",
			CodeType::X86 => "x86",
		}
	}
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CodeRange {
	pub start_rva: u32,
	pub length: u32,
	pub code_type: CodeType,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ChpeMetadata {
	/// RVA of the metadata structure.
	pub rva: u32,
	pub version: u32,
	/// true for IMAGE_ARM64EC_METADATA, false for IMAGE_CHPE_METADATA_X86.
	pub arm64ec: bool,
	pub code_ranges: Vec<CodeRange>,
	/// ARM64EC: the x64 entry point of an ARM64X image's other view, auxiliary IAT and the
	/// x64 RUNTIME_FUNCTION table for the AMD64 code ranges.
	pub alternate_entry_point: u32,
	pub auxiliary_iat: u32,
	pub extra_rfe_table: u32,
	pub extra_rfe_table_size: u32,
	pub redirection_metadata: u32,
	pub redirection_metadata_count: u32,
}

pub fn parse_chpe(img: &PeImage<'_>) -> Option<ChpeMetadata> {
	let lc = img.load_config.as_ref()?;
	if lc.chpe_metadata_pointer == 0 {
		return None;
	}
	let rva = img.va_to_rva(lc.chpe_metadata_pointer)?;
	let m = img.coff.machine;
	let x86 = m == machine::I386 || m == machine::CHPE_X86;
	let d = |o: u32| img.read_u32(rva.wrapping_add(o)).unwrap_or(0);
	let mut out = ChpeMetadata { rva, version: img.read_u32(rva)?, arm64ec: !x86, ..Default::default() };
	let (map, count) = (d(4), d(8));
	for i in 0..count.min(1 << 16) {
		let Some(at) = map.checked_add(i * 8) else { break };
		let (Some(start), Some(len)) = (img.read_u32(at), img.read_u32(at + 4)) else { break };
		let (start_rva, code_type) = if x86 {
			(start & !1, if start & 1 != 0 { CodeType::Arm64 } else { CodeType::X86 })
		} else {
			let t = match start & 3 {
				0 => CodeType::Arm64,
				1 => CodeType::Arm64ec,
				_ => CodeType::Amd64,
			};
			(start & !3, t)
		};
		out.code_ranges.push(CodeRange { start_rva, length: len, code_type });
	}
	if !x86 {
		out.redirection_metadata = d(16);
		out.alternate_entry_point = d(40);
		out.auxiliary_iat = d(44);
		out.redirection_metadata_count = d(52);
		out.extra_rfe_table = d(64);
		out.extra_rfe_table_size = d(68);
	}
	Some(out)
}
