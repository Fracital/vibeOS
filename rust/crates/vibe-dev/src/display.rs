//! The VM display for a browser worker, tile by tile. No full RGBA frame exists: present()
//! finds the 64x64 tiles whose source changed and lists them in a fixed header in linear
//! memory; the browser then calls convert_tile() for each listed tile, which converts that
//! tile from guest VRAM into one small scratch buffer, and puts it straight on the VM
//! window's canvas. capture() assembles a whole frame for screenshots only.
//!
//! Layout. [`Display::header_addr`] is the address of a [`TileHeader`] that never moves for
//! the life of the [`Display`]. On wasm32 it is a byte offset into the module's memory:
//!
//! | offset | field      | meaning                                                         |
//! |--------|------------|-----------------------------------------------------------------|
//! | 0      | magic      | `VTL1` (0x314C5456)                                              |
//! | 4      | seq        | odd while [`Display::present`] writes, even once complete        |
//! | 8      | consumed   | written by the reader: the even `seq` it finished drawing        |
//! | 12     | width      | frame width in pixels                                            |
//! | 16     | height     | frame height in pixels                                           |
//! | 20     | tile       | tile edge in pixels (64)                                         |
//! | 24     | scratch    | address of the tile scratch buffer (tile * tile u32 pixels)      |
//! | 28     | tile_count | entries in `tiles` (0 on an idle frame)                          |
//! | 32     | atlas      | address of the batch atlas: [`BATCH`] slots of tile * tile u32   |
//! | 36     | tiles      | [`MAX_TILES`] x u32, each `(ty << 16) \| tx`                       |
//!
//! A tile covers x = tx * 64 .. min(x + 64, width), y likewise, so edge tiles are smaller.
//! convert_tile(tx, ty) writes that tile's w * h pixels at `scratch`, w pixels per row, one
//! u32 each holding R, G, B, A in memory order (the byte order ImageData wants), and returns
//! (w, h): `new ImageData(new Uint8ClampedArray(memory.buffer, scratch, w * h * 4), w, h)`
//! then `putImageData(img, tx * 64, ty * 64)`. `scratch` never moves; re-create typed-array
//! views when `memory.buffer` changes after the module's memory grows.
//!
//! convert_batch(first, count) converts up to [`BATCH`] listed tiles at once, in parallel on
//! rayon's pool (Web Workers on a threaded wasm build, see src/pool.rs): listed tile
//! `first + i` lands in atlas slot i, at `atlas + i * tile * tile * 4`, w pixels per row.
//!
//! Tiles accumulate until the reader acknowledges them: while `consumed != seq` a present()
//! keeps listing the tiles of earlier frames too, so a reader that skips a frame still
//! repaints everything that changed. The reader reads `seq`, skips the frame if it is odd,
//! converts and draws the listed tiles, checks `seq` is unchanged, then stores it to
//! `consumed`.
//!
//! Change detection keeps one 64-bit hash per tile instead of a previous frame. With Bochs
//! SVGA active only the tile rows inside the scanline band the guest wrote since the last
//! present are hashed, straight from VRAM, so an idle frame costs nothing and no pixel is
//! converted until the browser asks for a tile. VGA modes (720x480 at most) hash each tile
//! of the converted frame through the same scratch buffer.

use std::sync::atomic::{AtomicU32, Ordering};

use rayon::prelude::*;

use crate::machine::Machine;

/// Tile edge in pixels, as in DirtyTileTracker (src/dos/hypervisorWasm.ts).
pub const TILE: u32 = 64;
/// Tiles one header lists (4096 x 4096 pixels); more stay pending for the next frame.
pub const MAX_TILES: usize = 4096;
pub const MAGIC: u32 = u32::from_le_bytes(*b"VTL1");

/// Byte offsets of the header fields, for the TypeScript reader.
pub const OFF_MAGIC: usize = 0;
pub const OFF_SEQ: usize = 4;
pub const OFF_CONSUMED: usize = 8;
pub const OFF_WIDTH: usize = 12;
pub const OFF_HEIGHT: usize = 16;
pub const OFF_TILE: usize = 20;
pub const OFF_SCRATCH: usize = 24;
pub const OFF_TILE_COUNT: usize = 28;
pub const OFF_ATLAS: usize = 32;
pub const OFF_TILES: usize = 36;
/// Tiles one convert_batch call converts (1 MiB of atlas).
pub const BATCH: usize = 64;

const SCRATCH_PX: usize = (TILE * TILE) as usize;
/// Minimum tile count before waking rayon's thread pool (avoids pool overhead on small updates
/// and keeps 1024x768 frames of 192 tiles single-threaded).
const RAYON_TILE_THRESHOLD: usize = 256;

#[inline]
fn copy_frame_rect(frame: &[u32], frame_w: u32, x: u32, y: u32, w: u32, h: u32, dst: &mut [u32]) {
	let fw = frame_w as usize;
	let rw = w as usize;
	let rh = h as usize;
	let sx = x as usize;
	let sy = y as usize;
	for row in 0..rh {
		let src_start = (sy + row).saturating_mul(fw).saturating_add(sx);
		let dst_start = row * rw;
		let dst_row = &mut dst[dst_start..dst_start + rw];
		if let Some(src_row) = frame.get(src_start..src_start + rw) {
			dst_row.copy_from_slice(src_row);
		} else {
			dst_row.fill(0xFF00_0000);
		}
	}
}

