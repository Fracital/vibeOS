//! win32k.sys HRT for Windows NT guests, the Rust engine's side of src/dos/win32kHle.ts: entry
//! points of the guest's own win32k.sys run as host code through the `FE 38 C0` trap, so the
//! guest stops executing them as x86. Same traps, same discovery, same kill switches and the
//! same differential mode as the TypeScript engine.
//!
//! - EngSetPointerShape, EngMovePointer (exports, opt-in via VIBEBOX_WIN32K_HLE=all|1): the
//!   software pointer GDI draws when the display driver (framebuf.dll on the Bochs adapter) has
//!   no hardware pointer. The host records shape, hot spot, position and visibility, answers
//!   SPS_ACCEPT_NOEXCLUDE and creates no sprite.
//! - ProcessMouseInput, ProcessKeyboardInput (signatures, opt-in via VIBEBOX_WIN32K_HLE=all|1):
//!   the raw input thread's record readers. The host's MOUSE_INPUT_DATA and KEYBOARD_INPUT_DATA
//!   records replace what mouclass and kbdclass delivered; one PS/2 byte or key rings the guest
//!   per batch.
//! - vSrcAlignCopyMemory, vSrcCopyS32D32Identity, vSrcOpaqCopyS1D32, vSrcTranCopyS1D32
//!   (signatures, Gdi group, on by default): scanline and 32bpp source copy blits and 1bpp to
//!   32bpp expansion, on RAM and the linear framebuffer.
//! - EngCopyBits, EngBitBlt, EngAlphaBlend, EngTransparentBlt, EngStretchBlt, EngGradientFill
//!   (exports, Gdi group, on by default): guarded fast paths for standard NT bitmap blits,
//!   solid fills, alpha blends, transparent blits, stretches, and gradient rect fills. Any
//!   unsupported surface format, clip, xlate, ROP, or unmapped page declines to guest code.
//!
//! A handler reads every guest page it needs before it changes anything; a page that does not
//! translate makes it decline: the overwritten prologue is emulated and the guest code runs (and
//! takes the page fault itself).

use std::collections::HashMap;

use crate::gpu_cmd::{GpuCmd2d, GpuCmdLimits, GpuCmdRing};
use vibe_cpu::system::Access;
use vibe_cpu::{Bus, Cpu, Mode, CS, SS};

use crate::guest_windows::{translate, Paging};
use crate::machine::Hw;

/// The callback id of the guest kernel HRT trap (`FE 38 C0`), as in guestKernelHle.ts.
pub const CB_GUEST_HLE: u8 = 0xC0;
const TRAP: [u8; 3] = [0xFE, 0x38, CB_GUEST_HLE];

const WIN32K_BASES: [u32; 2] = [0xbf80_0000, 0xa000_0000];
const WIN32K_SEARCH: u32 = 0x100_0000;
const WIN32K_STEP: u32 = 0x1_0000;
const POLL_PENDING: u64 = 2_000_000;
const POLL_ARMED: u64 = 20_000_000;

const SPS_ACCEPT_NOEXCLUDE: u32 = 2;
const SPS_ALPHA: u32 = 0x10;
const BMF_1BPP: u32 = 1;
const BMF_4BPP: u32 = 2;
const BMF_8BPP: u32 = 3;
const BMF_16BPP: u32 = 4;
const BMF_24BPP: u32 = 5;
const BMF_32BPP: u32 = 6;
const XO_TRIVIAL: u32 = 1;
const XO_TABLE: u32 = 2;
const XO_RGB_SRC: u32 = 0x10;
const PAL_BITFIELDS: u32 = 0x0002;
const PAL_BGR: u32 = 0x0008;
const PAL_RGB16_555: u32 = 0x0800;
const PAL_RGB16_565: u32 = 0x1000;
const STYPE_BITMAP: u32 = 0;
const DC_TRIVIAL: u8 = 0;
const DC_RECT: u8 = 1;
const ROP4_SRCCOPY: u32 = 0x0000_cccc;
const ROP4_NOTSRCCOPY: u32 = 0x0000_3333;
const ROP4_DSTINVERT: u32 = 0x0000_5555;
const ROP4_PATINVERT: u32 = 0x0000_5a5a;
const ROP4_SRCINVERT: u32 = 0x0000_6666;
const ROP4_SRCAND: u32 = 0x0000_8888;
const ROP4_SRCPAINT: u32 = 0x0000_eeee;
const ROP4_DSPDXAX: u32 = 0x0000_e2e2;
const ROP4_PSDPXAX: u32 = 0x0000_b8b8;
const ROP4_MASK_SRCCOPY_FG: u32 = 0x0000_aacc;
const ROP4_MASK_SRCCOPY_BG: u32 = 0x0000_ccaa;
const ROP4_PATCOPY: u32 = 0x0000_f0f0;
const ROP4_BLACKNESS: u32 = 0x0000_0000;
const ROP4_WHITENESS: u32 = 0x0000_ffff;
const AC_SRC_OVER: u8 = 0;
const AC_SRC_ALPHA: u8 = 1;
const COLORONCOLOR: u32 = 3;
const GRADIENT_FILL_RECT_H: u32 = 0;
const GRADIENT_FILL_RECT_V: u32 = 1;
const MAX_GRADIENT_VERTS: u32 = 512;
const MAX_GRADIENT_MESHES: u32 = 256;
const STACK_ROW_BYTES: usize = 4096;
#[cfg(any(not(target_arch = "wasm32"), target_feature = "atomics"))]
const MIN_PARALLEL_BLIT_PIXELS: usize = 32_768;
#[cfg(any(not(target_arch = "wasm32"), target_feature = "atomics"))]
const BLIT_BAND_ROWS: usize = 16;
const MAX_POINTER: u32 = 256;
const MAX_SCAN_SECTION: usize = 16 * 1024 * 1024;
const MAX_BLIT_BYTES: u64 = 16 * 1024 * 1024;

const MOUSE_MOVE_ABSOLUTE: u16 = 1;
const MOUSE_WHEEL: u16 = 0x400;
const MOUSE_INPUT_DATA_SIZE: usize = 0x18;
const KEY_BREAK: u16 = 1;
const KEY_E0: u16 = 2;
const KEY_E1: u16 = 4;
const KEYBOARD_INPUT_DATA_SIZE: usize = 0x0c;
const MAXIMUM_ITEMS_READ: usize = 10;

const IMAGE_SCN_MEM_EXECUTE: u32 = 0x2000_0000;
const IMAGE_SCN_MEM_DISCARDABLE: u32 = 0x0200_0000;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Group {
	Cursor,
	Input,
	Gdi,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Kind {
	SetPointerShape,
	MovePointer,
	MouseInput,
	KeyboardInput,
	AlignCopy,
	CopyS32D32,
	OpaqS1D32,
	TranS1D32,
	EngCopyBits,
	EngBitBlt,
	EngAlphaBlend,
	EngTransparentBlt,
	EngStretchBlt,
	EngGradientFill,
	StretchTileS32D32,
	DdaScaleS32D32,
}

struct Target {
	name: &'static str,
	group: Group,
	kind: Kind,
	/// an export of win32k.sys; otherwise `sig` is searched in its code and must match once
	export: bool,
	sig: &'static str,
	/// stdcall argument count (the return pops them)
	args: u32,
}

const TARGETS: [Target; 16] = [
	Target { name: "EngSetPointerShape", group: Group::Cursor, kind: Kind::SetPointerShape, export: true, sig: "", args: 10 },
	Target { name: "EngMovePointer", group: Group::Cursor, kind: Kind::MovePointer, export: true, sig: "", args: 4 },
	Target { name: "ProcessMouseInput", group: Group::Input, kind: Kind::MouseInput, export: false, sig: "8bff558bec 5151 53 e8???????? 33db 391d???????? a3???????? 0f85", args: 1 },
	Target { name: "ProcessKeyboardInput", group: Group::Input, kind: Kind::KeyboardInput, export: false, sig: "8bff558bec 53 56 57 e8???????? a1???????? 85c0 8b7508 74?? 8378??00 77?? 8b7e?? 8d46??", args: 1 },
	Target { name: "vSrcAlignCopyMemory", group: Group::Gdi, kind: Kind::AlignCopy, export: false, sig: "8bff558bec 8b450c 8b4d08 3bc1 72", args: 3 },
	Target { name: "vSrcCopyS32D32Identity", group: Group::Gdi, kind: Kind::CopyS32D32, export: false, sig: "8bff558bec 51 53 56 8b7508 837e0c00 8b4624 8b4e04 57 8d3c81 8b462c 8b4e08 8d1c81", args: 1 },
	Target { name: "vSrcTranCopyS1D32", group: Group::Gdi, kind: Kind::TranS1D32, export: false, sig: "8bff558bec 8b450c 8b4d18 8b5514 53 56 8b7520 57 8bf8 c1f803 034508 8d148a", args: 11 },
	Target { name: "vSrcOpaqCopyS1D32", group: Group::Gdi, kind: Kind::OpaqS1D32, export: false, sig: "8bff558bec 83ec24 8b550c a1???????? 8b4d18 53 56 8bf2 c1fa03 035508 8945fc 8b4514 8d0488", args: 11 },
	Target { name: "EngCopyBits", group: Group::Gdi, kind: Kind::EngCopyBits, export: true, sig: "", args: 6 },
	Target { name: "EngBitBlt", group: Group::Gdi, kind: Kind::EngBitBlt, export: true, sig: "", args: 11 },
	Target { name: "EngAlphaBlend", group: Group::Gdi, kind: Kind::EngAlphaBlend, export: true, sig: "", args: 7 },
	Target { name: "EngTransparentBlt", group: Group::Gdi, kind: Kind::EngTransparentBlt, export: true, sig: "", args: 8 },
	Target { name: "EngStretchBlt", group: Group::Gdi, kind: Kind::EngStretchBlt, export: true, sig: "", args: 11 },
	Target { name: "EngGradientFill", group: Group::Gdi, kind: Kind::EngGradientFill, export: true, sig: "", args: 10 },
	// Internal XP SP3 32bpp row-copy/tile helper (0xbf816e47, EBX = descriptor*, 0 stack args).
	Target { name: "vStretchTileS32D32", group: Group::Gdi, kind: Kind::StretchTileS32D32, export: false, sig: "8bff558bec 83ec0c 8b8394000000 3903 8b5308 8b4b18 5657 8955f8 894dfc 7d2b", args: 0 },
	// Internal XP SP3 32bpp 0.32 DDA horizontal scaler (0xbf8171f4, EAX=DDA_STATE*, EDX=pjDst, stack0=pjSrc, ret 4).
	Target { name: "vDdaScaleS32D32", group: Group::Gdi, kind: Kind::DdaScaleS32D32, export: false, sig: "8bff558bec 5151 8b4818 53 8b5d08 56 8b701c 8d0c8a 57 8d3cb2 3bcf 8b500c 8b70", args: 1 },
];

/// The pointer shape GDI handed over, as straight RGBA.
#[derive(Clone, Debug, Default)]
pub struct CursorShape {
	pub width: u32,
	pub height: u32,
	pub hot_x: i32,
	pub hot_y: i32,
	pub rgba: Vec<u8>,
	/// pixels the guest shape inverts (drawn black in `rgba`)
	pub invert: Option<Vec<u8>>,
	/// no visible pixel (the shipped XP disk's system cursors are blank)
	pub empty: bool,
}

#[derive(Clone, Debug, Default)]
pub struct CursorState {
	pub visible: bool,
	pub x: i32,
	pub y: i32,
	/// bumps on every new shape or visibility change
	pub serial: u32,
	pub shape: Option<CursorShape>,
}

struct Trap {
	/// index into TARGETS; `ret_of` set for a differential return trap
	target: usize,
	ret_of: bool,
	va: u32,
	phys: [u64; 3],
	original: [u8; 3],
	active: bool,
	calls: u64,
	declines: u64,
	/// prepare data: DEVICEINFO iosb and record buffer offsets for the input readers
	data: [u32; 2],
}

struct TargetState {
	enabled: bool,
	trap: Option<usize>,
	unresolvable: bool,
	diff_checks: u64,
	diff_mismatches: u64,
}

struct PendingDiff {
	target: usize,
	rows: Vec<(u32, usize)>,
	expected: Vec<u8>,
	return_to: u32,
	esp_after: u32,
	note: String,
}

#[derive(Clone, Copy)]
struct MouseRecord {
	x: i32,
	y: i32,
	flags: u16,
	data: u16,
}

#[derive(Clone)]
struct KeyRecord {
	make: u16,
	flags: u16,
	bytes: Vec<u8>,
}

#[derive(Clone, Copy)]
struct Module {
	base: u32,
	os_major: u16,
	os_minor: u16,
	subsys_major: u16,
	subsys_minor: u16,
}

impl Module {
	/// True for Windows Vista / 7 / 8.x / 10 / 11 (NT 6.0+), where XP-era SURFOBJ and
	/// Group::Gdi pool invariants do not match win32k.sys.
	fn is_nt6_or_later(&self) -> bool {
		self.os_major >= 6 || self.subsys_major >= 6
	}
}

enum Outcome {
	Return,
	Decline,
}

/// Reusable host-side scratch buffers so hot GDI scanline loops avoid per-row heap allocations.
#[derive(Default)]
struct GdiScratch {
	src_buf: Vec<u8>,
	dst_buf: Vec<u8>,
	row_buf: Vec<u8>,
	chunks: Vec<(u64, usize)>,
	dst_chunks: Vec<(u64, usize)>,
	flat_src_chunks: Vec<(u64, usize)>,
	src_row_ranges: Vec<(usize, usize)>,
	flat_dst_chunks: Vec<(u64, usize)>,
	dst_row_ranges: Vec<(usize, usize)>,
	rows_meta: Vec<(u32, usize)>,
}

/// Parses `VIBEBOX_WIN32K_HLE` into `(layer_enabled, enable_cursor_and_input_groups)`.
/// Unset defaults to `(true, false)` so only `Group::Gdi` runs by default without taking over
/// pointer or raw input routing.
fn parse_env_mode(raw: Option<&str>) -> (bool, bool) {
	match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
		None | Some("") | Some("gdi") | Some("eng") => (true, false),
		Some("0") | Some("false") | Some("off") => (false, false),
		Some("all") | Some("1") | Some("true") | Some("on") => (true, true),
		Some(_) => (true, true),
	}
}

/// Cached host-side nearest-neighbor stretch for full-screen 32bpp wallpaper blits.
struct WallpaperStretchCache {
	src_hash: u64,
	sw: u32,
	sh: u32,
	dw: u32,
	dh: u32,
	stretched: Vec<u8>,
}

/// Per-machine win32k HRT state, owned by the Board and polled by the run loop.
pub struct Win32kHle {
	/// the whole layer; on by default for Group::Gdi unless VIBEBOX_WIN32K_HLE=0|false|off
	pub enabled: bool,
	pub diff: bool,
	log_declines: bool,
	log_decline_count: u32,
	module: Option<Module>,
	listed_base: Option<u32>,
	locate_attempts: u32,
	states: Vec<TargetState>,
	traps: Vec<Trap>,
	by_phys: HashMap<u64, usize>,
	return_traps: HashMap<usize, usize>,
	pending: Vec<PendingDiff>,
	since_poll: u64,
	polls: u64,
	session_cr3s: Vec<u64>,
	cursor: CursorState,
	guest_sprite: bool,
	mouse_queue: Vec<MouseRecord>,
	mouse_buttons: u8,
	mouse_x: i32,
	mouse_y: i32,
	host_owns_mouse: bool,
	key_queue: Vec<KeyRecord>,
	key_prefix: u8,
	key_doorbells: usize,
	host_owns_keyboard: bool,
	scratch: GdiScratch,
	input_scratch: Vec<u8>,
	/// Bounded 2D GPU command ring populated by LFB-backed GDI fast paths.
	pub gpu_ring: GpuCmdRing,
	wallpaper_cache: Option<WallpaperStretchCache>,
	/// scancode bytes the machine must put in the 8042 queue (keyboard doorbells)
	pub ring: Vec<u8>,
	pub log: Vec<String>,
}

impl Default for Win32kHle {
	fn default() -> Self {
		let env_mode = std::env::var("VIBEBOX_WIN32K_HLE").ok();
		let (enabled, enable_all_groups) = parse_env_mode(env_mode.as_deref());
		let enable_eng_gdi = !matches!(
			std::env::var("VIBEBOX_WIN32K_ENG").ok().map(|s| s.trim().to_ascii_lowercase()).as_deref(),
			Some("0") | Some("false") | Some("off")
		);
		Win32kHle {
			enabled,
			diff: std::env::var_os("VIBEBOX_WIN32K_DIFF").is_some(),
			log_declines: std::env::var_os("VIBE_WIN32K_LOG").is_some(),
			log_decline_count: 0,
			module: None,
			listed_base: None,
			locate_attempts: 0,
			// VIBEBOX_WIN32K_OFF: groups (cursor, input, gdi) or trap names to leave alone
			states: {
				let off = std::env::var("VIBEBOX_WIN32K_OFF").unwrap_or_default().to_ascii_lowercase();
				let off: Vec<&str> = off.split(',').filter(|s| !s.is_empty()).collect();
				TARGETS
					.iter()
					.map(|t| {
						let group = format!("{:?}", t.group).to_ascii_lowercase();
						let is_eng_gdi = t.group == Group::Gdi && t.name.starts_with("Eng");
						let group_default = if is_eng_gdi {
							enable_eng_gdi
						} else {
							t.group == Group::Gdi || enable_all_groups
						};
						let enabled = group_default && !off.iter().any(|o| *o == group || *o == t.name.to_ascii_lowercase());
						TargetState { enabled, trap: None, unresolvable: false, diff_checks: 0, diff_mismatches: 0 }
					})
					.collect()
			},
			traps: Vec::new(),
			by_phys: HashMap::new(),
			return_traps: HashMap::new(),
			pending: Vec::new(),
			since_poll: POLL_PENDING,
			polls: 0,
			session_cr3s: Vec::new(),
			cursor: CursorState { visible: false, x: -1, y: -1, serial: 0, shape: None },
			guest_sprite: false,
			mouse_queue: Vec::new(),
			mouse_buttons: 0,
			mouse_x: 0,
			mouse_y: 1,
			host_owns_mouse: false,
			key_queue: Vec::new(),
			key_prefix: 0,
			key_doorbells: 0,
			host_owns_keyboard: false,
			scratch: GdiScratch::default(),
			input_scratch: Vec::new(),
			gpu_ring: GpuCmdRing::new(),
			wallpaper_cache: None,
			ring: Vec::new(),
			log: Vec::new(),
		}
	}
}

fn i32_of(v: u32) -> i32 {
	v as i32
}

fn parse_sig(sig: &str) -> Vec<Option<u8>> {
	let clean: String = sig.chars().filter(|c| !c.is_whitespace()).collect();
	clean.as_bytes().chunks(2).map(|c| if c == b"??" { None } else { u8::from_str_radix(std::str::from_utf8(c).unwrap_or("00"), 16).ok() }).collect()
}

fn find_bytes(hay: &[u8], needle: &[u8]) -> Option<usize> {
	hay.windows(needle.len()).position(|w| w == needle)
}

fn rd16(b: &[u8], o: usize) -> u32 {
	u16::from_le_bytes([b[o], b[o + 1]]) as u32
}

fn rd32(b: &[u8], o: usize) -> u32 {
	u32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]])
}

/// Guest linear memory through one address space's page tables, for discovery (RAM only).
struct Space<'a> {
	ram: &'a [u8],
	paging: Paging,
}

impl Space<'_> {
	fn tr(&self, va: u32) -> Option<usize> {
		translate(self.ram, self.paging, va)
	}

	fn read(&self, va: u32, len: usize) -> Option<Vec<u8>> {
		let mut out = vec![0u8; len];
		let mut done = 0;
		while done < len {
			let cur = va.wrapping_add(done as u32);
			let n = (len - done).min(0x1000 - (cur & 0xfff) as usize);
			let pa = self.tr(cur)?;
			if pa + n > self.ram.len() {
				return None;
			}
			out[done..done + n].copy_from_slice(&self.ram[pa..pa + n]);
			done += n;
		}
		Some(out)
	}

	fn u16(&self, va: u32) -> Option<u32> {
		self.read(va, 2).map(|b| rd16(&b, 0))
	}

	fn u32(&self, va: u32) -> Option<u32> {
		self.read(va, 4).map(|b| rd32(&b, 0))
	}
}

struct Pe {
	size: u32,
	os_major: u16,
	os_minor: u16,
	subsys_major: u16,
	subsys_minor: u16,
	exports: Vec<(String, u32)>,
	/// (rva, size, characteristics)
	sections: Vec<(u32, u32, u32)>,
	name: String,
}

fn parse_pe(sp: &Space, base: u32) -> Option<Pe> {
	if sp.u16(base)? != 0x5a4d {
		return None;
	}
	let lfanew = sp.u32(base + 0x3c)?;
	if lfanew > 0x1000 {
		return None;
	}
	let nt = base.checked_add(lfanew)?;
	if sp.u32(nt)? != 0x0000_4550 || sp.u16(nt.checked_add(4)?)? != 0x14c {
		return None;
	}
	let nsec = sp.u16(nt.checked_add(6)?)?;
	let optsz = sp.u16(nt.checked_add(20)?)?;
	let opt = nt.checked_add(24)?;
	if sp.u16(opt)? != 0x10b || optsz < 100 {
		return None;
	}
	let os_major = sp.u16(opt.checked_add(40)?)? as u16;
	let os_minor = sp.u16(opt.checked_add(42)?)? as u16;
	let subsys_major = sp.u16(opt.checked_add(48)?)? as u16;
	let subsys_minor = sp.u16(opt.checked_add(50)?)? as u16;
	let size = sp.u32(opt.checked_add(56)?)?;
	let exp_rva = sp.u32(opt.checked_add(96)?)?;
	let mut sections = Vec::new();
	for i in 0..nsec.min(96) {
		let s = opt.checked_add(optsz)?.checked_add(i.checked_mul(40)?)?;
		sections.push((sp.u32(s.checked_add(12)?)?, sp.u32(s.checked_add(8)?)?, sp.u32(s.checked_add(36)?)?));
	}
	let mut exports = Vec::new();
	let mut name = String::new();
	if exp_rva != 0 {
		let ed = base.checked_add(exp_rva)?;
		if let Some(dir) = sp.read(ed, 40) {
			let nnames = rd32(&dir, 24).min(4096);
			let funcs = base.checked_add(rd32(&dir, 28))?;
			let names = base.checked_add(rd32(&dir, 32))?;
			let ords = base.checked_add(rd32(&dir, 36))?;
			let read_str = |va: u32| -> Option<String> {
				let b = sp.read(va, 64).or_else(|| sp.read(va, 0x1000 - (va & 0xfff) as usize))?;
				let end = b.iter().position(|&c| c == 0).unwrap_or(b.len());
				Some(String::from_utf8_lossy(&b[..end]).into_owned())
			};
			if let Some(nva) = base.checked_add(rd32(&dir, 12)) {
				if let Some(n) = read_str(nva) {
					name = n.to_ascii_lowercase();
				}
			}
			for i in 0..nnames {
				let (Some(nptr_va), Some(ord_va)) = (names.checked_add(i * 4), ords.checked_add(i * 2)) else { continue };
				let (Some(np), Some(ord)) = (sp.u32(nptr_va), sp.u16(ord_va)) else { continue };
				let (Some(nva), Some(fva)) = (base.checked_add(np), ord.checked_mul(4).and_then(|o| funcs.checked_add(o))) else { continue };
				let (Some(n), Some(rva)) = (read_str(nva), sp.u32(fva)) else { continue };
				exports.push((n, rva));
			}
		}
	}
	Some(Pe { size, os_major, os_minor, subsys_major, subsys_minor, exports, sections, name })
}

fn paging_of(cpu: &Cpu, cr3: u64) -> Paging {
	if cpu.sys.cr4 & 0x20 != 0 {
		Paging::Pae((cr3 & 0xffff_ffe0) as usize)
	} else {
		Paging::X86((cr3 & 0xffff_f000) as usize)
	}
}

/// A trapped call: the CPU and the bus, with guest memory helpers that translate through the
/// CPU's own page tables (setting accessed and dirty bits as the guest's own access would).
struct Ctx<'a> {
	cpu: &'a mut Cpu,
	hw: &'a mut Hw,
}

impl Ctx<'_> {
	fn tr(&mut self, va: u32, write: bool) -> Option<u64> {
		let cr2 = self.cpu.sys.cr2;
		let r = self.cpu.sys.translate(self.hw, va as u64, if write { Access::Write } else { Access::Read }, 0);
		self.cpu.sys.cr2 = cr2;
		r.ok()
	}

	fn append_chunks_into(&mut self, va: u32, len: usize, write: bool, out: &mut Vec<(u64, usize)>) -> Option<(usize, usize)> {
		let start = out.len();
		let mut done = 0;
		while done < len {
			let cur = va.wrapping_add(done as u32);
			let n = (len - done).min(0x1000 - (cur & 0xfff) as usize);
			out.push((self.tr(cur, write)?, n));
			done += n;
		}
		Some((start, out.len()))
	}

	fn read_pretranslated(&mut self, out: &mut [u8], chunks: &[(u64, usize)]) -> Option<()> {
		let mut o = 0;
		for &(pa, n) in chunks {
			if !self.hw.read(pa, &mut out[o..o + n]) {
				return None;
			}
			o += n;
		}
		Some(())
	}

	fn write_pretranslated(&mut self, data: &[u8], chunks: &[(u64, usize)]) -> Option<()> {
		let mut o = 0;
		for &(pa, n) in chunks {
			if !self.hw.write(pa, &data[o..o + n]) {
				return None;
			}
			o += n;
		}
		Some(())
	}

	fn chunks_into(&mut self, va: u32, len: usize, write: bool, out: &mut Vec<(u64, usize)>) -> Option<()> {
		out.clear();
		let mut done = 0;
		while done < len {
			let cur = va.wrapping_add(done as u32);
			let n = (len - done).min(0x1000 - (cur & 0xfff) as usize);
			out.push((self.tr(cur, write)?, n));
			done += n;
		}
		Some(())
	}

	fn chunks(&mut self, va: u32, len: usize, write: bool) -> Option<Vec<(u64, usize)>> {
		let mut out = Vec::new();
		self.chunks_into(va, len, write, &mut out)?;
		Some(out)
	}

	fn read_into(&mut self, va: u32, out: &mut [u8], chunks: &mut Vec<(u64, usize)>) -> Option<()> {
		self.chunks_into(va, out.len(), false, chunks)?;
		let mut o = 0;
		for &(pa, n) in chunks.iter() {
			if !self.hw.read(pa, &mut out[o..o + n]) {
				return None;
			}
			o += n;
		}
		Some(())
	}

	fn read_fixed<const N: usize>(&mut self, va: u32) -> Option<[u8; N]> {
		let mut out = [0u8; N];
		let mut done = 0;
		while done < N {
			let cur = va.wrapping_add(done as u32);
			let n = (N - done).min(0x1000 - (cur & 0xfff) as usize);
			let pa = self.tr(cur, false)?;
			if !self.hw.read(pa, &mut out[done..done + n]) {
				return None;
			}
			done += n;
		}
		Some(out)
	}

	fn read(&mut self, va: u32, len: usize) -> Option<Vec<u8>> {
		let mut out = vec![0u8; len];
		let mut chunks = Vec::new();
		self.read_into(va, &mut out, &mut chunks)?;
		Some(out)
	}

	fn u32(&mut self, va: u32) -> Option<u32> {
		self.read_fixed::<4>(va).map(|b| u32::from_le_bytes(b))
	}

	fn stack_va(&self, offset: u32) -> Option<u32> {
		if !self.cpu.seg[SS].big {
			return None;
		}
		let ss_base = self.cpu.seg[SS].base as u32;
		let esp = (self.cpu.gpr[4] as u32).checked_add(offset)?;
		Some(ss_base.wrapping_add(esp))
	}

	fn arg(&mut self, i: u32) -> Option<u32> {
		let off = 4u32.checked_add(i.checked_mul(4)?)?;
		let va = self.stack_va(off)?;
		self.u32(va)
	}

	/// Writes after translating every destination page, reusing `chunks`.
	fn write_with_chunks(&mut self, va: u32, data: &[u8], chunks: &mut Vec<(u64, usize)>) -> Option<()> {
		self.chunks_into(va, data.len(), true, chunks)?;
		let mut o = 0;
		for &(pa, n) in chunks.iter() {
			if !self.hw.write(pa, &data[o..o + n]) {
				return None;
			}
			o += n;
		}
		Some(())
	}

	/// Writes after translating every destination page.
	fn write(&mut self, va: u32, data: &[u8]) -> Option<()> {
		let mut chunks = Vec::new();
		self.write_with_chunks(va, data, &mut chunks)
	}

	fn ret(&mut self, value: u32, args: u32) -> Option<()> {
		let ra_va = self.stack_va(0)?;
		let ra = self.u32(ra_va)?;
		let esp = self.cpu.gpr[4] as u32;
		self.cpu.gpr[0] = value as u64;
		self.cpu.gpr[4] = esp.wrapping_add(4 + 4 * args) as u64;
		self.cpu.rip = ra as u64;
		Some(())
	}
}

impl Win32kHle {
	// -------------------------------------------------------------------------------------
	// host API
	// -------------------------------------------------------------------------------------

	pub fn set_trap_enabled(&mut self, hw: &mut Hw, name: &str, on: bool) -> bool {
		let Some(i) = TARGETS.iter().position(|t| t.name == name) else { return false };
		self.states[i].enabled = on;
		if !on {
			if let Some(ti) = self.states[i].trap.take() {
				self.disarm(hw, ti);
				if TARGETS[i].group == Group::Cursor {
					self.guest_sprite = true;
				}
			}
		}
		true
	}

	pub fn set_group_enabled(&mut self, hw: &mut Hw, group: Group, on: bool) {
		for (i, t) in TARGETS.iter().enumerate() {
			if t.group == group {
				let name = TARGETS[i].name;
				self.set_trap_enabled(hw, name, on);
			}
		}
	}

	/// Turns the layer off: every trap's original bytes go back.
	pub fn set_enabled(&mut self, hw: &mut Hw, on: bool) {
		self.enabled = on;
		if !on {
			for ti in 0..self.traps.len() {
				self.disarm(hw, ti);
			}
			for s in self.states.iter_mut() {
				s.trap = None;
			}
			self.traps.clear();
			self.by_phys.clear();
			self.return_traps.clear();
			self.module = None;
		}
	}

	pub fn cursor(&self) -> &CursorState {
		&self.cursor
	}

	pub fn is_pointer_trapped(&self) -> bool {
		self.armed(Kind::SetPointerShape) && self.armed(Kind::MovePointer) && !self.guest_sprite
	}

	pub fn is_input_trapped(&self) -> bool {
		self.armed(Kind::MouseInput)
	}

	pub fn is_keyboard_trapped(&self) -> bool {
		self.armed(Kind::KeyboardInput)
	}

	fn armed(&self, kind: Kind) -> bool {
		TARGETS.iter().position(|t| t.kind == kind).and_then(|i| self.states[i].trap).map(|ti| self.traps[ti].active).unwrap_or(false)
	}

	/// One line per target, for logs and the page's status.
	pub fn describe(&self) -> String {
		if self.polls == 0 && self.module.is_none() {
			return String::new();
		}
		let base = self.module.map(|m| format!("0x{:x}", m.base)).unwrap_or_else(|| "not found".into());
		let mut s = format!("win32k.sys {}, polls={}\n", base, self.polls);
		for (i, t) in TARGETS.iter().enumerate() {
			let st = &self.states[i];
			let (state, calls, declines) = match st.trap {
				_ if !st.enabled => ("off", 0, 0),
				Some(ti) => (if self.traps[ti].active { "armed" } else { "installed, page out" }, self.traps[ti].calls, self.traps[ti].declines),
				None if st.unresolvable => ("not found", 0, 0),
				None => ("pending", 0, 0),
			};
			s.push_str(&format!("  {}: {} calls={} declines={}", t.name, state, calls, declines));
			if st.diff_checks > 0 {
				s.push_str(&format!(" diff={}/{} bad", st.diff_checks, st.diff_mismatches));
			}
			s.push('\n');
		}
		s
	}

	/// The same as describe(), as JSON for the page.
	pub fn status_json(&self) -> String {
		let mut items = Vec::new();
		for (i, t) in TARGETS.iter().enumerate() {
			let st = &self.states[i];
			let tr = st.trap.map(|ti| &self.traps[ti]);
			items.push(format!(
				"{{\"name\":\"{}\",\"group\":\"{:?}\",\"enabled\":{},\"installed\":{},\"active\":{},\"calls\":{},\"declines\":{},\"va\":{},\"diffChecks\":{},\"diffMismatches\":{}}}",
				t.name,
				t.group,
				st.enabled,
				tr.is_some(),
				tr.map(|x| x.active).unwrap_or(false),
				tr.map(|x| x.calls).unwrap_or(0),
				tr.map(|x| x.declines).unwrap_or(0),
				tr.map(|x| x.va).unwrap_or(0),
				st.diff_checks,
				st.diff_mismatches
			));
		}
		format!("{{\"enabled\":{},\"diff\":{},\"base\":{},\"traps\":[{}]}}", self.enabled, self.diff, self.module.map(|m| m.base).unwrap_or(0), items.join(","))
	}

