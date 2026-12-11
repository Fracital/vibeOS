//! PE32 and PE32+ images, following the Microsoft PE/COFF specification
//! (learn.microsoft.com/windows/win32/debug/pe-format) and the structures published in
//! the Windows SDK's winnt.h.
//!
//! RVAs are resolved the way the Windows loader maps an image, not by scanning the file:
//! the headers occupy RVA 0..SizeOfHeaders, each section spans its VirtualSize (or its
//! SizeOfRawData when VirtualSize is 0) rounded up to SectionAlignment, the first
//! min(SizeOfRawData, span) bytes come from the file and the rest read as zero. See
//! [`PeImage::map_rva`].

pub mod clr;
pub mod debug;
pub mod exception;
pub mod exports;
pub mod imports;
pub mod loadconfig;
pub mod relocs;
pub mod rsrc;
pub mod security;
pub mod tls;

use crate::mz::{parse_rich_header, DosHeader, RichHeader, DOS_MAGIC};
use crate::read::{align_up, cstr, latin1, slice, u16_at, u32_at, u64_at};
use crate::{Error, ErrorKind};

pub const PE_SIGNATURE: u32 = 0x0000_4550;
pub const PE32_MAGIC: u16 = 0x010b;
pub const PE32_PLUS_MAGIC: u16 = 0x020b;
pub const ROM_MAGIC: u16 = 0x0107;

pub const DIR_EXPORT: usize = 0;
pub const DIR_IMPORT: usize = 1;
pub const DIR_RESOURCE: usize = 2;
pub const DIR_EXCEPTION: usize = 3;
pub const DIR_SECURITY: usize = 4;
pub const DIR_BASERELOC: usize = 5;
pub const DIR_DEBUG: usize = 6;
pub const DIR_ARCHITECTURE: usize = 7;
pub const DIR_GLOBALPTR: usize = 8;
pub const DIR_TLS: usize = 9;
pub const DIR_LOAD_CONFIG: usize = 10;
pub const DIR_BOUND_IMPORT: usize = 11;
pub const DIR_IAT: usize = 12;
pub const DIR_DELAY_IMPORT: usize = 13;
pub const DIR_CLR: usize = 14;

pub const IMAGE_FILE_EXECUTABLE_IMAGE: u16 = 0x0002;
pub const IMAGE_FILE_DLL: u16 = 0x2000;

pub mod machine {
	pub const UNKNOWN: u16 = 0x0000;
	pub const I386: u16 = 0x014c;
	pub const R4000: u16 = 0x0166;
	pub const WCEMIPSV2: u16 = 0x0169;
	pub const ALPHA: u16 = 0x0184;
	pub const SH3: u16 = 0x01a2;
	pub const SH4: u16 = 0x01a6;
	pub const ARM: u16 = 0x01c0;
	pub const THUMB: u16 = 0x01c2;
	pub const ARMNT: u16 = 0x01c4;
	pub const POWERPC: u16 = 0x01f0;
	pub const IA64: u16 = 0x0200;
	pub const MIPS16: u16 = 0x0266;
	pub const ALPHA64: u16 = 0x0284;
	/// x86 code compiled hybrid for Windows 10 on ARM (CHPE).
	pub const CHPE_X86: u16 = 0x3a64;
	pub const EBC: u16 = 0x0ebc;
	pub const RISCV32: u16 = 0x5032;
	pub const RISCV64: u16 = 0x5064;
	pub const AMD64: u16 = 0x8664;
	pub const M32R: u16 = 0x9041;
	pub const ARM64EC: u16 = 0xa641;
	pub const ARM64X: u16 = 0xa64e;
	pub const ARM64: u16 = 0xaa64;
	pub const LOONGARCH64: u16 = 0x6264;
}

