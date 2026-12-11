//! The VM display for a browser worker: the RGBA frame and the list of rectangles that
//! changed since the reader last drew, both in linear memory behind one fixed header, so a
//! worker can draw them on an OffscreenCanvas straight out of the wasm memory and the main
//! thread does no work for the VM screen.
//!
//! Layout. [`Display::header_addr`] is the address of a [`FrameHeader`] that never moves for
//! the life of the [`Display`]. On wasm32 it is a byte offset into the module's memory:
//!
//! | offset | field        | meaning                                                      |
//! |--------|--------------|--------------------------------------------------------------|
//! | 0      | magic        | `VFB1` (0x31424656)                                          |
//! | 4      | seq          | odd while [`Display::present`] writes, even once complete     |
//! | 8      | consumed     | written by the reader: the even `seq` it finished drawing     |
//! | 12     | width        | frame width in pixels                                         |
//! | 16     | height       | frame height in pixels                                        |
//! | 20     | pixels       | address of pixel (0, 0); rows are `width` pixels, no padding  |
//! | 24     | rect_count   | rectangles in `rects` (0 on an idle frame)                    |
//! | 28     | rects        | [`MAX_RECTS`] x {x, y, w, h} as u32                           |
//!
//! Each pixel is one u32 holding R, G, B, A in memory order, the byte order ImageData
//! wants, so `new Uint8ClampedArray(memory.buffer, pixels, width * height * 4)` is the
//! frame and `putImageData(img, 0, 0, x, y, w, h)` uploads one rectangle. `pixels` changes
//! only when the frame grows (the buffer is reallocated); re-read it from the header on
//! every frame, and re-create typed-array views when `memory.buffer` changes after the
//! module's memory grows.
//!
//! Rectangles accumulate until the reader acknowledges them: present() keeps the previous
//! frame's rectangles while `consumed != seq`, so a reader that skips a frame still
//! repaints everything that changed. The reader reads `seq`, skips the frame if it is odd,
//! copies the rectangles, draws, checks `seq` is unchanged, then stores it to `consumed`.
//!
//! Dirty tracking follows the vibeDOS DirtyTileTracker (src/dos/hypervisorWasm.ts): the
//! frame is compared against the previous one in 64x64 tiles, dirty tiles in a tile row are
//! joined into runs, and runs with the same x span in adjacent tile rows are merged. With
//! Bochs SVGA active only the scanline band the guest wrote since the last frame is
//! rendered and compared, and a frame with no SVGA writes costs nothing.

use std::sync::atomic::{AtomicU32, Ordering};

use crate::machine::Machine;

/// Tile edge in pixels, as in DirtyTileTracker.
pub const TILE: u32 = 64;
/// Rectangles the header holds; more than this collapses to their bounding box.
pub const MAX_RECTS: usize = 256;
pub const MAGIC: u32 = u32::from_le_bytes(*b"VFB1");

/// Byte offsets of the header fields, for the TypeScript reader.
pub const OFF_MAGIC: usize = 0;
pub const OFF_SEQ: usize = 4;
pub const OFF_CONSUMED: usize = 8;
pub const OFF_WIDTH: usize = 12;
pub const OFF_HEIGHT: usize = 16;
pub const OFF_PIXELS: usize = 20;
pub const OFF_RECT_COUNT: usize = 24;
pub const OFF_RECTS: usize = 28;

const OPAQUE_BLACK: u32 = 0xFF00_0000;

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Rect {
	pub x: u32,
	pub y: u32,
	pub w: u32,
	pub h: u32,
}

#[repr(C)]
pub struct FrameHeader {
	pub magic: u32,
	pub seq: AtomicU32,
	pub consumed: AtomicU32,
	pub width: u32,
	pub height: u32,
	/// Address of the first pixel (wasm32 linear memory offset; the low 32 bits elsewhere).
	pub pixels: u32,
	pub rect_count: u32,
	pub rects: [Rect; MAX_RECTS],
}

/// What the last frame was drawn from: a change of source forces a full repaint even at
/// the same size.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Source {
	None,
	Vga,
	Svga,
}

pub struct Display {
	header: Box<FrameHeader>,
	frame: Vec<u32>,
	/// The frame as the reader last saw it, for the tile comparison.
	prev: Vec<u32>,
	pending: Vec<Rect>,
	source: Source,
	/// prev matches frame's size and holds the last presented frame.
	valid: bool,
}

impl Default for Display {
	fn default() -> Display {
		Display::new()
	}
}

impl Display {
	pub fn new() -> Display {
		let header = Box::new(FrameHeader {
			magic: MAGIC,
			seq: AtomicU32::new(0),
			consumed: AtomicU32::new(0),
			width: 0,
			height: 0,
			pixels: 0,
			rect_count: 0,
			rects: [Rect::default(); MAX_RECTS],
		});
		Display { header, frame: Vec::new(), prev: Vec::new(), pending: Vec::new(), source: Source::None, valid: false }
	}

