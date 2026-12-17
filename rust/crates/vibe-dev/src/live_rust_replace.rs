//! Live Rust hot-replacement for 32-bit Windows PE32 exports in guest RAM.
//!
//! On snapshot restore (and on a low-overhead periodic rescan for newly paged-in DLLs),
//! scans guest RAM for 32-bit PE32 images belonging to known Windows system modules
//! (`ntdll.dll`, `kernel32.dll`, `msvcrt.dll`, `ntoskrnl.exe`, `hal.dll`, etc.) and
//! patches the first 3 bytes of selected hot exports with the `FE 38 C3` callback trap.
//!
//! Patches are keyed by guest **physical address** (`pa`), so a single physical patch
//! accelerates every process that maps the shared DLL page across different CR3 spaces.
//! When any guest memory translation fails (e.g. a demand-paged buffer), the handler
//! declines cleanly by temporarily restoring the 3 original bytes, rewinding `EIP` by 3,
//! and scheduling re-arming after the guest takes and resolves the page fault.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::atomic::{AtomicU32, Ordering};

use vibe_cpu::system::Access;
use vibe_cpu::{Bus, Cpu, Mode, CS, SS};

use crate::guest_windows::{translate, Paging};
use crate::machine::Hw;

/// Callback ID for `FE 38 id` traps owned by `LiveRustReplacer`.
/// Uses `0xC3` to avoid colliding with `CB_GUEST_HLE` (`0xC0`),
/// `CB_DISPLAY_RESIZE` (`0xC1`), and `CB_DISPLAY_RESIZE_RET` (`0xC2`).
pub const CB_RUST_REPLACE: u8 = 0xC3;

const TRAP_BYTES: [u8; 3] = [0xFE, 0x38, CB_RUST_REPLACE];

/// Maximum single-call buffer length (16 MiB). Larger calls decline to guest code.
const MAX_BULK_LEN: usize = 16 * 1024 * 1024;

/// Instructions between periodic rescans for newly paged-in DLLs.
const RESCAN_INTERVAL: u64 = 20_000_000;

/// Minimum instructions before scanning a newly observed CR3 address space.
const CR3_SCAN_COOLDOWN: u64 = 2_000_000;

/// Maximum periodic rescans after restore.
const MAX_RESCANS: u32 = 8;

/// Maximum distinct CR3s tracked for automatic user-DLL discovery.
const MAX_SEEN_CR3S: usize = 16;

const IMAGE_SCN_MEM_EXECUTE: u32 = 0x2000_0000;
const IMAGE_SCN_MEM_DISCARDABLE: u32 = 0x0200_0000;

const KNOWN_MODULES: &[&str] = &[
	"ntdll.dll",
	"kernel32.dll",
	"kernelbase.dll",
	"msvcrt.dll",
	"ucrtbase.dll",
	"ntoskrnl.exe",
	"ntkrnlpa.exe",
	"hal.dll",
	"gdi32.dll",
	"user32.dll",
	"advapi32.dll",
	"shell32.dll",
];

const CRC32_TABLE: [u32; 256] = make_crc32_table();

const fn make_crc32_table() -> [u32; 256] {
	let mut table = [0u32; 256];
	let mut i = 0usize;
	while i < 256 {
		let mut c = i as u32;
		let mut k = 0;
		while k < 8 {
			if (c & 1) != 0 {
				c = 0xEDB8_8320 ^ (c >> 1);
			} else {
				c >>= 1;
			}
			k += 1;
		}
		table[i] = c;
		i += 1;
	}
	table
}

/// Which native Rust handler replaces a patched 32-bit Windows export.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReplaceKind {
	// cdecl bulk memory/string
	Memcpy,
	Memmove,
	Memset,
	Memcmp,
	Strlen,
	Wcslen,
	// stdcall NT/Win32 bulk memory & utility
	RtlMoveMemory,
	RtlCopyMemory,
	RtlFillMemory,
	RtlZeroMemory,
	RtlCompareMemory,
	RtlComputeCrc32,
	GetTickCount,
	QueryPerformanceFrequency,
	KeStallExecutionProcessor,
	// Win32 process/shell launch interception for Rust-implemented vibeOS apps
	CreateProcessA,
	CreateProcessW,
	WinExec,
	ShellExecuteA,
	ShellExecuteW,
}

impl ReplaceKind {
	fn from_export_name(name: &str) -> Option<(ReplaceKind, &'static str)> {
		match name {
			"memcpy" => Some((ReplaceKind::Memcpy, "memcpy")),
			"memmove" => Some((ReplaceKind::Memmove, "memmove")),
			"memset" => Some((ReplaceKind::Memset, "memset")),
			"memcmp" => Some((ReplaceKind::Memcmp, "memcmp")),
			"strlen" => Some((ReplaceKind::Strlen, "strlen")),
			"wcslen" => Some((ReplaceKind::Wcslen, "wcslen")),
			"RtlMoveMemory" => Some((ReplaceKind::RtlMoveMemory, "RtlMoveMemory")),
			"RtlCopyMemory" => Some((ReplaceKind::RtlCopyMemory, "RtlCopyMemory")),
			"RtlFillMemory" => Some((ReplaceKind::RtlFillMemory, "RtlFillMemory")),
			"RtlZeroMemory" => Some((ReplaceKind::RtlZeroMemory, "RtlZeroMemory")),
			"RtlCompareMemory" => Some((ReplaceKind::RtlCompareMemory, "RtlCompareMemory")),
			"RtlComputeCrc32" => Some((ReplaceKind::RtlComputeCrc32, "RtlComputeCrc32")),
			"GetTickCount" => Some((ReplaceKind::GetTickCount, "GetTickCount")),
			"QueryPerformanceFrequency" => Some((ReplaceKind::QueryPerformanceFrequency, "QueryPerformanceFrequency")),
			"KeStallExecutionProcessor" => Some((ReplaceKind::KeStallExecutionProcessor, "KeStallExecutionProcessor")),
			"CreateProcessA" => Some((ReplaceKind::CreateProcessA, "CreateProcessA")),
			"CreateProcessW" => Some((ReplaceKind::CreateProcessW, "CreateProcessW")),
			"WinExec" => Some((ReplaceKind::WinExec, "WinExec")),
			"ShellExecuteA" => Some((ReplaceKind::ShellExecuteA, "ShellExecuteA")),
			"ShellExecuteW" => Some((ReplaceKind::ShellExecuteW, "ShellExecuteW")),
			_ => None,
		}
	}
}

/// One patched 32-bit export in guest physical RAM.
#[derive(Clone, Debug)]
pub struct PatchedExport {
	pub phys_addr: u64,
	pub va_hint: u32,
	pub module_name: String,
	pub export_name: &'static str,
	pub kind: ReplaceKind,
	pub orig_bytes: [u8; 3],
	pub armed: bool,
	pub hits: u64,
	pub declines: u64,
	pub est_insns_saved: u64,
}

/// Summary telemetry for `LiveRustReplacer`.
#[derive(Clone, Debug, Default)]
pub struct RustReplaceTelemetry {
	pub enabled: bool,
	pub replaced_modules: usize,
	pub replaced_exports: usize,
	pub trap_hits: u64,
	pub est_insns_saved: u64,
	pub module_names: Vec<String>,
}

/// Per-machine 32-bit live Rust export replacer.
pub struct LiveRustReplacer {
	pub enabled: bool,
	patches: HashMap<u64, PatchedExport>,
	modules: BTreeSet<String>,
	pending_rearm: Vec<u64>,
	since_scan: u64,
	rescans_done: u32,
	seen_cr3s: Vec<u64>,
	total_hits: u64,
	total_est_insns_saved: u64,
}

impl Default for LiveRustReplacer {
	fn default() -> Self {
		Self::new()
	}
}

impl LiveRustReplacer {
	pub fn new() -> Self {
		let enabled = std::env::var_os("VIBEBOX_NO_RUST_REPLACE").is_none();
		Self {
			enabled,
			patches: HashMap::new(),
			modules: BTreeSet::new(),
			pending_rearm: Vec::new(),
			since_scan: 0,
			rescans_done: 0,
			seen_cr3s: Vec::new(),
			total_hits: 0,
			total_est_insns_saved: 0,
		}
	}

	/// Returns true when the CPU is in 32-bit protected mode with paging enabled.
	#[inline]
	pub fn is_32bit_paged(cpu: &Cpu) -> bool {
		(cpu.sys.cr0 & 0x8000_0001) == 0x8000_0001 && cpu.mode == Mode::Bits32
	}

	/// Automatic hook called right after restoring a VDS1 snapshot.
	pub fn on_restore(&mut self, cpu: &Cpu, hw: &mut Hw) -> usize {
		if !self.enabled || !Self::is_32bit_paged(cpu) {
			return 0;
		}
		self.scan_and_patch(cpu, hw)
	}

	/// Periodic tick called after each execution slice to re-arm declined traps
	/// and discover newly paged-in DLLs.
	pub fn poll(&mut self, cpu: &Cpu, hw: &mut Hw, done_insns: u64) {
		if !self.pending_rearm.is_empty() {
			self.rearm_pending(cpu, hw);
		}
		if !self.enabled || !Self::is_32bit_paged(cpu) {
			return;
		}
		self.since_scan = self.since_scan.saturating_add(done_insns);

		let new_cr3 = self.seen_cr3s.len() < MAX_SEEN_CR3S && !self.seen_cr3s.contains(&cpu.sys.cr3);
		if new_cr3 && self.since_scan >= CR3_SCAN_COOLDOWN {
			self.since_scan = 0;
			self.scan_and_patch(cpu, hw);
			return;
		}
		if self.rescans_done < MAX_RESCANS && self.since_scan >= RESCAN_INTERVAL {
			self.since_scan = 0;
			self.rescans_done += 1;
			self.scan_and_patch(cpu, hw);
		}
	}

	fn rearm_pending(&mut self, cpu: &Cpu, hw: &mut Hw) {
		let cur_pa = if Self::is_32bit_paged(cpu) {
			let paging = paging_of(cpu);
			let lin_ip = (cpu.seg[CS].base as u32).wrapping_add(cpu.rip as u32);
			translate(&hw.ram, paging, lin_ip).map(|p| p as u64)
		} else {
			None
		};

		let pending = std::mem::take(&mut self.pending_rearm);
		let mut still_pending = Vec::new();
		for pa in pending {
			if let Some(cpa) = cur_pa {
				if cpa >= pa && cpa < pa + 3 {
					still_pending.push(pa);
					continue;
				}
			}
			let Some(patch) = self.patches.get_mut(&pa) else {
				continue;
			};
			if patch.armed {
				continue;
			}
			let idx = pa as usize;
			if idx + 3 > hw.ram.len() {
				self.patches.remove(&pa);
				continue;
			}
			if hw.ram[idx..idx + 3] == patch.orig_bytes {
				hw.write(pa, &TRAP_BYTES);
				patch.armed = true;
			} else if hw.ram[idx..idx + 3] == TRAP_BYTES {
				patch.armed = true;
			} else {
				// Physical page was repurposed by the guest OS; drop this patch cleanly.
				self.patches.remove(&pa);
			}
		}
		self.pending_rearm = still_pending;
	}

