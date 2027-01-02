//! The AOT block cache (machine mode): compiled blocks on disk, keyed by what the code
//! generator read, so a later run maps them instead of compiling.
//!
//! A block's code depends on its guest code bytes, its address (RIP and CS base: branch
//! targets and page-local linking are compiled in), the mode, the CS limit, the SS size, the
//! vibe-jit sources and the host ISA flags. The first two are checked per block: lookup goes
//! by (RIP, CS base, mode, CS limit, SS size) and a candidate is used only when its recorded
//! code bytes equal the guest's current bytes at that page offset, byte for byte. The rest
//! is the segment's version, a hash of this crate's code generator sources and the host ISA
//! flags; segments of other versions are ignored. Guest physical addresses are not part of
//! the key, so a block found once is reused wherever the guest maps that code.
//!
//! Layout: `<dir>/seg-<unix ms>-<pid>.vja`, each written to a temporary name and renamed,
//! so readers never see a partial segment and concurrent runs never share a file. Segments
//! are mapped, and opening one reads only its trailing index: records (about 1.8 KiB each,
//! 95 MB for a winxp boot) are paged in when a lookup hits them.
//!
//! ```text
//! "VJA3" | version u64 | records... | index | count u32 | index offset u64 | "VJAI"
//! ("VJA2" segments remain readable for backward compatibility.)
//! index entry: rip u64 | cs_base u64 | mode u32 | cs_limit u32 | ss_big u32 | record offset u32
//! record: rip u64 | cs_base u64 | mode u32 | cs_limit u32 | ss_big u32 | off u16 | code_len u16
//!         | nbytes u16 | bytes | align u64 | len u64 | flags u8 | raw_ncode u32 | ncode u32 | code
//!         | nrelocs u32 | (offset u32, namespace u32, index u32)* | nslots u32 | (tag u8, target u64)*
//! ```

use std::path::{Path, PathBuf};

use crate::{CompiledBlock, FastMap, Key};

const MAGIC: &[u8; 4] = b"VJA3";
const MAGIC_V2: &[u8; 4] = b"VJA2";
const INDEX_MAGIC: &[u8; 4] = b"VJAI";
const CODE_RAW: u8 = 0;
const CODE_DEFLATE: u8 = 1;
const CODE_PAGE2: u8 = 0x80;
const MAX_HOST_CODE_BYTES: usize = 16 * 1024 * 1024;
// Legacy shared per-ABI directory cap (used when no guests/<key> segment is present).
const DEFAULT_MAX_CACHE_MB: u64 = 512;
// Per-guest cap inside guests/<key>/<mode>/v<ver>/ (2048 MiB holds warm uncompressed CODE_RAW Win10/Win11 sessions without self-eviction).
const DEFAULT_MAX_GUEST_CACHE_MB: u64 = 2048;
// Cross-guest cap across guests/*/*/v<ver>/ for a single codegen version.
const DEFAULT_MAX_TOTAL_CACHE_MB: u64 = 8192;
const GUESTS_DIR_NAME: &str = "guests";
// Cap distinct byte versions persisted per Idx in one session (prevents PatchGuard pool churn).
const MAX_SESSION_VERSIONS_PER_IDX: u8 = 2;

fn env_mb(name: &str) -> Option<u64> {
	std::env::var(name).ok().and_then(|v| v.trim().parse::<u64>().ok())
}

fn max_cache_bytes() -> u64 {
	env_mb("VIBEBOX_AOT_MAX_MB")
		.unwrap_or(DEFAULT_MAX_CACHE_MB)
		.saturating_mul(1024 * 1024)
}

fn max_total_cache_bytes() -> u64 {
	env_mb("VIBEBOX_AOT_MAX_MB")
		.unwrap_or(DEFAULT_MAX_TOTAL_CACHE_MB)
		.saturating_mul(1024 * 1024)
}

fn max_guest_cache_bytes(total_max_bytes: u64) -> u64 {
	env_mb("VIBEBOX_AOT_GUEST_MAX_MB")
		.unwrap_or(DEFAULT_MAX_GUEST_CACHE_MB)
		.saturating_mul(1024 * 1024)
		.min(total_max_bytes)
}

fn segment_filename_version(path: &Path) -> Option<u64> {
	let name = path.file_name()?.to_str()?;
	let rest = name.strip_prefix("seg-v")?;
	let hex = rest.get(..16)?;
	if rest.as_bytes().get(16) != Some(&b'-') {
		return None;
	}
	u64::from_str_radix(hex, 16).ok()
}

fn segment_matches_version(path: &Path, version: u64) -> Option<bool> {
	use std::io::Read;
	let mut file = std::fs::File::open(path).ok()?;
	let mut header = [0u8; 12];
	match file.read_exact(&mut header) {
		Ok(()) => Some((&header[..4] == MAGIC || &header[..4] == MAGIC_V2) && u64::from_le_bytes(header[4..12].try_into().unwrap()) == version),
		Err(_) => None,
	}
}

/// Evicts oldest current-version `.vja` segments until current-version total size is at or
/// below `max_bytes`. Segments from other versions, short/in-flight files, and `keep` are
/// never deleted.
fn prune_dir(dir: &Path, version: u64, max_bytes: u64, keep: Option<&Path>) -> usize {
	let Ok(rd) = std::fs::read_dir(dir) else { return 0 };
	let mut candidates: Vec<(PathBuf, u64, std::time::SystemTime, Option<u64>)> = Vec::new();
	let mut total_all = 0u64;
	for entry in rd.filter_map(|e| e.ok()) {
		let path = entry.path();
		if path.extension().is_none_or(|x| x != "vja") {
			continue;
		}
		let name_ver = segment_filename_version(&path);
		if name_ver.is_some_and(|v| v != version) {
			continue;
		}
		let Ok(meta) = entry.metadata() else { continue };
		let len = meta.len();
		let mtime = meta.modified().unwrap_or(std::time::SystemTime::UNIX_EPOCH);
		total_all = total_all.saturating_add(len);
		candidates.push((path, len, mtime, name_ver));
	}
	// Fast path: zero file opens or header reads when total directory bytes fit the budget.
	if total_all <= max_bytes {
		return 0;
	}
	let mut current: Vec<(PathBuf, u64, std::time::SystemTime)> = Vec::with_capacity(candidates.len());
	let mut total = 0u64;
	for (path, len, mtime, name_ver) in candidates {
		let is_current = match name_ver {
			Some(v) => v == version,
			None => segment_matches_version(&path, version) == Some(true),
		};
		if !is_current {
			continue;
		}
		total = total.saturating_add(len);
		current.push((path, len, mtime));
	}
	if total <= max_bytes {
		return 0;
	}
	let mut removed = 0usize;
	current.sort_by(|a, b| a.2.cmp(&b.2).then_with(|| a.0.cmp(&b.0)));
	for (path, size, _) in current {
		if total <= max_bytes {
			break;
		}
		if keep.is_some_and(|k| k == path) {
			continue;
		}
		if std::fs::remove_file(&path).is_ok() {
			total = total.saturating_sub(size);
			removed += 1;
		}
	}
	removed
}

/// If `dir` matches `<aot_root>/guests/<guest>/<mode>/v<version:016x>`, returns
/// `(aot_root, guest_dir)`.
fn parse_guest_version_dir(dir: &Path, version: u64) -> Option<(PathBuf, PathBuf)> {
	let expected_ver = format!("v{version:016x}");
	if dir.file_name()?.to_str()? != expected_ver {
		return None;
	}
	let mode_dir = dir.parent()?;
	let guest_dir = mode_dir.parent()?;
	let guests_dir = guest_dir.parent()?;
	if guests_dir.file_name()?.to_str()? != GUESTS_DIR_NAME {
		return None;
	}
	let aot_root = guests_dir.parent()?;
	let root = if aot_root.as_os_str().is_empty() {
		PathBuf::from(".")
	} else {
		aot_root.to_path_buf()
	};
	Some((root, guest_dir.to_path_buf()))
}

