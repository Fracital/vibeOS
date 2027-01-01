//! Minimal S3 Trio64 MMIO accelerator and 640x480x8 LFB renderer.
//!
//! Targets real Windows CE 2.0 (`20xSTD.bin`, `DDI.dll`), which maps MMIO at
//! `0xA0000` and the 4 MiB linear framebuffer at `(CR59 << 24) | (CR5A << 16)`
//! (default `0xE000_0000`, matching `svga::LFB_BASE_DEFAULT`).

pub const S3_MMIO_BASE: u64 = 0xA0000;
pub const S3_VRAM_BYTES: usize = 4 * 1024 * 1024;
pub const S3_LFB_DEFAULT_BASE: u32 = crate::svga::LFB_BASE_DEFAULT;
pub const S3_DEFAULT_WIDTH: u32 = 640;
pub const S3_DEFAULT_HEIGHT: u32 = 480;

pub const S3_OFF_ALT_CURXY: u32 = 0x8100;
pub const S3_OFF_ALT_STEP: u32 = 0x8108;
pub const S3_OFF_ALT_PCNT: u32 = 0x8148;
pub const S3_OFF_ERR_TERM: u32 = 0x92E8;
pub const S3_OFF_MAJ_AXIS_PCNT: u32 = 0x96E8;
pub const S3_OFF_GP_STAT_CMD: u32 = 0x9AE8;
pub const S3_OFF_FRGD_COLOR: u32 = 0xA6E8;
pub const S3_OFF_COLOR_CMP: u32 = 0xB2E8;
pub const S3_OFF_FRGD_MIX: u32 = 0xBAE8;
pub const S3_OFF_MULTIFUNC_CNTL: u32 = 0xBEE8;

pub const CMD_LINE: u16 = 0x2011;
pub const CMD_RECT: u16 = 0x4011;
pub const CMD_BITBLT: u16 = 0xC011;

/// GP_STAT value: bit 10 = AE (FIFO empty), bit 9 = GE busy (0 = idle).
pub const GP_STAT_IDLE_AE: u16 = 0x0400;

const OPAQUE_BLACK: u32 = 0xFF00_0000;

#[inline]
fn dac6_to_8(v: u8) -> u8 {
	let c = v & 0x3F;
	(c << 2) | (c >> 4)
}

#[inline]
fn sign_ext13(v: u16) -> i32 {
	let raw = (v & 0x1FFF) as i32;
	if raw & 0x1000 != 0 { raw - 0x2000 } else { raw }
}

/// Decoded S3 Trio64 hardware graphics cursor registers (CR45..CR4F).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct S3CursorState {
	pub enabled: bool,
	pub x: u16,
	pub y: u16,
	pub fg_color: u8,
	pub bg_color: u8,
	pub storage_addr_bytes: usize,
	pub hotspot_x: u8,
	pub hotspot_y: u8,
}

pub struct S3Trio64 {
	pub width: u32,
	pub height: u32,
	pub pitch: u32,
	pub fb_offset: usize,
	pub cur_x: i32,
	pub cur_y: i32,
	pub dest_x: i32,
	pub dest_y: i32,
	pub err_term: i32,
	pub maj_axis_pcnt: u32,
	pub min_axis_pcnt: u32,
	pub frgd_color: u8,
	pub color_cmp: u32,
	pub frgd_mix: u16,
	pub multifunc: [u16; 16],
	pub last_cmd: u16,
	pub reg_8100: u32,
	pub reg_8108: u32,
	pub reg_8148: u32,
}

impl Default for S3Trio64 {
	fn default() -> Self {
		Self::new()
	}
}

impl S3Trio64 {
	pub fn new() -> Self {
		Self {
			width: S3_DEFAULT_WIDTH,
			height: S3_DEFAULT_HEIGHT,
			pitch: S3_DEFAULT_WIDTH,
			fb_offset: 0,
			cur_x: 0,
			cur_y: 0,
			dest_x: 0,
			dest_y: 0,
			err_term: 0,
			maj_axis_pcnt: 0,
			min_axis_pcnt: 0,
			frgd_color: 0,
			color_cmp: 0,
			frgd_mix: 0x0027,
			multifunc: [0; 16],
			last_cmd: 0,
			reg_8100: 0,
			reg_8108: 0,
			reg_8148: 0,
		}
	}

	/// Returns true when `off` (relative to `0xA0000`) lands inside one of the
	/// 10 Trio64 MMIO registers used by CE 2.0 `DDI.dll`.
	#[inline]
	pub fn is_mmio_offset(off: u32) -> bool {
		matches!(
			off,
			S3_OFF_ALT_CURXY..=0x8103
				| S3_OFF_ALT_STEP..=0x810B
				| S3_OFF_ALT_PCNT..=0x814B
				| S3_OFF_ERR_TERM..=0x92E9
				| S3_OFF_MAJ_AXIS_PCNT..=0x96E9
				| S3_OFF_GP_STAT_CMD..=0x9AE9
				| S3_OFF_FRGD_COLOR..=0xA6EB
				| S3_OFF_COLOR_CMP..=0xB2EB
				| S3_OFF_FRGD_MIX..=0xBAE9
				| S3_OFF_MULTIFUNC_CNTL..=0xBEE9
		)
	}