	/// Queues the pointer at (x, y) on a w x h screen with `buttons` (bit 0 left, 1 right,
	/// 2 middle, 3 X1, 4 X2) and a wheel delta in WHEEL_DELTA units (120 per notch, positive up).
	pub fn push_mouse(&mut self, x: i32, y: i32, buttons: u8, wheel: i32, w: u32, h: u32) {
		let cx = w.max(1) as i64;
		let cy = h.max(1) as i64;
		let px = (x as i64).clamp(0, cx - 1);
		let py = (y as i64).clamp(0, cy - 1);
		// win32k computes (v * cxScreen) >> 16: the smallest v that lands on the pixel
		let mut lx = ((px * 65536 + cx - 1) / cx).min(0xffff) as i32;
		let mut ly = ((py * 65536 + cy - 1) / cy).min(0xffff) as i32;
		if lx == 0 && ly == 0 {
			ly = 1;
		}
		lx = lx.min(0xffff);
		ly = ly.min(0xffff);
		let changed = (buttons ^ self.mouse_buttons) & 0x1f;
		let mut flags = 0u16;
		for b in 0..5 {
			if changed & (1 << b) != 0 {
				flags |= if buttons & (1 << b) != 0 { 1 << (2 * b) } else { 2 << (2 * b) };
			}
		}
		self.mouse_buttons = buttons & 0x1f;
		self.mouse_x = lx;
		self.mouse_y = ly;
		self.host_owns_mouse = true;
		if flags == 0 && wheel == 0 {
			if let Some(last) = self.mouse_queue.last_mut() {
				if last.flags == 0 {
					last.x = lx;
					last.y = ly;
					return;
				}
			}
		}
		self.mouse_queue.push(MouseRecord { x: lx, y: ly, flags, data: 0 });
		if wheel != 0 {
			self.mouse_queue.push(MouseRecord { x: lx, y: ly, flags: MOUSE_WHEEL, data: wheel.clamp(-32768, 32767) as i16 as u16 });
		}
		if self.mouse_queue.len() > 256 {
			// Preserve button down/up edges (flags bits 0..9): drop oldest pure moves, then wheel-only.
			let mut drop_n = self.mouse_queue.len() - 256;
			self.mouse_queue.retain(|r| {
				if drop_n > 0 && r.flags == 0 {
					drop_n -= 1;
					false
				} else {
					true
				}
			});
			if drop_n > 0 {
				self.mouse_queue.retain(|r| {
					if drop_n > 0 && r.flags & 0x03ff == 0 {
						drop_n -= 1;
						false
					} else {
						true
					}
				});
			}
			if drop_n > 0 {
				self.mouse_queue.drain(..drop_n);
			}
		}
	}

	pub fn pending_mouse_records(&self) -> usize {
		self.mouse_queue.len()
	}

	/// One set 1 scancode byte from the host. Doorbell bytes to send land in `ring`.
	pub fn push_scancode(&mut self, byte: u8) {
		if byte == 0xe0 || byte == 0xe1 {
			self.key_prefix = byte;
			return;
		}
		let flags = if byte & 0x80 != 0 { KEY_BREAK } else { 0 } | if self.key_prefix == 0xe0 { KEY_E0 } else { 0 } | if self.key_prefix == 0xe1 { KEY_E1 } else { 0 };
		let bytes = if self.key_prefix == 0xe0 { vec![0xe0, byte] } else { vec![byte] };
		self.key_prefix = 0;
		self.host_owns_keyboard = true;
		self.key_queue.push(KeyRecord { make: (byte & 0x7f) as u16, flags, bytes });
		if self.key_queue.len() > 256 {
			// Preserve the in-flight doorbell record at index 0 when key_doorbells > 0, and drop
			// oldest non-modifier records before touching modifier down/up edges.
			let start = if self.key_doorbells > 0 { 1 } else { 0 };
			let mut drop_n = self.key_queue.len() - 256;
			let mut idx = start;
			while drop_n > 0 && idx < self.key_queue.len() {
				let is_mod = matches!(self.key_queue[idx].make, 0x1d | 0x2a | 0x36 | 0x38);
				if !is_mod {
					self.key_queue.remove(idx);
					drop_n -= 1;
				} else {
					idx += 1;
				}
			}
			if drop_n > 0 && self.key_queue.len() > start {
				let avail = self.key_queue.len() - start;
				self.key_queue.drain(start..start + drop_n.min(avail));
			}
		}
		self.ring_if_idle();
	}

	pub fn pending_key_records(&self) -> usize {
		self.key_queue.len()
	}

	fn ring_if_idle(&mut self) {
		if self.key_doorbells > 0 || self.key_queue.is_empty() {
			return;
		}
		self.key_doorbells += 1;
		let b = self.key_queue[0].bytes.clone();
		self.ring.extend(b);
	}

	// -------------------------------------------------------------------------------------
	// discovery and trap lifetime
	// -------------------------------------------------------------------------------------

	/// Runs a one-shot win32k.sys locate right after snapshot restore on 32-bit protected/PAE guests.
	pub fn on_restore(&mut self, cpu: &Cpu, hw: &mut Hw) {
		if !self.enabled || self.module.is_some() || !cpu.sys.paging() || cpu.sys.long_mode() {
			return;
		}
		self.since_poll = POLL_PENDING;
		self.poll(cpu, hw, 0);
	}

	/// From the run loop after each slice: finds win32k and installs and revalidates the traps
	/// while an address space that maps session space is at hand.
	pub fn poll(&mut self, cpu: &Cpu, hw: &mut Hw, executed: u64) {
		if !self.enabled {
			return;
		}
		// On NT 6.x with Group::Gdi disabled and no other groups armed, skip periodic CR3 walks.
		if self.module.is_some() && self.traps.is_empty() && self.states.iter().all(|s| !s.enabled) {
			return;
		}
		self.since_poll += executed;
		let interval = if self.all_armed() { POLL_ARMED } else { POLL_PENDING };
		if self.since_poll < interval {
			return;
		}
		if !cpu.sys.paging() || cpu.sys.long_mode() {
			return;
		}
		let cur = cpu.sys.cr3;
		if cpu.sys.cpl == 3 && !self.session_cr3s.contains(&cur) {
			self.session_cr3s.insert(0, cur);
			self.session_cr3s.truncate(4);
		}
		let mut candidates = [0u64; 5];
		let mut clen = 1usize;
		candidates[0] = cur;
		for &c in &self.session_cr3s {
			if c != cur && clen < candidates.len() {
				candidates[clen] = c;
				clen += 1;
			}
		}
		for &cr3 in &candidates[..clen] {
			if self.poll_space(cpu, hw, paging_of(cpu, cr3)) {
				break;
			}
		}
		self.since_poll = 0;
	}

	fn all_armed(&self) -> bool {
		self.module.is_some() && self.states.iter().all(|s| !s.enabled || s.trap.is_some() || s.unresolvable)
	}

	fn poll_space(&mut self, cpu: &Cpu, hw: &mut Hw, paging: Paging) -> bool {
		if self.module.is_none() {
			let m = {
				let sp = Space { ram: &hw.ram[..], paging };
				self.locate(cpu, &sp)
			};
			let Some(m) = m else { return false };
			if m.is_nt6_or_later() {
				// XP-era Group::Gdi traps corrupt NT 6.x win32k.sys pool/objects during mode
				// changes (e.g. Win7 ChangeDisplaySettings -> STOP 0x19 BAD_POOL_HEADER).
				for (i, t) in TARGETS.iter().enumerate() {
					if t.group == Group::Gdi {
						self.states[i].enabled = false;
					}
				}
				self.log.push(format!(
					"win32k HRT: win32k.sys at 0x{:x} (NT {}.{}, subsys {}.{}), skipping Group::Gdi traps",
					m.base, m.os_major, m.os_minor, m.subsys_major, m.subsys_minor
				));
			} else {
				self.log.push(format!(
					"win32k HRT: win32k.sys at 0x{:x} (NT {}.{}, subsys {}.{})",
					m.base, m.os_major, m.os_minor, m.subsys_major, m.subsys_minor
				));
			}
			self.module = Some(m);
		}
		let m = self.module.unwrap();
		{
			let sp = Space { ram: &hw.ram[..], paging };
			if sp.u16(m.base) != Some(0x5a4d) {
				return false;
			}
		}
		self.polls += 1;
		self.revalidate(hw, paging);
		for i in 0..TARGETS.len() {
			let st = &self.states[i];
			if !st.enabled || st.trap.is_some() || st.unresolvable {
				continue;
			}
			if let Some(ti) = self.install_target(hw, paging, m, i) {
				self.states[i].trap = Some(ti);
				self.log.push(format!("win32k HRT: trapped {} at 0x{:x}", TARGETS[i].name, self.traps[ti].va));
			}
		}
		true
	}

	fn locate(&mut self, cpu: &Cpu, sp: &Space) -> Option<Module> {
		for base in WIN32K_BASES {
			let mut va = base;
			while va < base + WIN32K_SEARCH {
				if sp.u16(va) == Some(0x5a4d) {
					if let Some(pe) = parse_pe(sp, va) {
						if pe.name == "win32k.sys" {
							return Some(Module {
								base: va,
								os_major: pe.os_major,
								os_minor: pe.os_minor,
								subsys_major: pe.subsys_major,
								subsys_minor: pe.subsys_minor,
							});
						}
					}
				}
				va += WIN32K_STEP;
			}
		}
		// Vista and later: the loaded module list, walked once in a while and remembered
		if self.listed_base.is_none() {
			self.locate_attempts += 1;
			if self.locate_attempts % 8 != 1 {
				return None;
			}
			self.listed_base = Self::from_module_list(cpu, sp);
		}
		let base = self.listed_base?;
		let pe = parse_pe(sp, base)?;
		Some(Module {
			base,
			os_major: pe.os_major,
			os_minor: pe.os_minor,
			subsys_major: pe.subsys_major,
			subsys_minor: pe.subsys_minor,
		})
	}

	/// win32k.sys's base from PsLoadedModuleList (KLDR_DATA_TABLE_ENTRY: DllBase 0x18,
	/// BaseDllName 0x2c). The list head comes from the KPCR (GDT descriptor 0x30; KdVersionBlock at
	/// 0x34, its PsLoadedModuleList at 0x18) or from ntoskrnl's export, ntoskrnl found through the
	/// page fault handler; the IDT route fails on kernels whose handlers sit in a KVA shadow mapping.
	fn from_module_list(cpu: &Cpu, sp: &Space) -> Option<u32> {
		if let Some(d) = sp.read(cpu.sys.gdtr.base as u32 + 0x30, 8) {
			if d[5] & 0x80 != 0 {
				let kpcr = (d[2] as u32) | (d[3] as u32) << 8 | (d[4] as u32) << 16 | (d[7] as u32) << 24;
				if let Some(list) = sp.u32(kpcr + 0x34).filter(|&k| k != 0).and_then(|kdv| sp.u32(kdv + 0x18)).filter(|&l| l != 0) {
					if let Some(base) = Self::walk_module_list(sp, list) {
						return Some(base);
					}
				}
			}
		}
		let idt = cpu.sys.idtr.base as u32;
		let g = sp.read(idt + 0x0e * 8, 8)?;
		let handler = rd16(&g, 0) | (rd16(&g, 6) << 16);
		let mut page = handler & !0xfff;
		let mut nt = None;
		for _ in 0..0x2000 {
			if sp.u16(page) == Some(0x5a4d) {
				if let Some(pe) = parse_pe(sp, page) {
					if page.checked_add(pe.size).is_some_and(|end| handler < end) {
						nt = Some((page, pe));
						break;
					}
				}
			}
			page = page.wrapping_sub(0x1000);
		}
		let (base, pe) = nt?;
		let list = base.checked_add(pe.exports.iter().find(|(n, _)| n == "PsLoadedModuleList")?.1)?;
		Self::walk_module_list(sp, list)
	}

	fn walk_module_list(sp: &Space, list: u32) -> Option<u32> {
		let mut e = sp.u32(list)?;
		for _ in 0..512 {
			if e == 0 || e == list {
				break;
			}
			let dll = sp.u32(e.checked_add(0x18)?)?;
			let len = sp.u16(e.checked_add(0x2c)?)? as usize;
			let buf = sp.u32(e.checked_add(0x30)?)?;
			if len > 0 && len & 1 == 0 {
				if let Some(raw) = sp.read(buf, len.min(64)) {
					let name: String = raw.chunks_exact(2).map(|c| (c[0] as char).to_ascii_lowercase()).collect();
					if name == "win32k.sys" {
						return Some(dll);
					}
				}
			}
			e = sp.u32(e)?;
		}
		None
	}

	fn install_target(&mut self, hw: &mut Hw, paging: Paging, m: Module, i: usize) -> Option<usize> {
		let t = &TARGETS[i];
		let (pe, va) = {
			let sp = Space { ram: &hw.ram[..], paging };
			let pe = parse_pe(&sp, m.base)?;
			let va = if t.export {
				let Some((_, rva)) = pe.exports.iter().find(|(n, _)| n == t.name) else {
					if !pe.exports.is_empty() {
						// Export directory is present and parsed, so an absent export (e.g. NT 4.0
						// lacking EngAlphaBlend / EngSetPointerShape / EngMovePointer) will never appear.
						self.states[i].unresolvable = true;
					}
					return None;
				};
				let rva = *rva;
				let sec = pe.sections.iter().find(|s| rva >= s.0 && rva < s.0 + s.1.max(1))?;
				if sec.2 & IMAGE_SCN_MEM_EXECUTE == 0 || sec.2 & IMAGE_SCN_MEM_DISCARDABLE != 0 {
					self.states[i].unresolvable = true;
					return None;
				}
				m.base.checked_add(rva)?
			} else {
				// Signatures starting with XP SP2's hotpatch prologue (8b ff 55 8b ec) never exist in
				// NT 4.0 or Windows 2000 ((os_major, os_minor) < (5, 1)), so skip scanning the
				// multi-MB .text section every 2M instructions.
				if (m.os_major, m.os_minor) < (5, 1) && t.sig.starts_with("8bff558bec") {
					self.states[i].unresolvable = true;
					return None;
				}
				match self.scan(&sp, m.base, &pe, t.sig) {
					Ok(v) => v,
					Err(fatal) => {
						if fatal {
							self.states[i].unresolvable = true;
						}
						return None;
					}
				}
			};
			(pe, va)
		};
		let _ = pe;
		let entry = {
			let sp = Space { ram: &hw.ram[..], paging };
			sp.read(va, 160)?
		};
		// XP SP2 and later start with the hot patch mov edi,edi; NT 4.0 and 2000 with push ebp;
		// NT 4.0 EngCopyBits starts with push ebp; mov ecx, 0; mov ebp, esp.
		if !(entry.starts_with(&[0x8b, 0xff, 0x55, 0x8b, 0xec])
			|| entry.starts_with(&[0x55, 0x8b, 0xec])
			|| entry.starts_with(&[0x55, 0xb9, 0x00, 0x00, 0x00, 0x00, 0x8b, 0xec]))
		{
			if t.export {
				// Export entry bytes are resident; an unsupported prologue will not change at runtime.
				self.states[i].unresolvable = true;
			}
			return None;
		}
		let data = match t.kind {
			Kind::MouseInput => {
				let mut iosb = None;
				let mut data = None;
				for k in 0..entry.len() - 5 {
					if iosb.is_none() && entry[k] == 0x39 && entry[k + 1] == 0x5f && entry[k + 3] == 0x0f && entry[k + 4] == 0x8c {
						iosb = Some(entry[k + 2] as u32);
					}
					if data.is_none() && entry[k] == 0x8d && entry[k + 1] == 0x77 {
						data = Some(entry[k + 2] as u32);
					}
				}
				let (iosb, data) = (iosb?, data?);
				if data <= iosb {
					return None;
				}
				[iosb, data]
			}
			Kind::KeyboardInput => {
				let at = find_bytes(&entry, &[0x03, 0xf8, 0x3b, 0xc7])?;
				if at < 6 || entry[at - 6] != 0x8b || entry[at - 5] != 0x7e || entry[at - 3] != 0x8d || entry[at - 2] != 0x46 {
					return None;
				}
				let iosb = (entry[at - 4] as u32).checked_sub(4)?;
				let data = entry[at - 1] as u32;
				if data <= iosb {
					return None;
				}
				[iosb, data]
			}
			Kind::AlignCopy => {
				find_bytes(&entry, &[0x0f, 0x6f, 0x06, 0x0f, 0x7f, 0x07])?;
				[0, 0]
			}
			_ => [0, 0],
		};
		self.install(hw, paging, va, i, false, data, &entry[..3])
	}

	/// Ok(va) for exactly one hit; Err(true) when the answer cannot change (several hits, or none
	/// with every page present), Err(false) when a missing page may hold it.
	fn scan(&self, sp: &Space, base: u32, pe: &Pe, sig: &str) -> Result<u32, bool> {
		let pat = parse_sig(sig);
		let Some(Some(first)) = pat.first().copied() else { return Err(true) };
		let mut hits = Vec::new();
		let mut missing = false;
		for &(rva, size, ch) in &pe.sections {
			if ch & IMAGE_SCN_MEM_EXECUTE == 0 || ch & IMAGE_SCN_MEM_DISCARDABLE != 0 {
				continue;
			}
			let size = size as usize;
			if size == 0 || size > MAX_SCAN_SECTION {
				continue;
			}
			let Some(sec_base) = base.checked_add(rva) else {
				continue;
			};
			let mut buf = vec![0u8; size + pat.len()];
			let mut o = 0;
			while o < size {
				let Some(va) = sec_base.checked_add(o as u32) else {
					break;
				};
				let n = (size - o).min(0x1000 - (va & 0xfff) as usize);
				match sp.read(va, n) {
					Some(b) => buf[o..o + n].copy_from_slice(&b),
					None => missing = true,
				}
				o += n;
			}
			let mut p = 0;
			while p + pat.len() <= size {
				if buf[p] == first && pat.iter().enumerate().all(|(k, v)| v.is_none_or(|b| buf[p + k] == b)) {
					if let Some(hit) = sec_base.checked_add(p as u32) {
						hits.push(hit);
						if hits.len() > 1 {
							return Err(true);
						}
					}
				}
				p += 1;
			}
		}
		match hits.len() {
			1 => Ok(hits[0]),
			_ => Err(!missing),
		}
	}

	fn install(&mut self, hw: &mut Hw, paging: Paging, va: u32, target: usize, ret_of: bool, data: [u32; 2], original: &[u8]) -> Option<usize> {
		if original.len() < 3 || (original[0] == 0xfe && original[1] == 0x38) {
			return None;
		}
		if !ret_of
			&& !matches!(
				&original[..3],
				[0x8b, 0xff, 0x55] | [0x55, 0x8b, 0xec] | [0x55, 0xb9, 0x00]
			)
		{
			return None;
		}
		let mut phys = [0u64; 3];
		for (k, p) in phys.iter_mut().enumerate() {
			let cur = va.checked_add(k as u32)?;
			*p = translate(&hw.ram[..], paging, cur)? as u64;
		}
		if self.by_phys.contains_key(&phys[0]) {
			return None;
		}
		let ti = self.traps.len();
		self.traps.push(Trap { target, ret_of, va, phys, original: [original[0], original[1], original[2]], active: false, calls: 0, declines: 0, data });
		self.arm(hw, ti);
		Some(ti)
	}

	fn write_bytes(hw: &mut Hw, phys: &[u64; 3], bytes: &[u8; 3]) {
		for k in 0..3 {
			hw.write(phys[k], &bytes[k..k + 1]);
		}
	}

	fn bytes_are(hw: &Hw, phys: &[u64; 3], bytes: &[u8; 3]) -> bool {
		let ram_len = hw.ram.len() as u64;
		(0..3).all(|k| phys[k] < ram_len && hw.ram[phys[k] as usize] == bytes[k])
	}

	fn arm(&mut self, hw: &mut Hw, ti: usize) {
		let t = &mut self.traps[ti];
		Self::write_bytes(hw, &t.phys, &TRAP);
		t.active = true;
		self.by_phys.insert(t.phys[0], ti);
	}

	fn disarm(&mut self, hw: &mut Hw, ti: usize) {
		let t = &mut self.traps[ti];
		if t.active && Self::bytes_are(hw, &t.phys, &TRAP) {
			Self::write_bytes(hw, &t.phys, &t.original);
		}
		if t.active {
			self.by_phys.remove(&t.phys[0]);
		}
		t.active = false;
	}

	/// Returns true when at least one win32k trap is armed in guest RAM.
	pub fn has_active_traps(&self) -> bool {
		self.traps.iter().any(|t| t.active)
	}

	/// Restores original bytes for every armed win32k trap inside `mem` without mutating live
	/// state (used when writing VDS1 snapshots so restored images never contain `#UD` traps).
	pub fn unpatch_all_into(&self, mem: &mut dyn crate::hle64::GuestPhysMem64) {
		for t in &self.traps {
			if !t.active {
				continue;
			}
			let mut cur = [0u8; 3];
			let ok = (0..3).all(|k| mem.read_phys_bytes(t.phys[k], &mut cur[k..k + 1]));
			if ok && cur == TRAP {
				for k in 0..3 {
					let _ = mem.write_phys_bytes(t.phys[k], &t.original[k..k + 1]);
				}
			}
		}
	}

	/// A code page that was discarded and read back from the image loses its trap; it is armed
	/// again once the original bytes are back.
	fn revalidate(&mut self, hw: &mut Hw, paging: Paging) {
		for ti in 0..self.traps.len() {
			if self.is_dead(ti) {
				continue;
			}
			let va = self.traps[ti].va;
			let mut phys = [0u64; 3];
			let mut ok = true;
			for (k, p) in phys.iter_mut().enumerate() {
				match va.checked_add(k as u32).and_then(|a| translate(&hw.ram[..], paging, a)) {
					Some(pa) => *p = pa as u64,
					None => ok = false,
				}
			}
			if !ok {
				// Drop stale physical mapping if the page is no longer present and trap bytes are gone.
				let t = &mut self.traps[ti];
				if t.active && !Self::bytes_are(hw, &t.phys, &TRAP) {
					self.by_phys.remove(&t.phys[0]);
					t.active = false;
				}
				continue;
			}
			let t = &self.traps[ti];
			if t.active && phys[0] == t.phys[0] && Self::bytes_are(hw, &t.phys, &TRAP) {
				continue;
			}
			if t.active {
				self.by_phys.remove(&t.phys[0]);
			}
			let t = &mut self.traps[ti];
			t.active = false;
			t.phys = phys;
			if Self::bytes_are(hw, &phys, &t.original) && !self.by_phys.contains_key(&phys[0]) {
				self.arm(hw, ti);
			}
		}
	}

	/// a trap whose target was turned off (kept in the list so indices stay valid)
	fn is_dead(&self, ti: usize) -> bool {
		let t = &self.traps[ti];
		if t.ret_of {
			return !self.states[t.target].enabled;
		}
		self.states[t.target].trap != Some(ti)
	}

	// -------------------------------------------------------------------------------------
	// dispatch
	// -------------------------------------------------------------------------------------

	/// The `FE 38 C0` trap; false raises #UD (a stale or foreign trap byte sequence).
	pub fn callback(&mut self, cpu: &mut Cpu, hw: &mut Hw) -> bool {
		if cpu.mode != Mode::Bits32 || !cpu.seg[CS].big || !cpu.seg[SS].big {
			return false;
		}
		let entry = (cpu.rip as u32).wrapping_sub(3);
		let lin_entry = (cpu.seg[CS].base as u32).wrapping_add(entry);
		let cr2 = cpu.sys.cr2;
		let pa = cpu.sys.translate(hw, lin_entry as u64, Access::Fetch, cpu.sys.cpl);
		cpu.sys.cr2 = cr2;
		let Ok(pa) = pa else { return false };
		let Some(&ti) = self.by_phys.get(&pa) else { return false };
		if !self.traps[ti].active || cpu.sys.cpl != 0 || self.is_dead(ti) {
			return false;
		}
		if !Self::bytes_are(hw, &self.traps[ti].phys, &TRAP) {
			let old_pa = self.traps[ti].phys[0];
			self.by_phys.remove(&old_pa);
			self.traps[ti].active = false;
			return false;
		}
		self.traps[ti].calls += 1;
		let mut ctx = Ctx { cpu, hw };
		if self.traps[ti].ret_of {
			return self.diff_return(&mut ctx, ti);
		}
		let target = self.traps[ti].target;
		let out = match TARGETS[target].kind {
			Kind::SetPointerShape => self.set_pointer_shape(&mut ctx),
			Kind::MovePointer => self.move_pointer(&mut ctx),
			Kind::MouseInput => self.process_mouse_input(&mut ctx, ti),
			Kind::KeyboardInput => self.process_keyboard_input(&mut ctx, ti),
			Kind::AlignCopy => self.align_copy(&mut ctx, ti),
			Kind::CopyS32D32 => self.copy_s32d32(&mut ctx, ti),
			Kind::OpaqS1D32 => self.expand_s1d32(&mut ctx, ti, false),
			Kind::TranS1D32 => self.expand_s1d32(&mut ctx, ti, true),
			Kind::EngCopyBits => self.eng_copy_bits(&mut ctx, ti),
			Kind::EngBitBlt => self.eng_bit_blt(&mut ctx, ti),
			Kind::EngAlphaBlend => self.eng_alpha_blend(&mut ctx, ti),
			Kind::EngTransparentBlt => self.eng_transparent_blt(&mut ctx, ti),
			Kind::EngStretchBlt => self.eng_stretch_blt(&mut ctx, ti),
			Kind::EngGradientFill => self.eng_gradient_fill(&mut ctx, ti),
			Kind::StretchTileS32D32 => self.stretch_tile_s32d32(&mut ctx, ti),
			Kind::DdaScaleS32D32 => self.dda_scale_s32d32(&mut ctx, ti),
		};
		match out {
			Some(Outcome::Return) => true,
			_ => {
				self.traps[ti].declines += 1;
				self.decline(&mut ctx, ti, entry)
			}
		}
	}

	/// Runs the three prologue bytes the trap overwrote and continues in the guest's code.
	fn decline(&mut self, ctx: &mut Ctx, ti: usize, entry: u32) -> bool {
		let o = self.traps[ti].original;
		let push_ebp = |ctx: &mut Ctx| -> Option<()> {
			let new_esp = (ctx.cpu.gpr[4] as u32).checked_sub(4)?;
			let lin_esp = (ctx.cpu.seg[SS].base as u32).wrapping_add(new_esp);
			ctx.write(lin_esp, &(ctx.cpu.gpr[5] as u32).to_le_bytes())?;
			ctx.cpu.gpr[4] = new_esp as u64;
			Some(())
		};
		if o == [0x8b, 0xff, 0x55] {
			if push_ebp(ctx).is_none() {
				return false;
			}
			ctx.cpu.rip = entry.wrapping_add(3) as u64;
		} else if o == [0x55, 0x8b, 0xec] {
			if push_ebp(ctx).is_none() {
				return false;
			}
			ctx.cpu.gpr[5] = ctx.cpu.gpr[4] & 0xffff_ffff;
			ctx.cpu.rip = entry.wrapping_add(3) as u64;
		} else if o == [0x55, 0xb9, 0x00] {
			// NT 4.0 EngCopyBits prologue: push ebp (1); mov ecx, 0 (5); mov ebp, esp (2).
			if push_ebp(ctx).is_none() {
				return false;
			}
			ctx.cpu.gpr[1] = 0;
			ctx.cpu.rip = entry.wrapping_add(6) as u64;
		} else {
			return false;
		}
		true
	}

	// -------------------------------------------------------------------------------------
	// cursor
	// -------------------------------------------------------------------------------------

	fn set_cursor(&mut self, visible: bool, x: i32, y: i32, shape: Option<Option<CursorShape>>) {
		let changed = self.cursor.visible != visible || shape.is_some();
		if let Some(mut s) = shape.clone().flatten() {
			s.empty = !s.rgba.chunks(4).any(|p| p[3] != 0);
			self.cursor.shape = Some(s);
		} else if let Some(None) = shape {
			self.cursor.shape = None;
		}
		self.cursor.visible = visible;
		self.cursor.x = x;
		self.cursor.y = y;
		if changed {
			self.cursor.serial = self.cursor.serial.wrapping_add(1);
		}
	}

	fn set_pointer_shape(&mut self, ctx: &mut Ctx) -> Option<Outcome> {
		let mut a = [0u32; 10];
		for (i, v) in a.iter_mut().enumerate() {
			*v = ctx.arg(i as u32)?;
		}
		let (pso, mask, color, pxlo) = (a[0], a[1], a[2], a[3]);
		let (x, y, fl) = (i32_of(a[6]), i32_of(a[7]), a[9]);
		if mask == 0 && color == 0 {
			let was = self.guest_sprite;
			self.guest_sprite = false;
			let (cx, cy) = (self.cursor.x, self.cursor.y);
			self.set_cursor(false, cx, cy, None);
			if was {
				return Some(Outcome::Decline);
			}
			ctx.ret(SPS_ACCEPT_NOEXCLUDE, 10)?;
			return Some(Outcome::Return);
		}
		let Some(shape) = self.read_pointer_shape(ctx, pso, mask, color, pxlo, i32_of(a[4]), i32_of(a[5]), fl) else {
			self.guest_sprite = true;
			self.set_cursor(false, x, y, Some(None));
			return Some(Outcome::Decline);
		};
		if self.guest_sprite {
			// let the guest tear its sprite down (mask and color NULL), keep the shape here
			let mask_va = ctx.stack_va(8)?;
			ctx.write(mask_va, &[0; 8])?;
			self.guest_sprite = false;
			self.set_cursor(x != -1, x, y, Some(Some(shape)));
			return Some(Outcome::Decline);
		}
		self.set_cursor(x != -1, x, y, Some(Some(shape)));
		ctx.ret(SPS_ACCEPT_NOEXCLUDE, 10)?;
		Some(Outcome::Return)
	}

	fn move_pointer(&mut self, ctx: &mut Ctx) -> Option<Outcome> {
		if self.guest_sprite {
			return Some(Outcome::Decline);
		}
		let x = i32_of(ctx.arg(1)?);
		let y = i32_of(ctx.arg(2)?);
		if x == -1 {
			let (cx, cy) = (self.cursor.x, self.cursor.y);
			self.set_cursor(false, cx, cy, None);
		} else {
			self.set_cursor(true, x, y, None);
		}
		ctx.ret(0, 4)?;
		Some(Outcome::Return)
	}

	/// SURFOBJ: sizlBitmap at 0x10, pvScan0 0x20, lDelta 0x24, iBitmapFormat 0x2c.
	fn read_surface(ctx: &mut Ctx, so: u32) -> Option<(u32, u32, u32, Vec<Vec<u8>>)> {
		let cx = ctx.u32(so + 0x10)?;
		let cy = ctx.u32(so + 0x14)?;
		let scan0 = ctx.u32(so + 0x20)?;
		let delta = i32_of(ctx.u32(so + 0x24)?);
		let fmt = ctx.u32(so + 0x2c)?;
		if cx == 0 || cy == 0 || cx > MAX_POINTER || cy > 2 * MAX_POINTER || scan0 == 0 {
			return None;
		}
		let bpp = match fmt {
			BMF_1BPP => 1,
			BMF_4BPP => 4,
			BMF_8BPP => 8,
			BMF_16BPP => 16,
			BMF_24BPP => 24,
			BMF_32BPP => 32,
			_ => return None,
		};
		let row = ((cx * bpp + 7) >> 3) as usize;
		if (delta.unsigned_abs() as usize) < row {
			return None;
		}
		let mut rows = Vec::new();
		for y in 0..cy {
			let addr = scan0 as i64 + y as i64 * delta as i64;
			if !(0..=u32::MAX as i64).contains(&addr) {
				return None;
			}
			rows.push(ctx.read(addr as u32, row)?);
		}
		Some((cx, cy, fmt, rows))
	}

	#[allow(clippy::too_many_arguments)]
	fn read_pointer_shape(&self, ctx: &mut Ctx, pso: u32, mask: u32, color: u32, pxlo: u32, hot_x: i32, hot_y: i32, fl: u32) -> Option<CursorShape> {
		if pso == 0 {
			return None;
		}
		let dev = ctx.u32(pso + 0x2c)?;
		if mask == 0 {
			// the alpha surface: 32bpp BGRA, premultiplied
			if fl & SPS_ALPHA == 0 || color == 0 {
				return None;
			}
			let (cx, cy, fmt, rows) = Self::read_surface(ctx, color)?;
			if fmt != BMF_32BPP {
				return None;
			}
			let mut rgba = vec![0u8; (cx * cy * 4) as usize];
			for y in 0..cy as usize {
				for x in 0..cx as usize {
					let p = &rows[y][x * 4..x * 4 + 4];
					let a = p[3];
					if a == 0 {
						continue;
					}
					let d = (y * cx as usize + x) * 4;
					let k = 255.0 / a as f64;
					rgba[d] = (p[2] as f64 * k).round().min(255.0) as u8;
					rgba[d + 1] = (p[1] as f64 * k).round().min(255.0) as u8;
					rgba[d + 2] = (p[0] as f64 * k).round().min(255.0) as u8;
					rgba[d + 3] = a;
				}
			}
			return Some(CursorShape { width: cx, height: cy, hot_x, hot_y, rgba, invert: None, empty: false });
		}
		let (w, mh, mfmt, mrows) = Self::read_surface(ctx, mask)?;
		if mfmt != BMF_1BPP || mh & 1 != 0 {
			return None;
		}
		let h = mh / 2;
		let bit = |x: u32, y: u32| (mrows[y as usize][(x >> 3) as usize] >> (7 - (x & 7))) & 1;
		let mut rgba = vec![0u8; (w * h * 4) as usize];
		let mut invert: Option<Vec<u8>> = None;
		let mark = |i: usize, inv: &mut Option<Vec<u8>>| inv.get_or_insert_with(|| vec![0u8; (w * h) as usize])[i] = 1;
		if color == 0 {
			for y in 0..h {
				for x in 0..w {
					let (a, xo) = (bit(x, y), bit(x, y + h));
					let i = (y * w + x) as usize;
					if a == 1 && xo == 0 {
						continue;
					}
					rgba[i * 4 + 3] = 255;
					if a == 0 && xo == 1 {
						rgba[i * 4..i * 4 + 3].fill(255);
					} else if a == 1 {
						mark(i, &mut invert);
					}
				}
			}
			return Some(CursorShape { width: w, height: h, hot_x, hot_y, rgba, invert, empty: false });
		}
		// color plus AND mask: device colors through the XLATEOBJ, on a 32bpp device only
		if dev != BMF_32BPP {
			return None;
		}
		let (cw, ch, cfmt, crows) = Self::read_surface(ctx, color)?;
		if cw != w || ch != h {
			return None;
		}
		let mut fl_x = XO_TRIVIAL;
		let mut table: Option<Vec<u32>> = None;
		if pxlo != 0 {
			fl_x = ctx.u32(pxlo + 4)?;
			if fl_x & XO_TABLE != 0 {
				let n = ctx.u32(pxlo + 0x0c)?.min(256) as usize;
				let p = ctx.u32(pxlo + 0x10)?;
				if p == 0 || n == 0 {
					return None;
				}
				let raw = ctx.read(p, n * 4)?;
				table = Some((0..n).map(|k| rd32(&raw, k * 4)).collect());
			}
		}
		let indexed = matches!(cfmt, BMF_1BPP | BMF_4BPP | BMF_8BPP);
		if indexed && table.is_none() {
			return None;
		}
		if !indexed && (cfmt != BMF_32BPP || fl_x & XO_TRIVIAL == 0) {
			return None;
		}
		for y in 0..h as usize {
			let row = &crows[y];
			for x in 0..w as usize {
				let v = match cfmt {
					BMF_32BPP => rd32(row, x * 4) & 0xff_ffff,
					_ => {
						let idx = match cfmt {
							BMF_8BPP => row[x] as usize,
							BMF_4BPP => ((row[x >> 1] >> if x & 1 == 0 { 4 } else { 0 }) & 15) as usize,
							_ => ((row[x >> 3] >> (7 - (x & 7))) & 1) as usize,
						};
						let t = table.as_ref().unwrap();
						t[idx.min(t.len() - 1)] & 0xff_ffff
					}
				};
				let i = y * w as usize + x;
				let a = bit(x as u32, y as u32);
				if a == 1 && v == 0 {
					continue;
				}
				rgba[i * 4 + 3] = 255;
				if a == 1 {
					mark(i, &mut invert);
					continue;
				}
				rgba[i * 4] = (v >> 16) as u8;
				rgba[i * 4 + 1] = (v >> 8) as u8;
				rgba[i * 4 + 2] = v as u8;
			}
		}
		Some(CursorShape { width: w, height: h, hot_x, hot_y, rgba, invert, empty: false })
	}

