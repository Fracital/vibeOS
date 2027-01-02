//! Bochs VBE / DISPI SVGA adapter (port of src/dos/svga.ts): the DISPI registers on ports
//! 0x1CE/0x1CF, the banked 64 KiB window at 0xA0000, the linear framebuffer, the QEMU stdvga
//! BAR2 MMIO block (EDID and DISPI registers), the 8 bpp palette and the RGBA renderer for
//! 8/15/16/24/32 bpp.

use std::collections::HashMap;

use base64::Engine;
use serde_json::{Value, json};

use crate::snapshot::{b64, num};

pub const LFB_BASE_DEFAULT: u32 = 0xE000_0000;
pub const MMIO_BASE_DEFAULT: u32 = 0xFEBD_0000;
/// QEMU stdvga BAR2: EDID at 0x000, DISPI registers at 0x500, extended register at 0x600.
pub const MMIO_SIZE: u32 = 0x1000;

/// Maximum contiguous flat VRAM buffer on native targets (256 MiB, fits cleanly in the
/// 32-bit PCI LFB window `[0xE000_0000 .. 0xF000_0000)` without colliding with BAR2/APIC).
pub const MAX_FLAT_VRAM_NATIVE: usize = 256 * 1024 * 1024;
/// Maximum contiguous flat VRAM buffer on wasm32 targets (32 MiB).
pub const MAX_FLAT_VRAM_WASM: usize = 32 * 1024 * 1024;
/// Granularity of lazily allocated sparse VRAM chunks above the flat buffer (4 MiB).
pub const VRAM_CHUNK_SIZE: usize = 4 * 1024 * 1024;
/// Maximum logical VRAM size supported (8 GiB = 8192 MiB).
pub const MAX_VRAM_BYTES: u64 = 8 * 1024 * 1024 * 1024;

#[inline]
pub fn default_flat_vram_cap() -> usize {
	#[cfg(target_arch = "wasm32")]
	{
		MAX_FLAT_VRAM_WASM
	}
	#[cfg(not(target_arch = "wasm32"))]
	{
		MAX_FLAT_VRAM_NATIVE
	}
}

pub const DISPI_INDEX_PORT: u16 = 0x01CE;
pub const DISPI_DATA_PORT: u16 = 0x01CF;

pub const DISPI_INDEX_ID: u16 = 0x00;
pub const DISPI_INDEX_XRES: u16 = 0x01;
pub const DISPI_INDEX_YRES: u16 = 0x02;
pub const DISPI_INDEX_BPP: u16 = 0x03;
pub const DISPI_INDEX_ENABLE: u16 = 0x04;
pub const DISPI_INDEX_BANK: u16 = 0x05;
pub const DISPI_INDEX_VIRT_WIDTH: u16 = 0x06;
pub const DISPI_INDEX_VIRT_HEIGHT: u16 = 0x07;
pub const DISPI_INDEX_X_OFFSET: u16 = 0x08;
pub const DISPI_INDEX_Y_OFFSET: u16 = 0x09;
pub const DISPI_INDEX_VIDEO_MEMORY_64K: u16 = 0x0A;
pub const DISPI_INDEX_LEGACY_MODE: u16 = 0x0B;
pub const DISPI_INDEX_CURRENT_VBE_MODE: u16 = 0x0C;
pub const DISPI_INDEX_LFB_LO: u16 = 0x0D;
pub const DISPI_INDEX_LFB_HI: u16 = 0x0E;

pub const DISPI_ID0: u16 = 0xB0C0;
pub const DISPI_ID5: u16 = 0xB0C5;

pub const DISPI_ENABLED: u16 = 0x01;
pub const DISPI_GETCAPS: u16 = 0x02;
pub const DISPI_8BIT_DAC: u16 = 0x20;
pub const DISPI_LFB_ENABLED: u16 = 0x40;
pub const DISPI_NOCLEARMEM: u16 = 0x80;

pub const DISPI_MAX_XRES: u32 = 2560;
pub const DISPI_MAX_YRES: u32 = 1600;
pub const DISPI_MAX_BPP: u32 = 32;

/// Mode numbers in the C000:0200 VBE mode table whose size follows the host display.
pub const VBE_DYNAMIC_MODE_16BPP: u16 = 0x0160;
pub const VBE_DYNAMIC_MODE_32BPP: u16 = 0x0161;
pub const VBE_DYNAMIC_MODE_32BPP_ALT: u16 = 0x0162;
pub const VBE_DEFAULT_PREFERRED_WIDTH: u32 = 1280;
pub const VBE_DEFAULT_PREFERRED_HEIGHT: u32 = 720;

const OPAQUE_BLACK: u32 = 0xFF00_0000;
/// Number of frames to keep rendering the last committed SVGA geometry when a guest briefly
/// disables DISPI (`VBE_DISPI_DISABLED`) to reprogram XRES/YRES/BPP and re-enable it.
const SVGA_DISABLE_HOLD_FRAMES: u8 = 4;
const DIRTY_PAGE_SHIFT: usize = 12;
const MAX_DIRTY_ROWS: usize = DISPI_MAX_YRES as usize;
pub const DIRTY_ROW_WORDS: usize = MAX_DIRTY_ROWS.div_ceil(64);
const HASH_MUL: u64 = 0x9E37_79B9_7F4A_7C15;

#[inline]
fn set_row_bits(bits: &mut [u64; DIRTY_ROW_WORDS], y0: u32, y1: u32) {
	let a = (y0 as usize).min(MAX_DIRTY_ROWS);
	let b = (y1 as usize).min(MAX_DIRTY_ROWS);
	if a >= b {
		return;
	}
	let last = b - 1;
	let w0 = a >> 6;
	let w1 = last >> 6;
	if w0 == w1 {
		let start = a & 63;
		let count = (last & 63) - start + 1;
		let mask = if count == 64 { u64::MAX } else { ((1u64 << count) - 1) << start };
		bits[w0] |= mask;
	} else {
		bits[w0] |= u64::MAX << (a & 63);
		for w in (w0 + 1)..w1 {
			bits[w] = u64::MAX;
		}
		let end_bits = (last & 63) + 1;
		bits[w1] |= if end_bits == 64 { u64::MAX } else { (1u64 << end_bits) - 1 };
	}
}

#[inline]
fn set_tile_cols(cols: &mut [u64; DIRTY_ROW_WORDS], x0: u32, y0: u32, x1: u32, y1: u32) {
	let ya = (y0 as usize).min(MAX_DIRTY_ROWS);
	let yb = (y1 as usize).min(MAX_DIRTY_ROWS);
	if ya >= yb || x0 >= x1 {
		return;
	}
	let tx0 = (x0 >> 6).min(63);
	let tx1 = ((x1 - 1) >> 6).min(63);
	let count = tx1 - tx0 + 1;
	let mask = if count == 64 { u64::MAX } else { ((1u64 << count) - 1) << tx0 };
	let ty0 = ya >> 6;
	let ty1 = (yb - 1) >> 6;
	for ty in ty0..=ty1 {
		cols[ty] |= mask;
	}
}

#[inline]
fn set_full_row_cols(cols: &mut [u64; DIRTY_ROW_WORDS], y0: u32, y1: u32) {
	let ya = (y0 as usize).min(MAX_DIRTY_ROWS);
	let yb = (y1 as usize).min(MAX_DIRTY_ROWS);
	if ya >= yb {
		return;
	}
	let ty0 = ya >> 6;
	let ty1 = (yb - 1) >> 6;
	for ty in ty0..=ty1 {
		cols[ty] = u64::MAX;
	}
}

const fn build_rgb565_lo() -> [u32; 256] {
	let mut t = [0u32; 256];
	let mut i = 0usize;
	while i < 256 {
		let g_lo = (i >> 5) as u32 & 0x07;
		let b = i as u32 & 0x1F;
		let g_part = g_lo << 2;
		let b8 = (b << 3) | (b >> 2);
		t[i] = (b8 << 16) | (g_part << 8);
		i += 1;
	}
	t
}

const fn build_rgb565_hi() -> [u32; 256] {
	let mut t = [0u32; 256];
	let mut i = 0usize;
	while i < 256 {
		let r = (i >> 3) as u32 & 0x1F;
		let g_hi = i as u32 & 0x07;
		let r8 = (r << 3) | (r >> 2);
		let g_part = (g_hi << 5) | (g_hi >> 1);
		t[i] = OPAQUE_BLACK | (g_part << 8) | r8;
		i += 1;
	}
	t
}

const fn build_rgb555_lo() -> [u32; 256] {
	let mut t = [0u32; 256];
	let mut i = 0usize;
	while i < 256 {
		let g_lo = (i >> 5) as u32 & 0x07;
		let b = i as u32 & 0x1F;
		let g_part = (g_lo << 3) | (g_lo >> 2);
		let b8 = (b << 3) | (b >> 2);
		t[i] = (b8 << 16) | (g_part << 8);
		i += 1;
	}
	t
}

const fn build_rgb555_hi() -> [u32; 256] {
	let mut t = [0u32; 256];
	let mut i = 0usize;
	while i < 256 {
		let r = (i >> 2) as u32 & 0x1F;
		let g_hi = i as u32 & 0x03;
		let r8 = (r << 3) | (r >> 2);
		let g_part = (g_hi << 6) | (g_hi << 1);
		t[i] = OPAQUE_BLACK | (g_part << 8) | r8;
		i += 1;
	}
	t
}

static RGB565_LO: [u32; 256] = build_rgb565_lo();
static RGB565_HI: [u32; 256] = build_rgb565_hi();
static RGB555_LO: [u32; 256] = build_rgb555_lo();
static RGB555_HI: [u32; 256] = build_rgb555_hi();

const EGA_PALETTE_16: [[u8; 3]; 16] = [
	[0x00, 0x00, 0x00],
	[0x00, 0x00, 0xAA],
	[0x00, 0xAA, 0x00],
	[0x00, 0xAA, 0xAA],
	[0xAA, 0x00, 0x00],
	[0xAA, 0x00, 0xAA],
	[0xAA, 0x55, 0x00],
	[0xAA, 0xAA, 0xAA],
	[0x55, 0x55, 0x55],
	[0x55, 0x55, 0xFF],
	[0x55, 0xFF, 0x55],
	[0x55, 0xFF, 0xFF],
	[0xFF, 0x55, 0x55],
	[0xFF, 0x55, 0xFF],
	[0xFF, 0xFF, 0x55],
	[0xFF, 0xFF, 0xFF],
];

fn rgba(r: u8, g: u8, b: u8) -> u32 {
	OPAQUE_BLACK | ((b as u32) << 16) | ((g as u32) << 8) | r as u32
}

/// JS Math.round for non-negative values.
fn js_round(x: f64) -> f64 {
	(x + 0.5).floor()
}

fn default_palette() -> [u8; 768] {
	let mut pal = [0u8; 768];
	for i in 0..16 {
		pal[i * 3..i * 3 + 3].copy_from_slice(&EGA_PALETTE_16[i]);
	}
	for i in 0..16 {
		let g = js_round((i * 255) as f64 / 15.0) as u8;
		pal[(16 + i) * 3..(16 + i) * 3 + 3].fill(g);
	}
	let mut idx = 32;
	for r in 0..6 {
		for g in 0..6 {
			for b in 0..6 {
				pal[idx * 3] = js_round((r * 255) as f64 / 5.0) as u8;
				pal[idx * 3 + 1] = js_round((g * 255) as f64 / 5.0) as u8;
				pal[idx * 3 + 2] = js_round((b * 255) as f64 / 5.0) as u8;
				idx += 1;
			}
		}
	}
	pal
}

/// A 128-byte EDID 1.3 block whose preferred timing is `width` x `height` at 60 Hz, so the
/// guest's DDC probe (INT 10h AX=4F15h, BAR2 offset 0) picks the host display size.
pub fn build_synthetic_edid(width: u32, height: u32) -> [u8; 128] {
	let w = width.clamp(320, 4095);
	let h = height.clamp(200, 4095);
	let (wf, hf) = (w as f64, h as f64);
	let mut e = [0u8; 128];
	e[1..7].fill(0xFF);
	// manufacturer "VBE", product 1, serial 1, week 1 of 2026, EDID 1.3
	e[8..20].copy_from_slice(&[0x58, 0x45, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 1, 36, 1, 3]);
	// digital input, physical size in cm at 96 DPI, gamma 2.20, RGB with preferred timing
	e[20] = 0x80;
	e[21] = js_round(wf * 2.54 / 96.0).clamp(1.0, 255.0) as u8;
	e[22] = js_round(hf * 2.54 / 96.0).clamp(1.0, 255.0) as u8;
	e[23] = 120;
	e[24] = 0x0A;
	// sRGB chromaticity
	e[25..35].copy_from_slice(&[0xEE, 0x91, 0xA3, 0x54, 0x4C, 0x99, 0x26, 0x0F, 0x50, 0x54]);
	// established timings 640x480, 800x600, 1024x768, 1280x1024
	e[35] = 0xBF;
	e[36] = 0xEF;
	e[37] = 0x00;
	// standard timings: 1920x1080, 1600x900, 1440x900, 1280x1024, 1280x800, 1280x720,
	// 1024x768, 800x600, all at 60 Hz
	e[38..54].copy_from_slice(&[0xD1, 0xC0, 0xA9, 0xC0, 0x95, 0x00, 0x81, 0x80, 0x81, 0x00, 0x81, 0xC0, 0x61, 0x40, 0x45, 0x40]);

	// descriptor 1: preferred detailed timing
	let (h_blank, v_blank) = (160u32, 30u32);
	let (h_sync_off, h_sync_w, v_sync_off, v_sync_w) = (48u32, 32u32, 3u32, 6u32);
	let clock = js_round(((w + h_blank) * (h + v_blank) * 60) as f64 / 10000.0).clamp(1.0, 65535.0) as u32;
	let h_mm = js_round(wf * 25.4 / 96.0).clamp(1.0, 4095.0) as u32;
	let v_mm = js_round(hf * 25.4 / 96.0).clamp(1.0, 4095.0) as u32;
	e[54] = clock as u8;
	e[55] = (clock >> 8) as u8;
	e[56] = w as u8;
	e[57] = h_blank as u8;
	e[58] = ((((w >> 8) & 0x0F) << 4) | ((h_blank >> 8) & 0x0F)) as u8;
	e[59] = h as u8;
	e[60] = v_blank as u8;
	e[61] = ((((h >> 8) & 0x0F) << 4) | ((v_blank >> 8) & 0x0F)) as u8;
	e[62] = h_sync_off as u8;
	e[63] = h_sync_w as u8;
	e[64] = (((v_sync_off & 0x0F) << 4) | (v_sync_w & 0x0F)) as u8;
	e[65] = ((((h_sync_off >> 8) & 3) << 6) | (((h_sync_w >> 8) & 3) << 4) | (((v_sync_off >> 4) & 3) << 2) | ((v_sync_w >> 4) & 3)) as u8;
	e[66] = h_mm as u8;
	e[67] = v_mm as u8;
	e[68] = ((((h_mm >> 8) & 0x0F) << 4) | ((v_mm >> 8) & 0x0F)) as u8;
	e[71] = 0x1E;

	// descriptor 2: range limits 50-75 Hz, 30-120 kHz, 300 MHz
	e[72..90].copy_from_slice(&[0x00, 0x00, 0x00, 0xFD, 0x00, 50, 75, 30, 120, 30, 0x00, 0x0A, 0x20, 0x20, 0x20, 0x20, 0x20, 0x20]);

	// descriptor 3: monitor name, 13 bytes padded with LF then spaces
	e[93] = 0xFC;
	let name = b"vibeBox Display";
	for i in 0..13 {
		e[95 + i] = if i < name.len() {
			name[i] & 0x7F
		} else if i == name.len() {
			0x0A
		} else {
			0x20
		};
	}

	// descriptor 4: dummy
	e[111] = 0x10;

	let sum = e[..127].iter().fold(0u8, |a, &b| a.wrapping_add(b));
	e[127] = 0u8.wrapping_sub(sum);
	e
}

/// One entry of the 16-byte real-mode VBE mode table at C000:0200.
#[derive(Clone, Copy, Debug)]
pub struct VbeModeDesc {
	pub mode: u16,
	pub width: u32,
	pub height: u32,
	pub bpp: u32,
}

/// Writes one mode table entry at `phys` (ROM bytes are plain RAM here, as writeRom8 does).
pub fn write_vbe_mode_desc(ram: &mut [u8], phys: usize, m: VbeModeDesc) {
	let bpp = m.bpp;
	let pitch = m.width * bpp.div_ceil(8);
	let mem_model: u8 = if bpp == 8 { 4 } else { 6 };
	let masks: [u8; 6] = match bpp {
		15 => [5, 10, 5, 5, 5, 0],
		16 => [5, 11, 6, 5, 5, 0],
		24 | 32 => [8, 16, 8, 8, 8, 0],
		_ => [0; 6],
	};
	let w16 = |ram: &mut [u8], at: usize, v: u32| {
		ram[at] = v as u8;
		ram[at + 1] = (v >> 8) as u8;
	};
	w16(ram, phys, m.mode as u32);
	w16(ram, phys + 2, m.width);
	w16(ram, phys + 4, m.height);
	ram[phys + 6] = bpp as u8;
	ram[phys + 7] = mem_model;
	w16(ram, phys + 8, pitch);
	ram[phys + 10..phys + 16].copy_from_slice(&masks);
}

#[derive(Clone, Debug, Default)]
pub struct HwCursor {
	pub visible: bool,
	pub x: i32,
	pub y: i32,
	pub hot_x: i32,
	pub hot_y: i32,
	pub width: u32,
	pub height: u32,
	pub revision: u64,
	pub rgba: Option<Vec<u8>>,
}

#[derive(Clone, Copy)]
struct RenderCacheSlot {
	ptr: usize,
	cap: usize,
	w: u32,
	h: u32,
	bpp: u32,
	dirty_y0: u32,
	dirty_y1: u32,
	dirty_rows: [u64; DIRTY_ROW_WORDS],
	s0: u32,
	s_mid: u32,
	s_last: u32,
	valid: bool,
}

impl Default for RenderCacheSlot {
	fn default() -> Self {
		Self {
			ptr: 0,
			cap: 0,
			w: 0,
			h: 0,
			bpp: 0,
			dirty_y0: 0,
			dirty_y1: 0,
			dirty_rows: [0u64; DIRTY_ROW_WORDS],
			s0: 0,
			s_mid: 0,
			s_last: 0,
			valid: false,
		}
	}
}

/// Contiguous flat VRAM buffer backed by page-aligned anonymous mmap on native hosts so
/// `/dev/kvm` can map it directly as a zero-copy guest physical memory slot.
pub enum VramBuf {
	Owned(Vec<u8>),
	#[cfg(not(target_arch = "wasm32"))]
	Mapped(memmap2::MmapMut),
}

impl VramBuf {
	pub fn new_zeroed(len: usize) -> Self {
		#[cfg(not(target_arch = "wasm32"))]
		{
			if len >= 4096 && (len & 0xFFF) == 0 {
				if let Ok(m) = memmap2::MmapMut::map_anon(len) {
					return Self::Mapped(m);
				}
			}
		}
		Self::Owned(vec![0; len])
	}
}