	/// Scans active CR3 page tables for known 32-bit Windows PE32 modules and patches matching
	/// exports with `FE 38 C3`. Avoids linear physical RAM scans so sparse/CoW guest RAM pages
	/// stay unpaged until the guest touches them. Returns the number of newly patched exports.
	pub fn scan_and_patch(&mut self, cpu: &Cpu, hw: &mut Hw) -> usize {
		if !self.enabled {
			return 0;
		}
		if !self.seen_cr3s.contains(&cpu.sys.cr3) && self.seen_cr3s.len() < MAX_SEEN_CR3S {
			self.seen_cr3s.push(cpu.sys.cr3);
		}

		let paging = if Self::is_32bit_paged(cpu) {
			Some(paging_of(cpu))
		} else {
			None
		};

		let mut candidates = Vec::new();
		let mut visited_hdrs = HashSet::new();

		// Enumerate PE32 headers mapped in the active CR3 page tables so scattered physical pages
		// and relocated DLLs resolve with exact VA->PA mapping without faulting unmapped RAM.
		if let Some(p) = paging {
			let mapped_mzs = find_mapped_mz_headers(&hw.ram, p);
			for (image_va, hdr_pa) in mapped_mzs {
				if visited_hdrs.insert(hdr_pa) {
					collect_pe32_exports_mapped(&hw.ram, p, image_va, hdr_pa, &mut candidates);
				}
			}
		}

		let mut newly_patched = 0usize;
		for cand in candidates {
			if self.patches.contains_key(&cand.phys_addr) {
				continue;
			}
			let idx = cand.phys_addr as usize;
			if idx + 3 > hw.ram.len() {
				continue;
			}
			let orig = [hw.ram[idx], hw.ram[idx + 1], hw.ram[idx + 2]];
			// Never patch zeroed memory or an existing FE 38 callback trap.
			if orig == [0, 0, 0] || (orig[0] == 0xFE && orig[1] == 0x38) {
				continue;
			}
			hw.write(cand.phys_addr, &TRAP_BYTES);
			self.modules.insert(cand.module_name.clone());
			self.patches.insert(
				cand.phys_addr,
				PatchedExport {
					phys_addr: cand.phys_addr,
					va_hint: cand.va_hint,
					module_name: cand.module_name,
					export_name: cand.export_name,
					kind: cand.kind,
					orig_bytes: orig,
					armed: true,
					hits: 0,
					declines: 0,
					est_insns_saved: 0,
				},
			);
			newly_patched += 1;
		}
		newly_patched
	}

	/// Handles a `FE 38 C3` callback trap. Returns `false` only if this trap address is
	/// unknown (which raises `#UD`).
	pub fn callback(&mut self, cpu: &mut Cpu, hw: &mut Hw) -> bool {
		if !self.enabled || cpu.mode != Mode::Bits32 {
			return false;
		}
		let entry = (cpu.rip as u32).wrapping_sub(3);
		let lin_entry = (cpu.seg[CS].base as u32).wrapping_add(entry);
		let cr2 = cpu.sys.cr2;
		let pa = cpu.sys.translate(hw, lin_entry as u64, Access::Fetch, cpu.sys.cpl);
		cpu.sys.cr2 = cr2;
		let Ok(pa) = pa else {
			return false;
		};

		let (kind, orig_bytes) = match self.patches.get(&pa) {
			Some(p) if p.armed => (p.kind, p.orig_bytes),
			_ => return false,
		};

		let mut ctx = CallCtx { cpu, hw };
		match exec_kind(kind, &mut ctx) {
			Some(est_saved) => {
				if let Some(p) = self.patches.get_mut(&pa) {
					p.hits += 1;
					p.est_insns_saved = p.est_insns_saved.saturating_add(est_saved);
				}
				self.total_hits += 1;
				self.total_est_insns_saved = self.total_est_insns_saved.saturating_add(est_saved);
				true
			}
			None => {
				// Decline cleanly: restore original 3 bytes, rewind EIP, and schedule re-arm.
				if let Some(p) = self.patches.get_mut(&pa) {
					p.declines += 1;
					p.armed = false;
				}
				ctx.hw.write(pa, &orig_bytes);
				ctx.cpu.rip = entry as u64;
				self.pending_rearm.push(pa);
				true
			}
		}
	}

	/// Returns true when at least one trap is currently armed in guest RAM.
	pub fn has_active_patches(&self) -> bool {
		self.patches.values().any(|p| p.armed)
	}

	/// Restores the original 3 bytes of every armed patch into `ram` so a snapshot copy
	/// never contains `[0xFE, 0x38, CB_RUST_REPLACE]` trap bytes.
	pub fn restore_original_bytes(&self, ram: &mut [u8]) {
		for p in self.patches.values() {
			if !p.armed {
				continue;
			}
			let idx = p.phys_addr as usize;
			if idx + 3 <= ram.len() && ram[idx..idx + 3] == TRAP_BYTES {
				ram[idx..idx + 3].copy_from_slice(&p.orig_bytes);
			}
		}
	}

	/// Scrubs all armed `[0xFE, 0x38, CB_RUST_REPLACE]` traps in-place from a serialized
	/// VDS1 snapshot's RAM page section without cloning guest RAM.
	pub fn scrub_vds1_snapshot(&self, vds: &mut [u8]) {
		if !self.has_active_patches() || vds.len() < 16 || &vds[0..4] != b"VDS1" {
			return;
		}
		let meta_len = u32::from_le_bytes([vds[8], vds[9], vds[10], vds[11]]) as usize;
		let ram_sec = 12usize.saturating_add(meta_len);
		if ram_sec + 4 > vds.len() {
			return;
		}
		let page_count = u32::from_le_bytes([
			vds[ram_sec],
			vds[ram_sec + 1],
			vds[ram_sec + 2],
			vds[ram_sec + 3],
		]) as usize;

		// Index armed patches by 4 KiB page index for O(1) lookup per VDS1 page.
		let mut by_page: HashMap<u32, Vec<(usize, [u8; 3])>> = HashMap::new();
		for p in self.patches.values() {
			if !p.armed {
				continue;
			}
			let page_idx = (p.phys_addr >> 12) as u32;
			let page_off = (p.phys_addr & 0xFFF) as usize;
			if page_off <= 0xFFD {
				by_page.entry(page_idx).or_default().push((page_off, p.orig_bytes));
			}
		}
		if by_page.is_empty() {
			return;
		}

		const PAGE: usize = 4096;
		const STRIDE: usize = 4 + PAGE;
		let mut pos = ram_sec + 4;
		for _ in 0..page_count {
			if pos + STRIDE > vds.len() {
				break;
			}
			let page_idx = u32::from_le_bytes([vds[pos], vds[pos + 1], vds[pos + 2], vds[pos + 3]]);
			if let Some(entries) = by_page.get(&page_idx) {
				let page = &mut vds[pos + 4..pos + STRIDE];
				for &(off, orig) in entries {
					if page[off..off + 3] == TRAP_BYTES {
						page[off..off + 3].copy_from_slice(&orig);
					}
				}
			}
			pos += STRIDE;
		}
	}

	/// Returns current telemetry counters and replaced module list.
	pub fn telemetry(&self) -> RustReplaceTelemetry {
		RustReplaceTelemetry {
			enabled: self.enabled,
			replaced_modules: self.modules.len(),
			replaced_exports: self.patches.len(),
			trap_hits: self.total_hits,
			est_insns_saved: self.total_est_insns_saved,
			module_names: self.modules.iter().cloned().collect(),
		}
	}
}

// -----------------------------------------------------------------------------------------
// PE32 scanning & export discovery
// -----------------------------------------------------------------------------------------

struct Candidate {
	phys_addr: u64,
	va_hint: u32,
	module_name: String,
	export_name: &'static str,
	kind: ReplaceKind,
}

#[derive(Clone, Copy)]
struct SectionRange {
	va: u32,
	size: u32,
	characteristics: u32,
}

struct Pe32Header {
	size_of_image: u32,
	export_rva: u32,
	export_size: u32,
	sections: Vec<SectionRange>,
}

fn paging_of(cpu: &Cpu) -> Paging {
	if (cpu.sys.cr4 & 0x20) != 0 {
		Paging::Pae((cpu.sys.cr3 & 0xFFFF_FFE0) as usize)
	} else {
		Paging::X86((cpu.sys.cr3 & 0xFFFF_F000) as usize)
	}
}

#[inline]
fn r16(ram: &[u8], off: usize) -> Option<u16> {
	let s = ram.get(off..off + 2)?;
	Some(u16::from_le_bytes([s[0], s[1]]))
}