#[inline]
fn hash_pixels(px: &[u32]) -> u64 {
	const MUL: u64 = 0x9E37_79B9_7F4A_7C15;
	let mut h = 0xCBF2_9CE4_8422_2325u64;
	let mut blocks = px.chunks_exact(4);
	for b in &mut blocks {
		let w0 = (b[0] as u64) | ((b[1] as u64) << 32);
		let w1 = (b[2] as u64) | ((b[3] as u64) << 32);
		h = (h ^ w0).wrapping_mul(MUL).rotate_left(29);
		h = (h ^ w1).wrapping_mul(MUL).rotate_left(29);
	}
	for &p in blocks.remainder() {
		h = (h ^ p as u64).wrapping_mul(MUL).rotate_left(29);
	}
	h
}

#[repr(C)]
pub struct TileHeader {
	pub magic: u32,
	pub seq: AtomicU32,
	pub consumed: AtomicU32,
	pub width: u32,
	pub height: u32,
	pub tile: u32,
	/// Address of the scratch buffer (wasm32 linear memory offset; the low 32 bits elsewhere).
	pub scratch: u32,
	pub tile_count: u32,
	/// Address of the batch atlas, BATCH slots of TILE * TILE pixels.
	pub atlas: u32,
	pub tiles: [u32; MAX_TILES],
}

/// What decides where pixels come from, besides their bytes: a change repaints every tile.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Layout {
	None,
	Vga(u32, u32, u8),
	Svga([u32; 6]),
	S3(u32, u32),
}

pub struct Display {
	header: Box<TileHeader>,
	scratch: Box<[u32; SCRATCH_PX]>,
	atlas: Vec<u32>,
	layout: Layout,
	tiles_x: u32,
	tiles_y: u32,
	/// Per tile: the hash of its source at the last present.
	hashes: Vec<u64>,
	/// Per tile: true once `hashes[i]` holds a valid hash (false after reset until hashed/converted).
	hash_valid: Vec<bool>,
	/// Per tile: changed and not yet acknowledged by the reader.
	pending: Vec<bool>,
	/// Number of `true` entries in `pending` for O(1) idle publish() and early exit.
	pending_count: usize,
	/// Cached S3 Trio64 RGBA frame rendered via `hw.s3.render_with_crtc` for tile hashing/copies.
	s3_frame: Vec<u32>,
	/// Cached RGBA pixels of changed VGA tiles rendered during present() so convert_tile() and
	/// convert_batch() copy them instead of rendering and hashing each tile a second time.
	vga_tile_cache: Vec<u32>,
	vga_tile_cached: Vec<bool>,
	/// Reused scratch buffers to avoid per-frame allocations in present() and convert_batch().
	scratch_coords: Vec<(u32, u32)>,
	scratch_rects: Vec<(u32, u32, u32, u32)>,
	scratch_tiles: Vec<usize>,
	scratch_hashes: Vec<(usize, u64)>,
	/// The 8 bpp SVGA palette the hashes were taken under (pixels change without VRAM writes).
	palette: Box<[u32; 256]>,
	/// The VGA DAC and Attribute Controller palette last presented (for full-frame invalidation).
	vga_dac: Box<[u8; 768]>,
	vga_attr_palette: [u8; 16],
	valid: bool,
}

impl Default for Display {
	fn default() -> Display {
		Display::new()
	}
}

impl Display {
	pub fn new() -> Display {
		let mut d = Display {
			header: Box::new(TileHeader {
				magic: MAGIC,
				seq: AtomicU32::new(0),
				consumed: AtomicU32::new(0),
				width: 0,
				height: 0,
				tile: TILE,
				scratch: 0,
				tile_count: 0,
				atlas: 0,
				tiles: [0; MAX_TILES],
			}),
			scratch: Box::new([0; SCRATCH_PX]),
			atlas: vec![0; BATCH * SCRATCH_PX],
			layout: Layout::None,
			tiles_x: 0,
			tiles_y: 0,
			hashes: Vec::new(),
			hash_valid: Vec::new(),
			pending: Vec::new(),
			pending_count: 0,
			s3_frame: Vec::new(),
			vga_tile_cache: Vec::new(),
			vga_tile_cached: Vec::new(),
			scratch_coords: Vec::new(),
			scratch_rects: Vec::new(),
			scratch_tiles: Vec::new(),
			scratch_hashes: Vec::new(),
			palette: Box::new([0; 256]),
			vga_dac: Box::new([0; 768]),
			vga_attr_palette: [0; 16],
			valid: false,
		};
		d.header.scratch = d.scratch.as_ptr() as usize as u32;
		d.header.atlas = d.atlas.as_ptr() as usize as u32;
		d
	}

	/// Address of the [`TileHeader`]; stable for the life of this Display.
	pub fn header_addr(&self) -> usize {
		&*self.header as *const TileHeader as usize
	}

	pub fn header(&self) -> &TileHeader {
		&self.header
	}

	/// The tiles published by the last present(), as (tx, ty).
	pub fn tiles(&self) -> Vec<(u32, u32)> {
		self.header.tiles[..self.header.tile_count as usize].iter().map(|t| (t & 0xFFFF, t >> 16)).collect()
	}