/// Enforces `total_max_bytes` across `<aot_root>/guests/*/*/v<version:016x>/` by evicting
/// least-recently-used other guests first (oldest segment first within each guest).
/// Foreign versions, legacy root dirs, short/corrupt files, and `keep` are never deleted.
fn prune_guests_total(
	aot_root: &Path,
	current_guest_dir: &Path,
	version: u64,
	total_max_bytes: u64,
	keep: Option<&Path>,
) -> usize {
	let guests_dir = aot_root.join(GUESTS_DIR_NAME);
	let Ok(rd_guests) = std::fs::read_dir(&guests_dir) else { return 0 };
	let ver_dir_name = format!("v{version:016x}");
	let mut guests: Vec<(bool, std::time::SystemTime, PathBuf, Vec<(PathBuf, u64, std::time::SystemTime)>)> = Vec::new();
	let mut total = 0u64;

	for g_entry in rd_guests.filter_map(|e| e.ok()) {
		let g_path = g_entry.path();
		if !g_path.is_dir() {
			continue;
		}
		let Ok(rd_modes) = std::fs::read_dir(&g_path) else { continue };
		let mut segs: Vec<(PathBuf, u64, std::time::SystemTime)> = Vec::new();
		let mut latest = std::time::SystemTime::UNIX_EPOCH;
		for m_entry in rd_modes.filter_map(|e| e.ok()) {
			let ver_dir = m_entry.path().join(&ver_dir_name);
			if !ver_dir.is_dir() {
				continue;
			}
			let Ok(rd_files) = std::fs::read_dir(&ver_dir) else { continue };
			for f_entry in rd_files.filter_map(|e| e.ok()) {
				let path = f_entry.path();
				if path.extension().is_none_or(|x| x != "vja") {
					continue;
				}
				let is_current_ver = match segment_filename_version(&path) {
					Some(v) => v == version,
					None => segment_matches_version(&path, version) == Some(true),
				};
				if !is_current_ver {
					continue;
				}
				let Ok(meta) = f_entry.metadata() else { continue };
				let len = meta.len();
				let mtime = meta.modified().unwrap_or(std::time::SystemTime::UNIX_EPOCH);
				if mtime > latest {
					latest = mtime;
				}
				total = total.saturating_add(len);
				segs.push((path, len, mtime));
			}
		}
		if !segs.is_empty() {
			let is_current = g_path == current_guest_dir;
			guests.push((is_current, latest, g_path, segs));
		}
	}

	if total <= total_max_bytes {
		return 0;
	}

	// Evict inactive guests (oldest latest-mtime first) before touching the active guest.
	guests.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)).then_with(|| a.2.cmp(&b.2)));
	let mut removed = 0usize;
	for (_, _, _, mut segs) in guests {
		if total <= total_max_bytes {
			break;
		}
		segs.sort_by(|a, b| a.2.cmp(&b.2).then_with(|| a.0.cmp(&b.0)));
		for (path, size, _) in segs {
			if total <= total_max_bytes {
				break;
			}
			if keep.is_some_and(|k| k == path) {
				continue;
			}
			if std::fs::remove_file(&path).is_ok() {
				total = total.saturating_sub(size);
				removed += 1;
			}
		}
	}
	removed
}

fn prune_on_write(dir: &Path, version: u64, keep: Option<&Path>) {
	if let Some((aot_root, current_guest_dir)) = parse_guest_version_dir(dir, version) {
		let total_max = max_total_cache_bytes();
		let guest_max = max_guest_cache_bytes(total_max);
		let _ = prune_dir(dir, version, guest_max, keep);
		let _ = prune_guests_total(&aot_root, &current_guest_dir, version, total_max, keep);
	} else {
		let _ = prune_dir(dir, version, max_cache_bytes(), keep);
	}
}

/// What a lookup goes by: everything in [`Key`] except the physical page.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Idx {
	rip: u64,
	cs_base: u64,
	mode: u32,
	cs_limit: u32,
	ss_big: u32,
}

impl std::hash::Hash for Idx {
	#[inline]
	fn hash<H: std::hash::Hasher>(&self, state: &mut H) {
		state.write_u64(self.rip);
		state.write_u64(self.cs_base);
		state.write_u64(((self.mode as u64) << 32) | self.cs_limit as u64);
		state.write_u32(self.ss_big);
	}
}

impl Idx {
	fn of(k: &Key) -> Idx {
		Idx { rip: k.rip, cs_base: k.cs_base, mode: k.mode, cs_limit: k.cs_limit, ss_big: k.ss_big }
	}
}

#[derive(Clone)]
pub struct Cand {
	pub(crate) off: u16,
	pub(crate) code_len: u16,
	pub(crate) bytes: Vec<u8>,
	pub(crate) bytes_2: Vec<u8>,
	pub(crate) block: CompiledBlock,
}

/// Zero-copy view of a single AOT cache record backed directly by its segment mmap.
pub struct CandView<'a> {
	pub(crate) off: u16,
	pub(crate) code_len: u16,
	pub(crate) bytes: &'a [u8],
	pub(crate) bytes_2: &'a [u8],
	pub(crate) align: u64,
	pub(crate) len: u64,
	pub(crate) code: &'a [u8],
	code_compressed: bool,
	raw_code_len: usize,
	relocs_raw: &'a [u8],
	slots_raw: &'a [u8],
}

impl<'a> CandView<'a> {
	#[inline]
	pub(crate) fn relocs(&self) -> impl Iterator<Item = (u32, u32, u32)> + 'a {
		self.relocs_raw.chunks_exact(12).map(|c| {
			(
				u32::from_le_bytes(c[0..4].try_into().unwrap()),
				u32::from_le_bytes(c[4..8].try_into().unwrap()),
				u32::from_le_bytes(c[8..12].try_into().unwrap()),
			)
		})
	}

	#[allow(dead_code)]
	#[inline]
	pub(crate) fn slots_len(&self) -> usize {
		self.slots_raw.len() / 9
	}

	#[inline]
	pub(crate) fn slots(&self) -> impl Iterator<Item = Option<u64>> + 'a {
		self.slots_raw.chunks_exact(9).map(|c| {
			if c[0] != 0 {
				Some(u64::from_le_bytes(c[1..9].try_into().unwrap()))
			} else {
				None
			}
		})
	}

	/// Returns raw host machine code, borrowing directly from the mmap when uncompressed.
	pub(crate) fn decode_code(&self) -> Option<std::borrow::Cow<'a, [u8]>> {
		if !self.code_compressed {
			return Some(std::borrow::Cow::Borrowed(self.code));
		}
		let out = miniz_oxide::inflate::decompress_to_vec_with_limit(self.code, self.raw_code_len).ok()?;
		if out.len() != self.raw_code_len {
			return None;
		}
		Some(std::borrow::Cow::Owned(out))
	}

	pub(crate) fn to_owned(&self) -> Option<Cand> {
		let code = self.decode_code()?.into_owned();
		let relocs = self.relocs().collect();
		let slots = self.slots().collect();
		Some(Cand {
			off: self.off,
			code_len: self.code_len,
			bytes: self.bytes.to_vec(),
			bytes_2: self.bytes_2.to_vec(),
			block: CompiledBlock {
				code,
				align: self.align,
				relocs,
				slots,
				len: self.len,
			},
		})
	}
}

pub struct Record {
	idx: Idx,
	cand: Cand,
}

impl Record {
	pub(crate) fn new(key: &Key, off: u16, code_len: u16, bytes: &[u8], bytes_2: &[u8], block: &CompiledBlock) -> Record {
		Record { idx: Idx::of(key), cand: Cand { off, code_len, bytes: bytes.to_vec(), bytes_2: bytes_2.to_vec(), block: block.clone() } }
	}
}

const NO_ENTRY: u32 = u32::MAX;

#[derive(Clone, Copy)]
struct MapEntry {
	seg: u32,
	off: u32,
	next: u32,
}

/// The loaded cache: an index of every record of every segment of the current version.
/// Records are decoded only when a lookup hits their address.
pub struct Db {
	dir: PathBuf,
	version: u64,
	segs: Vec<memmap2::Mmap>,
	seg_v3: Vec<bool>,
	/// Head index into `entries` by address (flat intrusive list avoids per-key Vec allocations).
	map: FastMap<Idx, u32>,
	entries: Vec<MapEntry>,
	/// Compact L1-resident bloom filter of RIP pages (`rip >> 12`) present in `map`.
	#[cfg(feature = "machine")]
	rip_page_bloom: Box<[u64; 512]>,
	/// Cross-batch dedup and per-Idx SMC version cap for segments written in this session.
	session_written: std::sync::Mutex<FastMap<Idx, (u64, u8)>>,
	pub records: usize,
	pub segments: usize,
	pub load_ms: f64,
}

fn fnv(h: &mut u64, bytes: &[u8]) {
	for &b in bytes {
		*h ^= b as u64;
		*h = h.wrapping_mul(0x100_0000_01B3);
	}
}