#[inline]
fn r32(ram: &[u8], off: usize) -> Option<u32> {
	let s = ram.get(off..off + 4)?;
	Some(u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}

fn parse_pe32_header(ram: &[u8], hdr_pa: usize) -> Option<Pe32Header> {
	if ram.get(hdr_pa..hdr_pa + 2)? != b"MZ" {
		return None;
	}
	let e_lfanew = r32(ram, hdr_pa + 0x3C)? as usize;
	if e_lfanew < 0x40 || e_lfanew > 0xE00 {
		return None;
	}
	let pe = hdr_pa + e_lfanew;
	if ram.get(pe..pe + 4)? != b"PE\0\0" {
		return None;
	}
	let coff = pe + 4;
	let machine = r16(ram, coff)?;
	if machine != 0x014C {
		// Not x86 (IMAGE_FILE_MACHINE_I386)
		return None;
	}
	let num_sections = r16(ram, coff + 2)? as usize;
	let opt_size = r16(ram, coff + 16)? as usize;
	if num_sections == 0 || num_sections > 96 || opt_size < 0x68 {
		return None;
	}
	let opt = coff + 20;
	let magic = r16(ram, opt)?;
	if magic != 0x010B {
		// Not PE32
		return None;
	}
	let size_of_image = r32(ram, opt + 56)?;
	if size_of_image < 0x2000 || size_of_image > 0x1000_0000 {
		return None;
	}
	let num_rvas = r32(ram, opt + 92)?;
	if num_rvas < 1 {
		return None;
	}
	let export_rva = r32(ram, opt + 96)?;
	let export_size = r32(ram, opt + 100)?;
	if export_rva == 0 || export_size < 40 || export_rva >= size_of_image {
		return None;
	}

	let sec_base = opt + opt_size;
	// Keep section header table within the first 4 KiB header page.
	if (sec_base - hdr_pa) + num_sections * 40 > 0x1000 {
		return None;
	}
	let mut sections = Vec::with_capacity(num_sections);
	for i in 0..num_sections {
		let s = sec_base + i * 40;
		let vsize = r32(ram, s + 8)?;
		let vaddr = r32(ram, s + 12)?;
		let raw_size = r32(ram, s + 16)?;
		let chars = r32(ram, s + 36)?;
		let eff_size = vsize.max(raw_size);
		sections.push(SectionRange {
			va: vaddr,
			size: eff_size,
			characteristics: chars,
		});
	}

	Some(Pe32Header {
		size_of_image,
		export_rva,
		export_size,
		sections,
	})
}

fn is_exec_non_discardable(sections: &[SectionRange], rva: u32) -> bool {
	for s in sections {
		if rva >= s.va && rva.saturating_sub(s.va) < s.size {
			let exec = (s.characteristics & IMAGE_SCN_MEM_EXECUTE) != 0;
			let discard = (s.characteristics & IMAGE_SCN_MEM_DISCARDABLE) != 0;
			return exec && !discard;
		}
	}
	false
}

fn match_known_module(raw_name: &str) -> Option<String> {
	let base = raw_name.rsplit(['\\', '/']).next().unwrap_or(raw_name);
	let lower = base.to_ascii_lowercase();
	if KNOWN_MODULES.contains(&lower.as_str()) {
		Some(lower)
	} else {
		None
	}
}

fn find_mapped_mz_headers(ram: &[u8], paging: Paging) -> Vec<(u32, usize)> {
	let mut out = Vec::new();
	let ram_len = ram.len();
	match paging {
		Paging::Flat => {}
		Paging::X86(root) => {
			for pdi in 0..1024usize {
				let Some(pde) = r32(ram, root + pdi * 4) else {
					continue;
				};
				if (pde & 1) == 0 {
					continue;
				}
				if (pde & 0x80) != 0 {
					// 4 MiB large page: check each 4 KiB page inside it.
					let base_pa = (pde & 0xFFC0_0000) as usize;
					let base_va = (pdi as u32) << 22;
					for sub in 0..1024usize {
						let pa = base_pa + (sub << 12);
						if pa + 0x100 > ram_len {
							break;
						}
						if ram[pa] == b'M' && ram[pa + 1] == b'Z' {
							out.push((base_va | ((sub as u32) << 12), pa));
						}
					}
					continue;
				}
				let pt_base = (pde & 0xFFFF_F000) as usize;
				let va_hi = (pdi as u32) << 22;
				for pti in 0..1024usize {
					let Some(pte) = r32(ram, pt_base + pti * 4) else {
						break;
					};
					if (pte & 1) == 0 {
						continue;
					}
					let pa = (pte & 0xFFFF_F000) as usize;
					if pa + 0x100 <= ram_len && ram[pa] == b'M' && ram[pa + 1] == b'Z' {
						out.push((va_hi | ((pti as u32) << 12), pa));
					}
				}
			}
		}
		Paging::Pae(root) => {
			for pdpti in 0..4usize {
				let e = root + pdpti * 8;
				let Some(lo) = r32(ram, e) else { continue };
				let Some(hi) = r32(ram, e + 4) else { continue };
				if (lo & 1) == 0 || (hi & 0xF) != 0 {
					continue;
				}
				let pd_base = (lo & 0xFFFF_F000) as usize;
				for pdi in 0..512usize {
					let pe = pd_base + pdi * 8;
					let Some(plo) = r32(ram, pe) else { break };
					let Some(phi) = r32(ram, pe + 4) else { break };
					if (plo & 1) == 0 || (phi & 0xF) != 0 {
						continue;
					}
					let va_base = ((pdpti as u32) << 30) | ((pdi as u32) << 21);
					if (plo & 0x80) != 0 {
						// 2 MiB large page
						let base_pa = (plo & 0xFFE0_0000) as usize;
						for sub in 0..512usize {
							let pa = base_pa + (sub << 12);
							if pa + 0x100 > ram_len {
								break;
							}
							if ram[pa] == b'M' && ram[pa + 1] == b'Z' {
								out.push((va_base | ((sub as u32) << 12), pa));
							}
						}
						continue;
					}
					let pt_base = (plo & 0xFFFF_F000) as usize;
					for pti in 0..512usize {
						let te = pt_base + pti * 8;
						let Some(tlo) = r32(ram, te) else { break };
						let Some(thi) = r32(ram, te + 4) else { break };
						if (tlo & 1) == 0 || (thi & 0xF) != 0 {
							continue;
						}
						let pa = (tlo & 0xFFFF_F000) as usize;
						if pa + 0x100 <= ram_len && ram[pa] == b'M' && ram[pa + 1] == b'Z' {
							out.push((va_base | ((pti as u32) << 12), pa));
						}
					}
				}
			}
		}
	}
	out
}

fn read_cstr_via<F>(read_byte: &F, rva: u32, max_len: usize) -> Option<String>
where
	F: Fn(u32) -> Option<u8>,
{
	let mut bytes = Vec::with_capacity(32);
	for i in 0..max_len {
		let b = read_byte(rva.checked_add(i as u32)?)?;
		if b == 0 {
			return String::from_utf8(bytes).ok();
		}
		if b < 0x20 || b >= 0x7F {
			return None;
		}
		bytes.push(b);
	}
	None
}

fn read_u16_via<F>(read_byte: &F, rva: u32) -> Option<u16>
where
	F: Fn(u32) -> Option<u8>,
{
	let b0 = read_byte(rva)?;
	let b1 = read_byte(rva.checked_add(1)?)?;
	Some(u16::from_le_bytes([b0, b1]))
}

fn read_u32_via<F>(read_byte: &F, rva: u32) -> Option<u32>
where
	F: Fn(u32) -> Option<u8>,
{
	let b0 = read_byte(rva)?;
	let b1 = read_byte(rva.checked_add(1)?)?;
	let b2 = read_byte(rva.checked_add(2)?)?;
	let b3 = read_byte(rva.checked_add(3)?)?;
	Some(u32::from_le_bytes([b0, b1, b2, b3]))
}

fn collect_pe32_exports<F, R>(
	hdr: &Pe32Header,
	image_va: u32,
	rva_to_pa: R,
	read_byte: F,
	out: &mut Vec<Candidate>,
) where
	R: Fn(u32) -> Option<usize>,
	F: Fn(u32) -> Option<u8>,
{
	let exp = hdr.export_rva;
	let Some(name_rva) = read_u32_via(&read_byte, exp + 12) else {
		return;
	};
	if name_rva == 0 || name_rva >= hdr.size_of_image {
		return;
	}
	let Some(raw_dll_name) = read_cstr_via(&read_byte, name_rva, 64) else {
		return;
	};
	let Some(module_name) = match_known_module(&raw_dll_name) else {
		return;
	};

	let Some(num_funcs) = read_u32_via(&read_byte, exp + 20) else { return };
	let Some(num_names) = read_u32_via(&read_byte, exp + 24) else { return };
	let Some(addr_funcs) = read_u32_via(&read_byte, exp + 28) else { return };
	let Some(addr_names) = read_u32_via(&read_byte, exp + 32) else { return };
	let Some(addr_ords) = read_u32_via(&read_byte, exp + 36) else { return };

	if num_names == 0 || num_names > 16384 || num_funcs == 0 || num_funcs > 32768 {
		return;
	}
	if addr_funcs >= hdr.size_of_image || addr_names >= hdr.size_of_image || addr_ords >= hdr.size_of_image {
		return;
	}

	let exp_end = exp.saturating_add(hdr.export_size);

	for i in 0..num_names {
		let Some(en_rva) = read_u32_via(&read_byte, addr_names + i * 4) else {
			continue;
		};
		if en_rva == 0 || en_rva >= hdr.size_of_image {
			continue;
		}
		let Some(en) = read_cstr_via(&read_byte, en_rva, 64) else {
			continue;
		};
		let Some((kind, export_name)) = ReplaceKind::from_export_name(&en) else {
			continue;
		};
		let Some(ord) = read_u16_via(&read_byte, addr_ords + i * 2) else {
			continue;
		};
		if (ord as u32) >= num_funcs {
			continue;
		}
		let Some(func_rva) = read_u32_via(&read_byte, addr_funcs + (ord as u32) * 4) else {
			continue;
		};
		// Skip forwarded exports (RVA inside export directory).
		if func_rva == 0 || func_rva >= hdr.size_of_image || (func_rva >= exp && func_rva < exp_end) {
			continue;
		}
		// Require executable, non-discardable section.
		if !is_exec_non_discardable(&hdr.sections, func_rva) {
			continue;
		}
		// Require all 3 trap bytes to sit inside the same 4 KiB page.
		if (func_rva & 0xFFF) > 0xFFD {
			continue;
		}
		let Some(pa) = rva_to_pa(func_rva) else {
			continue;
		};
		out.push(Candidate {
			phys_addr: pa as u64,
			va_hint: image_va.wrapping_add(func_rva),
			module_name: module_name.clone(),
			export_name,
			kind,
		});
	}
}

fn collect_pe32_exports_mapped(
	ram: &[u8],
	paging: Paging,
	image_va: u32,
	hdr_pa: usize,
	out: &mut Vec<Candidate>,
) {
	let Some(hdr) = parse_pe32_header(ram, hdr_pa) else {
		return;
	};
	let rva_to_pa = |rva: u32| -> Option<usize> {
		let va = image_va.checked_add(rva)?;
		translate(ram, paging, va)
	};
	let read_byte = |rva: u32| -> Option<u8> {
		let pa = rva_to_pa(rva)?;
		ram.get(pa).copied()
	};
	collect_pe32_exports(&hdr, image_va, rva_to_pa, read_byte, out);
}

// -----------------------------------------------------------------------------------------
// Guest virtual memory access & 32-bit x86 handlers
// -----------------------------------------------------------------------------------------

struct CallCtx<'a> {
	cpu: &'a mut Cpu,
	hw: &'a mut Hw,
}