	// -------------------------------------------------------------------------------------
	// input
	// -------------------------------------------------------------------------------------

	fn process_mouse_input(&mut self, ctx: &mut Ctx, ti: usize) -> Option<Outcome> {
		if !self.host_owns_mouse {
			return Some(Outcome::Decline);
		}
		let [iosb, data] = self.traps[ti].data;
		let info = ctx.arg(0)?;
		let iosb_va = info.checked_add(iosb)?;
		let iosb_info_va = iosb_va.checked_add(4)?;
		let data_va = info.checked_add(data)?;
		if info == 0 || i32_of(ctx.u32(iosb_va)?) < 0 {
			return Some(Outcome::Decline);
		}
		let synthetic = MouseRecord { x: self.mouse_x, y: self.mouse_y, flags: 0, data: 0 };
		let queued_count = self.mouse_queue.len();
		let records: &[MouseRecord] = if queued_count == 0 {
			std::slice::from_ref(&synthetic)
		} else {
			let take = queued_count.min(MAXIMUM_ITEMS_READ);
			&self.mouse_queue[..take]
		};
		let n = records.len();
		let buf_len = n * MOUSE_INPUT_DATA_SIZE;
		self.input_scratch.clear();
		self.input_scratch.resize(buf_len, 0);
		for (k, r) in records.iter().enumerate() {
			let o = k * MOUSE_INPUT_DATA_SIZE;
			self.input_scratch[o + 2..o + 4].copy_from_slice(&MOUSE_MOVE_ABSOLUTE.to_le_bytes());
			self.input_scratch[o + 4..o + 6].copy_from_slice(&r.flags.to_le_bytes());
			self.input_scratch[o + 6..o + 8].copy_from_slice(&r.data.to_le_bytes());
			self.input_scratch[o + 12..o + 16].copy_from_slice(&r.x.to_le_bytes());
			self.input_scratch[o + 16..o + 20].copy_from_slice(&r.y.to_le_bytes());
		}
		ctx.chunks(data_va, buf_len, true)?;
		ctx.chunks(iosb_info_va, 4, true)?;
		ctx.write(data_va, &self.input_scratch)?;
		ctx.write(iosb_info_va, &(buf_len as u32).to_le_bytes())?;
		if queued_count > 0 {
			self.mouse_queue.drain(..n);
		}
		Some(Outcome::Decline)
	}

	fn process_keyboard_input(&mut self, ctx: &mut Ctx, ti: usize) -> Option<Outcome> {
		if !self.host_owns_keyboard {
			return Some(Outcome::Decline);
		}
		let [iosb, data] = self.traps[ti].data;
		let info = ctx.arg(0)?;
		let iosb_va = info.checked_add(iosb)?;
		let iosb_info_va = iosb_va.checked_add(4)?;
		let data_va = info.checked_add(data)?;
		if info == 0 || i32_of(ctx.u32(iosb_va)?) < 0 {
			return Some(Outcome::Decline);
		}
		let guest_records = ctx.u32(iosb_info_va)? as usize / KEYBOARD_INPUT_DATA_SIZE;
		let n = self.key_queue.len().min(MAXIMUM_ITEMS_READ);
		let buf_len = n * KEYBOARD_INPUT_DATA_SIZE;
		self.input_scratch.clear();
		self.input_scratch.resize(buf_len, 0);
		for (k, r) in self.key_queue[..n].iter().enumerate() {
			let o = k * KEYBOARD_INPUT_DATA_SIZE;
			self.input_scratch[o + 2..o + 4].copy_from_slice(&r.make.to_le_bytes());
			self.input_scratch[o + 4..o + 6].copy_from_slice(&r.flags.to_le_bytes());
		}
		ctx.chunks(data_va, buf_len.max(1), true)?;
		ctx.chunks(iosb_info_va, 4, true)?;
		if n > 0 {
			ctx.write(data_va, &self.input_scratch)?;
		}
		ctx.write(iosb_info_va, &(buf_len as u32).to_le_bytes())?;
		self.key_queue.drain(..n);
		self.key_doorbells = self.key_doorbells.saturating_sub(guest_records.max(1));
		self.ring_if_idle();
		Some(Outcome::Decline)
	}

	// -------------------------------------------------------------------------------------
	// GDI
	// -------------------------------------------------------------------------------------

	fn align_copy(&mut self, ctx: &mut Ctx, ti: usize) -> Option<Outcome> {
		let dst = ctx.arg(0)?;
		let src = ctx.arg(1)?;
		let n = ctx.arg(2)? as usize;
		if n > 0x100_0000 {
			return Some(Outcome::Decline);
		}
		if self.diff {
			let expected = ctx.read(src, n)?;
			return self.begin_diff(ctx, ti, vec![(dst, n)], expected, format!("dst=0x{:x} src=0x{:x} n={}", dst, src, n));
		}
		if n > 0 && dst != src {
			ctx.chunks_into(dst, n, true, &mut self.scratch.dst_chunks)?;
			if n <= STACK_ROW_BYTES {
				let mut stack = [0u8; STACK_ROW_BYTES];
				ctx.read_into(src, &mut stack[..n], &mut self.scratch.chunks)?;
				ctx.write_pretranslated(&stack[..n], &self.scratch.dst_chunks)?;
			} else {
				self.scratch.row_buf.resize(n, 0);
				ctx.read_into(src, &mut self.scratch.row_buf[..n], &mut self.scratch.chunks)?;
				ctx.write_pretranslated(&self.scratch.row_buf[..n], &self.scratch.dst_chunks)?;
			}
		}
		ctx.ret(0, 3)?;
		Some(Outcome::Return)
	}

	/// BLTINFO: pjSrc 0x04, pjDst 0x08, xDir 0x0c, cx 0x10, cy 0x14, lDeltaSrc 0x1c, lDeltaDst
	/// 0x20, xSrcStart 0x24, xDstStart 0x2c.
	fn copy_s32d32(&mut self, ctx: &mut Ctx, ti: usize) -> Option<Outcome> {
		let psb = ctx.arg(0)?;
		let b = ctx.read_fixed::<0x30>(psb)?;
		let (pj_src, pj_dst) = (rd32(&b, 4), rd32(&b, 8));
		let (xdir, cx, cy) = (i32_of(rd32(&b, 0x0c)), i32_of(rd32(&b, 0x10)), i32_of(rd32(&b, 0x14)));
		let (dsrc, ddst) = (i32_of(rd32(&b, 0x1c)) as i64, i32_of(rd32(&b, 0x20)) as i64);
		let (xs, xd) = (i32_of(rd32(&b, 0x24)) as i64, i32_of(rd32(&b, 0x2c)) as i64);
		if cx <= 0 || cy <= 0 || cx > 0x10000 || cy > 0x10000 || (cx as u64) * (cy as u64) * 4 > MAX_BLIT_BYTES {
			return Some(Outcome::Decline);
		}
		let back = if xdir < 0 { cx as i64 - 1 } else { 0 };
		let src0 = pj_src as i64 + 4 * (xs - back);
		let dst0 = pj_dst as i64 + 4 * (xd - back);
		let n = cx as usize * 4;
		if self.diff {
			// replay the row moves over an overlay of the bytes already written
			let mut overlay: HashMap<u32, u8> = HashMap::new();
			let mut rows = Vec::new();
			for y in 0..cy as i64 {
				let (sv, dv) = (row_va(src0, dsrc, y, n)?, row_va(dst0, ddst, y, n)?);
				let mut got = ctx.read(sv, n)?;
				for (k, g) in got.iter_mut().enumerate() {
					if let Some(v) = overlay.get(&sv.wrapping_add(k as u32)) {
						*g = *v;
					}
				}
				for (k, g) in got.iter().enumerate() {
					overlay.insert(dv.wrapping_add(k as u32), *g);
				}
				rows.push((dv, n));
			}
			let mut expected = Vec::with_capacity(n * cy as usize);
			for &(dv, len) in &rows {
				for k in 0..len {
					expected.push(overlay[&dv.wrapping_add(k as u32)]);
				}
			}
			return self.begin_diff(ctx, ti, rows, expected, format!("cx={} cy={} xDir={}", cx, cy, xdir));
		}
		// every page first: a fault after some rows moved would replay overlapping rows wrongly
		self.scratch.flat_src_chunks.clear();
		self.scratch.src_row_ranges.clear();
		self.scratch.flat_dst_chunks.clear();
		self.scratch.dst_row_ranges.clear();
		self.scratch.src_row_ranges.reserve(cy as usize);
		self.scratch.dst_row_ranges.reserve(cy as usize);
		for y in 0..cy as i64 {
			let sr = ctx.append_chunks_into(row_va(src0, dsrc, y, n)?, n, false, &mut self.scratch.flat_src_chunks)?;
			let dr = ctx.append_chunks_into(row_va(dst0, ddst, y, n)?, n, true, &mut self.scratch.flat_dst_chunks)?;
			self.scratch.src_row_ranges.push(sr);
			self.scratch.dst_row_ranges.push(dr);
		}
		if n <= STACK_ROW_BYTES {
			let mut stack = [0u8; STACK_ROW_BYTES];
			for y in 0..cy as usize {
				let (ss, se) = self.scratch.src_row_ranges[y];
				let (ds, de) = self.scratch.dst_row_ranges[y];
				ctx.read_pretranslated(&mut stack[..n], &self.scratch.flat_src_chunks[ss..se])?;
				ctx.write_pretranslated(&stack[..n], &self.scratch.flat_dst_chunks[ds..de])?;
			}
		} else {
			self.scratch.row_buf.resize(n, 0);
			for y in 0..cy as usize {
				let (ss, se) = self.scratch.src_row_ranges[y];
				let (ds, de) = self.scratch.dst_row_ranges[y];
				ctx.read_pretranslated(&mut self.scratch.row_buf[..n], &self.scratch.flat_src_chunks[ss..se])?;
				ctx.write_pretranslated(&self.scratch.row_buf[..n], &self.scratch.flat_dst_chunks[ds..de])?;
			}
		}
		ctx.ret(0, 1)?;
		Some(Outcome::Return)
	}

	/// Internal XP SP3 32bpp tiled/pattern row copy (0xbf816e47, EBX = descriptor*, 0 stack args).
	/// Accelerates only the hot interior bTileWrap != 0 path with no top/bottom edge work; declines
	/// DDA scaling, edge rows, negative wrap offsets, overlapping buffers, and unmapped pages.
	fn stretch_tile_s32d32(&mut self, ctx: &mut Ctx, ti: usize) -> Option<Outcome> {
		let psb = ctx.cpu.gpr[3] as u32;
		if psb == 0 {
			return Some(Outcome::Decline);
		}
		let b = ctx.read_fixed::<0xA0>(psb)?;
		let y_dst_start = i32_of(rd32(&b, 0x00));
		let y_end_guard = i32_of(rd32(&b, 0x04));
		let pj_dst = rd32(&b, 0x08);
		let y_limit = i32_of(rd32(&b, 0x10));
		let pj_src = rd32(&b, 0x18);
		let x_src_base = i32_of(rd32(&b, 0x28));
		let src_width_px = i32_of(rd32(&b, 0x40));
		let x_dst_start = i32_of(rd32(&b, 0x48));
		let x_dst_end = i32_of(rd32(&b, 0x4C));
		let has_interior = rd32(&b, 0x50);
		let y_dst_row = i32_of(rd32(&b, 0x94));
		let y_step = i32_of(rd32(&b, 0x98));
		let b_tile_wrap = rd32(&b, 0x9C);
		if y_dst_start < y_dst_row || has_interior == 0 || b_tile_wrap == 0 || x_dst_start >= x_dst_end {
			return Some(Outcome::Decline);
		}
		let y_rem = y_limit.checked_sub(y_step)?;
		if y_end_guard > y_rem {
			return Some(Outcome::Decline);
		}
		let count = x_dst_end.checked_sub(x_dst_start)?;
		if src_width_px <= 0 || src_width_px > 0x10000 || count <= 0 || count > 0x10000 {
			return Some(Outcome::Decline);
		}
		let src_bytes = (src_width_px as usize) * 4;
		let dst_bytes = (count as usize) * 4;
		if (dst_bytes as u64) > MAX_BLIT_BYTES {
			return Some(Outcome::Decline);
		}
		let diff = x_dst_start.checked_sub(x_src_base)?;
		let rel = diff % src_width_px;
		if rel < 0 {
			return Some(Outcome::Decline);
		}
		// Matches 0xbf816ea5 and 0xbf816f21: esi = pjSrc + x_src_base*4, edi = pjDst + (y_dst_row + diff)*4.
		let src_base = (pj_src as i64).checked_add((x_src_base as i64).checked_mul(4)?)?;
		let dst_base = (pj_dst as i64)
			.checked_add((y_dst_row as i64).checked_mul(4)?)?
			.checked_add((diff as i64).checked_mul(4)?)?;
		let src_va = row_va(src_base, 0, 0, src_bytes)?;
		let dst_va = row_va(dst_base, 0, 0, dst_bytes)?;
		let src_end = (src_va as u64) + (src_bytes as u64);
		let dst_end = (dst_va as u64) + (dst_bytes as u64);
		if (dst_va as u64) < src_end && (src_va as u64) < dst_end {
			return Some(Outcome::Decline);
		}
		// Translate both source and destination pages completely before writing any byte.
		self.scratch.chunks.clear();
		self.scratch.dst_chunks.clear();
		ctx.append_chunks_into(src_va, src_bytes, false, &mut self.scratch.chunks)?;
		ctx.append_chunks_into(dst_va, dst_bytes, true, &mut self.scratch.dst_chunks)?;
		self.scratch.src_buf.resize(src_bytes, 0);
		ctx.read_pretranslated(&mut self.scratch.src_buf[..src_bytes], &self.scratch.chunks)?;
		self.scratch.dst_buf.resize(dst_bytes, 0);
		fill_wrapped_s32_row(&self.scratch.src_buf[..src_bytes], &mut self.scratch.dst_buf[..dst_bytes], rel as usize);
		if self.diff {
			return self.begin_diff(
				ctx,
				ti,
				vec![(dst_va, dst_bytes)],
				self.scratch.dst_buf[..dst_bytes].to_vec(),
				format!("w={} count={} rel={}", src_width_px, count, rel),
			);
		}
		ctx.write_pretranslated(&self.scratch.dst_buf[..dst_bytes], &self.scratch.dst_chunks)?;
		ctx.ret(0, 0)?;
		Some(Outcome::Return)
	}

	/// Internal XP SP3 32bpp 0.32 fixed-point DDA horizontal scaler (0xbf8171f4).
	/// ABI: EAX = DDA_STATE*, EDX = pjDst, [esp+4] = pjSrc, ret 4 (args: 1).
	fn dda_scale_s32d32(&mut self, ctx: &mut Ctx, ti: usize) -> Option<Outcome> {
		let dda_va = ctx.cpu.gpr[0] as u32;
		let pj_dst = ctx.cpu.gpr[2] as u32;
		let pj_src = ctx.arg(0)?;
		if dda_va == 0 {
			return Some(Outcome::Decline);
		}
		let d = ctx.read_fixed::<0x20>(dda_va)?;
		let x_src_start = i32_of(rd32(&d, 0x00));
		let frac = rd32(&d, 0x04);
		let d_frac = rd32(&d, 0x08);
		let d_int = i32_of(rd32(&d, 0x0C));
		let x_dst_start = i32_of(rd32(&d, 0x18));
		let x_dst_end = i32_of(rd32(&d, 0x1C));
		if x_dst_start == x_dst_end {
			ctx.ret(0, 1)?;
			return Some(Outcome::Return);
		}
		if x_dst_start > x_dst_end {
			return Some(Outcome::Decline);
		}
		let count = x_dst_end.checked_sub(x_dst_start)?;
		if count <= 0 || count > 0x10000 {
			return Some(Outcome::Decline);
		}
		let dst_bytes = (count as usize) * 4;
		if (dst_bytes as u64) > MAX_BLIT_BYTES {
			return Some(Outcome::Decline);
		}
		// Because carry is always 0 or 1, step = d_int + carry is monotonic for every i32 d_int
		// (non-decreasing when d_int >= 0, non-increasing when d_int <= -1).
		let steps = (count - 1) as u128;
		let total_carries = ((frac as u128) + steps * (d_frac as u128)) >> 32;
		let last_idx = (x_src_start as i128) + (steps as i128) * (d_int as i128) + (total_carries as i128);
		let min_idx = (x_src_start as i128).min(last_idx);
		let max_idx = (x_src_start as i128).max(last_idx);
		let span_px = max_idx - min_idx + 1;
		if span_px <= 0 || span_px > 0x10000 {
			return Some(Outcome::Decline);
		}
		let src_bytes = (span_px as usize) * 4;
		if (src_bytes as u64) > MAX_BLIT_BYTES {
			return Some(Outcome::Decline);
		}
		let min_idx_i64 = i64::try_from(min_idx).ok()?;
		let src_base = (pj_src as i64).checked_add(min_idx_i64.checked_mul(4)?)?;
		let dst_base = (pj_dst as i64).checked_add((x_dst_start as i64).checked_mul(4)?)?;
		let src_va = row_va(src_base, 0, 0, src_bytes)?;
		let dst_va = row_va(dst_base, 0, 0, dst_bytes)?;
		let src_end = (src_va as u64) + (src_bytes as u64);
		let dst_end = (dst_va as u64) + (dst_bytes as u64);
		if (dst_va as u64) < src_end && (src_va as u64) < dst_end {
			return Some(Outcome::Decline);
		}
		self.scratch.chunks.clear();
		self.scratch.dst_chunks.clear();
		ctx.append_chunks_into(src_va, src_bytes, false, &mut self.scratch.chunks)?;
		ctx.append_chunks_into(dst_va, dst_bytes, true, &mut self.scratch.dst_chunks)?;
		self.scratch.src_buf.resize(src_bytes, 0);
		ctx.read_pretranslated(&mut self.scratch.src_buf[..src_bytes], &self.scratch.chunks)?;
		self.scratch.dst_buf.resize(dst_bytes, 0);
		let rel_start = (x_src_start as i64) - min_idx_i64;
		scale_dda_s32_row(
			&self.scratch.src_buf[..src_bytes],
			&mut self.scratch.dst_buf[..dst_bytes],
			rel_start,
			frac,
			d_frac,
			d_int,
		)?;
		if self.diff {
			return self.begin_diff(
				ctx,
				ti,
				vec![(dst_va, dst_bytes)],
				self.scratch.dst_buf[..dst_bytes].to_vec(),
				format!("count={} d_int={} d_frac={:#x}", count, d_int, d_frac),
			);
		}
		ctx.write_pretranslated(&self.scratch.dst_buf[..dst_bytes], &self.scratch.dst_chunks)?;
		ctx.ret(0, 1)?;
		Some(Outcome::Return)
	}

	/// vSrcOpaqCopyS1D32 / vSrcTranCopyS1D32(pjSrcIn, SrcLeft, DeltaSrcIn, pjDstIn, DstLeft,
	/// DstRight, DeltaDstIn, cy, uF, uB, pSurf): set bits uF, clear bits uB (opaque) or kept.
	fn expand_s1d32(&mut self, ctx: &mut Ctx, ti: usize, transparent: bool) -> Option<Outcome> {
		let mut a = [0u32; 10];
		for (i, v) in a.iter_mut().enumerate() {
			*v = ctx.arg(i as u32)?;
		}
		let (pj_src, src_left, dsrc, pj_dst) = (a[0], i32_of(a[1]), i32_of(a[2]) as i64, a[3]);
		let (dst_left, dst_right, ddst, cy) = (i32_of(a[4]), i32_of(a[5]), i32_of(a[6]) as i64, i32_of(a[7]));
		let (uf, ub) = (a[8].to_le_bytes(), a[9].to_le_bytes());
		let cx = dst_right.checked_sub(dst_left)?;
		// the guest loops never end for an empty rectangle, so it never passes one
		if cx <= 0 || cy <= 0 || cx > 0x10000 || cy > 0x10000 || src_left < 0 || (cx as u64) * (cy as u64) * 4 > MAX_BLIT_BYTES {
			return Some(Outcome::Decline);
		}
		let ix = (src_left & 7) as usize;
		let sbytes = (cx as usize + ix + 7) >> 3;
		let n = cx as usize * 4;
		let cy_u = cy as usize;
		let src_total = sbytes.checked_mul(cy_u)?;
		let dst_total = n.checked_mul(cy_u)?;
		let src0 = pj_src as i64 + (src_left >> 3) as i64;
		let dst0 = pj_dst as i64 + dst_left as i64 * 4;

		self.scratch.src_buf.resize(src_total, 0);
		self.scratch.dst_buf.resize(dst_total, 0);
		self.scratch.rows_meta.clear();
		self.scratch.rows_meta.reserve(cy_u);

		// Validate and read every source row and (if transparent) destination row into flat scratch buffers.
		for y in 0..cy_u {
			let sv = row_va(src0, dsrc, y as i64, sbytes)?;
			ctx.read_into(sv, &mut self.scratch.src_buf[y * sbytes..(y + 1) * sbytes], &mut self.scratch.chunks)?;
			let dv = row_va(dst0, ddst, y as i64, n)?;
			if transparent {
				ctx.read_into(dv, &mut self.scratch.dst_buf[y * n..(y + 1) * n], &mut self.scratch.chunks)?;
			}
			self.scratch.rows_meta.push((dv, n));
		}

		expand_s1d32_block(
			&mut self.scratch.dst_buf[..dst_total],
			&self.scratch.src_buf[..src_total],
			n,
			sbytes,
			cy_u,
			ix,
			uf,
			ub,
			transparent,
		);

		if self.diff {
			let rows = self.scratch.rows_meta.clone();
			let expected = self.scratch.dst_buf[..dst_total].to_vec();
			return self.begin_diff(ctx, ti, rows, expected, format!("cx={} cy={} srcLeft={}", cx, cy, src_left));
		}
		self.scratch.flat_dst_chunks.clear();
		self.scratch.dst_row_ranges.clear();
		self.scratch.dst_row_ranges.reserve(self.scratch.rows_meta.len());
		for &(va, len) in &self.scratch.rows_meta {
			let range = ctx.append_chunks_into(va, len, true, &mut self.scratch.flat_dst_chunks)?;
			self.scratch.dst_row_ranges.push(range);
		}
		for (y, (&(_, len), &(start, end))) in self.scratch.rows_meta.iter().zip(&self.scratch.dst_row_ranges).enumerate() {
			ctx.write_pretranslated(&self.scratch.dst_buf[y * len..(y + 1) * len], &self.scratch.flat_dst_chunks[start..end])?;
		}
		ctx.ret(0, 11)?;
		Some(Outcome::Return)
	}

	/// Shared validated bitmap copy for `EngCopyBits`, `EngBitBlt(SRCCOPY)`, and 1:1 `EngStretchBlt`.
	/// Starts a new GPU command frame, clearing overflow state and queued commands.
	pub fn begin_gpu_frame(&mut self) {
		self.gpu_ring.begin_frame();
	}

	/// Drains validated 2D GPU commands emitted since the last call.
	pub fn take_gpu_cmds(&mut self) -> Vec<GpuCmd2d> {
		let cmds = self.gpu_ring.cmds().to_vec();
		self.gpu_ring.begin_frame();
		cmds
	}

	fn svga_gpu_limits(hw: &Hw) -> Option<GpuCmdLimits> {
		if !hw.svga.is_enabled() {
			return None;
		}
		let (xres, yres, depth, _, _, _) = hw.svga.active_geometry();
		if depth != 32 || xres == 0 || yres == 0 {
			return None;
		}
		Some(GpuCmdLimits {
			fb_w: xres,
			fb_h: yres,
			vram_len: hw.svga.vram_size() as usize,
			max_texture_size: 4096,
		})
	}

	/// Maps a 32bpp surface rect into active SVGA LFB coordinates `(fb_x, fb_y)` if the surface
	/// directly backs the visible linear framebuffer with matching stride and zero pan offset.
	fn map_lfb_rect(ctx: &mut Ctx, info: &SurfInfo, x: i32, y: i32, w: i32, h: i32) -> Option<(u32, u32)> {
		if info.fmt != BMF_32BPP || w <= 0 || h <= 0 || x < 0 || y < 0 {
			return None;
		}
		let (xres, yres, depth, virt_width, x_offset, y_offset) = ctx.hw.svga.active_geometry();
		if depth != 32 || x_offset != 0 || y_offset != 0 || xres == 0 || yres == 0 {
			return None;
		}
		let expected_stride = (xres.max(virt_width) as i64).checked_mul(4)?;
		if info.delta != expected_stride {
			return None;
		}
		if (x as u32).checked_add(w as u32)? > xres || (y as u32).checked_add(h as u32)? > yres {
			return None;
		}
		let start_va = info.scan0.checked_add(
			(x as u32).checked_mul(4)?.checked_add((y as u32).checked_mul(expected_stride as u32)?)?,
		)?;
		let pa = ctx.tr(start_va, true)?;
		let lfb_base = ctx.hw.svga.lfb_base as u64;
		let lfb_end = ctx.hw.svga_lfb_end();
		if pa < lfb_base || pa >= lfb_end {
			return None;
		}
		let rel = pa - lfb_base;
		let fb_y = rel / expected_stride as u64;
		let fb_x = (rel % expected_stride as u64) / 4;
		if fb_x.checked_add(w as u64)? > xres as u64 || fb_y.checked_add(h as u64)? > yres as u64 {
			return None;
		}
		Some((fb_x as u32, fb_y as u32))
	}

	fn copy_bits_impl(&mut self, ctx: &mut Ctx, ti: usize, pso_dst: u32, pso_src: u32, pco: u32, pxlo: u32, prcl_dst: u32, pptl_src: u32, ret_args: u32) -> Option<Outcome> {
		if pso_dst == 0 || pso_src == 0 || prcl_dst == 0 || pptl_src == 0 {
			return Some(Outcome::Decline);
		}
		let xlate_trivial = is_xlate_trivial(ctx, pxlo)?;
		let dst_info = match read_surf_info_ex(ctx, pso_dst) {
			Some(s) => s,
			None => return Some(Outcome::Decline),
		};
		let src_info = match read_surf_info_ex(ctx, pso_src) {
			Some(s) => s,
			None => return Some(Outcome::Decline),
		};
		let orig_dst = read_rect(ctx, prcl_dst)?;
		let (mut sx, mut sy) = read_point(ctx, pptl_src)?;
		let clipped = match clip_rect(ctx, pco, orig_dst) {
			Some(Some(r)) => r,
			Some(None) => {
				ctx.ret(1, ret_args)?;
				return Some(Outcome::Return);
			}
			None => return Some(Outcome::Decline),
		};
		sx = sx.checked_add(clipped.0.checked_sub(orig_dst.0)?)?;
		sy = sy.checked_add(clipped.1.checked_sub(orig_dst.1)?)?;
		let cx = clipped.2.checked_sub(clipped.0)?;
		let cy = clipped.3.checked_sub(clipped.1)?;
		if cx <= 0 || cy <= 0 {
			ctx.ret(1, ret_args)?;
			return Some(Outcome::Return);
		}
		if !rect_in_surf(clipped, &dst_info) || !rect_in_surf((sx, sy, sx.checked_add(cx)?, sy.checked_add(cy)?), &src_info) {
			return Some(Outcome::Decline);
		}
		if !xlate_trivial {
			if self.diff || dst_info.fmt != BMF_32BPP {
				return Some(Outcome::Decline);
			}
			if src_info.fmt == BMF_16BPP {
				return self.copy_bits_16_555_to_32_impl(ctx, &dst_info, &src_info, pxlo, clipped, sx, sy, cx as usize, cy as usize, ret_args);
			}
			if !matches!(src_info.fmt, BMF_1BPP | BMF_4BPP | BMF_8BPP) {
				return Some(Outcome::Decline);
			}
			return self.copy_bits_xlate_to_32_impl(ctx, &dst_info, &src_info, pxlo, clipped, sx, sy, cx as usize, cy as usize, ret_args);
		}
		if dst_info.fmt != src_info.fmt {
			if !self.diff && src_info.fmt == BMF_24BPP && dst_info.fmt == BMF_32BPP {
				return self.copy_bits_24_to_32_impl(ctx, &dst_info, &src_info, clipped, sx, sy, cx as usize, cy as usize, ret_args);
			}
			return Some(Outcome::Decline);
		}
		if dst_info.fmt == BMF_1BPP {
			if self.diff {
				return Some(Outcome::Decline);
			}
			return self.copy_bits_1bpp_impl(ctx, &dst_info, &src_info, clipped, sx, sy, cx as usize, cy as usize, ret_args);
		}
		let bpp = dst_info.bpp_bytes;
		if bpp == 0 {
			return Some(Outcome::Decline);
		}
		let n = (cx as usize).checked_mul(bpp)?;
		let cy_u = cy as usize;
		if (n as u64).checked_mul(cy_u as u64)? > MAX_BLIT_BYTES {
			return Some(Outcome::Decline);
		}
		let src0 = src_info.scan0 as i64 + sx as i64 * bpp as i64 + sy as i64 * src_info.delta;
		let dst0 = dst_info.scan0 as i64 + clipped.0 as i64 * bpp as i64 + clipped.1 as i64 * dst_info.delta;

		if self.diff {
			let total = n.checked_mul(cy_u)?;
			self.scratch.src_buf.resize(total, 0);
			self.scratch.rows_meta.clear();
			self.scratch.rows_meta.reserve(cy_u);
			for y in 0..cy_u {
				let sv = row_va(src0, src_info.delta, y as i64, n)?;
				let dv = row_va(dst0, dst_info.delta, y as i64, n)?;
				ctx.read_into(sv, &mut self.scratch.src_buf[y * n..(y + 1) * n], &mut self.scratch.chunks)?;
				self.scratch.rows_meta.push((dv, n));
			}
			let rows = self.scratch.rows_meta.clone();
			let expected = self.scratch.src_buf[..total].to_vec();
			return self.begin_diff(ctx, ti, rows, expected, format!("cx={} cy={} bpp={}", cx, cy, bpp * 8));
		}

		self.scratch.flat_src_chunks.clear();
		self.scratch.src_row_ranges.clear();
		self.scratch.flat_dst_chunks.clear();
		self.scratch.dst_row_ranges.clear();
		self.scratch.src_row_ranges.reserve(cy_u);
		self.scratch.dst_row_ranges.reserve(cy_u);
		for y in 0..cy_u {
			let sr = ctx.append_chunks_into(row_va(src0, src_info.delta, y as i64, n)?, n, false, &mut self.scratch.flat_src_chunks)?;
			let dr = ctx.append_chunks_into(row_va(dst0, dst_info.delta, y as i64, n)?, n, true, &mut self.scratch.flat_dst_chunks)?;
			self.scratch.src_row_ranges.push(sr);
			self.scratch.dst_row_ranges.push(dr);
		}
		let reverse = dst0 > src0;
		if n <= STACK_ROW_BYTES {
			let mut stack = [0u8; STACK_ROW_BYTES];
			for step in 0..cy_u {
				let y = if reverse { cy_u - 1 - step } else { step };
				let (ss, se) = self.scratch.src_row_ranges[y];
				let (ds, de) = self.scratch.dst_row_ranges[y];
				ctx.read_pretranslated(&mut stack[..n], &self.scratch.flat_src_chunks[ss..se])?;
				ctx.write_pretranslated(&stack[..n], &self.scratch.flat_dst_chunks[ds..de])?;
			}
		} else {
			self.scratch.row_buf.resize(n, 0);
			for step in 0..cy_u {
				let y = if reverse { cy_u - 1 - step } else { step };
				let (ss, se) = self.scratch.src_row_ranges[y];
				let (ds, de) = self.scratch.dst_row_ranges[y];
				ctx.read_pretranslated(&mut self.scratch.row_buf[..n], &self.scratch.flat_src_chunks[ss..se])?;
				ctx.write_pretranslated(&self.scratch.row_buf[..n], &self.scratch.flat_dst_chunks[ds..de])?;
			}
		}
		if bpp == 4 {
			let limits = Self::svga_gpu_limits(ctx.hw);
			let src_fb = Self::map_lfb_rect(ctx, &src_info, sx, sy, cx, cy);
			let dst_fb = Self::map_lfb_rect(ctx, &dst_info, clipped.0, clipped.1, cx, cy);
			if let (Some(limits), Some((sx_fb, sy_fb)), Some((dx_fb, dy_fb))) = (limits, src_fb, dst_fb) {
				let _ = self.gpu_ring.push(
					GpuCmd2d::rect_copy(sx_fb, sy_fb, dx_fb, dy_fb, cx as u32, cy as u32),
					&limits,
				);
			}
		}
		ctx.ret(1, ret_args)?;
		Some(Outcome::Return)
	}