/// Short machine name, for reports.
pub fn machine_name(m: u16) -> &'static str {
	match m {
		machine::UNKNOWN => "unknown",
		machine::I386 => "i386",
		machine::R4000 => "r4000",
		machine::WCEMIPSV2 => "wcemipsv2",
		machine::ALPHA => "alpha",
		machine::SH3 => "sh3",
		machine::SH4 => "sh4",
		machine::ARM => "arm",
		machine::THUMB => "thumb",
		machine::ARMNT => "armnt",
		machine::POWERPC => "powerpc",
		machine::IA64 => "ia64",
		machine::MIPS16 => "mips16",
		machine::ALPHA64 => "alpha64",
		machine::CHPE_X86 => "chpe-x86",
		machine::EBC => "ebc",
		machine::RISCV32 => "riscv32",
		machine::RISCV64 => "riscv64",
		machine::AMD64 => "amd64",
		machine::M32R => "m32r",
		machine::ARM64EC => "arm64ec",
		machine::ARM64X => "arm64x",
		machine::ARM64 => "arm64",
		machine::LOONGARCH64 => "loongarch64",
		_ => "other",
	}
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct CoffHeader {
	pub machine: u16,
	pub number_of_sections: u16,
	pub time_date_stamp: u32,
	pub pointer_to_symbol_table: u32,
	pub number_of_symbols: u32,
	pub size_of_optional_header: u16,
	pub characteristics: u16,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct OptionalHeader {
	pub magic: u16,
	pub major_linker_version: u8,
	pub minor_linker_version: u8,
	pub size_of_code: u32,
	pub size_of_initialized_data: u32,
	pub size_of_uninitialized_data: u32,
	pub address_of_entry_point: u32,
	pub base_of_code: u32,
	/// PE32 only (0 for PE32+).
	pub base_of_data: u32,
	pub image_base: u64,
	pub section_alignment: u32,
	pub file_alignment: u32,
	pub major_operating_system_version: u16,
	pub minor_operating_system_version: u16,
	pub major_image_version: u16,
	pub minor_image_version: u16,
	pub major_subsystem_version: u16,
	pub minor_subsystem_version: u16,
	pub win32_version_value: u32,
	pub size_of_image: u32,
	pub size_of_headers: u32,
	pub check_sum: u32,
	pub subsystem: u16,
	pub dll_characteristics: u16,
	pub size_of_stack_reserve: u64,
	pub size_of_stack_commit: u64,
	pub size_of_heap_reserve: u64,
	pub size_of_heap_commit: u64,
	pub loader_flags: u32,
	pub number_of_rva_and_sizes: u32,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct DataDirectory {
	pub virtual_address: u32,
	pub size: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Section {
	/// The 8-byte name up to the first NUL, one char per byte.
	pub name: String,
	pub virtual_size: u32,
	pub virtual_address: u32,
	pub size_of_raw_data: u32,
	pub pointer_to_raw_data: u32,
	pub pointer_to_relocations: u32,
	pub pointer_to_linenumbers: u32,
	pub number_of_relocations: u16,
	pub number_of_linenumbers: u16,
	pub characteristics: u32,
}

/// Which directories [`PeImage::parse_with`] decodes. Headers and sections are always parsed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ParseOptions {
	pub imports: bool,
	pub exports: bool,
	pub relocations: bool,
	pub tls: bool,
	pub load_config: bool,
	/// .pdata function table (and x64 UNWIND_INFO when `unwind` is also set).
	pub exceptions: bool,
	pub unwind: bool,
	pub debug: bool,
	pub clr: bool,
	pub resources: bool,
	pub security: bool,
	pub rich: bool,
}

impl Default for ParseOptions {
	fn default() -> Self {
		ParseOptions::ALL
	}
}

impl ParseOptions {
	pub const ALL: ParseOptions = ParseOptions {
		imports: true,
		exports: true,
		relocations: true,
		tls: true,
		load_config: true,
		exceptions: true,
		unwind: true,
		debug: true,
		clr: true,
		resources: true,
		security: true,
		rich: true,
	};
	pub const HEADERS: ParseOptions = ParseOptions {
		imports: false,
		exports: false,
		relocations: false,
		tls: false,
		load_config: false,
		exceptions: false,
		unwind: false,
		debug: false,
		clr: false,
		resources: false,
		security: false,
		rich: false,
	};
	/// What a loader needs to map and link an image: imports, exports, relocations, TLS,
	/// load config and resources.
	pub const LOADER: ParseOptions = ParseOptions {
		imports: true,
		exports: true,
		relocations: true,
		tls: true,
		load_config: true,
		exceptions: false,
		unwind: false,
		debug: false,
		clr: true,
		resources: true,
		security: false,
		rich: false,
	};
}

/// Where an RVA lands in the mapped image.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mapped {
	/// File offset, and how many bytes from there on are file-backed and contiguous.
	File { offset: usize, len: usize },
	/// Inside a section's virtual span past its raw data: reads as zeros for `len` bytes.
	Zero { len: usize },
	/// Not part of the image.
	Unmapped,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HybridKind {
	/// Native ARM64EC image (machine 0xA641).
	Arm64ec,
	/// AMD64 machine with ARM64EC code map: an x64-emulation-compatible ARM64EC image.
	Arm64ecAmd64,
	/// ARM64X: ARM64 machine carrying an ARM64EC view (CHPE metadata present).
	Arm64x,
	/// Compiled Hybrid PE for x86 on ARM64 (Windows 10 on ARM system DLLs).
	ChpeX86,
}

impl HybridKind {
	pub fn name(self) -> &'static str {
		match self {
			HybridKind::Arm64ec => "arm64ec",
			HybridKind::Arm64ecAmd64 => "arm64ec-amd64",
			HybridKind::Arm64x => "arm64x",
			HybridKind::ChpeX86 => "chpe-x86",
		}
	}
}

#[derive(Debug, Clone)]
pub struct PeImage<'a> {
	pub data: &'a [u8],
	pub dos: DosHeader,
	pub rich: Option<RichHeader>,
	pub e_lfanew: u32,
	pub coff: CoffHeader,
	pub optional: OptionalHeader,
	/// min(NumberOfRvaAndSizes, 16) entries that fit in SizeOfOptionalHeader.
	pub data_directories: Vec<DataDirectory>,
	pub sections: Vec<Section>,
	pub imports: Vec<imports::ImportDll>,
	pub delay_imports: Vec<imports::DelayImportDll>,
	pub bound_imports: Vec<imports::BoundImport>,
	pub exports: Option<exports::Exports>,
	pub relocations: Vec<relocs::RelocBlock>,
	pub tls: Option<tls::Tls>,
	pub load_config: Option<loadconfig::LoadConfig>,
	pub hybrid: Option<HybridKind>,
	pub chpe: Option<loadconfig::ChpeMetadata>,
	pub exceptions: Option<exception::ExceptionTable>,
	pub debug: Vec<debug::DebugEntry>,
	pub clr: Option<clr::ClrHeader>,
	pub resources: Vec<rsrc::ResourceEntry>,
	pub security: Option<security::Security>,
	/// File offset and size of bytes past the last section's raw data.
	pub overlay: Option<(u32, u32)>,
	/// Non-fatal problems found while parsing (truncated tables, out-of-image pointers).
	pub anomalies: Vec<String>,
}