	/// The next present() lists every tile (after a canvas resize or context loss).
	pub fn invalidate(&mut self) {
		self.valid = false;
	}

	/// Finds the tiles that changed since the reader last acknowledged a frame and lists
	/// them in the header. Converts no pixels for SVGA. Returns the tile count.
	pub fn present(&mut self, m: &mut Machine) -> usize {
		let seq = self.header.seq.load(Ordering::Relaxed);
		let acked = self.header.consumed.load(Ordering::Acquire) == seq;
		self.header.seq.store(seq.wrapping_add(1), Ordering::Release);
		if acked {
			for &t in &self.header.tiles[..self.header.tile_count as usize] {
				let i = ((t >> 16) * self.tiles_x + (t & 0xFFFF)) as usize;
				if let Some(p) = self.pending.get_mut(i) {
					if *p {
						*p = false;
						self.pending_count -= 1;
					}
				}
				if let Some(c) = self.vga_tile_cached.get_mut(i) {
					*c = false;
				}
			}
		}

		let now_ms = m.elapsed().as_secs_f64() * 1000.0;
		let hw = &mut m.board.hw;
		let is_s3 = hw.vga.is_s3_mmio_enabled();
		let is_svga = !is_s3 && hw.svga.is_active_for_render();
		let mut vga_palette_changed = false;
		if !is_s3 && !is_svga {
			let dac_changed = hw.vga.dac.as_slice() != &self.vga_dac[..];
			let attr_changed = hw.vga.committed_attr_palette() != &self.vga_attr_palette;
			vga_palette_changed = dac_changed || attr_changed;
			let force = !self.valid
				|| self.layout != Layout::Vga(hw.vga.width, hw.vga.height, hw.vga.mode)
				|| hw.vga.full_dirty
				|| vga_palette_changed;
			if dac_changed {
				hw.vga.mark_dac32_dirty();
			}
			let vga_prepared = if force {
				hw.vga.prepare(&hw.ram, now_ms);
				true
			} else {
				hw.vga.prepare_if_dirty(&hw.ram, now_ms)
			};
			if !vga_prepared {
				// Idle VGA frame: skip all tile rendering and hashing.
				if acked {
					self.publish();
				}
				self.header.seq.store(seq.wrapping_add(2), Ordering::Release);
				return self.header.tile_count as usize;
			}
		}
		let (layout, w, h) = if is_s3 {
			let (sw, sh) = hw.s3.render_with_crtc(
				&hw.svga.vram,
				&hw.vga.dac,
				&hw.vga.crtc_regs,
				&hw.vga.s3_crtc,
				&mut self.s3_frame,
			);
			(Layout::S3(sw, sh), sw, sh)
		} else if is_svga {
			hw.svga.tick_mode_switch_hold();
			// as Machine::render: an 8 bpp DISPI mode takes its palette from the VGA DAC
			if hw.vga.dac_dirty && hw.svga.active_bpp() == 8 {
				hw.svga.load_vga_dac(&hw.vga.dac);
				hw.vga.dac_dirty = false;
			}
			let (sw, sh) = hw.svga.active_size();
			(Layout::Svga(hw.svga.layout_key()), sw, sh)
		} else {
			(Layout::Vga(hw.vga.width, hw.vga.height, hw.vga.mode), hw.vga.width, hw.vga.height)
		};
		let svga_palette_changed = matches!(layout, Layout::Svga(k) if k[2] <= 8) && hw.svga.palette32() != &*self.palette;
		let vga_full_dirty = matches!(layout, Layout::Vga(..)) && hw.vga.take_full_dirty();
		let invalidated = !self.valid || layout != self.layout || svga_palette_changed || vga_palette_changed || vga_full_dirty;
		if invalidated {
			self.reset_tiles(layout, w, h);
			match layout {
				Layout::Svga(_) => {
					self.palette.copy_from_slice(hw.svga.palette32());
					// seed every hash, so a later write that restores old bytes reads as unchanged
					let tiles_x = self.tiles_x;
					let tiles_y = self.tiles_y;
					let total_tiles = (tiles_x as usize).saturating_mul(tiles_y as usize);
					let svga = &hw.svga;
					if total_tiles >= RAYON_TILE_THRESHOLD {
						self.scratch_coords.clear();
						self.scratch_coords.reserve(total_tiles.saturating_sub(self.scratch_coords.capacity()));
						for ty in 0..tiles_y {
							for tx in 0..tiles_x {
								self.scratch_coords.push((tx, ty));
							}
						}
						self.scratch_coords
							.par_iter()
							.map(|&(tx, ty)| {
								let x = tx * TILE;
								let y = ty * TILE;
								let tw = TILE.min(w - x);
								let th = TILE.min(h - y);
								((ty * tiles_x + tx) as usize, svga.rect_hash(x, y, tw, th))
							})
							.collect_into_vec(&mut self.scratch_hashes);
						for &(i, hash) in &self.scratch_hashes {
							self.hashes[i] = hash;
							self.hash_valid[i] = true;
						}
					} else {
						for ty in 0..tiles_y {
							let y = ty * TILE;
							let th = TILE.min(h - y);
							let row_base = (ty * tiles_x) as usize;
							for tx in 0..tiles_x {
								let x = tx * TILE;
								let tw = TILE.min(w - x);
								let i = row_base + tx as usize;
								self.hashes[i] = svga.rect_hash(x, y, tw, th);
								self.hash_valid[i] = true;
							}
						}
					}
					hw.svga.take_display_dirty_rows();
				}
				Layout::Vga(..) => {
					let n = hw.vga.dac.len().min(self.vga_dac.len());
					self.vga_dac[..n].copy_from_slice(&hw.vga.dac[..n]);
					self.vga_attr_palette = *hw.vga.committed_attr_palette();
					// Skip rendering all VGA tiles here; pending is already all true.
					// convert_tile()/convert_batch() render each tile once and record its hash.
				}
				Layout::S3(..) => {
					let tiles_x = self.tiles_x;
					let tiles_y = self.tiles_y;
					let mut px_buf = [0u32; SCRATCH_PX];
					for ty in 0..tiles_y {
						let y = ty * TILE;
						let th = TILE.min(h - y);
						let row_base = (ty * tiles_x) as usize;
						for tx in 0..tiles_x {
							let x = tx * TILE;
							let tw = TILE.min(w - x);
							let i = row_base + tx as usize;
							let px = &mut px_buf[..(tw * th) as usize];
							copy_frame_rect(&self.s3_frame, w, x, y, tw, th, px);
							self.hashes[i] = hash_pixels(px);
							self.hash_valid[i] = true;
						}
					}
				}
				Layout::None => {}
			}
		}

		match layout {
			Layout::Svga(_) => {
				if let Some(dirty_rows) = hw.svga.take_display_dirty_rows() {
					let tiles_x = self.tiles_x;
					let tiles_y = self.tiles_y;
					let svga = &hw.svga;
					let dirty_ty_count = (0..tiles_y)
						.filter(|&ty| {
							let idx = ty as usize;
							idx < dirty_rows.len() && dirty_rows[idx] != 0
						})
						.count();
					let band_tiles = dirty_ty_count.saturating_mul(tiles_x as usize);
					if band_tiles >= RAYON_TILE_THRESHOLD {
						self.scratch_coords.clear();
						self.scratch_coords.reserve(band_tiles.saturating_sub(self.scratch_coords.capacity()));
						for ty in 0..tiles_y {
							let idx = ty as usize;
							if idx < dirty_rows.len() && dirty_rows[idx] != 0 {
								for tx in 0..tiles_x {
									self.scratch_coords.push((tx, ty));
								}
							}
						}
						self.scratch_coords
							.par_iter()
							.map(|&(tx, ty)| {
								let x = tx * TILE;
								let y = ty * TILE;
								let tw = TILE.min(w - x);
								let th = TILE.min(h - y);
								((ty * tiles_x + tx) as usize, svga.rect_hash(x, y, tw, th))
							})
							.collect_into_vec(&mut self.scratch_hashes);
						for k in 0..self.scratch_hashes.len() {
							let (i, hash) = self.scratch_hashes[k];
							self.note_idx(i, hash);
						}
					} else if band_tiles > 0 {
						for ty in 0..tiles_y {
							let idx = ty as usize;
							if idx >= dirty_rows.len() || dirty_rows[idx] == 0 {
								continue;
							}
							let y = ty * TILE;
							let th = TILE.min(h - y);
							let row_base = (ty * tiles_x) as usize;
							for tx in 0..tiles_x {
								let x = tx * TILE;
								let tw = TILE.min(w - x);
								let i = row_base + tx as usize;
								self.note_idx(i, svga.rect_hash(x, y, tw, th));
							}
						}
					}
				}
			}
			Layout::Vga(..) if !invalidated => {
				let (vga, ram) = (&hw.vga, &hw.ram[..]);
				let tiles_x = self.tiles_x;
				let tile_count = (self.tiles_y * tiles_x) as usize;
				if tile_count >= RAYON_TILE_THRESHOLD {
					(0..tile_count)
						.into_par_iter()
						.map_init(
							|| [0u32; SCRATCH_PX],
							|px, i| {
								let (tx, ty) = (i as u32 % tiles_x, i as u32 / tiles_x);
								let x = tx * TILE;
								let y = ty * TILE;
								let tw = TILE.min(w - x);
								let th = TILE.min(h - y);
								let px = &mut px[..(tw * th) as usize];
								vga.render_rect(ram, x, y, tw, th, px);
								(i, hash_pixels(px))
							},
						)
						.collect_into_vec(&mut self.scratch_hashes);
					for k in 0..self.scratch_hashes.len() {
						let (i, hash) = self.scratch_hashes[k];
						self.note_idx(i, hash);
					}
				} else {
					let need = tile_count.saturating_mul(SCRATCH_PX);
					let mut px_buf = [0u32; SCRATCH_PX];
					for i in 0..tile_count {
						let (tx, ty) = (i as u32 % tiles_x, i as u32 / tiles_x);
						let x = tx * TILE;
						let y = ty * TILE;
						let tw = TILE.min(w - x);
						let th = TILE.min(h - y);
						let px_len = (tw * th) as usize;
						let px = &mut px_buf[..px_len];
						vga.render_rect(ram, x, y, tw, th, px);
						let hash = hash_pixels(px);
						let changed = !self.hash_valid[i] || self.hashes[i] != hash;
						self.note_idx(i, hash);
						if self.pending[i] && (changed || !self.vga_tile_cached[i]) {
							if self.vga_tile_cache.len() < need {
								self.vga_tile_cache.resize(need, 0);
							}
							let dst = &mut self.vga_tile_cache[i * SCRATCH_PX..i * SCRATCH_PX + px_len];
							dst.copy_from_slice(px);
							self.vga_tile_cached[i] = true;
						}
					}
				}
			}
			Layout::S3(..) if !invalidated => {
				let tiles_x = self.tiles_x;
				let tiles_y = self.tiles_y;
				let mut px_buf = [0u32; SCRATCH_PX];
				for ty in 0..tiles_y {
					let y = ty * TILE;
					let th = TILE.min(h - y);
					let row_base = (ty * tiles_x) as usize;
					for tx in 0..tiles_x {
						let x = tx * TILE;
						let tw = TILE.min(w - x);
						let i = row_base + tx as usize;
						let px = &mut px_buf[..(tw * th) as usize];
						copy_frame_rect(&self.s3_frame, w, x, y, tw, th, px);
						self.note_idx(i, hash_pixels(px));
					}
				}
			}
			Layout::S3(..) | Layout::Vga(..) | Layout::None => {}
		}

		self.header.width = w;
		self.header.height = h;
		self.publish();
		self.header.seq.store(seq.wrapping_add(2), Ordering::Release);
		self.header.tile_count as usize
	}