	/// Guarded solid 32bpp rectangle fill for `EngBitBlt` (`PATCOPY` solid, `BLACKNESS`, `WHITENESS`).
	/// Exact MSB-first `BMF_1BPP -> BMF_1BPP` copy (icon/cursor/menu masks), validating all pages
	/// before mutating guest memory.
	#[allow(clippy::too_many_arguments)]
	fn copy_bits_1bpp_impl(
		&mut self,
		ctx: &mut Ctx,
		dst_info: &SurfInfo,
		src_info: &SurfInfo,
		clipped: (i32, i32, i32, i32),
		sx: i32,
		sy: i32,
		cx: usize,
		cy: usize,
		ret_args: u32,
	) -> Option<Outcome> {
		let sx_byte = (sx as usize) >> 3;
		let sx_bit = (sx as usize) & 7;
		let dx_byte = (clipped.0 as usize) >> 3;
		let dx_bit = (clipped.0 as usize) & 7;
		let src_bytes = (sx_bit + cx).div_ceil(8);
		let dst_bytes = (dx_bit + cx).div_ceil(8);
		if (dst_bytes as u64).checked_mul(cy as u64)? > MAX_BLIT_BYTES {
			return Some(Outcome::Decline);
		}
		let head_mask = 0xFFu8 >> dx_bit;
		let tail_bits = (dx_bit + cx) & 7;
		let tail_mask = if tail_bits == 0 { 0xFFu8 } else { 0xFFu8 << (8 - tail_bits) };
		let src_total = src_bytes.checked_mul(cy)?;
		let dst_total = dst_bytes.checked_mul(cy)?;
		self.scratch.src_buf.resize(src_total, 0);
		self.scratch.dst_buf.resize(dst_total, 0);
		self.scratch.rows_meta.clear();
		self.scratch.rows_meta.reserve(cy);
		let src0 = src_info.scan0 as i64 + sx_byte as i64 + sy as i64 * src_info.delta;
		let dst0 = dst_info.scan0 as i64 + dx_byte as i64 + clipped.1 as i64 * dst_info.delta;
		for y in 0..cy {
			let sv = row_va(src0, src_info.delta, y as i64, src_bytes)?;
			let dv = row_va(dst0, dst_info.delta, y as i64, dst_bytes)?;
			ctx.read_into(sv, &mut self.scratch.src_buf[y * src_bytes..(y + 1) * src_bytes], &mut self.scratch.chunks)?;
			if dst_bytes == 1 || head_mask != 0xFF || tail_mask != 0xFF {
				ctx.read_into(dv, &mut self.scratch.dst_buf[y * dst_bytes..(y + 1) * dst_bytes], &mut self.scratch.chunks)?;
			}
			self.scratch.rows_meta.push((dv, dst_bytes));
		}
		for y in 0..cy {
			let sr = &self.scratch.src_buf[y * src_bytes..(y + 1) * src_bytes];
			let dr = &mut self.scratch.dst_buf[y * dst_bytes..(y + 1) * dst_bytes];
			if sx_bit == dx_bit {
				if dst_bytes == 1 {
					let m = head_mask & tail_mask;
					dr[0] = (dr[0] & !m) | (sr[0] & m);
				} else {
					dr[0] = (dr[0] & !head_mask) | (sr[0] & head_mask);
					if dst_bytes > 2 {
						dr[1..dst_bytes - 1].copy_from_slice(&sr[1..dst_bytes - 1]);
					}
					let last = dst_bytes - 1;
					dr[last] = (dr[last] & !tail_mask) | (sr[last] & tail_mask);
				}
			} else {
				let old_head = dr[0];
				let old_tail = dr[dst_bytes - 1];
				for b in 0..dst_bytes {
					let out_start = b * 8;
					let mut val = 0u8;
					for k in 0..8 {
						let di = out_start + k;
						if di < dx_bit || di >= dx_bit + cx {
							continue;
						}
						let si = sx_bit + (di - dx_bit);
						if (sr[si >> 3] & (0x80 >> (si & 7))) != 0 {
							val |= 0x80 >> k;
						}
					}
					dr[b] = val;
				}
				if dst_bytes == 1 {
					let m = head_mask & tail_mask;
					dr[0] = (old_head & !m) | (dr[0] & m);
				} else {
					dr[0] = (old_head & !head_mask) | (dr[0] & head_mask);
					let last = dst_bytes - 1;
					dr[last] = (old_tail & !tail_mask) | (dr[last] & tail_mask);
				}
			}
		}
		self.scratch.flat_dst_chunks.clear();
		self.scratch.dst_row_ranges.clear();
		self.scratch.dst_row_ranges.reserve(self.scratch.rows_meta.len());
		for &(va, len) in &self.scratch.rows_meta {
			let range = ctx.append_chunks_into(va, len, true, &mut self.scratch.flat_dst_chunks)?;
			self.scratch.dst_row_ranges.push(range);
		}
		for (y, (&(_, len), &(start, end))) in self.scratch.rows_meta.iter().zip(&self.scratch.dst_row_ranges).enumerate() {
			ctx.write_pretranslated(&self.scratch.dst_buf[y * len..(y + 1) * len], &self.scratch.flat_dst_chunks[start..end])?;
		}
		ctx.ret(1, ret_args)?;
		Some(Outcome::Return)
	}

	/// Exact `XO_TABLE` indexed (`BMF_1BPP` / `BMF_4BPP` / `BMF_8BPP`) -> `BMF_32BPP` copy.
	#[allow(clippy::too_many_arguments)]
	fn copy_bits_xlate_to_32_impl(
		&mut self,
		ctx: &mut Ctx,
		dst_info: &SurfInfo,
		src_info: &SurfInfo,
		pxlo: u32,
		clipped: (i32, i32, i32, i32),
		sx: i32,
		sy: i32,
		cx: usize,
		cy: usize,
		ret_args: u32,
	) -> Option<Outcome> {
		let xhdr = ctx.read_fixed::<0x14>(pxlo)?;
		let fl = rd32(&xhdr, 0x04);
		let c_entries = rd32(&xhdr, 0x0c) as usize;
		let pul_xlate = rd32(&xhdr, 0x10);
		if (fl & XO_TABLE) == 0 || pul_xlate == 0 || c_entries == 0 || c_entries > 256 {
			return Some(Outcome::Decline);
		}
		let mut pal = [0u32; 256];
		let mut pal_bytes = [0u8; 256 * 4];
		ctx.read_into(pul_xlate, &mut pal_bytes[..c_entries * 4], &mut self.scratch.chunks)?;
		for i in 0..c_entries {
			pal[i] = rd32(&pal_bytes, i * 4);
		}
		let (src_byte_off, src_bit_off, src_row_bytes) = match src_info.fmt {
			BMF_1BPP => ((sx as usize) >> 3, (sx as usize) & 7, (((sx as usize) & 7) + cx).div_ceil(8)),
			BMF_4BPP => ((sx as usize) >> 1, (sx as usize) & 1, (((sx as usize) & 1) + cx).div_ceil(2)),
			BMF_8BPP => (sx as usize, 0, cx),
			_ => return Some(Outcome::Decline),
		};
		let dst_row_bytes = cx.checked_mul(4)?;
		if (dst_row_bytes as u64).checked_mul(cy as u64)? > MAX_BLIT_BYTES {
			return Some(Outcome::Decline);
		}
		let src_total = src_row_bytes.checked_mul(cy)?;
		let dst_total = dst_row_bytes.checked_mul(cy)?;
		self.scratch.src_buf.resize(src_total, 0);
		self.scratch.dst_buf.resize(dst_total, 0);
		self.scratch.rows_meta.clear();
		self.scratch.rows_meta.reserve(cy);
		let src0 = src_info.scan0 as i64 + src_byte_off as i64 + sy as i64 * src_info.delta;
		let dst0 = dst_info.scan0 as i64 + clipped.0 as i64 * 4 + clipped.1 as i64 * dst_info.delta;
		for y in 0..cy {
			let sv = row_va(src0, src_info.delta, y as i64, src_row_bytes)?;
			let dv = row_va(dst0, dst_info.delta, y as i64, dst_row_bytes)?;
			ctx.read_into(sv, &mut self.scratch.src_buf[y * src_row_bytes..(y + 1) * src_row_bytes], &mut self.scratch.chunks)?;
			self.scratch.rows_meta.push((dv, dst_row_bytes));
		}
		for y in 0..cy {
			let sr = &self.scratch.src_buf[y * src_row_bytes..(y + 1) * src_row_bytes];
			let dr = &mut self.scratch.dst_buf[y * dst_row_bytes..(y + 1) * dst_row_bytes];
			match src_info.fmt {
				BMF_1BPP => {
					let c0 = pal[0].to_le_bytes();
					let c1 = if c_entries > 1 { pal[1].to_le_bytes() } else { c0 };
					for x in 0..cx {
						let si = src_bit_off + x;
						let bit = (sr[si >> 3] >> (7 - (si & 7))) & 1;
						let px = if bit != 0 { c1 } else { c0 };
						dr[x * 4..x * 4 + 4].copy_from_slice(&px);
					}
				}
				BMF_4BPP => {
					for x in 0..cx {
						let si = src_bit_off + x;
						let b = sr[si >> 1];
						let idx = if (si & 1) == 0 { (b >> 4) as usize } else { (b & 0x0f) as usize };
						if idx >= c_entries {
							return Some(Outcome::Decline);
						}
						dr[x * 4..x * 4 + 4].copy_from_slice(&pal[idx].to_le_bytes());
					}
				}
				BMF_8BPP => {
					for x in 0..cx {
						let idx = sr[x] as usize;
						if idx >= c_entries {
							return Some(Outcome::Decline);
						}
						dr[x * 4..x * 4 + 4].copy_from_slice(&pal[idx].to_le_bytes());
					}
				}
				_ => return Some(Outcome::Decline),
			}
		}
		self.scratch.flat_dst_chunks.clear();
		self.scratch.dst_row_ranges.clear();
		self.scratch.dst_row_ranges.reserve(self.scratch.rows_meta.len());
		for &(va, len) in &self.scratch.rows_meta {
			let range = ctx.append_chunks_into(va, len, true, &mut self.scratch.flat_dst_chunks)?;
			self.scratch.dst_row_ranges.push(range);
		}
		for (y, (&(_, len), &(start, end))) in self.scratch.rows_meta.iter().zip(&self.scratch.dst_row_ranges).enumerate() {
			ctx.write_pretranslated(&self.scratch.dst_buf[y * len..(y + 1) * len], &self.scratch.flat_dst_chunks[start..end])?;
		}
		ctx.ret(1, ret_args)?;
		Some(Outcome::Return)
	}

	/// Exact `BMF_16BPP (PAL_RGB16_555 | PAL_BITFIELDS) -> BMF_32BPP (PAL_BGR)` copy
	/// matching NT 4.0 `EXLATEOBJ` (`flXlate=0x10`, `ppalSrc` at `+0x24`, `ppalDst` at `+0x28`,
	/// `flPal` at `+0x10`). Covers 100% of remaining NT 4.0 `EngCopyBits` declines.
	#[allow(clippy::too_many_arguments)]
	fn copy_bits_16_555_to_32_impl(
		&mut self,
		ctx: &mut Ctx,
		dst_info: &SurfInfo,
		src_info: &SurfInfo,
		pxlo: u32,
		clipped: (i32, i32, i32, i32),
		sx: i32,
		sy: i32,
		cx: usize,
		cy: usize,
		ret_args: u32,
	) -> Option<Outcome> {
		if pxlo == 0 {
			return Some(Outcome::Decline);
		}
		let xlo = ctx.read_fixed::<0x2c>(pxlo)?;
		let fl = rd32(&xlo, 0x04);
		if (fl & XO_RGB_SRC) == 0 || (fl & (XO_TRIVIAL | XO_TABLE)) != 0 {
			return Some(Outcome::Decline);
		}
		let ppal_s = rd32(&xlo, 0x24);
		let ppal_d = rd32(&xlo, 0x28);
		if ppal_s == 0 || ppal_d == 0 {
			return Some(Outcome::Decline);
		}
		let fl_s = ctx.u32(ppal_s.checked_add(0x10)?)?;
		let fl_d = ctx.u32(ppal_d.checked_add(0x10)?)?;
		// Require exact verified NT 4.0 RGB555 -> BGR888 flags; decline RGB565 or custom masks.
		if (fl_s & (PAL_BITFIELDS | PAL_RGB16_555)) != (PAL_BITFIELDS | PAL_RGB16_555)
			|| (fl_s & PAL_RGB16_565) != 0
			|| (fl_d & PAL_BGR) == 0
		{
			return Some(Outcome::Decline);
		}
		let src_row_bytes = cx.checked_mul(2)?;
		let dst_row_bytes = cx.checked_mul(4)?;
		if (dst_row_bytes as u64).checked_mul(cy as u64)? > MAX_BLIT_BYTES {
			return Some(Outcome::Decline);
		}
		let src_total = src_row_bytes.checked_mul(cy)?;
		let dst_total = dst_row_bytes.checked_mul(cy)?;
		self.scratch.src_buf.resize(src_total, 0);
		self.scratch.dst_buf.resize(dst_total, 0);
		self.scratch.rows_meta.clear();
		self.scratch.rows_meta.reserve(cy);
		let src0 = src_info.scan0 as i64 + sx as i64 * 2 + sy as i64 * src_info.delta;
		let dst0 = dst_info.scan0 as i64 + clipped.0 as i64 * 4 + clipped.1 as i64 * dst_info.delta;
		for y in 0..cy {
			let sv = row_va(src0, src_info.delta, y as i64, src_row_bytes)?;
			let dv = row_va(dst0, dst_info.delta, y as i64, dst_row_bytes)?;
			ctx.read_into(sv, &mut self.scratch.src_buf[y * src_row_bytes..(y + 1) * src_row_bytes], &mut self.scratch.chunks)?;
			self.scratch.rows_meta.push((dv, dst_row_bytes));
		}
		for y in 0..cy {
			let sr = &self.scratch.src_buf[y * src_row_bytes..(y + 1) * src_row_bytes];
			let dr = &mut self.scratch.dst_buf[y * dst_row_bytes..(y + 1) * dst_row_bytes];
			for x in 0..cx {
				let p16 = u16::from_le_bytes([sr[x * 2], sr[x * 2 + 1]]);
				let r5 = ((p16 >> 10) & 0x1f) as u8;
				let g5 = ((p16 >> 5) & 0x1f) as u8;
				let b5 = (p16 & 0x1f) as u8;
				dr[x * 4] = (b5 << 3) | (b5 >> 2);
				dr[x * 4 + 1] = (g5 << 3) | (g5 >> 2);
				dr[x * 4 + 2] = (r5 << 3) | (r5 >> 2);
				dr[x * 4 + 3] = 0;
			}
		}
		self.scratch.flat_dst_chunks.clear();
		self.scratch.dst_row_ranges.clear();
		self.scratch.dst_row_ranges.reserve(cy);
		for &(va, len) in &self.scratch.rows_meta {
			let range = ctx.append_chunks_into(va, len, true, &mut self.scratch.flat_dst_chunks)?;
			self.scratch.dst_row_ranges.push(range);
		}
		for (y, (&(_, len), &(start, end))) in self.scratch.rows_meta.iter().zip(&self.scratch.dst_row_ranges).enumerate() {
			ctx.write_pretranslated(&self.scratch.dst_buf[y * len..(y + 1) * len], &self.scratch.flat_dst_chunks[start..end])?;
		}
		ctx.ret(1, ret_args)?;
		Some(Outcome::Return)
	}

	/// Exact `BMF_24BPP -> BMF_32BPP` identity copy (zero-extends byte 3).
	#[allow(clippy::too_many_arguments)]
	fn copy_bits_24_to_32_impl(
		&mut self,
		ctx: &mut Ctx,
		dst_info: &SurfInfo,
		src_info: &SurfInfo,
		clipped: (i32, i32, i32, i32),
		sx: i32,
		sy: i32,
		cx: usize,
		cy: usize,
		ret_args: u32,
	) -> Option<Outcome> {
		let src_row_bytes = cx.checked_mul(3)?;
		let dst_row_bytes = cx.checked_mul(4)?;
		if (dst_row_bytes as u64).checked_mul(cy as u64)? > MAX_BLIT_BYTES {
			return Some(Outcome::Decline);
		}
		let src_total = src_row_bytes.checked_mul(cy)?;
		let dst_total = dst_row_bytes.checked_mul(cy)?;
		self.scratch.src_buf.resize(src_total, 0);
		self.scratch.dst_buf.resize(dst_total, 0);
		self.scratch.rows_meta.clear();
		self.scratch.rows_meta.reserve(cy);
		let src0 = src_info.scan0 as i64 + sx as i64 * 3 + sy as i64 * src_info.delta;
		let dst0 = dst_info.scan0 as i64 + clipped.0 as i64 * 4 + clipped.1 as i64 * dst_info.delta;
		for y in 0..cy {
			let sv = row_va(src0, src_info.delta, y as i64, src_row_bytes)?;
			let dv = row_va(dst0, dst_info.delta, y as i64, dst_row_bytes)?;
			ctx.read_into(sv, &mut self.scratch.src_buf[y * src_row_bytes..(y + 1) * src_row_bytes], &mut self.scratch.chunks)?;
			self.scratch.rows_meta.push((dv, dst_row_bytes));
		}
		for y in 0..cy {
			let sr = &self.scratch.src_buf[y * src_row_bytes..(y + 1) * src_row_bytes];
			let dr = &mut self.scratch.dst_buf[y * dst_row_bytes..(y + 1) * dst_row_bytes];
			for x in 0..cx {
				dr[x * 4] = sr[x * 3];
				dr[x * 4 + 1] = sr[x * 3 + 1];
				dr[x * 4 + 2] = sr[x * 3 + 2];
				dr[x * 4 + 3] = 0;
			}
		}
		self.scratch.flat_dst_chunks.clear();
		self.scratch.dst_row_ranges.clear();
		self.scratch.dst_row_ranges.reserve(self.scratch.rows_meta.len());
		for &(va, len) in &self.scratch.rows_meta {
			let range = ctx.append_chunks_into(va, len, true, &mut self.scratch.flat_dst_chunks)?;
			self.scratch.dst_row_ranges.push(range);
		}
		for (y, (&(_, len), &(start, end))) in self.scratch.rows_meta.iter().zip(&self.scratch.dst_row_ranges).enumerate() {
			ctx.write_pretranslated(&self.scratch.dst_buf[y * len..(y + 1) * len], &self.scratch.flat_dst_chunks[start..end])?;
		}
		ctx.ret(1, ret_args)?;
		Some(Outcome::Return)
	}

	fn solid_fill_32_impl(&mut self, ctx: &mut Ctx, ti: usize, pso_dst: u32, pco: u32, prcl_dst: u32, color: u32, rop4: u32, ret_args: u32) -> Option<Outcome> {
		if pso_dst == 0 || prcl_dst == 0 {
			return Some(Outcome::Decline);
		}
		let dst_info = read_surf_info(ctx, pso_dst)?;
		if dst_info.fmt != BMF_32BPP {
			return Some(Outcome::Decline);
		}
		let orig_dst = read_rect(ctx, prcl_dst)?;
		let clipped = match clip_rect(ctx, pco, orig_dst)? {
			Some(r) => r,
			None => {
				ctx.ret(1, ret_args)?;
				return Some(Outcome::Return);
			}
		};
		let cx = clipped.2.checked_sub(clipped.0)?;
		let cy = clipped.3.checked_sub(clipped.1)?;
		if cx <= 0 || cy <= 0 {
			ctx.ret(1, ret_args)?;
			return Some(Outcome::Return);
		}
		if !rect_in_surf(clipped, &dst_info) {
			return Some(Outcome::Decline);
		}
		let n = (cx as usize).checked_mul(4)?;
		let cy_u = cy as usize;
		if (n as u64).checked_mul(cy_u as u64)? > MAX_BLIT_BYTES {
			return Some(Outcome::Decline);
		}
		let dst0 = dst_info.scan0 as i64 + clipped.0 as i64 * 4 + clipped.1 as i64 * dst_info.delta;
		let color_le = color.to_le_bytes();

		if self.diff {
			let total = n.checked_mul(cy_u)?;
			self.scratch.dst_buf.resize(total, 0);
			self.scratch.rows_meta.clear();
			self.scratch.rows_meta.reserve(cy_u);
			for y in 0..cy_u {
				self.scratch.rows_meta.push((row_va(dst0, dst_info.delta, y as i64, n)?, n));
			}
			fill_u32_block(&mut self.scratch.dst_buf[..total], n, cy_u, color_le);
			let rows = self.scratch.rows_meta.clone();
			let expected = self.scratch.dst_buf[..total].to_vec();
			return self.begin_diff(ctx, ti, rows, expected, format!("fill cx={} cy={} color=0x{:08x}", cx, cy, color));
		}

		self.scratch.flat_dst_chunks.clear();
		self.scratch.dst_row_ranges.clear();
		self.scratch.dst_row_ranges.reserve(cy_u);
		for y in 0..cy_u {
			let range = ctx.append_chunks_into(row_va(dst0, dst_info.delta, y as i64, n)?, n, true, &mut self.scratch.flat_dst_chunks)?;
			self.scratch.dst_row_ranges.push(range);
		}
		self.scratch.row_buf.resize(n, 0);
		fill_u32_row(&mut self.scratch.row_buf[..n], color_le);
		for &(start, end) in &self.scratch.dst_row_ranges {
			ctx.write_pretranslated(&self.scratch.row_buf[..n], &self.scratch.flat_dst_chunks[start..end])?;
		}
		let limits = Self::svga_gpu_limits(ctx.hw);
		let dst_fb = Self::map_lfb_rect(ctx, &dst_info, clipped.0, clipped.1, cx, cy);
		if let (Some(limits), Some((dx_fb, dy_fb))) = (limits, dst_fb) {
			let _ = self.gpu_ring.push(
				GpuCmd2d::pat_blt(dx_fb, dy_fb, cx as u32, cy as u32, color, rop4),
				&limits,
			);
		}
		ctx.ret(1, ret_args)?;
		Some(Outcome::Return)
	}

	/// `EngCopyBits(psoDest, psoSrc, pco, pxlo, prclDest, pptlSrc)` (6 stdcall args).
	fn eng_copy_bits(&mut self, ctx: &mut Ctx, ti: usize) -> Option<Outcome> {
		let pso_dst = ctx.arg(0)?;
		let pso_src = ctx.arg(1)?;
		let pco = ctx.arg(2)?;
		let pxlo = ctx.arg(3)?;
		let prcl_dst = ctx.arg(4)?;
		let pptl_src = ctx.arg(5)?;
		let res = self.copy_bits_impl(ctx, ti, pso_dst, pso_src, pco, pxlo, prcl_dst, pptl_src, 6);
		if !matches!(res, Some(Outcome::Return)) {
			self.log_bitblt_decline(ctx, "eng_copy_bits", ROP4_SRCCOPY, pso_dst, pso_src, 0, pco, pxlo, 0, None);
		}
		res
	}

	/// Guarded 32bpp XOR fill for `EngBitBlt` (`DSTINVERT`, solid `PATINVERT`).
	#[allow(clippy::too_many_arguments)]
	fn xor_fill_32_impl(
		&mut self,
		ctx: &mut Ctx,
		ti: usize,
		pso_dst: u32,
		pco: u32,
		prcl_dst: u32,
		mask: u32,
		rop4: u32,
		ret_args: u32,
	) -> Option<Outcome> {
		if pso_dst == 0 || prcl_dst == 0 {
			return Some(Outcome::Decline);
		}
		let dst_info = read_surf_info(ctx, pso_dst)?;
		if dst_info.fmt != BMF_32BPP {
			return Some(Outcome::Decline);
		}
		let orig_dst = read_rect(ctx, prcl_dst)?;
		let clipped = match clip_rect(ctx, pco, orig_dst)? {
			Some(r) => r,
			None => {
				ctx.ret(1, ret_args)?;
				return Some(Outcome::Return);
			}
		};
		if mask == 0 {
			ctx.ret(1, ret_args)?;
			return Some(Outcome::Return);
		}
		let cx = clipped.2.checked_sub(clipped.0)?;
		let cy = clipped.3.checked_sub(clipped.1)?;
		if cx <= 0 || cy <= 0 {
			ctx.ret(1, ret_args)?;
			return Some(Outcome::Return);
		}
		if !rect_in_surf(clipped, &dst_info) {
			return Some(Outcome::Decline);
		}
		let n = (cx as usize).checked_mul(4)?;
		let cy_u = cy as usize;
		if (n as u64).checked_mul(cy_u as u64)? > MAX_BLIT_BYTES {
			return Some(Outcome::Decline);
		}
		let total = n.checked_mul(cy_u)?;
		let dst0 = dst_info.scan0 as i64 + clipped.0 as i64 * 4 + clipped.1 as i64 * dst_info.delta;
		let mask_le = mask.to_le_bytes();
		self.scratch.dst_buf.resize(total, 0);
		self.scratch.rows_meta.clear();
		self.scratch.rows_meta.reserve(cy_u);
		for y in 0..cy_u {
			let dv = row_va(dst0, dst_info.delta, y as i64, n)?;
			ctx.read_into(dv, &mut self.scratch.dst_buf[y * n..(y + 1) * n], &mut self.scratch.chunks)?;
			self.scratch.rows_meta.push((dv, n));
		}
		for px in self.scratch.dst_buf[..total].chunks_exact_mut(4) {
			px[0] ^= mask_le[0];
			px[1] ^= mask_le[1];
			px[2] ^= mask_le[2];
			px[3] ^= mask_le[3];
		}
		if self.diff {
			let rows = self.scratch.rows_meta.clone();
			let expected = self.scratch.dst_buf[..total].to_vec();
			return self.begin_diff(ctx, ti, rows, expected, format!("xor rop4=0x{rop4:04x} cx={cx} cy={cy} mask=0x{mask:08x}"));
		}
		self.scratch.flat_dst_chunks.clear();
		self.scratch.dst_row_ranges.clear();
		self.scratch.dst_row_ranges.reserve(cy_u);
		for &(va, len) in &self.scratch.rows_meta {
			let range = ctx.append_chunks_into(va, len, true, &mut self.scratch.flat_dst_chunks)?;
			self.scratch.dst_row_ranges.push(range);
		}
		for (y, (&(_, len), &(start, end))) in self.scratch.rows_meta.iter().zip(&self.scratch.dst_row_ranges).enumerate() {
			ctx.write_pretranslated(&self.scratch.dst_buf[y * len..(y + 1) * len], &self.scratch.flat_dst_chunks[start..end])?;
		}
		ctx.ret(1, ret_args)?;
		Some(Outcome::Return)
	}

	/// Guarded 32bpp binary ROP blit for `EngBitBlt` (`NOTSRCCOPY`, `SRCINVERT`, `SRCAND`, `SRCPAINT`).
	#[allow(clippy::too_many_arguments)]
	fn rop_blit_32_impl(
		&mut self,
		ctx: &mut Ctx,
		ti: usize,
		pso_dst: u32,
		pso_src: u32,
		pco: u32,
		pxlo: u32,
		prcl_dst: u32,
		pptl_src: u32,
		rop4: u32,
		ret_args: u32,
	) -> Option<Outcome> {
		if pso_dst == 0 || pso_src == 0 || prcl_dst == 0 || pptl_src == 0 {
			return Some(Outcome::Decline);
		}
		if !is_xlate_trivial(ctx, pxlo)? {
			return Some(Outcome::Decline);
		}
		let dst_info = read_surf_info(ctx, pso_dst)?;
		let src_info = read_surf_info(ctx, pso_src)?;
		if dst_info.fmt != BMF_32BPP || src_info.fmt != BMF_32BPP {
			return Some(Outcome::Decline);
		}
		let orig_dst = read_rect(ctx, prcl_dst)?;
		let (mut sx, mut sy) = read_point(ctx, pptl_src)?;
		let clipped = match clip_rect(ctx, pco, orig_dst)? {
			Some(r) => r,
			None => {
				ctx.ret(1, ret_args)?;
				return Some(Outcome::Return);
			}
		};
		sx = sx.checked_add(clipped.0.checked_sub(orig_dst.0)?)?;
		sy = sy.checked_add(clipped.1.checked_sub(orig_dst.1)?)?;
		let cx = clipped.2.checked_sub(clipped.0)?;
		let cy = clipped.3.checked_sub(clipped.1)?;
		if cx <= 0 || cy <= 0 {
			ctx.ret(1, ret_args)?;
			return Some(Outcome::Return);
		}
		if !rect_in_surf(clipped, &dst_info) || !rect_in_surf((sx, sy, sx.checked_add(cx)?, sy.checked_add(cy)?), &src_info) {
			return Some(Outcome::Decline);
		}
		let n = (cx as usize).checked_mul(4)?;
		let cy_u = cy as usize;
		if (n as u64).checked_mul(cy_u as u64)? > MAX_BLIT_BYTES {
			return Some(Outcome::Decline);
		}
		let total = n.checked_mul(cy_u)?;
		let src0 = src_info.scan0 as i64 + sx as i64 * 4 + sy as i64 * src_info.delta;
		let dst0 = dst_info.scan0 as i64 + clipped.0 as i64 * 4 + clipped.1 as i64 * dst_info.delta;
		self.scratch.src_buf.resize(total, 0);
		self.scratch.dst_buf.resize(total, 0);
		self.scratch.rows_meta.clear();
		self.scratch.rows_meta.reserve(cy_u);
		for y in 0..cy_u {
			let sv = row_va(src0, src_info.delta, y as i64, n)?;
			let dv = row_va(dst0, dst_info.delta, y as i64, n)?;
			ctx.read_into(sv, &mut self.scratch.src_buf[y * n..(y + 1) * n], &mut self.scratch.chunks)?;
			if rop4 != ROP4_NOTSRCCOPY {
				ctx.read_into(dv, &mut self.scratch.dst_buf[y * n..(y + 1) * n], &mut self.scratch.chunks)?;
			}
			self.scratch.rows_meta.push((dv, n));
		}
		let src = &self.scratch.src_buf[..total];
		let dst = &mut self.scratch.dst_buf[..total];
		match rop4 {
			ROP4_NOTSRCCOPY => {
				for (d, s) in dst.iter_mut().zip(src.iter()) {
					*d = !*s;
				}
			}
			ROP4_SRCINVERT => {
				for (d, s) in dst.iter_mut().zip(src.iter()) {
					*d ^= *s;
				}
			}
			ROP4_SRCAND => {
				for (d, s) in dst.iter_mut().zip(src.iter()) {
					*d &= *s;
				}
			}
			ROP4_SRCPAINT => {
				for (d, s) in dst.iter_mut().zip(src.iter()) {
					*d |= *s;
				}
			}
			_ => return Some(Outcome::Decline),
		}
		if self.diff {
			let rows = self.scratch.rows_meta.clone();
			let expected = self.scratch.dst_buf[..total].to_vec();
			return self.begin_diff(ctx, ti, rows, expected, format!("rop rop4=0x{rop4:04x} cx={cx} cy={cy}"));
		}
		self.scratch.flat_dst_chunks.clear();
		self.scratch.dst_row_ranges.clear();
		self.scratch.dst_row_ranges.reserve(cy_u);
		for &(va, len) in &self.scratch.rows_meta {
			let range = ctx.append_chunks_into(va, len, true, &mut self.scratch.flat_dst_chunks)?;
			self.scratch.dst_row_ranges.push(range);
		}
		for (y, (&(_, len), &(start, end))) in self.scratch.rows_meta.iter().zip(&self.scratch.dst_row_ranges).enumerate() {
			ctx.write_pretranslated(&self.scratch.dst_buf[y * len..(y + 1) * len], &self.scratch.flat_dst_chunks[start..end])?;
		}
		ctx.ret(1, ret_args)?;
		Some(Outcome::Return)
	}

