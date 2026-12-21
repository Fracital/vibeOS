//! Fixed-size POD 2D GPU command ring (`GpuCmd2d`) with strict bounds checks and per-frame
//! TDR/DoS budget caps. Contains zero host pointers and zero guest shader bytecode.
//!
//! Commands are validated both before enqueueing (`GpuCmdRing::push`) and on the consumer
//! side (`GpuCmd2d::validate` / `GpuCmdRing::iter_validated`) for defense in depth.

pub const GPU_CMD_MAGIC: u32 = u32::from_le_bytes(*b"VG2D");
pub const GPU_CMD_VERSION: u16 = 2;
pub const GPU_CMD_SIZE: usize = 48;

/// Maximum number of 2D GPU commands accepted per presented frame.
pub const MAX_GPU_CMDS_PER_FRAME: usize = 1024;
/// Maximum total pixel budget accepted per presented frame (4096 x 4096).
pub const MAX_GPU_PIXELS_PER_FRAME: u64 = 16_777_216;
/// Maximum hardware cursor edge length accepted in `SetCursor`.
pub const MAX_GPU_CURSOR_DIM: u32 = 256;
/// Maximum number of palette entries in `SetPalette`.
pub const MAX_GPU_PALETTE_ENTRIES: u32 = 256;

/// Pixel formats supported by the GPU unpack shaders (BGRA32, BGR24, RGB565, RGB555, R8 palette).
#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GpuPixelFmt {
	Bgra32 = 0,
	Bgr24 = 1,
	Rgb565 = 2,
	Rgb555 = 3,
	R8Palette = 4,
}

impl GpuPixelFmt {
	#[inline]
	pub const fn from_u32(v: u32) -> Option<Self> {
		match v {
			0 => Some(Self::Bgra32),
			1 => Some(Self::Bgr24),
			2 => Some(Self::Rgb565),
			3 => Some(Self::Rgb555),
			4 => Some(Self::R8Palette),
			_ => None,
		}
	}

	#[inline]
	pub const fn bytes_per_pixel(self) -> u32 {
		match self {
			Self::Bgra32 => 4,
			Self::Bgr24 => 3,
			Self::Rgb565 | Self::Rgb555 => 2,
			Self::R8Palette => 1,
		}
	}
}

/// Fixed opcode enum for `GpuCmd2d`. Unknown opcodes are rejected by validation.
#[repr(u16)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GpuCmdOp {
	Nop = 0,
	UploadRect = 1,
	SetPalette = 2,
	RectCopy = 3,
	RectFill = 4,
	AlphaBlit = 5,
	SetCursor = 6,
	StretchBlit = 7,
	PatBlt = 8,
}

impl GpuCmdOp {
	#[inline]
	pub const fn from_u16(v: u16) -> Option<Self> {
		match v {
			0 => Some(Self::Nop),
			1 => Some(Self::UploadRect),
			2 => Some(Self::SetPalette),
			3 => Some(Self::RectCopy),
			4 => Some(Self::RectFill),
			5 => Some(Self::AlphaBlit),
			6 => Some(Self::SetCursor),
			7 => Some(Self::StretchBlit),
			8 => Some(Self::PatBlt),
			_ => None,
		}
	}
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GpuCmdError {
	BadMagic(u32),
	BadVersion(u16),
	UnknownOp(u16),
	NonZeroReserved,
	InvalidFormat(u32),
	InvalidDimensions,
	InvalidStride,
	Overflow,
	OutOfBounds,
	PaletteTooLarge,
	InvalidCursor,
	BudgetExceededCmds,
	BudgetExceededPixels,
	BudgetExhausted,
}

/// Bounds context supplied by both the producer and the consumer when validating commands.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GpuCmdLimits {
	pub fb_w: u32,
	pub fb_h: u32,
	pub vram_len: usize,
	pub max_texture_size: u32,
}

/// Fixed 48-byte `#[repr(C)]` POD command struct.
/// Zero host pointers, zero guest shader bytecode, 16-byte aligned argument block.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GpuCmd2d {
	pub magic: u32,
	pub version: u16,
	pub op: u16,
	pub flags: u32,
	pub reserved: u32,
	pub args: [u32; 8],
}

impl GpuCmd2d {
	#[inline]
	pub const fn new(op: GpuCmdOp, args: [u32; 8]) -> Self {
		Self {
			magic: GPU_CMD_MAGIC,
			version: GPU_CMD_VERSION,
			op: op as u16,
			flags: 0,
			reserved: 0,
			args,
		}
	}