impl std::ops::Deref for VramBuf {
	type Target = [u8];

	#[inline]
	fn deref(&self) -> &[u8] {
		match self {
			Self::Owned(v) => v,
			#[cfg(not(target_arch = "wasm32"))]
			Self::Mapped(m) => m,
		}
	}
}

impl std::ops::DerefMut for VramBuf {
	#[inline]
	fn deref_mut(&mut self) -> &mut [u8] {
		match self {
			Self::Owned(v) => v,
			#[cfg(not(target_arch = "wasm32"))]
			Self::Mapped(m) => m,
		}
	}
}

pub struct Svga {
	pub vram: VramBuf,
	/// Logical configured VRAM size in bytes (may exceed `vram.len()` up to `MAX_VRAM_BYTES`,
	/// with bytes above `vram.len()` allocated lazily in 4 MiB sparse chunks).
	pub configured_vram_bytes: u64,
	sparse_vram: HashMap<u64, Box<[u8]>>,
	pub lfb_base: u32,
	/// Base of the 4 KiB BAR2 block (EDID and DISPI registers).
	pub mmio_base: u32,
	pub hw_cursor: HwCursor,
	/// True while the host DOM renders the cursor; suppresses hardware cursor compositing
	/// into the rendered framebuffer while keeping `hw_cursor` metadata available to the host.
	pub host_dom_cursor_active: bool,
	pub xres: u32,
	pub yres: u32,
	pub bpp: u32,
	pub enable: u16,
	pub bank: u32,
	pub virt_width: u32,
	pub virt_height: u32,
	pub x_offset: u32,
	pub y_offset: u32,
	pub dirty: bool,
	/// Scanline band [dirty_y0, dirty_y1) touched since the last render.
	pub dirty_y0: u32,
	pub dirty_y1: u32,
	/// Separate dirty tracking for Display::present() so Machine::render() never clears
	/// unpresented scanlines.
	pub display_dirty: bool,
	/// Scanline band [display_dirty_y0, display_dirty_y1) touched since the last Display::present().
	pub display_dirty_y0: u32,
	pub display_dirty_y1: u32,
	/// Per-row dirty bitset for Display::present() (1 bit per scanline).
	display_dirty_rows: [u64; DIRTY_ROW_WORDS],
	/// Per-tile-row dirty column bitset for Display::present() (bit tx = 64px tile column tx).
	display_dirty_cols: [u64; DIRTY_ROW_WORDS],
	/// Set by a write to DISPI register 0x0B (the C000 VBE ROM's AH=00h path). The machine
	/// takes it with take_legacy_mode and runs Vga::set_mode, as vibeDos.ts onLegacyVgaMode does.
	pub pending_legacy_mode: Option<u8>,

	index_reg: u16,
	dispi_id: u16,
	pub current_vbe_mode: u16,
	palette: [u8; 768],
	palette32: [u32; 256],
	pub preferred_width: u32,
	pub preferred_height: u32,
	edid: [u8; 128],
	/// Atomically committed display geometry used by renderers so mid-mode-switch writes to
	/// XRES/YRES/BPP while DISPI is disabled never produce mixed-BPP or mixed-stride frames.
	committed_xres: u32,
	committed_yres: u32,
	committed_bpp: u32,
	committed_virt_width: u32,
	committed_x_offset: u32,
	committed_y_offset: u32,
	has_committed_mode: bool,
	disable_hold_frames: u8,
	/// Set while an orchestrated display resize is in flight so transient disabled frames
	/// keep showing the last committed SVGA geometry instead of flashing black or text mode.
	resize_hold_active: bool,
	/// Two-slot dirty-band cache keyed by output buffer pointer/capacity so double-buffered
	/// callers (such as vibe-box's GTK window) skip re-converting untouched scanlines.
	render_cache: [RenderCacheSlot; 2],
	/// 4 KiB page dirty bitset sized to `vram.len()` (128 u64s = 1 KiB at 32 MiB wasm cap).
	/// LFB writes set bits here instead of running integer divisions per write.
	dirty_pages: Box<[u64]>,
	dirty_pages_any: bool,
	/// Tracks the last internal dirty bounding box so external direct writes to
	/// `self.dirty`/`dirty_y0`/`dirty_y1` (e.g. snapshot restore) are always detected.
	tracked_dirty_y0: u32,
	tracked_dirty_y1: u32,
}

impl Svga {
	pub fn new(vram_bytes: usize) -> Svga {
		Self::with_vram_bytes(vram_bytes as u64)
	}

	/// Creates an SVGA adapter with `vram_bytes` of logical VRAM (up to `MAX_VRAM_BYTES`).
	/// Bytes up to the platform flat cap use demand-paged zeroed memory; bytes beyond the
	/// flat cap are backed by sparse 4 MiB chunks allocated strictly on first non-zero write.
	pub fn with_vram_bytes(vram_bytes: u64) -> Svga {
		let total = vram_bytes.clamp(64 * 1024, MAX_VRAM_BYTES);
		let flat_len = total.min(default_flat_vram_cap() as u64) as usize;
		let palette = default_palette();
		let mut s = Svga {
			vram: VramBuf::new_zeroed(flat_len),
			configured_vram_bytes: total,
			sparse_vram: HashMap::new(),
			lfb_base: LFB_BASE_DEFAULT,
			mmio_base: MMIO_BASE_DEFAULT,
			hw_cursor: HwCursor::default(),
			host_dom_cursor_active: true,
			xres: 640,
			yres: 480,
			bpp: 32,
			enable: 0,
			bank: 0,
			virt_width: 640,
			virt_height: 480,
			x_offset: 0,
			y_offset: 0,
			dirty: true,
			dirty_y0: 0,
			dirty_y1: 480,
			display_dirty: true,
			display_dirty_y0: 0,
			display_dirty_y1: 480,
			display_dirty_rows: [0u64; DIRTY_ROW_WORDS],
			display_dirty_cols: [0u64; DIRTY_ROW_WORDS],
			pending_legacy_mode: None,
			index_reg: 0,
			dispi_id: DISPI_ID5,
			current_vbe_mode: 0x0003,
			palette,
			palette32: [0; 256],
			preferred_width: VBE_DEFAULT_PREFERRED_WIDTH,
			preferred_height: VBE_DEFAULT_PREFERRED_HEIGHT,
			edid: build_synthetic_edid(VBE_DEFAULT_PREFERRED_WIDTH, VBE_DEFAULT_PREFERRED_HEIGHT),
			committed_xres: 640,
			committed_yres: 480,
			committed_bpp: 32,
			committed_virt_width: 640,
			committed_x_offset: 0,
			committed_y_offset: 0,
			has_committed_mode: false,
			disable_hold_frames: 0,
			resize_hold_active: false,
			render_cache: [RenderCacheSlot::default(); 2],
			dirty_pages: vec![0u64; flat_len.div_ceil(1usize << DIRTY_PAGE_SHIFT).div_ceil(64)].into_boxed_slice(),
			dirty_pages_any: false,
			tracked_dirty_y0: 0,
			tracked_dirty_y1: 480,
		};
		s.rebuild_palette32();
		s.recompute_virt_height();
		set_row_bits(&mut s.display_dirty_rows, 0, 480);
		set_full_row_cols(&mut s.display_dirty_cols, 0, 480);
		s
	}

	fn rebuild_palette32(&mut self) {
		for i in 0..256 {
			self.palette32[i] = rgba(self.palette[i * 3], self.palette[i * 3 + 1], self.palette[i * 3 + 2]);
		}
	}

	pub fn is_enabled(&self) -> bool {
		self.enable & DISPI_ENABLED != 0
	}

	/// True while DISPI is enabled or holding its last committed geometry across a
	/// VBE disable -> reconfigure -> re-enable sequence (or an in-flight dynamic resize).
	pub fn is_active_for_render(&self) -> bool {
		self.is_enabled() || (self.has_committed_mode && (self.disable_hold_frames > 0 || self.resize_hold_active))
	}

	/// Advances the brief mode-switch hold counter once per rendered frame while DISPI is disabled.
	pub fn tick_mode_switch_hold(&mut self) {
		if !self.is_enabled() && !self.resize_hold_active && self.disable_hold_frames > 0 {
			self.disable_hold_frames -= 1;
		}
	}

	/// Holds the last committed SVGA frame across transient black or text-mode frames while
	/// a dynamic display resize is in flight. Safe during normal boot because it has no effect
	/// until a mode has been committed via DISPI enable.
	pub fn set_resize_hold(&mut self, active: bool) {
		self.resize_hold_active = active;
		if active && self.has_committed_mode && !self.is_enabled() {
			self.disable_hold_frames = self.disable_hold_frames.max(SVGA_DISABLE_HOLD_FRAMES);
		}
	}

	/// True when a resize holdover is active and a committed SVGA frame exists.
	#[inline]
	pub fn is_resize_hold_active(&self) -> bool {
		self.resize_hold_active && self.has_committed_mode
	}

	/// Immediately ends any brief VBE disable hold (for example when switching back to legacy VGA).
	pub fn clear_mode_switch_hold(&mut self) {
		self.disable_hold_frames = 0;
		self.resize_hold_active = false;
		self.has_committed_mode = false;
		self.invalidate_render_cache();
	}

	fn invalidate_render_cache(&mut self) {
		for slot in &mut self.render_cache {
			slot.valid = false;
		}
	}

	fn commit_geometry(&mut self) {
		self.committed_xres = self.xres;
		self.committed_yres = self.yres;
		self.committed_bpp = self.bpp;
		self.committed_virt_width = self.virt_width;
		self.committed_x_offset = self.x_offset;
		self.committed_y_offset = self.y_offset;
		self.has_committed_mode = true;
		self.disable_hold_frames = 0;
		self.invalidate_render_cache();
	}

	/// Re-strides the previously committed direct-color framebuffer into the new geometry
	/// in-place when an orchestrated display resize changes resolution at the same color depth.
	/// Prevents a full black flash (`vram.fill(0)`) while slow guests repaint, with zero diagonal
	/// stride shear and zero heap allocation. Newly exposed right/bottom margins are zeroed.
	fn restride_committed_vram_for_resize(&mut self) -> bool {
		if !self.resize_hold_active
			|| !self.has_committed_mode
			|| self.committed_bpp != self.bpp
			|| !matches!(self.bpp, 15 | 16 | 24 | 32)
			|| self.committed_x_offset != 0
			|| self.committed_y_offset != 0
		{
			return false;
		}
		let bpp_bytes = self.bytes_per_pixel() as usize;
		if bpp_bytes == 0 {
			return false;
		}
		let old_w = self.committed_xres as usize;
		let old_h = self.committed_yres as usize;
		let old_virt_w = self.committed_virt_width.max(self.committed_xres) as usize;
		let new_w = self.xres as usize;
		let new_h = self.yres as usize;
		let new_virt_w = self.virt_width.max(self.xres) as usize;
		if old_w == 0 || old_h == 0 || new_w == 0 || new_h == 0 {
			return false;
		}
		let (Some(old_stride), Some(new_stride)) = (
			old_virt_w.checked_mul(bpp_bytes),
			new_virt_w.checked_mul(bpp_bytes),
		) else {
			return false;
		};
		let (Some(old_end), Some(new_end)) = (
			old_stride.checked_mul(old_h),
			new_stride.checked_mul(new_h),
		) else {
			return false;
		};
		if old_end > self.vram.len() || new_end > self.vram.len() {
			return false;
		}
		let copy_h = old_h.min(new_h);
		let copy_bytes = old_w.min(new_w) * bpp_bytes;
		if new_stride >= old_stride {
			// Growing (or same) stride: reverse order guarantees dst >= src and never clobbers unread rows.
			for y in (0..copy_h).rev() {
				let src = y * old_stride;
				let dst = y * new_stride;
				if src != dst {
					self.vram.copy_within(src..src + copy_bytes, dst);
				}
				if copy_bytes < new_stride {
					self.vram[dst + copy_bytes..dst + new_stride].fill(0);
				}
			}
		} else {
			// Shrinking stride: forward order guarantees dst + new_stride <= (y + 1) * old_stride.
			for y in 0..copy_h {
				let src = y * old_stride;
				let dst = y * new_stride;
				if src != dst {
					self.vram.copy_within(src..src + copy_bytes, dst);
				}
				if copy_bytes < new_stride {
					self.vram[dst + copy_bytes..dst + new_stride].fill(0);
				}
			}
		}
		if copy_h < new_h {
			self.vram[copy_h * new_stride..new_end].fill(0);
		}
		true
	}

	#[inline]
	pub(crate) fn active_geometry(&self) -> (u32, u32, u32, u32, u32, u32) {
		if self.has_committed_mode {
			(
				self.committed_xres,
				self.committed_yres,
				self.committed_bpp,
				self.committed_virt_width,
				self.committed_x_offset,
				self.committed_y_offset,
			)
		} else {
			(self.xres, self.yres, self.bpp, self.virt_width, self.x_offset, self.y_offset)
		}
	}

	pub fn active_size(&self) -> (u32, u32) {
		let (w, h, _, _, _, _) = self.active_geometry();
		(w, h)
	}

	pub fn active_bpp(&self) -> u32 {
		self.active_geometry().2
	}

	#[inline]
	fn bytes_per_pixel_for(depth: u32) -> u32 {
		match depth {
			15 | 16 => 2,
			24 => 3,
			32 => 4,
			_ => 1,
		}
	}

	pub fn is_lfb_enabled(&self) -> bool {
		self.enable & (DISPI_ENABLED | DISPI_LFB_ENABLED) == DISPI_ENABLED | DISPI_LFB_ENABLED
	}

	/// True if the 0xA0000 window is banked SVGA memory instead of planar VGA.
	/// Banked access stays enabled when DISPI_LFB_ENABLED is unset, for 8bpp or lower
	/// modes (Win3.1/FreeGEM write banked 0xA0000 with enableFlags=0x41), or when a
	/// non-zero bank is selected. High-bpp LFB modes at bank 0 stay routed to planar
	/// VGA for Vista vga.sys/vgapnp.sys compatibility.
	pub fn banked_enabled(&self) -> bool {
		self.is_enabled() && (!self.is_lfb_enabled() || self.bpp <= 8 || self.bank != 0)
	}

	pub fn bank_offset(&self) -> usize {
		self.bank as usize * 65536
	}

	/// Logical configured VRAM size in bytes (flat + sparse backing).
	#[inline]
	pub fn vram_size(&self) -> u64 {
		self.configured_vram_bytes.max(self.vram.len() as u64)
	}

	/// Number of 4 MiB sparse VRAM chunks currently allocated above the flat buffer.
	#[inline]
	pub fn allocated_sparse_vram_chunks(&self) -> usize {
		self.sparse_vram.len()
	}

	fn read_sparse(&self, off: u64, out: &mut [u8]) {
		let mut pos = 0usize;
		let mut addr = off;
		while pos < out.len() {
			let chunk_idx = addr / VRAM_CHUNK_SIZE as u64;
			let chunk_off = (addr % VRAM_CHUNK_SIZE as u64) as usize;
			let take = (VRAM_CHUNK_SIZE - chunk_off).min(out.len() - pos);
			if let Some(chunk) = self.sparse_vram.get(&chunk_idx) {
				out[pos..pos + take].copy_from_slice(&chunk[chunk_off..chunk_off + take]);
			} else {
				out[pos..pos + take].fill(0);
			}
			pos += take;
			addr += take as u64;
		}
	}

	fn write_sparse(&mut self, off: u64, data: &[u8]) {
		let mut pos = 0usize;
		let mut addr = off;
		let mut changed = false;
		while pos < data.len() {
			let chunk_idx = addr / VRAM_CHUNK_SIZE as u64;
			let chunk_off = (addr % VRAM_CHUNK_SIZE as u64) as usize;
			let take = (VRAM_CHUNK_SIZE - chunk_off).min(data.len() - pos);
			let slice = &data[pos..pos + take];
			if let Some(chunk) = self.sparse_vram.get_mut(&chunk_idx) {
				chunk[chunk_off..chunk_off + take].copy_from_slice(slice);
				changed = true;
			} else if slice.iter().any(|&b| b != 0) {
				let mut buf = Vec::new();
				if buf.try_reserve_exact(VRAM_CHUNK_SIZE).is_err() {
					return;
				}
				buf.resize(VRAM_CHUNK_SIZE, 0);
				buf[chunk_off..chunk_off + take].copy_from_slice(slice);
				self.sparse_vram.insert(chunk_idx, buf.into_boxed_slice());
				changed = true;
			}
			pos += take;
			addr += take as u64;
		}
		if changed {
			self.mark_full_dirty();
		}
	}

	pub fn read_banked(&mut self, off: u32) -> u8 {
		let a = (self.bank as u64) * 65536 + (off & 0xFFFF) as u64;
		if a < self.vram.len() as u64 {
			return self.vram[a as usize];
		}
		if a < self.vram_size() {
			let mut b = [0u8; 1];
			self.read_sparse(a, &mut b);
			return b[0];
		}
		0xFF
	}

	pub fn write_banked(&mut self, off: u32, v: u8) {
		let a = (self.bank as u64) * 65536 + (off & 0xFFFF) as u64;
		if a < self.vram.len() as u64 {
			let idx = a as usize;
			if self.vram[idx] != v {
				self.vram[idx] = v;
				self.mark_dirty_range(idx, 1);
			}
		} else if a < self.vram_size() {
			self.write_sparse(a, &[v]);
		}
	}

	pub fn take_legacy_mode(&mut self) -> Option<u8> {
		self.pending_legacy_mode.take()
	}

	pub fn bytes_per_pixel(&self) -> u32 {
		Self::bytes_per_pixel_for(self.bpp)
	}

	fn recompute_virt_height(&mut self) {
		let pitch = (self.virt_width * self.bytes_per_pixel()).max(1) as usize;
		self.virt_height = self.yres.max((self.vram.len() / pitch) as u32);
	}

	#[inline]
	fn mark_dirty_rows(&mut self, cy0: u32, cy1: u32) {
		if cy0 >= cy1 {
			return;
		}
		self.dirty = true;
		self.dirty_y0 = self.dirty_y0.min(cy0);
		self.dirty_y1 = self.dirty_y1.max(cy1);
		self.tracked_dirty_y0 = self.dirty_y0;
		self.tracked_dirty_y1 = self.dirty_y1;
		if self.display_dirty && self.display_dirty_y0 < self.display_dirty_y1 {
			self.display_dirty_y0 = self.display_dirty_y0.min(cy0);
			self.display_dirty_y1 = self.display_dirty_y1.max(cy1);
		} else {
			self.display_dirty = true;
			self.display_dirty_y0 = cy0;
			self.display_dirty_y1 = cy1;
		}
		set_row_bits(&mut self.display_dirty_rows, cy0, cy1);
		set_full_row_cols(&mut self.display_dirty_cols, cy0, cy1);
		for slot in &mut self.render_cache {
			if slot.valid {
				slot.dirty_y0 = slot.dirty_y0.min(cy0);
				slot.dirty_y1 = slot.dirty_y1.max(cy1);
				set_row_bits(&mut slot.dirty_rows, cy0, cy1);
			}
		}
	}

