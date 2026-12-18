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
	/// Per tile: changed and not yet acknowledged by the reader.
	pending: Vec<bool>,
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
			pending: Vec::new(),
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
			for t in &self.header.tiles[..self.header.tile_count as usize] {
				let i = ((t >> 16) * self.tiles_x + (t & 0xFFFF)) as usize;
				if let Some(p) = self.pending.get_mut(i) {
					*p = false;
				}
			}
		}

		let now_ms = m.elapsed().as_secs_f64() * 1000.0;
		let hw = &mut m.board.hw;
		let (layout, w, h) = if hw.svga.is_active_for_render() {
			hw.svga.tick_mode_switch_hold();
			// as Machine::render: an 8 bpp DISPI mode takes its palette from the VGA DAC
			if hw.vga.dac_dirty && hw.svga.active_bpp() == 8 {
				hw.svga.load_vga_dac(&hw.vga.dac);
				hw.vga.dac_dirty = false;
			}
			let (sw, sh) = hw.svga.active_size();
			(Layout::Svga(hw.svga.layout_key()), sw, sh)
		} else {
			let (w, h) = hw.vga.prepare(&hw.ram, now_ms);
			(Layout::Vga(w, h, hw.vga.mode), w, h)
		};
		let svga_palette_changed = matches!(layout, Layout::Svga(k) if k[2] <= 8) && hw.svga.palette32() != &*self.palette;
		let vga_full_dirty = matches!(layout, Layout::Vga(..)) && hw.vga.take_full_dirty();
		let vga_palette_changed = matches!(layout, Layout::Vga(..))
			&& (hw.vga.dac.as_slice() != &self.vga_dac[..] || hw.vga.committed_attr_palette() != &self.vga_attr_palette);
		if !self.valid || layout != self.layout || svga_palette_changed || vga_palette_changed || vga_full_dirty {
			self.reset_tiles(layout, w, h);
			match layout {
				Layout::Svga(_) => {
					self.palette.copy_from_slice(hw.svga.palette32());
					// seed every hash, so a later write that restores old bytes reads as unchanged
					for ty in 0..self.tiles_y {
						for tx in 0..self.tiles_x {
							let (x, y, tw, th) = self.tile_rect(tx, ty);
							let i = (ty * self.tiles_x + tx) as usize;
							self.hashes[i] = hw.svga.rect_hash(x, y, tw, th);
						}
					}
					hw.svga.take_dirty_band();
				}
				Layout::Vga(..) => {
					let n = hw.vga.dac.len().min(self.vga_dac.len());
					self.vga_dac[..n].copy_from_slice(&hw.vga.dac[..n]);
					self.vga_attr_palette = *hw.vga.committed_attr_palette();
				}
				Layout::None => {}
			}
		}

		match layout {
			Layout::Svga(_) => {
				if let Some((y0, y1)) = hw.svga.take_dirty_band() {
					let svga = &hw.svga;
					let me = &*self;
					let found: Vec<(u32, u32, u64)> = (y0 / TILE..y1.div_ceil(TILE).min(self.tiles_y))
						.flat_map(|ty| (0..me.tiles_x).map(move |tx| (tx, ty)))
						.collect::<Vec<_>>()
						.into_par_iter()
						.map(|(tx, ty)| {
							let (x, y, tw, th) = me.tile_rect(tx, ty);
							(tx, ty, svga.rect_hash(x, y, tw, th))
						})
						.collect();
					for (tx, ty, hash) in found {
						self.note(tx, ty, hash);
					}
				}
			}
			Layout::Vga(..) => {
				let (vga, ram) = (&hw.vga, &hw.ram[..]);
				let me = &*self;
				let found: Vec<(u32, u32, u64)> = (0..self.tiles_y * self.tiles_x)
					.into_par_iter()
					.map_init(
						|| vec![0u32; SCRATCH_PX],
						|px, i| {
							let (tx, ty) = (i % me.tiles_x, i / me.tiles_x);
							let (x, y, tw, th) = me.tile_rect(tx, ty);
							let px = &mut px[..(tw * th) as usize];
							vga.render_rect(ram, x, y, tw, th, px);
							(tx, ty, px.iter().fold(0xCBF2_9CE4_8422_2325u64, |h, &p| (h ^ p as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15).rotate_left(29)))
						},
					)
					.collect();
				for (tx, ty, hash) in found {
					self.note(tx, ty, hash);
				}
			}
			Layout::None => {}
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
			Layout::Vga(..) => hw.vga.render_rect(&hw.ram, x, y, w, h, px),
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
		let tiles: Vec<u32> = self.header.tiles[first..first + n].to_vec();
		let (svga, vga, ram) = (&m.board.hw.svga, &m.board.hw.vga, &m.board.hw.ram[..]);
		let layout = self.layout;
		let me = &*self;
		let rects: Vec<(u32, u32, u32, u32)> = tiles.iter().map(|t| me.tile_rect(t & 0xFFFF, t >> 16)).collect();
		self.atlas[..n * SCRATCH_PX].par_chunks_mut(SCRATCH_PX).zip(rects.par_iter()).for_each(|(slot, &(x, y, w, h))| {
			let px = &mut slot[..(w * h) as usize];
			match layout {
				Layout::Svga(_) => svga.convert_rect(x, y, w, h, px),
				Layout::Vga(..) => vga.render_rect(ram, x, y, w, h, px),
				Layout::None => {}
			}
		});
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
		let (x, y) = (tx * TILE, ty * TILE);
		(x, y, TILE.min(self.frame_w() - x), TILE.min(self.frame_h() - y))
	}

	fn frame_w(&self) -> u32 {
		match self.layout {
			Layout::Svga(k) => k[0],
			Layout::Vga(w, _, _) => w,
			Layout::None => 0,
		}
	}

	fn frame_h(&self) -> u32 {
		match self.layout {
			Layout::Svga(k) => k[1],
			Layout::Vga(_, h, _) => h,
			Layout::None => 0,
		}
	}

	fn reset_tiles(&mut self, layout: Layout, w: u32, h: u32) {
		self.layout = layout;
		self.tiles_x = w.div_ceil(TILE);
		self.tiles_y = h.div_ceil(TILE);
		let n = (self.tiles_x * self.tiles_y) as usize;
		self.hashes.clear();
		self.hashes.resize(n, 0);
		self.pending.clear();
		self.pending.resize(n, true);
		self.valid = true;
	}

	fn note(&mut self, tx: u32, ty: u32, hash: u64) {
		let i = (ty * self.tiles_x + tx) as usize;
		if self.hashes[i] != hash {
			self.hashes[i] = hash;
			self.pending[i] = true;
		}
	}

	fn publish(&mut self) {
		let mut n = 0;
		for (i, &p) in self.pending.iter().enumerate() {
			if p && n < MAX_TILES {
				let (tx, ty) = (i as u32 % self.tiles_x, i as u32 / self.tiles_x);
				self.header.tiles[n] = (ty << 16) | tx;
				n += 1;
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
	}
}