impl<'a> PeImage<'a> {
	/// Parses headers, sections and every directory.
	pub fn parse(data: &'a [u8]) -> Result<PeImage<'a>, Error> {
		Self::parse_with(data, &ParseOptions::ALL)
	}

	pub fn parse_with(data: &'a [u8], opts: &ParseOptions) -> Result<PeImage<'a>, Error> {
		let mut img = Self::parse_headers(data)?;
		if opts.rich {
			img.rich = parse_rich_header(data, img.e_lfanew);
		}
		if opts.imports {
			img.imports = imports::parse_imports(&img);
			img.delay_imports = imports::parse_delay_imports(&img);
			img.bound_imports = imports::parse_bound_imports(&img);
		}
		if opts.exports {
			img.exports = exports::parse_exports(&img);
		}
		if opts.relocations {
			img.relocations = relocs::parse_relocations(&img);
		}
		if opts.tls {
			img.tls = tls::parse_tls(&img);
		}
		if opts.load_config || opts.exceptions {
			img.load_config = loadconfig::parse_load_config(&img);
			img.chpe = loadconfig::parse_chpe(&img);
			img.hybrid = img.detect_hybrid();
		}
		if opts.exceptions {
			img.exceptions = exception::parse_exceptions(&img, opts.unwind);
		}
		if opts.debug {
			img.debug = debug::parse_debug(&img);
		}
		if opts.clr {
			img.clr = clr::parse_clr(&img);
		}
		if opts.resources {
			img.resources = rsrc::parse_resources(&img);
		}
		if opts.security {
			img.security = security::parse_security(&img);
		}
		let mut anomalies = std::mem::take(&mut img.anomalies);
		if opts.imports {
			for d in &img.imports {
				if d.truncated {
					anomalies.push(format!("import thunks of {} run out of the image", d.dll_name));
				}
			}
		}
		img.anomalies = anomalies;
		Ok(img)
	}

	/// The DOS, COFF and optional headers, data directories and the section table. Fails
	/// on the same conditions as src/nt/pe.ts parsePeImage.
	pub fn parse_headers(data: &'a [u8]) -> Result<PeImage<'a>, Error> {
		if data.len() < 0x40 {
			return Err(Error::new(ErrorKind::TooSmall, "File too small to contain a valid DOS header"));
		}
		let dos_magic = u16_at(data, 0).unwrap_or(0);
		if dos_magic != DOS_MAGIC {
			return Err(Error::new(ErrorKind::BadMagic, format!("Invalid DOS magic: expected 0x5a4d (MZ), got 0x{dos_magic:04x}")));
		}
		let dos = DosHeader::parse(data)?;
		let lfanew = dos.e_lfanew as usize;
		if lfanew < 0x40 || lfanew as u64 + 24 > data.len() as u64 {
			return Err(Error::new(ErrorKind::BadHeader, format!("Invalid e_lfanew offset: 0x{lfanew:x}")));
		}
		let sig = u32_at(data, lfanew).unwrap_or(0);
		if sig != PE_SIGNATURE {
			return Err(Error::new(ErrorKind::BadMagic, format!("Invalid PE signature at 0x{lfanew:x}: got 0x{sig:x}")));
		}
		let c = lfanew + 4;
		let w = |o: usize| u16_at(data, o).unwrap_or(0);
		let d = |o: usize| u32_at(data, o).unwrap_or(0);
		let coff = CoffHeader {
			machine: w(c),
			number_of_sections: w(c + 2),
			time_date_stamp: d(c + 4),
			pointer_to_symbol_table: d(c + 8),
			number_of_symbols: d(c + 12),
			size_of_optional_header: w(c + 16),
			characteristics: w(c + 18),
		};
		let o = c + 20;
		let opt_size = coff.size_of_optional_header as usize;
		if opt_size < 96 || o + opt_size > data.len() {
			return Err(Error::new(ErrorKind::BadHeader, format!("Invalid or truncated Optional Header (size={opt_size})")));
		}
		let magic = w(o);
		if magic != PE32_MAGIC && magic != PE32_PLUS_MAGIC {
			return Err(Error::new(ErrorKind::Unsupported, format!("Unsupported Optional Header magic: 0x{magic:x}")));
		}
		let plus = magic == PE32_PLUS_MAGIC;
		if plus && opt_size < 112 {
			return Err(Error::new(ErrorKind::BadHeader, format!("PE32+ Optional Header too small (size={opt_size})")));
		}
		let q = |off: usize| u64_at(data, off).unwrap_or(0);
		let (image_base, stack_res, stack_com, heap_res, heap_com, tail) = if plus {
			(q(o + 24), q(o + 72), q(o + 80), q(o + 88), q(o + 96), o + 104)
		} else {
			(d(o + 28) as u64, d(o + 72) as u64, d(o + 76) as u64, d(o + 80) as u64, d(o + 84) as u64, o + 88)
		};
		let optional = OptionalHeader {
			magic,
			major_linker_version: data[o + 2],
			minor_linker_version: data[o + 3],
			size_of_code: d(o + 4),
			size_of_initialized_data: d(o + 8),
			size_of_uninitialized_data: d(o + 12),
			address_of_entry_point: d(o + 16),
			base_of_code: d(o + 20),
			base_of_data: if plus { 0 } else { d(o + 24) },
			image_base,
			section_alignment: d(o + 32),
			file_alignment: d(o + 36),
			major_operating_system_version: w(o + 40),
			minor_operating_system_version: w(o + 42),
			major_image_version: w(o + 44),
			minor_image_version: w(o + 46),
			major_subsystem_version: w(o + 48),
			minor_subsystem_version: w(o + 50),
			win32_version_value: d(o + 52),
			size_of_image: d(o + 56),
			size_of_headers: d(o + 60),
			check_sum: d(o + 64),
			subsystem: w(o + 68),
			dll_characteristics: w(o + 70),
			size_of_stack_reserve: stack_res,
			size_of_stack_commit: stack_com,
			size_of_heap_reserve: heap_res,
			size_of_heap_commit: heap_com,
			loader_flags: d(tail),
			number_of_rva_and_sizes: d(tail + 4),
		};
		let dir_off = tail + 8;
		let count = optional.number_of_rva_and_sizes.min(16) as usize;
		let mut data_directories = Vec::with_capacity(count);
		for i in 0..count {
			let e = dir_off + i * 8;
			if e + 8 > o + opt_size {
				break;
			}
			data_directories.push(DataDirectory { virtual_address: d(e), size: d(e + 4) });
		}
		let table = o + opt_size;
		let mut sections = Vec::with_capacity(coff.number_of_sections as usize);
		for i in 0..coff.number_of_sections as usize {
			let s = table + i * 40;
			if s + 40 > data.len() {
				return Err(Error::new(ErrorKind::Truncated, format!("Truncated section header {i} at offset 0x{s:x}")));
			}
			sections.push(Section {
				name: latin1(cstr(data, s, 8).unwrap_or(&[])),
				virtual_size: d(s + 8),
				virtual_address: d(s + 12),
				size_of_raw_data: d(s + 16),
				pointer_to_raw_data: d(s + 20),
				pointer_to_relocations: d(s + 24),
				pointer_to_linenumbers: d(s + 28),
				number_of_relocations: w(s + 32),
				number_of_linenumbers: w(s + 34),
				characteristics: d(s + 36),
			});
		}
		let mut anomalies = Vec::new();
		let raw_end = sections
			.iter()
			.filter(|s| s.size_of_raw_data > 0)
			.map(|s| s.pointer_to_raw_data as u64 + s.size_of_raw_data as u64)
			.max()
			.unwrap_or(optional.size_of_headers as u64);
		let overlay = if raw_end < data.len() as u64 { Some((raw_end as u32, (data.len() as u64 - raw_end) as u32)) } else { None };
		if raw_end > data.len() as u64 {
			anomalies.push(format!("section raw data ends at 0x{raw_end:x}, past the end of the file (0x{:x})", data.len()));
		}
		Ok(PeImage {
			data,
			dos,
			rich: None,
			e_lfanew: lfanew as u32,
			coff,
			optional,
			data_directories,
			sections,
			imports: Vec::new(),
			delay_imports: Vec::new(),
			bound_imports: Vec::new(),
			exports: None,
			relocations: Vec::new(),
			tls: None,
			load_config: None,
			hybrid: None,
			chpe: None,
			exceptions: None,
			debug: Vec::new(),
			clr: None,
			resources: Vec::new(),
			security: None,
			overlay,
			anomalies,
		})
	}

	pub fn is_pe32_plus(&self) -> bool {
		self.optional.magic == PE32_PLUS_MAGIC
	}
	pub fn is_dll(&self) -> bool {
		self.coff.characteristics & IMAGE_FILE_DLL != 0
	}
	pub fn is_executable(&self) -> bool {
		self.coff.characteristics & IMAGE_FILE_EXECUTABLE_IMAGE != 0
	}
	pub fn image_base(&self) -> u64 {
		self.optional.image_base
	}
	pub fn pointer_size(&self) -> usize {
		if self.is_pe32_plus() { 8 } else { 4 }
	}

	/// The data directory at `index`, if present and non-empty.
	pub fn directory(&self, index: usize) -> Option<DataDirectory> {
		self.data_directories.get(index).copied().filter(|d| d.virtual_address != 0 && d.size != 0)
	}

	/// The section whose mapped span holds `rva`.
	pub fn section_for_rva(&self, rva: u32) -> Option<&Section> {
		let sa = self.optional.section_alignment as u64;
		self.sections.iter().find(|s| {
			let span = self.section_span(s, sa);
			(rva as u64) >= s.virtual_address as u64 && (rva as u64) < s.virtual_address as u64 + span
		})
	}

	fn section_span(&self, s: &Section, sa: u64) -> u64 {
		let v = if s.virtual_size != 0 { s.virtual_size } else { s.size_of_raw_data } as u64;
		align_up(v, sa)
	}

	/// Resolves an RVA the way the loader maps the image (see the module docs).
	pub fn map_rva(&self, rva: u32) -> Mapped {
		let sa = self.optional.section_alignment as u64;
		let r = rva as u64;
		for s in &self.sections {
			let va = s.virtual_address as u64;
			let span = self.section_span(s, sa);
			if r < va || r >= va + span {
				continue;
			}
			let delta = r - va;
			let backed = (s.size_of_raw_data as u64).min(span);
			if delta < backed {
				let off = s.pointer_to_raw_data as u64 + delta;
				if off < self.data.len() as u64 {
					let avail = (backed - delta).min(self.data.len() as u64 - off);
					return Mapped::File { offset: off as usize, len: avail as usize };
				}
			}
			// past the raw data (or raw data beyond the end of the file): zero-filled
			return Mapped::Zero { len: (span - delta) as usize };
		}
		// the headers are mapped at RVA 0 up to SizeOfHeaders
		let hdr = (self.optional.size_of_headers as u64).min(self.data.len() as u64);
		if r < hdr {
			let first_va = self.sections.iter().map(|s| s.virtual_address as u64).min().unwrap_or(u64::MAX);
			let end = hdr.min(first_va.max(r + 1));
			return Mapped::File { offset: r as usize, len: (end - r) as usize };
		}
		Mapped::Unmapped
	}

	/// File offset of `rva` when it is file-backed.
	pub fn rva_to_offset(&self, rva: u32) -> Option<usize> {
		match self.map_rva(rva) {
			Mapped::File { offset, .. } => Some(offset),
			_ => None,
		}
	}

	/// src/nt/pe.ts rvaToFileOffset semantics: section raw data only, RVA 0 never maps.
	/// Kept for the differential test; prefer [`PeImage::map_rva`].
	pub fn rva_to_offset_ts(&self, rva: u32) -> Option<usize> {
		if rva == 0 {
			return None;
		}
		for s in &self.sections {
			let span = s.virtual_size.max(s.size_of_raw_data) as u64;
			if rva >= s.virtual_address && (rva as u64) < s.virtual_address as u64 + span {
				let delta = rva - s.virtual_address;
				if delta < s.size_of_raw_data {
					return Some(s.pointer_to_raw_data as usize + delta as usize);
				}
				return None;
			}
		}
		None
	}

	/// Fills `buf` with the mapped bytes at `rva`. False if any byte is unmapped.
	pub fn read_into(&self, rva: u32, buf: &mut [u8]) -> bool {
		let mut done = 0usize;
		while done < buf.len() {
			let Some(cur) = (rva as u64).checked_add(done as u64).filter(|v| *v <= u32::MAX as u64) else { return false };
			match self.map_rva(cur as u32) {
				Mapped::File { offset, len } => {
					let n = len.min(buf.len() - done);
					if n == 0 {
						return false;
					}
					buf[done..done + n].copy_from_slice(&self.data[offset..offset + n]);
					done += n;
				}
				Mapped::Zero { len } => {
					let n = len.min(buf.len() - done);
					if n == 0 {
						return false;
					}
					buf[done..done + n].fill(0);
					done += n;
				}
				Mapped::Unmapped => return false,
			}
		}
		true
	}

	/// True when `len` bytes at `rva` are all part of the image (file-backed or zero-fill).
	pub fn is_mapped(&self, rva: u32, len: u32) -> bool {
		let mut done = 0u64;
		while done < len as u64 {
			let cur = rva as u64 + done;
			if cur > u32::MAX as u64 {
				return false;
			}
			let n = match self.map_rva(cur as u32) {
				Mapped::File { len, .. } | Mapped::Zero { len } => len as u64,
				Mapped::Unmapped => return false,
			};
			if n == 0 {
				return false;
			}
			done += n;
		}
		true
	}

	pub fn read_u16(&self, rva: u32) -> Option<u16> {
		let mut b = [0u8; 2];
		self.read_into(rva, &mut b).then(|| u16::from_le_bytes(b))
	}
	pub fn read_u32(&self, rva: u32) -> Option<u32> {
		if let Mapped::File { offset, len } = self.map_rva(rva)
			&& len >= 4
		{
			return u32_at(self.data, offset);
		}
		let mut b = [0u8; 4];
		self.read_into(rva, &mut b).then(|| u32::from_le_bytes(b))
	}
	pub fn read_u64(&self, rva: u32) -> Option<u64> {
		let mut b = [0u8; 8];
		self.read_into(rva, &mut b).then(|| u64::from_le_bytes(b))
	}
	/// Pointer-sized value (4 bytes for PE32, 8 for PE32+).
	pub fn read_ptr(&self, rva: u32) -> Option<u64> {
		if self.is_pe32_plus() { self.read_u64(rva) } else { self.read_u32(rva).map(|v| v as u64) }
	}

	/// File-backed contiguous bytes at `rva`, or `None` if any of them is not in the file.
	pub fn slice_rva(&self, rva: u32, len: usize) -> Option<&'a [u8]> {
		match self.map_rva(rva) {
			Mapped::File { offset, len: avail } if avail >= len => slice(self.data, offset, len),
			_ => None,
		}
	}

	/// Mapped bytes at `rva` (copied when they straddle sections or zero-fill).
	pub fn bytes_rva(&self, rva: u32, len: usize) -> Option<std::borrow::Cow<'a, [u8]>> {
		if let Some(s) = self.slice_rva(rva, len) {
			return Some(std::borrow::Cow::Borrowed(s));
		}
		if len > 64 << 20 {
			return None;
		}
		let mut v = vec![0u8; len];
		self.read_into(rva, &mut v).then_some(std::borrow::Cow::Owned(v))
	}

	/// NUL-terminated byte string at `rva`, at most `max` bytes. Zero-fill ends the string.
	pub fn cstr_rva(&self, rva: u32, max: usize) -> Option<&'a [u8]> {
		match self.map_rva(rva) {
			Mapped::File { offset, len } => {
				let s = cstr(self.data, offset, max.min(len))?;
				Some(s)
			}
			Mapped::Zero { .. } => Some(&[]),
			Mapped::Unmapped => None,
		}
	}