	#[inline]
	fn mark_dirty_rect(&mut self, cx0: u32, cy0: u32, cx1: u32, cy1: u32) {
		if cx0 >= cx1 || cy0 >= cy1 {
			return;
		}
		self.dirty = true;
		self.dirty_y0 = self.dirty_y0.min(cy0);
		self.dirty_y1 = self.dirty_y1.max(cy1);
		self.tracked_dirty_y0 = self.dirty_y0;
		self.tracked_dirty_y1 = self.dirty_y1;
		if self.display_dirty && self.display_dirty_y0 < self.display_dirty_y1 {
			self.display_dirty_y0 = self.display_dirty_y0.min(cy0);
			self.display_dirty_y1 = self.display_dirty_y1.max(cy1);
		} else {
			self.display_dirty = true;
			self.display_dirty_y0 = cy0;
			self.display_dirty_y1 = cy1;
		}
		set_row_bits(&mut self.display_dirty_rows, cy0, cy1);
		set_tile_cols(&mut self.display_dirty_cols, cx0, cy0, cx1, cy1);
		for slot in &mut self.render_cache {
			if slot.valid {
				slot.dirty_y0 = slot.dirty_y0.min(cy0);
				slot.dirty_y1 = slot.dirty_y1.max(cy1);
				set_row_bits(&mut slot.dirty_rows, cy0, cy1);
			}
		}
	}

	#[inline]
	fn mark_dirty_rows_with_cols(&mut self, cy0: u32, cy1: u32, cx0: u32, cx1: u32) {
		if cx0 == 0 && cx1 >= self.active_geometry().0 {
			self.mark_dirty_rows(cy0, cy1);
		} else {
			self.mark_dirty_rect(cx0, cy0, cx1, cy1);
		}
	}

	fn clear_dirty_pages(&mut self) {
		if self.dirty_pages_any {
			self.dirty_pages.fill(0);
			self.dirty_pages_any = false;
		}
	}

	/// Marks the whole visible frame dirty (for example after direct VRAM writes from the WASM JIT TLB).
	pub fn mark_full_dirty(&mut self) {
		let (_, yres, _, _, _, _) = self.active_geometry();
		self.clear_dirty_pages();
		self.dirty = true;
		self.dirty_y0 = 0;
		self.dirty_y1 = yres;
		self.tracked_dirty_y0 = 0;
		self.tracked_dirty_y1 = yres;
		self.display_dirty = true;
		self.display_dirty_y0 = 0;
		self.display_dirty_y1 = yres;
		self.display_dirty_rows.fill(0);
		set_row_bits(&mut self.display_dirty_rows, 0, yres);
		self.display_dirty_cols.fill(0);
		set_full_row_cols(&mut self.display_dirty_cols, 0, yres);
		for slot in &mut self.render_cache {
			if slot.valid {
				slot.dirty_y0 = 0;
				slot.dirty_y1 = yres;
				set_row_bits(&mut slot.dirty_rows, 0, yres);
			}
		}
	}

	#[inline]
	/// Marks a byte range in flat VRAM dirty for both render() and Display::present().
	pub fn mark_dirty_range(&mut self, off: usize, len: usize) {
		if len == 0 {
			return;
		}
		self.dirty = true;
		self.display_dirty = true;
		self.dirty_pages_any = true;
		let p0 = off >> DIRTY_PAGE_SHIFT;
		let p1 = off.saturating_add(len - 1) >> DIRTY_PAGE_SHIFT;
		let max_words = self.dirty_pages.len();
		let w0 = p0 >> 6;
		if w0 >= max_words {
			return;
		}
		let w1 = p1 >> 6;
		if w0 == w1 {
			let bit_start = p0 & 63;
			let count = (p1 & 63) - bit_start + 1;
			let mask = if count == 64 { u64::MAX } else { ((1u64 << count) - 1) << bit_start };
			self.dirty_pages[w0] |= mask;
		} else {
			let last_w = w1.min(max_words - 1);
			self.dirty_pages[w0] |= u64::MAX << (p0 & 63);
			for w in (w0 + 1)..last_w {
				self.dirty_pages[w] = u64::MAX;
			}
			if w1 < max_words {
				let end_bits = (p1 & 63) + 1;
				self.dirty_pages[w1] |= if end_bits == 64 { u64::MAX } else { (1u64 << end_bits) - 1 };
			} else {
				self.dirty_pages[last_w] = u64::MAX;
			}
		}
	}

	/// Converts queued 4 KiB dirty page bits into row bounds and merges them into
	/// `dirty_y0..dirty_y1` and every valid `render_cache` slot.
	fn flush_dirty_pages(&mut self) {
		if !self.dirty_pages_any {
			return;
		}
		self.dirty_pages_any = false;
		let (xres, yres, depth, virt_width, x_offset, y_offset) = self.active_geometry();
		let bpp = Self::bytes_per_pixel_for(depth) as usize;
		let stride = (xres.max(virt_width) as usize) * bpp;
		if stride == 0 || yres == 0 {
			self.dirty_pages.fill(0);
			self.mark_dirty_rows(0, yres);
			return;
		}
		let x_off = (x_offset as usize) * bpp;
		let y_off = y_offset as usize;
		let vis_end = (y_off + yres as usize).saturating_mul(stride).saturating_add(x_off);
		let vis_words = vis_end.div_ceil(1usize << DIRTY_PAGE_SHIFT).div_ceil(64).min(self.dirty_pages.len());
		let stride_i = stride as i64;
		let x_off_i = x_off as i64;
		let yres_i = yres as i64;
		let y_off_i = y_off as i64;
		let vram_last = self.vram.len().saturating_sub(1);
		let scan_words = vis_words.min(self.dirty_pages.len());
		for wi in 0..scan_words {
			let mut word = self.dirty_pages[wi];
			if word == 0 {
				continue;
			}
			self.dirty_pages[wi] = 0;
			while word != 0 {
				let bit = word.trailing_zeros() as usize;
				let run_mask = u64::MAX << bit;
				let inverted = !(word | !run_mask);
				let end_bit = if inverted == 0 { 64 } else { inverted.trailing_zeros() as usize };
				let clear_mask = if end_bit == 64 {
					u64::MAX << bit
				} else {
					((1u64 << end_bit) - 1) & (u64::MAX << bit)
				};
				word &= !clear_mask;
				let start_off = ((wi << 6) + bit) << DIRTY_PAGE_SHIFT;
				let end_off = ((((wi << 6) + end_bit) << DIRTY_PAGE_SHIFT) - 1).min(vram_last);
				let (cy0, cy1, cx0, cx1) = if start_off >= x_off {
					let rel_start = start_off - x_off;
					let rel_end = end_off - x_off;
					let ys = rel_start / stride;
					let ye = rel_end / stride + 1;
					if ye <= y_off {
						continue;
					}
					let y_start = ys.saturating_sub(y_off);
					let y_end = ye - y_off;
					if y_start >= yres as usize {
						continue;
					}
					if ys == ye - 1 && bpp > 0 {
						let x0 = ((rel_start % stride) / bpp) as u32;
						let x1 = (((rel_end % stride) / bpp) as u32 + 1).min(xres);
						(y_start as u32, (y_end as u32).min(yres), x0.min(xres), x1)
					} else {
						(y_start as u32, (y_end as u32).min(yres), 0, xres)
					}
				} else {
					let y_start = (start_off as i64 - x_off_i).div_euclid(stride_i) - y_off_i;
					let y_end = (end_off as i64 - x_off_i).div_euclid(stride_i) - y_off_i + 1;
					if y_end <= 0 || y_start >= yres_i {
						continue;
					}
					(y_start.max(0) as u32, y_end.min(yres_i) as u32, 0, xres)
				};
				self.mark_dirty_rows_with_cols(cy0, cy1, cx0, cx1);
			}
		}
	}

	pub fn edid(&self) -> &[u8; 128] {
		&self.edid
	}

	pub fn preferred_display_size(&self) -> (u32, u32) {
		(
			if self.preferred_width == 0 { VBE_DEFAULT_PREFERRED_WIDTH } else { self.preferred_width },
			if self.preferred_height == 0 { VBE_DEFAULT_PREFERRED_HEIGHT } else { self.preferred_height },
		)
	}

	/// Sets the host display size the EDID and the dynamic VBE modes report. Call
	/// sync_dynamic_vbe_rom_modes afterwards to update the mode table in the C000 ROM.
	pub fn set_preferred_display_size(&mut self, width: u32, height: u32) -> (u32, u32) {
		let w = ((js_round(width as f64 / 2.0) * 2.0) as u32).clamp(320, DISPI_MAX_XRES);
		let h = ((js_round(height as f64 / 2.0) * 2.0) as u32).clamp(200, DISPI_MAX_YRES);
		self.preferred_width = w;
		self.preferred_height = h;
		self.edid = build_synthetic_edid(w, h);
		(w, h)
	}

	/// Rewrites the 0x160/0x161 entries of the VBE mode table at C000:0200 to the preferred size.
	pub fn sync_dynamic_vbe_rom_modes(&self, ram: &mut [u8]) {
		let (width, height) = self.preferred_display_size();
		let base = 0xC0000 + 0x0200;
		if ram.len() < base + 64 * 16 {
			return;
		}
		for i in 0..64 {
			let phys = base + i * 16;
			let mode = u16::from_le_bytes([ram[phys], ram[phys + 1]]);
			if mode == 0 {
				break;
			}
			if mode == VBE_DYNAMIC_MODE_16BPP
				|| mode == VBE_DYNAMIC_MODE_32BPP
				|| mode == VBE_DYNAMIC_MODE_32BPP_ALT
			{
				let bpp = if mode == VBE_DYNAMIC_MODE_16BPP { 16 } else { 32 };
				write_vbe_mode_desc(ram, phys, VbeModeDesc { mode, width, height, bpp });
			}
		}
	}

	/// BAR0 moved by the guest's PCI configuration; bases under 1 MiB are ignored.
	pub fn relocate_lfb(&mut self, base: u32) {
		if base >= 0x100000 {
			self.lfb_base = base;
		}
	}

	/// BAR2 moved; never maps over low RAM (an older snapshot can restore BAR2 as 0).
	pub fn relocate_mmio(&mut self, base: u32) {
		let b = base & !0xFFF;
		if b >= 0x100000 {
			self.mmio_base = b;
		}
	}

	fn read_dispi(&self, index: u16) -> u16 {
		let caps = self.enable & DISPI_GETCAPS != 0;
		match index {
			DISPI_INDEX_ID => self.dispi_id,
			DISPI_INDEX_XRES => (if caps { DISPI_MAX_XRES } else { self.xres }) as u16,
			DISPI_INDEX_YRES => (if caps { DISPI_MAX_YRES } else { self.yres }) as u16,
			DISPI_INDEX_BPP => (if caps { DISPI_MAX_BPP } else { self.bpp }) as u16,
			DISPI_INDEX_ENABLE => self.enable,
			DISPI_INDEX_BANK => self.bank as u16,
			DISPI_INDEX_VIRT_WIDTH => self.virt_width as u16,
			DISPI_INDEX_VIRT_HEIGHT => self.virt_height as u16,
			DISPI_INDEX_X_OFFSET => self.x_offset as u16,
			DISPI_INDEX_Y_OFFSET => self.y_offset as u16,
			DISPI_INDEX_VIDEO_MEMORY_64K => (self.vram_size() / 65536).min(u16::MAX as u64) as u16,
			DISPI_INDEX_CURRENT_VBE_MODE => self.current_vbe_mode,
			DISPI_INDEX_LFB_LO => self.lfb_base as u16,
			DISPI_INDEX_LFB_HI => (self.lfb_base >> 16) as u16,
			_ => 0,
		}
	}

	fn write_dispi(&mut self, index: u16, v: u16) {
		let v32 = v as u32;
		match index {
			DISPI_INDEX_ID => {
				if (DISPI_ID0..=DISPI_ID5).contains(&v) {
					self.dispi_id = v;
				}
			}
			DISPI_INDEX_XRES => {
				if !self.is_enabled() && v32 > 0 && v32 <= DISPI_MAX_XRES {
					self.xres = v32;
					self.virt_width = v32;
					self.recompute_virt_height();
				}
			}
			DISPI_INDEX_YRES => {
				if !self.is_enabled() && v32 > 0 && v32 <= DISPI_MAX_YRES {
					self.yres = v32;
					self.recompute_virt_height();
				}
			}
			DISPI_INDEX_BPP => {
				if !self.is_enabled() && matches!(v, 4 | 8 | 15 | 16 | 24 | 32) {
					self.bpp = v32;
					self.recompute_virt_height();
				}
			}
			DISPI_INDEX_ENABLE => {
				let was_enabled = self.is_enabled();
				self.enable = v;
				if !was_enabled && v & DISPI_ENABLED != 0 {
					let same_committed = self.has_committed_mode
						&& self.committed_xres == self.xres
						&& self.committed_yres == self.yres
						&& self.committed_bpp == self.bpp
						&& self.committed_virt_width == self.virt_width.max(self.xres);
					self.virt_width = self.virt_width.max(self.xres);
					self.x_offset = 0;
					self.y_offset = 0;
					self.bank = 0;
					self.recompute_virt_height();
					// When an orchestrated display resize holds the committed mode and the guest
					// re-enables without DISPI_NOCLEARMEM: preserve VRAM verbatim on same-mode
					// re-enable, and re-stride row-by-row on same-bpp geometry changes so slow
					// guests (e.g. WinXP on browser WASM) never flash 95-100% black while repainting
					// and never show diagonal stride shear. BPP/offset changes or un-orchestrated
					// mode switches still clear VRAM to zero.
					if v & DISPI_NOCLEARMEM == 0 && !(self.resize_hold_active && same_committed) {
						let restrided = self.restride_committed_vram_for_resize();
						if std::env::var_os("VIBEBOX_RESIZE_LOG").is_some() {
							eprintln!(
								"[svga] enable {}x{}x{} from {}x{}x{} hold={} same={} restrided={}",
								self.xres, self.yres, self.bpp,
								self.committed_xres, self.committed_yres, self.committed_bpp,
								self.resize_hold_active, same_committed, restrided
							);
						}
						if !restrided {
							let visible = ((self.virt_width * self.yres * self.bytes_per_pixel()) as usize).min(self.vram.len());
							self.vram[..visible].fill(0);
						}
					}
					self.commit_geometry();
					self.mark_full_dirty();
				} else if was_enabled && v & DISPI_ENABLED == 0 {
					self.flush_dirty_pages();
					self.disable_hold_frames = SVGA_DISABLE_HOLD_FRAMES;
				}
			}
			DISPI_INDEX_BANK => {
				let banks = (self.vram_size() / 65536).max(1).min(u32::MAX as u64) as u32;
				self.bank = v32 % banks;
			}
			DISPI_INDEX_VIRT_WIDTH => {
				let max_w = ((self.vram.len() / self.bytes_per_pixel().max(1) as usize) as u32).min(0xFFFF);
				let next = self.xres.max(max_w.min(v32));
				if next != self.virt_width {
					self.virt_width = next;
					self.recompute_virt_height();
					if self.is_enabled() {
						self.committed_virt_width = self.virt_width;
					}
					self.mark_full_dirty();
				}
			}
			DISPI_INDEX_VIRT_HEIGHT => {
				self.recompute_virt_height();
				if v32 >= self.yres && v32 <= self.virt_height {
					self.virt_height = v32;
				}
			}
			DISPI_INDEX_X_OFFSET => {
				if v32 != self.x_offset {
					self.x_offset = v32;
					if self.is_enabled() {
						self.committed_x_offset = self.x_offset;
					}
					self.mark_full_dirty();
				}
			}
			DISPI_INDEX_Y_OFFSET => {
				if v32 != self.y_offset {
					self.y_offset = v32;
					if self.is_enabled() {
						self.committed_y_offset = self.y_offset;
					}
					self.mark_full_dirty();
				}
			}
			DISPI_INDEX_LEGACY_MODE => {
				self.enable &= !DISPI_ENABLED;
				if !self.is_resize_hold_active() {
					self.disable_hold_frames = 0;
					self.has_committed_mode = false;
					self.invalidate_render_cache();
				} else {
					self.disable_hold_frames = self.disable_hold_frames.max(SVGA_DISABLE_HOLD_FRAMES);
				}
				self.bank = 0;
				self.x_offset = 0;
				self.y_offset = 0;
				self.clear_dirty_pages();
				self.pending_legacy_mode = Some(v as u8);
			}
			DISPI_INDEX_CURRENT_VBE_MODE => self.current_vbe_mode = v,
			_ => {}
		}
	}

	/// Port read of `size` bytes (1, 2 or 4). A 4-byte read takes its high half from port + 2,
	/// which no device decodes for 0x1CE/0x1CF, as memory.ts in32 composes it.
	pub fn io_read(&mut self, port: u16, size: u8) -> u32 {
		let r16 = |s: &Svga, p: u16| -> u32 {
			match p {
				DISPI_INDEX_PORT => s.index_reg as u32,
				DISPI_DATA_PORT => s.read_dispi(s.index_reg) as u32,
				_ => 0xFFFF,
			}
		};
		match size {
			1 => match port {
				DISPI_INDEX_PORT => (self.index_reg & 0xFF) as u32,
				DISPI_DATA_PORT => (self.read_dispi(self.index_reg) & 0xFF) as u32,
				_ => 0xFF,
			},
			2 => r16(self, port),
			_ => r16(self, port) | (r16(self, port.wrapping_add(2)) << 16),
		}
	}

	pub fn io_write(&mut self, port: u16, size: u8, v: u32) {
		let mask = if size == 1 { 0xFF } else { 0xFFFF };
		let w = (v & mask) as u16;
		match port {
			DISPI_INDEX_PORT => self.index_reg = w,
			DISPI_DATA_PORT => self.write_dispi(self.index_reg, w),
			_ => {}
		}
		if size == 4 && Self::owns_port(port.wrapping_add(2)) {
			self.io_write(port.wrapping_add(2), 2, v >> 16);
		}
	}

	/// True if the port belongs to this adapter.
	pub fn owns_port(port: u16) -> bool {
		matches!(port, DISPI_INDEX_PORT | DISPI_DATA_PORT)
	}

	fn mmio_read8(&self, off: u32) -> u8 {
		let off = off & 0xFFF;
		if off < 0x400 {
			return self.edid.get(off as usize).copied().unwrap_or(0);
		}
		if (0x500..0x520).contains(&off) {
			let val = self.read_dispi(((off - 0x500) >> 1) as u16);
			return if off & 1 == 0 { val as u8 } else { (val >> 8) as u8 };
		}
		if (0x600..0x604).contains(&off) {
			return 0x1E;
		}
		0
	}

	fn mmio_write8(&mut self, off: u32, v: u8) {
		let off = off & 0xFFF;
		if (0x500..0x520).contains(&off) {
			let idx = ((off - 0x500) >> 1) as u16;
			let cur = self.read_dispi(idx);
			let next = if off & 1 == 0 { (cur & 0xFF00) | v as u16 } else { (cur & 0x00FF) | ((v as u16) << 8) };
			self.write_dispi(idx, next);
		}
	}