	#[inline]
	pub const fn upload_rect(
		src_off: u32,
		src_len: u32,
		dst_x: u32,
		dst_y: u32,
		w: u32,
		h: u32,
		stride: u32,
		fmt: GpuPixelFmt,
	) -> Self {
		Self::new(
			GpuCmdOp::UploadRect,
			[src_off, src_len, dst_x, dst_y, w, h, stride, fmt as u32],
		)
	}

	#[inline]
	pub const fn set_palette(off: u32, count: u32) -> Self {
		Self::new(GpuCmdOp::SetPalette, [off, count, 0, 0, 0, 0, 0, 0])
	}

	#[inline]
	pub const fn rect_copy(src_x: u32, src_y: u32, dst_x: u32, dst_y: u32, w: u32, h: u32) -> Self {
		Self::new(GpuCmdOp::RectCopy, [src_x, src_y, dst_x, dst_y, w, h, 0, 0])
	}

	#[inline]
	pub const fn rect_fill(dst_x: u32, dst_y: u32, w: u32, h: u32, color_bgra: u32) -> Self {
		Self::new(GpuCmdOp::RectFill, [dst_x, dst_y, w, h, color_bgra, 0, 0, 0])
	}

	#[inline]
	pub const fn alpha_blit(
		src_x: u32,
		src_y: u32,
		dst_x: u32,
		dst_y: u32,
		w: u32,
		h: u32,
		const_alpha: u8,
		per_pixel: bool,
	) -> Self {
		Self::new(
			GpuCmdOp::AlphaBlit,
			[
				src_x,
				src_y,
				dst_x,
				dst_y,
				w,
				h,
				const_alpha as u32,
				if per_pixel { 1 } else { 0 },
			],
		)
	}

	#[inline]
	#[allow(clippy::too_many_arguments)]
	pub const fn set_cursor(
		x: i32,
		y: i32,
		hot_x: i32,
		hot_y: i32,
		w: u32,
		h: u32,
		visible: bool,
		off: u32,
	) -> Self {
		Self::new(
			GpuCmdOp::SetCursor,
			[
				x as u32,
				y as u32,
				hot_x as u32,
				hot_y as u32,
				w,
				h,
				if visible { 1 } else { 0 },
				off,
			],
		)
	}

	/// Nearest-neighbor (`COLORONCOLOR`) stretch blit between two rectangles inside the active framebuffer.
	pub fn stretch_blit(
		src_x: u32,
		src_y: u32,
		src_w: u32,
		src_h: u32,
		dst_x: u32,
		dst_y: u32,
		dst_w: u32,
		dst_h: u32,
	) -> Self {
		Self::new(
			GpuCmdOp::StretchBlit,
			[src_x, src_y, src_w, src_h, dst_x, dst_y, dst_w, dst_h],
		)
	}

	/// Solid pattern fill with a restricted Win32 ROP4 (`0x0000` BLACKNESS, `0xFFFF` WHITENESS, `0xF0F0` PATCOPY).
	pub fn pat_blt(dst_x: u32, dst_y: u32, w: u32, h: u32, color_bgra: u32, rop4: u32) -> Self {
		Self::new(GpuCmdOp::PatBlt, [dst_x, dst_y, w, h, color_bgra, rop4, 0, 0])
	}

	/// Serializes this command into a fixed 48-byte little-endian buffer.
	pub fn to_le_bytes(&self) -> [u8; GPU_CMD_SIZE] {
		let mut out = [0u8; GPU_CMD_SIZE];
		out[0..4].copy_from_slice(&self.magic.to_le_bytes());
		out[4..6].copy_from_slice(&self.version.to_le_bytes());
		out[6..8].copy_from_slice(&self.op.to_le_bytes());
		out[8..12].copy_from_slice(&self.flags.to_le_bytes());
		out[12..16].copy_from_slice(&self.reserved.to_le_bytes());
		for (i, &arg) in self.args.iter().enumerate() {
			let start = 16 + i * 4;
			out[start..start + 4].copy_from_slice(&arg.to_le_bytes());
		}
		out
	}