	#[inline]
	pub fn is_mmio_addr(phys: u64) -> bool {
		if phys < S3_MMIO_BASE || phys >= S3_MMIO_BASE + 0x10000 {
			return false;
		}
		Self::is_mmio_offset((phys - S3_MMIO_BASE) as u32)
	}

	pub fn mmio_read(&self, off: u32, size: u8) -> u32 {
		let base_val = match off {
			S3_OFF_ALT_CURXY..=0x8103 => {
				let shift = (off - S3_OFF_ALT_CURXY) * 8;
				self.reg_8100 >> shift
			}
			S3_OFF_ALT_STEP..=0x810B => {
				let shift = (off - S3_OFF_ALT_STEP) * 8;
				self.reg_8108 >> shift
			}
			S3_OFF_ALT_PCNT..=0x814B => {
				let shift = (off - S3_OFF_ALT_PCNT) * 8;
				self.reg_8148 >> shift
			}
			S3_OFF_ERR_TERM..=0x92E9 => {
				let shift = (off - S3_OFF_ERR_TERM) * 8;
				(self.err_term as u32) >> shift
			}
			S3_OFF_MAJ_AXIS_PCNT..=0x96E9 => {
				let shift = (off - S3_OFF_MAJ_AXIS_PCNT) * 8;
				self.maj_axis_pcnt >> shift
			}
			S3_OFF_GP_STAT_CMD => GP_STAT_IDLE_AE as u32,
			0x9AE9 => (GP_STAT_IDLE_AE >> 8) as u32,
			S3_OFF_FRGD_COLOR..=0xA6EB => {
				let shift = (off - S3_OFF_FRGD_COLOR) * 8;
				(self.frgd_color as u32) >> shift
			}
			S3_OFF_COLOR_CMP..=0xB2EB => {
				let shift = (off - S3_OFF_COLOR_CMP) * 8;
				self.color_cmp >> shift
			}
			S3_OFF_FRGD_MIX..=0xBAE9 => {
				let shift = (off - S3_OFF_FRGD_MIX) * 8;
				(self.frgd_mix as u32) >> shift
			}
			S3_OFF_MULTIFUNC_CNTL..=0xBEE9 => {
				let read_sel = (self.multifunc[0x0F] & 0x0F) as usize;
				let shift = (off - S3_OFF_MULTIFUNC_CNTL) * 8;
				(self.multifunc[read_sel] as u32) >> shift
			}
			_ => 0,
		};
		match size {
			1 => base_val & 0xFF,
			2 => base_val & 0xFFFF,
			_ => base_val,
		}
	}

	pub fn mmio_write(&mut self, off: u32, size: u8, val: u32, vram: &mut [u8]) {
		let masked = match size {
			1 => val & 0xFF,
			2 => val & 0xFFFF,
			_ => val,
		};
		match off {
			S3_OFF_ALT_CURXY..=0x8103 => {
				self.reg_8100 = merge_bytes(self.reg_8100, off - S3_OFF_ALT_CURXY, size, masked);
				self.cur_y = (self.reg_8100 & 0x0FFF) as i32;
				self.cur_x = ((self.reg_8100 >> 16) & 0x0FFF) as i32;
			}
			S3_OFF_ALT_STEP..=0x810B => {
				self.reg_8108 = merge_bytes(self.reg_8108, off - S3_OFF_ALT_STEP, size, masked);
				self.dest_y = (self.reg_8108 & 0x0FFF) as i32;
				self.dest_x = ((self.reg_8108 >> 16) & 0x0FFF) as i32;
			}
			S3_OFF_ALT_PCNT..=0x814B => {
				self.reg_8148 = merge_bytes(self.reg_8148, off - S3_OFF_ALT_PCNT, size, masked);
				self.min_axis_pcnt = self.reg_8148 & 0x0FFF;
				self.maj_axis_pcnt = (self.reg_8148 >> 16) & 0x0FFF;
			}
			S3_OFF_ERR_TERM..=0x92E9 => {
				let cur = merge_bytes(self.err_term as u32, off - S3_OFF_ERR_TERM, size, masked);
				self.err_term = sign_ext13(cur as u16);
			}
			S3_OFF_MAJ_AXIS_PCNT..=0x96E9 => {
				let cur = merge_bytes(self.maj_axis_pcnt, off - S3_OFF_MAJ_AXIS_PCNT, size, masked);
				self.maj_axis_pcnt = cur & 0x0FFF;
			}
			S3_OFF_GP_STAT_CMD..=0x9AE9 => {
				let cmd = merge_bytes(self.last_cmd as u32, off - S3_OFF_GP_STAT_CMD, size, masked) as u16;
				self.last_cmd = cmd;
				if off == S3_OFF_GP_STAT_CMD && size >= 2 {
					self.exec_cmd(cmd, vram);
				} else if off == 0x9AE9 {
					self.exec_cmd(cmd, vram);
				}
			}
			S3_OFF_FRGD_COLOR..=0xA6EB => {
				let cur = merge_bytes(self.frgd_color as u32, off - S3_OFF_FRGD_COLOR, size, masked);
				self.frgd_color = cur as u8;
			}
			S3_OFF_COLOR_CMP..=0xB2EB => {
				self.color_cmp = merge_bytes(self.color_cmp, off - S3_OFF_COLOR_CMP, size, masked);
			}
			S3_OFF_FRGD_MIX..=0xBAE9 => {
				self.frgd_mix = merge_bytes(self.frgd_mix as u32, off - S3_OFF_FRGD_MIX, size, masked) as u16;
			}
			S3_OFF_MULTIFUNC_CNTL..=0xBEE9 => {
				if off == S3_OFF_MULTIFUNC_CNTL && size >= 2 {
					let idx = ((masked >> 12) & 0x0F) as usize;
					let data = (masked & 0x0FFF) as u16;
					self.multifunc[idx] = data;
					if idx == 0 {
						self.min_axis_pcnt = data as u32;
					}
				}
			}
			_ => {}
		}
	}