	fn mmio_read16(&self, off: u32) -> u32 {
		let off = off & 0xFFF;
		if (0x500..0x520).contains(&off) && off & 1 == 0 {
			return self.read_dispi(((off - 0x500) >> 1) as u16) as u32;
		}
		self.mmio_read8(off) as u32 | ((self.mmio_read8((off + 1) & 0xFFF) as u32) << 8)
	}

	fn mmio_write16(&mut self, off: u32, v: u32) {
		let off = off & 0xFFF;
		if (0x500..0x520).contains(&off) && off & 1 == 0 {
			self.write_dispi(((off - 0x500) >> 1) as u16, v as u16);
			return;
		}
		self.mmio_write8(off, v as u8);
		self.mmio_write8((off + 1) & 0xFFF, (v >> 8) as u8);
	}

	/// Read of `size` bytes at `off` inside the BAR2 block.
	pub fn mmio_read(&mut self, off: u32, size: u8) -> u32 {
		let off = off & 0xFFF;
		match size {
			1 => self.mmio_read8(off) as u32,
			2 => self.mmio_read16(off),
			_ => {
				if off == 0x600 {
					return 0x1E1E_1E1E;
				}
				self.mmio_read16(off) | (self.mmio_read16((off + 2) & 0xFFF) << 16)
			}
		}
	}

	pub fn mmio_write(&mut self, off: u32, size: u8, v: u32) {
		let off = off & 0xFFF;
		match size {
			1 => self.mmio_write8(off, v as u8),
			2 => self.mmio_write16(off, v),
			_ => {
				self.mmio_write16(off, v & 0xFFFF);
				self.mmio_write16((off + 2) & 0xFFF, v >> 16);
			}
		}
	}

	/// Read a single byte at `off` within logical VRAM (flat or sparse backing).
	/// Returns `0xFF` if `off` is past configured VRAM.
	#[inline]
	pub fn lfb_read_byte(&self, off: u64) -> u8 {
		let flat_len = self.vram.len() as u64;
		if off < flat_len {
			return self.vram[off as usize];
		}
		if off < self.vram_size() {
			let mut b = [0u8; 1];
			self.read_sparse(off, &mut b);
			return b[0];
		}
		0xFF
	}

	/// LFB read at `off`. An access that runs past VRAM reads all 0xFF, as svga.ts does.
	pub fn lfb_read(&mut self, off: u32, buf: &mut [u8]) {
		let o = off as u64;
		let Some(end) = o.checked_add(buf.len() as u64) else {
			buf.fill(0xFF);
			return;
		};
		let flat_len = self.vram.len() as u64;
		if end <= flat_len {
			let s = o as usize;
			buf.copy_from_slice(&self.vram[s..s + buf.len()]);
			return;
		}
		if end > self.vram_size() {
			buf.fill(0xFF);
			return;
		}
		if o >= flat_len {
			self.read_sparse(o, buf);
			return;
		}
		let flat_part = (flat_len - o) as usize;
		buf[..flat_part].copy_from_slice(&self.vram[o as usize..]);
		self.read_sparse(flat_len, &mut buf[flat_part..]);
	}

	/// LFB write at `off`. An access that runs past VRAM is dropped, as svga.ts does.
	pub fn lfb_write(&mut self, off: u32, data: &[u8]) {
		let o = off as u64;
		let Some(end) = o.checked_add(data.len() as u64) else {
			return;
		};
		let flat_len = self.vram.len() as u64;
		if end <= flat_len {
			let s = o as usize;
			let dst = &mut self.vram[s..s + data.len()];
			if dst != data {
				dst.copy_from_slice(data);
				self.mark_dirty_range(s, data.len());
			}
			return;
		}
		if end > self.vram_size() {
			return;
		}
		if o >= flat_len {
			self.write_sparse(o, data);
			return;
		}
		let flat_part = (flat_len - o) as usize;
		let s = o as usize;
		let dst = &mut self.vram[s..];
		if dst != &data[..flat_part] {
			dst.copy_from_slice(&data[..flat_part]);
			self.mark_dirty_range(s, flat_part);
		}
		self.write_sparse(flat_len, &data[flat_part..]);
	}

	pub fn set_palette_entry(&mut self, i: u8, r: u8, g: u8, b: u8) {
		let i = i as usize;
		let base = i * 3;
		if self.palette[base] == r && self.palette[base + 1] == g && self.palette[base + 2] == b {
			return;
		}
		self.palette[base] = r;
		self.palette[base + 1] = g;
		self.palette[base + 2] = b;
		self.palette32[i] = rgba(r, g, b);
		if self.active_bpp() <= 8 {
			self.mark_full_dirty();
		}
	}

	/// Replaces the palette with 8-bit RGB triplets.
	pub fn set_palette(&mut self, rgb: &[u8]) {
		let n = rgb.len().min(768);
		let changed = &self.palette[..n] != &rgb[..n];
		if changed {
			self.palette[..n].copy_from_slice(&rgb[..n]);
			self.rebuild_palette32();
		}
		let pal_visible = changed && self.active_bpp() <= 8;
		if self.is_enabled() {
			if !self.has_committed_mode || pal_visible {
				self.commit_geometry();
			}
		} else if !self.resize_hold_active && self.disable_hold_frames == 0 {
			self.has_committed_mode = false;
			self.invalidate_render_cache();
		}
		if pal_visible {
			self.mark_full_dirty();
		}
	}

	/// Copies the 6-bit VGA DAC into the 8 bpp palette, as vibeDos.ts does before rendering
	/// an 8 bpp DISPI mode whenever Vga::dac_dirty is set.
	pub fn load_vga_dac(&mut self, dac: &[u8]) {
		let x = |v: u8| {
			let c = v & 0x3F;
			(c << 2) | (c >> 4)
		};
		let mut changed = false;
		for i in 0..256.min(dac.len() / 3) {
			let r = x(dac[i * 3]);
			let g = x(dac[i * 3 + 1]);
			let b = x(dac[i * 3 + 2]);
			let base = i * 3;
			if self.palette[base] != r || self.palette[base + 1] != g || self.palette[base + 2] != b {
				self.palette[base] = r;
				self.palette[base + 1] = g;
				self.palette[base + 2] = b;
				self.palette32[i] = rgba(r, g, b);
				changed = true;
			}
		}
		if changed {
			self.mark_full_dirty();
		}
	}

	pub fn palette(&self) -> &[u8; 768] {
		&self.palette
	}

	/// Controls whether the host DOM draws the cursor. When true, the SVGA hardware cursor is
	/// not composited into rendered frames, preventing duplicate cursors while preserving
	/// `hw_cursor` shape/hotspot/visibility for host cursor rendering.
	pub fn set_host_dom_cursor_active(&mut self, active: bool) {
		if self.host_dom_cursor_active == active {
			return;
		}
		self.host_dom_cursor_active = active;
		if self.hw_cursor.visible && self.hw_cursor.rgba.is_some() {
			self.mark_full_dirty();
		}
	}

	pub fn is_host_dom_cursor_active(&self) -> bool {
		self.host_dom_cursor_active
	}

	fn hw_cursor_rect(&self) -> Option<(u32, u32, u32, u32)> {
		if !self.hw_cursor.visible || self.hw_cursor.rgba.is_none() || self.hw_cursor.width == 0 || self.hw_cursor.height == 0 {
			return None;
		}
		let (xres, yres, _, _, _, _) = self.active_geometry();
		let ox = self.hw_cursor.x - self.hw_cursor.hot_x;
		let oy = self.hw_cursor.y - self.hw_cursor.hot_y;
		let x0 = ox.max(0) as u32;
		let y0 = oy.max(0) as u32;
		let x1 = (ox + self.hw_cursor.width as i32).min(xres as i32).max(0) as u32;
		let y1 = (oy + self.hw_cursor.height as i32).min(yres as i32).max(0) as u32;
		(x0 < x1 && y0 < y1).then_some((x0, y0, x1, y1))
	}

	pub fn set_hw_cursor(&mut self, visible: bool, width: u32, height: u32, hot_x: i32, hot_y: i32, rgba: Option<Vec<u8>>) {
		let prev_rect = if !self.host_dom_cursor_active { self.hw_cursor_rect() } else { None };
		self.hw_cursor.visible = visible;
		self.hw_cursor.width = width;
		self.hw_cursor.height = height;
		self.hw_cursor.hot_x = hot_x;
		self.hw_cursor.hot_y = hot_y;
		self.hw_cursor.revision = self.hw_cursor.revision.wrapping_add(1);
		self.hw_cursor.rgba = rgba;
		if !self.host_dom_cursor_active {
			if let Some((x0, y0, x1, y1)) = prev_rect {
				self.mark_dirty_rect(x0, y0, x1, y1);
			}
			if let Some((x0, y0, x1, y1)) = self.hw_cursor_rect() {
				self.mark_dirty_rect(x0, y0, x1, y1);
			}
		}
	}

	pub fn move_hw_cursor(&mut self, x: i32, y: i32) {
		if self.hw_cursor.x == x && self.hw_cursor.y == y {
			return;
		}
		let prev_rect = if !self.host_dom_cursor_active { self.hw_cursor_rect() } else { None };
		self.hw_cursor.x = x;
		self.hw_cursor.y = y;
		if !self.host_dom_cursor_active {
			if let Some((x0, y0, x1, y1)) = prev_rect {
				self.mark_dirty_rect(x0, y0, x1, y1);
			}
			if let Some((x0, y0, x1, y1)) = self.hw_cursor_rect() {
				self.mark_dirty_rect(x0, y0, x1, y1);
			}
		}
	}

	/// Alpha-blends `hw_cursor` into a rendered rectangle `out` covering (rx, ry, rw, rh).
	/// No-op while `host_dom_cursor_active` is true so no duplicate cursor is drawn.
	fn composite_hw_cursor_rect(&self, out: &mut [u32], rx: u32, ry: u32, rw: u32, rh: u32) {
		if self.host_dom_cursor_active || !self.hw_cursor.visible || rw == 0 || rh == 0 {
			return;
		}
		let Some(src) = self.hw_cursor.rgba.as_deref() else {
			return;
		};
		let cw = self.hw_cursor.width as i32;
		let ch = self.hw_cursor.height as i32;
		let needed = (self.hw_cursor.width as usize)
			.checked_mul(self.hw_cursor.height as usize)
			.and_then(|n| n.checked_mul(4));
		if cw <= 0 || ch <= 0 || needed.is_none_or(|n| src.len() < n) {
			return;
		}
		let ox = self.hw_cursor.x.saturating_sub(self.hw_cursor.hot_x);
		let oy = self.hw_cursor.y.saturating_sub(self.hw_cursor.hot_y);
		let rx0 = rx as i32;
		let ry0 = ry as i32;
		let rx1 = rx0.saturating_add(rw as i32);
		let ry1 = ry0.saturating_add(rh as i32);
		let ix0 = ox.max(rx0);
		let iy0 = oy.max(ry0);
		let ix1 = ox.saturating_add(cw).min(rx1);
		let iy1 = oy.saturating_add(ch).min(ry1);
		if ix0 >= ix1 || iy0 >= iy1 {
			return;
		}
		let stride = rw as usize;
		for py in iy0..iy1 {
			let cy = (py - oy) as usize;
			let dy = (py - ry0) as usize;
			for px in ix0..ix1 {
				let cx = (px - ox) as usize;
				let si = (cy * cw as usize + cx) * 4;
				let a = src[si + 3] as u32;
				if a == 0 {
					continue;
				}
				let di = dy * stride + (px - rx0) as usize;
				if a == 255 {
					out[di] = rgba(src[si], src[si + 1], src[si + 2]);
				} else {
					let dst = out[di];
					let dr = dst & 0xFF;
					let dg = (dst >> 8) & 0xFF;
					let db = (dst >> 16) & 0xFF;
					let inv = 255 - a;
					let rr = ((src[si] as u32 * a + dr * inv) / 255) as u8;
					let gg = ((src[si + 1] as u32 * a + dg * inv) / 255) as u8;
					let bb = ((src[si + 2] as u32 * a + db * inv) / 255) as u8;
					out[di] = rgba(rr, gg, bb);
				}
			}
		}
	}

	/// Renders the enabled mode into `out` (bytes R, G, B, A per pixel) and returns (w, h).
	/// Only converts scanlines touched since the last render into `out`.
	pub fn render(&mut self, out: &mut Vec<u32>) -> (u32, u32) {
		self.flush_dirty_pages();
		let (w, h, depth, _, _, _) = self.active_geometry();
		let n = (w * h) as usize;
		if n == 0 {
			out.clear();
			self.dirty = false;
			self.dirty_y0 = 0;
			self.dirty_y1 = 0;
			return (w, h);
		}
		let ptr = out.as_ptr() as usize;
		let cap = out.capacity();
		if out.len() == n {
			if let Some(idx) = self.render_cache.iter().position(|s| {
				s.valid
					&& s.ptr == ptr
					&& s.cap == cap
					&& s.w == w
					&& s.h == h
					&& s.bpp == depth
					&& out[0] == s.s0
					&& out[n / 2] == s.s_mid
					&& out[n - 1] == s.s_last
			}) {
				// Pick up any direct `svga.dirty = true` range set by external callers (e.g. restore).
				if self.dirty
					&& (self.dirty_y0 != self.tracked_dirty_y0 || self.dirty_y1 != self.tracked_dirty_y1)
				{
					let ext_y0 = self.dirty_y0.min(h);
					let ext_y1 = self.dirty_y1.clamp(ext_y0, h);
					if ext_y1 > ext_y0 {
						for s in &mut self.render_cache {
							if s.valid {
								s.dirty_y0 = s.dirty_y0.min(ext_y0);
								s.dirty_y1 = s.dirty_y1.max(ext_y1);
								set_row_bits(&mut s.dirty_rows, ext_y0, ext_y1);
							}
						}
					}
				}
				let y0 = self.render_cache[idx].dirty_y0.min(h);
				let y1 = self.render_cache[idx].dirty_y1.clamp(y0, h);
				if y1 > y0 {
					let rows = self.render_cache[idx].dirty_rows;
					self.render_cache[idx].dirty_rows.fill(0);
					let mut y = y0 as usize;
					let end_y = y1 as usize;
					while y < end_y {
						let wi = y >> 6;
						let bit = y & 63;
						let shifted = rows[wi] >> bit;
						if shifted == 0 {
							y = (wi + 1) << 6;
							continue;
						}
						let first_off = shifted.trailing_zeros() as usize;
						let ry0 = y + first_off;
						if ry0 >= end_y {
							break;
						}
						let mut ry1 = ry0;
						while ry1 < end_y {
							let cw = ry1 >> 6;
							let cb = ry1 & 63;
							let ones = !(rows[cw] >> cb);
							let run = ones.trailing_zeros() as usize;
							let step = run.min(64 - cb);
							ry1 = (ry1 + step).min(end_y);
							if cb + step < 64 {
								break;
							}
						}
						let r0 = ry0 as u32;
						let r1 = ry1 as u32;
						self.convert_rows(out, r0, r1);
						let start = (r0 * w) as usize;
						let end = (r1 * w) as usize;
						self.composite_hw_cursor_rect(&mut out[start..end], 0, r0, w, r1 - r0);
						y = ry1;
					}
				}
				self.render_cache[idx].dirty_y0 = h;
				self.render_cache[idx].dirty_y1 = 0;
				self.render_cache[idx].dirty_rows.fill(0);
				self.render_cache[idx].s0 = out[0];
				self.render_cache[idx].s_mid = out[n / 2];
				self.render_cache[idx].s_last = out[n - 1];
				if idx == 1 {
					self.render_cache.swap(0, 1);
				}
				self.dirty = false;
				self.dirty_y0 = h;
				self.dirty_y1 = 0;
				self.tracked_dirty_y0 = h;
				self.tracked_dirty_y1 = 0;
				return (w, h);
			}
		}
		self.render_rows_inner(out, 0, h);
		if out.len() == n {
			let prev_ok = self.render_cache[0].valid
				&& self.render_cache[0].w == w
				&& self.render_cache[0].h == h
				&& self.render_cache[0].bpp == depth;
			if prev_ok {
				self.render_cache[1] = self.render_cache[0];
			} else {
				self.render_cache[1].valid = false;
			}
			self.render_cache[0] = RenderCacheSlot {
				ptr: out.as_ptr() as usize,
				cap: out.capacity(),
				w,
				h,
				bpp: depth,
				dirty_y0: h,
				dirty_y1: 0,
				dirty_rows: [0u64; DIRTY_ROW_WORDS],
				s0: out[0],
				s_mid: out[n / 2],
				s_last: out[n - 1],
				valid: true,
			};
		}
		(w, h)
	}

	/// Renders only scanlines [y0, y1) of the frame into `out`, which keeps its other rows.
	/// Pass dirty_y0/dirty_y1 to redraw what the guest changed since the last render. The
	/// rows convert in parallel bands (src/raster.rs).
	pub fn render_rows(&mut self, out: &mut Vec<u32>, y0: u32, y1: u32) -> (u32, u32) {
		self.flush_dirty_pages();
		self.invalidate_render_cache();
		self.render_rows_inner(out, y0, y1)
	}

	fn render_rows_inner(&mut self, out: &mut Vec<u32>, y0: u32, y1: u32) -> (u32, u32) {
		let (w, h, _, _, _, _) = self.active_geometry();
		let n = (w * h) as usize;
		let mut y0 = y0.min(h);
		let mut y1 = y1.clamp(y0, h);
		if out.len() != n {
			// Force full conversion when resizing `out` so partial bands never fill untouched rows with black.
			y0 = 0;
			y1 = h;
			out.clear();
			// convert_rows writes every element in [0..n] (or fills OPAQUE_BLACK on overflow).
			out.reserve(n);
			unsafe { out.set_len(n) };
		}
		self.convert_rows(out, y0, y1);
		if y1 > y0 {
			let start = (y0 * w) as usize;
			let end = (y1 * w) as usize;
			self.composite_hw_cursor_rect(&mut out[start..end], 0, y0, w, y1 - y0);
		}
		self.dirty = false;
		self.dirty_y0 = h;
		self.dirty_y1 = 0;
		self.tracked_dirty_y0 = h;
		self.tracked_dirty_y1 = 0;
		(w, h)
	}

	/// Converts scanlines [y0, y1) into `out`, a full xres x yres frame, without touching
	/// device state. A Web Worker that owns a band of the frame calls this for its rows.
	pub fn convert_rows(&self, out: &mut [u32], y0: u32, y1: u32) {
		let (xres, _, depth, virt_width, x_offset, y_offset) = self.active_geometry();
		let width = xres as usize;
		let bpp = Self::bytes_per_pixel_for(depth) as usize;
		let Some(stride) = (xres.max(virt_width) as usize).checked_mul(bpp) else {
			out.fill(OPAQUE_BLACK);
			return;
		};
		let Some(x_off) = (x_offset as usize).checked_mul(bpp) else {
			out.fill(OPAQUE_BLACK);
			return;
		};
		let y_off = y_offset as usize;
		let vram = &self.vram[..];
		let pal32 = &self.palette32;
		crate::raster::rows(out, width, y0 as usize, y1 as usize, |y, line| {
			let Some(row_src) = y
				.checked_add(y_off)
				.and_then(|r| r.checked_mul(stride))
				.and_then(|o| o.checked_add(x_off))
			else {
				line.fill(OPAQUE_BLACK);
				return;
			};
			convert_line(depth, bpp, vram, pal32, row_src, line);
		});
	}