	/// Decodes a command from a 48-byte little-endian buffer without unsafe transmutes.
	pub fn from_le_bytes(bytes: &[u8]) -> Option<Self> {
		if bytes.len() < GPU_CMD_SIZE {
			return None;
		}
		let mut args = [0u32; 8];
		for (i, slot) in args.iter_mut().enumerate() {
			let start = 16 + i * 4;
			*slot = u32::from_le_bytes(bytes[start..start + 4].try_into().ok()?);
		}
		Some(Self {
			magic: u32::from_le_bytes(bytes[0..4].try_into().ok()?),
			version: u16::from_le_bytes(bytes[4..6].try_into().ok()?),
			op: u16::from_le_bytes(bytes[6..8].try_into().ok()?),
			flags: u32::from_le_bytes(bytes[8..12].try_into().ok()?),
			reserved: u32::from_le_bytes(bytes[12..16].try_into().ok()?),
			args,
		})
	}

	/// Strictly validates header fields, opcode, geometry, overflow safety, and buffer bounds.
	/// On success returns the command's pixel cost for per-frame budget accounting.
	pub fn validate(&self, limits: &GpuCmdLimits) -> Result<u64, GpuCmdError> {
		if self.magic != GPU_CMD_MAGIC {
			return Err(GpuCmdError::BadMagic(self.magic));
		}
		if self.version != GPU_CMD_VERSION {
			return Err(GpuCmdError::BadVersion(self.version));
		}
		if self.flags != 0 || self.reserved != 0 {
			return Err(GpuCmdError::NonZeroReserved);
		}
		let op = GpuCmdOp::from_u16(self.op).ok_or(GpuCmdError::UnknownOp(self.op))?;
		if op == GpuCmdOp::Nop {
			return Ok(0);
		}

		let check_rect = |x: u32, y: u32, w: u32, h: u32| -> Result<u64, GpuCmdError> {
			if w == 0 || h == 0 || limits.fb_w == 0 || limits.fb_h == 0 {
				return Err(GpuCmdError::InvalidDimensions);
			}
			if limits.max_texture_size > 0
				&& (limits.fb_w > limits.max_texture_size || limits.fb_h > limits.max_texture_size)
			{
				return Err(GpuCmdError::OutOfBounds);
			}
			let x_end = x.checked_add(w).ok_or(GpuCmdError::Overflow)?;
			let y_end = y.checked_add(h).ok_or(GpuCmdError::Overflow)?;
			if x_end > limits.fb_w || y_end > limits.fb_h {
				return Err(GpuCmdError::OutOfBounds);
			}
			Ok(u64::from(w) * u64::from(h))
		};

		match op {
			GpuCmdOp::Nop => Ok(0),
			GpuCmdOp::UploadRect => {
				let [src_off, src_len, dst_x, dst_y, w, h, stride, fmt_raw] = self.args;
				let fmt = GpuPixelFmt::from_u32(fmt_raw).ok_or(GpuCmdError::InvalidFormat(fmt_raw))?;
				let pixels = check_rect(dst_x, dst_y, w, h)?;
				let bpp = fmt.bytes_per_pixel();
				let row_bytes = w.checked_mul(bpp).ok_or(GpuCmdError::Overflow)?;
				if stride < row_bytes {
					return Err(GpuCmdError::InvalidStride);
				}
				let needed = (h - 1)
					.checked_mul(stride)
					.and_then(|n| n.checked_add(row_bytes))
					.ok_or(GpuCmdError::Overflow)?;
				if src_len < needed {
					return Err(GpuCmdError::OutOfBounds);
				}
				let src_end = u64::from(src_off)
					.checked_add(u64::from(src_len))
					.ok_or(GpuCmdError::Overflow)?;
				if src_end > limits.vram_len as u64 {
					return Err(GpuCmdError::OutOfBounds);
				}
				Ok(pixels)
			}
			GpuCmdOp::SetPalette => {
				let [off, count, _, _, _, _, _, _] = self.args;
				if count > MAX_GPU_PALETTE_ENTRIES {
					return Err(GpuCmdError::PaletteTooLarge);
				}
				let byte_len = (count as usize).checked_mul(4).ok_or(GpuCmdError::Overflow)?;
				let end = (off as usize).checked_add(byte_len).ok_or(GpuCmdError::Overflow)?;
				if end > limits.vram_len {
					return Err(GpuCmdError::OutOfBounds);
				}
				Ok(0)
			}
			GpuCmdOp::RectCopy => {
				let [src_x, src_y, dst_x, dst_y, w, h, _, _] = self.args;
				let pixels = check_rect(src_x, src_y, w, h)?;
				let _ = check_rect(dst_x, dst_y, w, h)?;
				Ok(pixels)
			}
			GpuCmdOp::RectFill => {
				let [dst_x, dst_y, w, h, _, _, _, _] = self.args;
				check_rect(dst_x, dst_y, w, h)
			}
			GpuCmdOp::AlphaBlit => {
				let [src_x, src_y, dst_x, dst_y, w, h, const_alpha, per_pixel] = self.args;
				if const_alpha > 255 || per_pixel > 1 {
					return Err(GpuCmdError::OutOfBounds);
				}
				let pixels = check_rect(src_x, src_y, w, h)?;
				let _ = check_rect(dst_x, dst_y, w, h)?;
				Ok(pixels)
			}
			GpuCmdOp::SetCursor => {
				let [_x, _y, _hot_x, _hot_y, w, h, visible, off] = self.args;
				if visible > 1 {
					return Err(GpuCmdError::InvalidCursor);
				}
				if visible == 0 {
					return Ok(0);
				}
				if w == 0 || h == 0 || w > MAX_GPU_CURSOR_DIM || h > MAX_GPU_CURSOR_DIM {
					return Err(GpuCmdError::InvalidCursor);
				}
				let bytes = (w as usize)
					.checked_mul(h as usize)
					.and_then(|n| n.checked_mul(4))
					.ok_or(GpuCmdError::Overflow)?;
				let end = (off as usize).checked_add(bytes).ok_or(GpuCmdError::Overflow)?;
				if end > limits.vram_len {
					return Err(GpuCmdError::OutOfBounds);
				}
				Ok(u64::from(w) * u64::from(h))
			}
			GpuCmdOp::StretchBlit => {
				let [src_x, src_y, src_w, src_h, dst_x, dst_y, dst_w, dst_h] = self.args;
				let spx = check_rect(src_x, src_y, src_w, src_h)?;
				let dpx = check_rect(dst_x, dst_y, dst_w, dst_h)?;
				Ok(spx.max(dpx))
			}
			GpuCmdOp::PatBlt => {
				let [dst_x, dst_y, w, h, _color_bgra, rop4, p0, p1] = self.args;
				if p0 != 0 || p1 != 0 {
					return Err(GpuCmdError::NonZeroReserved);
				}
				if !matches!(rop4, 0x0000_0000 | 0x0000_ffff | 0x0000_f0f0) {
					return Err(GpuCmdError::OutOfBounds);
				}
				check_rect(dst_x, dst_y, w, h)
			}
		}
	}
}