	/// Converts tile (tx, ty) of the frame present() last described into the scratch buffer
	/// (see the module comment) and returns its (w, h); (0, 0) for a tile outside the frame.
	pub fn convert_tile(&mut self, m: &Machine, tx: u32, ty: u32) -> (u32, u32) {
		if tx >= self.tiles_x || ty >= self.tiles_y {
			return (0, 0);
		}
		let (x, y, w, h) = self.tile_rect(tx, ty);
		let px = &mut self.scratch[..(w * h) as usize];
		let hw = &m.board.hw;
		match self.layout {
			Layout::Svga(_) => hw.svga.convert_rect(x, y, w, h, px),
			Layout::Vga(..) => {
				let i = (ty * self.tiles_x + tx) as usize;
				if self.vga_tile_cached.get(i).copied().unwrap_or(false) {
					let base = i * SCRATCH_PX;
					px.copy_from_slice(&self.vga_tile_cache[base..base + px.len()]);
				} else {
					hw.vga.render_rect(&hw.ram, x, y, w, h, px);
					if i < self.hashes.len() {
						self.hashes[i] = hash_pixels(px);
						self.hash_valid[i] = true;
					}
				}
			}
			Layout::S3(fw, _) => copy_frame_rect(&self.s3_frame, fw, x, y, w, h, px),
			Layout::None => return (0, 0),
		}
		(w, h)
	}