	/// Converts the rectangle (x, y, w, h) of the visible frame into `out` (w pixels per row)
	/// without touching device state: one dirty tile for the browser display.
	pub fn convert_rect(&self, x: u32, y: u32, w: u32, h: u32, out: &mut [u32]) {
		let (xres, _, depth, virt_width, x_offset, y_offset) = self.active_geometry();
		let bpp = Self::bytes_per_pixel_for(depth) as usize;
		let Some(stride) = (xres.max(virt_width) as usize).checked_mul(bpp) else {
			out.fill(OPAQUE_BLACK);
			return;
		};
		let Some(x_off) = (x_offset as usize)
			.checked_add(x as usize)
			.and_then(|px| px.checked_mul(bpp))
		else {
			out.fill(OPAQUE_BLACK);
			return;
		};
		let wu = w as usize;
		for r in 0..h as usize {
			let Some(dst_start) = r.checked_mul(wu) else {
				break;
			};
			let Some(dst_end) = dst_start.checked_add(wu).filter(|&e| e <= out.len()) else {
				break;
			};
			let line = &mut out[dst_start..dst_end];
			let Some(row_src) = (y as usize)
				.checked_add(r)
				.and_then(|row| row.checked_add(y_offset as usize))
				.and_then(|row| row.checked_mul(stride))
				.and_then(|o| o.checked_add(x_off))
			else {
				line.fill(OPAQUE_BLACK);
				continue;
			};
			convert_line(depth, bpp, &self.vram, &self.palette32, row_src, line);
		}
		self.composite_hw_cursor_rect(out, x, y, w, h);
	}

	/// A 64-bit hash of the VRAM bytes convert_rect reads for this rectangle, so a display
	/// can tell which tiles changed without converting them or keeping a previous frame.
	pub fn rect_hash(&self, x: u32, y: u32, w: u32, h: u32) -> u64 {
		let (xres, _, depth, virt_width, x_offset, y_offset) = self.active_geometry();
		let bpp = Self::bytes_per_pixel_for(depth) as usize;
		let mut hash = 0xCBF2_9CE4_8422_2325u64;
		let (Some(stride), Some(x_off), Some(len)) = (
			(xres.max(virt_width) as usize).checked_mul(bpp),
			(x_offset as usize).checked_add(x as usize).and_then(|px| px.checked_mul(bpp)),
			(w as usize).checked_mul(bpp),
		) else {
			return hash;
		};
		let vram_len = self.vram.len();
		let fast_start = (y as usize)
			.checked_add(y_offset as usize)
			.and_then(|row| row.checked_mul(stride))
			.and_then(|o| o.checked_add(x_off));
		let fast_end = if h > 0 {
			(y as usize)
				.checked_add(h as usize - 1)
				.and_then(|row| row.checked_add(y_offset as usize))
				.and_then(|row| row.checked_mul(stride))
				.and_then(|o| o.checked_add(x_off))
				.and_then(|o| o.checked_add(len))
		} else {
			None
		};
		if let (Some(mut s), Some(end)) = (fast_start, fast_end) {
			if end <= vram_len {
				let len_u64 = len as u64;
				for _ in 0..h as usize {
					hash = hash_bytes(hash ^ len_u64, &self.vram[s..s + len]);
					s = s.saturating_add(stride);
				}
			} else {
				for r in 0..h as usize {
					let row = (y as usize)
						.checked_add(r)
						.and_then(|row| row.checked_add(y_offset as usize))
						.and_then(|row| row.checked_mul(stride))
						.and_then(|o| o.checked_add(x_off))
						.and_then(|row_s| self.vram.get(row_s..row_s.saturating_add(len).min(vram_len)))
						.unwrap_or(&[]);
					hash = hash_bytes(hash ^ row.len() as u64, row);
				}
			}
		} else if h > 0 {
			for r in 0..h as usize {
				let row = (y as usize)
					.checked_add(r)
					.and_then(|row| row.checked_add(y_offset as usize))
					.and_then(|row| row.checked_mul(stride))
					.and_then(|o| o.checked_add(x_off))
					.and_then(|row_s| self.vram.get(row_s..row_s.saturating_add(len).min(vram_len)))
					.unwrap_or(&[]);
				hash = hash_bytes(hash ^ row.len() as u64, row);
			}
		}
		if !self.host_dom_cursor_active && self.hw_cursor.visible && self.hw_cursor.rgba.is_some() {
			let ox = self.hw_cursor.x - self.hw_cursor.hot_x;
			let oy = self.hw_cursor.y - self.hw_cursor.hot_y;
			let cw = self.hw_cursor.width as i32;
			let ch = self.hw_cursor.height as i32;
			if ox < (x + w) as i32 && oy < (y + h) as i32 && ox + cw > x as i32 && oy + ch > y as i32 {
				let cursor_sig = ((ox as u64) & 0xFFFF)
					| (((oy as u64) & 0xFFFF) << 16)
					| (((self.hw_cursor.width as u64) & 0xFFFF) << 32)
					| (((self.hw_cursor.height as u64) & 0xFFFF) << 48);
				hash = hash.wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ cursor_sig ^ self.hw_cursor.revision;
			}
		}
		hash
	}

	/// Everything besides VRAM bytes and the palette that decides where pixels come from;
	/// a change repaints every tile.
	pub fn layout_key(&self) -> [u32; 6] {
		let (xres, yres, depth, virt_width, x_offset, y_offset) = self.active_geometry();
		[xres, yres, depth, xres.max(virt_width), x_offset, y_offset]
	}

	pub fn palette32(&self) -> &[u32; 256] {
		&self.palette32
	}

	/// The scanline band [y0, y1) written since the last call (None when nothing was), and
	/// clears it, as render_rows does after a redraw. Does not clear `display_dirty`.
	pub fn take_dirty_band(&mut self) -> Option<(u32, u32)> {
		self.flush_dirty_pages();
		let (_, yres, _, _, _, _) = self.active_geometry();
		let band = if self.dirty { Some((self.dirty_y0.min(yres), self.dirty_y1.min(yres))) } else { None };
		self.dirty = false;
		self.dirty_y0 = yres;
		self.dirty_y1 = 0;
		self.tracked_dirty_y0 = yres;
		self.tracked_dirty_y1 = 0;
		band.filter(|b| b.0 < b.1)
	}

	/// Read-only view of the per-row dirty bitset for Display::present().
	#[inline]
	pub fn display_dirty_rows(&self) -> &[u64; DIRTY_ROW_WORDS] {
		&self.display_dirty_rows
	}

	/// The per-tile-row dirty column bitset for tiles touched since the last Display::present()
	/// (None when nothing was), clearing only display dirty tracking.
	pub fn take_display_dirty_tiles(&mut self) -> Option<[u64; DIRTY_ROW_WORDS]> {
		self.flush_dirty_pages();
		let (_, yres, _, _, _, _) = self.active_geometry();
		let any = self.display_dirty && self.display_dirty_y0 < self.display_dirty_y1;
		let cols = if any {
			let mut bits = self.display_dirty_cols;
			if bits.iter().all(|&w| w == 0) {
				set_full_row_cols(&mut bits, self.display_dirty_y0.min(yres), self.display_dirty_y1.min(yres));
			}
			bits
		} else {
			[0u64; DIRTY_ROW_WORDS]
		};
		self.display_dirty = false;
		self.display_dirty_y0 = yres;
		self.display_dirty_y1 = 0;
		self.display_dirty_rows.fill(0);
		self.display_dirty_cols.fill(0);
		(any && cols.iter().any(|&w| w != 0)).then_some(cols)
	}

	/// The per-row dirty bitset for scanlines written since the last Display::present()
	/// (None when nothing was), and clears only display dirty tracking so Machine::render()
	/// stays decoupled.
	pub fn take_display_dirty_rows(&mut self) -> Option<[u64; DIRTY_ROW_WORDS]> {
		self.flush_dirty_pages();
		let (_, yres, _, _, _, _) = self.active_geometry();
		let any = self.display_dirty && self.display_dirty_y0 < self.display_dirty_y1;
		let rows = if any {
			let mut bits = self.display_dirty_rows;
			if bits.iter().all(|&w| w == 0) {
				set_row_bits(&mut bits, self.display_dirty_y0.min(yres), self.display_dirty_y1.min(yres));
			}
			bits
		} else {
			[0u64; DIRTY_ROW_WORDS]
		};
		self.display_dirty = false;
		self.display_dirty_y0 = yres;
		self.display_dirty_y1 = 0;
		self.display_dirty_rows.fill(0);
		self.display_dirty_cols.fill(0);
		(any && rows.iter().any(|&w| w != 0)).then_some(rows)
	}

	/// The scanline band [y0, y1) written since the last Display::present() (None when nothing
	/// was), and clears only display dirty tracking so Machine::render() stays decoupled.
	pub fn take_display_dirty_band(&mut self) -> Option<(u32, u32)> {
		self.flush_dirty_pages();
		let (_, yres, _, _, _, _) = self.active_geometry();
		let band = if self.display_dirty {
			Some((self.display_dirty_y0.min(yres), self.display_dirty_y1.min(yres)))
		} else {
			None
		};
		self.display_dirty = false;
		self.display_dirty_y0 = yres;
		self.display_dirty_y1 = 0;
		self.display_dirty_rows.fill(0);
		self.display_dirty_cols.fill(0);
		band.filter(|b| b.0 < b.1)
	}

	/// Restores `meta.svga` (palette base64 in the JSON).
	pub fn import_state(&mut self, v: &Value) {
		self.relocate_lfb(num(v, "lfbBase") as u32);
		self.index_reg = num(v, "indexReg") as u16;
		self.dispi_id = num(v, "dispiId") as u16;
		self.xres = (num(v, "xres") as u32).min(DISPI_MAX_XRES);
		self.yres = (num(v, "yres") as u32).min(DISPI_MAX_YRES);
		self.bpp = match num(v, "bpp") as u32 {
			b @ (0 | 4 | 8 | 15 | 16 | 24 | 32) => b,
			_ => 0,
		};
		self.enable = num(v, "enableFlags") as u16;
		self.bank = num(v, "bank") as u32 & 0xFFFF;
		self.virt_width = (num(v, "virtWidth") as u32).min(DISPI_MAX_XRES);
		self.virt_height = (num(v, "virtHeight") as u32).min(DISPI_MAX_YRES * 4);
		self.x_offset = (num(v, "xOffset") as u32).min(self.virt_width.max(self.xres));
		self.y_offset = (num(v, "yOffset") as u32).min(self.virt_height.max(self.yres));
		if v["mmioBase"].is_number() {
			self.relocate_mmio(num(v, "mmioBase") as u32);
		}
		if v["currentVbeMode"].is_number() {
			self.current_vbe_mode = num(v, "currentVbeMode") as u16;
		}
		if v["preferredWidth"].is_number() && v["preferredHeight"].is_number() {
			self.set_preferred_display_size(num(v, "preferredWidth") as u32, num(v, "preferredHeight") as u32);
		}
		if v["hwCursor"].is_object() {
			let hc = &v["hwCursor"];
			let raw_w = num(hc, "width") as u32;
			let raw_h = num(hc, "height") as u32;
			let raw_rgba = if hc["rgba"].is_string() {
				Some(b64(&hc["rgba"]))
			} else if let Some(a) = hc["rgba"].as_array() {
				Some(a.iter().map(|x| x.as_u64().unwrap_or(0) as u8).collect())
			} else {
				None
			};
			let valid_cursor = match raw_rgba.as_deref() {
				Some(bytes) => raw_w > 0
					&& raw_h > 0
					&& raw_w
						.checked_mul(raw_h)
						.and_then(|n| n.checked_mul(4))
						.is_some_and(|need| bytes.len() >= need as usize),
				None => false,
			};
			self.hw_cursor = if valid_cursor {
				HwCursor {
					visible: hc["visible"].as_bool().unwrap_or(false),
					x: hc["x"].as_i64().unwrap_or(0) as i32,
					y: hc["y"].as_i64().unwrap_or(0) as i32,
					hot_x: hc["hotX"].as_i64().unwrap_or(0) as i32,
					hot_y: hc["hotY"].as_i64().unwrap_or(0) as i32,
					width: raw_w,
					height: raw_h,
					revision: self.hw_cursor.revision.wrapping_add(1),
					rgba: raw_rgba,
				}
			} else {
				// No valid pixel buffer: clear dimensions/rgba; preserve visible only when rgba was absent.
				HwCursor {
					visible: raw_rgba.is_none() && hc["visible"].as_bool().unwrap_or(false),
					x: hc["x"].as_i64().unwrap_or(0) as i32,
					y: hc["y"].as_i64().unwrap_or(0) as i32,
					hot_x: hc["hotX"].as_i64().unwrap_or(0) as i32,
					hot_y: hc["hotY"].as_i64().unwrap_or(0) as i32,
					width: 0,
					height: 0,
					revision: self.hw_cursor.revision.wrapping_add(1),
					rgba: None,
				}
			};
		}
		let pal = b64(&v["palette"]);
		let n = pal.len().min(768);
		self.palette[..n].copy_from_slice(&pal[..n]);
		self.rebuild_palette32();
		self.resize_hold_active = false;
		if self.is_enabled() {
			self.commit_geometry();
		} else {
			self.has_committed_mode = false;
			self.disable_hold_frames = 0;
			self.invalidate_render_cache();
		}
		self.mark_full_dirty();
	}

	/// The `meta.svga` object of a VDS1 snapshot, as BochsSvga.exportState writes it.
	pub fn export_state(&self) -> Value {
		json!({
			"lfbBase": self.lfb_base,
			"indexReg": self.index_reg,
			"dispiId": self.dispi_id,
			"xres": self.xres,
			"yres": self.yres,
			"bpp": self.bpp,
			"enableFlags": self.enable,
			"bank": self.bank,
			"virtWidth": self.virt_width,
			"virtHeight": self.virt_height,
			"xOffset": self.x_offset,
			"yOffset": self.y_offset,
			"palette": base64::engine::general_purpose::STANDARD.encode(self.palette),
			"currentVbeMode": self.current_vbe_mode,
			"mmioBase": self.mmio_base,
			"preferredWidth": self.preferred_width,
			"preferredHeight": self.preferred_height,
			"hwCursor": {
				"visible": self.hw_cursor.visible,
				"x": self.hw_cursor.x,
				"y": self.hw_cursor.y,
				"hotX": self.hw_cursor.hot_x,
				"hotY": self.hw_cursor.hot_y,
				"width": self.hw_cursor.width,
				"height": self.hw_cursor.height,
				"rgba": self.hw_cursor.rgba.as_ref().map(|r| base64::engine::general_purpose::STANDARD.encode(r)),
			},
		})
	}
}


#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "ssse3")]
unsafe fn convert_line_32_ssse3(src: &[u8], line: &mut [u32]) {
	use std::arch::x86_64::*;
	let shuf = _mm_setr_epi8(2, 1, 0, -1, 6, 5, 4, -1, 10, 9, 8, -1, 14, 13, 12, -1);
	let alpha = _mm_set1_epi32(OPAQUE_BLACK as i32);
	let mut out_quads = line.chunks_exact_mut(4);
	let mut in_quads = src.chunks_exact(16);
	for (dst, s) in (&mut out_quads).zip(&mut in_quads) {
		// SAFETY: caller guarantees SSSE3; chunks_exact(4)/(16) guarantee in-bounds accesses.
		unsafe {
			let v = _mm_loadu_si128(s.as_ptr() as *const __m128i);
			let sw = _mm_or_si128(_mm_shuffle_epi8(v, shuf), alpha);
			_mm_storeu_si128(dst.as_mut_ptr() as *mut __m128i, sw);
		}
	}
	for (p, s) in out_quads.into_remainder().iter_mut().zip(in_quads.remainder().chunks_exact(4)) {
		let px = u32::from_le_bytes(s.try_into().unwrap());
		*p = ((px & 0x00FF_00FF).rotate_left(16)) | (px & 0x0000_FF00) | OPAQUE_BLACK;
	}
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "ssse3")]
unsafe fn convert_line_24_ssse3(src: &[u8], line: &mut [u32]) {
	use std::arch::x86_64::*;
	let shuf = _mm_setr_epi8(2, 1, 0, -1, 5, 4, 3, -1, 8, 7, 6, -1, 11, 10, 9, -1);
	let alpha = _mm_set1_epi32(OPAQUE_BLACK as i32);
	let mut si = 0usize;
	let mut di = 0usize;
	while si + 16 <= src.len() && di + 4 <= line.len() {
		// SAFETY: caller guarantees SSSE3; loop guard ensures 16 readable source bytes and 4 output u32s.
		unsafe {
			let v = _mm_loadu_si128(src.as_ptr().add(si) as *const __m128i);
			let sw = _mm_or_si128(_mm_shuffle_epi8(v, shuf), alpha);
			_mm_storeu_si128(line.as_mut_ptr().add(di) as *mut __m128i, sw);
		}
		si += 12;
		di += 4;
	}
	for (p, s) in line[di..].iter_mut().zip(src[si..].chunks_exact(3)) {
		*p = rgba(s[2], s[1], s[0]);
	}
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "sse2")]
unsafe fn convert_line_16_sse2(src: &[u8], line: &mut [u32]) {
	use std::arch::x86_64::*;
	let mask_1f = _mm_set1_epi16(0x001F);
	let mask_3f = _mm_set1_epi16(0x003F);
	let alpha = _mm_set1_epi16(0xFF00u16 as i16);
	let mut out_oct = line.chunks_exact_mut(8);
	let mut in_oct = src.chunks_exact(16);
	for (dst, s) in (&mut out_oct).zip(&mut in_oct) {
		// SAFETY: caller guarantees SSE2; chunks_exact(8)/(16) guarantee in-bounds accesses.
		unsafe {
			let v = _mm_loadu_si128(s.as_ptr() as *const __m128i);
			let r5 = _mm_and_si128(_mm_srli_epi16(v, 11), mask_1f);
			let r8 = _mm_or_si128(_mm_slli_epi16(r5, 3), _mm_srli_epi16(r5, 2));
			let g6 = _mm_and_si128(_mm_srli_epi16(v, 5), mask_3f);
			let g8 = _mm_or_si128(_mm_slli_epi16(g6, 2), _mm_srli_epi16(g6, 4));
			let b5 = _mm_and_si128(v, mask_1f);
			let b8 = _mm_or_si128(_mm_slli_epi16(b5, 3), _mm_srli_epi16(b5, 2));
			let rg = _mm_or_si128(r8, _mm_slli_epi16(g8, 8));
			let ba = _mm_or_si128(b8, alpha);
			_mm_storeu_si128(dst.as_mut_ptr() as *mut __m128i, _mm_unpacklo_epi16(rg, ba));
			_mm_storeu_si128(dst.as_mut_ptr().add(4) as *mut __m128i, _mm_unpackhi_epi16(rg, ba));
		}
	}
	for (p, s) in out_oct.into_remainder().iter_mut().zip(in_oct.remainder().chunks_exact(2)) {
		*p = RGB565_LO[s[0] as usize] | RGB565_HI[s[1] as usize];
	}
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "sse2")]
unsafe fn convert_line_15_sse2(src: &[u8], line: &mut [u32]) {
	use std::arch::x86_64::*;
	let mask_1f = _mm_set1_epi16(0x001F);
	let alpha = _mm_set1_epi16(0xFF00u16 as i16);
	let mut out_oct = line.chunks_exact_mut(8);
	let mut in_oct = src.chunks_exact(16);
	for (dst, s) in (&mut out_oct).zip(&mut in_oct) {
		// SAFETY: caller guarantees SSE2; chunks_exact(8)/(16) guarantee in-bounds accesses.
		unsafe {
			let v = _mm_loadu_si128(s.as_ptr() as *const __m128i);
			let r5 = _mm_and_si128(_mm_srli_epi16(v, 10), mask_1f);
			let r8 = _mm_or_si128(_mm_slli_epi16(r5, 3), _mm_srli_epi16(r5, 2));
			let g5 = _mm_and_si128(_mm_srli_epi16(v, 5), mask_1f);
			let g8 = _mm_or_si128(_mm_slli_epi16(g5, 3), _mm_srli_epi16(g5, 2));
			let b5 = _mm_and_si128(v, mask_1f);
			let b8 = _mm_or_si128(_mm_slli_epi16(b5, 3), _mm_srli_epi16(b5, 2));
			let rg = _mm_or_si128(r8, _mm_slli_epi16(g8, 8));
			let ba = _mm_or_si128(b8, alpha);
			_mm_storeu_si128(dst.as_mut_ptr() as *mut __m128i, _mm_unpacklo_epi16(rg, ba));
			_mm_storeu_si128(dst.as_mut_ptr().add(4) as *mut __m128i, _mm_unpackhi_epi16(rg, ba));
		}
	}
	for (p, s) in out_oct.into_remainder().iter_mut().zip(in_oct.remainder().chunks_exact(2)) {
		*p = RGB555_LO[s[0] as usize] | RGB555_HI[s[1] as usize];
	}
}