// Bumped from 13 to 14 after deferring 64-bit canonical checks to TLB-miss slow path and adding intra-block TLB caching.
// Bumped from 16 to 17 for STI IF 0->1 interrupt shadow in machine mode (invalidates stale v16 blocks missing OFF_INHIBIT).
// Bumped from 17 to 18 for non-flat seg_cache, Xlat_m8 inline IR, and PM Iretd/Int_imm8/16-bit far HRT fast paths.
// Bumped from 18 to 19 after adding HELPER_OUT_N (17) and HELPER_IN_N (18) in compile.rs.
// Bumped from 19 to 20 for packed (cs_base, cs_limit) in JmpEntry.cs_base and IOPL==3 port I/O fast path.
// Bumped from 20 to 21 for non-readonly OFF_JMP_CACHE reload in emit_jmp_cache_exit across hle_pm_step slot swaps.
// Bumped from 21 to 22 after rejecting straddling secondary region blocks and hashing opts.fastmem into version.
// Bumped from 22 to 23 for VJA3 per-record deflated host_code, straddling #UD phys_page_2, and unmapped #PF AOT skip.
// Bumped from 23 to 24 for 32-bit CB_RUST_REPLACE (0xC3) HELPER_HLE lowering in compile.rs.
// Bumped from 24 to 25 for 16-bit Retfd CB_FAR_PM and PM16 MOV SS HELPER_LOAD_SEG lowering in compile.rs.
// Bumped from 25 to 26 for 64-bit SYSCALL/SYSRETQ CB_SWAP_CPL64 in-JIT peer TlbSlot chaining.
// Bumped from 26 to 27 for CB_INT1A (0x1A) RAX/RCX/RDX reload in compile.rs hle_op.
// Bumped from 27 to 28 for inline CPUID CB_CPUID (0xF6) HELPER_HLE lowering in compile.rs and JMP_CACHE_SET_BITS 14 -> 15.
// Bumped from 28 to 29 for JitState::irr_class gating MOV CR8, r64 exits in compile.rs.
// Bumped from 29 to 30 for 32-bit sti; sysexit folding in compile.rs.
// Bumped from 30 to 31 for near sti; ret shadow folding in compile.rs.
// Bumped from 31 to 32 for CB_XSAVE (0xF4), CB_LLDT_NULL (0xF5), and MOV CR0.TS fast path in compile.rs.
// Bumped from 32 to 33 for CR0.MP/EM/TS, near sti; call, 64-bit CB_INVLPG_PM, and inline RDRAND/RDSEED.
// Bumped from 33 to 34 for inline #UD/#NM checks in xsave_op() avoiding evict_jmp_cache.
// Bumped from 34 to 35 for 64-bit sti; hlt folding into CB_STI_HLT_PM.
// Bumped from 35 to 36 for CODE_PAGE2 trailing page-2 bytes in VJA3 records.
// Bumped from 36 to 37 for inline data-page CB_INVLPG_PM return code 1 in compile.rs.
// Bumped from 37 to 38 for Rdsspd/Rdsspq NOPs and Xsaves/Xrstors CB_XSAVE lowering.
// Bumped from 38 to 39 for in-place 64-bit MOV CR3 slot swap CB_SWAP_CR3 (0xF3).
// Bumped from 40 to 41 for inline MOV CR2, r64/r32 in compile.rs.
// Bumped from 41 to 42 for inline WRMSR IA32_PRED_CMD (0x49) no-op and Fninit (CB_FNINIT=0xF2).
// Bumped from 42 to 43 for LSL (CB_LSL=0xF1) and SSE3/AVX MOVSLDUP/MOVSHDUP.
// Bumped from 43 to 44 for 32-bit available-TSS LTR fast path (CB_LTR=0xF0).
// Bumped from 44 to 45 for 32/64-bit MOV CR4, r support in compile.rs.
// Bumped from 45 to 46 for CB_FLUSH_TLB_ALL=0xEF, 3-byte FE 38 <id> page_info len,
// load_ss_real_mode save/restore, and real-mode IRET 0x7FD5 mask.
// Bumped from 46 to 47 for 32-bit CPL0 rep insw/rep outsw fast path (CB_REP_INSW=0xEE, CB_REP_OUTSW=0xED).
// Bumped from 47 to 48 for 32-bit CB_GUEST_HLE (0xC0) HELPER_HLE lowering in compile.rs.
// Bumped from 48 to 49 for CB_LAR=0xEC and folded sti; jmp r/m and sti; jcc in compile.rs.
// Bumped from 49 to 50 for tlb_probe addend hoist, LIDT/LGDT/SIDT/SGDT, and folded sti; cli in compile.rs.
// Bumped from 50 to 51 for 32-byte JmpEntry layout (u32 len, u32 epoch), CB_MOV_DR=0xEB,
// 16-bit MOV CR3, and V86 far CALL/JMP/RETF in compile.rs.
// Bumped from 51 to 52 for 32-bit FS/GS and flat absolute disp32 TLB-cache tagging,
// 16/32-bit MOV CR0 via CB_FAR_PM, 16-bit MOV SS / STI shadow chain when irq_pending == 0,
// and V86 IOPL=3 IRETW in compile.rs.
// Bumped from 52 to 53 for constant-folded CS jmp_cache key, deferred 32-bit flat-segment
// limit check, 3-insn CR4.PGE toggle fold, MSR_MCG_CAP=0x179, 64-bit MOV DR0..DR7, 16-bit
// unpaged same-CR3 fast path, CB_IO_IOPB=0xEA, 16-bit PM INT imm8 via CB_INT_PM, and
// NMI/IF-gated MOV SS inhibit in compile.rs.
// Bumped from 53 to 54 for packing ss_big into JmpEntry.len bit 31 (!is64) and chaining
// 16-bit PM MOV SS.big flips, hoisted branch2 store_state_mode, single-predecessor forward
// TLB/seg cache propagation, and 16/32-bit CB_IO_IOPB=0xEA in compile.rs.
// Bumped from 54 to 55 for 16/32-bit INVALID_TLB_PAGE_32 sentinel (cuts emit_tlb_cache_check
// 4->2 ops), is_u32_clean mask_w(32) skip, and 32-bit non-flat SS.big / ss_flat checks in compile.rs.
// Bumped from 55 to 56 for invalidating tlb_cache entries on slow-path misses in mem_read,
// mem_read_qwords, mem_write_block, and mem_write so cross-page misses never reuse the previous
// page's (page, addend) tagged with the new page's last_lin (prevented Win10 0x0A BSOD).
const AOT_CODEGEN_ABI_VERSION: u32 = 56;

/// The cache version: explicit codegen ABI version and the host ISA flags.
pub fn version(isa_flags: &str, amd: bool) -> u64 {
	static BASE_HASH: std::sync::OnceLock<u64> = std::sync::OnceLock::new();
	let mut h = *BASE_HASH.get_or_init(|| {
		let mut base = 0xCBF2_9CE4_8422_2325u64;
		fnv(&mut base, &AOT_CODEGEN_ABI_VERSION.to_le_bytes());
		fnv(&mut base, std::env::consts::ARCH.as_bytes());
		// Bind cache version to JitState layout so adding or reordering fields
		// (such as in8_cb in 0b0b0ef9) can never reuse stale .vja segments and SIGSEGV.
		let layout: [usize; 10] = [
			std::mem::size_of::<crate::JitState>(),
			std::mem::offset_of!(crate::JitState, out8_cb),
			std::mem::offset_of!(crate::JitState, in8_cb),
			std::mem::offset_of!(crate::JitState, out_n_cb),
			std::mem::offset_of!(crate::JitState, in_n_cb),
			std::mem::offset_of!(crate::JitState, code_page),
			std::mem::offset_of!(crate::JitState, tlb_r),
			std::mem::offset_of!(crate::JitState, tlb_w),
			std::mem::offset_of!(crate::JitState, jmp_cache),
			std::mem::offset_of!(crate::JitState, mem_base),
		];
		for v in layout {
			fnv(&mut base, &(v as u64).to_le_bytes());
		}
		fnv(&mut base, b"cranelift 0.138");
		base
	});
	fnv(&mut h, isa_flags.as_bytes());
	fnv(&mut h, &[amd as u8]);
	h
}

/// Cache version variant that also binds `opts.fastmem` (which omits inline `code_watch` checks).
pub fn version_with_fastmem(isa_flags: &str, amd: bool, fastmem: bool) -> u64 {
	let mut h = version(isa_flags, amd);
	fnv(&mut h, &[fastmem as u8]);
	h
}

/// Cache version variant that also isolates non-default Cranelift `opt_level`
/// and region-forming settings while keeping the default (`none`, 1-block) hash unchanged.
pub fn version_with_codegen_opts(
	isa_flags: &str,
	amd: bool,
	fastmem: bool,
	opt_level: &str,
	max_region_blocks: usize,
	region_back: u64,
	region_fwd: u64,
) -> u64 {
	let mut h = version_with_fastmem(isa_flags, amd, fastmem);
	if opt_level == "none" && max_region_blocks == 1 {
		return h;
	}
	fnv(&mut h, b"codegen-opts");
	fnv(&mut h, &(opt_level.len() as u64).to_le_bytes());
	fnv(&mut h, opt_level.as_bytes());
	fnv(&mut h, &(max_region_blocks as u64).to_le_bytes());
	if max_region_blocks > 1 {
		fnv(&mut h, &region_back.to_le_bytes());
		fnv(&mut h, &region_fwd.to_le_bytes());
	}
	h
}

/// `$VIBEBOX_CACHE/aot`, else `~/.cache/vibebox/aot`.
pub fn default_dir() -> PathBuf {
	if let Some(c) = std::env::var_os("VIBEBOX_CACHE") {
		return PathBuf::from(c).join("aot");
	}
	let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."));
	home.join(".cache/vibebox/aot")
}

/// Partitioned AOT subdirectory for a guest execution mode/preset tag (e.g. `"m16"`, `"m32"`, `"m64"`).
pub fn mode_subdir(base: &Path, tag: &str) -> PathBuf {
	base.join(tag)
}

/// Sanitizes a guest label into a short lowercase ASCII directory slug.
pub fn sanitize_guest_slug(raw: &str) -> String {
	let mut out = String::with_capacity(raw.len().min(32));
	let mut prev_sep = true;
	for b in raw.bytes() {
		if b.is_ascii_alphanumeric() {
			out.push(b.to_ascii_lowercase() as char);
			prev_sep = false;
		} else if !prev_sep {
			out.push('-');
			prev_sep = true;
		}
		if out.len() >= 32 {
			break;
		}
	}
	while out.ends_with('-') {
		out.pop();
	}
	if out.is_empty() {
		"guest".to_string()
	} else {
		out
	}
}