	fn exec_cmd(&mut self, cmd: u16, vram: &mut [u8]) {
		// Decode the Trio64 drawing opcode bits [15:13]; CE 2.0 DDI.dll sets
		// varying direction, draw, and pixel-transfer flags in the lower bits.
		match (cmd >> 13) & 0x7 {
			2 => self.exec_rect(cmd, vram),
			6 => self.exec_bitblt(cmd, vram),
			1 => self.exec_line(cmd, vram),
			_ => {}
		}
	}

	fn exec_rect(&self, cmd: u16, vram: &mut [u8]) {
		let w = self.maj_axis_pcnt + 1;
		let h = self.min_axis_pcnt + 1;
		let inc_x = (cmd & 0x0020) != 0;
		let inc_y = (cmd & 0x0080) != 0;
		let base_x = if inc_x { self.cur_x } else { self.cur_x - (w as i32 - 1) };
		let base_y = if inc_y { self.cur_y } else { self.cur_y - (h as i32 - 1) };
		let pitch = self.pitch as usize;
		let max_len = vram.len().min(S3_VRAM_BYTES);
		let color = self.frgd_color;
		for dy in 0..h {
			let y = base_y + dy as i32;
			if y < 0 || y >= self.height as i32 {
				continue;
			}
			let x0 = base_x.max(0) as u32;
			let x1 = (base_x + w as i32).min(self.width as i32).max(0) as u32;
			if x1 <= x0 {
				continue;
			}
			let row = y as usize * pitch;
			let s = row + x0 as usize;
			let e = row + x1 as usize;
			if e <= max_len {
				vram[s..e].fill(color);
			}
		}
	}

	fn exec_bitblt(&self, cmd: u16, vram: &mut [u8]) {
		let w = (self.maj_axis_pcnt + 1) as i32;
		let h = (self.min_axis_pcnt + 1) as i32;
		let inc_x = (cmd & 0x0020) != 0;
		let inc_y = (cmd & 0x0080) != 0;
		// DDI.dll sets CUR/DEST to the far edge when INCX/INCY is 0.
		let sx_base = if inc_x { self.cur_x } else { self.cur_x - (w - 1) };
		let tx_base = if inc_x { self.dest_x } else { self.dest_x - (w - 1) };
		let sy_base = if inc_y { self.cur_y } else { self.cur_y - (h - 1) };
		let ty_base = if inc_y { self.dest_y } else { self.dest_y - (h - 1) };
		let pitch = self.pitch as usize;
		let max_len = vram.len().min(S3_VRAM_BYTES);
		let y_rev = !inc_y || ty_base > sy_base;
		let width = self.width as i32;
		let height = self.height as i32;
		// DDI.dll enables color-compare transparency via MULT_MISC (MFC 0xE) bit 8 (0xE100).
		let cmp_en = (self.multifunc[0x0E] & 0x0100) != 0;
		let cmp_key = self.color_cmp as u8;

		// Compute valid horizontal intersection across both source and destination.
		let dx_lo = (0 - sx_base).max(0 - tx_base).max(0);
		let dx_hi = (width - sx_base).min(width - tx_base).min(w);
		if dx_lo >= dx_hi {
			return;
		}
		let copy_w = (dx_hi - dx_lo) as usize;
		let sx0 = (sx_base + dx_lo) as usize;
		let tx0 = (tx_base + dx_lo) as usize;

		for i in 0..h {
			let dy = if y_rev { h - 1 - i } else { i };
			let sy = sy_base + dy;
			let ty = ty_base + dy;
			if sy < 0 || sy >= height || ty < 0 || ty >= height {
				continue;
			}
			let si = sy as usize * pitch + sx0;
			let ti = ty as usize * pitch + tx0;
			if si.saturating_add(copy_w) <= max_len && ti.saturating_add(copy_w) <= max_len {
				if cmp_en {
					let rev_x = !inc_x || (sy == ty && tx0 > sx0);
					for k in 0..copy_w {
						let off = if rev_x { copy_w - 1 - k } else { k };
						let px = vram[si + off];
						if px != cmp_key {
							vram[ti + off] = px;
						}
					}
				} else {
					vram.copy_within(si..si + copy_w, ti);
				}
			}
		}
	}