/// One scanline of a DISPI mode starting at VRAM offset `row_src`. Rows fully inside VRAM
/// take the unchecked loop; a row that runs off the end gets black past the last whole pixel.
#[inline]
fn convert_line(depth: u32, bpp: usize, vram: &[u8], pal32: &[u32; 256], row_src: usize, line: &mut [u32]) {
	let size = vram.len();
	let whole = line
		.len()
		.checked_mul(bpp)
		.and_then(|n| row_src.checked_add(n))
		.is_some_and(|end| end <= size);
	let px_ok = |src: usize| whole || src.checked_add(bpp).is_some_and(|end| end <= size);
	match depth {
		32 => {
			if whole {
				let src = &vram[row_src..row_src + line.len() * 4];
				#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
				{
					use core::arch::wasm32::{i8x16_swizzle, u32x4_splat, u8x16, v128, v128_load, v128_or, v128_store};
					let mask = u8x16(2, 1, 0, 255, 6, 5, 4, 255, 10, 9, 8, 255, 14, 13, 12, 255);
					let alpha = u32x4_splat(OPAQUE_BLACK);
					let mut out_quads = line.chunks_exact_mut(4);
					let mut in_quads = src.chunks_exact(16);
					for (dst, s) in (&mut out_quads).zip(&mut in_quads) {
						// SAFETY: v128_load and v128_store permit unaligned wasm32 accesses;
						// chunks_exact guarantees 16 input bytes and 4 output u32 pixels.
						unsafe {
							let v = v128_load(s.as_ptr() as *const v128);
							let sw = v128_or(i8x16_swizzle(v, mask), alpha);
							v128_store(dst.as_mut_ptr() as *mut v128, sw);
						}
					}
					for (p, s) in out_quads.into_remainder().iter_mut().zip(in_quads.remainder().chunks_exact(4)) {
						let px = u32::from_le_bytes(s.try_into().unwrap());
						*p = ((px & 0x00FF_00FF).rotate_left(16)) | (px & 0x0000_FF00) | OPAQUE_BLACK;
					}
					return;
				}
				#[cfg(all(target_endian = "little", not(all(target_arch = "wasm32", target_feature = "simd128"))))]
				{
					#[cfg(target_arch = "x86_64")]
					if std::arch::is_x86_feature_detected!("ssse3") {
						// SAFETY: SSSE3 checked at runtime above.
						unsafe { convert_line_32_ssse3(src, line) };
						return;
					}
					let mut out_pairs = line.chunks_exact_mut(2);
					let mut in_pairs = src.chunks_exact(8);
					for (dst, s) in (&mut out_pairs).zip(&mut in_pairs) {
						let w = u64::from_le_bytes(s.try_into().unwrap());
						let conv = ((w & 0x00FF_0000_00FF_0000) >> 16)
							| ((w & 0x0000_00FF_0000_00FF) << 16)
							| (w & 0x0000_FF00_0000_FF00)
							| 0xFF00_0000_FF00_0000;
						dst[0] = conv as u32;
						dst[1] = (conv >> 32) as u32;
					}
					for (p, s) in out_pairs.into_remainder().iter_mut().zip(in_pairs.remainder().chunks_exact(4)) {
						let px = u32::from_le_bytes(s.try_into().unwrap());
						*p = ((px & 0x00FF_00FF).rotate_left(16)) | (px & 0x0000_FF00) | OPAQUE_BLACK;
					}
					return;
				}
				#[cfg(not(target_endian = "little"))]
				{
					for (p, s) in line.iter_mut().zip(src.chunks_exact(4)) {
						*p = rgba(s[2], s[1], s[0]);
					}
					return;
				}
			}
			for (x, p) in line.iter_mut().enumerate() {
				let s = row_src + x * 4;
				*p = if px_ok(s) { rgba(vram[s + 2], vram[s + 1], vram[s]) } else { OPAQUE_BLACK };
			}
		}
		24 => {
			if whole {
				let src = &vram[row_src..row_src + line.len() * 3];
				#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
				{
					use core::arch::wasm32::{i8x16_swizzle, u32x4_splat, u8x16, v128, v128_load, v128_or, v128_store};
					let mask = u8x16(2, 1, 0, 255, 5, 4, 3, 255, 8, 7, 6, 255, 11, 10, 9, 255);
					let alpha = u32x4_splat(OPAQUE_BLACK);
					let mut si = 0usize;
					let mut di = 0usize;
					while si + 16 <= src.len() && di + 4 <= line.len() {
						// SAFETY: v128_load and v128_store permit unaligned wasm32 accesses;
						// the loop condition guarantees 16 readable source bytes and 4 output u32s.
						unsafe {
							let v = v128_load(src.as_ptr().add(si) as *const v128);
							let sw = v128_or(i8x16_swizzle(v, mask), alpha);
							v128_store(line.as_mut_ptr().add(di) as *mut v128, sw);
						}
						si += 12;
						di += 4;
					}
					for (p, s) in line[di..].iter_mut().zip(src[si..].chunks_exact(3)) {
						*p = rgba(s[2], s[1], s[0]);
					}
					return;
				}
				#[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
				{
					#[cfg(target_arch = "x86_64")]
					if std::arch::is_x86_feature_detected!("ssse3") {
						// SAFETY: SSSE3 checked at runtime above.
						unsafe { convert_line_24_ssse3(src, line) };
						return;
					}
					for (p, s) in line.iter_mut().zip(src.chunks_exact(3)) {
						*p = rgba(s[2], s[1], s[0]);
					}
					return;
				}
			}
			for (x, p) in line.iter_mut().enumerate() {
				let s = row_src + x * 3;
				*p = if px_ok(s) { rgba(vram[s + 2], vram[s + 1], vram[s]) } else { OPAQUE_BLACK };
			}
		}
		16 => {
			if whole {
				let src = &vram[row_src..row_src + line.len() * 2];
				#[cfg(target_arch = "x86_64")]
				if std::arch::is_x86_feature_detected!("sse2") {
					// SAFETY: SSE2 checked at runtime above.
					unsafe { convert_line_16_sse2(src, line) };
					return;
				}
				let mut out_quads = line.chunks_exact_mut(4);
				let mut in_quads = src.chunks_exact(8);
				for (dst, s) in (&mut out_quads).zip(&mut in_quads) {
					dst[0] = RGB565_LO[s[0] as usize] | RGB565_HI[s[1] as usize];
					dst[1] = RGB565_LO[s[2] as usize] | RGB565_HI[s[3] as usize];
					dst[2] = RGB565_LO[s[4] as usize] | RGB565_HI[s[5] as usize];
					dst[3] = RGB565_LO[s[6] as usize] | RGB565_HI[s[7] as usize];
				}
				for (p, s) in out_quads.into_remainder().iter_mut().zip(in_quads.remainder().chunks_exact(2)) {
					*p = RGB565_LO[s[0] as usize] | RGB565_HI[s[1] as usize];
				}
				return;
			}
			for (x, p) in line.iter_mut().enumerate() {
				let s = row_src + x * 2;
				*p = if px_ok(s) {
					RGB565_LO[vram[s] as usize] | RGB565_HI[vram[s + 1] as usize]
				} else {
					OPAQUE_BLACK
				};
			}
		}
		15 => {
			if whole {
				let src = &vram[row_src..row_src + line.len() * 2];
				#[cfg(target_arch = "x86_64")]
				if std::arch::is_x86_feature_detected!("sse2") {
					// SAFETY: SSE2 checked at runtime above.
					unsafe { convert_line_15_sse2(src, line) };
					return;
				}
				let mut out_quads = line.chunks_exact_mut(4);
				let mut in_quads = src.chunks_exact(8);
				for (dst, s) in (&mut out_quads).zip(&mut in_quads) {
					dst[0] = RGB555_LO[s[0] as usize] | RGB555_HI[s[1] as usize];
					dst[1] = RGB555_LO[s[2] as usize] | RGB555_HI[s[3] as usize];
					dst[2] = RGB555_LO[s[4] as usize] | RGB555_HI[s[5] as usize];
					dst[3] = RGB555_LO[s[6] as usize] | RGB555_HI[s[7] as usize];
				}
				for (p, s) in out_quads.into_remainder().iter_mut().zip(in_quads.remainder().chunks_exact(2)) {
					*p = RGB555_LO[s[0] as usize] | RGB555_HI[s[1] as usize];
				}
				return;
			}
			for (x, p) in line.iter_mut().enumerate() {
				let s = row_src + x * 2;
				*p = if px_ok(s) {
					RGB555_LO[vram[s] as usize] | RGB555_HI[vram[s + 1] as usize]
				} else {
					OPAQUE_BLACK
				};
			}
		}
		_ => {
			// 8 bpp (and 4 bpp, which svga.ts also draws one byte per pixel) through the palette
			if whole {
				let src = &vram[row_src..row_src + line.len()];
				let mut out_quads = line.chunks_exact_mut(4);
				let mut in_quads = src.chunks_exact(4);
				for (dst, s) in (&mut out_quads).zip(&mut in_quads) {
					dst[0] = pal32[s[0] as usize];
					dst[1] = pal32[s[1] as usize];
					dst[2] = pal32[s[2] as usize];
					dst[3] = pal32[s[3] as usize];
				}
				for (p, &idx) in out_quads.into_remainder().iter_mut().zip(in_quads.remainder().iter()) {
					*p = pal32[idx as usize];
				}
				return;
			}
			for (x, p) in line.iter_mut().enumerate() {
				let s = row_src + x;
				*p = if s < size { pal32[vram[s] as usize] } else { OPAQUE_BLACK };
			}
		}
	}
}