impl CallCtx<'_> {
	fn translate_va(&mut self, va: u32, access: Access) -> Option<u64> {
		let cr2 = self.cpu.sys.cr2;
		let cpl = self.cpu.sys.cpl;
		let r = self.cpu.sys.translate(self.hw, va as u64, access, cpl);
		self.cpu.sys.cr2 = cr2;
		r.ok()
	}

	fn translate_chunks(&mut self, va: u32, len: usize, access: Access) -> Option<Vec<(u64, usize)>> {
		let mut chunks = Vec::with_capacity((len >> 12) + 2);
		let mut done = 0usize;
		while done < len {
			let cur = va.wrapping_add(done as u32);
			let n = (len - done).min(0x1000 - (cur & 0xFFF) as usize);
			let pa = self.translate_va(cur, access)?;
			chunks.push((pa, n));
			done += n;
		}
		Some(chunks)
	}

	fn read_bytes(&mut self, va: u32, out: &mut [u8]) -> Option<()> {
		let chunks = self.translate_chunks(va, out.len(), Access::Read)?;
		let mut off = 0usize;
		for (pa, n) in chunks {
			if !self.hw.read(pa, &mut out[off..off + n]) {
				return None;
			}
			off += n;
		}
		Some(())
	}

	fn write_bytes(&mut self, va: u32, data: &[u8]) -> Option<()> {
		let chunks = self.translate_chunks(va, data.len(), Access::Write)?;
		let mut off = 0usize;
		for (pa, n) in chunks {
			if !self.hw.write(pa, &data[off..off + n]) {
				return None;
			}
			off += n;
		}
		Some(())
	}

	fn read_u32(&mut self, va: u32) -> Option<u32> {
		let mut b = [0u8; 4];
		self.read_bytes(va, &mut b)?;
		Some(u32::from_le_bytes(b))
	}

	fn read_stack_u32(&mut self, offset: u32) -> Option<u32> {
		let ss_base = self.cpu.seg[SS].base as u32;
		let esp = self.cpu.gpr[4] as u32;
		self.read_u32(ss_base.wrapping_add(esp.wrapping_add(offset)))
	}

	fn read_ansi_string(&mut self, va: u32, max_len: usize) -> Option<String> {
		if va == 0 {
			return None;
		}
		let mut out = Vec::with_capacity(64);
		let mut buf = [0u8; 256];
		while out.len() < max_len {
			let cur = va.wrapping_add(out.len() as u32);
			let page_rem = 0x1000 - (cur & 0xFFF) as usize;
			let n = (max_len - out.len()).min(page_rem).min(buf.len());
			let pa = self.translate_va(cur, Access::Read)?;
			if !self.hw.read(pa, &mut buf[..n]) {
				return None;
			}
			if let Some(pos) = buf[..n].iter().position(|&b| b == 0) {
				out.extend_from_slice(&buf[..pos]);
				return Some(String::from_utf8_lossy(&out).into_owned());
			}
			out.extend_from_slice(&buf[..n]);
		}
		None
	}

	fn read_utf16le_string(&mut self, va: u32, max_chars: usize) -> Option<String> {
		if va == 0 {
			return None;
		}
		let mut units = Vec::with_capacity(64);
		while units.len() < max_chars {
			let cur = va.wrapping_add((units.len() * 2) as u32);
			let mut b = [0u8; 2];
			self.read_bytes(cur, &mut b)?;
			let u = u16::from_le_bytes(b);
			if u == 0 {
				return Some(String::from_utf16_lossy(&units));
			}
			units.push(u);
		}
		None
	}

	fn read_guest_string(&mut self, va: u32, wide: bool, max_chars: usize) -> Option<String> {
		if wide {
			self.read_utf16le_string(va, max_chars)
		} else {
			self.read_ansi_string(va, max_chars)
		}
	}

	/// Completes a 32-bit return: pops return address + `pop_bytes` (0 for cdecl,
	/// `4 * argc` for stdcall), sets `EAX` if `ret_eax` is `Some`, and updates `EIP`.
	fn finish_ret(&mut self, ret_addr: u32, pop_bytes: u32, ret_eax: Option<u32>) {
		if let Some(eax) = ret_eax {
			self.cpu.gpr[0] = eax as u64;
		}
		let esp = (self.cpu.gpr[4] as u32).wrapping_add(4 + pop_bytes);
		self.cpu.gpr[4] = esp as u64;
		self.cpu.rip = ret_addr as u64;
	}
}

fn exec_kind(kind: ReplaceKind, ctx: &mut CallCtx<'_>) -> Option<u64> {
	match kind {
		ReplaceKind::Memcpy | ReplaceKind::Memmove => handle_memcopy(ctx, false),
		ReplaceKind::Memset => handle_memset(ctx),
		ReplaceKind::Memcmp => handle_memcmp(ctx),
		ReplaceKind::Strlen => handle_strlen(ctx),
		ReplaceKind::Wcslen => handle_wcslen(ctx),
		ReplaceKind::RtlMoveMemory | ReplaceKind::RtlCopyMemory => handle_memcopy(ctx, true),
		ReplaceKind::RtlFillMemory => handle_rtl_fill(ctx, false),
		ReplaceKind::RtlZeroMemory => handle_rtl_fill(ctx, true),
		ReplaceKind::RtlCompareMemory => handle_rtl_compare(ctx),
		ReplaceKind::RtlComputeCrc32 => handle_rtl_crc32(ctx),
		ReplaceKind::GetTickCount => handle_get_tick_count(ctx),
		ReplaceKind::QueryPerformanceFrequency => handle_qpf(ctx),
		ReplaceKind::KeStallExecutionProcessor => handle_ke_stall(ctx),
		ReplaceKind::CreateProcessA => handle_create_process(ctx, false),
		ReplaceKind::CreateProcessW => handle_create_process(ctx, true),
		ReplaceKind::WinExec => handle_win_exec(ctx),
		ReplaceKind::ShellExecuteA => handle_shell_execute(ctx, false),
		ReplaceKind::ShellExecuteW => handle_shell_execute(ctx, true),
	}
}

fn handle_memcopy(ctx: &mut CallCtx<'_>, stdcall: bool) -> Option<u64> {
	let ret_addr = ctx.read_stack_u32(0)?;
	let dst = ctx.read_stack_u32(4)?;
	let src = ctx.read_stack_u32(8)?;
	let len = ctx.read_stack_u32(12)? as usize;
	if len > MAX_BULK_LEN {
		return None;
	}
	if len > 0 && dst != src {
		// Pre-translate both src and dst before mutating any guest memory.
		let src_chunks = ctx.translate_chunks(src, len, Access::Read)?;
		let dst_chunks = ctx.translate_chunks(dst, len, Access::Write)?;
		let mut buf = vec![0u8; len];
		let mut off = 0usize;
		for (pa, n) in src_chunks {
			if !ctx.hw.read(pa, &mut buf[off..off + n]) {
				return None;
			}
			off += n;
		}
		off = 0;
		for (pa, n) in dst_chunks {
			if !ctx.hw.write(pa, &buf[off..off + n]) {
				return None;
			}
			off += n;
		}
	}
	if stdcall {
		ctx.finish_ret(ret_addr, 12, None);
	} else {
		ctx.finish_ret(ret_addr, 0, Some(dst));
	}
	Some(20 + (len as u64 / 4).max(1))
}

fn handle_memset(ctx: &mut CallCtx<'_>) -> Option<u64> {
	let ret_addr = ctx.read_stack_u32(0)?;
	let dst = ctx.read_stack_u32(4)?;
	let val = ctx.read_stack_u32(8)? as u8;
	let len = ctx.read_stack_u32(12)? as usize;
	if len > MAX_BULK_LEN {
		return None;
	}
	if len > 0 {
		fill_guest_memory(ctx, dst, val, len)?;
	}
	ctx.finish_ret(ret_addr, 0, Some(dst));
	Some(15 + (len as u64 / 4).max(1))
}

fn handle_rtl_fill(ctx: &mut CallCtx<'_>, zero: bool) -> Option<u64> {
	let ret_addr = ctx.read_stack_u32(0)?;
	let dst = ctx.read_stack_u32(4)?;
	let len = ctx.read_stack_u32(8)? as usize;
	let val = if zero { 0u8 } else { ctx.read_stack_u32(12)? as u8 };
	if len > MAX_BULK_LEN {
		return None;
	}
	if len > 0 {
		fill_guest_memory(ctx, dst, val, len)?;
	}
	ctx.finish_ret(ret_addr, if zero { 8 } else { 12 }, None);
	Some(15 + (len as u64 / 4).max(1))
}

fn fill_guest_memory(ctx: &mut CallCtx<'_>, dst: u32, val: u8, len: usize) -> Option<()> {
	let dst_chunks = ctx.translate_chunks(dst, len, Access::Write)?;
	let page_buf = [val; 4096];
	for (pa, n) in dst_chunks {
		if !ctx.hw.write(pa, &page_buf[..n]) {
			return None;
		}
	}
	Some(())
}

fn handle_memcmp(ctx: &mut CallCtx<'_>) -> Option<u64> {
	let ret_addr = ctx.read_stack_u32(0)?;
	let a = ctx.read_stack_u32(4)?;
	let b = ctx.read_stack_u32(8)?;
	let len = ctx.read_stack_u32(12)? as usize;
	if len > MAX_BULK_LEN {
		return None;
	}
	let mut done = 0usize;
	let mut result = 0i32;
	let mut ba = [0u8; 4096];
	let mut bb = [0u8; 4096];
	while done < len {
		let va_a = a.wrapping_add(done as u32);
		let va_b = b.wrapping_add(done as u32);
		let rem_a = 0x1000 - (va_a & 0xFFF) as usize;
		let rem_b = 0x1000 - (va_b & 0xFFF) as usize;
		let n = (len - done).min(rem_a).min(rem_b);
		let pa_a = ctx.translate_va(va_a, Access::Read)?;
		let pa_b = ctx.translate_va(va_b, Access::Read)?;
		if !ctx.hw.read(pa_a, &mut ba[..n]) || !ctx.hw.read(pa_b, &mut bb[..n]) {
			return None;
		}
		for i in 0..n {
			if ba[i] != bb[i] {
				result = if ba[i] < bb[i] { -1 } else { 1 };
				done += i + 1;
				ctx.finish_ret(ret_addr, 0, Some(result as u32));
				return Some(15 + (done as u64 / 4).max(1));
			}
		}
		done += n;
	}
	ctx.finish_ret(ret_addr, 0, Some(result as u32));
	Some(15 + (done as u64 / 4).max(1))
}