/// Builds a stable, collision-resistant directory key (`<slug>-<16-hex-fnv1a64>`) for one guest.
pub fn guest_key(slug_hint: &str, identity_parts: &[&str]) -> String {
	let slug = sanitize_guest_slug(slug_hint);
	let mut h = 0xCBF2_9CE4_8422_2325u64;
	for part in identity_parts {
		fnv(&mut h, &(part.len() as u64).to_le_bytes());
		fnv(&mut h, part.as_bytes());
	}
	format!("{slug}-{h:016x}")
}

/// Guest-isolated AOT root (`<base>/guests/<key>`) so unrelated guests never evict each other.
pub fn guest_subdir(base: &Path, key: &str) -> PathBuf {
	base.join(GUESTS_DIR_NAME).join(key)
}

/// Version-isolated AOT subdirectory so binaries with different codegen/ISA versions never share
/// or prune each other's segments.
pub fn version_subdir(base: &Path, version: u64) -> PathBuf {
	base.join(format!("v{version:016x}"))
}

struct Rd<'a> {
	b: &'a [u8],
	p: usize,
}

impl<'a> Rd<'a> {
	fn take(&mut self, n: usize) -> Option<&'a [u8]> {
		let s = self.b.get(self.p..self.p.checked_add(n)?)?;
		self.p += n;
		Some(s)
	}
	fn u16(&mut self) -> Option<u16> {
		Some(u16::from_le_bytes(self.take(2)?.try_into().ok()?))
	}
	fn u32(&mut self) -> Option<u32> {
		Some(u32::from_le_bytes(self.take(4)?.try_into().ok()?))
	}
	fn u8(&mut self) -> Option<u8> {
		Some(self.take(1)?[0])
	}
	fn u64(&mut self) -> Option<u64> {
		Some(u64::from_le_bytes(self.take(8)?.try_into().ok()?))
	}
}

fn encode_record_code(code: &[u8]) -> (u8, std::borrow::Cow<'_, [u8]>) {
	// Store newly written records uncompressed so from_aot() borrows directly from the mmap
	// with zero per-block inflate overhead. Readers still accept legacy CODE_DEFLATE records.
	(CODE_RAW, std::borrow::Cow::Borrowed(code))
}

fn read_record_tail<'a>(r: &mut Rd<'a>, off: u16, code_len: u16, bytes: &'a [u8], is_v3: bool) -> Option<CandView<'a>> {
	let align = r.u64()?;
	let len = r.u64()?;
	let (code_compressed, raw_code_len, nc, has_page2) = if is_v3 {
		let flags = r.u8()?;
		let has_page2 = (flags & CODE_PAGE2) != 0;
		let raw_nc = r.u32()? as usize;
		let nc = r.u32()? as usize;
		if raw_nc > MAX_HOST_CODE_BYTES {
			return None;
		}
		match flags & !CODE_PAGE2 {
			CODE_RAW if nc == raw_nc => (false, raw_nc, nc, has_page2),
			CODE_DEFLATE => (true, raw_nc, nc, has_page2),
			_ => return None,
		}
	} else {
		let nc = r.u32()? as usize;
		(false, nc, nc, false)
	};
	let code = r.take(nc)?;
	let nr = r.u32()? as usize;
	let relocs_raw = r.take(nr.checked_mul(12)?)?;
	let ns = r.u32()? as usize;
	let slots_raw = r.take(ns.checked_mul(9)?)?;
	let bytes_2 = if has_page2 {
		let nb2 = r.u8()? as usize;
		if nb2 == 0 || nb2 > 14 {
			return None;
		}
		r.take(nb2)?
	} else {
		&[]
	};
	if nr > 0 {
		// a relocation must lie inside the decoded code: a corrupt segment must not patch past it
		let max_reloc_off = raw_code_len.checked_sub(8)?;
		for c in relocs_raw.chunks_exact(12) {
			let o = u32::from_le_bytes(c[0..4].try_into().unwrap()) as usize;
			let n = u32::from_le_bytes(c[4..8].try_into().unwrap());
			let i = u32::from_le_bytes(c[8..12].try_into().unwrap()) as usize;
			if o > max_reloc_off {
				return None;
			}
			if n == crate::compile::RELOC_SLOT && i >= ns {
				return None;
			}
		}
	}
	Some(CandView { off, code_len, bytes, bytes_2, align, len, code, code_compressed, raw_code_len, relocs_raw, slots_raw })
}

fn read_record_view<'a>(r: &mut Rd<'a>, is_v3: bool) -> Option<(Idx, CandView<'a>)> {
	let idx = Idx { rip: r.u64()?, cs_base: r.u64()?, mode: r.u32()?, cs_limit: r.u32()?, ss_big: r.u32()? };
	let off = r.u16()?;
	let code_len = r.u16()?;
	let nb = r.u16()? as usize;
	let bytes = r.take(nb)?;
	let view = read_record_tail(r, off, code_len, bytes, is_v3)?;
	Some((idx, view))
}

#[allow(dead_code)]
fn read_record(r: &mut Rd, is_v3: bool) -> Option<Record> {
	let (idx, view) = read_record_view(r, is_v3)?;
	Some(Record { idx, cand: view.to_owned()? })
}

fn write_record_with_code(out: &mut Vec<u8>, rec: &Record, flags: u8, payload: &[u8]) {
	let i = &rec.idx;
	let c = &rec.cand;
	out.extend_from_slice(&i.rip.to_le_bytes());
	out.extend_from_slice(&i.cs_base.to_le_bytes());
	out.extend_from_slice(&i.mode.to_le_bytes());
	out.extend_from_slice(&i.cs_limit.to_le_bytes());
	out.extend_from_slice(&i.ss_big.to_le_bytes());
	out.extend_from_slice(&c.off.to_le_bytes());
	out.extend_from_slice(&c.code_len.to_le_bytes());
	out.extend_from_slice(&(c.bytes.len() as u16).to_le_bytes());
	out.extend_from_slice(&c.bytes);
	out.extend_from_slice(&c.block.align.to_le_bytes());
	out.extend_from_slice(&c.block.len.to_le_bytes());
	let has_page2 = !c.bytes_2.is_empty();
	out.push(if has_page2 { flags | CODE_PAGE2 } else { flags });
	out.extend_from_slice(&(c.block.code.len() as u32).to_le_bytes());
	out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
	out.extend_from_slice(payload);
	out.extend_from_slice(&(c.block.relocs.len() as u32).to_le_bytes());
	for &(o, ns, idx) in &c.block.relocs {
		out.extend_from_slice(&o.to_le_bytes());
		out.extend_from_slice(&ns.to_le_bytes());
		out.extend_from_slice(&idx.to_le_bytes());
	}
	out.extend_from_slice(&(c.block.slots.len() as u32).to_le_bytes());
	for s in &c.block.slots {
		out.push(s.is_some() as u8);
		out.extend_from_slice(&s.unwrap_or(0).to_le_bytes());
	}
	if has_page2 {
		out.push(c.bytes_2.len() as u8);
		out.extend_from_slice(&c.bytes_2);
	}
}

#[cfg(test)]
fn write_record(out: &mut Vec<u8>, rec: &Record) {
	let (flags, payload) = encode_record_code(&rec.cand.block.code);
	write_record_with_code(out, rec, flags, &payload);
}

#[cfg(test)]
fn write_record_deflated(out: &mut Vec<u8>, rec: &Record) {
	let z = miniz_oxide::deflate::compress_to_vec(&rec.cand.block.code, 1);
	let (flags, payload) = if z.len() < rec.cand.block.code.len() {
		(CODE_DEFLATE, std::borrow::Cow::Owned(z))
	} else {
		(CODE_RAW, std::borrow::Cow::Borrowed(rec.cand.block.code.as_slice()))
	};
	write_record_with_code(out, rec, flags, &payload);
}

#[inline]
fn parse_index_entry(e: &[u8]) -> (Idx, u32) {
	let rip = u64::from_le_bytes(e[0..8].try_into().unwrap());
	let cs_base = u64::from_le_bytes(e[8..16].try_into().unwrap());
	let mode = u32::from_le_bytes(e[16..20].try_into().unwrap());
	let cs_limit = u32::from_le_bytes(e[20..24].try_into().unwrap());
	let ss_big = u32::from_le_bytes(e[24..28].try_into().unwrap());
	let off = u32::from_le_bytes(e[28..32].try_into().unwrap());
	(Idx { rip, cs_base, mode, cs_limit, ss_big }, off)
}

impl Db {
	/// Loads every segment of `version` in `dir` (a missing directory is an empty cache).
	pub fn open(dir: &Path, version: u64) -> Db {
		Self::open_with_budget(dir, version, 0, 0).expect("unbounded Db::open_with_budget")
	}