/// Per-frame bounded 2D command ring with TDR/DoS protection.
///
/// Once either `MAX_GPU_CMDS_PER_FRAME` or `MAX_GPU_PIXELS_PER_FRAME` is exceeded,
/// `overflowed` is latched and further commands are dropped until `begin_frame()`.
/// Consumers should coalesce to a single dirty-band upload/present when `is_overflowed()`.
pub struct GpuCmdRing {
	cmds: Vec<GpuCmd2d>,
	pixels_this_frame: u64,
	overflowed: bool,
	dropped_cmds: u64,
}

impl Default for GpuCmdRing {
	fn default() -> Self {
		Self::new()
	}
}

impl GpuCmdRing {
	pub fn new() -> Self {
		Self {
			cmds: Vec::with_capacity(64),
			pixels_this_frame: 0,
			overflowed: false,
			dropped_cmds: 0,
		}
	}

	/// Resets per-frame command storage and budget counters for the next frame.
	pub fn begin_frame(&mut self) {
		self.cmds.clear();
		self.pixels_this_frame = 0;
		self.overflowed = false;
	}

	/// Validates and enqueues a command if within the per-frame command and pixel budgets.
	pub fn cmds(&self) -> &[GpuCmd2d] {
		&self.cmds
	}

	pub fn push(&mut self, cmd: GpuCmd2d, limits: &GpuCmdLimits) -> Result<(), GpuCmdError> {
		if self.overflowed {
			self.dropped_cmds = self.dropped_cmds.saturating_add(1);
			return Err(GpuCmdError::BudgetExhausted);
		}
		let cost = match cmd.validate(limits) {
			Ok(px) => px,
			Err(err) => {
				self.dropped_cmds = self.dropped_cmds.saturating_add(1);
				return Err(err);
			}
		};
		if self.cmds.len() >= MAX_GPU_CMDS_PER_FRAME {
			self.overflowed = true;
			self.dropped_cmds = self.dropped_cmds.saturating_add(1);
			return Err(GpuCmdError::BudgetExceededCmds);
		}
		let next_pixels = match self.pixels_this_frame.checked_add(cost) {
			Some(total) if total <= MAX_GPU_PIXELS_PER_FRAME => total,
			_ => {
				self.overflowed = true;
				self.dropped_cmds = self.dropped_cmds.saturating_add(1);
				return Err(GpuCmdError::BudgetExceededPixels);
			}
		};
		self.pixels_this_frame = next_pixels;
		self.cmds.push(cmd);
		Ok(())
	}