fn handle_rtl_compare(ctx: &mut CallCtx<'_>) -> Option<u64> {
	let ret_addr = ctx.read_stack_u32(0)?;
	let a = ctx.read_stack_u32(4)?;
	let b = ctx.read_stack_u32(8)?;
	let len = ctx.read_stack_u32(12)? as usize;
	if len > MAX_BULK_LEN {
		return None;
	}
	let mut done = 0usize;
	let mut ba = [0u8; 4096];
	let mut bb = [0u8; 4096];
	while done < len {
		let va_a = a.wrapping_add(done as u32);
		let va_b = b.wrapping_add(done as u32);
		let rem_a = 0x1000 - (va_a & 0xFFF) as usize;
		let rem_b = 0x1000 - (va_b & 0xFFF) as usize;
		let n = (len - done).min(rem_a).min(rem_b);
		let pa_a = ctx.translate_va(va_a, Access::Read)?;
		let pa_b = ctx.translate_va(va_b, Access::Read)?;
		if !ctx.hw.read(pa_a, &mut ba[..n]) || !ctx.hw.read(pa_b, &mut bb[..n]) {
			return None;
		}
		for i in 0..n {
			if ba[i] != bb[i] {
				let matched = done + i;
				ctx.finish_ret(ret_addr, 12, Some(matched as u32));
				return Some(15 + (matched as u64 / 4).max(1));
			}
		}
		done += n;
	}
	ctx.finish_ret(ret_addr, 12, Some(len as u32));
	Some(15 + (len as u64 / 4).max(1))
}

fn handle_strlen(ctx: &mut CallCtx<'_>) -> Option<u64> {
	let ret_addr = ctx.read_stack_u32(0)?;
	let s = ctx.read_stack_u32(4)?;
	let mut total = 0usize;
	let mut buf = [0u8; 4096];
	while total < MAX_BULK_LEN {
		let cur = s.wrapping_add(total as u32);
		let n = (MAX_BULK_LEN - total).min(0x1000 - (cur & 0xFFF) as usize);
		let pa = ctx.translate_va(cur, Access::Read)?;
		if !ctx.hw.read(pa, &mut buf[..n]) {
			return None;
		}
		if let Some(pos) = buf[..n].iter().position(|&b| b == 0) {
			let len = total + pos;
			ctx.finish_ret(ret_addr, 0, Some(len as u32));
			return Some(12 + (len as u64 / 2).max(1));
		}
		total += n;
	}
	None
}

fn handle_wcslen(ctx: &mut CallCtx<'_>) -> Option<u64> {
	let ret_addr = ctx.read_stack_u32(0)?;
	let s = ctx.read_stack_u32(4)?;
	let max_chars = MAX_BULK_LEN / 2;
	let mut chars = 0usize;
	let mut buf = [0u8; 4096];
	while chars < max_chars {
		let cur = s.wrapping_add((chars * 2) as u32);
		let rem = 0x1000 - (cur & 0xFFF) as usize;
		if rem >= 2 {
			let pairs = (rem / 2).min(max_chars - chars);
			let n = pairs * 2;
			let pa = ctx.translate_va(cur, Access::Read)?;
			if !ctx.hw.read(pa, &mut buf[..n]) {
				return None;
			}
			for i in 0..pairs {
				if buf[i * 2] == 0 && buf[i * 2 + 1] == 0 {
					let len = chars + i;
					ctx.finish_ret(ret_addr, 0, Some(len as u32));
					return Some(12 + (len as u64).max(1));
				}
			}
			chars += pairs;
		} else {
			// 2-byte UTF-16 code unit straddles a 4 KiB page boundary.
			let mut b = [0u8; 2];
			ctx.read_bytes(cur, &mut b)?;
			if b == [0, 0] {
				ctx.finish_ret(ret_addr, 0, Some(chars as u32));
				return Some(12 + (chars as u64).max(1));
			}
			chars += 1;
		}
	}
	None
}

fn handle_rtl_crc32(ctx: &mut CallCtx<'_>) -> Option<u64> {
	let ret_addr = ctx.read_stack_u32(0)?;
	let initial = ctx.read_stack_u32(4)?;
	let buf_va = ctx.read_stack_u32(8)?;
	let len = ctx.read_stack_u32(12)? as usize;
	if len > MAX_BULK_LEN {
		return None;
	}
	let mut crc = !initial;
	let mut done = 0usize;
	let mut page = [0u8; 4096];
	while done < len {
		let cur = buf_va.wrapping_add(done as u32);
		let n = (len - done).min(0x1000 - (cur & 0xFFF) as usize);
		let pa = ctx.translate_va(cur, Access::Read)?;
		if !ctx.hw.read(pa, &mut page[..n]) {
			return None;
		}
		for &b in &page[..n] {
			crc = CRC32_TABLE[((crc ^ b as u32) & 0xFF) as usize] ^ (crc >> 8);
		}
		done += n;
	}
	ctx.finish_ret(ret_addr, 12, Some(!crc));
	Some(25 + (len as u64 * 4).max(1))
}

fn handle_get_tick_count(ctx: &mut CallCtx<'_>) -> Option<u64> {
	let ret_addr = ctx.read_stack_u32(0)?;
	let ms = (ctx.hw.now_ns / 1_000_000) as u32;
	ctx.finish_ret(ret_addr, 0, Some(ms));
	Some(15)
}

fn handle_qpf(ctx: &mut CallCtx<'_>) -> Option<u64> {
	let ret_addr = ctx.read_stack_u32(0)?;
	let lp_freq = ctx.read_stack_u32(4)?;
	if lp_freq == 0 {
		return None;
	}
	ctx.write_bytes(lp_freq, &10_000_000u64.to_le_bytes())?;
	ctx.finish_ret(ret_addr, 4, Some(1));
	Some(30)
}

fn handle_ke_stall(ctx: &mut CallCtx<'_>) -> Option<u64> {
	let ret_addr = ctx.read_stack_u32(0)?;
	let us = ctx.read_stack_u32(4)?;
	let clamped_us = us.min(10_000) as u64;
	ctx.hw.now_ns = ctx.hw.now_ns.saturating_add(clamped_us * 1_000);
	ctx.finish_ret(ret_addr, 4, None);
	Some(50 + clamped_us * 20)
}

static SYNTH_PID_COUNTER: AtomicU32 = AtomicU32::new(0x4100);

fn next_synthetic_process_info() -> [u8; 16] {
	let pid = SYNTH_PID_COUNTER.fetch_add(4, Ordering::Relaxed);
	let tid = pid.wrapping_add(1);
	let h_process = 0x7642_0000 | (pid & 0xFFFF);
	let h_thread = 0x7643_0000 | (tid & 0xFFFF);
	let mut out = [0u8; 16];
	out[0..4].copy_from_slice(&h_process.to_le_bytes());
	out[4..8].copy_from_slice(&h_thread.to_le_bytes());
	out[8..12].copy_from_slice(&pid.to_le_bytes());
	out[12..16].copy_from_slice(&tid.to_le_bytes());
	out
}

/// Splits the first command-line token (respecting double quotes) and returns `(token, rest)`.
fn split_first_arg(raw: &str) -> (&str, &str) {
	let s = raw.trim_start();
	if let Some(after_quote) = s.strip_prefix('"') {
		if let Some(end) = after_quote.find('"') {
			return (&after_quote[..end], after_quote[end + 1..].trim_start());
		}
		return (after_quote, "");
	}
	match s.find(|c: char| c.is_ascii_whitespace()) {
		Some(idx) => (&s[..idx], s[idx..].trim_start()),
		None => (s, ""),
	}
}

fn canonical_rust_app_id(raw_token: &str) -> Option<String> {
	let cleaned = raw_token.trim().trim_matches('"').trim_matches('\'');
	if cleaned.is_empty() {
		return None;
	}
	let base = cleaned
		.rsplit(['\\', '/'])
		.next()
		.unwrap_or(cleaned)
		.to_ascii_lowercase();
	match base.as_str() {
		"claude.exe" | "claude" | "claude-desktop" | "claude-desktop.exe" => Some("claude".to_string()),
		"antigravity.exe" | "antigravity" => Some("antigravity".to_string()),
		"vscode.exe" | "vscode" | "code.exe" | "code" => Some("vscode".to_string()),
		"cursor.exe" | "cursor" => Some("cursor".to_string()),
		"opencode.exe" | "opencode" | "opencode-desktop" | "opencode-desktop.exe" => Some("opencode".to_string()),
		"vesktop.exe" | "vesktop" | "discord.exe" | "discord" => Some("vesktop".to_string()),
		"prismlauncher.exe" | "prismlauncher" | "prism-launcher.exe" | "prism-launcher" | "prism" => {
			Some("prism-launcher".to_string())
		}
		"msedge.exe" | "msedge" | "edge.exe" | "edge" => Some("msedge".to_string()),
		_ => None,
	}
}

fn is_vibeapp_launcher(raw_token: &str) -> bool {
	let cleaned = raw_token.trim().trim_matches('"').trim_matches('\'');
	let base = cleaned
		.rsplit(['\\', '/'])
		.next()
		.unwrap_or(cleaned)
		.to_ascii_lowercase();
	matches!(base.as_str(), "vibeapp.exe" | "vibeapp")
}

fn resolve_vibeapp_arg(arg: &str) -> Option<String> {
	let (tok, _) = split_first_arg(arg);
	if tok.is_empty() {
		return None;
	}
	if let Some(canon) = canonical_rust_app_id(tok) {
		return Some(canon);
	}
	let lower = tok.to_ascii_lowercase();
	if lower.starts_with("vapp-") && lower.len() <= 64 {
		return Some(lower);
	}
	None
}

/// Resolves a Win32 process/shell launch target into a canonical vibeOS Rust app ID.
/// Returns `None` for normal Windows/user executables so they decline to normal guest execution.
fn resolve_rust_app_target(app_or_file: Option<&str>, cmdline_or_params: Option<&str>) -> Option<String> {
	if let Some(app) = app_or_file {
		// lpApplicationName / lpFile is a direct path that may contain unquoted spaces
		// (e.g. "C:\Program Files\Claude\claude.exe"). Check the full string first.
		if is_vibeapp_launcher(app) {
			if let Some(extra) = cmdline_or_params {
				let (first, rest) = split_first_arg(extra);
				if is_vibeapp_launcher(first) {
					return resolve_vibeapp_arg(rest);
				}
				return resolve_vibeapp_arg(extra);
			}
			return None;
		}
		if let Some(canon) = canonical_rust_app_id(app) {
			return Some(canon);
		}
		let (tok, _) = split_first_arg(app);
		if is_vibeapp_launcher(tok) {
			if let Some(extra) = cmdline_or_params {
				let (first, rest) = split_first_arg(extra);
				if is_vibeapp_launcher(first) {
					return resolve_vibeapp_arg(rest);
				}
				return resolve_vibeapp_arg(extra);
			}
			return None;
		}
		if let Some(canon) = canonical_rust_app_id(tok) {
			return Some(canon);
		}
	}
	if let Some(cmd) = cmdline_or_params {
		let (first, rest) = split_first_arg(cmd);
		if is_vibeapp_launcher(first) {
			return resolve_vibeapp_arg(rest);
		}
		if let Some(canon) = canonical_rust_app_id(first) {
			return Some(canon);
		}
		// Handle unquoted paths containing spaces in lpCommandLine (e.g. C:\Program Files\Claude\claude.exe)
		if let Some(exe_pos) = cmd.to_ascii_lowercase().find(".exe") {
			let candidate = &cmd[..exe_pos + 4];
			let rest = cmd[exe_pos + 4..].trim_start();
			if is_vibeapp_launcher(candidate) {
				return resolve_vibeapp_arg(rest);
			}
			if let Some(canon) = canonical_rust_app_id(candidate) {
				return Some(canon);
			}
		}
	}
	None
}