	fn exec_line(&mut self, cmd: u16, vram: &mut [u8]) {
		let last_pixel_off = (cmd & 0x0004) != 0;
		let draw = (cmd & 0x0010) != 0;
		let inc_x: i32 = if (cmd & 0x0020) != 0 { 1 } else { -1 };
		let y_major = (cmd & 0x0040) != 0;
		let inc_y: i32 = if (cmd & 0x0080) != 0 { 1 } else { -1 };
		let len = if last_pixel_off { self.maj_axis_pcnt } else { self.maj_axis_pcnt + 1 };
		let ax_step = sign_ext13(self.reg_8108 as u16);
		let dia_step = sign_ext13((self.reg_8108 >> 16) as u16);
		let pitch = self.pitch as usize;
		let max_len = vram.len().min(S3_VRAM_BYTES);
		let width = self.width as i32;
		let height = self.height as i32;
		let mut x = self.cur_x;
		let mut y = self.cur_y;
		let mut err = self.err_term;
		let color = self.frgd_color;
		for _ in 0..len {
			if draw && x >= 0 && x < width && y >= 0 && y < height {
				let idx = y as usize * pitch + x as usize;
				if idx < max_len {
					vram[idx] = color;
				}
			}
			if err >= 0 {
				err += dia_step;
				x += inc_x;
				y += inc_y;
			} else {
				err += ax_step;
				if y_major {
					y += inc_y;
				} else {
					x += inc_x;
				}
			}
		}
		self.cur_x = x;
		self.cur_y = y;
		self.err_term = err;
	}

	/// Returns the S3 Trio64 linear framebuffer display start offset in bytes
	/// from VGA CRTC Start Address registers CR0C (high) and CR0D (low).
	/// In 8 bpp enhanced linear mode each CRTC unit is 4 bytes (1 dword).
	#[inline]
	pub fn crtc_start_offset_bytes(crtc_regs: &[u8]) -> usize {
		if crtc_regs.len() <= 0x0D {
			return 0;
		}
		(((crtc_regs[0x0C] as usize) << 8) | (crtc_regs[0x0D] as usize)) * 4
	}

	/// Reads the S3 Trio64 hardware graphics cursor registers (CR45..CR4F).
	/// Returns a disabled default state if `s3_crtc` is shorter than `0x50`.
	pub fn read_cursor_state(s3_crtc: &[u8]) -> S3CursorState {
		if s3_crtc.len() <= 0x4F {
			return S3CursorState {
				enabled: false,
				x: 0,
				y: 0,
				fg_color: 0,
				bg_color: 0,
				storage_addr_bytes: 0,
				hotspot_x: 0,
				hotspot_y: 0,
			};
		}
		let enabled = (s3_crtc[0x45] & 0x01) != 0;
		let x = (((s3_crtc[0x46] & 0x07) as u16) << 8) | (s3_crtc[0x47] as u16);
		let y = (((s3_crtc[0x48] & 0x07) as u16) << 8) | (s3_crtc[0x49] as u16);
		let fg_color = s3_crtc[0x4A];
		let bg_color = s3_crtc[0x4B];
		let storage_units = (((s3_crtc[0x4C] & 0x0F) as usize) << 8) | (s3_crtc[0x4D] as usize);
		let hotspot_x = s3_crtc[0x4E] & 0x3F;
		let hotspot_y = s3_crtc[0x4F] & 0x3F;
		S3CursorState {
			enabled,
			x,
			y,
			fg_color,
			bg_color,
			storage_addr_bytes: storage_units * 1024,
			hotspot_x,
			hotspot_y,
		}
	}

	/// Builds a 256-entry opaque RGBA palette from a 6-bit VGA DAC slice.
	pub fn build_palette(dac: &[u8], out: &mut [u32; 256]) {
		for (i, slot) in out.iter_mut().enumerate() {
			let base = i * 3;
			if base + 2 < dac.len() {
				let r = dac6_to_8(dac[base]) as u32;
				let g = dac6_to_8(dac[base + 1]) as u32;
				let b = dac6_to_8(dac[base + 2]) as u32;
				*slot = OPAQUE_BLACK | (b << 16) | (g << 8) | r;
			} else {
				*slot = OPAQUE_BLACK;
			}
		}
	}

	/// Returns the screen-space bounding rectangle `(x0, y0, x1, y1)` of the hardware cursor,
	/// clipped to `(width, height)`, or `None` if disabled or fully off-screen.
	pub fn cursor_screen_rect(cursor: &S3CursorState, width: u32, height: u32) -> Option<(u32, u32, u32, u32)> {
		if !cursor.enabled {
			return None;
		}
		let x0 = (cursor.x as i32).max(0);
		let y0 = (cursor.y as i32).max(0);
		let x1 = (cursor.x as i32 + 64 - cursor.hotspot_x as i32).min(width as i32);
		let y1 = (cursor.y as i32 + 64 - cursor.hotspot_y as i32).min(height as i32);
		if x0 >= x1 || y0 >= y1 {
			return None;
		}
		Some((x0 as u32, y0 as u32, x1 as u32, y1 as u32))
	}