	#[allow(clippy::too_many_arguments)]
	fn log_bitblt_decline(
		&mut self,
		ctx: &mut Ctx,
		reason: &str,
		rop4: u32,
		pso_dst: u32,
		pso_src: u32,
		pso_mask: u32,
		pco: u32,
		pxlo: u32,
		pbo: u32,
		brush_color: Option<u32>,
	) {
		if !self.log_declines || self.log_decline_count >= 256 {
			return;
		}
		self.log_decline_count += 1;
		let dst_fmt = if pso_dst != 0 { read_surf_info_ex(ctx, pso_dst).map(|s| s.fmt) } else { None };
		let src_fmt = if pso_src != 0 { read_surf_info_ex(ctx, pso_src).map(|s| s.fmt) } else { None };
		let xlate_triv = is_xlate_trivial(ctx, pxlo);
		let xlo_hdr = if pxlo != 0 && xlate_triv == Some(false) {
			ctx.read_fixed::<0x40>(pxlo).map(|h| {
				let psrc = rd32(&h, 0x24);
				let pdst = rd32(&h, 0x28);
				let ps = if psrc >= 0x8000_0000 {
					ctx.read_fixed::<0x38>(psrc).map(|d| {
						format!(" ppal_s=[{:08x},{:08x},{:08x},{:08x},{:08x},{:08x},{:08x},{:08x},{:08x},{:08x}]",
							rd32(&d, 0x0c), rd32(&d, 0x10), rd32(&d, 0x14), rd32(&d, 0x18), rd32(&d, 0x1c),
							rd32(&d, 0x20), rd32(&d, 0x24), rd32(&d, 0x28), rd32(&d, 0x2c), rd32(&d, 0x30))
					}).unwrap_or_default()
				} else { String::new() };
				let pd = if pdst >= 0x8000_0000 {
					ctx.read_fixed::<0x38>(pdst).map(|d| {
						format!(" ppal_d=[{:08x},{:08x},{:08x},{:08x},{:08x},{:08x},{:08x},{:08x},{:08x},{:08x}]",
							rd32(&d, 0x0c), rd32(&d, 0x10), rd32(&d, 0x14), rd32(&d, 0x18), rd32(&d, 0x1c),
							rd32(&d, 0x20), rd32(&d, 0x24), rd32(&d, 0x28), rd32(&d, 0x2c), rd32(&d, 0x30))
					}).unwrap_or_default()
				} else { String::new() };
				format!(
					" xlo_fl=0x{:x} xlo_src={} xlo_dst={} xlo_n={} xlo_p=0x{:08x} ppal_s_va=0x{:08x} ppal_d_va=0x{:08x}{ps}{pd}",
					rd32(&h, 0x04), rd16(&h, 0x08), rd16(&h, 0x0a), rd32(&h, 0x0c), rd32(&h, 0x10), psrc, pdst
				)
			}).unwrap_or_default()
		} else {
			String::new()
		};
		let br_hdr = if pbo != 0 && brush_color == Some(0xffff_ffff) {
			ctx.read_fixed::<0x24>(pbo).map(|b| {
				let ptr8 = rd32(&b, 0x08);
				let ptr8_d = if ptr8 >= 0x8000_0000 {
					ctx.read_fixed::<0x40>(ptr8).map(|d| {
						format!(" p8_ext=[{:08x},{:08x},{:08x},{:08x},{:08x},{:08x},{:08x},{:08x},{:08x},{:08x}]",
							rd32(&d, 0x18), rd32(&d, 0x1c), rd32(&d, 0x20), rd32(&d, 0x24), rd32(&d, 0x28),
							rd32(&d, 0x2c), rd32(&d, 0x30), rd32(&d, 0x34), rd32(&d, 0x38), rd32(&d, 0x3c))
					}).unwrap_or_default()
				} else {
					String::new()
				};
				format!(
					" pv_rbrush=0x{:08x} br_fl=0x{:x} br_ext=[{:08x},{:08x},{:08x},{:08x},{:08x},{:08x}]{ptr8_d}",
					rd32(&b, 0x04),
					ptr8,
					rd32(&b, 0x0c),
					rd32(&b, 0x10),
					rd32(&b, 0x14),
					rd32(&b, 0x18),
					rd32(&b, 0x1c),
					rd32(&b, 0x20),
				)
			}).unwrap_or_default()
		} else {
			String::new()
		};
		let pco_hdr = if pco != 0 {
			ctx.read_fixed::<0x18>(pco).map(|c| {
				format!(" pco_id={} pco_mode={} pco_rc=({},{},{},{})", c[0x14], c[0x15], i32_of(rd32(&c, 0x04)), i32_of(rd32(&c, 0x08)), i32_of(rd32(&c, 0x0c)), i32_of(rd32(&c, 0x10)))
			}).unwrap_or_default()
		} else {
			String::new()
		};
		let msg = format!(
			"[win32k-log] EngBitBlt decline={reason} rop4=0x{rop4:04x} mask=0x{pso_mask:08x} pbo=0x{pbo:08x} color={brush_color:?}{br_hdr} dst_fmt={dst_fmt:?} src_fmt={src_fmt:?} pco=0x{pco:08x}{pco_hdr} pxlo=0x{pxlo:08x} xlate_triv={xlate_triv:?}{xlo_hdr}"
		);
		eprintln!("{msg}");
		if self.log.len() < 128 {
			self.log.push(msg);
		}
	}

	/// Guarded 32bpp->32bpp 1bpp-masked copy for `EngBitBlt` (`0xaacc` fg=SRCCOPY/bg=NOP,
	/// `0xccaa` fg=NOP/bg=SRCCOPY). Used by Explorer desktop, Start menu, and toolbar icons.
	#[allow(clippy::too_many_arguments)]
	fn masked_copy_32_impl(
		&mut self,
		ctx: &mut Ctx,
		ti: usize,
		pso_dst: u32,
		pso_src: u32,
		pso_mask: u32,
		pco: u32,
		pxlo: u32,
		prcl_dst: u32,
		pptl_src: u32,
		pptl_mask: u32,
		copy_when_one: bool,
		ret_args: u32,
	) -> Option<Outcome> {
		if pso_dst == 0 || pso_src == 0 || pso_mask == 0 || prcl_dst == 0 || pptl_src == 0 || pptl_mask == 0 {
			return Some(Outcome::Decline);
		}
		if !is_xlate_trivial(ctx, pxlo)? {
			return Some(Outcome::Decline);
		}
		let dst_info = read_surf_info(ctx, pso_dst)?;
		let src_info = read_surf_info(ctx, pso_src)?;
		let mask_info = read_surf_info_ex(ctx, pso_mask)?;
		if dst_info.fmt != BMF_32BPP || src_info.fmt != BMF_32BPP || mask_info.fmt != BMF_1BPP {
			return Some(Outcome::Decline);
		}
		let orig_dst = read_rect(ctx, prcl_dst)?;
		let (mut sx, mut sy) = read_point(ctx, pptl_src)?;
		let (mut mx, mut my) = read_point(ctx, pptl_mask)?;
		let clipped = match clip_rect(ctx, pco, orig_dst)? {
			Some(r) => r,
			None => {
				ctx.ret(1, ret_args)?;
				return Some(Outcome::Return);
			}
		};
		let dx_off = clipped.0.checked_sub(orig_dst.0)?;
		let dy_off = clipped.1.checked_sub(orig_dst.1)?;
		sx = sx.checked_add(dx_off)?;
		sy = sy.checked_add(dy_off)?;
		mx = mx.checked_add(dx_off)?;
		my = my.checked_add(dy_off)?;
		let cx = clipped.2.checked_sub(clipped.0)?;
		let cy = clipped.3.checked_sub(clipped.1)?;
		if cx <= 0 || cy <= 0 {
			ctx.ret(1, ret_args)?;
			return Some(Outcome::Return);
		}
		if !rect_in_surf(clipped, &dst_info)
			|| !rect_in_surf((sx, sy, sx.checked_add(cx)?, sy.checked_add(cy)?), &src_info)
			|| !rect_in_surf((mx, my, mx.checked_add(cx)?, my.checked_add(cy)?), &mask_info)
		{
			return Some(Outcome::Decline);
		}
		let cx_u = cx as usize;
		let cy_u = cy as usize;
		let n = cx_u.checked_mul(4)?;
		if (n as u64).checked_mul(cy_u as u64)? > MAX_BLIT_BYTES {
			return Some(Outcome::Decline);
		}
		let total = n.checked_mul(cy_u)?;
		let mx_byte = (mx as usize) >> 3;
		let mx_bit = (mx as usize) & 7;
		let mask_row_bytes = mx_bit.checked_add(cx_u)?.div_ceil(8);
		let mask_total = mask_row_bytes.checked_mul(cy_u)?;
		let src0 = src_info.scan0 as i64 + sx as i64 * 4 + sy as i64 * src_info.delta;
		let dst0 = dst_info.scan0 as i64 + clipped.0 as i64 * 4 + clipped.1 as i64 * dst_info.delta;
		let mask0 = mask_info.scan0 as i64 + mx_byte as i64 + my as i64 * mask_info.delta;
		self.scratch.src_buf.resize(total, 0);
		self.scratch.dst_buf.resize(total, 0);
		self.scratch.row_buf.resize(mask_total, 0);
		self.scratch.rows_meta.clear();
		self.scratch.rows_meta.reserve(cy_u);
		for y in 0..cy_u {
			let sv = row_va(src0, src_info.delta, y as i64, n)?;
			let dv = row_va(dst0, dst_info.delta, y as i64, n)?;
			let mv = row_va(mask0, mask_info.delta, y as i64, mask_row_bytes)?;
			ctx.read_into(sv, &mut self.scratch.src_buf[y * n..(y + 1) * n], &mut self.scratch.chunks)?;
			ctx.read_into(dv, &mut self.scratch.dst_buf[y * n..(y + 1) * n], &mut self.scratch.chunks)?;
			ctx.read_into(mv, &mut self.scratch.row_buf[y * mask_row_bytes..(y + 1) * mask_row_bytes], &mut self.scratch.chunks)?;
			self.scratch.rows_meta.push((dv, n));
		}
		for y in 0..cy_u {
			let sr = &self.scratch.src_buf[y * n..(y + 1) * n];
			let dr = &mut self.scratch.dst_buf[y * n..(y + 1) * n];
			let mr = &self.scratch.row_buf[y * mask_row_bytes..(y + 1) * mask_row_bytes];
			for x in 0..cx_u {
				let mi = mx_bit + x;
				let bit_one = (mr[mi >> 3] & (0x80 >> (mi & 7))) != 0;
				if bit_one == copy_when_one {
					dr[x * 4..x * 4 + 4].copy_from_slice(&sr[x * 4..x * 4 + 4]);
				}
			}
		}
		if self.diff {
			let rows = self.scratch.rows_meta.clone();
			let expected = self.scratch.dst_buf[..total].to_vec();
			return self.begin_diff(ctx, ti, rows, expected, format!("mask32 cx={cx} cy={cy} fg={copy_when_one}"));
		}
		self.scratch.flat_dst_chunks.clear();
		self.scratch.dst_row_ranges.clear();
		self.scratch.dst_row_ranges.reserve(cy_u);
		for &(va, len) in &self.scratch.rows_meta {
			let range = ctx.append_chunks_into(va, len, true, &mut self.scratch.flat_dst_chunks)?;
			self.scratch.dst_row_ranges.push(range);
		}
		for (y, (&(_, len), &(start, end))) in self.scratch.rows_meta.iter().zip(&self.scratch.dst_row_ranges).enumerate() {
			ctx.write_pretranslated(&self.scratch.dst_buf[y * len..(y + 1) * len], &self.scratch.flat_dst_chunks[start..end])?;
		}
		ctx.ret(1, ret_args)?;
		Some(Outcome::Return)
	}

	/// Guarded 32bpp->32bpp ternary ROP `0xb8b8` (`PSDPxax`: `(S & D) | (!S & P)`)
	/// with a solid brush. Covers 44% of remaining NT 4.0 `EngBitBlt` declines after Wave 11c.
	#[allow(clippy::too_many_arguments)]
	fn psdp_blit_32_impl(
		&mut self,
		ctx: &mut Ctx,
		ti: usize,
		pso_dst: u32,
		pso_src: u32,
		pco: u32,
		pxlo: u32,
		prcl_dst: u32,
		pptl_src: u32,
		pat: u32,
		ret_args: u32,
	) -> Option<Outcome> {
		if pso_dst == 0 || pso_src == 0 || prcl_dst == 0 || pptl_src == 0 {
			return Some(Outcome::Decline);
		}
		if !is_xlate_trivial(ctx, pxlo)? {
			return Some(Outcome::Decline);
		}
		let dst_info = read_surf_info(ctx, pso_dst)?;
		let src_info = read_surf_info(ctx, pso_src)?;
		if dst_info.fmt != BMF_32BPP || src_info.fmt != BMF_32BPP {
			return Some(Outcome::Decline);
		}
		let orig_dst = read_rect(ctx, prcl_dst)?;
		let (mut sx, mut sy) = read_point(ctx, pptl_src)?;
		let clipped = match clip_rect(ctx, pco, orig_dst)? {
			Some(r) => r,
			None => {
				ctx.ret(1, ret_args)?;
				return Some(Outcome::Return);
			}
		};
		sx = sx.checked_add(clipped.0.checked_sub(orig_dst.0)?)?;
		sy = sy.checked_add(clipped.1.checked_sub(orig_dst.1)?)?;
		let cx = clipped.2.checked_sub(clipped.0)?;
		let cy = clipped.3.checked_sub(clipped.1)?;
		if cx <= 0 || cy <= 0 {
			ctx.ret(1, ret_args)?;
			return Some(Outcome::Return);
		}
		if !rect_in_surf(clipped, &dst_info) || !rect_in_surf((sx, sy, sx.checked_add(cx)?, sy.checked_add(cy)?), &src_info) {
			return Some(Outcome::Decline);
		}
		let n = (cx as usize).checked_mul(4)?;
		let cy_u = cy as usize;
		if (n as u64).checked_mul(cy_u as u64)? > MAX_BLIT_BYTES {
			return Some(Outcome::Decline);
		}
		let total = n.checked_mul(cy_u)?;
		let src0 = src_info.scan0 as i64 + sx as i64 * 4 + sy as i64 * src_info.delta;
		let dst0 = dst_info.scan0 as i64 + clipped.0 as i64 * 4 + clipped.1 as i64 * dst_info.delta;
		self.scratch.src_buf.resize(total, 0);
		self.scratch.dst_buf.resize(total, 0);
		self.scratch.rows_meta.clear();
		self.scratch.rows_meta.reserve(cy_u);
		for y in 0..cy_u {
			let sv = row_va(src0, src_info.delta, y as i64, n)?;
			let dv = row_va(dst0, dst_info.delta, y as i64, n)?;
			ctx.read_into(sv, &mut self.scratch.src_buf[y * n..(y + 1) * n], &mut self.scratch.chunks)?;
			ctx.read_into(dv, &mut self.scratch.dst_buf[y * n..(y + 1) * n], &mut self.scratch.chunks)?;
			self.scratch.rows_meta.push((dv, n));
		}
		let p = pat.to_le_bytes();
		for (dpx, spx) in self.scratch.dst_buf[..total].chunks_exact_mut(4).zip(self.scratch.src_buf[..total].chunks_exact(4)) {
			for i in 0..4 {
				dpx[i] = (spx[i] & dpx[i]) | (!spx[i] & p[i]);
			}
		}
		if self.diff {
			let rows = self.scratch.rows_meta.clone();
			let expected = self.scratch.dst_buf[..total].to_vec();
			return self.begin_diff(ctx, ti, rows, expected, format!("psdp cx={cx} cy={cy} pat=0x{pat:08x}"));
		}
		self.scratch.flat_dst_chunks.clear();
		self.scratch.dst_row_ranges.clear();
		self.scratch.dst_row_ranges.reserve(cy_u);
		for &(va, len) in &self.scratch.rows_meta {
			let range = ctx.append_chunks_into(va, len, true, &mut self.scratch.flat_dst_chunks)?;
			self.scratch.dst_row_ranges.push(range);
		}
		for (y, (&(_, len), &(start, end))) in self.scratch.rows_meta.iter().zip(&self.scratch.dst_row_ranges).enumerate() {
			ctx.write_pretranslated(&self.scratch.dst_buf[y * len..(y + 1) * len], &self.scratch.flat_dst_chunks[start..end])?;
		}
		ctx.ret(1, ret_args)?;
		Some(Outcome::Return)
	}

	/// Guarded `BMF_1BPP -> BMF_16BPP | BMF_32BPP` `XO_TABLE` blit for NT 4.0 `EngBitBlt`
	/// (`0xeeee` SRCPAINT, `0xe2e2` DSPDxax with solid `pbo`).
	#[allow(clippy::too_many_arguments)]
	fn rop_blit_1_to_16_impl(
		&mut self,
		ctx: &mut Ctx,
		ti: usize,
		pso_dst: u32,
		pso_src: u32,
		pco: u32,
		pxlo: u32,
		prcl_dst: u32,
		pptl_src: u32,
		pat: u32,
		rop4: u32,
		ret_args: u32,
	) -> Option<Outcome> {
		if pso_dst == 0 || pso_src == 0 || prcl_dst == 0 || pptl_src == 0 || pxlo == 0 {
			return Some(Outcome::Decline);
		}
		let dst_info = read_surf_info(ctx, pso_dst)?;
		let src_info = read_surf_info_ex(ctx, pso_src)?;
		if !matches!(dst_info.fmt, BMF_16BPP | BMF_32BPP) || src_info.fmt != BMF_1BPP {
			return Some(Outcome::Decline);
		}
		let is_32 = dst_info.fmt == BMF_32BPP;
		let dst_bpp = if is_32 { 4usize } else { 2usize };
		let xhdr = ctx.read_fixed::<0x14>(pxlo)?;
		let fl = rd32(&xhdr, 0x04);
		let c_entries = rd32(&xhdr, 0x0c) as usize;
		let pul_xlate = rd32(&xhdr, 0x10);
		if (fl & XO_TABLE) == 0 || pul_xlate == 0 || c_entries < 2 || c_entries > 256 {
			return Some(Outcome::Decline);
		}
		let mut pal_bytes = [0u8; 8];
		ctx.read_into(pul_xlate, &mut pal_bytes, &mut self.scratch.chunks)?;
		let c0 = rd32(&pal_bytes, 0);
		let c1 = rd32(&pal_bytes, 4);
		let orig_dst = read_rect(ctx, prcl_dst)?;
		let (mut sx, mut sy) = read_point(ctx, pptl_src)?;
		let clipped = match clip_rect(ctx, pco, orig_dst)? {
			Some(r) => r,
			None => {
				ctx.ret(1, ret_args)?;
				return Some(Outcome::Return);
			}
		};
		sx = sx.checked_add(clipped.0.checked_sub(orig_dst.0)?)?;
		sy = sy.checked_add(clipped.1.checked_sub(orig_dst.1)?)?;
		let cx = clipped.2.checked_sub(clipped.0)?;
		let cy = clipped.3.checked_sub(clipped.1)?;
		if cx <= 0 || cy <= 0 {
			ctx.ret(1, ret_args)?;
			return Some(Outcome::Return);
		}
		if !rect_in_surf(clipped, &dst_info) || !rect_in_surf((sx, sy, sx.checked_add(cx)?, sy.checked_add(cy)?), &src_info) {
			return Some(Outcome::Decline);
		}
		let cx_u = cx as usize;
		let cy_u = cy as usize;
		let dst_row_bytes = cx_u.checked_mul(dst_bpp)?;
		if (dst_row_bytes as u64).checked_mul(cy_u as u64)? > MAX_BLIT_BYTES {
			return Some(Outcome::Decline);
		}
		let sx_byte = (sx as usize) >> 3;
		let sx_bit = (sx as usize) & 7;
		let src_row_bytes = sx_bit.checked_add(cx_u)?.div_ceil(8);
		let src_total = src_row_bytes.checked_mul(cy_u)?;
		let dst_total = dst_row_bytes.checked_mul(cy_u)?;
		let src0 = src_info.scan0 as i64 + sx_byte as i64 + sy as i64 * src_info.delta;
		let dst0 = dst_info.scan0 as i64 + clipped.0 as i64 * dst_bpp as i64 + clipped.1 as i64 * dst_info.delta;
		self.scratch.src_buf.resize(src_total, 0);
		self.scratch.dst_buf.resize(dst_total, 0);
		self.scratch.rows_meta.clear();
		self.scratch.rows_meta.reserve(cy_u);
		for y in 0..cy_u {
			let sv = row_va(src0, src_info.delta, y as i64, src_row_bytes)?;
			let dv = row_va(dst0, dst_info.delta, y as i64, dst_row_bytes)?;
			ctx.read_into(sv, &mut self.scratch.src_buf[y * src_row_bytes..(y + 1) * src_row_bytes], &mut self.scratch.chunks)?;
			ctx.read_into(dv, &mut self.scratch.dst_buf[y * dst_row_bytes..(y + 1) * dst_row_bytes], &mut self.scratch.chunks)?;
			self.scratch.rows_meta.push((dv, dst_row_bytes));
		}
		for y in 0..cy_u {
			let sr = &self.scratch.src_buf[y * src_row_bytes..(y + 1) * src_row_bytes];
			let dr = &mut self.scratch.dst_buf[y * dst_row_bytes..(y + 1) * dst_row_bytes];
			for x in 0..cx_u {
				let si = sx_bit + x;
				let s = if (sr[si >> 3] & (0x80 >> (si & 7))) != 0 { c1 } else { c0 };
				if is_32 {
					let off = x * 4;
					let d = u32::from_le_bytes([dr[off], dr[off + 1], dr[off + 2], dr[off + 3]]);
					let out = match rop4 {
						ROP4_SRCPAINT => d | s,
						ROP4_DSPDXAX => (s & pat) | (!s & d),
						_ => return Some(Outcome::Decline),
					};
					dr[off..off + 4].copy_from_slice(&out.to_le_bytes());
				} else {
					let off = x * 2;
					let s16 = s as u16;
					let d16 = u16::from_le_bytes([dr[off], dr[off + 1]]);
					let out = match rop4 {
						ROP4_SRCPAINT => d16 | s16,
						ROP4_DSPDXAX => (s16 & (pat as u16)) | (!s16 & d16),
						_ => return Some(Outcome::Decline),
					};
					dr[off..off + 2].copy_from_slice(&out.to_le_bytes());
				}
			}
		}
		if self.diff {
			let rows = self.scratch.rows_meta.clone();
			let expected = self.scratch.dst_buf[..dst_total].to_vec();
			return self.begin_diff(ctx, ti, rows, expected, format!("rop1to{} rop4=0x{rop4:04x} cx={cx} cy={cy}", dst_bpp * 8));
		}
		self.scratch.flat_dst_chunks.clear();
		self.scratch.dst_row_ranges.clear();
		self.scratch.dst_row_ranges.reserve(cy_u);
		for &(va, len) in &self.scratch.rows_meta {
			let range = ctx.append_chunks_into(va, len, true, &mut self.scratch.flat_dst_chunks)?;
			self.scratch.dst_row_ranges.push(range);
		}
		for (y, (&(_, len), &(start, end))) in self.scratch.rows_meta.iter().zip(&self.scratch.dst_row_ranges).enumerate() {
			ctx.write_pretranslated(&self.scratch.dst_buf[y * len..(y + 1) * len], &self.scratch.flat_dst_chunks[start..end])?;
		}
		ctx.ret(1, ret_args)?;
		Some(Outcome::Return)
	}

	/// `EngBitBlt(psoTrg, psoSrc, psoMask, pco, pxlo, prclTrg, pptlSrc, pptlMask, pbo,
	/// pptlBrush, rop4)` (11 stdcall args).
	fn eng_bit_blt(&mut self, ctx: &mut Ctx, ti: usize) -> Option<Outcome> {
		let pso_dst = ctx.arg(0)?;
		let pso_src = ctx.arg(1)?;
		let pso_mask = ctx.arg(2)?;
		let pco = ctx.arg(3)?;
		let pxlo = ctx.arg(4)?;
		let prcl_dst = ctx.arg(5)?;
		let pptl_src = ctx.arg(6)?;
		let pptl_mask = ctx.arg(7)?;
		let pbo = ctx.arg(8)?;
		let rop4 = ctx.arg(10)?;
		if pso_mask != 0 {
			let res = match rop4 {
				ROP4_MASK_SRCCOPY_FG => self.masked_copy_32_impl(ctx, ti, pso_dst, pso_src, pso_mask, pco, pxlo, prcl_dst, pptl_src, pptl_mask, true, 11),
				ROP4_MASK_SRCCOPY_BG => self.masked_copy_32_impl(ctx, ti, pso_dst, pso_src, pso_mask, pco, pxlo, prcl_dst, pptl_src, pptl_mask, false, 11),
				_ => Some(Outcome::Decline),
			};
			if !matches!(res, Some(Outcome::Return)) {
				self.log_bitblt_decline(ctx, "mask", rop4, pso_dst, pso_src, pso_mask, pco, pxlo, pbo, None);
			}
			return res;
		}
		let (helper, res) = match rop4 {
			ROP4_SRCCOPY => ("copy_bits_impl", self.copy_bits_impl(ctx, ti, pso_dst, pso_src, pco, pxlo, prcl_dst, pptl_src, 11)),
			ROP4_SRCPAINT => {
				let r32 = self.rop_blit_32_impl(ctx, ti, pso_dst, pso_src, pco, pxlo, prcl_dst, pptl_src, rop4, 11);
				if matches!(r32, Some(Outcome::Return)) {
					("rop_blit_32_impl", r32)
				} else {
					("rop_blit_1_to_16_impl", self.rop_blit_1_to_16_impl(ctx, ti, pso_dst, pso_src, pco, pxlo, prcl_dst, pptl_src, 0, rop4, 11))
				}
			}
			ROP4_PSDPXAX if pbo != 0 => {
				let color = ctx.u32(pbo)?;
				if color == 0xffff_ffff {
					self.log_bitblt_decline(ctx, "non_solid_brush", rop4, pso_dst, pso_src, pso_mask, pco, pxlo, pbo, Some(color));
					return Some(Outcome::Decline);
				}
				("psdp_blit_32_impl", self.psdp_blit_32_impl(ctx, ti, pso_dst, pso_src, pco, pxlo, prcl_dst, pptl_src, color, 11))
			}
			ROP4_DSPDXAX if pbo != 0 => {
				let color = ctx.u32(pbo)?;
				if color == 0xffff_ffff {
					self.log_bitblt_decline(ctx, "non_solid_brush", rop4, pso_dst, pso_src, pso_mask, pco, pxlo, pbo, Some(color));
					return Some(Outcome::Decline);
				}
				("rop_blit_1_to_16_impl", self.rop_blit_1_to_16_impl(ctx, ti, pso_dst, pso_src, pco, pxlo, prcl_dst, pptl_src, color, rop4, 11))
			}
			ROP4_NOTSRCCOPY | ROP4_SRCINVERT | ROP4_SRCAND => (
				"rop_blit_32_impl",
				self.rop_blit_32_impl(ctx, ti, pso_dst, pso_src, pco, pxlo, prcl_dst, pptl_src, rop4, 11),
			),
			ROP4_BLACKNESS => ("solid_fill_32_black", self.solid_fill_32_impl(ctx, ti, pso_dst, pco, prcl_dst, 0x0000_0000, ROP4_BLACKNESS, 11)),
			ROP4_WHITENESS => ("solid_fill_32_white", self.solid_fill_32_impl(ctx, ti, pso_dst, pco, prcl_dst, 0xffff_ffff, ROP4_WHITENESS, 11)),
			ROP4_DSTINVERT => ("xor_fill_32_dstinvert", self.xor_fill_32_impl(ctx, ti, pso_dst, pco, prcl_dst, 0xffff_ffff, ROP4_DSTINVERT, 11)),
			ROP4_PATINVERT if pbo != 0 => {
				let color = ctx.u32(pbo)?;
				if color == 0xffff_ffff {
					self.log_bitblt_decline(ctx, "non_solid_brush", rop4, pso_dst, pso_src, pso_mask, pco, pxlo, pbo, Some(color));
					return Some(Outcome::Decline);
				}
				("xor_fill_32_patinvert", self.xor_fill_32_impl(ctx, ti, pso_dst, pco, prcl_dst, color, ROP4_PATINVERT, 11))
			}
			ROP4_PATCOPY if pbo != 0 => {
				let color = ctx.u32(pbo)?;
				if color == 0xffff_ffff {
					self.log_bitblt_decline(ctx, "non_solid_brush", rop4, pso_dst, pso_src, pso_mask, pco, pxlo, pbo, Some(color));
					return Some(Outcome::Decline);
				}
				("solid_fill_32_pat", self.solid_fill_32_impl(ctx, ti, pso_dst, pco, prcl_dst, color, ROP4_PATCOPY, 11))
			}
			ROP4_PATCOPY | ROP4_PATINVERT => {
				self.log_bitblt_decline(ctx, "null_pbo", rop4, pso_dst, pso_src, pso_mask, pco, pxlo, pbo, None);
				return Some(Outcome::Decline);
			}
			_ => {
				self.log_bitblt_decline(ctx, "unsupported_rop4", rop4, pso_dst, pso_src, pso_mask, pco, pxlo, pbo, None);
				return Some(Outcome::Decline);
			}
		};
		if !matches!(res, Some(Outcome::Return)) {
			let color = if matches!(rop4, ROP4_PATCOPY | ROP4_PATINVERT) && pbo != 0 { ctx.u32(pbo) } else { None };
			self.log_bitblt_decline(ctx, helper, rop4, pso_dst, pso_src, pso_mask, pco, pxlo, pbo, color);
		}
		res
	}

	/// `EngAlphaBlend(psoDest, psoSrc, pco, pxlo, prclDest, prclSrc, pBlendObj)` (7 stdcall args).
	fn eng_alpha_blend(&mut self, ctx: &mut Ctx, ti: usize) -> Option<Outcome> {
		let pso_dst = ctx.arg(0)?;
		let pso_src = ctx.arg(1)?;
		let pco = ctx.arg(2)?;
		let pxlo = ctx.arg(3)?;
		let prcl_dst = ctx.arg(4)?;
		let prcl_src = ctx.arg(5)?;
		let pblend = ctx.arg(6)?;
		if pso_dst == 0 || pso_src == 0 || prcl_dst == 0 || prcl_src == 0 || pblend == 0 {
			return Some(Outcome::Decline);
		}
		if !is_xlate_trivial(ctx, pxlo)? {
			return Some(Outcome::Decline);
		}
		let bf = ctx.read_fixed::<4>(pblend)?;
		let (blend_op, blend_flags, sca, alpha_fmt) = (bf[0], bf[1], bf[2], bf[3]);
		if blend_op != AC_SRC_OVER || blend_flags != 0 || (alpha_fmt != 0 && alpha_fmt != AC_SRC_ALPHA) {
			return Some(Outcome::Decline);
		}
		let dst_info = read_surf_info(ctx, pso_dst)?;
		let src_info = read_surf_info(ctx, pso_src)?;
		if dst_info.fmt != BMF_32BPP || src_info.fmt != BMF_32BPP {
			return Some(Outcome::Decline);
		}
		let orig_dst = read_rect(ctx, prcl_dst)?;
		let orig_src = read_rect(ctx, prcl_src)?;
		let dst_w = orig_dst.2.checked_sub(orig_dst.0)?;
		let dst_h = orig_dst.3.checked_sub(orig_dst.1)?;
		let src_w = orig_src.2.checked_sub(orig_src.0)?;
		let src_h = orig_src.3.checked_sub(orig_src.1)?;
		if dst_w <= 0 || dst_h <= 0 || dst_w != src_w || dst_h != src_h {
			return Some(Outcome::Decline);
		}
		let clipped = match clip_rect(ctx, pco, orig_dst)? {
			Some(r) => r,
			None => {
				ctx.ret(1, 7)?;
				return Some(Outcome::Return);
			}
		};
		let sx = orig_src.0.checked_add(clipped.0.checked_sub(orig_dst.0)?)?;
		let sy = orig_src.1.checked_add(clipped.1.checked_sub(orig_dst.1)?)?;
		let cx = clipped.2.checked_sub(clipped.0)?;
		let cy = clipped.3.checked_sub(clipped.1)?;
		if cx <= 0 || cy <= 0 {
			ctx.ret(1, 7)?;
			return Some(Outcome::Return);
		}
		if !rect_in_surf(clipped, &dst_info) || !rect_in_surf((sx, sy, sx.checked_add(cx)?, sy.checked_add(cy)?), &src_info) {
			return Some(Outcome::Decline);
		}
		let n = (cx as usize).checked_mul(4)?;
		let cy_u = cy as usize;
		if (n as u64).checked_mul(cy_u as u64)? > MAX_BLIT_BYTES {
			return Some(Outcome::Decline);
		}
		let total = n.checked_mul(cy_u)?;
		let src0 = src_info.scan0 as i64 + sx as i64 * 4 + sy as i64 * src_info.delta;
		let dst0 = dst_info.scan0 as i64 + clipped.0 as i64 * 4 + clipped.1 as i64 * dst_info.delta;

		self.scratch.src_buf.resize(total, 0);
		self.scratch.dst_buf.resize(total, 0);
		self.scratch.rows_meta.clear();
		self.scratch.rows_meta.reserve(cy_u);
		for y in 0..cy_u {
			let sv = row_va(src0, src_info.delta, y as i64, n)?;
			let dv = row_va(dst0, dst_info.delta, y as i64, n)?;
			ctx.read_into(sv, &mut self.scratch.src_buf[y * n..(y + 1) * n], &mut self.scratch.chunks)?;
			ctx.read_into(dv, &mut self.scratch.dst_buf[y * n..(y + 1) * n], &mut self.scratch.chunks)?;
			self.scratch.rows_meta.push((dv, n));
		}

		alpha_blend_block(
			&mut self.scratch.dst_buf[..total],
			&self.scratch.src_buf[..total],
			n,
			cy_u,
			sca,
			alpha_fmt == AC_SRC_ALPHA,
		);

		if self.diff {
			let rows = self.scratch.rows_meta.clone();
			let expected = self.scratch.dst_buf[..total].to_vec();
			return self.begin_diff(ctx, ti, rows, expected, format!("alpha cx={} cy={} sca={} fmt={}", cx, cy, sca, alpha_fmt));
		}
		self.scratch.flat_dst_chunks.clear();
		self.scratch.dst_row_ranges.clear();
		self.scratch.dst_row_ranges.reserve(self.scratch.rows_meta.len());
		for &(va, len) in &self.scratch.rows_meta {
			let range = ctx.append_chunks_into(va, len, true, &mut self.scratch.flat_dst_chunks)?;
			self.scratch.dst_row_ranges.push(range);
		}
		for (y, (&(_, len), &(start, end))) in self.scratch.rows_meta.iter().zip(&self.scratch.dst_row_ranges).enumerate() {
			ctx.write_pretranslated(&self.scratch.dst_buf[y * len..(y + 1) * len], &self.scratch.flat_dst_chunks[start..end])?;
		}
		ctx.ret(1, 7)?;
		Some(Outcome::Return)
	}