fn handle_create_process(ctx: &mut CallCtx<'_>, wide: bool) -> Option<u64> {
	let ret_addr = ctx.read_stack_u32(0)?;
	let lp_app_name = ctx.read_stack_u32(4)?;
	let lp_cmd_line = ctx.read_stack_u32(8)?;
	let lp_proc_info = ctx.read_stack_u32(40)?;

	if lp_app_name == 0 && lp_cmd_line == 0 {
		return None;
	}
	let app_name = if lp_app_name != 0 {
		Some(ctx.read_guest_string(lp_app_name, wide, 512)?)
	} else {
		None
	};
	let cmd_line = if lp_cmd_line != 0 {
		Some(ctx.read_guest_string(lp_cmd_line, wide, 1024)?)
	} else {
		None
	};

	let app_id = resolve_rust_app_target(app_name.as_deref(), cmd_line.as_deref())?;

	if lp_proc_info != 0 {
		let pi = next_synthetic_process_info();
		ctx.write_bytes(lp_proc_info, &pi)?;
	}
	ctx.hw.queue_host_launch(&app_id);
	ctx.finish_ret(ret_addr, 40, Some(1));
	Some(50_000)
}

fn handle_win_exec(ctx: &mut CallCtx<'_>) -> Option<u64> {
	let ret_addr = ctx.read_stack_u32(0)?;
	let lp_cmd_line = ctx.read_stack_u32(4)?;
	if lp_cmd_line == 0 {
		return None;
	}
	let cmd_line = ctx.read_ansi_string(lp_cmd_line, 1024)?;
	let app_id = resolve_rust_app_target(None, Some(&cmd_line))?;
	ctx.hw.queue_host_launch(&app_id);
	ctx.finish_ret(ret_addr, 8, Some(33));
	Some(50_000)
}

fn handle_shell_execute(ctx: &mut CallCtx<'_>, wide: bool) -> Option<u64> {
	let ret_addr = ctx.read_stack_u32(0)?;
	let lp_operation = ctx.read_stack_u32(8)?;
	let lp_file = ctx.read_stack_u32(12)?;
	let lp_parameters = ctx.read_stack_u32(16)?;
	if lp_file == 0 {
		return None;
	}
	if lp_operation != 0 {
		let verb = ctx.read_guest_string(lp_operation, wide, 64)?;
		let vl = verb.trim().to_ascii_lowercase();
		if !vl.is_empty() && vl != "open" && vl != "runas" {
			return None;
		}
	}
	let file = ctx.read_guest_string(lp_file, wide, 512)?;
	let params = if lp_parameters != 0 {
		Some(ctx.read_guest_string(lp_parameters, wide, 1024)?)
	} else {
		None
	};
	let app_id = resolve_rust_app_target(Some(&file), params.as_deref())?;
	ctx.hw.queue_host_launch(&app_id);
	ctx.finish_ret(ret_addr, 24, Some(33));
	Some(50_000)
}

// -----------------------------------------------------------------------------------------
// Unit tests
// -----------------------------------------------------------------------------------------

#[cfg(test)]
mod tests {
	use super::*;
	use crate::machine::{ColdBootConfig, Machine};
	use vibe_cpu::{DS, ES, FS, GS};

	/// Builds a minimal valid 32-bit PE32 image in `ram` at `base_pa` (4 KiB aligned),
	/// with a `.text` section at RVA `0x1000` and `.edata` export directory at RVA `0x2000`.
	/// Returns a map from export name -> `(rva, phys_addr)`.
	fn build_synthetic_pe32(
		ram: &mut [u8],
		base_pa: usize,
		image_base: u32,
		dll_name: &str,
		exports: &[&str],
	) -> HashMap<String, (u32, usize)> {
		let w16 = |buf: &mut [u8], off: usize, v: u16| {
			buf[off..off + 2].copy_from_slice(&v.to_le_bytes());
		};
		let w32 = |buf: &mut [u8], off: usize, v: u32| {
			buf[off..off + 4].copy_from_slice(&v.to_le_bytes());
		};

		// DOS header
		ram[base_pa..base_pa + 2].copy_from_slice(b"MZ");
		w32(ram, base_pa + 0x3C, 0x80);

		// PE signature + COFF header
		let pe = base_pa + 0x80;
		ram[pe..pe + 4].copy_from_slice(b"PE\0\0");
		let coff = pe + 4;
		w16(ram, coff, 0x014C); // i386
		w16(ram, coff + 2, 2); // 2 sections: .text, .edata
		w16(ram, coff + 16, 0xE0); // SizeOfOptionalHeader

		// PE32 Optional Header
		let opt = coff + 20;
		w16(ram, opt, 0x010B); // PE32 magic
		w32(ram, opt + 28, image_base);
		w32(ram, opt + 56, 0x4000); // SizeOfImage (16 KiB)
		w32(ram, opt + 92, 16); // NumberOfRvaAndSizes
		w32(ram, opt + 96, 0x2000); // Export Directory RVA
		w32(ram, opt + 100, 0x1000); // Export Directory Size

		// Section 0: .text (RVA 0x1000, size 0x1000, executable)
		let sec0 = opt + 0xE0;
		ram[sec0..sec0 + 5].copy_from_slice(b".text");
		w32(ram, sec0 + 8, 0x1000);
		w32(ram, sec0 + 12, 0x1000);
		w32(ram, sec0 + 16, 0x1000);
		w32(ram, sec0 + 36, IMAGE_SCN_MEM_EXECUTE | 0x6000_0020);

		// Section 1: .edata (RVA 0x2000, size 0x1000, read-only)
		let sec1 = sec0 + 40;
		ram[sec1..sec1 + 6].copy_from_slice(b".edata");
		w32(ram, sec1 + 8, 0x1000);
		w32(ram, sec1 + 12, 0x2000);
		w32(ram, sec1 + 16, 0x1000);
		w32(ram, sec1 + 36, 0x4000_0040);

		// Export directory at RVA 0x2000
		let ed = base_pa + 0x2000;
		let n = exports.len() as u32;
		let funcs_rva = 0x2040u32;
		let names_rva = 0x2040 + n * 4;
		let ords_rva = names_rva + n * 4;
		let mut str_rva = ords_rva + n * 2;

		let dll_name_rva = str_rva;
		ram[base_pa + str_rva as usize..base_pa + str_rva as usize + dll_name.len()]
			.copy_from_slice(dll_name.as_bytes());
		ram[base_pa + str_rva as usize + dll_name.len()] = 0;
		str_rva += dll_name.len() as u32 + 1;

		w32(ram, ed + 12, dll_name_rva);
		w32(ram, ed + 20, n);
		w32(ram, ed + 24, n);
		w32(ram, ed + 28, funcs_rva);
		w32(ram, ed + 32, names_rva);
		w32(ram, ed + 36, ords_rva);

		let mut map = HashMap::new();
		for (i, &name) in exports.iter().enumerate() {
			let func_rva = 0x1000 + (i as u32) * 0x20;
			let func_pa = base_pa + func_rva as usize;
			// Distinct original 3-byte prologue: push ebp; mov ebp, esp (55 8B EC) + ret (C3)
			ram[func_pa..func_pa + 4].copy_from_slice(&[0x55, 0x8B, 0xEC, 0xC3]);

			w32(ram, base_pa + funcs_rva as usize + i * 4, func_rva);
			w32(ram, base_pa + names_rva as usize + i * 4, str_rva);
			w16(ram, base_pa + ords_rva as usize + i * 2, i as u16);

			ram[base_pa + str_rva as usize..base_pa + str_rva as usize + name.len()]
				.copy_from_slice(name.as_bytes());
			ram[base_pa + str_rva as usize + name.len()] = 0;
			str_rva += name.len() as u32 + 1;

			map.insert(name.to_string(), (func_rva, func_pa));
		}
		map
	}

	/// Configures `m` in 32-bit protected mode with identity-mapped 4 KiB paging over the
	/// first 4 MiB (PDE 0 -> PT at `0x0002_0000`, PD at `0x0001_0000`).
	fn setup_32bit_paged_machine(m: &mut Machine) {
		let pd_pa = 0x0001_0000usize;
		let pt_pa = 0x0002_0000usize;
		// PDE 0: present | writable | user -> PT at 0x20000
		m.board.hw.w32(pd_pa, (pt_pa as u32) | 0x07);
		// Identity-map 0..4 MiB (1024 pages)
		for i in 0..1024u32 {
			m.board.hw.w32(pt_pa + (i as usize) * 4, (i << 12) | 0x07);
		}
		m.cpu.mode = Mode::Bits32;
		m.cpu.sys.cr0 = 0x8000_0001; // PG | PE
		m.cpu.sys.cr3 = pd_pa as u64;
		m.cpu.sys.cr4 = 0;
		m.cpu.sys.cpl = 3;
		for s in [CS, DS, ES, SS, FS, GS] {
			m.cpu.seg[s].selector = if s == CS { 0x1B } else { 0x23 };
			m.cpu.seg[s].base = 0;
			m.cpu.seg[s].limit = 0xFFFF_FFFF;
			m.cpu.seg[s].big = true;
		}
	}

	/// Executes `CALL target_va; HLT` from `code_va` with `args` pushed right-to-left.
	fn call_32(m: &mut Machine, code_va: u32, stack_top: u32, target_va: u32, args: &[u32]) -> (u32, u32) {
		let mut esp = stack_top;
		for &a in args.iter().rev() {
			esp -= 4;
			m.board.hw.w32(esp as usize, a);
		}
		let call_rel = target_va.wrapping_sub(code_va.wrapping_add(5));
		let mut stub = [0u8; 6];
		stub[0] = 0xE8; // CALL rel32
		stub[1..5].copy_from_slice(&call_rel.to_le_bytes());
		stub[5] = 0xF4; // HLT
		m.board.hw.write(code_va as u64, &stub);

		m.cpu.gpr[0] = 0xDEAD_BEEF;
		m.cpu.gpr[4] = esp as u64;
		m.cpu.rip = code_va as u64;
		m.cpu.sys.halted = false;

		// Step CALL + FE 38 C3 trap (2 instructions; next is HLT at code_va + 5).
		for _ in 0..4 {
			if (m.cpu.rip as u32) == code_va + 5 {
				break;
			}
			m.cpu.step(&mut m.board).expect("guest step failed");
		}
		assert_eq!(m.cpu.rip as u32, code_va + 5, "did not return to caller");
		(m.cpu.gpr[0] as u32, m.cpu.gpr[4] as u32)
	}