	/// Composites the S3 Trio64 64x64 2bpp AND/XOR hardware cursor over a sub-rectangle
	/// `(rx, ry, rw, rh)` of `out` (row stride `rw`).
	fn composite_cursor_rect(
		vram: &[u8],
		pal: &[u32; 256],
		cursor: &S3CursorState,
		rx: u32,
		ry: u32,
		rw: u32,
		rh: u32,
		out: &mut [u32],
	) {
		if !cursor.enabled || rw == 0 || rh == 0 {
			return;
		}
		let base = cursor.storage_addr_bytes;
		let max_len = vram.len().min(S3_VRAM_BYTES);
		if base.saturating_add(1024) > max_len {
			return;
		}
		let origin_x = cursor.x as i32;
		let origin_y = cursor.y as i32;
		let hot_x = cursor.hotspot_x as usize;
		let hot_y = cursor.hotspot_y as usize;
		let rx0 = rx as i32;
		let ry0 = ry as i32;
		let rx1 = rx0 + rw as i32;
		let ry1 = ry0 + rh as i32;
		let cur_x1 = origin_x + (64 - hot_x as i32);
		let cur_y1 = origin_y + (64 - hot_y as i32);
		if origin_x >= rx1 || cur_x1 <= rx0 || origin_y >= ry1 || cur_y1 <= ry0 {
			return;
		}
		let fg = pal[cursor.fg_color as usize];
		let bg = pal[cursor.bg_color as usize];
		let stride = rw as usize;
		let py_start = hot_y + (ry0 - origin_y).max(0) as usize;
		let py_end = (hot_y + (ry1 - origin_y).max(0) as usize).min(64);
		for py in py_start..py_end {
			let dst_y = (origin_y + (py - hot_y) as i32 - ry0) as usize;
			let row_base = base + py * 16;
			let dst_row = dst_y * stride;
			for group in 0..4usize {
				let g_off = row_base + group * 4;
				let and_mask = u16::from_be_bytes([vram[g_off], vram[g_off + 1]]);
				let xor_mask = u16::from_be_bytes([vram[g_off + 2], vram[g_off + 3]]);
				if and_mask == 0xFFFF && xor_mask == 0 {
					continue;
				}
				for bit in 0..16usize {
					let px = group * 16 + bit;
					if px < hot_x {
						continue;
					}
					let dst_x = origin_x + (px - hot_x) as i32;
					if dst_x < rx0 || dst_x >= rx1 {
						continue;
					}
					let shift = 15 - bit;
					let a = (and_mask >> shift) & 1;
					let x = (xor_mask >> shift) & 1;
					if a == 1 && x == 0 {
						continue;
					}
					let idx = dst_row + (dst_x - rx0) as usize;
					match (a, x) {
						(0, 0) => out[idx] = bg,
						(0, 1) => out[idx] = fg,
						_ => out[idx] = (out[idx] ^ 0x00FF_FFFF) | OPAQUE_BLACK,
					}
				}
			}
		}
	}

	/// Composites the S3 Trio64 64x64 2bpp AND/XOR hardware cursor over `out`.
	fn composite_cursor(
		vram: &[u8],
		pal: &[u32; 256],
		cursor: &S3CursorState,
		width: usize,
		height: usize,
		out: &mut [u32],
	) {
		Self::composite_cursor_rect(vram, pal, cursor, 0, 0, width as u32, height as u32, out);
	}

	/// Renders a single rectangle `(x, y, w, h)` of the 8 bpp S3 framebuffer using a
	/// prebuilt palette, compositing the hardware cursor only if it overlaps the rectangle.
	pub fn render_rect(
		&self,
		vram: &[u8],
		pal: &[u32; 256],
		fb_offset: usize,
		cursor: Option<&S3CursorState>,
		x: u32,
		y: u32,
		w: u32,
		h: u32,
		out: &mut [u32],
	) {
		let wu = w as usize;
		let hu = h as usize;
		if wu == 0 || hu == 0 {
			return;
		}
		let pitch = self.pitch as usize;
		let max_len = vram.len().min(S3_VRAM_BYTES);
		let xu = x as usize;
		let yu = y as usize;
		for r in 0..hu {
			let dst = &mut out[r * wu..(r + 1) * wu];
			let src_row = fb_offset.saturating_add((yu + r) * pitch).saturating_add(xu);
			if src_row.saturating_add(wu) <= max_len {
				let src = &vram[src_row..src_row + wu];
				let mut out_q = dst.chunks_exact_mut(4);
				let mut in_q = src.chunks_exact(4);
				for (d, s) in (&mut out_q).zip(&mut in_q) {
					d[0] = pal[s[0] as usize];
					d[1] = pal[s[1] as usize];
					d[2] = pal[s[2] as usize];
					d[3] = pal[s[3] as usize];
				}
				for (d, &p) in out_q.into_remainder().iter_mut().zip(in_q.remainder().iter()) {
					*d = pal[p as usize];
				}
			} else {
				dst.fill(OPAQUE_BLACK);
			}
		}
		if let Some(c) = cursor {
			Self::composite_cursor_rect(vram, pal, c, x, y, w, h, out);
		}
	}

	/// Hashes the raw 8 bpp VRAM bytes for rectangle `(x, y, w, h)` without RGBA conversion.
	pub fn rect_hash_8bpp(&self, vram: &[u8], fb_offset: usize, x: u32, y: u32, w: u32, h: u32) -> u64 {
		let mut hash = 0xCBF2_9CE4_8422_2325u64;
		let pitch = self.pitch as usize;
		let max_len = vram.len().min(S3_VRAM_BYTES);
		let wu = w as usize;
		let xu = x as usize;
		let yu = y as usize;
		for r in 0..h as usize {
			let src_row = fb_offset.saturating_add((yu + r) * pitch).saturating_add(xu);
			if src_row.saturating_add(wu) <= max_len {
				hash = crate::svga::hash_bytes(hash ^ wu as u64, &vram[src_row..src_row + wu]);
			} else {
				hash = hash.wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ (r as u64);
			}
		}
		hash
	}