	/// Converts listed tiles [first, first + count) (count capped at BATCH) in parallel into
	/// the atlas, listed tile first + i into slot i, and returns how many it converted.
	pub fn convert_batch(&mut self, m: &Machine, first: usize, count: usize) -> usize {
		let listed = self.header.tile_count as usize;
		let first = first.min(listed);
		let n = count.min(BATCH).min(listed - first);
		if n == 0 {
			return 0;
		}
		let w_frame = self.frame_w();
		let h_frame = self.frame_h();
		let (svga, vga, ram) = (&m.board.hw.svga, &m.board.hw.vga, &m.board.hw.ram[..]);
		let layout = self.layout;
		let is_vga = matches!(layout, Layout::Vga(..));
		let atlas_slice = &mut self.atlas[..n * SCRATCH_PX];
		if n >= RAYON_TILE_THRESHOLD {
			self.scratch_rects.clear();
			if is_vga {
				self.scratch_tiles.clear();
			}
			for &t in &self.header.tiles[first..first + n] {
				let tx = t & 0xFFFF;
				let ty = t >> 16;
				let x = tx.saturating_mul(TILE);
				let y = ty.saturating_mul(TILE);
				let tw = TILE.min(w_frame.saturating_sub(x));
				let th = TILE.min(h_frame.saturating_sub(y));
				self.scratch_rects.push((x, y, tw, th));
				if is_vga {
					self.scratch_tiles.push((ty.saturating_mul(self.tiles_x).saturating_add(tx)) as usize);
				}
			}
			let rects = &self.scratch_rects[..];
			if is_vga {
				let tile_indices = &self.scratch_tiles[..];
				atlas_slice
					.par_chunks_mut(SCRATCH_PX)
					.zip(rects.par_iter())
					.zip(tile_indices.par_iter())
					.map(|((slot, &(x, y, w, h)), &ti)| {
						let px = &mut slot[..(w * h) as usize];
						vga.render_rect(ram, x, y, w, h, px);
						(ti, hash_pixels(px))
					})
					.collect_into_vec(&mut self.scratch_hashes);
			} else {
				let s3_frame = &self.s3_frame[..];
				atlas_slice.par_chunks_mut(SCRATCH_PX).zip(rects.par_iter()).for_each(|(slot, &(x, y, w, h))| {
					let px = &mut slot[..(w * h) as usize];
					match layout {
						Layout::Svga(_) => svga.convert_rect(x, y, w, h, px),
						Layout::S3(fw, _) => copy_frame_rect(s3_frame, fw, x, y, w, h, px),
						Layout::Vga(..) | Layout::None => {}
					}
				});
			}
		} else {
			if is_vga {
				self.scratch_hashes.clear();
			}
			let tiles_x = self.tiles_x;
			for (i, &t) in self.header.tiles[first..first + n].iter().enumerate() {
				let tx = t & 0xFFFF;
				let ty = t >> 16;
				let x = tx.saturating_mul(TILE);
				let y = ty.saturating_mul(TILE);
				let w = TILE.min(w_frame.saturating_sub(x));
				let h = TILE.min(h_frame.saturating_sub(y));
				let slot = &mut atlas_slice[i * SCRATCH_PX..i * SCRATCH_PX + (w * h) as usize];
				match layout {
					Layout::Svga(_) => svga.convert_rect(x, y, w, h, slot),
					Layout::Vga(..) => {
						let ti = (ty.saturating_mul(tiles_x).saturating_add(tx)) as usize;
						if self.vga_tile_cached.get(ti).copied().unwrap_or(false) {
							let base = ti * SCRATCH_PX;
							slot.copy_from_slice(&self.vga_tile_cache[base..base + slot.len()]);
						} else {
							vga.render_rect(ram, x, y, w, h, slot);
							self.scratch_hashes.push((ti, hash_pixels(slot)));
						}
					}
					Layout::S3(fw, _) => copy_frame_rect(&self.s3_frame, fw, x, y, w, h, slot),
					Layout::None => {}
				}
			}
		}
		if is_vga {
			for &(ti, hash) in &self.scratch_hashes {
				if ti < self.hashes.len() {
					self.hashes[ti] = hash;
					self.hash_valid[ti] = true;
				}
			}
		}
		n
	}