	/// `EngTransparentBlt(psoDst, psoSrc, pco, pxlo, prclDst, prclSrc, iTransColor, ulReserved)`
	/// (8 stdcall args).
	fn eng_transparent_blt(&mut self, ctx: &mut Ctx, ti: usize) -> Option<Outcome> {
		let pso_dst = ctx.arg(0)?;
		let pso_src = ctx.arg(1)?;
		let pco = ctx.arg(2)?;
		let pxlo = ctx.arg(3)?;
		let prcl_dst = ctx.arg(4)?;
		let prcl_src = ctx.arg(5)?;
		let trans_color = ctx.arg(6)?;
		let reserved = ctx.arg(7)?;
		if pso_dst == 0 || pso_src == 0 || prcl_dst == 0 || prcl_src == 0 || reserved != 0 {
			return Some(Outcome::Decline);
		}
		if !is_xlate_trivial(ctx, pxlo)? {
			return Some(Outcome::Decline);
		}
		let dst_info = read_surf_info(ctx, pso_dst)?;
		let src_info = read_surf_info(ctx, pso_src)?;
		if dst_info.fmt != BMF_32BPP || src_info.fmt != BMF_32BPP {
			return Some(Outcome::Decline);
		}
		let orig_dst = read_rect(ctx, prcl_dst)?;
		let orig_src = read_rect(ctx, prcl_src)?;
		let dst_w = orig_dst.2.checked_sub(orig_dst.0)?;
		let dst_h = orig_dst.3.checked_sub(orig_dst.1)?;
		let src_w = orig_src.2.checked_sub(orig_src.0)?;
		let src_h = orig_src.3.checked_sub(orig_src.1)?;
		if dst_w <= 0 || dst_h <= 0 || dst_w != src_w || dst_h != src_h {
			return Some(Outcome::Decline);
		}
		let clipped = match clip_rect(ctx, pco, orig_dst)? {
			Some(r) => r,
			None => {
				ctx.ret(1, 8)?;
				return Some(Outcome::Return);
			}
		};
		let sx = orig_src.0.checked_add(clipped.0.checked_sub(orig_dst.0)?)?;
		let sy = orig_src.1.checked_add(clipped.1.checked_sub(orig_dst.1)?)?;
		let cx = clipped.2.checked_sub(clipped.0)?;
		let cy = clipped.3.checked_sub(clipped.1)?;
		if cx <= 0 || cy <= 0 {
			ctx.ret(1, 8)?;
			return Some(Outcome::Return);
		}
		if !rect_in_surf(clipped, &dst_info) || !rect_in_surf((sx, sy, sx.checked_add(cx)?, sy.checked_add(cy)?), &src_info) {
			return Some(Outcome::Decline);
		}
		let n = (cx as usize).checked_mul(4)?;
		let cy_u = cy as usize;
		if (n as u64).checked_mul(cy_u as u64)? > MAX_BLIT_BYTES {
			return Some(Outcome::Decline);
		}
		let total = n.checked_mul(cy_u)?;
		let src0 = src_info.scan0 as i64 + sx as i64 * 4 + sy as i64 * src_info.delta;
		let dst0 = dst_info.scan0 as i64 + clipped.0 as i64 * 4 + clipped.1 as i64 * dst_info.delta;

		self.scratch.src_buf.resize(total, 0);
		self.scratch.dst_buf.resize(total, 0);
		self.scratch.rows_meta.clear();
		self.scratch.rows_meta.reserve(cy_u);
		for y in 0..cy_u {
			let sv = row_va(src0, src_info.delta, y as i64, n)?;
			let dv = row_va(dst0, dst_info.delta, y as i64, n)?;
			ctx.read_into(sv, &mut self.scratch.src_buf[y * n..(y + 1) * n], &mut self.scratch.chunks)?;
			ctx.read_into(dv, &mut self.scratch.dst_buf[y * n..(y + 1) * n], &mut self.scratch.chunks)?;
			self.scratch.rows_meta.push((dv, n));
		}

		transparent_blt_block(&mut self.scratch.dst_buf[..total], &self.scratch.src_buf[..total], n, cy_u, trans_color);

		if self.diff {
			let rows = self.scratch.rows_meta.clone();
			let expected = self.scratch.dst_buf[..total].to_vec();
			return self.begin_diff(ctx, ti, rows, expected, format!("trans cx={} cy={} key=0x{:08x}", cx, cy, trans_color));
		}
		self.scratch.flat_dst_chunks.clear();
		self.scratch.dst_row_ranges.clear();
		self.scratch.dst_row_ranges.reserve(self.scratch.rows_meta.len());
		for &(va, len) in &self.scratch.rows_meta {
			let range = ctx.append_chunks_into(va, len, true, &mut self.scratch.flat_dst_chunks)?;
			self.scratch.dst_row_ranges.push(range);
		}
		for (y, (&(_, len), &(start, end))) in self.scratch.rows_meta.iter().zip(&self.scratch.dst_row_ranges).enumerate() {
			ctx.write_pretranslated(&self.scratch.dst_buf[y * len..(y + 1) * len], &self.scratch.flat_dst_chunks[start..end])?;
		}
		ctx.ret(1, 8)?;
		Some(Outcome::Return)
	}

	/// `EngStretchBlt(psoDest, psoSrc, psoMask, pco, pxlo, pca, pptlHTOrg, prclDest, prclSrc,
	/// pptlMask, iMode)` (11 stdcall args). Handles 1:1 identity stretch and 32bpp `COLORONCOLOR`.
	fn eng_stretch_blt(&mut self, ctx: &mut Ctx, ti: usize) -> Option<Outcome> {
		let pso_dst = ctx.arg(0)?;
		let pso_src = ctx.arg(1)?;
		let pso_mask = ctx.arg(2)?;
		let pco = ctx.arg(3)?;
		let pxlo = ctx.arg(4)?;
		let prcl_dst = ctx.arg(7)?;
		let prcl_src = ctx.arg(8)?;
		let mode = ctx.arg(10)?;
		if pso_dst == 0 || pso_src == 0 || pso_mask != 0 || prcl_dst == 0 || prcl_src == 0 {
			return Some(Outcome::Decline);
		}
		if !is_xlate_trivial(ctx, pxlo)? {
			return Some(Outcome::Decline);
		}
		let dst_rect = read_rect(ctx, prcl_dst)?;
		let src_rect = read_rect(ctx, prcl_src)?;
		let dw = dst_rect.2.checked_sub(dst_rect.0)?;
		let dh = dst_rect.3.checked_sub(dst_rect.1)?;
		let sw = src_rect.2.checked_sub(src_rect.0)?;
		let sh = src_rect.3.checked_sub(src_rect.1)?;
		if dw <= 0 || dh <= 0 || sw <= 0 || sh <= 0 {
			return Some(Outcome::Decline);
		}
		if dw == sw && dh == sh {
			return self.copy_bits_impl(ctx, ti, pso_dst, pso_src, pco, pxlo, prcl_dst, prcl_src, 11);
		}
		if mode != COLORONCOLOR || pco != 0 && ctx.read_fixed::<0x18>(pco)?[0x14] != DC_TRIVIAL {
			return Some(Outcome::Decline);
		}
		let dst_info = read_surf_info(ctx, pso_dst)?;
		let src_info = read_surf_info(ctx, pso_src)?;
		if dst_info.fmt != BMF_32BPP || src_info.fmt != BMF_32BPP {
			return Some(Outcome::Decline);
		}
		if !rect_in_surf(dst_rect, &dst_info) || !rect_in_surf(src_rect, &src_info) {
			return Some(Outcome::Decline);
		}
		let src_row_bytes = (sw as usize).checked_mul(4)?;
		let dst_row_bytes = (dw as usize).checked_mul(4)?;
		let sh_u = sh as usize;
		let dh_u = dh as usize;
		let src_total = src_row_bytes.checked_mul(sh_u)?;
		let dst_total = dst_row_bytes.checked_mul(dh_u)?;
		if src_total as u64 > MAX_BLIT_BYTES || dst_total as u64 > MAX_BLIT_BYTES {
			return Some(Outcome::Decline);
		}
		let src0 = src_info.scan0 as i64 + src_rect.0 as i64 * 4 + src_rect.1 as i64 * src_info.delta;
		let dst0 = dst_info.scan0 as i64 + dst_rect.0 as i64 * 4 + dst_rect.1 as i64 * dst_info.delta;

		self.scratch.src_buf.resize(src_total, 0);
		self.scratch.dst_buf.resize(dst_total, 0);
		self.scratch.rows_meta.clear();
		self.scratch.rows_meta.reserve(dh_u);

		for y in 0..sh_u {
			let sv = row_va(src0, src_info.delta, y as i64, src_row_bytes)?;
			ctx.read_into(sv, &mut self.scratch.src_buf[y * src_row_bytes..(y + 1) * src_row_bytes], &mut self.scratch.chunks)?;
		}
		for y in 0..dh_u {
			self.scratch.rows_meta.push((row_va(dst0, dst_info.delta, y as i64, dst_row_bytes)?, dst_row_bytes));
		}

		let (xres, yres, depth, _, _, _) = ctx.hw.svga.active_geometry();
		let is_full_lfb_wallpaper = !self.diff
			&& depth == 32
			&& dst_rect == (0, 0, xres as i32, yres as i32)
			&& (dw as u64) * (dh as u64) >= 200_000
			&& (sw as u64) * (sh as u64) <= 4096 * 4096
			&& Self::map_lfb_rect(ctx, &dst_info, dst_rect.0, dst_rect.1, dw, dh).is_some();
		let mut used_cache = false;
		let mut wallpaper_hash = 0u64;
		if is_full_lfb_wallpaper {
			wallpaper_hash = crate::svga::hash_bytes(0, &self.scratch.src_buf[..src_total]);
			if let Some(cache) = self.wallpaper_cache.as_ref()
				&& cache.src_hash == wallpaper_hash
				&& cache.sw == sw as u32
				&& cache.sh == sh as u32
				&& cache.dw == dw as u32
				&& cache.dh == dh as u32
				&& cache.stretched.len() == dst_total
			{
				self.scratch.dst_buf[..dst_total].copy_from_slice(&cache.stretched);
				used_cache = true;
			}
		}
		if !used_cache {
			stretch_nearest_32_block(
				&mut self.scratch.dst_buf[..dst_total],
				&self.scratch.src_buf[..src_total],
				dw as usize,
				dh_u,
				sw as usize,
				sh_u,
			);
			if is_full_lfb_wallpaper {
				self.wallpaper_cache = Some(WallpaperStretchCache {
					src_hash: wallpaper_hash,
					sw: sw as u32,
					sh: sh as u32,
					dw: dw as u32,
					dh: dh as u32,
					stretched: self.scratch.dst_buf[..dst_total].to_vec(),
				});
			}
		}

		if self.diff {
			let rows = self.scratch.rows_meta.clone();
			let expected = self.scratch.dst_buf[..dst_total].to_vec();
			return self.begin_diff(ctx, ti, rows, expected, format!("stretch {}x{}->{}x{}", sw, sh, dw, dh));
		}
		self.scratch.flat_dst_chunks.clear();
		self.scratch.dst_row_ranges.clear();
		self.scratch.dst_row_ranges.reserve(self.scratch.rows_meta.len());
		for &(va, len) in &self.scratch.rows_meta {
			let range = ctx.append_chunks_into(va, len, true, &mut self.scratch.flat_dst_chunks)?;
			self.scratch.dst_row_ranges.push(range);
		}
		for (y, (&(_, len), &(start, end))) in self.scratch.rows_meta.iter().zip(&self.scratch.dst_row_ranges).enumerate() {
			ctx.write_pretranslated(&self.scratch.dst_buf[y * len..(y + 1) * len], &self.scratch.flat_dst_chunks[start..end])?;
		}
		let limits = Self::svga_gpu_limits(ctx.hw);
		let src_fb = Self::map_lfb_rect(ctx, &src_info, src_rect.0, src_rect.1, sw, sh);
		let dst_fb = Self::map_lfb_rect(ctx, &dst_info, dst_rect.0, dst_rect.1, dw, dh);
		if let (Some(limits), Some((sx_fb, sy_fb)), Some((dx_fb, dy_fb))) = (limits, src_fb, dst_fb) {
			let _ = self.gpu_ring.push(
				GpuCmd2d::stretch_blit(sx_fb, sy_fb, sw as u32, sh as u32, dx_fb, dy_fb, dw as u32, dh as u32),
				&limits,
			);
		}
		ctx.ret(1, 11)?;
		Some(Outcome::Return)
	}

	/// `EngGradientFill(psoDest, pco, pxlo, pVertex, nVertex, pMesh, nMesh, prclExtents,
	/// pptlDitherOrg, ulMode)` (10 stdcall args). Handles 32bpp `GRADIENT_FILL_RECT_H` and `_V`.
	fn eng_gradient_fill(&mut self, ctx: &mut Ctx, ti: usize) -> Option<Outcome> {
		let pso_dst = ctx.arg(0)?;
		let pco = ctx.arg(1)?;
		let pxlo = ctx.arg(2)?;
		let p_vert = ctx.arg(3)?;
		let n_vert = ctx.arg(4)?;
		let p_mesh = ctx.arg(5)?;
		let n_mesh = ctx.arg(6)?;
		let mode = ctx.arg(9)?;
		if pso_dst == 0 || p_vert == 0 || p_mesh == 0 || n_vert == 0 || n_mesh == 0 {
			return Some(Outcome::Decline);
		}
		if n_vert > MAX_GRADIENT_VERTS || n_mesh > MAX_GRADIENT_MESHES {
			return Some(Outcome::Decline);
		}
		if mode != GRADIENT_FILL_RECT_H && mode != GRADIENT_FILL_RECT_V {
			return Some(Outcome::Decline);
		}
		if !is_xlate_trivial(ctx, pxlo)? {
			return Some(Outcome::Decline);
		}
		let dst_info = read_surf_info(ctx, pso_dst)?;
		if dst_info.fmt != BMF_32BPP {
			return Some(Outcome::Decline);
		}
		// Read all vertices and meshes up front before touching guest memory.
		let mut verts = Vec::with_capacity(n_vert as usize);
		for i in 0..n_vert {
			let va = p_vert.checked_add(i.checked_mul(16)?)?;
			let b = ctx.read_fixed::<16>(va)?;
			verts.push((
				i32_of(rd32(&b, 0)),
				i32_of(rd32(&b, 4)),
				rd16(&b, 8) as i64,
				rd16(&b, 10) as i64,
				rd16(&b, 12) as i64,
			));
		}
		let mut rects = Vec::with_capacity(n_mesh as usize);
		let mut total_bytes: u64 = 0;
		self.scratch.flat_dst_chunks.clear();
		self.scratch.dst_row_ranges.clear();
		for i in 0..n_mesh {
			let va = p_mesh.checked_add(i.checked_mul(8)?)?;
			let b = ctx.read_fixed::<8>(va)?;
			let ul = rd32(&b, 0) as usize;
			let lr = rd32(&b, 4) as usize;
			if ul >= verts.len() || lr >= verts.len() {
				return Some(Outcome::Decline);
			}
			let v0 = verts[ul];
			let v1 = verts[lr];
			let raw = (v0.0.min(v1.0), v0.1.min(v1.1), v0.0.max(v1.0), v0.1.max(v1.1));
			let Some(clipped) = clip_rect(ctx, pco, raw)? else { continue };
			let cx = clipped.2.checked_sub(clipped.0)?;
			let cy = clipped.3.checked_sub(clipped.1)?;
			if cx <= 0 || cy <= 0 {
				continue;
			}
			if !rect_in_surf(clipped, &dst_info) {
				return Some(Outcome::Decline);
			}
			let rb = (cx as u64).checked_mul(4)?.checked_mul(cy as u64)?;
			total_bytes = total_bytes.checked_add(rb)?;
			if total_bytes > MAX_BLIT_BYTES {
				return Some(Outcome::Decline);
			}
			// Translate every destination page once before writing any pixel.
			let dst0 = dst_info.scan0 as i64 + clipped.0 as i64 * 4 + clipped.1 as i64 * dst_info.delta;
			let n = cx as usize * 4;
			let row_range_start = self.scratch.dst_row_ranges.len();
			for y in 0..cy as i64 {
				let range = ctx.append_chunks_into(row_va(dst0, dst_info.delta, y, n)?, n, true, &mut self.scratch.flat_dst_chunks)?;
				self.scratch.dst_row_ranges.push(range);
			}
			rects.push((clipped, v0, v1, row_range_start));
		}

		if self.diff {
			let mut rows = Vec::new();
			let mut expected = Vec::with_capacity(total_bytes as usize);
			for &(clipped, v0, v1, _) in &rects {
				let n = (clipped.2 - clipped.0) as usize * 4;
				let cy_u = (clipped.3 - clipped.1) as usize;
				let dst0 = dst_info.scan0 as i64 + clipped.0 as i64 * 4 + clipped.1 as i64 * dst_info.delta;
				let mut block = vec![0u8; n * cy_u];
				render_gradient_rect(&mut block, n, cy_u, clipped, v0, v1, mode == GRADIENT_FILL_RECT_V);
				for y in 0..cy_u {
					rows.push((row_va(dst0, dst_info.delta, y as i64, n)?, n));
				}
				expected.extend_from_slice(&block);
			}
			return self.begin_diff(ctx, ti, rows, expected, format!("grad nMesh={} mode={}", n_mesh, mode));
		}

		for &(clipped, v0, v1, row_range_start) in &rects {
			let n = (clipped.2 - clipped.0) as usize * 4;
			let cy_u = (clipped.3 - clipped.1) as usize;
			let row_ranges = &self.scratch.dst_row_ranges[row_range_start..row_range_start + cy_u];
			self.scratch.row_buf.resize(n, 0);
			if mode == GRADIENT_FILL_RECT_V {
				let y0 = v0.1.min(v1.1) as i64;
				let span = (v1.1 as i64 - v0.1 as i64).abs().max(1);
				let (c0, c1) = if v0.1 <= v1.1 { (v0, v1) } else { (v1, v0) };
				for (y, &(start, end)) in row_ranges.iter().enumerate() {
					let pos = (clipped.1 as i64 + y as i64 - y0).clamp(0, span);
					let color = lerp_gradient_bgra(c0, c1, pos, span);
					fill_u32_row(&mut self.scratch.row_buf[..n], color.to_le_bytes());
					ctx.write_pretranslated(&self.scratch.row_buf[..n], &self.scratch.flat_dst_chunks[start..end])?;
				}
			} else {
				let x0 = v0.0.min(v1.0) as i64;
				let span = (v1.0 as i64 - v0.0 as i64).abs().max(1);
				let (c0, c1) = if v0.0 <= v1.0 { (v0, v1) } else { (v1, v0) };
				for x in 0..(n / 4) {
					let pos = (clipped.0 as i64 + x as i64 - x0).clamp(0, span);
					let color = lerp_gradient_bgra(c0, c1, pos, span);
					self.scratch.row_buf[x * 4..x * 4 + 4].copy_from_slice(&color.to_le_bytes());
				}
				for &(start, end) in row_ranges {
					ctx.write_pretranslated(&self.scratch.row_buf[..n], &self.scratch.flat_dst_chunks[start..end])?;
				}
			}
		}
		ctx.ret(1, 10)?;
		Some(Outcome::Return)
	}

	// -------------------------------------------------------------------------------------
	// differential mode
	// -------------------------------------------------------------------------------------

	/// Lets the guest code run after the host computed `expected` for `rows`, and compares when
	/// it returns: the return address goes to a return trap in the five padding bytes in front
	/// of the function (every hot patchable win32k function has them).
	fn begin_diff(&mut self, ctx: &mut Ctx, ti: usize, rows: Vec<(u32, usize)>, expected: Vec<u8>, note: String) -> Option<Outcome> {
		let target = self.traps[ti].target;
		if self.pending.len() >= 64 {
			// Skip patching return address when diff ring is full so late returns cannot orphan a trap and #UD.
			return Some(Outcome::Decline);
		}
		let Some(rt) = self.return_trap(ctx, ti) else { return Some(Outcome::Decline) };
		let esp = ctx.cpu.gpr[4] as u32;
		let sp_va = ctx.stack_va(0)?;
		let return_to = ctx.u32(sp_va)?;
		ctx.write(sp_va, &self.traps[rt].va.to_le_bytes())?;
		self.pending.push(PendingDiff { target, rows, expected, return_to, esp_after: esp.wrapping_add(4 + 4 * TARGETS[target].args), note });
		Some(Outcome::Decline)
	}

	fn return_trap(&mut self, ctx: &mut Ctx, ti: usize) -> Option<usize> {
		let target = self.traps[ti].target;
		if let Some(&rt) = self.return_traps.get(&target) {
			return if self.traps[rt].active { Some(rt) } else { None };
		}
		let va = self.traps[ti].va.checked_sub(5)?;
		let pad = ctx.read(va, 3)?;
		if pad != [0x90, 0x90, 0x90] && pad != [0xcc, 0xcc, 0xcc] {
			return None;
		}
		let paging = paging_of(ctx.cpu, ctx.cpu.sys.cr3);
		let rt = self.install(ctx.hw, paging, va, target, true, [0, 0], &pad)?;
		self.return_traps.insert(target, rt);
		Some(rt)
	}

	fn diff_return(&mut self, ctx: &mut Ctx, _rt: usize) -> bool {
		let esp = ctx.cpu.gpr[4] as u32;
		let Some(idx) = self.pending.iter().position(|p| p.esp_after == esp) else { return false };
		let p = self.pending.remove(idx);
		let mut off = 0;
		let mut bad = None;
		for &(va, len) in &p.rows {
			let Some(got) = ctx.read(va, len) else {
				bad = Some(off);
				break;
			};
			if let Some(k) = (0..len).find(|&k| got[k] != p.expected[off + k]) {
				bad = Some(off + k);
				break;
			}
			off += len;
		}
		let st = &mut self.states[p.target];
		st.diff_checks += 1;
		if let Some(b) = bad {
			st.diff_mismatches += 1;
			self.log.push(format!("win32k HRT diff: {} differs at byte {} ({}); trap disabled", TARGETS[p.target].name, b, p.note));
			let name = TARGETS[p.target].name;
			self.set_trap_enabled(ctx.hw, name, false);
		}
		ctx.cpu.rip = p.return_to as u64;
		true
	}
}

// -----------------------------------------------------------------------------------------
// GDI geometry guards and SIMD128 / rayon pixel kernels
// -----------------------------------------------------------------------------------------

struct SurfInfo {
	cx: i32,
	cy: i32,
	scan0: u32,
	delta: i64,
	fmt: u32,
	bpp_bytes: usize,
}

#[inline]
fn row_va(base: i64, delta: i64, y: i64, len: usize) -> Option<u32> {
	let addr = base.checked_add(y.checked_mul(delta)?)?;
	let end = addr.checked_add(len as i64)?;
	if addr < 0 || end > u32::MAX as i64 + 1 {
		return None;
	}
	Some(addr as u32)
}

/// Copies `dst.len()` bytes of 32bpp pixels from `src` starting at pixel `start_px`, wrapping to
/// index 0 whenever the end of `src` is reached (matches 0xbf816f3b..0xbf816f60).
fn fill_wrapped_s32_row(src: &[u8], dst: &mut [u8], start_px: usize) {
	let src_len = src.len();
	if src_len == 0 || dst.is_empty() {
		return;
	}
	let mut src_off = (start_px * 4) % src_len;
	let mut written = 0usize;
	while written < dst.len() {
		let take = (src_len - src_off).min(dst.len() - written);
		dst[written..written + take].copy_from_slice(&src[src_off..src_off + take]);
		written += take;
		src_off = 0;
	}
}

/// Scales 32bpp pixels using the exact 0.32 fixed-point DDA accumulator from 0xbf817225..0xbf817243.
fn scale_dda_s32_row(
	src: &[u8],
	dst: &mut [u8],
	mut rel_idx: i64,
	frac: u32,
	d_frac: u32,
	d_int: i32,
) -> Option<()> {
	let src_px = (src.len() / 4) as i64;
	let mut acc = frac as u64;
	let step_frac = d_frac as u64;
	let step_int = d_int as i64;
	for out in dst.chunks_exact_mut(4) {
		if rel_idx < 0 || rel_idx >= src_px {
			return None;
		}
		let off = (rel_idx as usize) * 4;
		out.copy_from_slice(&src[off..off + 4]);
		let next = acc + step_frac;
		let carry = (next >> 32) as i64;
		acc = next & 0xffff_ffff;
		rel_idx = rel_idx.checked_add(step_int + carry)?;
	}
	Some(())
}

fn read_surf_info(ctx: &mut Ctx, so: u32) -> Option<SurfInfo> {
	let b = ctx.read_fixed::<0x34>(so)?;
	let i_type = rd16(&b, 0x30);
	if i_type != STYPE_BITMAP {
		return None;
	}
	let cx = i32_of(rd32(&b, 0x10));
	let cy = i32_of(rd32(&b, 0x14));
	let scan0 = rd32(&b, 0x20);
	let delta = i32_of(rd32(&b, 0x24)) as i64;
	let fmt = rd32(&b, 0x2c);
	if cx <= 0 || cy <= 0 || cx > 0x10000 || cy > 0x10000 || scan0 == 0 || delta == 0 {
		return None;
	}
	let bpp_bytes = match fmt {
		BMF_8BPP => 1,
		BMF_16BPP => 2,
		BMF_24BPP => 3,
		BMF_32BPP => 4,
		_ => return None,
	};
	let min_stride = (cx as usize).checked_mul(bpp_bytes)?;
	if (delta.unsigned_abs() as usize) < min_stride {
		return None;
	}
	Some(SurfInfo { cx, cy, scan0, delta, fmt, bpp_bytes })
}

/// Like `read_surf_info`, but also accepts `BMF_1BPP` monochrome bitmaps (`bpp_bytes = 0`).
fn read_surf_info_ex(ctx: &mut Ctx, so: u32) -> Option<SurfInfo> {
	let b = ctx.read_fixed::<0x34>(so)?;
	let i_type = rd16(&b, 0x30);
	if i_type != STYPE_BITMAP {
		return None;
	}
	let cx = i32_of(rd32(&b, 0x10));
	let cy = i32_of(rd32(&b, 0x14));
	let scan0 = rd32(&b, 0x20);
	let delta = i32_of(rd32(&b, 0x24)) as i64;
	let fmt = rd32(&b, 0x2c);
	if cx <= 0 || cy <= 0 || cx > 0x10000 || cy > 0x10000 || scan0 == 0 || delta == 0 {
		return None;
	}
	let (bpp_bytes, min_stride) = match fmt {
		BMF_1BPP => (0, (cx as usize).div_ceil(8)),
		BMF_4BPP => (0, (cx as usize).div_ceil(2)),
		BMF_8BPP => (1, cx as usize),
		BMF_16BPP => (2, (cx as usize).checked_mul(2)?),
		BMF_24BPP => (3, (cx as usize).checked_mul(3)?),
		BMF_32BPP => (4, (cx as usize).checked_mul(4)?),
		_ => return None,
	};
	if (delta.unsigned_abs() as usize) < min_stride {
		return None;
	}
	Some(SurfInfo { cx, cy, scan0, delta, fmt, bpp_bytes })
}

fn is_xlate_trivial(ctx: &mut Ctx, pxlo: u32) -> Option<bool> {
	if pxlo == 0 {
		return Some(true);
	}
	let fl = ctx.u32(pxlo.checked_add(4)?)?;
	Some(fl & XO_TRIVIAL != 0)
}

fn read_rect(ctx: &mut Ctx, va: u32) -> Option<(i32, i32, i32, i32)> {
	let b = ctx.read_fixed::<16>(va)?;
	Some((i32_of(rd32(&b, 0)), i32_of(rd32(&b, 4)), i32_of(rd32(&b, 8)), i32_of(rd32(&b, 12))))
}

fn read_point(ctx: &mut Ctx, va: u32) -> Option<(i32, i32)> {
	let b = ctx.read_fixed::<8>(va)?;
	Some((i32_of(rd32(&b, 0)), i32_of(rd32(&b, 4))))
}

/// Returns `None` to decline (unmapped or complex clip), `Some(None)` when clipped empty, or
/// `Some(Some(rect))` with the intersected bounds.
fn clip_rect(ctx: &mut Ctx, pco: u32, rect: (i32, i32, i32, i32)) -> Option<Option<(i32, i32, i32, i32)>> {
	if pco == 0 {
		return Some(Some(rect));
	}
	let b = ctx.read_fixed::<0x18>(pco)?;
	match b[0x14] {
		DC_TRIVIAL => Some(Some(rect)),
		DC_RECT => {
			let l = rect.0.max(i32_of(rd32(&b, 4)));
			let t = rect.1.max(i32_of(rd32(&b, 8)));
			let r = rect.2.min(i32_of(rd32(&b, 12)));
			let bt = rect.3.min(i32_of(rd32(&b, 16)));
			if l >= r || t >= bt {
				Some(None)
			} else {
				Some(Some((l, t, r, bt)))
			}
		}
		_ => None,
	}
}

#[inline]
fn rect_in_surf(r: (i32, i32, i32, i32), s: &SurfInfo) -> bool {
	r.0 >= 0 && r.1 >= 0 && r.2 <= s.cx && r.3 <= s.cy && r.0 < r.2 && r.1 < r.3
}

#[cfg(any(not(target_arch = "wasm32"), target_feature = "atomics"))]
#[inline]
fn use_parallel(pixels: usize) -> bool {
	pixels >= MIN_PARALLEL_BLIT_PIXELS && rayon::current_num_threads() > 1
}

#[cfg(all(target_arch = "wasm32", not(target_feature = "atomics")))]
#[allow(dead_code)]
#[inline]
fn use_parallel(_pixels: usize) -> bool {
	false
}

/// Exact integer `(x + 127) / 255` for all `x` in `0..=65025`.
#[inline]
fn div255_round(x: u32) -> u8 {
	let t = x + 128;
	((t + (t >> 8)) >> 8) as u8
}

fn fill_u32_row(dst: &mut [u8], color_le: [u8; 4]) {
	#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
	{
		use core::arch::wasm32::{u32x4_splat, v128, v128_store};
		let v = u32x4_splat(u32::from_le_bytes(color_le));
		let mut chunks = dst.chunks_exact_mut(16);
		for c in &mut chunks {
			// SAFETY: chunks_exact_mut(16) guarantees 16 writable bytes and v128_store allows unaligned wasm32 writes.
			unsafe { v128_store(c.as_mut_ptr() as *mut v128, v) };
		}
		for p in chunks.into_remainder().chunks_exact_mut(4) {
			p.copy_from_slice(&color_le);
		}
		return;
	}
	#[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
	{
		let px = u32::from_le_bytes(color_le);
		let pair = ((px as u64) | ((px as u64) << 32)).to_le_bytes();
		let mut qchunks = dst.chunks_exact_mut(8);
		for c in &mut qchunks {
			c.copy_from_slice(&pair);
		}
		for p in qchunks.into_remainder().chunks_exact_mut(4) {
			p.copy_from_slice(&color_le);
		}
	}
}

fn fill_u32_block(dst: &mut [u8], row_bytes: usize, rows: usize, color_le: [u8; 4]) {
	let pixels = (row_bytes / 4) * rows;
	#[cfg(any(not(target_arch = "wasm32"), target_feature = "atomics"))]
	if use_parallel(pixels) && row_bytes > 0 {
		use rayon::prelude::*;
		dst.par_chunks_mut(row_bytes * BLIT_BAND_ROWS).for_each(|band| {
			for row in band.chunks_mut(row_bytes) {
				fill_u32_row(row, color_le);
			}
		});
		return;
	}
	let _ = pixels;
	for row in dst.chunks_mut(row_bytes) {
		fill_u32_row(row, color_le);
	}
}

fn expand_s1d32_row(dst: &mut [u8], bits: &[u8], ix: usize, uf: [u8; 4], ub: [u8; 4], transparent: bool) {
	let cx = dst.len() / 4;
	let uf_u32 = u32::from_le_bytes(uf);
	let ub_u32 = u32::from_le_bytes(ub);
	let mut i = 0usize;

	#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
	{
		use core::arch::wasm32::{i32x4_ne, u32x4, u32x4_splat, v128, v128_and, v128_bitselect, v128_load, v128_store};
		let v_uf = u32x4_splat(uf_u32);
		let v_ub = u32x4_splat(ub_u32);
		let v_zero = u32x4_splat(0);
		let v_bit_mask = u32x4(8, 4, 2, 1);

		// Align up to a nibble boundary (4 pixels) relative to the bit offset.
		while i < cx && ((ix + i) & 3) != 0 {
			let b = ix + i;
			let set = (bits[b >> 3] >> (7 - (b & 7))) & 1 == 1;
			if !transparent || set {
				dst[i * 4..i * 4 + 4].copy_from_slice(if set { &uf } else { &ub });
			}
			i += 1;
		}
		while i + 4 <= cx {
			let b = ix + i;
			let byte = bits[b >> 3];
			let nibble = if (b & 7) == 0 { byte >> 4 } else { byte & 0x0f };
			if transparent && nibble == 0 {
				i += 4;
				continue;
			}
			let mask = i32x4_ne(v128_and(u32x4_splat(nibble as u32), v_bit_mask), v_zero);
			let dptr = &mut dst[i * 4..i * 4 + 16];
			if transparent {
				// SAFETY: dptr is 16 bytes; v128_load/v128_store permit unaligned wasm32 accesses.
				unsafe {
					let cur = v128_load(dptr.as_ptr() as *const v128);
					v128_store(dptr.as_mut_ptr() as *mut v128, v128_bitselect(v_uf, cur, mask));
				}
			} else {
				// SAFETY: dptr is 16 bytes; v128_store permits unaligned wasm32 accesses.
				unsafe {
					v128_store(dptr.as_mut_ptr() as *mut v128, v128_bitselect(v_uf, v_ub, mask));
				}
			}
			i += 4;
		}
	}

	// Native/scalar byte-at-a-time fast path when bit-aligned.
	if i < cx {
		while i < cx && ((ix + i) & 7) != 0 {
			let b = ix + i;
			let set = (bits[b >> 3] >> (7 - (b & 7))) & 1 == 1;
			if !transparent || set {
				dst[i * 4..i * 4 + 4].copy_from_slice(if set { &uf } else { &ub });
			}
			i += 1;
		}
		while i + 8 <= cx {
			let byte = bits[(ix + i) >> 3];
			if byte == 0 {
				if !transparent {
					fill_u32_row(&mut dst[i * 4..i * 4 + 32], ub);
				}
			} else if byte == 0xff {
				fill_u32_row(&mut dst[i * 4..i * 4 + 32], uf);
			} else {
				for k in 0..8 {
					let set = (byte >> (7 - k)) & 1 == 1;
					if !transparent || set {
						let p = (i + k) * 4;
						dst[p..p + 4].copy_from_slice(if set { &uf } else { &ub });
					}
				}
			}
			i += 8;
		}
		while i < cx {
			let b = ix + i;
			let set = (bits[b >> 3] >> (7 - (b & 7))) & 1 == 1;
			if !transparent || set {
				dst[i * 4..i * 4 + 4].copy_from_slice(if set { &uf } else { &ub });
			}
			i += 1;
		}
	}
	let _ = (uf_u32, ub_u32);
}