	fn new_test_machine() -> Machine {
		let mut m = Machine::boot_cold(
			ColdBootConfig::default()
				.with_ram_size(4 << 20)
				.with_bios_rom(vec![0x90; 0x10000]),
		)
		.unwrap();
		setup_32bit_paged_machine(&mut m);
		m.board.rust_replace.enabled = true;
		m
	}

	#[test]
	fn scan_patch_execute_and_restore_synthetic_ntdll() {
		let mut m = new_test_machine();
		m.board.hw.now_ns = 123_456_789_000; // 123456 ms

		let dll_base = 0x0020_0000usize;
		let exports = ["memcpy", "memset", "RtlZeroMemory", "RtlComputeCrc32", "GetTickCount"];
		let map = build_synthetic_pe32(&mut m.board.hw.ram, dll_base, dll_base as u32, "ntdll.dll", &exports);

		let patched = m.board.rust_replace.scan_and_patch(&m.cpu, &mut m.board.hw);
		assert_eq!(patched, 5);

		let tel = m.rust_replace_telemetry();
		assert!(tel.enabled);
		assert_eq!(tel.replaced_modules, 1);
		assert_eq!(tel.replaced_exports, 5);
		assert_eq!(tel.module_names, vec!["ntdll.dll".to_string()]);

		// Verify trap bytes were written at each export entry point.
		for &name in &exports {
			let (_, pa) = map[name];
			assert_eq!(&m.board.hw.ram[pa..pa + 3], &TRAP_BYTES);
		}

		let code_va = 0x0010_0000u32;
		let stack_top = 0x0018_0000u32;

		// 1) memcpy(dst, src, len) -> cdecl, returns dst
		let src_va = 0x0011_0000u32;
		let dst_va = 0x0012_0000u32;
		let payload = b"vibeOS live rust replace!";
		m.board.hw.write(src_va as u64, payload);
		let (eax, esp) = call_32(
			&mut m,
			code_va,
			stack_top,
			map["memcpy"].1 as u32,
			&[dst_va, src_va, payload.len() as u32],
		);
		assert_eq!(eax, dst_va);
		assert_eq!(esp, stack_top - 12); // cdecl: caller cleans 3 args
		assert_eq!(&m.board.hw.ram[dst_va as usize..dst_va as usize + payload.len()], payload);

		// 2) memset(dst, 0x5A, 32) -> cdecl, returns dst
		let fill_va = 0x0013_0000u32;
		let (eax, esp) = call_32(
			&mut m,
			code_va,
			stack_top,
			map["memset"].1 as u32,
			&[fill_va, 0x5A, 32],
		);
		assert_eq!(eax, fill_va);
		assert_eq!(esp, stack_top - 12);
		assert_eq!(&m.board.hw.ram[fill_va as usize..fill_va as usize + 32], &[0x5A; 32]);

		// 3) RtlZeroMemory(dst, 32) -> stdcall (ret 8)
		let (_, esp) = call_32(
			&mut m,
			code_va,
			stack_top,
			map["RtlZeroMemory"].1 as u32,
			&[fill_va, 32],
		);
		assert_eq!(esp, stack_top); // stdcall cleaned both args
		assert_eq!(&m.board.hw.ram[fill_va as usize..fill_va as usize + 32], &[0u8; 32]);

		// 4) RtlComputeCrc32(0, "123456789", 9) -> stdcall (ret 12), IEEE CRC-32 = 0xCBF43926
		let crc_va = 0x0014_0000u32;
		m.board.hw.write(crc_va as u64, b"123456789");
		let (eax, esp) = call_32(
			&mut m,
			code_va,
			stack_top,
			map["RtlComputeCrc32"].1 as u32,
			&[0, crc_va, 9],
		);
		assert_eq!(eax, 0xCBF4_3926);
		assert_eq!(esp, stack_top); // stdcall cleaned 3 args

		// 5) GetTickCount() -> stdcall (ret 0), returns 123456 ms
		let (eax, esp) = call_32(
			&mut m,
			code_va,
			stack_top,
			map["GetTickCount"].1 as u32,
			&[],
		);
		assert_eq!(eax, 123_456);
		assert_eq!(esp, stack_top);

		let tel = m.rust_replace_telemetry();
		assert_eq!(tel.trap_hits, 5);
		assert!(tel.est_insns_saved > 100);

		// 6) restore_original_bytes restores exact original prologue bytes for clean save
		let mut ram_copy = m.board.hw.ram[..].to_vec();
		m.board.rust_replace.restore_original_bytes(&mut ram_copy);
		for &name in &exports {
			let (_, pa) = map[name];
			assert_eq!(&ram_copy[pa..pa + 3], &[0x55, 0x8B, 0xEC]);
		}

		// 7) Machine::save produces a VDS1 snapshot with zero trap bytes
		let vds = m.save().expect("save failed");
		let snap = crate::snapshot::parse(&vds).expect("parse failed");
		let mut restored_ram = vec![0u8; m.board.hw.ram.len()];
		for (idx, page) in snap.ram {
			let off = idx as usize * crate::snapshot::PAGE;
			restored_ram[off..off + crate::snapshot::PAGE].copy_from_slice(page);
		}
		for &name in &exports {
			let (_, pa) = map[name];
			assert_eq!(
				&restored_ram[pa..pa + 3],
				&[0x55, 0x8B, 0xEC],
				"saved snapshot leaked trap bytes for {name}"
			);
		}
	}

	#[test]
	fn decline_on_unmapped_buffer_restores_and_rearms() {
		let mut m = new_test_machine();

		let dll_base = 0x0020_0000usize;
		let map = build_synthetic_pe32(&mut m.board.hw.ram, dll_base, dll_base as u32, "msvcrt.dll", &["strlen"]);
		assert_eq!(m.board.rust_replace.scan_and_patch(&m.cpu, &mut m.board.hw), 1);

		let (_, func_pa) = map["strlen"];
		assert_eq!(&m.board.hw.ram[func_pa..func_pa + 3], &TRAP_BYTES);

		// Call strlen with an unmapped pointer (0x0080_0000 is outside the 4 MiB mapped region).
		let code_va = 0x0010_0000u32;
		let stack_top = 0x0018_0000u32;
		m.board.hw.w32((stack_top - 4) as usize, 0x0080_0000);
		m.board.hw.w32((stack_top - 8) as usize, code_va + 5);
		m.cpu.gpr[4] = (stack_top - 8) as u64;
		m.cpu.rip = func_pa as u64;

		// Step executes FE 38 C3 -> declines, restores original bytes, rewinds EIP to func_pa.
		m.cpu.step(&mut m.board).expect("decline step failed");
		assert_eq!(m.cpu.rip as u32, func_pa as u32);
		assert_eq!(&m.board.hw.ram[func_pa..func_pa + 3], &[0x55, 0x8B, 0xEC]);

		// Move RIP away and poll -> trap re-arms cleanly.
		m.cpu.rip = code_va as u64;
		m.board.rust_replace.poll(&m.cpu, &mut m.board.hw, 100);
		assert_eq!(&m.board.hw.ram[func_pa..func_pa + 3], &TRAP_BYTES);
	}

	#[test]
	fn remaining_cdecl_and_stdcall_handlers() {
		let mut m = new_test_machine();
		let dll_base = 0x0022_0000usize;
		let exports = [
			"memmove",
			"memcmp",
			"strlen",
			"wcslen",
			"RtlMoveMemory",
			"RtlCopyMemory",
			"RtlFillMemory",
			"RtlCompareMemory",
			"QueryPerformanceFrequency",
			"KeStallExecutionProcessor",
		];
		let map = build_synthetic_pe32(&mut m.board.hw.ram, dll_base, dll_base as u32, "ntoskrnl.exe", &exports);
		assert_eq!(m.board.rust_replace.scan_and_patch(&m.cpu, &mut m.board.hw), exports.len());

		let code_va = 0x0010_0000u32;
		let stack_top = 0x0018_0000u32;

		// memmove overlapping forward shift
		let buf_va = 0x0011_0000u32;
		m.board.hw.write(buf_va as u64, b"ABCDEFGH");
		let (eax, esp) = call_32(&mut m, code_va, stack_top, map["memmove"].1 as u32, &[buf_va + 2, buf_va, 6]);
		assert_eq!(eax, buf_va + 2);
		assert_eq!(esp, stack_top - 12);
		assert_eq!(&m.board.hw.ram[buf_va as usize..buf_va as usize + 8], b"ABABCDEF");

		// memcmp
		let a_va = 0x0011_1000u32;
		let b_va = 0x0011_2000u32;
		m.board.hw.write(a_va as u64, b"abc1");
		m.board.hw.write(b_va as u64, b"abc9");
		let (eax, _) = call_32(&mut m, code_va, stack_top, map["memcmp"].1 as u32, &[a_va, b_va, 4]);
		assert_eq!(eax as i32, -1);

		// strlen
		m.board.hw.write(a_va as u64, b"hello world\0");
		let (eax, esp) = call_32(&mut m, code_va, stack_top, map["strlen"].1 as u32, &[a_va]);
		assert_eq!(eax, 11);
		assert_eq!(esp, stack_top - 4);

		// wcslen ("vibe" in UTF-16LE + NUL)
		let w_va = 0x0011_3000u32;
		let wide: [u8; 10] = [b'v', 0, b'i', 0, b'b', 0, b'e', 0, 0, 0];
		m.board.hw.write(w_va as u64, &wide);
		let (eax, esp) = call_32(&mut m, code_va, stack_top, map["wcslen"].1 as u32, &[w_va]);
		assert_eq!(eax, 4);
		assert_eq!(esp, stack_top - 4);

		// RtlFillMemory(dst, len=16, fill=0xCC) -> stdcall ret 12
		let dst_va = 0x0011_4000u32;
		let (_, esp) = call_32(&mut m, code_va, stack_top, map["RtlFillMemory"].1 as u32, &[dst_va, 16, 0xCC]);
		assert_eq!(esp, stack_top);
		assert_eq!(&m.board.hw.ram[dst_va as usize..dst_va as usize + 16], &[0xCC; 16]);

		// RtlCopyMemory + RtlMoveMemory
		let dst2_va = 0x0011_5000u32;
		let (_, esp) = call_32(&mut m, code_va, stack_top, map["RtlCopyMemory"].1 as u32, &[dst2_va, dst_va, 16]);
		assert_eq!(esp, stack_top);
		assert_eq!(&m.board.hw.ram[dst2_va as usize..dst2_va as usize + 16], &[0xCC; 16]);

		// RtlCompareMemory -> returns number of matching prefix bytes
		m.board.hw.write((dst2_va + 10) as u64, &[0x99]);
		let (eax, esp) = call_32(&mut m, code_va, stack_top, map["RtlCompareMemory"].1 as u32, &[dst_va, dst2_va, 16]);
		assert_eq!(eax, 10);
		assert_eq!(esp, stack_top);

		// QueryPerformanceFrequency -> writes 10_000_000u64, returns 1, stdcall ret 4
		let qpf_va = 0x0011_6000u32;
		let (eax, esp) = call_32(&mut m, code_va, stack_top, map["QueryPerformanceFrequency"].1 as u32, &[qpf_va]);
		assert_eq!(eax, 1);
		assert_eq!(esp, stack_top);
		let freq = u64::from_le_bytes(m.board.hw.ram[qpf_va as usize..qpf_va as usize + 8].try_into().unwrap());
		assert_eq!(freq, 10_000_000);

		// KeStallExecutionProcessor(250) -> advances now_ns by 250_000 ns, stdcall ret 4
		let before_ns = m.board.hw.now_ns;
		let (_, esp) = call_32(&mut m, code_va, stack_top, map["KeStallExecutionProcessor"].1 as u32, &[250]);
		assert_eq!(esp, stack_top);
		assert_eq!(m.board.hw.now_ns, before_ns + 250_000);
	}