	/// Address of the [`FrameHeader`]; stable for the life of this Display.
	pub fn header_addr(&self) -> usize {
		&*self.header as *const FrameHeader as usize
	}

	pub fn header(&self) -> &FrameHeader {
		&self.header
	}

	/// The current frame: pixels, width, height.
	pub fn frame(&self) -> (&[u32], u32, u32) {
		(&self.frame, self.header.width, self.header.height)
	}

	/// The rectangles published by the last present().
	pub fn rects(&self) -> &[Rect] {
		&self.header.rects[..self.header.rect_count as usize]
	}

	/// The next present() reports the whole frame (after a canvas resize or context loss).
	pub fn invalidate(&mut self) {
		self.valid = false;
	}

	/// Renders the machine's screen into the frame buffer and publishes the rectangles that
	/// changed since the reader last acknowledged a frame. Returns the rectangle count.
	pub fn present(&mut self, m: &mut Machine) -> usize {
		let seq = self.header.seq.load(Ordering::Relaxed);
		let acked = self.header.consumed.load(Ordering::Acquire) == seq;
		self.header.seq.store(seq.wrapping_add(1), Ordering::Release);
		if acked {
			self.pending.clear();
		}

		let hw = &mut m.board.hw;
		let (w, h, band) = if hw.svga.is_enabled() {
			// as Machine::render: an 8 bpp DISPI mode takes its palette from the VGA DAC,
			// and loading it marks the whole frame dirty
			if hw.vga.dac_dirty && hw.svga.bpp == 8 {
				hw.svga.load_vga_dac(&hw.vga.dac);
				hw.vga.dac_dirty = false;
			}
			let (w, h) = (hw.svga.xres, hw.svga.yres);
			let same = self.valid && self.source == Source::Svga && (w, h) == (self.header.width, self.header.height);
			let band = if !same {
				(0, h)
			} else if hw.svga.dirty {
				(hw.svga.dirty_y0.min(h), hw.svga.dirty_y1.min(h))
			} else {
				(0, 0)
			};
			if band.0 < band.1 || !same {
				self.ensure_frame(w, h);
				hw.svga.render_rows(&mut self.frame, band.0, band.1);
			}
			self.source = Source::Svga;
			(w, h, band)
		} else {
			let (w, h) = m.render(&mut self.frame);
			if self.source != Source::Vga {
				self.valid = false;
			}
			self.source = Source::Vga;
			(w, h, (0, h))
		};

		self.header.pixels = self.frame.as_ptr() as usize as u32;
		if !self.valid || (w, h) != (self.header.width, self.header.height) || self.prev.len() != self.frame.len() {
			self.prev.clear();
			self.prev.extend_from_slice(&self.frame);
			self.pending.clear();
			if w > 0 && h > 0 {
				self.pending.push(Rect { x: 0, y: 0, w, h });
			}
			self.valid = true;
		} else if band.0 < band.1 {
			let mut found = Vec::new();
			diff_tiles(&self.frame, &mut self.prev, w, h, band, &mut found);
			self.pending.extend_from_slice(&found);
			if !acked {
				self.pending = merge_vertical(std::mem::take(&mut self.pending));
			}
			// a reader that stopped acknowledging must not grow the list without bound
			if self.pending.len() > MAX_RECTS {
				self.pending = vec![bounding(&self.pending)];
			}
		}
		self.header.width = w;
		self.header.height = h;
		self.publish();
		self.header.seq.store(seq.wrapping_add(2), Ordering::Release);
		self.header.rect_count as usize
	}

	fn ensure_frame(&mut self, w: u32, h: u32) {
		let n = (w * h) as usize;
		if self.frame.len() != n {
			self.frame.clear();
			self.frame.resize(n, OPAQUE_BLACK);
		}
	}

	fn publish(&mut self) {
		let rects = if self.pending.len() > MAX_RECTS { vec![bounding(&self.pending)] } else { self.pending.clone() };
		self.header.rects[..rects.len()].copy_from_slice(&rects);
		self.header.rect_count = rects.len() as u32;
	}
}