#[allow(clippy::too_many_arguments)]
fn expand_s1d32_block(dst: &mut [u8], src: &[u8], dst_stride: usize, src_stride: usize, rows: usize, ix: usize, uf: [u8; 4], ub: [u8; 4], transparent: bool) {
	let pixels = (dst_stride / 4) * rows;
	#[cfg(any(not(target_arch = "wasm32"), target_feature = "atomics"))]
	if use_parallel(pixels) && dst_stride > 0 && src_stride > 0 {
		use rayon::prelude::*;
		dst.par_chunks_mut(dst_stride * BLIT_BAND_ROWS)
			.zip(src.par_chunks(src_stride * BLIT_BAND_ROWS))
			.for_each(|(dband, sband)| {
				for (drow, srow) in dband.chunks_mut(dst_stride).zip(sband.chunks(src_stride)) {
					expand_s1d32_row(drow, srow, ix, uf, ub, transparent);
				}
			});
		return;
	}
	let _ = pixels;
	for (drow, srow) in dst.chunks_mut(dst_stride).zip(src.chunks(src_stride)) {
		expand_s1d32_row(drow, srow, ix, uf, ub, transparent);
	}
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "sse2")]
unsafe fn transparent_blt_row_32_sse2(dst: &mut [u8], src: &[u8], trans_color: u32) {
	use std::arch::x86_64::*;
	let key = _mm_set1_epi32(trans_color as i32);
	let mut dchunks = dst.chunks_exact_mut(16);
	let mut schunks = src.chunks_exact(16);
	for (d, s) in (&mut dchunks).zip(&mut schunks) {
		// SAFETY: chunks_exact(16) guarantees 16 readable/writable bytes; SSE2 unaligned ops are safe.
		unsafe {
			let sv = _mm_loadu_si128(s.as_ptr() as *const __m128i);
			let dv = _mm_loadu_si128(d.as_ptr() as *const __m128i);
			let eq = _mm_cmpeq_epi32(sv, key);
			let out = _mm_or_si128(_mm_and_si128(eq, dv), _mm_andnot_si128(eq, sv));
			_mm_storeu_si128(d.as_mut_ptr() as *mut __m128i, out);
		}
	}
	for (d, s) in dchunks.into_remainder().chunks_exact_mut(4).zip(schunks.remainder().chunks_exact(4)) {
		if u32::from_le_bytes([s[0], s[1], s[2], s[3]]) != trans_color {
			d.copy_from_slice(s);
		}
	}
}

fn transparent_blt_row_32(dst: &mut [u8], src: &[u8], trans_color: u32) {
	#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
	{
		use core::arch::wasm32::{i32x4_eq, u32x4_splat, v128, v128_bitselect, v128_load, v128_store};
		let key = u32x4_splat(trans_color);
		let mut dchunks = dst.chunks_exact_mut(16);
		let mut schunks = src.chunks_exact(16);
		for (d, s) in (&mut dchunks).zip(&mut schunks) {
			// SAFETY: chunks_exact guarantees 16 bytes; v128_load/v128_store allow unaligned wasm32 accesses.
			unsafe {
				let sv = v128_load(s.as_ptr() as *const v128);
				let dv = v128_load(d.as_ptr() as *const v128);
				let eq = i32x4_eq(sv, key);
				v128_store(d.as_mut_ptr() as *mut v128, v128_bitselect(dv, sv, eq));
			}
		}
		for (d, s) in dchunks.into_remainder().chunks_exact_mut(4).zip(schunks.remainder().chunks_exact(4)) {
			if u32::from_le_bytes([s[0], s[1], s[2], s[3]]) != trans_color {
				d.copy_from_slice(s);
			}
		}
		return;
	}
	#[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
	{
		#[cfg(target_arch = "x86_64")]
		{
			// SAFETY: SSE2 is baseline on x86_64.
			unsafe { transparent_blt_row_32_sse2(dst, src, trans_color) };
			return;
		}
		#[cfg(not(target_arch = "x86_64"))]
		for (d, s) in dst.chunks_exact_mut(4).zip(src.chunks_exact(4)) {
			if u32::from_le_bytes([s[0], s[1], s[2], s[3]]) != trans_color {
				d.copy_from_slice(s);
			}
		}
	}
}

fn transparent_blt_block(dst: &mut [u8], src: &[u8], row_bytes: usize, rows: usize, trans_color: u32) {
	let pixels = (row_bytes / 4) * rows;
	#[cfg(any(not(target_arch = "wasm32"), target_feature = "atomics"))]
	if use_parallel(pixels) && row_bytes > 0 {
		use rayon::prelude::*;
		dst.par_chunks_mut(row_bytes * BLIT_BAND_ROWS)
			.zip(src.par_chunks(row_bytes * BLIT_BAND_ROWS))
			.for_each(|(dband, sband)| {
				for (drow, srow) in dband.chunks_mut(row_bytes).zip(sband.chunks(row_bytes)) {
					transparent_blt_row_32(drow, srow, trans_color);
				}
			});
		return;
	}
	let _ = pixels;
	for (drow, srow) in dst.chunks_mut(row_bytes).zip(src.chunks(row_bytes)) {
		transparent_blt_row_32(drow, srow, trans_color);
	}
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "sse2")]
unsafe fn alpha_blend_const_row_sse2(dst: &mut [u8], src: &[u8], sca: u8, inv: u8) {
	use std::arch::x86_64::*;
	let zero = _mm_setzero_si128();
	let va = _mm_set1_epi16(sca as i16);
	let vinv = _mm_set1_epi16(inv as i16);
	let v128 = _mm_set1_epi16(128);
	let mut dchunks = dst.chunks_exact_mut(8);
	let mut schunks = src.chunks_exact(8);
	for (d, s) in (&mut dchunks).zip(&mut schunks) {
		// SAFETY: chunks_exact(8) guarantees 8 bytes; loadl_epi64/storel_epi64 handle unaligned accesses.
		unsafe {
			let sv = _mm_loadl_epi64(s.as_ptr() as *const __m128i);
			let dv = _mm_loadl_epi64(d.as_ptr() as *const __m128i);
			let sv16 = _mm_mullo_epi16(_mm_unpacklo_epi8(sv, zero), va);
			let dv16 = _mm_mullo_epi16(_mm_unpacklo_epi8(dv, zero), vinv);
			let sum = _mm_add_epi16(_mm_add_epi16(sv16, dv16), v128);
			let out16 = _mm_srli_epi16(_mm_add_epi16(sum, _mm_srli_epi16(sum, 8)), 8);
			let out8 = _mm_packus_epi16(out16, zero);
			_mm_storel_epi64(d.as_mut_ptr() as *mut __m128i, out8);
		}
	}
	let a = sca as u32;
	let inv_u = inv as u32;
	for (d, s) in dchunks.into_remainder().iter_mut().zip(schunks.remainder().iter()) {
		*d = div255_round(*s as u32 * a + *d as u32 * inv_u);
	}
}

fn alpha_blend_row_32(dst: &mut [u8], src: &[u8], sca: u8, per_pixel_alpha: bool) {
	if !per_pixel_alpha {
		if sca == 255 {
			dst.copy_from_slice(src);
			return;
		}
		if sca == 0 {
			return;
		}
		let a = sca as u32;
		let inv = 255 - a;
		#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
		{
			use core::arch::wasm32::{u16x8_add, u16x8_extmul_low_u8x16, u16x8_shr, u16x8_splat, u8x16_narrow_i16x8, u8x16_splat, v128, v128_load64_zero, v128_store64_lane};
			let va = u8x16_splat(sca);
			let vinv = u8x16_splat(inv as u8);
			let v128 = u16x8_splat(128);
			let mut dchunks = dst.chunks_exact_mut(8);
			let mut schunks = src.chunks_exact(8);
			for (d, s) in (&mut dchunks).zip(&mut schunks) {
				// SAFETY: chunks_exact(8) guarantees 8 bytes; v128_load64_zero/v128_store64_lane handle unaligned wasm32 accesses.
				unsafe {
					let sv = v128_load64_zero(s.as_ptr() as *const u64);
					let dv = v128_load64_zero(d.as_ptr() as *const u64);
					let sv16 = u16x8_extmul_low_u8x16(sv, va);
					let dv16 = u16x8_extmul_low_u8x16(dv, vinv);
					let sum = u16x8_add(u16x8_add(sv16, dv16), v128);
					let out16 = u16x8_shr(u16x8_add(sum, u16x8_shr(sum, 8)), 8);
					let out8: v128 = u8x16_narrow_i16x8(out16, out16);
					v128_store64_lane::<0>(out8, d.as_mut_ptr() as *mut u64);
				}
			}
			for (d, s) in dchunks.into_remainder().iter_mut().zip(schunks.remainder().iter()) {
				*d = div255_round(*s as u32 * a + *d as u32 * inv);
			}
			return;
		}
		#[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
		{
			#[cfg(target_arch = "x86_64")]
			{
				// SAFETY: SSE2 is baseline on x86_64.
				unsafe { alpha_blend_const_row_sse2(dst, src, sca, inv as u8) };
				return;
			}
			#[cfg(not(target_arch = "x86_64"))]
			{
				for (d, s) in dst.iter_mut().zip(src.iter()) {
					*d = div255_round(*s as u32 * a + *d as u32 * inv);
				}
				return;
			}
		}
	}

	if sca == 0 {
		return;
	}
	let sca_u = sca as u32;
	for (d, s) in dst.chunks_exact_mut(4).zip(src.chunks_exact(4)) {
		let (sb, sg, sr, sa) = if sca == 255 {
			(s[0] as u32, s[1] as u32, s[2] as u32, s[3] as u32)
		} else {
			(
				div255_round(s[0] as u32 * sca_u) as u32,
				div255_round(s[1] as u32 * sca_u) as u32,
				div255_round(s[2] as u32 * sca_u) as u32,
				div255_round(s[3] as u32 * sca_u) as u32,
			)
		};
		if sa == 255 {
			d[0] = sb as u8;
			d[1] = sg as u8;
			d[2] = sr as u8;
			d[3] = 255;
		} else if sa > 0 {
			let inv = 255 - sa;
			d[0] = sb.saturating_add(div255_round(d[0] as u32 * inv) as u32).min(255) as u8;
			d[1] = sg.saturating_add(div255_round(d[1] as u32 * inv) as u32).min(255) as u8;
			d[2] = sr.saturating_add(div255_round(d[2] as u32 * inv) as u32).min(255) as u8;
			d[3] = sa.saturating_add(div255_round(d[3] as u32 * inv) as u32).min(255) as u8;
		}
	}
}

fn alpha_blend_block(dst: &mut [u8], src: &[u8], row_bytes: usize, rows: usize, sca: u8, per_pixel_alpha: bool) {
	let pixels = (row_bytes / 4) * rows;
	#[cfg(any(not(target_arch = "wasm32"), target_feature = "atomics"))]
	if use_parallel(pixels) && row_bytes > 0 {
		use rayon::prelude::*;
		dst.par_chunks_mut(row_bytes * BLIT_BAND_ROWS)
			.zip(src.par_chunks(row_bytes * BLIT_BAND_ROWS))
			.for_each(|(dband, sband)| {
				for (drow, srow) in dband.chunks_mut(row_bytes).zip(sband.chunks(row_bytes)) {
					alpha_blend_row_32(drow, srow, sca, per_pixel_alpha);
				}
			});
		return;
	}
	let _ = pixels;
	for (drow, srow) in dst.chunks_mut(row_bytes).zip(src.chunks(row_bytes)) {
		alpha_blend_row_32(drow, srow, sca, per_pixel_alpha);
	}
}

fn stretch_nearest_32_block(dst: &mut [u8], src: &[u8], dw: usize, dh: usize, sw: usize, sh: usize) {
	let dst_row_bytes = dw * 4;
	let src_row_bytes = sw * 4;
	// Precompute source byte offsets once so inner rows avoid dw * dh 64-bit divisions.
	let x_map: Vec<usize> = (0..dw)
		.map(|dx| (((dx as u64) * (sw as u64) / (dw as u64)) as usize) * 4)
		.collect();
	let stretch_row = |dy: usize, drow: &mut [u8]| {
		let sy = ((dy as u64) * (sh as u64) / (dh as u64)) as usize;
		let srow = &src[sy * src_row_bytes..(sy + 1) * src_row_bytes];
		for (dp, &sx_off) in drow.chunks_exact_mut(4).zip(x_map.iter()) {
			dp.copy_from_slice(&srow[sx_off..sx_off + 4]);
		}
	};
	#[cfg(any(not(target_arch = "wasm32"), target_feature = "atomics"))]
	if use_parallel(dw * dh) && dst_row_bytes > 0 {
		use rayon::prelude::*;
		dst.par_chunks_mut(dst_row_bytes * BLIT_BAND_ROWS).enumerate().for_each(|(b, band)| {
			for (i, drow) in band.chunks_mut(dst_row_bytes).enumerate() {
				stretch_row(b * BLIT_BAND_ROWS + i, drow);
			}
		});
		return;
	}
	for (dy, drow) in dst.chunks_mut(dst_row_bytes).enumerate() {
		stretch_row(dy, drow);
	}
}

#[inline]
fn lerp_gradient_bgra(c0: (i32, i32, i64, i64, i64), c1: (i32, i32, i64, i64, i64), pos: i64, span: i64) -> u32 {
	let r = ((c0.2 + ((c1.2 - c0.2) * pos) / span) >> 8).clamp(0, 255) as u32;
	let g = ((c0.3 + ((c1.3 - c0.3) * pos) / span) >> 8).clamp(0, 255) as u32;
	let b = ((c0.4 + ((c1.4 - c0.4) * pos) / span) >> 8).clamp(0, 255) as u32;
	b | (g << 8) | (r << 16)
}