	/// Single-scan open that checks `(max_records, max_segments)` on segment footers before
	/// mapping each file (`0` disables a limit). Returns `Err((records, segments))` as soon
	/// as either limit is exceeded, avoiding a redundant directory scan and large mmaps.
	pub fn open_with_budget(
		dir: &Path,
		version: u64,
		max_records: u64,
		max_segments: usize,
	) -> Result<Db, (u64, usize)> {
		use std::io::{Read, Seek, SeekFrom};
		let t = std::time::Instant::now();
		let mut db = Db {
			dir: dir.to_path_buf(),
			version,
			segs: Vec::new(),
			seg_v3: Vec::new(),
			map: FastMap::default(),
			entries: Vec::new(),
			#[cfg(feature = "machine")]
			rip_page_bloom: Box::new([0u64; 512]),
			session_written: std::sync::Mutex::new(FastMap::default()),
			records: 0,
			segments: 0,
			load_ms: 0.0,
		};
		let Ok(rd) = std::fs::read_dir(dir) else { return Ok(db) };
		let max_bytes = if parse_guest_version_dir(dir, version).is_some() {
			max_guest_cache_bytes(max_total_cache_bytes())
		} else {
			max_cache_bytes()
		};
		let check_budget = max_records > 0 || max_segments > 0;
		let mut loaded: Vec<(PathBuf, memmap2::Mmap, usize, usize, bool)> = Vec::new();
		let mut total_bytes = 0u64;
		let mut budget_records = 0u64;
		let mut budget_segments = 0usize;

		for entry in rd.filter_map(|e| e.ok()) {
			let path = entry.path();
			if path.extension().is_none_or(|x| x != "vja") {
				continue;
			}
			// Skip foreign-version segments by filename without opening or deleting them.
			let name_ver = segment_filename_version(&path);
			if name_ver.is_some_and(|v| v != version) {
				continue;
			}
			let Ok(meta) = entry.metadata() else { continue };
			let len = meta.len();
			if len < 28 {
				continue;
			}
			let Ok(mut file) = std::fs::File::open(&path) else { continue };
			if check_budget {
				if name_ver.is_none() {
					let mut header = [0u8; 12];
					if file.read_exact(&mut header).is_err() {
						continue;
					}
					if (&header[..4] != MAGIC && &header[..4] != MAGIC_V2) || u64::from_le_bytes(header[4..12].try_into().unwrap()) != version {
						continue;
					}
				}
				let mut footer = [0u8; 16];
				if file.seek(SeekFrom::End(-16)).is_err() || file.read_exact(&mut footer).is_err() {
					continue;
				}
				if &footer[12..16] != INDEX_MAGIC {
					continue;
				}
				let n = u32::from_le_bytes(footer[0..4].try_into().unwrap()) as u64;
				let at = u64::from_le_bytes(footer[4..12].try_into().unwrap());
				if at.checked_add(n.saturating_mul(32)) != Some(len - 16) {
					continue;
				}
				budget_segments += 1;
				budget_records = budget_records.saturating_add(n);
				if (max_segments > 0 && budget_segments > max_segments)
					|| (max_records > 0 && budget_records > max_records)
				{
					return Err((budget_records, budget_segments));
				}
			}
			// a segment is never written in place (temporary name, then rename)
			let Ok(b) = (unsafe { memmap2::Mmap::map(&file) }) else { continue };
			let is_v3 = b.len() >= 12 && &b[..4] == MAGIC;
			let is_v2 = b.len() >= 12 && &b[..4] == MAGIC_V2;
			if b.len() < 28 || (!is_v3 && !is_v2) || u64::from_le_bytes(b[4..12].try_into().unwrap()) != version || &b[b.len() - 4..] != INDEX_MAGIC {
				continue;
			}
			let n = u32::from_le_bytes(b[b.len() - 16..b.len() - 12].try_into().unwrap()) as usize;
			let at = u64::from_le_bytes(b[b.len() - 12..b.len() - 4].try_into().unwrap()) as usize;
			if at.checked_add(n.saturating_mul(32)) != Some(b.len() - 16) {
				continue;
			}
			total_bytes = total_bytes.saturating_add(b.len() as u64);
			loaded.push((path, b, n, at, is_v3));
		}

		// Skip loading oldest valid segments when over budget; never delete files during open().
		if total_bytes > max_bytes {
			let mut by_age: Vec<(std::time::SystemTime, usize)> = loaded
				.iter()
				.enumerate()
				.map(|(i, (path, _, _, _, _))| {
					let mtime = std::fs::metadata(path).and_then(|m| m.modified()).unwrap_or(std::time::SystemTime::UNIX_EPOCH);
					(mtime, i)
				})
				.collect();
			by_age.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| loaded[a.1].0.cmp(&loaded[b.1].0)));
			let mut drop_flags = vec![false; loaded.len()];
			let mut dropped_segments = 0usize;
			let mut dropped_bytes = 0u64;
			for (_, i) in by_age {
				if total_bytes <= max_bytes {
					break;
				}
				let seg_len = loaded[i].1.len() as u64;
				total_bytes = total_bytes.saturating_sub(seg_len);
				dropped_bytes = dropped_bytes.saturating_add(seg_len);
				dropped_segments += 1;
				drop_flags[i] = true;
			}
			if dropped_segments > 0 {
				eprintln!(
					"[jit] aot {}: skipped {} oldest segment(s) ({:.1} MiB) over {:.1} MiB budget",
					dir.display(),
					dropped_segments,
					dropped_bytes as f64 / (1024.0 * 1024.0),
					max_bytes as f64 / (1024.0 * 1024.0),
				);
			}
			let mut kept = Vec::with_capacity(loaded.len());
			for (i, item) in loaded.into_iter().enumerate() {
				if !drop_flags[i] {
					kept.push(item);
				}
			}
			loaded = kept;
		}

		// Sort ascending (oldest first) so prepending reversed index entries leaves the newest
		// segment and lowest in-segment record at the head of each address chain.
		loaded.sort_by(|a, b| a.0.cmp(&b.0));

		let total_records: usize = loaded.iter().map(|(_, _, n, _, _)| *n).sum();
		db.segs.reserve(loaded.len());
		db.seg_v3.reserve(loaded.len());
		db.map.reserve(total_records);
		db.entries.reserve(total_records);

		for (_, b, n, at, is_v3) in loaded {
			let seg = db.segs.len() as u32;
			db.segments += 1;
			let idx_bytes = &b[at..at + n * 32];
			for chunk in idx_bytes.chunks_exact(32).rev() {
				let (idx, off) = parse_index_entry(chunk);
				if off as usize >= at {
					continue;
				}
				let next_idx = db.entries.len();
				if next_idx >= NO_ENTRY as usize {
					break;
				}
				let slot = db.map.entry(idx).or_insert(NO_ENTRY);
				db.entries.push(MapEntry { seg, off, next: *slot });
				*slot = next_idx as u32;
				#[cfg(feature = "machine")]
				{
					let page = idx.rip >> 12;
					let h1 = page.wrapping_mul(0x9E37_79B9_7F4A_7C15);
					let h2 = h1.rotate_left(23) ^ page.wrapping_mul(0x517C_C1B7_2722_0A95);
					let b1 = (h1 >> 49) as usize;
					let b2 = (h2 >> 49) as usize;
					db.rip_page_bloom[b1 >> 6] |= 1u64 << (b1 & 63);
					db.rip_page_bloom[b2 >> 6] |= 1u64 << (b2 & 63);
				}
				db.records += 1;
			}
			db.segs.push(b);
			db.seg_v3.push(is_v3);
		}
		db.load_ms = t.elapsed().as_secs_f64() * 1e3;
		Ok(db)
	}

	/// True when any cached segment holds a record at `key`'s address.
	#[cfg(feature = "machine")]
	#[inline]
	pub(crate) fn contains_key(&self, key: &Key) -> bool {
		let page = key.rip >> 12;
		let h1 = page.wrapping_mul(0x9E37_79B9_7F4A_7C15);
		let h2 = h1.rotate_left(23) ^ page.wrapping_mul(0x517C_C1B7_2722_0A95);
		let b1 = (h1 >> 49) as usize;
		let b2 = (h2 >> 49) as usize;
		if (self.rip_page_bloom[b1 >> 6] & (1u64 << (b1 & 63))) == 0
			|| (self.rip_page_bloom[b2 >> 6] & (1u64 << (b2 & 63))) == 0
		{
			return false;
		}
		self.map.contains_key(&Idx::of(key))
	}

	/// Zero-copy lookup: returns a view into the segment mmap for the first matching record.
	#[allow(dead_code)]
	pub(crate) fn find_view(&self, key: &Key, matches: impl FnMut(u16, &[u8]) -> bool) -> Option<CandView<'_>> {
		self.find_view_p2(key, matches, |bytes_2| bytes_2.is_empty())
	}

	/// Zero-copy lookup validating both page-1 bytes and optional page-2 bytes for straddling blocks.
	pub(crate) fn find_view_p2(
		&self,
		key: &Key,
		mut matches: impl FnMut(u16, &[u8]) -> bool,
		mut matches_p2: impl FnMut(&[u8]) -> bool,
	) -> Option<CandView<'_>> {
		let mut cur = *self.map.get(&Idx::of(key))?;
		while cur != NO_ENTRY {
			let entry = self.entries[cur as usize];
			cur = entry.next;
			let b = &self.segs[entry.seg as usize];
			// off, code_len and the bytes sit at fixed places after the 28-byte address part
			let Some(p) = (entry.off as usize).checked_add(28) else { continue };
			let Some(hdr) = p.checked_add(6).and_then(|e| b.get(p..e)) else { continue };
			let o = u16::from_le_bytes([hdr[0], hdr[1]]);
			let code_len = u16::from_le_bytes([hdr[2], hdr[3]]);
			let n = u16::from_le_bytes([hdr[4], hdr[5]]) as usize;
			let bytes_start = p + 6;
			let Some(bytes_end) = bytes_start.checked_add(n) else { continue };
			let Some(bytes) = b.get(bytes_start..bytes_end) else { continue };
			if !matches(o, bytes) {
				continue;
			}
			let is_v3 = self.seg_v3.get(entry.seg as usize).copied().unwrap_or(false);
			let mut r = Rd { b, p: bytes_end };
			if let Some(view) = read_record_tail(&mut r, o, code_len, bytes, is_v3) {
				if matches_p2(view.bytes_2) {
					return Some(view);
				}
			}
		}
		None
	}

	/// The records for this address whose code bytes `matches` accepts, decoded.
	#[allow(dead_code)]
	pub(crate) fn find(&self, key: &Key, matches: impl FnMut(u16, &[u8]) -> bool) -> Option<Cand> {
		self.find_view(key, matches).and_then(|v| v.to_owned())
	}

	/// True when the loaded segments already contain a record matching `r`'s index and bytes.
	fn contains_exact(&self, r: &Record) -> bool {
		let Some(mut cur) = self.map.get(&r.idx).copied() else { return false };
		while cur != NO_ENTRY {
			let entry = self.entries[cur as usize];
			cur = entry.next;
			let b = &self.segs[entry.seg as usize];
			let Some(p) = (entry.off as usize).checked_add(28) else { continue };
			let Some(hdr) = p.checked_add(6).and_then(|e| b.get(p..e)) else { continue };
			let o = u16::from_le_bytes([hdr[0], hdr[1]]);
			let code_len = u16::from_le_bytes([hdr[2], hdr[3]]);
			let n = u16::from_le_bytes([hdr[4], hdr[5]]) as usize;
			if o != r.cand.off || code_len != r.cand.code_len || n != r.cand.bytes.len() {
				continue;
			}
			let bytes_start = p + 6;
			let Some(bytes_end) = bytes_start.checked_add(n) else { continue };
			if let Some(bytes) = b.get(bytes_start..bytes_end)
				&& bytes == r.cand.bytes.as_slice()
			{
				let is_v3 = self.seg_v3.get(entry.seg as usize).copied().unwrap_or(false);
				let mut rd = Rd { b, p: bytes_end };
				if let Some(view) = read_record_tail(&mut rd, o, code_len, bytes, is_v3)
					&& view.bytes_2 == r.cand.bytes_2.as_slice()
				{
					return true;
				}
			}
		}
		false
	}

	/// Writes `records` as a new segment; returns its path (None when there is nothing to write).
	pub fn write(&self, records: &[Record]) -> std::io::Result<Option<PathBuf>> {
		if records.is_empty() {
			return Ok(None);
		}
		std::fs::create_dir_all(&self.dir)?;
		let mut session = self.session_written.lock().unwrap_or_else(|e| e.into_inner());
		let mut seen: FastMap<(Idx, u16, u16), Vec<usize>> = FastMap::default();
		let mut unique_recs: Vec<(&Record, u8, std::borrow::Cow<'_, [u8]>)> = Vec::with_capacity(records.len());
		let mut body_bytes = 12usize;
		for r in records {
			// Skip records already persisted in loaded segments to prevent duplicate .vja bloat.
			if self.contains_exact(r) {
				continue;
			}
			let mut h = 0xCBF2_9CE4_8422_2325u64;
			fnv(&mut h, &r.cand.off.to_le_bytes());
			fnv(&mut h, &r.cand.code_len.to_le_bytes());
			fnv(&mut h, &r.cand.bytes);
			fnv(&mut h, &r.cand.bytes_2);
			if let Some(&(last_h, count)) = session.get(&r.idx) {
				if last_h == h || count >= MAX_SESSION_VERSIONS_PER_IDX {
					continue;
				}
			}
			let k = (r.idx, r.cand.off, r.cand.code_len);
			let bucket = seen.entry(k).or_default();
			if bucket.iter().any(|&ui| unique_recs[ui].0.cand.bytes == r.cand.bytes && unique_recs[ui].0.cand.bytes_2 == r.cand.bytes_2) {
				continue;
			}
			session.entry(r.idx).and_modify(|e| { e.0 = h; e.1 = e.1.saturating_add(1); }).or_insert((h, 1));
			let (flags, payload) = encode_record_code(&r.cand.block.code);
			let p2_extra = if r.cand.bytes_2.is_empty() { 0 } else { 1 + r.cand.bytes_2.len() };
			bucket.push(unique_recs.len());
			body_bytes += 63 + r.cand.bytes.len() + payload.len() + r.cand.block.relocs.len() * 12 + r.cand.block.slots.len() * 9 + p2_extra;
			unique_recs.push((r, flags, payload));
		}
		if unique_recs.is_empty() {
			return Ok(None);
		}
		let total_cap = body_bytes + unique_recs.len() * 32 + 16;
		let mut out = Vec::with_capacity(total_cap);
		out.extend_from_slice(MAGIC);
		out.extend_from_slice(&self.version.to_le_bytes());
		let mut index = Vec::with_capacity(unique_recs.len() * 32);
		for (r, flags, payload) in &unique_recs {
			let off = out.len() as u32;
			write_record_with_code(&mut out, r, *flags, payload);
			let i = &r.idx;
			for v in [i.rip, i.cs_base] {
				index.extend_from_slice(&v.to_le_bytes());
			}
			for v in [i.mode, i.cs_limit, i.ss_big, off] {
				index.extend_from_slice(&v.to_le_bytes());
			}
		}
		let at = out.len() as u64;
		out.extend_from_slice(&index);
		out.extend_from_slice(&(unique_recs.len() as u32).to_le_bytes());
		out.extend_from_slice(&at.to_le_bytes());
		out.extend_from_slice(INDEX_MAGIC);
		// Monotonic suffix avoids overwriting an earlier segment when two flushes finish in the same ms.
		static SEG_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
		let ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
		let seq = SEG_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
		let name = format!("seg-v{:016x}-{ms}-{}-{seq}.vja", self.version, std::process::id());
		let tmp = self.dir.join(format!(".{name}.tmp"));
		std::fs::write(&tmp, &out)?;
		let path = self.dir.join(name);
		std::fs::rename(&tmp, &path)?;
		prune_on_write(&self.dir, self.version, Some(&path));
		Ok(Some(path))
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	struct TempDir(PathBuf);
	impl Drop for TempDir {
		fn drop(&mut self) {
			let _ = std::fs::remove_dir_all(&self.0);
		}
	}

	fn make_segment_bytes(version: u64, payload_len: usize) -> Vec<u8> {
		let rec = Record {
			idx: Idx { rip: 0x1000, cs_base: 0, mode: 1, cs_limit: 0xFFFF, ss_big: 0 },
			cand: Cand {
				off: 0,
				code_len: 1,
				bytes: vec![0x90],
				bytes_2: Vec::new(),
				block: CompiledBlock { code: vec![0xC3; payload_len], align: 16, relocs: Vec::new(), slots: Vec::new(), len: 1 },
			},
		};
		let mut out = Vec::new();
		out.extend_from_slice(MAGIC);
		out.extend_from_slice(&version.to_le_bytes());
		let off = out.len() as u32;
		write_record(&mut out, &rec);
		let at = out.len() as u64;
		for v in [rec.idx.rip, rec.idx.cs_base] {
			out.extend_from_slice(&v.to_le_bytes());
		}
		for v in [rec.idx.mode, rec.idx.cs_limit, rec.idx.ss_big, off] {
			out.extend_from_slice(&v.to_le_bytes());
		}
		out.extend_from_slice(&1u32.to_le_bytes());
		out.extend_from_slice(&at.to_le_bytes());
		out.extend_from_slice(INDEX_MAGIC);
		out
	}

	#[test]
	fn prune_dir_preserves_other_versions_and_enforces_budget_oldest_first() {
		let unique = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
		let dir = std::env::temp_dir().join(format!("vibe-jit-aot-test-{}-{unique}", std::process::id()));
		std::fs::create_dir_all(&dir).unwrap();
		let _guard = TempDir(dir.clone());

		let current_ver = 0x1234_5678_9ABC_DEF0u64;
		let other_ver = current_ver ^ 1;
		let other = dir.join(format!("seg-v{other_ver:016x}-100-1.vja"));
		let legacy_other = dir.join("seg-100-1.vja");
		let corrupt = dir.join("seg-101-1.vja");
		let old_ok = dir.join(format!("seg-v{current_ver:016x}-200-1.vja"));
		let mid_ok = dir.join("seg-300-1.vja");
		let new_ok = dir.join(format!("seg-v{current_ver:016x}-400-1.vja"));

		std::fs::write(&other, make_segment_bytes(other_ver, 512)).unwrap();
		std::fs::write(&legacy_other, make_segment_bytes(other_ver, 512)).unwrap();
		std::fs::write(&corrupt, b"BAD").unwrap();
		let seg_bytes = make_segment_bytes(current_ver, 512);
		let seg_len = seg_bytes.len() as u64;
		std::fs::write(&old_ok, &seg_bytes).unwrap();
		std::thread::sleep(std::time::Duration::from_millis(15));
		std::fs::write(&mid_ok, &seg_bytes).unwrap();
		std::thread::sleep(std::time::Duration::from_millis(15));
		std::fs::write(&new_ok, &seg_bytes).unwrap();

		let budget = seg_len * 2;
		let removed = prune_dir(&dir, current_ver, budget, Some(&new_ok));
		assert_eq!(removed, 1);
		assert!(other.exists(), "versioned other-version segment must not be deleted");
		assert!(legacy_other.exists(), "legacy other-version segment must not be deleted");
		assert!(corrupt.exists(), "short/in-flight segment must not be deleted");
		assert!(!old_ok.exists(), "oldest current-version segment should be evicted");
		assert!(mid_ok.exists(), "newer legacy current-version segment within budget should be kept");
		assert!(new_ok.exists(), "newest segment should be kept");

		let db = Db::open(&dir, current_ver);
		assert_eq!(db.segments, 2);
		assert_eq!(db.records, 2);
		assert!(other.exists(), "Db::open must not delete other-version segments");
		assert!(legacy_other.exists(), "Db::open must not delete legacy other-version segments");
		assert!(corrupt.exists(), "Db::open must not delete short/corrupt segments");

		let db_other = Db::open(&dir, other_ver);
		assert_eq!(db_other.segments, 2);
		assert_eq!(db_other.records, 2);
	}

	#[test]
	fn version_subdir_and_write_isolate_versions_without_wipeout() {
		let unique = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
		let base = std::env::temp_dir().join(format!("vibe-jit-aot-iso-{}-{unique}", std::process::id()));
		std::fs::create_dir_all(&base).unwrap();
		let _guard = TempDir(base.clone());

		let ver_a = 0x1111_2222_3333_4444u64;
		let ver_b = 0x5555_6666_7777_8888u64;
		let m32 = mode_subdir(&base, "m32");
		let dir_a = version_subdir(&m32, ver_a);
		let dir_b = version_subdir(&m32, ver_b);
		assert_ne!(dir_a, dir_b);

		let rec = Record {
			idx: Idx { rip: 0x4000, cs_base: 0, mode: 32, cs_limit: 0xFFFF_FFFF, ss_big: 1 },
			cand: Cand {
				off: 0,
				code_len: 1,
				bytes: vec![0x90],
				bytes_2: Vec::new(),
				block: CompiledBlock { code: vec![0xC3; 16], align: 16, relocs: Vec::new(), slots: Vec::new(), len: 1 },
			},
		};
		let db_a = Db::open(&dir_a, ver_a);
		let path_a = db_a.write(std::slice::from_ref(&rec)).unwrap().expect("expected segment path");
		assert!(path_a.file_name().unwrap().to_str().unwrap().starts_with(&format!("seg-v{ver_a:016x}-")));
		let db_b = Db::open(&dir_b, ver_b);
		let path_b = db_b.write(std::slice::from_ref(&rec)).unwrap().expect("expected segment path");
		assert!(path_b.file_name().unwrap().to_str().unwrap().starts_with(&format!("seg-v{ver_b:016x}-")));

		assert!(path_a.exists());
		assert!(path_b.exists());
		assert_eq!(Db::open(&dir_a, ver_a).records, 1);
		assert_eq!(Db::open(&dir_b, ver_b).records, 1);
		assert_eq!(segment_filename_version(&path_a), Some(ver_a));
		assert_eq!(segment_filename_version(&path_b), Some(ver_b));
	}

	#[test]
	fn find_view_reads_zero_copy_and_validates_relocs() {
		let unique = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
		let dir = std::env::temp_dir().join(format!("vibe-jit-aot-view-{}-{unique}", std::process::id()));
		std::fs::create_dir_all(&dir).unwrap();
		let _guard = TempDir(dir.clone());

		let ver = 0xCAFE_BABE_1234_5678u64;
		let key = Key { rip: 0x2000, cs_base: 0, page: 0, mode: 2, cs_limit: 0xFFFF_FFFF, ss_big: 1 };
		let relocs = vec![(0u32, crate::compile::RELOC_SLOT, 0u32), (8u32, crate::compile::RELOC_HELPER, 3u32)];
		let slots = vec![Some(0x3000u64), None];
		let code = vec![0x90u8; 24];
		let rec = Record {
			idx: Idx::of(&key),
			cand: Cand {
				off: 0x10,
				code_len: 3,
				bytes: vec![0x55, 0x89, 0xE5],
				bytes_2: Vec::new(),
				block: CompiledBlock { code: code.clone(), align: 16, relocs: relocs.clone(), slots: slots.clone(), len: 2 },
			},
		};
		let mut out = Vec::new();
		out.extend_from_slice(MAGIC);
		out.extend_from_slice(&ver.to_le_bytes());
		let off = out.len() as u32;
		write_record_deflated(&mut out, &rec);
		let at = out.len() as u64;
		for v in [rec.idx.rip, rec.idx.cs_base] {
			out.extend_from_slice(&v.to_le_bytes());
		}
		for v in [rec.idx.mode, rec.idx.cs_limit, rec.idx.ss_big, off] {
			out.extend_from_slice(&v.to_le_bytes());
		}
		out.extend_from_slice(&1u32.to_le_bytes());
		out.extend_from_slice(&at.to_le_bytes());
		out.extend_from_slice(INDEX_MAGIC);
		std::fs::write(dir.join("seg-1-1.vja"), &out).unwrap();

		let db = Db::open(&dir, ver);
		let view = db.find_view(&key, |o, b| o == 0x10 && b == [0x55, 0x89, 0xE5]).expect("expected view");
		assert_eq!(view.off, 0x10);
		assert_eq!(view.code_len, 3);
		assert_eq!(view.bytes, &[0x55, 0x89, 0xE5]);
		assert!(view.code_compressed);
		assert!(view.code.len() < code.len());
		let decoded = view.decode_code().unwrap();
		assert!(matches!(decoded, std::borrow::Cow::Owned(_)));
		assert_eq!(decoded.as_ref(), code.as_slice());
		assert_eq!(view.align, 16);
		assert_eq!(view.len, 2);
		assert_eq!(view.slots_len(), 2);
		assert_eq!(view.relocs().collect::<Vec<_>>(), relocs);
		assert_eq!(view.slots().collect::<Vec<_>>(), slots);
		// Confirm the stored slice points directly inside the segment mmap.
		let seg_range = db.segs[0].as_ptr_range();
		assert!(seg_range.contains(&view.code.as_ptr()));
		assert!(seg_range.contains(&view.bytes.as_ptr()));

		// Reject a record whose relocation offset extends past decoded raw code length.
		let mut bad = rec.cand.clone();
		bad.block.relocs = vec![(20u32, crate::compile::RELOC_HELPER, 0u32)];
		let bad_rec = Record { idx: Idx::of(&key), cand: bad };
		let mut bad_buf = Vec::new();
		write_record(&mut bad_buf, &bad_rec);
		assert!(read_record_view(&mut Rd { b: &bad_buf, p: 0 }, true).is_none());

		// Reject a record whose RELOC_SLOT index is out of bounds.
		let mut bad_slot = rec.cand;
		bad_slot.block.relocs = vec![(0u32, crate::compile::RELOC_SLOT, 2u32)];
		let bad_slot_rec = Record { idx: Idx::of(&key), cand: bad_slot };
		let mut bad_slot_buf = Vec::new();
		write_record(&mut bad_slot_buf, &bad_slot_rec);
		assert!(read_record_view(&mut Rd { b: &bad_slot_buf, p: 0 }, true).is_none());
	}

	#[test]
	fn write_uses_code_raw_and_decode_code_borrows_mmap() {
		let unique = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
		let dir = std::env::temp_dir().join(format!("vibe-jit-aot-raw-{}-{unique}", std::process::id()));
		std::fs::create_dir_all(&dir).unwrap();
		let _guard = TempDir(dir.clone());

		let ver = 0xDEAD_BEEF_CAFE_0001u64;
		let key = Key { rip: 0x3000, cs_base: 0, page: 0, mode: 2, cs_limit: 0xFFFF_FFFF, ss_big: 1 };
		// Highly compressible payload so deflate would have shrunk it if enabled.
		let code = vec![0x90u8; 256];
		let relocs = vec![(0u32, crate::compile::RELOC_SLOT, 0u32)];
		let slots = vec![Some(0x4000u64)];
		let rec = Record::new(&key, 0, 3, &[0x55, 0x89, 0xE5], &[], &CompiledBlock {
			code: code.clone(),
			align: 16,
			relocs: relocs.clone(),
			slots: slots.clone(),
			len: 1,
		});

		let db = Db::open(&dir, ver);
		let seg_path = db.write(std::slice::from_ref(&rec)).unwrap().expect("expected segment path");
		assert!(seg_path.exists());

		let db2 = Db::open(&dir, ver);
		let view = db2.find_view(&key, |o, b| o == 0 && b == [0x55, 0x89, 0xE5]).expect("expected view");
		assert!(!view.code_compressed, "new records must be stored uncompressed (CODE_RAW)");
		assert_eq!(view.code.len(), code.len());
		let decoded = view.decode_code().expect("expected decoded code");
		assert!(matches!(decoded, std::borrow::Cow::Borrowed(_)), "CODE_RAW must borrow directly from mmap");
		assert_eq!(decoded.as_ref(), code.as_slice());
		let seg_range = db2.segs[0].as_ptr_range();
		assert!(seg_range.contains(&decoded.as_ptr()));
		assert_eq!(view.relocs().collect::<Vec<_>>(), relocs);
		assert_eq!(view.slots().collect::<Vec<_>>(), slots);
	}

	#[test]
	fn straddling_page2_roundtrip_and_bounds() {
		let unique = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
		let dir = std::env::temp_dir().join(format!("vibe-jit-aot-p2-{}-{unique}", std::process::id()));
		std::fs::create_dir_all(&dir).unwrap();
		let _guard = TempDir(dir.clone());

		let ver = 0x1234_5678_9ABC_DEF0u64;
		let key = Key { rip: 0xC06A_1FFE, cs_base: 0, page: 0x1000, mode: 32, cs_limit: 0xFFFF_FFFF, ss_big: 1 };
		let blk = CompiledBlock { code: vec![0x90u8; 16], align: 16, relocs: Vec::new(), slots: Vec::new(), len: 1 };
		let r1 = Record::new(&key, 0xFFE, 2, &[0x8B, 0x85], &[0x10, 0x20, 0x00, 0x00], &blk);
		let r2 = Record::new(&key, 0xFFE, 2, &[0x8B, 0x85], &[0x30, 0x40, 0x00, 0x00], &blk);
		let db = Db::open(&dir, ver);
		let path = db.write(&[r1, r2]).unwrap().expect("expected segment");
		assert!(path.exists());
		let db2 = Db::open(&dir, ver);
		assert_eq!(db2.records, 2);
		assert!(db2.find_view(&key, |o, b| o == 0xFFE && b == [0x8B, 0x85]).is_none());
		let v2 = db2.find_view_p2(&key, |o, b| o == 0xFFE && b == [0x8B, 0x85], |b2| b2 == [0x30, 0x40, 0x00, 0x00]).expect("expected p2 match");
		assert_eq!(v2.bytes_2, &[0x30, 0x40, 0x00, 0x00]);
		let bad = Record::new(&key, 0xFFE, 2, &[0x8B, 0x85], &[0xAA; 15], &blk);
		let mut bad_buf = Vec::new();
		write_record(&mut bad_buf, &bad);
		assert!(read_record_view(&mut Rd { b: &bad_buf, p: 0 }, true).is_none());
	}

	#[test]
	fn guest_key_and_subdir_isolate_guests_and_sanitize_slug() {
		let xp_a = guest_key("winxp", &["preset:winxp", "vext:https://example.invalid/winxp.vext.br"]);
		let xp_b = guest_key("winxp", &["preset:winxp", "vext:https://example.invalid/winxp.vext.br"]);
		let vista = guest_key("tinyvista", &["preset:tinyvista", "vext:https://example.invalid/vista.vext.br"]);
		assert_eq!(xp_a, xp_b);
		assert_ne!(xp_a, vista);
		assert!(xp_a.starts_with("winxp-"));
		assert!(vista.starts_with("tinyvista-"));
		// Length-prefixing avoids boundary collisions across adjacent identity parts.
		assert_ne!(guest_key("x", &["a", "bc"]), guest_key("x", &["ab", "c"]));
		assert_eq!(sanitize_guest_slug("  WinXP (SP3) / x86!!  "), "winxp-sp3-x86");
		assert_eq!(sanitize_guest_slug("///"), "guest");

		let base = Path::new("/tmp/aot");
		let dir = version_subdir(&mode_subdir(&guest_subdir(base, &xp_a), "m32"), 0x5540_d0e7_5d94_98c4);
		assert_eq!(
			parse_guest_version_dir(&dir, 0x5540_d0e7_5d94_98c4),
			Some((base.to_path_buf(), base.join("guests").join(&xp_a))),
		);
		assert_eq!(parse_guest_version_dir(&version_subdir(&mode_subdir(base, "m32"), 0x5540_d0e7_5d94_98c4), 0x5540_d0e7_5d94_98c4), None);
	}

	#[test]
	fn prune_guests_total_evicts_lru_other_guest_and_preserves_active_and_other_versions() {
		let unique = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
		let root = std::env::temp_dir().join(format!("vibe-jit-aot-guests-{}-{unique}", std::process::id()));
		std::fs::create_dir_all(&root).unwrap();
		let _guard = TempDir(root.clone());

		let ver = 0x5540_d0e7_5d94_98c4u64;
		let other_ver = ver ^ 1;
		let g_vista = guest_subdir(&root, "tinyvista-1111");
		let g_wince = guest_subdir(&root, "wince500-2222");
		let g_winxp = guest_subdir(&root, "winxp-3333");
		let d_vista = version_subdir(&mode_subdir(&g_vista, "m32"), ver);
		let d_wince = version_subdir(&mode_subdir(&g_wince, "m32"), ver);
		let d_winxp = version_subdir(&mode_subdir(&g_winxp, "m32"), ver);
		let d_other_ver = version_subdir(&mode_subdir(&g_vista, "m32"), other_ver);
		let d_legacy = version_subdir(&mode_subdir(&root, "m32"), ver);
		for d in [&d_vista, &d_wince, &d_winxp, &d_other_ver, &d_legacy] {
			std::fs::create_dir_all(d).unwrap();
		}

		let seg = make_segment_bytes(ver, 512);
		let seg_len = seg.len() as u64;
		let other_seg = make_segment_bytes(other_ver, 512);

		// Oldest inactive guest: tinyvista ASLR segments.
		let vista_1 = d_vista.join(format!("seg-v{ver:016x}-100-1.vja"));
		let vista_2 = d_vista.join(format!("seg-v{ver:016x}-101-1.vja"));
		std::fs::write(&vista_1, &seg).unwrap();
		std::thread::sleep(std::time::Duration::from_millis(15));
		std::fs::write(&vista_2, &seg).unwrap();
		let vista_other_ver = d_other_ver.join(format!("seg-v{other_ver:016x}-102-1.vja"));
		let legacy_seg = d_legacy.join(format!("seg-v{ver:016x}-103-1.vja"));
		std::fs::write(&vista_other_ver, &other_seg).unwrap();
		std::fs::write(&legacy_seg, &seg).unwrap();

		// Newer inactive guest: wince500.
		std::thread::sleep(std::time::Duration::from_millis(15));
		let wince_1 = d_wince.join(format!("seg-v{ver:016x}-200-1.vja"));
		std::fs::write(&wince_1, &seg).unwrap();

		// Active guest: winxp.
		std::thread::sleep(std::time::Duration::from_millis(15));
		let winxp_1 = d_winxp.join(format!("seg-v{ver:016x}-300-1.vja"));
		std::fs::write(&winxp_1, &seg).unwrap();

		// Per-guest pruning on tinyvista keeps winxp untouched.
		let removed_vista = prune_dir(&d_vista, ver, seg_len, Some(&vista_2));
		assert_eq!(removed_vista, 1);
		assert!(!vista_1.exists());
		assert!(vista_2.exists());
		assert!(winxp_1.exists(), "per-guest prune on tinyvista must never evict winxp");

		// Total-budget pruning across guests evicts oldest inactive guest (tinyvista) first,
		// keeping wince500, active winxp, foreign-version segments, and legacy root files.
		let removed_total = prune_guests_total(&root, &g_winxp, ver, seg_len * 2, Some(&winxp_1));
		assert_eq!(removed_total, 1);
		assert!(!vista_2.exists());
		assert!(wince_1.exists());
		assert!(winxp_1.exists());
		assert!(vista_other_ver.exists(), "foreign-version segment must never be deleted");
		assert!(legacy_seg.exists(), "legacy shared-dir segment must never be deleted");
	}

	#[test]
	fn version_with_codegen_opts_isolates_non_defaults() {
		let base = version_with_fastmem("has_sse3", false, true);
		assert_eq!(version_with_codegen_opts("has_sse3", false, true, "none", 1, 512, 1024), base);
		let speed = version_with_codegen_opts("has_sse3", false, true, "speed", 1, 512, 1024);
		let speed_size = version_with_codegen_opts("has_sse3", false, true, "speed_and_size", 1, 512, 1024);
		let reg4 = version_with_codegen_opts("has_sse3", false, true, "none", 4, 512, 1024);
		let reg4_wide = version_with_codegen_opts("has_sse3", false, true, "none", 4, 1024, 2048);
		assert_ne!(speed, base);
		assert_ne!(speed_size, base);
		assert_ne!(speed_size, speed);
		assert_ne!(reg4, base);
		assert_ne!(reg4, speed);
		assert_ne!(reg4_wide, reg4);
	}
}