	/// The atlas convert_batch() fills.
	pub fn atlas(&self) -> &[u32] {
		&self.atlas
	}

	/// The tile pixels convert_tile() last wrote, w * h of them.
	pub fn scratch(&self) -> &[u32] {
		&self.scratch[..]
	}

	/// The whole screen as one RGBA frame, for screenshots and captures only.
	pub fn capture(m: &mut Machine, out: &mut Vec<u32>) -> (u32, u32) {
		m.render(out)
	}

	fn tile_rect(&self, tx: u32, ty: u32) -> (u32, u32, u32, u32) {
		let (x, y) = (tx.saturating_mul(TILE), ty.saturating_mul(TILE));
		(x, y, TILE.min(self.frame_w().saturating_sub(x)), TILE.min(self.frame_h().saturating_sub(y)))
	}

	fn frame_w(&self) -> u32 {
		match self.layout {
			Layout::Svga(k) => k[0],
			Layout::Vga(w, _, _) => w,
			Layout::S3(w, _) => w,
			Layout::None => 0,
		}
	}

	fn frame_h(&self) -> u32 {
		match self.layout {
			Layout::Svga(k) => k[1],
			Layout::Vga(_, h, _) => h,
			Layout::S3(_, h) => h,
			Layout::None => 0,
		}
	}

	fn reset_tiles(&mut self, layout: Layout, w: u32, h: u32) {
		self.layout = layout;
		self.tiles_x = w.div_ceil(TILE);
		self.tiles_y = h.div_ceil(TILE);
		let n = (self.tiles_x as usize)
			.checked_mul(self.tiles_y as usize)
			.unwrap_or(0)
			.min(MAX_TILES);
		if n == 0 && (self.tiles_x > 0 && self.tiles_y > 0) {
			self.tiles_x = 0;
			self.tiles_y = 0;
		}
		self.hashes.clear();
		self.hashes.resize(n, 0);
		self.hash_valid.clear();
		self.hash_valid.resize(n, false);
		self.pending.clear();
		self.pending.resize(n, true);
		self.pending_count = n;
		self.vga_tile_cached.clear();
		self.vga_tile_cached.resize(n, false);
		self.valid = true;
	}

	fn note_idx(&mut self, i: usize, hash: u64) {
		if !self.hash_valid[i] || self.hashes[i] != hash {
			self.hashes[i] = hash;
			self.hash_valid[i] = true;
			if !self.pending[i] {
				self.pending[i] = true;
				self.pending_count += 1;
			}
		}
	}

	fn publish(&mut self) {
		if self.pending_count == 0 || self.tiles_x == 0 {
			self.header.tile_count = 0;
			return;
		}
		let target = self.pending_count.min(MAX_TILES);
		let tiles_x = self.tiles_x as usize;
		let mut n = 0;
		'outer: for (ty, row) in self.pending.chunks(tiles_x).enumerate() {
			let ty_bits = (ty as u32) << 16;
			for (tx, &p) in row.iter().enumerate() {
				if p {
					self.header.tiles[n] = ty_bits | tx as u32;
					n += 1;
					if n == target {
						break 'outer;
					}
				}
			}
		}
		self.header.tile_count = n as u32;
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn header_offsets_match_the_documented_layout() {
		assert_eq!(std::mem::offset_of!(TileHeader, magic), OFF_MAGIC);
		assert_eq!(std::mem::offset_of!(TileHeader, seq), OFF_SEQ);
		assert_eq!(std::mem::offset_of!(TileHeader, consumed), OFF_CONSUMED);
		assert_eq!(std::mem::offset_of!(TileHeader, width), OFF_WIDTH);
		assert_eq!(std::mem::offset_of!(TileHeader, height), OFF_HEIGHT);
		assert_eq!(std::mem::offset_of!(TileHeader, tile), OFF_TILE);
		assert_eq!(std::mem::offset_of!(TileHeader, scratch), OFF_SCRATCH);
		assert_eq!(std::mem::offset_of!(TileHeader, tile_count), OFF_TILE_COUNT);
		assert_eq!(std::mem::offset_of!(TileHeader, atlas), OFF_ATLAS);
		assert_eq!(std::mem::offset_of!(TileHeader, tiles), OFF_TILES);
	}