	/// Converts a VA to an RVA against the preferred image base.
	pub fn va_to_rva(&self, va: u64) -> Option<u32> {
		let base = self.optional.image_base;
		if va < base {
			return None;
		}
		u32::try_from(va - base).ok()
	}

	fn detect_hybrid(&self) -> Option<HybridKind> {
		let m = self.coff.machine;
		if m == machine::ARM64EC {
			return Some(HybridKind::Arm64ec);
		}
		if m == machine::CHPE_X86 {
			return Some(HybridKind::ChpeX86);
		}
		let has_chpe = self.load_config.as_ref().is_some_and(|lc| lc.chpe_metadata_pointer != 0);
		if !has_chpe {
			return None;
		}
		match m {
			machine::AMD64 => Some(HybridKind::Arm64ecAmd64),
			machine::ARM64 | machine::ARM64X => Some(HybridKind::Arm64x),
			machine::I386 => Some(HybridKind::ChpeX86),
			_ => None,
		}
	}

	/// Raw bytes of a resource leaf, if its data is mapped.
	pub fn resource_data(&self, entry: &rsrc::ResourceEntry) -> Option<std::borrow::Cow<'a, [u8]>> {
		self.bytes_rva(entry.data_rva, entry.size as usize)
	}

	/// The PE checksum as CheckSumMappedFile computes it (the CheckSum field excluded).
	pub fn compute_checksum(&self) -> u32 {
		let skip = self.e_lfanew as usize + 4 + 20 + 64;
		let byte = |i: usize| -> u64 {
			if i >= skip && i < skip + 4 { 0 } else { self.data.get(i).copied().unwrap_or(0) as u64 }
		};
		let mut sum: u64 = 0;
		let mut i = 0;
		while i < self.data.len() {
			sum += byte(i) | (byte(i + 1) << 8);
			sum = (sum & 0xffff) + (sum >> 16);
			i += 2;
		}
		sum = (sum & 0xffff) + (sum >> 16);
		(sum as u32 & 0xffff).wrapping_add(self.data.len() as u32)
	}
}