	/// Renders the 640x480 8 bpp linear framebuffer using the 6-bit VGA DAC.
	pub fn render(&self, vram: &[u8], dac: &[u8], out: &mut Vec<u32>) -> (u32, u32) {
		self.render_at(vram, dac, self.fb_offset, None, out)
	}

	/// Renders the 640x480 8 bpp linear framebuffer honoring VGA CRTC display
	/// start address (CR0C/CR0D) and S3 Trio64 hardware cursor registers (CR45..CR4F).
	pub fn render_with_crtc(
		&self,
		vram: &[u8],
		dac: &[u8],
		crtc_regs: &[u8],
		s3_crtc: &[u8],
		out: &mut Vec<u32>,
	) -> (u32, u32) {
		self.render_with_crtc_cursor(vram, dac, crtc_regs, s3_crtc, false, out)
	}

	/// Renders with optional S3 hardware cursor suppression when the host draws the cursor.
	pub fn render_with_crtc_cursor(
		&self,
		vram: &[u8],
		dac: &[u8],
		crtc_regs: &[u8],
		s3_crtc: &[u8],
		hide_cursor: bool,
		out: &mut Vec<u32>,
	) -> (u32, u32) {
		let fb_offset = Self::crtc_start_offset_bytes(crtc_regs);
		if hide_cursor {
			self.render_at(vram, dac, fb_offset, None, out)
		} else {
			let cursor = Self::read_cursor_state(s3_crtc);
			self.render_at(vram, dac, fb_offset, Some(&cursor), out)
		}
	}

	fn render_at(
		&self,
		vram: &[u8],
		dac: &[u8],
		fb_offset: usize,
		cursor: Option<&S3CursorState>,
		out: &mut Vec<u32>,
	) -> (u32, u32) {
		let w = self.width as usize;
		let h = self.height as usize;
		let total = w * h;
		if out.len() != total {
			out.resize(total, OPAQUE_BLACK);
		}
		let mut pal = [OPAQUE_BLACK; 256];
		Self::build_palette(dac, &mut pal);
		let pitch = self.pitch as usize;
		let max_len = vram.len().min(S3_VRAM_BYTES);
		for y in 0..h {
			let src_row = fb_offset.saturating_add(y * pitch);
			let dst_row = y * w;
			if src_row.saturating_add(w) <= max_len {
				let src = &vram[src_row..src_row + w];
				let dst = &mut out[dst_row..dst_row + w];
				let mut out_q = dst.chunks_exact_mut(4);
				let mut in_q = src.chunks_exact(4);
				for (d, s) in (&mut out_q).zip(&mut in_q) {
					d[0] = pal[s[0] as usize];
					d[1] = pal[s[1] as usize];
					d[2] = pal[s[2] as usize];
					d[3] = pal[s[3] as usize];
				}
				for (d, &p) in out_q.into_remainder().iter_mut().zip(in_q.remainder().iter()) {
					*d = pal[p as usize];
				}
			} else {
				out[dst_row..dst_row + w].fill(OPAQUE_BLACK);
			}
		}
		if let Some(c) = cursor {
			Self::composite_cursor(vram, &pal, c, w, h, out);
		}
		(self.width, self.height)
	}
}