fn bounding(r: &[Rect]) -> Rect {
	let x0 = r.iter().map(|r| r.x).min().unwrap_or(0);
	let y0 = r.iter().map(|r| r.y).min().unwrap_or(0);
	let x1 = r.iter().map(|r| r.x + r.w).max().unwrap_or(0);
	let y1 = r.iter().map(|r| r.y + r.h).max().unwrap_or(0);
	Rect { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

/// Compares `cur` against `prev` over the tile rows covering scanlines [band.0, band.1),
/// copies the changed tiles into `prev`, and appends the dirty rectangles: runs of dirty
/// tiles per tile row, merged with the run of the same span in the tile row above.
fn diff_tiles(cur: &[u32], prev: &mut [u32], w: u32, h: u32, band: (u32, u32), out: &mut Vec<Rect>) {
	let (w, h) = (w as usize, h as usize);
	let t = TILE as usize;
	let tiles_x = w.div_ceil(t);
	let ty0 = band.0 as usize / t;
	let ty1 = (band.1 as usize).div_ceil(t).min(h.div_ceil(t));
	let mut dirty = vec![false; tiles_x];
	let mut rows = Vec::new();
	for ty in ty0..ty1 {
		let y0 = ty * t;
		let y1 = (y0 + t).min(h);
		dirty.fill(false);
		for y in y0..y1 {
			let row = y * w;
			for (tx, d) in dirty.iter_mut().enumerate() {
				let x0 = tx * t;
				let x1 = (x0 + t).min(w);
				let (a, b) = (&cur[row + x0..row + x1], &mut prev[row + x0..row + x1]);
				if a != b {
					b.copy_from_slice(a);
					*d = true;
				}
			}
		}
		let mut tx = 0;
		while tx < tiles_x {
			if !dirty[tx] {
				tx += 1;
				continue;
			}
			let start = tx;
			while tx < tiles_x && dirty[tx] {
				tx += 1;
			}
			let x = start * t;
			rows.push(Rect { x: x as u32, y: y0 as u32, w: ((tx * t).min(w) - x) as u32, h: (y1 - y0) as u32 });
		}
	}
	out.extend(merge_vertical(rows));
}

/// Joins rectangles with the same x span that touch vertically (rows come in y order).
fn merge_vertical(rows: Vec<Rect>) -> Vec<Rect> {
	let mut merged: Vec<Rect> = Vec::with_capacity(rows.len());
	for r in rows {
		let mut joined = false;
		for p in merged.iter_mut().rev() {
			if p.x == r.x && p.w == r.w && p.y + p.h == r.y {
				p.h += r.h;
				joined = true;
				break;
			}
		}
		if !joined {
			merged.push(r);
		}
	}
	merged
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn header_offsets_match_the_documented_layout() {
		assert_eq!(std::mem::offset_of!(FrameHeader, magic), OFF_MAGIC);
		assert_eq!(std::mem::offset_of!(FrameHeader, seq), OFF_SEQ);
		assert_eq!(std::mem::offset_of!(FrameHeader, consumed), OFF_CONSUMED);
		assert_eq!(std::mem::offset_of!(FrameHeader, width), OFF_WIDTH);
		assert_eq!(std::mem::offset_of!(FrameHeader, height), OFF_HEIGHT);
		assert_eq!(std::mem::offset_of!(FrameHeader, pixels), OFF_PIXELS);
		assert_eq!(std::mem::offset_of!(FrameHeader, rect_count), OFF_RECT_COUNT);
		assert_eq!(std::mem::offset_of!(FrameHeader, rects), OFF_RECTS);
		assert_eq!(std::mem::size_of::<Rect>(), 16);
	}

	#[test]
	fn tiles_join_into_runs_and_merge_down() {
		let (w, h) = (200u32, 130u32);
		let prev0 = vec![0u32; (w * h) as usize];
		let mut cur = prev0.clone();
		// tiles (0,0), (1,0), (0,1), (1,1): one 128x128 rect; tile (3,2) at the right edge
		cur[5 * w as usize + 10] = 1;
		cur[5 * w as usize + 70] = 1;
		cur[100 * w as usize + 10] = 1;
		cur[100 * w as usize + 120] = 1;
		cur[129 * w as usize + 199] = 1;
		let mut prev = prev0.clone();
		let mut out = Vec::new();
		diff_tiles(&cur, &mut prev, w, h, (0, h), &mut out);
		assert_eq!(out, vec![Rect { x: 0, y: 0, w: 128, h: 128 }, Rect { x: 192, y: 128, w: 8, h: 2 }]);
		assert_eq!(prev, cur, "changed tiles are copied into prev");
		out.clear();
		diff_tiles(&cur, &mut prev, w, h, (0, h), &mut out);
		assert!(out.is_empty(), "an unchanged frame has no rects");
	}

	#[test]
	fn band_limits_the_comparison() {
		let (w, h) = (64u32, 256u32);
		let mut cur = vec![0u32; (w * h) as usize];
		let mut prev = cur.clone();
		cur[10 * w as usize] = 1;
		cur[200 * w as usize] = 1;
		let mut out = Vec::new();
		diff_tiles(&cur, &mut prev, w, h, (190, 210), &mut out);
		assert_eq!(out, vec![Rect { x: 0, y: 192, w: 64, h: 64 }]);
	}
}