/// Word-at-a-time mixing hash for tile change detection (not cryptographic; a collision
/// costs one stale tile until its next write). Unrolled 4x u64 to break the serial chain.
pub fn hash_bytes(mut h: u64, b: &[u8]) -> u64 {
	let mut blocks = b.chunks_exact(32);
	if b.len() >= 32 {
		let mut h0 = h;
		let mut h1 = h ^ 0x517C_C1B7_2722_0A95;
		let mut h2 = h ^ 0x9E37_79B9_7F4A_7C15;
		let mut h3 = h ^ 0xBF58_476D_1CE4_E5B9;
		for blk in &mut blocks {
			let w0 = u64::from_le_bytes(blk[0..8].try_into().unwrap());
			let w1 = u64::from_le_bytes(blk[8..16].try_into().unwrap());
			let w2 = u64::from_le_bytes(blk[16..24].try_into().unwrap());
			let w3 = u64::from_le_bytes(blk[24..32].try_into().unwrap());
			h0 = (h0 ^ w0).wrapping_mul(HASH_MUL).rotate_left(29);
			h1 = (h1 ^ w1).wrapping_mul(HASH_MUL).rotate_left(29);
			h2 = (h2 ^ w2).wrapping_mul(HASH_MUL).rotate_left(29);
			h3 = (h3 ^ w3).wrapping_mul(HASH_MUL).rotate_left(29);
		}
		h = (h0 ^ h1.rotate_left(11) ^ h2.rotate_left(23) ^ h3.rotate_left(37)).wrapping_mul(HASH_MUL).rotate_left(29);
	}
	let mut chunks = blocks.remainder().chunks_exact(8);
	for c in &mut chunks {
		h = (h ^ u64::from_le_bytes(c.try_into().unwrap())).wrapping_mul(HASH_MUL).rotate_left(29);
	}
	for &x in chunks.remainder() {
		h = (h ^ x as u64).wrapping_mul(HASH_MUL).rotate_left(29);
	}
	h
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn edid_checksum_and_preferred_timing() {
		let e = build_synthetic_edid(1920, 1080);
		assert_eq!(e.iter().fold(0u8, |a, &b| a.wrapping_add(b)), 0);
		assert_eq!(&e[0..8], &[0, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0]);
		assert_eq!(e[56] as u32 | ((e[58] as u32 >> 4) << 8), 1920);
		assert_eq!(e[59] as u32 | ((e[61] as u32 >> 4) << 8), 1080);
	}

	#[test]
	fn dispi_mode_set_renders_lfb() {
		let mut s = Svga::new(16 << 20);
		for (i, v) in [(4u32, 0u32), (1, 800), (2, 600), (3, 32), (4, 0x41)] {
			s.io_write(DISPI_INDEX_PORT, 2, i);
			s.io_write(DISPI_DATA_PORT, 2, v);
		}
		assert!(s.is_lfb_enabled() && !s.banked_enabled());
		s.lfb_write(4 * 801, &[0x10, 0x20, 0x30, 0x00]);
		let mut out = Vec::new();
		assert_eq!(s.render(&mut out), (800, 600));
		assert_eq!(out[801], 0xFF10_2030);
		s.io_write(DISPI_INDEX_PORT, 2, DISPI_INDEX_LEGACY_MODE as u32);
		s.io_write(DISPI_DATA_PORT, 2, 0x13);
		assert_eq!(s.take_legacy_mode(), Some(0x13));
	}

	#[test]
	fn preferred_display_hd_and_import_rebuilds_edid() {
		let mut s = Svga::new(16 << 20);
		assert_eq!(s.set_preferred_display_size(1920, 1080), (1920, 1080));
		let e = s.edid();
		assert_eq!(e[56] as u32 | ((e[58] as u32 >> 4) << 8), 1920);
		assert_eq!(e[59] as u32 | ((e[61] as u32 >> 4) << 8), 1080);

		let exported = s.export_state();
		let mut s2 = Svga::new(16 << 20);
		s2.import_state(&exported);
		let e2 = s2.edid();
		assert_eq!(e2[56] as u32 | ((e2[58] as u32 >> 4) << 8), 1920);
		assert_eq!(e2[59] as u32 | ((e2[61] as u32 >> 4) << 8), 1080);

		for (i, v) in [(4u32, 0u32), (1, 2560), (2, 1600), (3, 32), (4, 0x41)] {
			s2.io_write(DISPI_INDEX_PORT, 2, i);
			s2.io_write(DISPI_DATA_PORT, 2, v);
		}
		assert_eq!((s2.xres, s2.yres, s2.bpp), (2560, 1600, 32));
	}

	#[test]
	fn host_dom_cursor_suppresses_hw_cursor_overlay() {
		let mut s = Svga::new(16 << 20);
		assert!(s.is_host_dom_cursor_active(), "host_dom_cursor_active must default to true");
		for (i, v) in [(4u32, 0u32), (1, 64), (2, 64), (3, 32), (4, 0x41)] {
			s.io_write(DISPI_INDEX_PORT, 2, i);
			s.io_write(DISPI_DATA_PORT, 2, v);
		}
		// 2x2 solid red hardware cursor at (4, 4)
		let cursor_rgba = vec![
			0xFF, 0x00, 0x00, 0xFF, 0xFF, 0x00, 0x00, 0xFF,
			0xFF, 0x00, 0x00, 0xFF, 0xFF, 0x00, 0x00, 0xFF,
		];
		let hash_before = s.rect_hash(0, 0, 64, 64);
		s.set_hw_cursor(true, 2, 2, 0, 0, Some(cursor_rgba));
		s.move_hw_cursor(4, 4);
		// While host DOM cursor is active, neither render() nor convert_rect() composites the cursor.
		let mut out = Vec::new();
		s.render(&mut out);
		assert_eq!(out[4 * 64 + 4], OPAQUE_BLACK);
		let mut tile = vec![0u32; 64 * 64];
		s.convert_rect(0, 0, 64, 64, &mut tile);
		assert_eq!(tile[4 * 64 + 4], OPAQUE_BLACK);
		assert_eq!(s.rect_hash(0, 0, 64, 64), hash_before);

		// When host DOM cursor is disabled (Pointer Lock), the SVGA hardware cursor composites.
		s.set_host_dom_cursor_active(false);
		s.render(&mut out);
		assert_eq!(out[4 * 64 + 4], rgba(0xFF, 0x00, 0x00));
		s.convert_rect(0, 0, 64, 64, &mut tile);
		assert_eq!(tile[4 * 64 + 4], rgba(0xFF, 0x00, 0x00));
		assert_ne!(s.rect_hash(0, 0, 64, 64), hash_before);

		// Re-enabling host DOM cursor suppresses it again immediately.
		s.set_host_dom_cursor_active(true);
		s.render(&mut out);
		assert_eq!(out[4 * 64 + 4], OPAQUE_BLACK);
	}

	#[test]
	fn vbe_mode_switch_holds_committed_geometry_while_disabled() {
		let mut s = Svga::new(16 << 20);
		// Enable 64x64 @ 32 bpp and write a known pixel at (1, 1)
		for (i, v) in [(4u32, 0u32), (1, 64), (2, 64), (3, 32), (4, 0x41)] {
			s.io_write(DISPI_INDEX_PORT, 2, i);
			s.io_write(DISPI_DATA_PORT, 2, v);
		}
		// BGRA in VRAM: B=0x11, G=0x22, R=0x33, X=0x00 -> RGBA u32 0xFF112233
		s.lfb_write(4 * (64 + 1), &[0x11, 0x22, 0x33, 0x00]);
		let mut out = Vec::new();
		assert_eq!(s.render(&mut out), (64, 64));
		assert_eq!(out[65], rgba(0x33, 0x22, 0x11));

		// Begin mode switch: disable VBE and partially reprogram XRES=128, BPP=16 (without enabling)
		s.io_write(DISPI_INDEX_PORT, 2, DISPI_INDEX_ENABLE as u32);
		s.io_write(DISPI_DATA_PORT, 2, 0);
		s.io_write(DISPI_INDEX_PORT, 2, DISPI_INDEX_XRES as u32);
		s.io_write(DISPI_DATA_PORT, 2, 128);
		s.io_write(DISPI_INDEX_PORT, 2, DISPI_INDEX_BPP as u32);
		s.io_write(DISPI_DATA_PORT, 2, 16);

		// While disabled mid-sequence, renderer holds the last committed (64x64x32) geometry
		// instead of producing mixed-BPP/mixed-stride garbage.
		assert!(s.is_active_for_render());
		assert_eq!(s.render(&mut out), (64, 64));
		assert_eq!(out[65], rgba(0x33, 0x22, 0x11));

		// Finish mode switch: YRES=96 and re-enable with NOCLEARMEM
		s.io_write(DISPI_INDEX_PORT, 2, DISPI_INDEX_YRES as u32);
		s.io_write(DISPI_DATA_PORT, 2, 96);
		s.io_write(DISPI_INDEX_PORT, 2, DISPI_INDEX_ENABLE as u32);
		s.io_write(DISPI_DATA_PORT, 2, (DISPI_ENABLED | DISPI_LFB_ENABLED | DISPI_NOCLEARMEM) as u32);
		assert_eq!(s.render(&mut out), (128, 96));
	}

	#[test]
	fn pixel_unpacking_sets_opaque_alpha_for_15_16_24_32_bpp() {
		let mut s = Svga::new(16 << 20);
		let mut out = Vec::new();

		// 32-bpp BGRA with zero alpha byte -> must unpack with 0xFF alpha
		for (i, v) in [(4u32, 0u32), (1, 16), (2, 16), (3, 32), (4, 0x41)] {
			s.io_write(DISPI_INDEX_PORT, 2, i);
			s.io_write(DISPI_DATA_PORT, 2, v);
		}
		s.lfb_write(0, &[0x44, 0x55, 0x66, 0x00]);
		s.render(&mut out);
		assert_eq!(out[0], rgba(0x66, 0x55, 0x44));
		assert_eq!(out[0] >> 24, 0xFF);

		// 24-bpp BGR
		for (i, v) in [(4u32, 0u32), (1, 16), (2, 16), (3, 24), (4, 0x41)] {
			s.io_write(DISPI_INDEX_PORT, 2, i);
			s.io_write(DISPI_DATA_PORT, 2, v);
		}
		s.lfb_write(0, &[0x12, 0x34, 0x56]);
		s.render(&mut out);
		assert_eq!(out[0], rgba(0x56, 0x34, 0x12));
		assert_eq!(out[0] >> 24, 0xFF);

		// 16-bpp RGB565: pure red (0xF800), pure green (0x07E0), pure blue (0x001F)
		for (i, v) in [(4u32, 0u32), (1, 16), (2, 16), (3, 16), (4, 0x41)] {
			s.io_write(DISPI_INDEX_PORT, 2, i);
			s.io_write(DISPI_DATA_PORT, 2, v);
		}
		s.lfb_write(0, &[0x00, 0xF8, 0xE0, 0x07, 0x1F, 0x00]);
		s.render(&mut out);
		assert_eq!(out[0], rgba(0xFF, 0x00, 0x00));
		assert_eq!(out[1], rgba(0x00, 0xFF, 0x00));
		assert_eq!(out[2], rgba(0x00, 0x00, 0xFF));

		// 15-bpp RGB555: pure red (0x7C00), pure green (0x03E0), pure blue (0x001F)
		for (i, v) in [(4u32, 0u32), (1, 16), (2, 16), (3, 15), (4, 0x41)] {
			s.io_write(DISPI_INDEX_PORT, 2, i);
			s.io_write(DISPI_DATA_PORT, 2, v);
		}
		s.lfb_write(0, &[0x00, 0x7C, 0xE0, 0x03, 0x1F, 0x00]);
		s.render(&mut out);
		assert_eq!(out[0], rgba(0xFF, 0x00, 0x00));
		assert_eq!(out[1], rgba(0x00, 0xFF, 0x00));
		assert_eq!(out[2], rgba(0x00, 0x00, 0xFF));
	}

	#[test]
	fn double_buffered_dirty_band_render_keeps_both_buffers_coherent() {
		let mut s = Svga::new(16 << 20);
		for (i, v) in [(4u32, 0u32), (1, 13), (2, 16), (3, 32), (4, 0x41)] {
			s.io_write(DISPI_INDEX_PORT, 2, i);
			s.io_write(DISPI_DATA_PORT, 2, v);
		}
		// Write pixel (12, 0) on row 0 (odd pixel count exercises u64 + scalar tail)
		s.lfb_write(12 * 4, &[0x10, 0x20, 0x30, 0x00]);

		let mut buf_a = Vec::new();
		let mut buf_b = Vec::new();
		s.render(&mut buf_a);
		s.render(&mut buf_b);
		assert_eq!(buf_a[12], rgba(0x30, 0x20, 0x10));
		assert_eq!(buf_b, buf_a);

		// Write on row 5, render ONLY to buf_a, then write on row 10, render to buf_b then buf_a.
		// Both buffers must receive BOTH row 5 and row 10 updates!
		s.lfb_write(5 * 13 * 4 + 4, &[0x01, 0x02, 0x03, 0x00]);
		s.render(&mut buf_a);
		assert_eq!(buf_a[5 * 13 + 1], rgba(0x03, 0x02, 0x01));

		s.lfb_write(10 * 13 * 4 + 8, &[0x04, 0x05, 0x06, 0x00]);
		s.render(&mut buf_b);
		assert_eq!(buf_b[5 * 13 + 1], rgba(0x03, 0x02, 0x01));
		assert_eq!(buf_b[10 * 13 + 2], rgba(0x06, 0x05, 0x04));

		s.render(&mut buf_a);
		assert_eq!(buf_a, buf_b);
	}

	#[test]
	fn rgb565_and_rgb555_split_luts_match_shift_formulas() {
		for px in 0u32..=0xFFFF {
			let lo = (px & 0xFF) as usize;
			let hi = ((px >> 8) & 0xFF) as usize;

			let r565 = ((px >> 8) & 0xF8) | (px >> 13);
			let g565 = ((px >> 3) & 0xFC) | ((px >> 9) & 0x03);
			let b565 = ((px << 3) & 0xF8) | ((px >> 2) & 0x07);
			assert_eq!(RGB565_LO[lo] | RGB565_HI[hi], OPAQUE_BLACK | (b565 << 16) | (g565 << 8) | r565);

			let r555 = ((px >> 7) & 0xF8) | ((px >> 12) & 0x07);
			let g555 = ((px >> 2) & 0xF8) | ((px >> 7) & 0x07);
			let b555 = ((px << 3) & 0xF8) | ((px >> 2) & 0x07);
			assert_eq!(RGB555_LO[lo] | RGB555_HI[hi], OPAQUE_BLACK | (b555 << 16) | (g555 << 8) | r555);
		}
	}

	#[test]
	fn dirty_page_bitset_handles_multi_word_and_offscreen_writes() {
		let mut s = Svga::new(16 << 20);
		for (i, v) in [(4u32, 0u32), (1, 160), (2, 120), (3, 32), (4, 0x41)] {
			s.io_write(DISPI_INDEX_PORT, 2, i);
			s.io_write(DISPI_DATA_PORT, 2, v);
		}
		assert!(s.take_dirty_band().is_some());
		assert_eq!(s.take_dirty_band(), None);
		// Off-screen write past 160 * 120 * 4 = 76800 bytes must not produce a visible dirty band.
		s.lfb_write(8 * 1024 * 1024, &[0xAA, 0xBB, 0xCC, 0xDD]);
		assert_eq!(s.take_dirty_band(), None);
		// Visible write sets a bounded band.
		s.lfb_write(10 * 160 * 4, &[0x11, 0x22, 0x33, 0x44]);
		let band = s.take_dirty_band().expect("visible write must mark band dirty");
		assert!(band.0 <= 10 && band.1 > 10);
		assert_eq!(s.take_dirty_band(), None);
	}

	#[test]
	fn display_dirty_band_is_decoupled_from_render_and_take_dirty_band() {
		let mut s = Svga::new(16 << 20);
		for (i, v) in [(4u32, 0u32), (1, 160), (2, 120), (3, 32), (4, 0x41)] {
			s.io_write(DISPI_INDEX_PORT, 2, i);
			s.io_write(DISPI_DATA_PORT, 2, v);
		}
		assert!(s.take_dirty_band().is_some());
		assert!(s.take_display_dirty_band().is_some());
		assert_eq!(s.take_dirty_band(), None);
		assert_eq!(s.take_display_dirty_band(), None);

		// A write rendered by Machine::render() must remain visible to take_display_dirty_band().
		s.lfb_write(12 * 160 * 4, &[0x11, 0x22, 0x33, 0x44]);
		let mut out = Vec::new();
		s.render(&mut out);
		assert_eq!(s.take_dirty_band(), None);
		let dband = s.take_display_dirty_band().expect("render must not clear display_dirty");
		assert!(dband.0 <= 12 && dband.1 > 12);
		assert_eq!(s.take_display_dirty_band(), None);

		// Consuming display_dirty must not clear render's dirty band.
		s.lfb_write(20 * 160 * 4, &[0x55, 0x66, 0x77, 0x88]);
		let dband2 = s.take_display_dirty_band().expect("visible write must mark display_dirty");
		assert!(dband2.0 <= 20 && dband2.1 > 20);
		let rband = s.take_dirty_band().expect("take_display_dirty_band must not clear dirty");
		assert!(rband.0 <= 20 && rband.1 > 20);
	}

	#[test]
	fn import_state_clamps_geometry_and_rejects_short_hw_cursor() {
		let mut s = Svga::new(16 << 20);
		let bad = json!({
			"lfbBase": LFB_BASE_DEFAULT,
			"xres": 99_999,
			"yres": 99_999,
			"bpp": 17,
			"enableFlags": 0x41,
			"virtWidth": 120_000,
			"virtHeight": 120_000,
			"xOffset": 50_000,
			"yOffset": 50_000,
			"hwCursor": {
				"visible": true,
				"x": 10,
				"y": 10,
				"hotX": 0,
				"hotY": 0,
				"width": 64,
				"height": 64,
				"rgba": [0, 0, 0, 255],
			}
		});
		s.import_state(&bad);
		assert_eq!(s.xres, DISPI_MAX_XRES);
		assert_eq!(s.yres, DISPI_MAX_YRES);
		assert_eq!(s.bpp, 0);
		assert!(s.virt_width <= DISPI_MAX_XRES);
		assert!(s.virt_height <= DISPI_MAX_YRES * 4);
		assert!(s.x_offset <= s.virt_width.max(s.xres));
		assert!(s.y_offset <= s.virt_height.max(s.yres));
		assert!(!s.hw_cursor.visible);
		assert_eq!(s.hw_cursor.width, 0);
		assert_eq!(s.hw_cursor.height, 0);
		assert!(s.hw_cursor.rgba.is_none());

		let mut out = Vec::new();
		s.convert_rows(&mut out, 0, 0);
		let _ = s.rect_hash(u32::MAX, u32::MAX, 16, 16);
	}

	#[test]
	fn svga_1024x768x8_to_text03_to_svga_renders_clean_non_striped_frame() {
		let mut s = Svga::new(16 << 20);
		let write_reg = |s: &mut Svga, idx: u16, val: u16| {
			s.io_write(DISPI_INDEX_PORT, 2, idx as u32);
			s.io_write(DISPI_DATA_PORT, 2, val as u32);
		};

		// Set known 8bpp palette colors for 3 horizontal bands.
		s.set_palette_entry(1, 0xFF, 0x00, 0x00); // red
		s.set_palette_entry(2, 0x00, 0xFF, 0x00); // green
		s.set_palette_entry(3, 0x00, 0x00, 0xFF); // blue
		let expected_color = |y: usize| -> u32 {
			if y < 256 {
				rgba(0xFF, 0x00, 0x00)
			} else if y < 512 {
				rgba(0x00, 0xFF, 0x00)
			} else {
				rgba(0x00, 0x00, 0xFF)
			}
		};

		// Enter 1024x768x8 LFB mode.
		write_reg(&mut s, DISPI_INDEX_ENABLE, 0);
		write_reg(&mut s, DISPI_INDEX_XRES, 1024);
		write_reg(&mut s, DISPI_INDEX_YRES, 768);
		write_reg(&mut s, DISPI_INDEX_BPP, 8);
		write_reg(&mut s, DISPI_INDEX_ENABLE, DISPI_ENABLED | DISPI_LFB_ENABLED);

		// Paint 3 clean horizontal bands across all 768 scanlines.
		let row_buf_r = vec![1u8; 1024];
		let row_buf_g = vec![2u8; 1024];
		let row_buf_b = vec![3u8; 1024];
		for y in 0..768usize {
			let src = if y < 256 {
				&row_buf_r
			} else if y < 512 {
				&row_buf_g
			} else {
				&row_buf_b
			};
			s.lfb_write((y * 1024) as u32, src);
		}

		// Simulate active panning and non-zero bank before switching to text mode.
		write_reg(&mut s, DISPI_INDEX_BANK, 5);
		write_reg(&mut s, DISPI_INDEX_X_OFFSET, 16);
		write_reg(&mut s, DISPI_INDEX_Y_OFFSET, 24);
		write_reg(&mut s, DISPI_INDEX_VIRT_WIDTH, 1280);

		let mut out = Vec::new();
		assert_eq!(s.render(&mut out), (1024, 768));

		// Switch to VGA text mode 0x03 via DISPI_INDEX_LEGACY_MODE directly (even if ENABLE wasn't cleared first).
		write_reg(&mut s, DISPI_INDEX_LEGACY_MODE, 0x03);
		assert_eq!(s.take_legacy_mode(), Some(0x03));
		assert!(!s.is_enabled());
		assert!(!s.banked_enabled());
		assert!(!s.is_active_for_render());
		assert_eq!(s.bank, 0);
		assert_eq!(s.x_offset, 0);
		assert_eq!(s.y_offset, 0);
		assert!(!s.render_cache[0].valid && !s.render_cache[1].valid);

		// Return to SVGA 1024x768x8 with NOCLEARMEM (preserving the painted bands).
		write_reg(&mut s, DISPI_INDEX_ENABLE, 0);
		write_reg(&mut s, DISPI_INDEX_XRES, 1024);
		write_reg(&mut s, DISPI_INDEX_YRES, 768);
		write_reg(&mut s, DISPI_INDEX_BPP, 8);
		write_reg(&mut s, DISPI_INDEX_ENABLE, DISPI_ENABLED | DISPI_LFB_ENABLED | DISPI_NOCLEARMEM);
		assert_eq!(s.virt_width, 1024);
		assert_eq!(s.bank, 0);
		assert_eq!(s.x_offset, 0);
		assert_eq!(s.y_offset, 0);

		assert_eq!(s.render(&mut out), (1024, 768));
		for y in 0..768usize {
			let want = expected_color(y);
			let row = &out[y * 1024..(y + 1) * 1024];
			assert!(
				row.iter().all(|&px| px == want),
				"scanline {y} corrupted after SVGA->text03->SVGA switch"
			);
		}

		// Also verify standard disable -> legacy mode -> clear_mode_switch_hold() -> re-enable path.
		write_reg(&mut s, DISPI_INDEX_ENABLE, 0);
		assert!(s.is_active_for_render());
		s.clear_mode_switch_hold();
		assert!(!s.is_active_for_render());
		assert!(!s.render_cache[0].valid && !s.render_cache[1].valid);

		// Re-enable with clear (no DISPI_NOCLEARMEM) and repaint to verify clean frame.
		write_reg(&mut s, DISPI_INDEX_XRES, 1024);
		write_reg(&mut s, DISPI_INDEX_YRES, 768);
		write_reg(&mut s, DISPI_INDEX_BPP, 8);
		write_reg(&mut s, DISPI_INDEX_ENABLE, DISPI_ENABLED | DISPI_LFB_ENABLED);
		assert_eq!(s.render(&mut out), (1024, 768));
		assert!(out.iter().all(|&px| px == OPAQUE_BLACK));

		// import_state with disabled flags must invalidate render cache.
		s.import_state(&json!({
			"lfbBase": LFB_BASE_DEFAULT,
			"xres": 1024,
			"yres": 768,
			"bpp": 8,
			"enableFlags": 0,
			"virtWidth": 1024,
			"virtHeight": 768,
		}));
		assert!(!s.is_active_for_render());
		assert!(!s.render_cache[0].valid && !s.render_cache[1].valid);
	}

	#[test]
	fn banked_enabled_with_lfb_for_8bpp_and_nonzero_bank() {
		let mut s = Svga::new(16 << 20);
		let write_reg = |s: &mut Svga, idx: u16, val: u16| {
			s.io_write(DISPI_INDEX_PORT, 2, idx as u32);
			s.io_write(DISPI_DATA_PORT, 2, val as u32);
		};
		// Win3.1 mode 0x105: 1024x768x8 with enableFlags = 0x41 (DISPI_ENABLED | DISPI_LFB_ENABLED)
		write_reg(&mut s, DISPI_INDEX_ENABLE, 0);
		write_reg(&mut s, DISPI_INDEX_XRES, 1024);
		write_reg(&mut s, DISPI_INDEX_YRES, 768);
		write_reg(&mut s, DISPI_INDEX_BPP, 8);
		write_reg(&mut s, DISPI_INDEX_ENABLE, 0x41);
		assert!(s.is_lfb_enabled());
		assert!(s.banked_enabled(), "8bpp 0x41 must keep banked 0xA0000 active even at bank 0");
		write_reg(&mut s, DISPI_INDEX_BANK, 11);
		assert!(s.banked_enabled(), "8bpp 0x41 at bank 11 must keep banked 0xA0000 active");
		s.write_banked(0x10, 0x5A);
		assert_eq!(s.read_banked(0x10), 0x5A);

		// 32bpp 0x41 at bank 0 keeps banked_enabled false (Vista vga.sys compatibility)
		write_reg(&mut s, DISPI_INDEX_ENABLE, 0);
		write_reg(&mut s, DISPI_INDEX_BPP, 32);
		write_reg(&mut s, DISPI_INDEX_ENABLE, 0x41);
		assert_eq!(s.bank, 0);
		assert!(!s.banked_enabled());
		// Non-zero bank enables banked window even at 32bpp
		write_reg(&mut s, DISPI_INDEX_BANK, 2);
		assert!(s.banked_enabled());
	}

	#[test]
	fn lfb_write_unchanged_bytes_do_not_dirty() {
		let mut s = Svga::new(16 << 20);
		for (i, v) in [(4u32, 0u32), (1, 160), (2, 120), (3, 32), (4, 0x41)] {
			s.io_write(DISPI_INDEX_PORT, 2, i);
			s.io_write(DISPI_DATA_PORT, 2, v);
		}
		assert!(s.take_dirty_band().is_some());
		s.lfb_write(10 * 160 * 4, &[0x11, 0x22, 0x33, 0x00]);
		assert!(s.take_dirty_band().is_some());
		assert!(s.take_display_dirty_band().is_some());
		// Repeating the identical write must not dirty pages or display band.
		s.lfb_write(10 * 160 * 4, &[0x11, 0x22, 0x33, 0x00]);
		assert_eq!(s.take_dirty_band(), None);
		assert_eq!(s.take_display_dirty_band(), None);
	}

	#[test]
	fn dirty_pages_preserve_separate_row_spans_without_converting_middle() {
		let mut s = Svga::new(16 << 20);
		for (i, v) in [(4u32, 0u32), (1, 1024), (2, 768), (3, 32), (4, 0x41)] {
			s.io_write(DISPI_INDEX_PORT, 2, i);
			s.io_write(DISPI_DATA_PORT, 2, v);
		}
		let mut out = Vec::new();
		s.render(&mut out);
		// Place a sentinel on row 350 col 1 (away from s_mid at n/2) to verify untouched rows are skipped.
		let sentinel_idx = 350 * 1024 + 1;
		let sentinel = 0xFF12_3456;
		out[sentinel_idx] = sentinel;

		// Dirty only top row (y=0) and bottom row (y=750).
		s.lfb_write(0, &[0xAA, 0xBB, 0xCC, 0x00]);
		s.lfb_write(750 * 1024 * 4, &[0x11, 0x22, 0x33, 0x00]);
		s.render(&mut out);
		assert_eq!(out[0], rgba(0xCC, 0xBB, 0xAA));
		assert_eq!(out[750 * 1024], rgba(0x33, 0x22, 0x11));
		assert_eq!(out[sentinel_idx], sentinel, "untouched middle row must not be re-converted");
	}

	#[test]
	fn palette_and_offset_noops_do_not_dirty_or_invalidate_cache() {
		let mut s = Svga::new(16 << 20);
		for (i, v) in [(4u32, 0u32), (1, 64), (2, 64), (3, 32), (4, 0x41)] {
			s.io_write(DISPI_INDEX_PORT, 2, i);
			s.io_write(DISPI_DATA_PORT, 2, v);
		}
		let mut out = Vec::new();
		s.render(&mut out);
		assert!(s.take_display_dirty_band().is_some());
		// No-op VIRT_WIDTH/X_OFFSET/Y_OFFSET writes stay clean.
		for (idx, val) in [(DISPI_INDEX_VIRT_WIDTH, 64u32), (DISPI_INDEX_X_OFFSET, 0), (DISPI_INDEX_Y_OFFSET, 0)] {
			s.io_write(DISPI_INDEX_PORT, 2, idx as u32);
			s.io_write(DISPI_DATA_PORT, 2, val);
		}
		assert!(!s.dirty);
		assert_eq!(s.take_display_dirty_band(), None);
		// Changing palette in 32bpp must not dirty or invalidate render cache.
		s.set_palette_entry(0, 0x12, 0x34, 0x56);
		let mut pal = *s.palette();
		pal[3] = 0x78;
		s.set_palette(&pal);
		assert!(!s.dirty);
		assert_eq!(s.take_display_dirty_band(), None);
		assert!(s.render_cache[0].valid);
	}

	#[test]
	fn sse2_rgb565_and_rgb555_match_luts_for_all_16bit_pixels() {
		#[cfg(target_arch = "x86_64")]
		if std::arch::is_x86_feature_detected!("sse2") {
			let mut src = Vec::with_capacity(65536 * 2);
			for px in 0u32..=0xFFFF {
				src.extend_from_slice(&(px as u16).to_le_bytes());
			}
			let mut out565 = vec![0u32; 65536];
			let mut out555 = vec![0u32; 65536];
			// SAFETY: SSE2 checked at runtime above.
			unsafe {
				convert_line_16_sse2(&src, &mut out565);
				convert_line_15_sse2(&src, &mut out555);
			}
			for px in 0u32..=0xFFFF {
				let lo = (px & 0xFF) as usize;
				let hi = ((px >> 8) & 0xFF) as usize;
				assert_eq!(out565[px as usize], RGB565_LO[lo] | RGB565_HI[hi]);
				assert_eq!(out555[px as usize], RGB555_LO[lo] | RGB555_HI[hi]);
			}
		}
	}

	#[test]
	fn xp_resize_hold_preserves_non_black_frame_across_disable_palette_and_same_mode_reenable() {
		let mut s = Svga::new(16 << 20);
		let write_reg = |s: &mut Svga, idx: u16, val: u16| {
			s.io_write(DISPI_INDEX_PORT, 2, idx as u32);
			s.io_write(DISPI_DATA_PORT, 2, val as u32);
		};
		// Start in 800x600x32 (Windows XP desktop snapshot geometry) with a lit Bliss-blue pixel.
		write_reg(&mut s, DISPI_INDEX_ENABLE, 0);
		write_reg(&mut s, DISPI_INDEX_XRES, 800);
		write_reg(&mut s, DISPI_INDEX_YRES, 600);
		write_reg(&mut s, DISPI_INDEX_BPP, 32);
		write_reg(&mut s, DISPI_INDEX_ENABLE, DISPI_ENABLED | DISPI_LFB_ENABLED);
		// BGRA for RGB(0x3A, 0x6E, 0xA5)
		s.lfb_write(4 * (10 * 800 + 20), &[0xA5, 0x6E, 0x3A, 0x00]);
		let mut out = Vec::new();
		assert_eq!(s.render(&mut out), (800, 600));
		assert_eq!(out[10 * 800 + 20], rgba(0x3A, 0x6E, 0xA5));

		// Orchestrated resize begins: hold committed frame across DISPI disable, >4 frame ticks,
		// and a mid-switch palette write.
		s.set_resize_hold(true);
		write_reg(&mut s, DISPI_INDEX_ENABLE, 0);
		for _ in 0..8 {
			s.tick_mode_switch_hold();
		}
		let pal = [0x11u8; 768];
		s.set_palette(&pal);
		assert!(s.is_active_for_render(), "resize hold must survive >4 ticks and set_palette");
		assert_eq!(s.render(&mut out), (800, 600));
		assert_eq!(out[10 * 800 + 20], rgba(0x3A, 0x6E, 0xA5));

		// Re-enabling the exact same geometry without DISPI_NOCLEARMEM under resize hold must
		// preserve VRAM (no black flash).
		write_reg(&mut s, DISPI_INDEX_ENABLE, DISPI_ENABLED | DISPI_LFB_ENABLED);
		assert_eq!(s.render(&mut out), (800, 600));
		assert_eq!(out[10 * 800 + 20], rgba(0x3A, 0x6E, 0xA5));

		// Changing geometry (1024x768) at the same bpp under resize hold must re-stride VRAM
		// cleanly: true pixel (20, 10) stays preserved without black flash, while the old
		// sheared offset (10 * 800 + 20) stays OPAQUE_BLACK (zero diagonal stride shear).
		write_reg(&mut s, DISPI_INDEX_ENABLE, 0);
		write_reg(&mut s, DISPI_INDEX_XRES, 1024);
		write_reg(&mut s, DISPI_INDEX_YRES, 768);
		write_reg(&mut s, DISPI_INDEX_BPP, 32);
		write_reg(&mut s, DISPI_INDEX_ENABLE, DISPI_ENABLED | DISPI_LFB_ENABLED);
		assert_eq!(s.render(&mut out), (1024, 768));
		assert_eq!(out[10 * 1024 + 20], rgba(0x3A, 0x6E, 0xA5));
		assert_eq!(out[10 * 800 + 20], OPAQUE_BLACK);

		// Shrinking geometry (800x600) under resize hold also re-strides cleanly with zero shear.
		write_reg(&mut s, DISPI_INDEX_ENABLE, 0);
		write_reg(&mut s, DISPI_INDEX_XRES, 800);
		write_reg(&mut s, DISPI_INDEX_YRES, 600);
		write_reg(&mut s, DISPI_INDEX_BPP, 32);
		write_reg(&mut s, DISPI_INDEX_ENABLE, DISPI_ENABLED | DISPI_LFB_ENABLED);
		assert_eq!(s.render(&mut out), (800, 600));
		assert_eq!(out[10 * 800 + 20], rgba(0x3A, 0x6E, 0xA5));

		// Outside resize hold, changing geometry without DISPI_NOCLEARMEM clears VRAM to black.
		s.set_resize_hold(false);
		write_reg(&mut s, DISPI_INDEX_ENABLE, 0);
		write_reg(&mut s, DISPI_INDEX_XRES, 640);
		write_reg(&mut s, DISPI_INDEX_YRES, 480);
		write_reg(&mut s, DISPI_INDEX_BPP, 32);
		write_reg(&mut s, DISPI_INDEX_ENABLE, DISPI_ENABLED | DISPI_LFB_ENABLED);
		assert_eq!(s.render(&mut out), (640, 480));
		assert_eq!(out[10 * 640 + 20], OPAQUE_BLACK);

		// import_state must clear any stale resize_hold_active flag.
		s.import_state(&json!({
			"lfbBase": LFB_BASE_DEFAULT,
			"xres": 800,
			"yres": 600,
			"bpp": 32,
			"enableFlags": 0,
			"virtWidth": 800,
			"virtHeight": 600,
		}));
		assert!(!s.is_resize_hold_active());
		assert!(!s.is_active_for_render());
	}

	#[test]
	fn rapid_back_to_back_mode_switches_under_resize_hold_never_flash_black_or_tear() {
		let mut s = Svga::new(16 << 20);
		let write_reg = |s: &mut Svga, idx: u16, val: u16| {
			s.io_write(DISPI_INDEX_PORT, 2, idx as u32);
			s.io_write(DISPI_DATA_PORT, 2, val as u32);
		};
		let sequence: &[(u32, u32, [u8; 4])] = &[
			(1024, 768, [0xA0, 0x40, 0x20, 0x00]),
			(800, 600, [0x20, 0x90, 0x30, 0x00]),
			(1152, 864, [0x10, 0x50, 0xD0, 0x00]),
			(640, 480, [0xE0, 0x80, 0x10, 0x00]),
		];

		s.set_resize_hold(true);
		let mut out = Vec::new();
		let mut prev_geom: Option<(u32, u32, u32)> = None;

		for &(w, h, bgra) in sequence {
			// Disable DISPI and tick past normal 4-frame hold before programming next geometry.
			write_reg(&mut s, DISPI_INDEX_ENABLE, 0);
			for _ in 0..6 {
				s.tick_mode_switch_hold();
			}
			write_reg(&mut s, DISPI_INDEX_XRES, w as u16);
			write_reg(&mut s, DISPI_INDEX_YRES, h as u16);
			write_reg(&mut s, DISPI_INDEX_BPP, 32);

			// While disabled mid-switch, the previous committed frame stays active and un-torn.
			if let Some((pw, ph, prev_px)) = prev_geom {
				assert!(s.is_active_for_render(), "resize hold must stay active while switching to {w}x{h}");
				assert_eq!(s.render(&mut out), (pw, ph));
				assert_eq!(out[10 * pw as usize + 20], prev_px);
			}

			// Re-enable commits new geometry atomically.
			write_reg(&mut s, DISPI_INDEX_ENABLE, DISPI_ENABLED | DISPI_LFB_ENABLED);
			s.lfb_write(4 * (10 * w + 20), &bgra);
			let expected_px = rgba(bgra[2], bgra[1], bgra[0]);
			assert_eq!(s.render(&mut out), (w, h));
			assert_eq!(out[10 * w as usize + 20], expected_px);
			prev_geom = Some((w, h, expected_px));
		}

		s.set_resize_hold(false);
		assert!(!s.is_resize_hold_active());
		assert!(s.is_active_for_render());
		assert_eq!(s.active_size(), (640, 480));
	}

	#[test]
	fn winxp_resize_sequence_restrides_without_blackout_or_shear() {
		let mut s = Svga::new(16 << 20);
		let write_reg = |s: &mut Svga, idx: u16, val: u16| {
			s.io_write(DISPI_INDEX_PORT, 2, idx as u32);
			s.io_write(DISPI_DATA_PORT, 2, val as u32);
		};
		// Seed 800x600x32 with XP desktop blue (0x00, 0x4E, 0x98) and a corner marker.
		write_reg(&mut s, DISPI_INDEX_ENABLE, 0);
		write_reg(&mut s, DISPI_INDEX_XRES, 800);
		write_reg(&mut s, DISPI_INDEX_YRES, 600);
		write_reg(&mut s, DISPI_INDEX_BPP, 32);
		write_reg(&mut s, DISPI_INDEX_ENABLE, DISPI_ENABLED | DISPI_LFB_ENABLED);
		for y in 0..600u32 {
			for x in 0..800u32 {
				s.lfb_write(4 * (y * 800 + x), &[0x98, 0x4E, 0x00, 0x00]);
			}
		}
		// Marker at (799, 599) and (100, 200).
		s.lfb_write(4 * (599 * 800 + 799), &[0x11, 0xAA, 0x33, 0x00]);
		s.lfb_write(4 * (200 * 800 + 100), &[0xCC, 0x77, 0x55, 0x00]);
		let mut out = Vec::new();
		assert_eq!(s.render(&mut out), (800, 600));

		s.set_resize_hold(true);
		// 800x600 -> 816x612 (launch auto-resize).
		write_reg(&mut s, DISPI_INDEX_ENABLE, 0);
		write_reg(&mut s, DISPI_INDEX_XRES, 816);
		write_reg(&mut s, DISPI_INDEX_YRES, 612);
		write_reg(&mut s, DISPI_INDEX_BPP, 32);
		write_reg(&mut s, DISPI_INDEX_ENABLE, DISPI_ENABLED | DISPI_LFB_ENABLED);
		assert_eq!(s.render(&mut out), (816, 612));
		assert_eq!(out[200 * 816 + 100], rgba(0x55, 0x77, 0xCC));
		assert_eq!(out[599 * 816 + 799], rgba(0x33, 0xAA, 0x11));
		// Entire old 800x600 desktop must stay non-black; newly exposed right margin starts black.
		assert_eq!(out[300 * 816 + 400], rgba(0x00, 0x4E, 0x98));
		assert_eq!(out[300 * 816 + 805], OPAQUE_BLACK);

		// 816x612 -> 1280x646 (maximize).
		write_reg(&mut s, DISPI_INDEX_ENABLE, 0);
		write_reg(&mut s, DISPI_INDEX_XRES, 1280);
		write_reg(&mut s, DISPI_INDEX_YRES, 646);
		write_reg(&mut s, DISPI_INDEX_BPP, 32);
		write_reg(&mut s, DISPI_INDEX_ENABLE, DISPI_ENABLED | DISPI_LFB_ENABLED);
		assert_eq!(s.render(&mut out), (1280, 646));
		assert_eq!(out[200 * 1280 + 100], rgba(0x55, 0x77, 0xCC));
		assert_eq!(out[599 * 1280 + 799], rgba(0x33, 0xAA, 0x11));

		// 1280x646 -> 800x600 (restore).
		write_reg(&mut s, DISPI_INDEX_ENABLE, 0);
		write_reg(&mut s, DISPI_INDEX_XRES, 800);
		write_reg(&mut s, DISPI_INDEX_YRES, 600);
		write_reg(&mut s, DISPI_INDEX_BPP, 32);
		write_reg(&mut s, DISPI_INDEX_ENABLE, DISPI_ENABLED | DISPI_LFB_ENABLED);
		assert_eq!(s.render(&mut out), (800, 600));
		assert_eq!(out[200 * 800 + 100], rgba(0x55, 0x77, 0xCC));
		assert_eq!(out[599 * 800 + 799], rgba(0x33, 0xAA, 0x11));
		assert_eq!(out[300 * 800 + 400], rgba(0x00, 0x4E, 0x98));

		// BPP change (32 -> 16) under resize hold must still clear VRAM.
		write_reg(&mut s, DISPI_INDEX_ENABLE, 0);
		write_reg(&mut s, DISPI_INDEX_BPP, 16);
		write_reg(&mut s, DISPI_INDEX_ENABLE, DISPI_ENABLED | DISPI_LFB_ENABLED);
		assert_eq!(s.render(&mut out), (800, 600));
		assert_eq!(out[200 * 800 + 100], OPAQUE_BLACK);
	}

	#[test]
	fn legacy_mode_preserves_resize_hold_and_restride() {
		let mut s = Svga::new(16 << 20);
		let write_reg = |s: &mut Svga, idx: u16, val: u16| {
			s.io_write(DISPI_INDEX_PORT, 2, idx as u32);
			s.io_write(DISPI_DATA_PORT, 2, val as u32);
		};
		write_reg(&mut s, DISPI_INDEX_ENABLE, 0);
		write_reg(&mut s, DISPI_INDEX_XRES, 800);
		write_reg(&mut s, DISPI_INDEX_YRES, 600);
		write_reg(&mut s, DISPI_INDEX_BPP, 32);
		write_reg(&mut s, DISPI_INDEX_ENABLE, DISPI_ENABLED | DISPI_LFB_ENABLED);
		s.lfb_write(4 * (200 * 800 + 100), &[0x98, 0x4E, 0x00, 0x00]);
		let mut out = Vec::new();
		assert_eq!(s.render(&mut out), (800, 600));
		assert_eq!(out[200 * 800 + 100], rgba(0x00, 0x4E, 0x98));

		// Under resize hold, DISPI_INDEX_LEGACY_MODE (emitted by XP ChangeDisplaySettings)
		// must keep resize_hold_active and committed geometry alive so re-enable re-strides.
		s.set_resize_hold(true);
		write_reg(&mut s, DISPI_INDEX_LEGACY_MODE, 0x03);
		assert_eq!(s.take_legacy_mode(), Some(0x03));
		assert!(s.is_resize_hold_active());
		assert!(s.is_active_for_render());
		assert_eq!(s.active_size(), (800, 600));
		write_reg(&mut s, DISPI_INDEX_XRES, 912);
		write_reg(&mut s, DISPI_INDEX_YRES, 688);
		write_reg(&mut s, DISPI_INDEX_BPP, 32);
		write_reg(&mut s, DISPI_INDEX_ENABLE, DISPI_ENABLED | DISPI_LFB_ENABLED);
		assert_eq!(s.render(&mut out), (912, 688));
		assert_eq!(out[200 * 912 + 100], rgba(0x00, 0x4E, 0x98));
		assert_eq!(out[200 * 800 + 100], OPAQUE_BLACK);

		// Outside resize hold, DISPI_INDEX_LEGACY_MODE still drops committed mode as before.
		s.set_resize_hold(false);
		write_reg(&mut s, DISPI_INDEX_LEGACY_MODE, 0x03);
		assert_eq!(s.take_legacy_mode(), Some(0x03));
		assert!(!s.is_active_for_render());
	}
}