	fn write_cstr(m: &mut Machine, va: u32, s: &str) {
		let mut bytes = s.as_bytes().to_vec();
		bytes.push(0);
		m.board.hw.write(va as u64, &bytes);
	}

	fn write_utf16le(m: &mut Machine, va: u32, s: &str) {
		let mut bytes = Vec::with_capacity((s.len() + 1) * 2);
		for u in s.encode_utf16() {
			bytes.extend_from_slice(&u.to_le_bytes());
		}
		bytes.extend_from_slice(&[0, 0]);
		m.board.hw.write(va as u64, &bytes);
	}

	#[test]
	fn intercept_create_process_winexec_and_shell_execute_for_rust_apps() {
		let mut m = new_test_machine();

		let k32_base = 0x0024_0000usize;
		let k32_exports = ["CreateProcessA", "CreateProcessW", "WinExec"];
		let k32 = build_synthetic_pe32(&mut m.board.hw.ram, k32_base, k32_base as u32, "kernel32.dll", &k32_exports);

		let sh32_base = 0x0026_0000usize;
		let sh32_exports = ["ShellExecuteA", "ShellExecuteW"];
		let sh32 = build_synthetic_pe32(&mut m.board.hw.ram, sh32_base, sh32_base as u32, "shell32.dll", &sh32_exports);

		assert_eq!(m.board.rust_replace.scan_and_patch(&m.cpu, &mut m.board.hw), 5);

		let code_va = 0x0010_0000u32;
		let stack_top = 0x0018_0000u32;
		let str1_va = 0x0011_0000u32;
		let str2_va = 0x0011_1000u32;
		let verb_va = 0x0011_2000u32;
		let pi_va = 0x0011_3000u32;

		// 1. CreateProcessA("C:\\Program Files\\Claude\\claude.exe", NULL, ..., &pi)
		write_cstr(&mut m, str1_va, "C:\\Program Files\\Claude\\claude.exe");
		m.board.hw.write(pi_va as u64, &[0u8; 16]);
		let (eax, esp) = call_32(
			&mut m,
			code_va,
			stack_top,
			k32["CreateProcessA"].1 as u32,
			&[str1_va, 0, 0, 0, 0, 0, 0, 0, 0, pi_va],
		);
		assert_eq!(eax, 1);
		assert_eq!(esp, stack_top); // stdcall ret 40
		assert_eq!(m.take_host_launches(), vec!["claude".to_string()]);
		let h_proc = u32::from_le_bytes(m.board.hw.ram[pi_va as usize..pi_va as usize + 4].try_into().unwrap());
		let pid = u32::from_le_bytes(m.board.hw.ram[pi_va as usize + 8..pi_va as usize + 12].try_into().unwrap());
		assert_ne!(h_proc, 0);
		assert_ne!(pid, 0);

		// 2. CreateProcessW(NULL, L"\"C:\\vibeos\\vibeapp.exe\" claude", ..., &pi)
		write_utf16le(&mut m, str2_va, "\"C:\\vibeos\\vibeapp.exe\" claude");
		let (eax, esp) = call_32(
			&mut m,
			code_va,
			stack_top,
			k32["CreateProcessW"].1 as u32,
			&[0, str2_va, 0, 0, 0, 0, 0, 0, 0, pi_va],
		);
		assert_eq!(eax, 1);
		assert_eq!(esp, stack_top);
		assert_eq!(m.take_host_launches(), vec!["claude".to_string()]);

		// 3. WinExec("msedge.exe https://example.com", SW_SHOWNORMAL)
		write_cstr(&mut m, str1_va, "msedge.exe https://example.com");
		let (eax, esp) = call_32(
			&mut m,
			code_va,
			stack_top,
			k32["WinExec"].1 as u32,
			&[str1_va, 1],
		);
		assert_eq!(eax, 33);
		assert_eq!(esp, stack_top); // stdcall ret 8
		assert_eq!(m.take_host_launches(), vec!["msedge".to_string()]);

		// 4. ShellExecuteA(0, "open", "vibeapp.exe", "claude", NULL, 1)
		write_cstr(&mut m, verb_va, "open");
		write_cstr(&mut m, str1_va, "C:\\vibeos\\vibeapp.exe");
		write_cstr(&mut m, str2_va, "claude");
		let (eax, esp) = call_32(
			&mut m,
			code_va,
			stack_top,
			sh32["ShellExecuteA"].1 as u32,
			&[0, verb_va, str1_va, str2_va, 0, 1],
		);
		assert_eq!(eax, 33);
		assert_eq!(esp, stack_top); // stdcall ret 24
		assert_eq!(m.take_host_launches(), vec!["claude".to_string()]);

		// 5. ShellExecuteW(0, NULL, L"C:\\Program Files\\Microsoft\\Edge\\msedge.exe", NULL, NULL, 1)
		write_utf16le(&mut m, str1_va, "C:\\Program Files\\Microsoft\\Edge\\msedge.exe");
		let (eax, esp) = call_32(
			&mut m,
			code_va,
			stack_top,
			sh32["ShellExecuteW"].1 as u32,
			&[0, 0, str1_va, 0, 0, 1],
		);
		assert_eq!(eax, 33);
		assert_eq!(esp, stack_top);
		assert_eq!(m.take_host_launches(), vec!["msedge".to_string()]);
	}

	#[test]
	fn decline_non_rust_exes_cleanly_for_process_and_shell_apis() {
		let mut m = new_test_machine();
		let k32_base = 0x0024_0000usize;
		let k32 = build_synthetic_pe32(
			&mut m.board.hw.ram,
			k32_base,
			k32_base as u32,
			"kernel32.dll",
			&["CreateProcessA", "WinExec"],
		);
		let sh32_base = 0x0026_0000usize;
		let sh32 = build_synthetic_pe32(
			&mut m.board.hw.ram,
			sh32_base,
			sh32_base as u32,
			"shell32.dll",
			&["ShellExecuteA", "ShellExecuteW"],
		);
		assert_eq!(m.board.rust_replace.scan_and_patch(&m.cpu, &mut m.board.hw), 4);

		let code_va = 0x0010_0000u32;
		let stack_top = 0x0018_0000u32;
		let foo_va = 0x0011_0000u32;
		write_cstr(&mut m, foo_va, "C:\\Windows\\foo.exe");

		// 1. WinExec("C:\\Windows\\foo.exe", 1) -> must decline, restore original bytes, rewind EIP, queue nothing.
		let (_, winexec_pa) = k32["WinExec"];
		m.board.hw.w32((stack_top - 4) as usize, 1);
		m.board.hw.w32((stack_top - 8) as usize, foo_va);
		m.board.hw.w32((stack_top - 12) as usize, code_va + 5);
		m.cpu.gpr[4] = (stack_top - 12) as u64;
		m.cpu.rip = winexec_pa as u64;

		m.cpu.step(&mut m.board).expect("WinExec decline step failed");
		assert_eq!(m.cpu.rip as u32, winexec_pa as u32);
		assert_eq!(&m.board.hw.ram[winexec_pa..winexec_pa + 3], &[0x55, 0x8B, 0xEC]);
		assert!(m.take_host_launches().is_empty());

		// Poll re-arms cleanly once EIP moves away.
		m.cpu.rip = code_va as u64;
		m.board.rust_replace.poll(&m.cpu, &mut m.board.hw, 100);
		assert_eq!(&m.board.hw.ram[winexec_pa..winexec_pa + 3], &TRAP_BYTES);

		// 2. ShellExecuteW with L"foo.exe" -> must also decline cleanly.
		let foo_w_va = 0x0011_1000u32;
		write_utf16le(&mut m, foo_w_va, "foo.exe");
		let (_, shw_pa) = sh32["ShellExecuteW"];
		let mut esp = stack_top;
		for &a in [0u32, 0, foo_w_va, 0, 0, 1].iter().rev() {
			esp -= 4;
			m.board.hw.w32(esp as usize, a);
		}
		esp -= 4;
		m.board.hw.w32(esp as usize, code_va + 5);
		m.cpu.gpr[4] = esp as u64;
		m.cpu.rip = shw_pa as u64;

		m.cpu.step(&mut m.board).expect("ShellExecuteW decline step failed");
		assert_eq!(m.cpu.rip as u32, shw_pa as u32);
		assert_eq!(&m.board.hw.ram[shw_pa..shw_pa + 3], &[0x55, 0x8B, 0xEC]);
		assert!(m.take_host_launches().is_empty());

		// 3. CreateProcessA with "foo.exe" -> must decline cleanly.
		let (_, cpa_pa) = k32["CreateProcessA"];
		let mut esp = stack_top;
		for &a in [foo_va, 0, 0, 0, 0, 0, 0, 0, 0, 0].iter().rev() {
			esp -= 4;
			m.board.hw.w32(esp as usize, a);
		}
		esp -= 4;
		m.board.hw.w32(esp as usize, code_va + 5);
		m.cpu.gpr[4] = esp as u64;
		m.cpu.rip = cpa_pa as u64;

		m.cpu.step(&mut m.board).expect("CreateProcessA decline step failed");
		assert_eq!(m.cpu.rip as u32, cpa_pa as u32);
		assert_eq!(&m.board.hw.ram[cpa_pa..cpa_pa + 3], &[0x55, 0x8B, 0xEC]);
		assert!(m.take_host_launches().is_empty());
	}
}