	#[test]
	fn vga_scroll_palette_and_resolution_changes_invalidate_all_tiles() {
		let mut mbr = vec![0u8; 512];
		mbr[510] = 0x55;
		mbr[511] = 0xAA;
		let disk = crate::disk::Disk::new(Box::new(crate::disk::MemSource(mbr)), 0x80, false);
		let mut m = Machine::boot_cold(
			crate::machine::ColdBootConfig::default()
				.with_ram_size(4 << 20)
				.with_disk(0x80, disk),
		)
		.expect("cold boot test machine");
		let mut d = Display::new();
		let ack = |d: &Display| {
			let seq = d.header().seq.load(Ordering::Acquire);
			d.header().consumed.store(seq, Ordering::Release);
		};

		// 640x480 planar mode 12h: 10 x 8 = 80 tiles
		{
			let hw = &mut m.board.hw;
			hw.vga.set_mode(&mut hw.ram, 0x12);
		}
		assert_eq!(d.present(&mut m), 80);
		assert_eq!((d.header().width, d.header().height), (640, 480));
		ack(&d);
		assert_eq!(d.present(&mut m), 0, "idle frame must publish 0 tiles");
		ack(&d);

		// CRTC Start Address Low (CR0D) scroll forces full dirty-tile repaint
		m.board.hw.vga.out8(0x3D4, 0x0D);
		m.board.hw.vga.out8(0x3D5, 80);
		assert_eq!(d.present(&mut m), 80, "CR0D scroll must invalidate every tile");
		ack(&d);
		assert_eq!(d.present(&mut m), 0);
		ack(&d);

		// DAC palette update forces full dirty-tile repaint even when VRAM is unchanged
		m.board.hw.vga.out8(0x3C8, 0);
		m.board.hw.vga.out8(0x3C9, 10);
		m.board.hw.vga.out8(0x3C9, 20);
		m.board.hw.vga.out8(0x3C9, 30);
		assert_eq!(d.present(&mut m), 80, "DAC palette change must invalidate every tile");
		ack(&d);
		assert_eq!(d.present(&mut m), 0);
		ack(&d);

		// Attribute Controller palette update forces full dirty-tile repaint
		m.board.hw.vga.set_attr_palette(1, 0x3F);
		assert_eq!(d.present(&mut m), 80, "attr_palette change must invalidate every tile");
		ack(&d);
		assert_eq!(d.present(&mut m), 0);
		ack(&d);

		// Resolution change to 320x200 mode 13h: 5 x 4 = 20 tiles
		{
			let hw = &mut m.board.hw;
			hw.vga.set_mode(&mut hw.ram, 0x13);
		}
		assert_eq!(d.present(&mut m), 20, "resolution change must repaint every tile");
		assert_eq!((d.header().width, d.header().height), (320, 200));
		ack(&d);
		assert_eq!(d.present(&mut m), 0);
		ack(&d);

		// full_dirty set alone (without dirty) must still force a full repaint in Display::present().
		m.board.hw.vga.full_dirty = true;
		assert_eq!(d.present(&mut m), 20, "full_dirty must not be skipped by prepare_if_dirty");
		assert_eq!(d.convert_batch(&mut m, 0, 20), 20);
		ack(&d);

		// Partial VGA VRAM write (!invalidated) caches changed tile pixels in present() so
		// convert_tile()/convert_batch() match direct render_rect() output without re-rendering.
		m.board.hw.vga.write_mem(&mut m.board.hw.ram, 0xA0000, 0x0F);
		let dirty = d.present(&mut m);
		assert!(dirty >= 1, "VGA write must dirty at least one tile");
		let (tx, ty) = d.tiles()[0];
		assert!(d.vga_tile_cached[(ty * d.tiles_x + tx) as usize]);
		let (tw, th) = d.convert_tile(&m, tx, ty);
		let mut ref_px = vec![0u32; (tw * th) as usize];
		m.board.hw.vga.render_rect(&m.board.hw.ram, tx * TILE, ty * TILE, tw, th, &mut ref_px);
		assert_eq!(&d.scratch()[..(tw * th) as usize], &ref_px[..]);
		assert_eq!(d.convert_batch(&mut m, 0, dirty), dirty);
		assert_eq!(&d.atlas()[..(tw * th) as usize], &ref_px[..]);
	}