#[inline]
fn merge_bytes(old: u32, byte_off: u32, size: u8, val: u32) -> u32 {
	let shift = byte_off * 8;
	if shift >= 32 {
		return old;
	}
	let mask = match size {
		1 => 0xFFu32 << shift,
		2 => 0xFFFFu32.wrapping_shl(shift),
		_ => u32::MAX,
	};
	(old & !mask) | ((val.wrapping_shl(shift)) & mask)
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn gp_stat_reports_idle_and_ae() {
		let s3 = S3Trio64::new();
		assert_eq!(s3.mmio_read(S3_OFF_GP_STAT_CMD, 2), GP_STAT_IDLE_AE as u32);
		assert_eq!(s3.mmio_read(S3_OFF_GP_STAT_CMD, 1), 0x00);
		assert_eq!(s3.mmio_read(0x9AE9, 1), 0x04);
	}

	#[test]
	fn cmd_rect_fills_vram_region() {
		let mut s3 = S3Trio64::new();
		let mut vram = vec![0u8; S3_VRAM_BYTES];
		s3.mmio_write(S3_OFF_ALT_CURXY, 4, (10 << 16) | 20, &mut vram);
		s3.mmio_write(S3_OFF_MAJ_AXIS_PCNT, 2, 3, &mut vram);
		s3.mmio_write(S3_OFF_MULTIFUNC_CNTL, 2, 0x0002, &mut vram);
		s3.mmio_write(S3_OFF_FRGD_COLOR, 2, 0x5A, &mut vram);
		s3.mmio_write(S3_OFF_GP_STAT_CMD, 2, 0x40B1, &mut vram);

		for y in 20..23 {
			for x in 10..14 {
				assert_eq!(vram[y * 640 + x], 0x5A);
			}
		}
		assert_eq!(vram[20 * 640 + 9], 0);
		assert_eq!(vram[23 * 640 + 10], 0);
	}

	#[test]
	fn cmd_bitblt_copies_region_including_overlap() {
		let mut s3 = S3Trio64::new();
		let mut vram = vec![0u8; S3_VRAM_BYTES];
		for y in 4..8 {
			for x in 4..8 {
				vram[y * 640 + x] = ((y - 4) * 4 + (x - 4) + 1) as u8;
			}
		}
		s3.mmio_write(S3_OFF_ALT_CURXY, 4, (4 << 16) | 4, &mut vram);
		s3.mmio_write(S3_OFF_ALT_STEP, 4, (4 << 16) | 6, &mut vram);
		s3.mmio_write(S3_OFF_ALT_PCNT, 4, (3 << 16) | 3, &mut vram);
		s3.mmio_write(S3_OFF_GP_STAT_CMD, 2, 0xC0B1, &mut vram);

		assert_eq!(vram[6 * 640 + 4], 1);
		assert_eq!(vram[9 * 640 + 7], 16);
	}

	#[test]
	fn cmd_line_draws_pixels() {
		let mut s3 = S3Trio64::new();
		let mut vram = vec![0u8; S3_VRAM_BYTES];
		s3.mmio_write(S3_OFF_ALT_CURXY, 4, (5 << 16) | 5, &mut vram);
		s3.mmio_write(S3_OFF_ALT_STEP, 4, ((-1i16 as u16 as u32) << 16) | 1, &mut vram);
		s3.mmio_write(S3_OFF_MAJ_AXIS_PCNT, 2, 4, &mut vram);
		s3.mmio_write(S3_OFF_ERR_TERM, 2, 0, &mut vram);
		s3.mmio_write(S3_OFF_FRGD_COLOR, 2, 0x77, &mut vram);
		s3.mmio_write(S3_OFF_GP_STAT_CMD, 2, (CMD_LINE | 0x00A0) as u32, &mut vram);

		assert_eq!(vram[5 * 640 + 5], 0x77);
		assert_eq!(vram[6 * 640 + 6], 0x77);
		assert_eq!(vram[6 * 640 + 7], 0x77);
	}

	#[test]
	fn cmd_line_respects_octant_and_bresenham_steps() {
		let mut s3 = S3Trio64::new();
		let mut vram = vec![0u8; S3_VRAM_BYTES];
		// Vertical line down from (10, 20) to (10, 24): octant 1 (0x00E0: +X, Y-major, +Y).
		s3.mmio_write(S3_OFF_ALT_CURXY, 4, (10 << 16) | 20, &mut vram);
		s3.mmio_write(S3_OFF_ALT_STEP, 4, ((-4i16 as u16 as u32) << 16) | 0, &mut vram);
		s3.mmio_write(S3_OFF_MAJ_AXIS_PCNT, 2, 4, &mut vram);
		s3.mmio_write(S3_OFF_ERR_TERM, 2, (-2i16) as u16 as u32, &mut vram);
		s3.mmio_write(S3_OFF_FRGD_COLOR, 2, 0x42, &mut vram);
		s3.mmio_write(S3_OFF_GP_STAT_CMD, 2, (CMD_LINE | 0x00E0) as u32, &mut vram);
		for y in 20..=24 {
			assert_eq!(vram[y * 640 + 10], 0x42);
		}
		assert_eq!(vram[21 * 640 + 11], 0);
		// Horizontal line left from (15, 30) to (11, 30): octant 3 (0x0080: -X, X-major, +Y).
		s3.mmio_write(S3_OFF_ALT_CURXY, 4, (15 << 16) | 30, &mut vram);
		s3.mmio_write(S3_OFF_ALT_STEP, 4, ((-4i16 as u16 as u32) << 16) | 0, &mut vram);
		s3.mmio_write(S3_OFF_MAJ_AXIS_PCNT, 2, 4, &mut vram);
		s3.mmio_write(S3_OFF_ERR_TERM, 2, (-3i16) as u16 as u32, &mut vram);
		s3.mmio_write(S3_OFF_FRGD_COLOR, 2, 0x55, &mut vram);
		s3.mmio_write(S3_OFF_GP_STAT_CMD, 2, (CMD_LINE | 0x0080) as u32, &mut vram);
		for x in 11..=15 {
			assert_eq!(vram[30 * 640 + x], 0x55);
		}
		assert_eq!(vram[31 * 640 + 14], 0);
	}

	#[test]
	fn render_640x480x8_uses_dac() {
		let s3 = S3Trio64::new();
		let mut vram = vec![0u8; S3_VRAM_BYTES];
		let mut dac = vec![0u8; 768];
		dac[3] = 63;
		dac[4] = 0;
		dac[5] = 31;
		vram[0] = 1;
		let mut out = Vec::new();
		let (w, h) = s3.render(&vram, &dac, &mut out);
		assert_eq!((w, h), (640, 480));
		assert_eq!(out[0], 0xFF7D_00FF);
		assert_eq!(out[1], OPAQUE_BLACK);
	}

	#[test]
	fn exec_cmd_decodes_opcode_bits_with_variant_flags() {
		let mut s3 = S3Trio64::new();
		let mut vram = vec![0u8; S3_VRAM_BYTES];

		// Rect opcode (2 << 13) with non-default lower flag bits.
		s3.mmio_write(S3_OFF_ALT_CURXY, 4, (2 << 16) | 3, &mut vram);
		s3.mmio_write(S3_OFF_MAJ_AXIS_PCNT, 2, 1, &mut vram);
		s3.mmio_write(S3_OFF_MULTIFUNC_CNTL, 2, 0x0001, &mut vram);
		s3.mmio_write(S3_OFF_FRGD_COLOR, 2, 0x06, &mut vram);
		s3.mmio_write(S3_OFF_GP_STAT_CMD, 2, 0x40B3, &mut vram);
		assert_eq!(vram[3 * 640 + 2], 0x06);
		assert_eq!(vram[4 * 640 + 3], 0x06);

		// BitBlt opcode (6 << 13) with non-default lower flag bits.
		s3.mmio_write(S3_OFF_ALT_CURXY, 4, (2 << 16) | 3, &mut vram);
		s3.mmio_write(S3_OFF_ALT_STEP, 4, (10 << 16) | 10, &mut vram);
		s3.mmio_write(S3_OFF_ALT_PCNT, 4, (1 << 16) | 1, &mut vram);
		s3.mmio_write(S3_OFF_GP_STAT_CMD, 2, 0xC0B3, &mut vram);
		assert_eq!(vram[10 * 640 + 10], 0x06);
		assert_eq!(vram[11 * 640 + 11], 0x06);

		// Line opcode (1 << 13) with non-default lower flag bits.
		s3.mmio_write(S3_OFF_ALT_CURXY, 4, (20 << 16) | 20, &mut vram);
		s3.mmio_write(S3_OFF_MAJ_AXIS_PCNT, 2, 1, &mut vram);
		s3.mmio_write(S3_OFF_ERR_TERM, 2, 0, &mut vram);
		s3.mmio_write(S3_OFF_FRGD_COLOR, 2, 0x33, &mut vram);
		s3.mmio_write(S3_OFF_GP_STAT_CMD, 2, 0x20B3, &mut vram);
		assert_eq!(vram[20 * 640 + 20], 0x33);
		assert_eq!(vram[21 * 640 + 21], 0x33);
	}

	#[test]
	fn render_with_crtc_skips_offscreen_cursor_and_composites_hgc() {
		let s3 = S3Trio64::new();
		let mut vram = vec![0u8; S3_VRAM_BYTES];
		let mut dac = vec![0u8; 768];
		// Palette 6: teal (#008080 -> 6-bit 0, 32, 32)
		dac[6 * 3] = 0;
		dac[6 * 3 + 1] = 32;
		dac[6 * 3 + 2] = 32;
		// Palette 15: white (6-bit 63, 63, 63)
		dac[15 * 3] = 63;
		dac[15 * 3 + 1] = 63;
		dac[15 * 3 + 2] = 63;
		// Palette 1: red (6-bit 63, 0, 0)
		dac[3] = 63;
		dac[4] = 0;
		dac[5] = 0;

		// Offscreen 64x64 2bpp cursor bitmap at VRAM offset 0..1023 (matches CE 2.0 layout).
		// Row 0, pixels 0..3: (0,0)=bg, (0,1)=fg, (1,0)=transparent, (1,1)=invert.
		vram[0..4].copy_from_slice(&[0x3F, 0xFF, 0x50, 0x00]);
		// Visible framebuffer starts at CR0C=0x01, CR0D=0x40 (0x0140 * 4 = 1280 bytes = row 2).
		vram[1280..1280 + 640 * 480].fill(6);

		let mut crtc_regs = [0u8; 25];
		crtc_regs[0x0C] = 0x01;
		crtc_regs[0x0D] = 0x40;
		assert_eq!(S3Trio64::crtc_start_offset_bytes(&crtc_regs), 1280);

		let mut s3_crtc = [0u8; 128];
		let mut out = Vec::new();
		let (w, h) = s3.render_with_crtc(&vram, &dac, &crtc_regs, &s3_crtc, &mut out);
		assert_eq!((w, h), (640, 480));
		let teal = OPAQUE_BLACK | ((dac6_to_8(32) as u32) << 16) | ((dac6_to_8(32) as u32) << 8);
		assert_eq!(out[0], teal);
		assert_eq!(out[1], teal);

		// Enable hardware cursor at (10, 20) using storage address 0, fg=15, bg=1.
		s3_crtc[0x45] = 0x11;
		s3_crtc[0x46] = 0x00;
		s3_crtc[0x47] = 10;
		s3_crtc[0x48] = 0x00;
		s3_crtc[0x49] = 20;
		s3_crtc[0x4A] = 15;
		s3_crtc[0x4B] = 1;
		s3_crtc[0x4C] = 0x00;
		s3_crtc[0x4D] = 0x00;
		s3_crtc[0x4E] = 0;
		s3_crtc[0x4F] = 0;

		let cur = S3Trio64::read_cursor_state(&s3_crtc);
		assert!(cur.enabled);
		assert_eq!((cur.x, cur.y), (10, 20));
		assert_eq!((cur.fg_color, cur.bg_color), (15, 1));
		assert_eq!(cur.storage_addr_bytes, 0);

		s3.render_with_crtc(&vram, &dac, &crtc_regs, &s3_crtc, &mut out);
		let row = 20 * 640 + 10;
		assert_eq!(out[row], 0xFF00_00FF); // (0,0) -> bg (red)
		assert_eq!(out[row + 1], 0xFFFF_FFFF); // (0,1) -> fg (white)
		assert_eq!(out[row + 2], teal); // (1,0) -> transparent
		assert_eq!(out[row + 3], (teal ^ 0x00FF_FFFF) | OPAQUE_BLACK); // (1,1) -> inverted
		assert_eq!(out[0], teal);
	}
}