fn render_gradient_rect(dst: &mut [u8], row_bytes: usize, cy: usize, clipped: (i32, i32, i32, i32), v0: (i32, i32, i64, i64, i64), v1: (i32, i32, i64, i64, i64), vertical: bool) {
	if vertical {
		let y0 = v0.1.min(v1.1) as i64;
		let span = (v1.1 as i64 - v0.1 as i64).abs().max(1);
		let (c0, c1) = if v0.1 <= v1.1 { (v0, v1) } else { (v1, v0) };
		for y in 0..cy {
			let pos = (clipped.1 as i64 + y as i64 - y0).clamp(0, span);
			fill_u32_row(&mut dst[y * row_bytes..(y + 1) * row_bytes], lerp_gradient_bgra(c0, c1, pos, span).to_le_bytes());
		}
	} else {
		let x0 = v0.0.min(v1.0) as i64;
		let span = (v1.0 as i64 - v0.0 as i64).abs().max(1);
		let (c0, c1) = if v0.0 <= v1.0 { (v0, v1) } else { (v1, v0) };
		let w = row_bytes / 4;
		for x in 0..w {
			let pos = (clipped.0 as i64 + x as i64 - x0).clamp(0, span);
			let color = lerp_gradient_bgra(c0, c1, pos, span).to_le_bytes();
			dst[x * 4..x * 4 + 4].copy_from_slice(&color);
		}
		for y in 1..cy {
			dst.copy_within(0..row_bytes, y * row_bytes);
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn absolute_mouse_records_land_on_the_pixel() {
		for (w, h) in [(800u32, 600u32), (1024, 768), (1366, 768)] {
			for x in 0..w as i64 {
				let lx = (x * 65536 + w as i64 - 1) / w as i64;
				assert_eq!(lx * w as i64 >> 16, x);
			}
			let _ = h;
		}
		let mut hle = Win32kHle::default();
		hle.push_mouse(400, 300, 0, 0, 800, 600);
		hle.push_mouse(401, 300, 0, 0, 800, 600);
		hle.push_mouse(401, 300, 1, 0, 800, 600);
		hle.push_mouse(401, 300, 1, -120, 800, 600);
		assert_eq!(hle.mouse_queue.len(), 4);
		assert_eq!(hle.mouse_queue[1].flags, 1);
		assert_eq!(hle.mouse_queue[3].flags, MOUSE_WHEEL);
		assert_eq!(hle.mouse_queue[3].data as i16, -120);
		assert_eq!((hle.mouse_queue[0].x as i64 * 800) >> 16, 401);
	}

	#[test]
	fn keys_ring_once_per_batch() {
		let mut hle = Win32kHle::default();
		for b in [0x1e, 0x9e, 0xe0, 0x4d, 0xe0, 0xcd] {
			hle.push_scancode(b);
		}
		assert_eq!(hle.ring, vec![0x1e]);
		assert_eq!(hle.key_queue.len(), 4);
		assert_eq!(hle.key_queue[2].flags, KEY_E0);
		assert_eq!(hle.key_queue[3].flags, KEY_E0 | KEY_BREAK);
	}

	#[test]
	fn push_mouse_and_push_scancode_preserve_edges_at_cap() {
		let mut hle = Win32kHle::default();
		hle.push_mouse(100, 100, 1, 0, 800, 600); // left down
		hle.push_mouse(100, 100, 0, 0, 800, 600); // left up
		for i in 0..300 {
			hle.push_mouse(100 + (i % 50), 100, 0, -120, 800, 600);
		}
		assert_eq!(hle.mouse_queue.len(), 256);
		assert_eq!(hle.mouse_queue[0].flags, 1); // left down preserved
		assert_eq!(hle.mouse_queue[1].flags, 2); // left up preserved

		hle.push_scancode(0x2a); // LShift down (in-flight doorbell head)
		hle.push_scancode(0x1d); // LCtrl down (modifier)
		for _ in 0..300 {
			hle.push_scancode(0x1e);
		}
		assert_eq!(hle.key_queue.len(), 256);
		assert_eq!(hle.key_queue[0].make, 0x2a);
		assert_eq!(hle.key_queue[1].make, 0x1d);
	}

	#[test]
	fn signatures_parse_wildcards() {
		assert_eq!(parse_sig("8bff ??55"), vec![Some(0x8b), Some(0xff), None, Some(0x55)]);
	}

	#[test]
	fn stale_by_phys_and_non_32bit_stack_are_rejected_without_panic() {
		use crate::machine::{ColdBootConfig, Machine};
		let mut m = Machine::boot_cold(
			ColdBootConfig::default()
				.with_ram_size(2 << 20)
				.with_bios_rom(vec![0x90; 0x10000]),
		)
		.unwrap();
		m.cpu.mode = Mode::Bits32;
		m.cpu.sys.cpl = 0;
		m.cpu.sys.cr0 = 1; // protected mode, no paging
		m.cpu.seg[CS].base = 0;
		m.cpu.seg[CS].big = true;
		m.cpu.seg[SS].base = 0;
		m.cpu.seg[SS].big = false;
		let mut hle = Win32kHle::default();
		assert!(!hle.callback(&mut m.cpu, &mut m.board.hw));
		// Even with a 32-bit stack, a stale trap entry whose bytes no longer hold FE 38 C0 is rejected and cleared.
		m.cpu.seg[SS].big = true;
		m.cpu.rip = 0x1003;
		hle.traps.push(Trap {
			target: 0,
			ret_of: false,
			va: 0x1000,
			phys: [0x1000, 0x1001, 0x1002],
			original: [0x55, 0x8b, 0xec],
			active: true,
			calls: 0,
			declines: 0,
			data: [0, 0],
		});
		hle.states[0].trap = Some(0);
		hle.by_phys.insert(0x1000, 0);
		m.board.hw.ram[0x1000..0x1003].copy_from_slice(&[0x55, 0x8b, 0xec]);
		assert!(!hle.callback(&mut m.cpu, &mut m.board.hw));
		assert!(!hle.traps[0].active);
		assert!(!hle.by_phys.contains_key(&0x1000));
	}

	#[test]
	fn env_mode_defaults_to_gdi_only() {
		assert_eq!(parse_env_mode(None), (true, false));
		assert_eq!(parse_env_mode(Some("")), (true, false));
		assert_eq!(parse_env_mode(Some("gdi")), (true, false));
		assert_eq!(parse_env_mode(Some(" GDI ")), (true, false));
		assert_eq!(parse_env_mode(Some("0")), (false, false));
		assert_eq!(parse_env_mode(Some("false")), (false, false));
		assert_eq!(parse_env_mode(Some("OFF")), (false, false));
		assert_eq!(parse_env_mode(Some("all")), (true, true));
		assert_eq!(parse_env_mode(Some("1")), (true, true));
		assert_eq!(parse_env_mode(Some("true")), (true, true));
		assert_eq!(parse_env_mode(Some("on")), (true, true));
		if std::env::var_os("VIBEBOX_WIN32K_HLE").is_none()
			&& std::env::var_os("VIBEBOX_WIN32K_ENG").is_none()
			&& std::env::var_os("VIBEBOX_WIN32K_OFF").is_none()
		{
			let hle = Win32kHle::default();
			assert!(hle.enabled);
			for (i, t) in TARGETS.iter().enumerate() {
				let expect_on = t.group == Group::Gdi;
				assert_eq!(hle.states[i].enabled, expect_on, "unexpected default for {}", t.name);
			}
		}
	}

	#[test]
	fn div255_round_is_exact_for_all_products() {
		for x in 0u32..=65025 {
			assert_eq!(div255_round(x), ((x + 127) / 255) as u8, "mismatch at x={}", x);
		}
	}

	#[test]
	fn expand_s1d32_row_matches_reference() {
		let uf = [0x11u8, 0x22, 0x33, 0x44];
		let ub = [0xaau8, 0xbb, 0xcc, 0xdd];
		let bits: Vec<u8> = (0..32u8).map(|i| i.wrapping_mul(73) ^ 0xa5).collect();
		for transparent in [false, true] {
			for ix in 0..8usize {
				for cx in [1usize, 2, 3, 4, 5, 7, 8, 9, 15, 16, 17, 31, 32, 33, 64, 129] {
					let mut got = vec![0x5eu8; cx * 4];
					let mut expected = got.clone();
					for i in 0..cx {
						let b = ix + i;
						let set = (bits[b >> 3] >> (7 - (b & 7))) & 1 == 1;
						if !transparent || set {
							expected[i * 4..i * 4 + 4].copy_from_slice(if set { &uf } else { &ub });
						}
					}
					expand_s1d32_row(&mut got, &bits, ix, uf, ub, transparent);
					assert_eq!(got, expected, "transparent={} ix={} cx={}", transparent, ix, cx);
				}
			}
		}
	}

	#[test]
	fn alpha_and_transparent_and_fill_rows_match_reference() {
		let mut row = vec![0u8; 17 * 4];
		fill_u32_row(&mut row, 0x1234_5678u32.to_le_bytes());
		for px in row.chunks_exact(4) {
			assert_eq!(px, &0x1234_5678u32.to_le_bytes());
		}

		let src = [
			0x11, 0x22, 0x33, 0x00, // key
			0xaa, 0xbb, 0xcc, 0xff, // copy
			0x11, 0x22, 0x33, 0x00, // key
			0x44, 0x55, 0x66, 0x80, // copy
			0x77, 0x88, 0x99, 0x00, // copy
		];
		let mut dst = [0xeeu8; 20];
		transparent_blt_row_32(&mut dst, &src, 0x0033_2211);
		assert_eq!(&dst[0..4], &[0xee; 4]);
		assert_eq!(&dst[4..8], &[0xaa, 0xbb, 0xcc, 0xff]);
		assert_eq!(&dst[8..12], &[0xee; 4]);
		assert_eq!(&dst[12..16], &[0x44, 0x55, 0x66, 0x80]);
		assert_eq!(&dst[16..20], &[0x77, 0x88, 0x99, 0x00]);

		let mut cdst = [20u8, 40, 60, 255, 100, 150, 200, 255, 0, 10, 20, 30];
		let csrc = [200u8, 100, 50, 255, 10, 20, 30, 255, 255, 255, 255, 255];
		let mut cexp = cdst;
		for (d, s) in cexp.iter_mut().zip(csrc.iter()) {
			*d = ((*s as u32 * 128 + *d as u32 * 127 + 127) / 255) as u8;
		}
		alpha_blend_row_32(&mut cdst, &csrc, 128, false);
		assert_eq!(cdst, cexp);

		// Premultiplied per-pixel alpha with sca=255.
		let mut pdst = [100u8, 100, 100, 255, 50, 60, 70, 200];
		let psrc = [10u8, 20, 30, 128, 40, 50, 60, 255];
		alpha_blend_row_32(&mut pdst, &psrc, 255, true);
		assert_eq!(pdst[0], 10 + ((100u32 * 127 + 127) / 255) as u8);
		assert_eq!(pdst[1], 20 + ((100u32 * 127 + 127) / 255) as u8);
		assert_eq!(pdst[2], 30 + ((100u32 * 127 + 127) / 255) as u8);
		assert_eq!(pdst[3], 255);
		assert_eq!(&pdst[4..8], &[40, 50, 60, 255]);
	}

	fn make_paged_32bit_machine() -> crate::machine::Machine {
		use crate::machine::{ColdBootConfig, Machine};
		let mut m = Machine::boot_cold(
			ColdBootConfig::default()
				.with_ram_size(2 << 20)
				.with_bios_rom(vec![0x90; 0x10000]),
		)
		.unwrap();
		// Identity-map the first 2 MiB using a single page directory + page table.
		let pd = 0x10_0000usize;
		let pt = 0x10_1000usize;
		m.board.hw.ram[pd..pd + 4].copy_from_slice(&((pt as u32) | 0x07).to_le_bytes());
		for i in 0..512u32 {
			let off = pt + (i as usize) * 4;
			m.board.hw.ram[off..off + 4].copy_from_slice(&((i * 0x1000) | 0x07).to_le_bytes());
		}
		m.cpu.mode = Mode::Bits32;
		m.cpu.sys.cpl = 0;
		m.cpu.sys.cr0 = 0x8000_0001;
		m.cpu.sys.cr3 = pd as u64;
		m.cpu.seg[CS].base = 0;
		m.cpu.seg[CS].big = true;
		m.cpu.seg[SS].base = 0;
		m.cpu.seg[SS].big = true;
		m.cpu.gpr[4] = 0x11_0000;
		m
	}

	fn write_surf(ram: &mut [u8], va: u32, cx: i32, cy: i32, scan0: u32, delta: i32, fmt: u32, i_type: u16) {
		let b = va as usize;
		ram[b + 0x10..b + 0x14].copy_from_slice(&cx.to_le_bytes());
		ram[b + 0x14..b + 0x18].copy_from_slice(&cy.to_le_bytes());
		ram[b + 0x20..b + 0x24].copy_from_slice(&scan0.to_le_bytes());
		ram[b + 0x24..b + 0x28].copy_from_slice(&delta.to_le_bytes());
		ram[b + 0x2c..b + 0x30].copy_from_slice(&fmt.to_le_bytes());
		ram[b + 0x30..b + 0x32].copy_from_slice(&i_type.to_le_bytes());
	}

	fn write_rect(ram: &mut [u8], va: u32, l: i32, t: i32, r: i32, bt: i32) {
		let b = va as usize;
		ram[b..b + 4].copy_from_slice(&l.to_le_bytes());
		ram[b + 4..b + 8].copy_from_slice(&t.to_le_bytes());
		ram[b + 8..b + 12].copy_from_slice(&r.to_le_bytes());
		ram[b + 12..b + 16].copy_from_slice(&bt.to_le_bytes());
	}

	fn push_stdcall_frame(ram: &mut [u8], esp: u32, ra: u32, args: &[u32]) {
		let b = esp as usize;
		ram[b..b + 4].copy_from_slice(&ra.to_le_bytes());
		for (i, a) in args.iter().enumerate() {
			let o = b + 4 + i * 4;
			ram[o..o + 4].copy_from_slice(&a.to_le_bytes());
		}
	}

	#[test]
	fn eng_exports_execute_and_decline_safely() {
		let mut m = make_paged_32bit_machine();
		let mut hle = Win32kHle::default();
		let src_surf = 0x12_0000u32;
		let dst_surf = 0x12_0100u32;
		let src_bits = 0x13_0000u32;
		let dst_bits = 0x14_0000u32;
		let rc_dst = 0x12_0200u32;
		let rc_src = 0x12_0220u32;
		let pt_src = 0x12_0240u32;
		let pbo = 0x12_0260u32;
		let pblend = 0x12_0280u32;
		let verts = 0x12_0300u32;
		let mesh = 0x12_0340u32;

		write_surf(&mut m.board.hw.ram, src_surf, 4, 4, src_bits, 16, BMF_32BPP, 0);
		write_surf(&mut m.board.hw.ram, dst_surf, 4, 4, dst_bits, 16, BMF_32BPP, 0);
		write_rect(&mut m.board.hw.ram, rc_dst, 0, 0, 4, 4);
		write_rect(&mut m.board.hw.ram, rc_src, 0, 0, 4, 4);
		m.board.hw.ram[pt_src as usize..pt_src as usize + 8].copy_from_slice(&[0; 8]);
		m.board.hw.ram[pbo as usize..pbo as usize + 4].copy_from_slice(&0x0011_2233u32.to_le_bytes());
		m.board.hw.ram[pblend as usize..pblend as usize + 4].copy_from_slice(&[0, 0, 255, 0]);
		for i in 0..16u32 {
			let o = src_bits as usize + (i as usize) * 4;
			m.board.hw.ram[o..o + 4].copy_from_slice(&(0x00a0_0000u32 + i).to_le_bytes());
		}

		// EngCopyBits
		push_stdcall_frame(&mut m.board.hw.ram, 0x11_0000, 0x15_0000, &[dst_surf, src_surf, 0, 0, rc_dst, pt_src]);
		let mut ctx = Ctx { cpu: &mut m.cpu, hw: &mut m.board.hw };
		assert!(matches!(hle.eng_copy_bits(&mut ctx, 0), Some(Outcome::Return)));
		assert_eq!(ctx.cpu.gpr[0], 1);
		assert_eq!(&ctx.hw.ram[dst_bits as usize..dst_bits as usize + 4], &0x00a0_0000u32.to_le_bytes());

		// EngBitBlt PATCOPY solid fill
		ctx.cpu.gpr[4] = 0x11_0000;
		push_stdcall_frame(&mut ctx.hw.ram, 0x11_0000, 0x15_0000, &[dst_surf, 0, 0, 0, 0, rc_dst, 0, 0, pbo, 0, ROP4_PATCOPY]);
		assert!(matches!(hle.eng_bit_blt(&mut ctx, 0), Some(Outcome::Return)));
		assert_eq!(&ctx.hw.ram[dst_bits as usize + 60..dst_bits as usize + 64], &0x0011_2233u32.to_le_bytes());

		// EngBitBlt DSTINVERT / PATINVERT solid XOR fills
		ctx.cpu.gpr[4] = 0x11_0000;
		push_stdcall_frame(&mut ctx.hw.ram, 0x11_0000, 0x15_0000, &[dst_surf, 0, 0, 0, 0, rc_dst, 0, 0, 0, 0, ROP4_DSTINVERT]);
		assert!(matches!(hle.eng_bit_blt(&mut ctx, 0), Some(Outcome::Return)));
		assert_eq!(&ctx.hw.ram[dst_bits as usize..dst_bits as usize + 4], &(!0x0011_2233u32).to_le_bytes());

		ctx.cpu.gpr[4] = 0x11_0000;
		push_stdcall_frame(&mut ctx.hw.ram, 0x11_0000, 0x15_0000, &[dst_surf, 0, 0, 0, 0, rc_dst, 0, 0, pbo, 0, ROP4_PATINVERT]);
		assert!(matches!(hle.eng_bit_blt(&mut ctx, 0), Some(Outcome::Return)));
		assert_eq!(&ctx.hw.ram[dst_bits as usize..dst_bits as usize + 4], &((!0x0011_2233u32) ^ 0x0011_2233u32).to_le_bytes());

		// EngBitBlt NOTSRCCOPY / SRCINVERT / SRCAND / SRCPAINT
		ctx.cpu.gpr[4] = 0x11_0000;
		push_stdcall_frame(&mut ctx.hw.ram, 0x11_0000, 0x15_0000, &[dst_surf, src_surf, 0, 0, 0, rc_dst, pt_src, 0, 0, 0, ROP4_NOTSRCCOPY]);
		assert!(matches!(hle.eng_bit_blt(&mut ctx, 0), Some(Outcome::Return)));
		assert_eq!(&ctx.hw.ram[dst_bits as usize..dst_bits as usize + 4], &(!0x00a0_0000u32).to_le_bytes());

		ctx.cpu.gpr[4] = 0x11_0000;
		push_stdcall_frame(&mut ctx.hw.ram, 0x11_0000, 0x15_0000, &[dst_surf, src_surf, 0, 0, 0, rc_dst, pt_src, 0, 0, 0, ROP4_SRCINVERT]);
		assert!(matches!(hle.eng_bit_blt(&mut ctx, 0), Some(Outcome::Return)));
		assert_eq!(&ctx.hw.ram[dst_bits as usize..dst_bits as usize + 4], &0xffff_ffffu32.to_le_bytes());

		ctx.cpu.gpr[4] = 0x11_0000;
		push_stdcall_frame(&mut ctx.hw.ram, 0x11_0000, 0x15_0000, &[dst_surf, src_surf, 0, 0, 0, rc_dst, pt_src, 0, 0, 0, ROP4_SRCAND]);
		assert!(matches!(hle.eng_bit_blt(&mut ctx, 0), Some(Outcome::Return)));
		assert_eq!(&ctx.hw.ram[dst_bits as usize..dst_bits as usize + 4], &0x00a0_0000u32.to_le_bytes());

		ctx.cpu.gpr[4] = 0x11_0000;
		push_stdcall_frame(&mut ctx.hw.ram, 0x11_0000, 0x15_0000, &[dst_surf, src_surf, 0, 0, 0, rc_dst, pt_src, 0, 0, 0, ROP4_SRCPAINT]);
		assert!(matches!(hle.eng_bit_blt(&mut ctx, 0), Some(Outcome::Return)));
		assert_eq!(&ctx.hw.ram[dst_bits as usize..dst_bits as usize + 4], &0x00a0_0000u32.to_le_bytes());

		// PATINVERT with mask=0 is a validated no-op.
		let zero_pbo = 0x12_0264u32;
		ctx.hw.ram[zero_pbo as usize..zero_pbo as usize + 4].copy_from_slice(&0u32.to_le_bytes());
		ctx.cpu.gpr[4] = 0x11_0000;
		push_stdcall_frame(&mut ctx.hw.ram, 0x11_0000, 0x15_0000, &[dst_surf, 0, 0, 0, 0, rc_dst, 0, 0, zero_pbo, 0, ROP4_PATINVERT]);
		assert!(matches!(hle.eng_bit_blt(&mut ctx, 0), Some(Outcome::Return)));
		assert_eq!(&ctx.hw.ram[dst_bits as usize..dst_bits as usize + 4], &0x00a0_0000u32.to_le_bytes());

		// Bottom-up DIB (negative delta) DSTINVERT + DC_RECT clip inside dst bounds.
		let pco_va = 0x12_0380u32;
		let oob_rc = 0x12_03a0u32;
		write_surf(&mut ctx.hw.ram, dst_surf, 4, 4, dst_bits + 48, -16, BMF_32BPP, 0);
		write_rect(&mut ctx.hw.ram, oob_rc, -2, 0, 2, 1);
		ctx.cpu.gpr[4] = 0x11_0000;
		push_stdcall_frame(&mut ctx.hw.ram, 0x11_0000, 0x15_0000, &[dst_surf, 0, 0, 0, 0, oob_rc, 0, 0, 0, 0, ROP4_DSTINVERT]);
		assert!(matches!(hle.eng_bit_blt(&mut ctx, 0), Some(Outcome::Decline)));
		ctx.hw.ram[pco_va as usize..pco_va as usize + 0x18].fill(0);
		write_rect(&mut ctx.hw.ram, pco_va + 4, 0, 0, 1, 1);
		ctx.hw.ram[pco_va as usize + 0x14] = DC_RECT;
		ctx.cpu.gpr[4] = 0x11_0000;
		push_stdcall_frame(&mut ctx.hw.ram, 0x11_0000, 0x15_0000, &[dst_surf, 0, 0, pco_va, 0, oob_rc, 0, 0, 0, 0, ROP4_DSTINVERT]);
		assert!(matches!(hle.eng_bit_blt(&mut ctx, 0), Some(Outcome::Return)));
		assert_eq!(&ctx.hw.ram[dst_bits as usize + 48..dst_bits as usize + 52], &(!0x00a0_000cu32).to_le_bytes());
		write_surf(&mut ctx.hw.ram, dst_surf, 4, 4, dst_bits, 16, BMF_32BPP, 0);

		// Masked 1bpp EngBitBlt (0xaacc fg=SRCCOPY, 0xccaa bg=SRCCOPY).
		let mask_surf = 0x12_03c0u32;
		let mask_bits = 0x12_0400u32;
		let pt_mask = 0x12_0420u32;
		write_surf(&mut ctx.hw.ram, mask_surf, 4, 4, mask_bits, 1, BMF_1BPP, 0);
		ctx.hw.ram[mask_bits as usize..mask_bits as usize + 4].copy_from_slice(&[0xa0, 0x00, 0x00, 0x00]); // row 0: 1010
		ctx.hw.ram[pt_mask as usize..pt_mask as usize + 8].copy_from_slice(&[0; 8]);
		ctx.cpu.gpr[4] = 0x11_0000;
		push_stdcall_frame(&mut ctx.hw.ram, 0x11_0000, 0x15_0000, &[dst_surf, 0, 0, 0, 0, rc_dst, 0, 0, pbo, 0, ROP4_PATCOPY]);
		assert!(matches!(hle.eng_bit_blt(&mut ctx, 0), Some(Outcome::Return)));
		ctx.cpu.gpr[4] = 0x11_0000;
		push_stdcall_frame(&mut ctx.hw.ram, 0x11_0000, 0x15_0000, &[dst_surf, src_surf, mask_surf, 0, 0, rc_dst, pt_src, pt_mask, 0, 0, ROP4_MASK_SRCCOPY_FG]);
		assert!(matches!(hle.eng_bit_blt(&mut ctx, 0), Some(Outcome::Return)));
		assert_eq!(&ctx.hw.ram[dst_bits as usize..dst_bits as usize + 4], &0x00a0_0000u32.to_le_bytes()); // bit 1 -> src
		assert_eq!(&ctx.hw.ram[dst_bits as usize + 4..dst_bits as usize + 8], &0x0011_2233u32.to_le_bytes()); // bit 0 -> keep dst
		ctx.cpu.gpr[4] = 0x11_0000;
		push_stdcall_frame(&mut ctx.hw.ram, 0x11_0000, 0x15_0000, &[dst_surf, 0, 0, 0, 0, rc_dst, 0, 0, pbo, 0, ROP4_PATCOPY]);
		assert!(matches!(hle.eng_bit_blt(&mut ctx, 0), Some(Outcome::Return)));
		ctx.cpu.gpr[4] = 0x11_0000;
		push_stdcall_frame(&mut ctx.hw.ram, 0x11_0000, 0x15_0000, &[dst_surf, src_surf, mask_surf, 0, 0, rc_dst, pt_src, pt_mask, 0, 0, ROP4_MASK_SRCCOPY_BG]);
		assert!(matches!(hle.eng_bit_blt(&mut ctx, 0), Some(Outcome::Return)));
		assert_eq!(&ctx.hw.ram[dst_bits as usize..dst_bits as usize + 4], &0x0011_2233u32.to_le_bytes()); // bit 1 -> keep dst
		assert_eq!(&ctx.hw.ram[dst_bits as usize + 4..dst_bits as usize + 8], &0x00a0_0001u32.to_le_bytes()); // bit 0 -> src

		// Restore dst[0] to 0x0011_2233 for the EngTransparentBlt skip assertion below.
		ctx.cpu.gpr[4] = 0x11_0000;
		push_stdcall_frame(&mut ctx.hw.ram, 0x11_0000, 0x15_0000, &[dst_surf, 0, 0, 0, 0, rc_dst, 0, 0, pbo, 0, ROP4_PATCOPY]);
		assert!(matches!(hle.eng_bit_blt(&mut ctx, 0), Some(Outcome::Return)));

		// EngBitBlt declines unsupported ROP4
		ctx.cpu.gpr[4] = 0x11_0000;
		push_stdcall_frame(&mut ctx.hw.ram, 0x11_0000, 0x15_0000, &[dst_surf, src_surf, 0, 0, 0, rc_dst, pt_src, 0, 0, 0, 0x1234]);
		assert!(matches!(hle.eng_bit_blt(&mut ctx, 0), Some(Outcome::Decline)));

		// EngTransparentBlt skips matching key pixels
		let key = 0x00a0_0000u32;
		ctx.cpu.gpr[4] = 0x11_0000;
		push_stdcall_frame(&mut ctx.hw.ram, 0x11_0000, 0x15_0000, &[dst_surf, src_surf, 0, 0, rc_dst, rc_src, key, 0]);
		assert!(matches!(hle.eng_transparent_blt(&mut ctx, 0), Some(Outcome::Return)));
		assert_eq!(&ctx.hw.ram[dst_bits as usize..dst_bits as usize + 4], &0x0011_2233u32.to_le_bytes());
		assert_eq!(&ctx.hw.ram[dst_bits as usize + 4..dst_bits as usize + 8], &0x00a0_0001u32.to_le_bytes());

		// EngAlphaBlend constant alpha 255 copies source
		ctx.cpu.gpr[4] = 0x11_0000;
		push_stdcall_frame(&mut ctx.hw.ram, 0x11_0000, 0x15_0000, &[dst_surf, src_surf, 0, 0, rc_dst, rc_src, pblend]);
		assert!(matches!(hle.eng_alpha_blend(&mut ctx, 0), Some(Outcome::Return)));
		assert_eq!(&ctx.hw.ram[dst_bits as usize..dst_bits as usize + 4], &0x00a0_0000u32.to_le_bytes());

		// EngStretchBlt 2x2 -> 4x4 COLORONCOLOR
		write_rect(&mut ctx.hw.ram, rc_src, 0, 0, 2, 2);
		ctx.cpu.gpr[4] = 0x11_0000;
		push_stdcall_frame(&mut ctx.hw.ram, 0x11_0000, 0x15_0000, &[dst_surf, src_surf, 0, 0, 0, 0, 0, rc_dst, rc_src, 0, COLORONCOLOR]);
		assert!(matches!(hle.eng_stretch_blt(&mut ctx, 0), Some(Outcome::Return)));
		assert_eq!(&ctx.hw.ram[dst_bits as usize..dst_bits as usize + 4], &0x00a0_0000u32.to_le_bytes());
		assert_eq!(&ctx.hw.ram[dst_bits as usize + 8..dst_bits as usize + 12], &0x00a0_0001u32.to_le_bytes());

		// EngGradientFill horizontal rect from black to white
		ctx.hw.ram[verts as usize..verts as usize + 16].copy_from_slice(&[0u8; 16]);
		let v1 = verts as usize + 16;
		ctx.hw.ram[v1..v1 + 4].copy_from_slice(&4i32.to_le_bytes());
		ctx.hw.ram[v1 + 4..v1 + 8].copy_from_slice(&4i32.to_le_bytes());
		ctx.hw.ram[v1 + 8..v1 + 10].copy_from_slice(&0xff00u16.to_le_bytes());
		ctx.hw.ram[v1 + 10..v1 + 12].copy_from_slice(&0xff00u16.to_le_bytes());
		ctx.hw.ram[v1 + 12..v1 + 14].copy_from_slice(&0xff00u16.to_le_bytes());
		ctx.hw.ram[mesh as usize..mesh as usize + 4].copy_from_slice(&0u32.to_le_bytes());
		ctx.hw.ram[mesh as usize + 4..mesh as usize + 8].copy_from_slice(&1u32.to_le_bytes());
		ctx.cpu.gpr[4] = 0x11_0000;
		push_stdcall_frame(&mut ctx.hw.ram, 0x11_0000, 0x15_0000, &[dst_surf, 0, 0, verts, 2, mesh, 1, 0, 0, GRADIENT_FILL_RECT_H]);
		assert!(matches!(hle.eng_gradient_fill(&mut ctx, 0), Some(Outcome::Return)));
		assert_eq!(&ctx.hw.ram[dst_bits as usize..dst_bits as usize + 4], &0u32.to_le_bytes());
		assert_eq!(u32::from_le_bytes(ctx.hw.ram[dst_bits as usize + 12..dst_bits as usize + 16].try_into().unwrap()), 0x00bf_bfbf);

		// 1bpp -> 16bpp XO_TABLE SRCPAINT (0xeeee) and DSPDxax (0xe2e2) for NT 4.0.
		let d16_surf = 0x12_0440u32;
		let d16_bits = 0x12_0480u32;
		let s1_surf = 0x12_04a0u32;
		let s1_bits = 0x12_04e0u32;
		let xlo_va = 0x12_0500u32;
		let pal_va = 0x12_0520u32;
		let pat16_pbo = 0x12_0540u32;
		write_surf(&mut ctx.hw.ram, d16_surf, 4, 1, d16_bits, 8, BMF_16BPP, 0);
		write_surf(&mut ctx.hw.ram, s1_surf, 4, 1, s1_bits, 1, BMF_1BPP, 0);
		write_rect(&mut ctx.hw.ram, rc_src, 0, 0, 4, 1);
		// dst16: [0x1234, 0x1234, 0x0000, 0x000f]; src1: 1010 -> c1, c0, c1, c0
		ctx.hw.ram[d16_bits as usize..d16_bits as usize + 8].copy_from_slice(&[0x34, 0x12, 0x34, 0x12, 0x00, 0x00, 0x0f, 0x00]);
		ctx.hw.ram[s1_bits as usize] = 0xa0;
		ctx.hw.ram[xlo_va as usize..xlo_va as usize + 0x14].fill(0);
		ctx.hw.ram[xlo_va as usize + 0x04..xlo_va as usize + 0x08].copy_from_slice(&XO_TABLE.to_le_bytes());
		ctx.hw.ram[xlo_va as usize + 0x0c..xlo_va as usize + 0x10].copy_from_slice(&2u32.to_le_bytes());
		ctx.hw.ram[xlo_va as usize + 0x10..xlo_va as usize + 0x14].copy_from_slice(&pal_va.to_le_bytes());
		ctx.hw.ram[pal_va as usize..pal_va as usize + 4].copy_from_slice(&0x0000u32.to_le_bytes());
		ctx.hw.ram[pal_va as usize + 4..pal_va as usize + 8].copy_from_slice(&0xffffu32.to_le_bytes());
		ctx.hw.ram[pat16_pbo as usize..pat16_pbo as usize + 4].copy_from_slice(&0x5678u32.to_le_bytes());
		ctx.cpu.gpr[4] = 0x11_0000;
		push_stdcall_frame(&mut ctx.hw.ram, 0x11_0000, 0x15_0000, &[d16_surf, s1_surf, 0, 0, xlo_va, rc_src, pt_src, 0, pat16_pbo, 0, ROP4_DSPDXAX]);
		assert!(matches!(hle.eng_bit_blt(&mut ctx, 0), Some(Outcome::Return)));
		assert_eq!(&ctx.hw.ram[d16_bits as usize..d16_bits as usize + 8], &[0x78, 0x56, 0x34, 0x12, 0x78, 0x56, 0x0f, 0x00]);
		ctx.hw.ram[pal_va as usize + 4..pal_va as usize + 8].copy_from_slice(&0x00f0u32.to_le_bytes());
		ctx.cpu.gpr[4] = 0x11_0000;
		push_stdcall_frame(&mut ctx.hw.ram, 0x11_0000, 0x15_0000, &[d16_surf, s1_surf, 0, 0, xlo_va, rc_src, pt_src, 0, pat16_pbo, 0, ROP4_SRCPAINT]);
		assert!(matches!(hle.eng_bit_blt(&mut ctx, 0), Some(Outcome::Return)));
		assert_eq!(&ctx.hw.ram[d16_bits as usize..d16_bits as usize + 8], &[0xf8, 0x56, 0x34, 0x12, 0xf8, 0x56, 0x0f, 0x00]);

		// 32bpp PSDPxax (0xb8b8): (S & D) | (!S & P) with solid brush.
		let psdp_pat = 0x0011_2233u32;
		ctx.hw.ram[dst_bits as usize..dst_bits as usize + 4].copy_from_slice(&0x00aa_bbccu32.to_le_bytes());
		ctx.hw.ram[src_bits as usize..src_bits as usize + 4].copy_from_slice(&0x00ff_00ffu32.to_le_bytes());
		ctx.hw.ram[pbo as usize..pbo as usize + 4].copy_from_slice(&psdp_pat.to_le_bytes());
		write_rect(&mut ctx.hw.ram, rc_src, 0, 0, 1, 1);
		ctx.cpu.gpr[4] = 0x11_0000;
		push_stdcall_frame(&mut ctx.hw.ram, 0x11_0000, 0x15_0000, &[dst_surf, src_surf, 0, 0, 0, rc_src, pt_src, 0, pbo, 0, ROP4_PSDPXAX]);
		assert!(matches!(hle.eng_bit_blt(&mut ctx, 0), Some(Outcome::Return)));
		assert_eq!(&ctx.hw.ram[dst_bits as usize..dst_bits as usize + 4], &0x00aa_22ccu32.to_le_bytes());
		ctx.hw.ram[src_bits as usize..src_bits as usize + 4].copy_from_slice(&0x00a0_0000u32.to_le_bytes());

		// 1bpp -> 32bpp XO_TABLE DSPDxax (0xe2e2) for NT 4.0.
		ctx.hw.ram[dst_bits as usize..dst_bits as usize + 8].copy_from_slice(&[
			0x11, 0x22, 0x33, 0x00, 0x44, 0x55, 0x66, 0x00,
		]);
		ctx.hw.ram[pal_va as usize..pal_va as usize + 4].copy_from_slice(&0x0000_0000u32.to_le_bytes());
		ctx.hw.ram[pal_va as usize + 4..pal_va as usize + 8].copy_from_slice(&0xffff_ffffu32.to_le_bytes());
		ctx.hw.ram[pat16_pbo as usize..pat16_pbo as usize + 4].copy_from_slice(&0x00aa_bbccu32.to_le_bytes());
		write_rect(&mut ctx.hw.ram, rc_src, 0, 0, 2, 1);
		ctx.cpu.gpr[4] = 0x11_0000;
		push_stdcall_frame(&mut ctx.hw.ram, 0x11_0000, 0x15_0000, &[dst_surf, s1_surf, 0, 0, xlo_va, rc_src, pt_src, 0, pat16_pbo, 0, ROP4_DSPDXAX]);
		assert!(matches!(hle.eng_bit_blt(&mut ctx, 0), Some(Outcome::Return)));
		assert_eq!(&ctx.hw.ram[dst_bits as usize..dst_bits as usize + 8], &[
			0xcc, 0xbb, 0xaa, 0x00, 0x44, 0x55, 0x66, 0x00,
		]);

		// NT 4.0 EXLATEOBJ (fl=0x10) BMF_16BPP (RGB555) -> BMF_32BPP (BGR888).
		let s16_surf = 0x12_0560u32;
		let s16_bits = 0x12_05a0u32;
		let exlo_va = 0x12_05c0u32;
		let ppal_s_va = 0x12_0600u32;
		let ppal_d_va = 0x12_0640u32;
		write_surf(&mut ctx.hw.ram, s16_surf, 4, 1, s16_bits, 8, BMF_16BPP, 0);
		write_rect(&mut ctx.hw.ram, rc_src, 0, 0, 4, 1);
		// Red 0x7c00, Green 0x03e0, Blue 0x001f, White 0x7fff.
		ctx.hw.ram[s16_bits as usize..s16_bits as usize + 8].copy_from_slice(&[
			0x00, 0x7c, 0xe0, 0x03, 0x1f, 0x00, 0xff, 0x7f,
		]);
		ctx.hw.ram[exlo_va as usize..exlo_va as usize + 0x2c].fill(0);
		ctx.hw.ram[exlo_va as usize + 0x04..exlo_va as usize + 0x08].copy_from_slice(&XO_RGB_SRC.to_le_bytes());
		ctx.hw.ram[exlo_va as usize + 0x24..exlo_va as usize + 0x28].copy_from_slice(&ppal_s_va.to_le_bytes());
		ctx.hw.ram[exlo_va as usize + 0x28..exlo_va as usize + 0x2c].copy_from_slice(&ppal_d_va.to_le_bytes());
		ctx.hw.ram[ppal_s_va as usize + 0x10..ppal_s_va as usize + 0x14].copy_from_slice(&0x0822u32.to_le_bytes());
		ctx.hw.ram[ppal_d_va as usize + 0x10..ppal_d_va as usize + 0x14].copy_from_slice(&0x0028u32.to_le_bytes());
		ctx.cpu.gpr[4] = 0x11_0000;
		push_stdcall_frame(&mut ctx.hw.ram, 0x11_0000, 0x15_0000, &[dst_surf, s16_surf, 0, exlo_va, rc_src, pt_src]);
		assert!(matches!(hle.eng_copy_bits(&mut ctx, 0), Some(Outcome::Return)));
		assert_eq!(&ctx.hw.ram[dst_bits as usize..dst_bits as usize + 16], &[
			0x00, 0x00, 0xff, 0x00,
			0x00, 0xff, 0x00, 0x00,
			0xff, 0x00, 0x00, 0x00,
			0xff, 0xff, 0xff, 0x00,
		]);
		// PAL_RGB16_565 (0x1022) must decline cleanly.
		ctx.hw.ram[ppal_s_va as usize + 0x10..ppal_s_va as usize + 0x14].copy_from_slice(&0x1022u32.to_le_bytes());
		ctx.cpu.gpr[4] = 0x11_0000;
		push_stdcall_frame(&mut ctx.hw.ram, 0x11_0000, 0x15_0000, &[dst_surf, s16_surf, 0, exlo_va, rc_src, pt_src]);
		assert!(matches!(hle.eng_copy_bits(&mut ctx, 0), Some(Outcome::Decline)));

		// Unmapped surface pointer returns None (clean decline in callback)
		write_surf(&mut ctx.hw.ram, dst_surf, 4, 4, 0xdead_0000, 16, BMF_32BPP, 0);
		ctx.cpu.gpr[4] = 0x11_0000;
		push_stdcall_frame(&mut ctx.hw.ram, 0x11_0000, 0x15_0000, &[dst_surf, src_surf, 0, 0, rc_dst, pt_src]);
		assert!(hle.eng_copy_bits(&mut ctx, 0).is_none());
	}

	#[cfg(any(not(target_arch = "wasm32"), target_feature = "atomics"))]
	#[test]
	fn min_parallel_blit_pixels_is_32k() {
		assert_eq!(MIN_PARALLEL_BLIT_PIXELS, 32_768);
	}

	#[test]
	fn gpu_ring_recovers_on_begin_gpu_frame_after_heavy_frame() {
		let mut hle = Win32kHle::default();
		let limits = GpuCmdLimits {
			fb_w: 1024,
			fb_h: 768,
			vram_len: 16 * 1024 * 1024,
			max_texture_size: 4096,
		};
		let cmd = GpuCmd2d::rect_copy(0, 0, 16, 16, 32, 32);
		for _ in 0..crate::gpu_cmd::MAX_GPU_CMDS_PER_FRAME {
			assert!(hle.gpu_ring.push(cmd, &limits).is_ok());
		}
		assert!(hle.gpu_ring.push(cmd, &limits).is_err());
		assert!(hle.gpu_ring.is_overflowed());

		hle.begin_gpu_frame();
		assert!(!hle.gpu_ring.is_overflowed());
		assert!(hle.gpu_ring.is_empty());
		assert!(hle.gpu_ring.push(cmd, &limits).is_ok());
		let drained = hle.take_gpu_cmds();
		assert_eq!(drained, vec![cmd]);
		assert!(hle.gpu_ring.is_empty());
		assert!(!hle.gpu_ring.is_overflowed());
	}

	fn write_minimal_pe32(ram: &mut [u8], base: u32, os_major: u16, os_minor: u16, subsys_major: u16, subsys_minor: u16) {
		let b = base as usize;
		ram[b..b + 2].copy_from_slice(&0x5a4du16.to_le_bytes());
		ram[b + 0x3c..b + 0x40].copy_from_slice(&0x80u32.to_le_bytes());
		let nt = b + 0x80;
		ram[nt..nt + 4].copy_from_slice(&0x0000_4550u32.to_le_bytes());
		ram[nt + 4..nt + 6].copy_from_slice(&0x014cu16.to_le_bytes()); // i386
		ram[nt + 6..nt + 8].copy_from_slice(&0u16.to_le_bytes()); // NumberOfSections
		ram[nt + 20..nt + 22].copy_from_slice(&0x00e0u16.to_le_bytes()); // SizeOfOptionalHeader
		let opt = nt + 24;
		ram[opt..opt + 2].copy_from_slice(&0x010bu16.to_le_bytes()); // PE32
		ram[opt + 40..opt + 42].copy_from_slice(&os_major.to_le_bytes());
		ram[opt + 42..opt + 44].copy_from_slice(&os_minor.to_le_bytes());
		ram[opt + 48..opt + 50].copy_from_slice(&subsys_major.to_le_bytes());
		ram[opt + 50..opt + 52].copy_from_slice(&subsys_minor.to_le_bytes());
		ram[opt + 56..opt + 60].copy_from_slice(&0x2000u32.to_le_bytes()); // SizeOfImage
	}

	#[test]
	fn nt6_win32k_disables_gdi_traps_while_nt5_keeps_them() {
		let mut m = make_paged_32bit_machine();
		let paging = paging_of(&m.cpu, m.cpu.sys.cr3);

		// NT 5.1 (XP) PE header keeps Group::Gdi enabled.
		let xp_base = 0x16_0000u32;
		write_minimal_pe32(&mut m.board.hw.ram, xp_base, 5, 1, 5, 1);
		let mut hle_xp = Win32kHle::default();
		hle_xp.listed_base = Some(xp_base);
		assert!(hle_xp.poll_space(&m.cpu, &mut m.board.hw, paging));
		let xp_mod = hle_xp.module.expect("XP win32k module discovered");
		assert!(!xp_mod.is_nt6_or_later());
		assert!(hle_xp.states.iter().enumerate().any(|(i, s)| TARGETS[i].group == Group::Gdi && s.enabled));

		// NT 6.1 (Windows 7) PE header disables all Group::Gdi traps.
		let win7_base = 0x17_0000u32;
		write_minimal_pe32(&mut m.board.hw.ram, win7_base, 6, 1, 6, 1);
		let mut hle_win7 = Win32kHle::default();
		hle_win7.listed_base = Some(win7_base);
		assert!(hle_win7.poll_space(&m.cpu, &mut m.board.hw, paging));
		let win7_mod = hle_win7.module.expect("Win7 win32k module discovered");
		assert!(win7_mod.is_nt6_or_later());
		for (i, t) in TARGETS.iter().enumerate() {
			if t.group == Group::Gdi {
				assert!(!hle_win7.states[i].enabled, "expected {} to be disabled on NT 6.1", t.name);
			}
		}
		assert!(hle_win7.log.iter().any(|l| l.contains("NT 6.1") && l.contains("skipping Group::Gdi")));
	}

	#[test]
	fn nt4_eng_copy_bits_prologue_installs_and_declines_cleanly() {
		let mut m = make_paged_32bit_machine();
		let paging = paging_of(&m.cpu, m.cpu.sys.cr3);

		// Build a minimal NT 4.0 win32k.sys PE at 0x16_0000 with one executable .text section
		// exporting only EngCopyBits (prologue: 55 b9 00 00 00 00 8b ec).
		let base = 0x16_0000u32;
		write_minimal_pe32(&mut m.board.hw.ram, base, 4, 0, 4, 0);
		let b = base as usize;
		let nt = b + 0x80;
		let opt = nt + 24;
		let sec = opt + 0x00e0;
		// NumberOfSections = 1, Export Directory RVA = 0x1200, SizeOfImage = 0x3000.
		m.board.hw.ram[nt + 6..nt + 8].copy_from_slice(&1u16.to_le_bytes());
		m.board.hw.ram[opt + 56..opt + 60].copy_from_slice(&0x3000u32.to_le_bytes());
		m.board.hw.ram[opt + 96..opt + 100].copy_from_slice(&0x1200u32.to_le_bytes());
		// .text section: rva=0x1000, vsize=0x1000, characteristics=IMAGE_SCN_MEM_EXECUTE
		m.board.hw.ram[sec..sec + 5].copy_from_slice(b".text");
		m.board.hw.ram[sec + 8..sec + 12].copy_from_slice(&0x1000u32.to_le_bytes());
		m.board.hw.ram[sec + 12..sec + 16].copy_from_slice(&0x1000u32.to_le_bytes());
		m.board.hw.ram[sec + 36..sec + 40].copy_from_slice(&IMAGE_SCN_MEM_EXECUTE.to_le_bytes());

		// Export directory at base + 0x1200: 1 export ("EngCopyBits" -> RVA 0x1000).
		let ed = b + 0x1200;
		m.board.hw.ram[ed + 12..ed + 16].copy_from_slice(&0x1240u32.to_le_bytes()); // Name RVA
		m.board.hw.ram[ed + 20..ed + 24].copy_from_slice(&1u32.to_le_bytes()); // NumberOfFunctions
		m.board.hw.ram[ed + 24..ed + 28].copy_from_slice(&1u32.to_le_bytes()); // NumberOfNames
		m.board.hw.ram[ed + 28..ed + 32].copy_from_slice(&0x1260u32.to_le_bytes()); // AddressOfFunctions
		m.board.hw.ram[ed + 32..ed + 36].copy_from_slice(&0x1264u32.to_le_bytes()); // AddressOfNames
		m.board.hw.ram[ed + 36..ed + 40].copy_from_slice(&0x1268u32.to_le_bytes()); // AddressOfNameOrdinals
		m.board.hw.ram[b + 0x1240..b + 0x124b].copy_from_slice(b"win32k.sys\0");
		m.board.hw.ram[b + 0x1250..b + 0x125c].copy_from_slice(b"EngCopyBits\0");
		m.board.hw.ram[b + 0x1260..b + 0x1264].copy_from_slice(&0x1000u32.to_le_bytes());
		m.board.hw.ram[b + 0x1264..b + 0x1268].copy_from_slice(&0x1250u32.to_le_bytes());
		m.board.hw.ram[b + 0x1268..b + 0x126a].copy_from_slice(&0u16.to_le_bytes());

		// NT 4.0 EngCopyBits prologue at base + 0x1000.
		let entry_va = base + 0x1000;
		let prologue = [0x55u8, 0xb9, 0x00, 0x00, 0x00, 0x00, 0x8b, 0xec];
		m.board.hw.ram[entry_va as usize..entry_va as usize + prologue.len()].copy_from_slice(&prologue);

		let mut hle = Win32kHle::default();
		hle.listed_base = Some(base);
		assert!(hle.poll_space(&m.cpu, &mut m.board.hw, paging));

		let copy_idx = TARGETS.iter().position(|t| t.kind == Kind::EngCopyBits).unwrap();
		let ti = hle.states[copy_idx].trap.expect("NT 4.0 EngCopyBits must be trapped");
		assert_eq!(&m.board.hw.ram[entry_va as usize..entry_va as usize + 3], &TRAP);
		// Missing NT 4.0 exports and XP-only hotpatch signatures are marked unresolvable immediately.
		assert!(hle.all_armed());

		// Decline emulates `push ebp; mov ecx, 0` and resumes at entry + 6 (`mov ebp, esp`).
		m.cpu.gpr[1] = 0xdead_beef;
		m.cpu.gpr[4] = 0x11_0000;
		m.cpu.gpr[5] = 0x1234_5678;
		let mut ctx = Ctx { cpu: &mut m.cpu, hw: &mut m.board.hw };
		assert!(hle.decline(&mut ctx, ti, entry_va));
		assert_eq!(ctx.cpu.gpr[1], 0);
		assert_eq!(ctx.cpu.gpr[4], 0x10_fffc);
		assert_eq!(ctx.cpu.rip, (entry_va + 6) as u64);
		assert_eq!(
			u32::from_le_bytes(ctx.hw.ram[0x10_fffc..0x11_0000].try_into().unwrap()),
			0x1234_5678
		);
	}

	#[test]
	fn fill_wrapped_s32_row_matches_guest_wrap_loop() {
		// 4-pixel pattern row (16 bytes), start at pixel 2, copy 10 pixels (40 bytes).
		let src_px: [u32; 4] = [0x0011_2233, 0x0044_5566, 0x0077_8899, 0x00aa_bbcc];
		let mut src = Vec::with_capacity(16);
		for p in src_px {
			src.extend_from_slice(&p.to_le_bytes());
		}
		let mut dst = vec![0u8; 40];
		fill_wrapped_s32_row(&src, &mut dst, 2);
		for i in 0..10 {
			let got = u32::from_le_bytes(dst[i * 4..i * 4 + 4].try_into().unwrap());
			assert_eq!(got, src_px[(2 + i) % 4], "mismatch at pixel {i}");
		}
		// Exact single-pixel wrap boundary (start at last pixel, copy 5 pixels).
		let mut dst2 = vec![0u8; 20];
		fill_wrapped_s32_row(&src, &mut dst2, 3);
		for i in 0..5 {
			let got = u32::from_le_bytes(dst2[i * 4..i * 4 + 4].try_into().unwrap());
			assert_eq!(got, src_px[(3 + i) % 4], "mismatch at boundary pixel {i}");
		}
	}

	#[test]
	fn scale_dda_s32_row_matches_x86_accumulator() {
		let src_px: [u32; 4] = [0x0010_2030, 0x0040_5060, 0x0070_8090, 0x00a0_b0c0];
		let mut src = Vec::with_capacity(16);
		for p in src_px {
			src.extend_from_slice(&p.to_le_bytes());
		}
		// Forward stretch: 0.5 px/step (frac=0x8000_0000, d_frac=0x8000_0000, d_int=0) over 6 px.
		let mut dst = vec![0u8; 24];
		scale_dda_s32_row(&src, &mut dst, 0, 0x8000_0000, 0x8000_0000, 0).unwrap();
		let expect_fwd = [src_px[0], src_px[1], src_px[1], src_px[2], src_px[2], src_px[3]];
		for i in 0..6 {
			let got = u32::from_le_bytes(dst[i * 4..i * 4 + 4].try_into().unwrap());
			assert_eq!(got, expect_fwd[i], "fwd mismatch at {i}");
		}
		// Reverse stretch: d_int=-1, d_frac=0x8000_0000, frac=0 (steps: -1, 0, -1, 0 -> indices 3,2,2,1,1).
		let mut dst_rev = vec![0u8; 20];
		scale_dda_s32_row(&src, &mut dst_rev, 3, 0, 0x8000_0000, -1).unwrap();
		let expect_rev = [src_px[3], src_px[2], src_px[2], src_px[1], src_px[1]];
		for i in 0..5 {
			let got = u32::from_le_bytes(dst_rev[i * 4..i * 4 + 4].try_into().unwrap());
			assert_eq!(got, expect_rev[i], "rev mismatch at {i}");
		}
	}
}