	#[inline]
	pub fn is_overflowed(&self) -> bool {
		self.overflowed
	}

	#[inline]
	pub fn len(&self) -> usize {
		self.cmds.len()
	}

	#[inline]
	pub fn is_empty(&self) -> bool {
		self.cmds.is_empty()
	}

	#[inline]
	pub fn pixels_this_frame(&self) -> u64 {
		self.pixels_this_frame
	}

	#[inline]
	pub fn dropped_cmds(&self) -> u64 {
		self.dropped_cmds
	}

	#[inline]
	pub fn as_slice(&self) -> &[GpuCmd2d] {
		&self.cmds
	}

	/// Consumer-side defense-in-depth iterator: re-validates every queued command against `limits`.
	pub fn iter_validated<'a>(&'a self, limits: &'a GpuCmdLimits) -> impl Iterator<Item = &'a GpuCmd2d> {
		self.cmds.iter().filter(move |cmd| cmd.validate(limits).is_ok())
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	fn test_limits() -> GpuCmdLimits {
		GpuCmdLimits {
			fb_w: 1024,
			fb_h: 768,
			vram_len: 16 * 1024 * 1024,
			max_texture_size: 4096,
		}
	}

	#[test]
	fn pod_layout_and_roundtrip_have_fixed_size() {
		assert_eq!(std::mem::size_of::<GpuCmd2d>(), GPU_CMD_SIZE);
		let cmd = GpuCmd2d::upload_rect(64, 4096, 10, 20, 32, 32, 128, GpuPixelFmt::Bgra32);
		let bytes = cmd.to_le_bytes();
		assert_eq!(bytes.len(), GPU_CMD_SIZE);
		let decoded = GpuCmd2d::from_le_bytes(&bytes).expect("decode 48-byte command");
		assert_eq!(decoded, cmd);
		assert!(GpuCmd2d::from_le_bytes(&bytes[..GPU_CMD_SIZE - 1]).is_none());
	}

	#[test]
	fn rejects_bad_magic_version_opcode_and_reserved_fields() {
		let limits = test_limits();

		let mut bad_magic = GpuCmd2d::rect_fill(0, 0, 10, 10, 0xFF00_0000);
		bad_magic.magic = 0xDEAD_BEEF;
		assert_eq!(bad_magic.validate(&limits), Err(GpuCmdError::BadMagic(0xDEAD_BEEF)));

		let mut bad_ver = GpuCmd2d::rect_fill(0, 0, 10, 10, 0xFF00_0000);
		bad_ver.version = 99;
		assert_eq!(bad_ver.validate(&limits), Err(GpuCmdError::BadVersion(99)));

		let mut bad_op = GpuCmd2d::rect_fill(0, 0, 10, 10, 0xFF00_0000);
		bad_op.op = 0x7777;
		assert_eq!(bad_op.validate(&limits), Err(GpuCmdError::UnknownOp(0x7777)));

		let mut bad_flags = GpuCmd2d::rect_fill(0, 0, 10, 10, 0xFF00_0000);
		bad_flags.flags = 1;
		assert_eq!(bad_flags.validate(&limits), Err(GpuCmdError::NonZeroReserved));

		let mut bad_reserved = GpuCmd2d::rect_fill(0, 0, 10, 10, 0xFF00_0000);
		bad_reserved.reserved = 1;
		assert_eq!(bad_reserved.validate(&limits), Err(GpuCmdError::NonZeroReserved));
	}

	#[test]
	fn rejects_overflow_oob_and_malformed_uploads() {
		let limits = test_limits();

		// Coordinate overflow in x + w.
		assert_eq!(
			GpuCmd2d::rect_fill(u32::MAX - 2, 0, 10, 10, 0).validate(&limits),
			Err(GpuCmdError::Overflow)
		);
		// Out-of-bounds rect copy.
		assert_eq!(
			GpuCmd2d::rect_copy(1020, 0, 0, 0, 10, 10).validate(&limits),
			Err(GpuCmdError::OutOfBounds)
		);
		// Unknown pixel format.
		let bad_fmt = GpuCmd2d::new(GpuCmdOp::UploadRect, [0, 64, 0, 0, 4, 4, 16, 99]);
		assert_eq!(bad_fmt.validate(&limits), Err(GpuCmdError::InvalidFormat(99)));
		// Stride smaller than row width * bpp.
		assert_eq!(
			GpuCmd2d::upload_rect(0, 1024, 0, 0, 16, 4, 60, GpuPixelFmt::Bgra32).validate(&limits),
			Err(GpuCmdError::InvalidStride)
		);
		// src_len smaller than needed rows.
		assert_eq!(
			GpuCmd2d::upload_rect(0, 100, 0, 0, 16, 4, 64, GpuPixelFmt::Bgra32).validate(&limits),
			Err(GpuCmdError::OutOfBounds)
		);
		// src_off + src_len overflow.
		assert_eq!(
			GpuCmd2d::upload_rect(u32::MAX, 64, 0, 0, 4, 4, 16, GpuPixelFmt::Bgra32).validate(&limits),
			Err(GpuCmdError::OutOfBounds)
		);
		// src_off + src_len beyond vram_len.
		assert_eq!(
			GpuCmd2d::upload_rect(limits.vram_len as u32 - 32, 64, 0, 0, 4, 4, 16, GpuPixelFmt::Bgra32)
				.validate(&limits),
			Err(GpuCmdError::OutOfBounds)
		);
		// Zero-sized rect.
		assert_eq!(
			GpuCmd2d::rect_fill(0, 0, 0, 10, 0).validate(&limits),
			Err(GpuCmdError::InvalidDimensions)
		);
		// Oversized framebuffer exceeding max_texture_size.
		let too_big = GpuCmdLimits {
			fb_w: 8192,
			fb_h: 4096,
			vram_len: 16 * 1024 * 1024,
			max_texture_size: 4096,
		};
		assert_eq!(
			GpuCmd2d::rect_fill(0, 0, 10, 10, 0).validate(&too_big),
			Err(GpuCmdError::OutOfBounds)
		);
	}

	#[test]
	fn rejects_malformed_palette_alpha_and_cursor() {
		let limits = test_limits();

		assert_eq!(
			GpuCmd2d::set_palette(0, 257).validate(&limits),
			Err(GpuCmdError::PaletteTooLarge)
		);
		assert_eq!(
			GpuCmd2d::set_palette(limits.vram_len as u32 - 4, 2).validate(&limits),
			Err(GpuCmdError::OutOfBounds)
		);
		assert_eq!(GpuCmd2d::set_palette(0, 256).validate(&limits), Ok(0));

		let bad_alpha = GpuCmd2d::new(GpuCmdOp::AlphaBlit, [0, 0, 0, 0, 4, 4, 256, 0]);
		assert_eq!(bad_alpha.validate(&limits), Err(GpuCmdError::OutOfBounds));
		let bad_pp = GpuCmd2d::new(GpuCmdOp::AlphaBlit, [0, 0, 0, 0, 4, 4, 128, 2]);
		assert_eq!(bad_pp.validate(&limits), Err(GpuCmdError::OutOfBounds));

		assert_eq!(
			GpuCmd2d::set_cursor(0, 0, 0, 0, MAX_GPU_CURSOR_DIM + 1, 16, true, 0).validate(&limits),
			Err(GpuCmdError::InvalidCursor)
		);
		assert_eq!(
			GpuCmd2d::set_cursor(0, 0, 0, 0, 32, 32, true, limits.vram_len as u32 - 16).validate(&limits),
			Err(GpuCmdError::OutOfBounds)
		);
		assert_eq!(GpuCmd2d::set_cursor(0, 0, 0, 0, 0, 0, false, 0).validate(&limits), Ok(0));
		assert_eq!(GpuCmd2d::set_cursor(10, 20, 1, 1, 16, 16, true, 0).validate(&limits), Ok(256));
	}

	#[test]
	fn ring_enforces_command_count_budget_and_recovers_next_frame() {
		let limits = test_limits();
		let mut ring = GpuCmdRing::new();
		let cmd = GpuCmd2d::rect_fill(0, 0, 1, 1, 0xFF00_FF00);

		for _ in 0..MAX_GPU_CMDS_PER_FRAME {
			assert_eq!(ring.push(cmd, &limits), Ok(()));
		}
		assert_eq!(ring.len(), MAX_GPU_CMDS_PER_FRAME);
		assert!(!ring.is_overflowed());

		// Next push triggers TDR/DoS cap.
		assert_eq!(ring.push(cmd, &limits), Err(GpuCmdError::BudgetExceededCmds));
		assert!(ring.is_overflowed());
		// Subsequent commands fail fast until begin_frame().
		assert_eq!(ring.push(cmd, &limits), Err(GpuCmdError::BudgetExhausted));
		assert_eq!(ring.dropped_cmds(), 2);

		ring.begin_frame();
		assert!(!ring.is_overflowed());
		assert_eq!(ring.len(), 0);
		assert_eq!(ring.pixels_this_frame(), 0);
		assert_eq!(ring.push(cmd, &limits), Ok(()));
	}

	#[test]
	fn ring_enforces_pixel_budget_cap() {
		let limits = GpuCmdLimits {
			fb_w: 4096,
			fb_h: 4096,
			vram_len: 64 * 1024 * 1024,
			max_texture_size: 4096,
		};
		let mut ring = GpuCmdRing::new();
		// 2048 * 2048 = 4_194_304 pixels each; 4 fit exactly in 16_777_216.
		let quad = GpuCmd2d::rect_fill(0, 0, 2048, 2048, 0xFFFF_0000);
		for _ in 0..4 {
			assert_eq!(ring.push(quad, &limits), Ok(()));
		}
		assert_eq!(ring.pixels_this_frame(), MAX_GPU_PIXELS_PER_FRAME);
		assert_eq!(
			ring.push(GpuCmd2d::rect_fill(0, 0, 1, 1, 0), &limits),
			Err(GpuCmdError::BudgetExceededPixels)
		);
		assert!(ring.is_overflowed());
	}

	#[test]
	fn validate_stretch_blit_and_pat_blt() {
		let limits = GpuCmdLimits {
			fb_w: 1280,
			fb_h: 720,
			vram_len: 16 * 1024 * 1024,
			max_texture_size: 4096,
		};
		let ok_stretch = GpuCmd2d::stretch_blit(0, 0, 640, 480, 0, 0, 1280, 720);
		assert_eq!(ok_stretch.validate(&limits), Ok(1280 * 720));
		assert_eq!(GpuCmd2d::from_le_bytes(&ok_stretch.to_le_bytes()), Some(ok_stretch));
		assert!(GpuCmd2d::stretch_blit(0, 0, 0, 480, 0, 0, 1280, 720).validate(&limits).is_err());
		assert!(GpuCmd2d::stretch_blit(0, 0, 1281, 480, 0, 0, 1280, 720).validate(&limits).is_err());
		assert!(GpuCmd2d::stretch_blit(0, 0, 640, 480, 1000, 0, 300, 720).validate(&limits).is_err());
		assert!(GpuCmd2d::stretch_blit(u32::MAX, 0, 2, 1, 0, 0, 1, 1).validate(&limits).is_err());

		for rop4 in [0x0000_0000, 0x0000_ffff, 0x0000_f0f0] {
			let ok_pat = GpuCmd2d::pat_blt(10, 20, 100, 50, 0xFF11_2233, rop4);
			assert_eq!(ok_pat.validate(&limits), Ok(5000));
			assert_eq!(GpuCmd2d::from_le_bytes(&ok_pat.to_le_bytes()), Some(ok_pat));
		}
		assert_eq!(
			GpuCmd2d::pat_blt(10, 20, 100, 50, 0xFF11_2233, 0x0000_cccc).validate(&limits),
			Err(GpuCmdError::OutOfBounds)
		);
		assert!(GpuCmd2d::pat_blt(1200, 20, 100, 50, 0, 0x0000_f0f0).validate(&limits).is_err());
	}

	/// Pure-Rust reference rasterizer for `GpuCmd2d::RectCopy` on a linear 32bpp BGRA framebuffer.
	/// Handles overlapping source and destination rectangles with exact memmove semantics.
	fn ref_rasterize_rect_copy(fb: &mut [u32], fb_w: u32, cmd: &GpuCmd2d) {
		assert_eq!(cmd.op, GpuCmdOp::RectCopy as u16);
		let [src_x, src_y, dst_x, dst_y, w, h, _, _] = cmd.args;
		let stride = fb_w as usize;
		let w = w as usize;
		let h = h as usize;
		let reverse_y = dst_y > src_y;
		for step in 0..h {
			let row = if reverse_y { h - 1 - step } else { step };
			let src_start = (src_y as usize + row) * stride + src_x as usize;
			let dst_start = (dst_y as usize + row) * stride + dst_x as usize;
			fb.copy_within(src_start..src_start + w, dst_start);
		}
	}

	/// Snapshot-based ground truth rectangle copy (copies from an immutable clone of the source
	/// framebuffer so overlap order cannot affect the result).
	fn ground_truth_rect_copy(fb: &mut [u32], fb_w: u32, src_x: u32, src_y: u32, dst_x: u32, dst_y: u32, w: u32, h: u32) {
		let snapshot = fb.to_vec();
		let stride = fb_w as usize;
		for row in 0..h as usize {
			let s = (src_y as usize + row) * stride + src_x as usize;
			let d = (dst_y as usize + row) * stride + dst_x as usize;
			fb[d..d + w as usize].copy_from_slice(&snapshot[s..s + w as usize]);
		}
	}

	#[test]
	fn rect_copy_reference_rasterizer_parity() {
		let fb_w: u32 = 64;
		let fb_h: u32 = 48;
		let limits = GpuCmdLimits {
			fb_w,
			fb_h,
			vram_len: (fb_w * fb_h * 4) as usize,
			max_texture_size: 4096,
		};

		// Deterministic unique pixel per (x, y) so any off-by-one or overlap corruption is caught.
		let make_fb = || -> Vec<u32> {
			let mut fb = vec![0u32; (fb_w * fb_h) as usize];
			for y in 0..fb_h {
				for x in 0..fb_w {
					fb[(y * fb_w + x) as usize] = 0xFF00_0000 | ((y & 0xFF) << 16) | ((x & 0xFF) << 8) | ((x ^ y) & 0xFF);
				}
			}
			fb
		};

		let cases: &[(u32, u32, u32, u32, u32, u32)] = &[
			// Disjoint copy
			(2, 3, 30, 20, 16, 12),
			// Overlapping shift down
			(8, 8, 8, 12, 20, 16),
			// Overlapping shift up
			(8, 12, 8, 8, 20, 16),
			// Overlapping shift right (same row)
			(10, 10, 15, 10, 18, 10),
			// Overlapping shift left (same row)
			(15, 10, 10, 10, 18, 10),
			// Overlapping diagonal down-right
			(4, 4, 9, 9, 24, 18),
			// Overlapping diagonal up-left
			(9, 9, 4, 4, 24, 18),
			// Overlapping diagonal down-left
			(12, 4, 6, 10, 20, 14),
			// Overlapping diagonal up-right
			(6, 10, 12, 4, 20, 14),
			// Same-origin no-op
			(5, 5, 5, 5, 16, 16),
			// Full-edge bottom-right corner copy
			(0, 0, fb_w - 16, fb_h - 12, 16, 12),
			// 1x1 copy
			(63, 47, 0, 0, 1, 1),
		];

		let mut ring = GpuCmdRing::new();
		for &(sx, sy, dx, dy, w, h) in cases {
			let mut fb_cmd = make_fb();
			let mut fb_truth = make_fb();

			ring.begin_frame();
			let cmd = GpuCmd2d::rect_copy(sx, sy, dx, dy, w, h);
			let wire = cmd.to_le_bytes();
			let decoded = GpuCmd2d::from_le_bytes(&wire).expect("decode rect_copy");
			assert_eq!(ring.push(decoded, &limits), Ok(()));

			for validated in ring.iter_validated(&limits) {
				ref_rasterize_rect_copy(&mut fb_cmd, fb_w, validated);
			}
			ground_truth_rect_copy(&mut fb_truth, fb_w, sx, sy, dx, dy, w, h);

			assert_eq!(
				fb_cmd, fb_truth,
				"rect_copy parity mismatch for ({sx},{sy})->({dx},{dy}) {w}x{h}"
			);
		}
	}
}