	#[test]
	fn svga_present_skips_untouched_middle_tiles_between_distant_writes() {
		let mut mbr = vec![0u8; 512];
		mbr[510] = 0x55;
		mbr[511] = 0xAA;
		let disk = crate::disk::Disk::new(Box::new(crate::disk::MemSource(mbr)), 0x80, false);
		let mut m = Machine::boot_cold(
			crate::machine::ColdBootConfig::default()
				.with_ram_size(4 << 20)
				.with_disk(0x80, disk),
		)
		.expect("cold boot test machine");
		let mut d = Display::new();
		let ack = |d: &Display| {
			let seq = d.header().seq.load(Ordering::Acquire);
			d.header().consumed.store(seq, Ordering::Release);
		};

		{
			let s = &mut m.board.hw.svga;
			for (i, v) in [(4u32, 0u32), (1, 1024), (2, 768), (3, 32), (4, 0x41)] {
				s.io_write(crate::svga::DISPI_INDEX_PORT, 2, i);
				s.io_write(crate::svga::DISPI_DATA_PORT, 2, v);
			}
		}
		// 1024x768 = 16 x 12 = 192 tiles.
		assert_eq!(d.present(&mut m), 192);
		ack(&d);

		// Corrupt an untouched middle tile's stored hash so we detect if present() hashes it.
		let mid_idx = (5 * d.tiles_x) as usize;
		let sentinel = d.hashes[mid_idx] ^ 0xDEAD_BEEF_CAFE_BABEu64;
		d.hashes[mid_idx] = sentinel;

		// Two distant 4-byte writes: row 0 (tile row 0) and row 750 (tile row 11).
		m.board.hw.svga.lfb_write(0, &[0xAA, 0xBB, 0xCC, 0x00]);
		m.board.hw.svga.lfb_write(750 * 1024 * 4, &[0x11, 0x22, 0x33, 0x00]);

		let dirty = d.present(&mut m);
		assert!(dirty >= 2, "both distant writes must dirty their tiles");
		let tiles = d.tiles();
		assert!(tiles.contains(&(0, 0)), "top tile (0, 0) must be listed");
		assert!(tiles.contains(&(0, 11)), "bottom tile (0, 11) must be listed");
		assert!(!tiles.contains(&(0, 5)), "untouched middle tile (0, 5) must not be listed");
		assert_eq!(d.hashes[mid_idx], sentinel, "untouched middle tile must not be hashed");
	}

	#[test]
	fn s3_trio64_present_and_convert_produces_non_black_pixels() {
		let mut mbr = vec![0u8; 512];
		mbr[510] = 0x55;
		mbr[511] = 0xAA;
		let disk = crate::disk::Disk::new(Box::new(crate::disk::MemSource(mbr)), 0x80, false);
		let mut m = Machine::boot_cold(
			crate::machine::ColdBootConfig::default()
				.with_ram_size(4 << 20)
				.with_disk(0x80, disk),
		)
		.expect("cold boot test machine");
		let mut d = Display::new();
		let ack = |d: &Display| {
			let seq = d.header().seq.load(Ordering::Acquire);
			d.header().consumed.store(seq, Ordering::Release);
		};

		// Enable S3 Trio64 LFB/MMIO via unlock CR39=0xA5 and CR58=0x13.
		{
			let vga = &mut m.board.hw.vga;
			vga.out8(0x3D4, 0x39);
			vga.out8(0x3D5, 0xA5);
			vga.out8(0x3D4, 0x58);
			vga.out8(0x3D5, 0x13);
			assert!(vga.is_s3_mmio_enabled(), "S3 MMIO must be enabled");
			// Palette index 6: teal (6-bit DAC 0, 32, 32).
			vga.out8(0x3C8, 6);
			vga.out8(0x3C9, 0);
			vga.out8(0x3C9, 32);
			vga.out8(0x3C9, 32);
		}
		m.board.hw.svga.vram[0..640 * 480].fill(6);

		// 640x480 = 10 x 8 = 80 tiles.
		assert_eq!(d.present(&mut m), 80);
		assert_eq!((d.header().width, d.header().height), (640, 480));
		let (tw, th) = d.convert_tile(&m, 0, 0);
		assert_eq!((tw, th), (64, 64));
		let px0 = d.scratch()[0];
		assert_ne!(px0 & 0x00FF_FFFF, 0, "S3 convert_tile must produce non-black pixel");
		assert_eq!(px0, 0xFF82_8200);

		assert_eq!(d.convert_batch(&mut m, 0, 1), 1);
		assert_eq!(d.atlas()[0], px0, "S3 convert_batch must match convert_tile");
		ack(&d);

		// Idle frame with no VRAM changes publishes 0 tiles.
		assert_eq!(d.present(&mut m), 0);
		ack(&d);

		// Modifying a pixel inside tile (2, 1) dirties that tile and updates its output.
		m.board.hw.vga.out8(0x3C8, 1);
		m.board.hw.vga.out8(0x3C9, 63);
		m.board.hw.vga.out8(0x3C9, 0);
		m.board.hw.vga.out8(0x3C9, 0);
		m.board.hw.svga.vram[(64 + 2) * 640 + (128 + 3)] = 1;
		assert!(d.present(&mut m) >= 1);
		assert!(d.tiles().contains(&(2, 1)));
		let (tw2, th2) = d.convert_tile(&m, 2, 1);
		assert_eq!((tw2, th2), (64, 64));
		assert_eq!(d.scratch()[2 * 64 + 3], 0xFF00_00FF);
	}
}
