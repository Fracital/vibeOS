//! The worker display path, tile by tile: Display::present on a resumed MS-DOS machine (VGA
//! text), then a Bochs SVGA mode set through the DISPI ports and linear framebuffer writes,
//! checking the header, the dirty tile list, the acknowledge protocol, and that tiles
//! converted one by one put together equal the full-frame capture.

use std::io::Read;
use std::path::PathBuf;
use std::sync::atomic::Ordering;

use vibe_dev::disk::{Disk, MemSource};
use vibe_dev::display::{Display, BATCH, MAGIC, TILE};
use vibe_dev::machine::{Machine, MachineConfig};

fn repo() -> PathBuf {
	PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn machine() -> Option<Machine> {
	let snap = repo().join("public/vibedos-states/msdos.vds.br");
	let img = repo().join("scripts/v86/images/msdos4.img");
	if !snap.exists() || !img.exists() {
		eprintln!("skipping: {} or {} missing", snap.display(), img.display());
		return None;
	}
	let raw = std::fs::read(&snap).unwrap();
	let mut vds = Vec::new();
	brotli_decompressor::Decompressor::new(&raw[..], 1 << 16).read_to_end(&mut vds).unwrap();
	let disk = Disk::new(Box::new(MemSource(std::fs::read(&img).unwrap())), 0, false);
	Some(Machine::restore(&vds, MachineConfig { disks: vec![(0, disk)], ..Default::default() }).unwrap())
}

fn ack(d: &Display) {
	let h = d.header();
	h.consumed.store(h.seq.load(Ordering::Acquire), Ordering::Release);
}

fn dispi(m: &mut Machine, index: u16, v: u16) {
	m.board.hw.svga.io_write(0x1CE, 2, index as u32);
	m.board.hw.svga.io_write(0x1CF, 2, v as u32);
}

/// Converts every listed tile and pastes it into `frame` (the reader's canvas).
fn draw(d: &mut Display, m: &Machine, frame: &mut Vec<u32>) {
	let (w, h) = (d.header().width as usize, d.header().height as usize);
	frame.resize(w * h, 0);
	for (tx, ty) in d.tiles() {
		let (tw, th) = d.convert_tile(m, tx, ty);
		let px = d.scratch();
		for r in 0..th as usize {
			let dst = (ty * TILE) as usize * w + r * w + (tx * TILE) as usize;
			frame[dst..dst + tw as usize].copy_from_slice(&px[r * tw as usize..(r + 1) * tw as usize]);
		}
	}
}

#[test]
fn present_vga_then_svga() {
	let Some(mut m) = machine() else { return };
	m.run_instructions(1_000_000);
	let mut d = Display::new();
	let addr = d.header_addr();
	let scratch = d.header().scratch;
	let mut canvas = Vec::new();
	let mut full = Vec::new();

	// first frame: every tile of the text screen, and tiles assemble the captured frame
	let n = d.present(&mut m);
	let (w, h) = (d.header().width, d.header().height);
	assert_eq!(n as u32, w.div_ceil(TILE) * h.div_ceil(TILE));
	assert_eq!(d.header().magic, MAGIC);
	assert_eq!(d.header().seq.load(Ordering::Relaxed), 2, "even once complete");
	draw(&mut d, &m, &mut canvas);
	// capture re-prepares the frame; the text screen is static, so it must match
	assert_eq!(Display::capture(&mut m, &mut full), (w, h));
	assert!(canvas == full, "VGA tiles differ from the full frame");
	ack(&d);

	// 640x480x32 Bochs SVGA with the linear framebuffer: all 80 tiles at the new size
	dispi(&mut m, 4, 0);
	dispi(&mut m, 1, 640);
	dispi(&mut m, 2, 480);
	dispi(&mut m, 3, 32);
	dispi(&mut m, 4, 0x41);
	for i in 0..640 * 480 {
		let v = (i as u32).wrapping_mul(2_654_435_761);
		m.board.hw.svga.vram[i * 4..i * 4 + 4].copy_from_slice(&v.to_le_bytes());
	}
	assert_eq!(d.present(&mut m), 80);
	assert_eq!(d.header_addr(), addr, "the header never moves");
	assert_eq!(d.header().scratch, scratch, "the scratch buffer never moves");
	draw(&mut d, &m, &mut canvas);
	Display::capture(&mut m, &mut full);
	assert!(canvas == full, "SVGA tiles differ from the full frame");
	// the parallel batch path converts the same pixels into atlas slots
	let listed = d.tiles();
	let mut first = 0;
	while first < listed.len() {
		let n = d.convert_batch(&m, first, BATCH);
		for i in 0..n {
			let (tx, ty) = listed[first + i];
			let slot = d.atlas()[i * 4096..i * 4096 + 4096].to_vec();
			// the bottom tile row of 480 lines is 32 lines tall
			let (tw, th) = d.convert_tile(&m, tx, ty);
			let n = (tw * th) as usize;
			assert!(slot[..n] == d.scratch()[..n], "batch slot {} differs from tile ({}, {})", i, tx, ty);
		}
		first += n;
	}
	ack(&d);

	// nothing written: an idle frame with no tiles
	assert_eq!(d.present(&mut m), 0);
	ack(&d);

	// one white pixel at (130, 300): tile column 2, tile row 4
	let off = (300 * 640 + 130) * 4;
	m.board.hw.svga.lfb_write(off, &[0xFF, 0xFF, 0xFF, 0x00]);
	assert_eq!(d.present(&mut m), 1);
	assert_eq!(d.tiles(), vec![(2, 4)]);
	assert_eq!(d.convert_tile(&m, 2, 4), (64, 64));
	assert_eq!(d.scratch()[(300 - 256) * 64 + 2], 0xFFFF_FFFF);

	// not acknowledged: the next frame still carries the first tile
	m.board.hw.svga.lfb_write(10 * 4, &[0x00, 0x00, 0xFF, 0x00]);
	assert_eq!(d.present(&mut m), 2);
	assert_eq!(d.tiles(), vec![(0, 0), (2, 4)]);
	ack(&d);
	assert_eq!(d.present(&mut m), 0);
	ack(&d);

	// writing the same bytes again marks the band dirty but changes no tile
	m.board.hw.svga.lfb_write(off, &[0xFF, 0xFF, 0xFF, 0x00]);
	assert_eq!(d.present(&mut m), 0);

	// panning repaints everything
	dispi(&mut m, 9, 1);
	assert_eq!(d.present(&mut m), 80);
}

#[test]
fn win31_live_arbitrary_resize_and_progman_realign() {
	let snap = repo().join("public/vibedos-states/win31.vds.br");
	if !snap.exists() {
		eprintln!("skipping: {} missing", snap.display());
		return;
	}
	let raw = std::fs::read(&snap).unwrap();
	let mut vds = Vec::new();
	brotli_decompressor::Decompressor::new(&raw[..], 1 << 16).read_to_end(&mut vds).unwrap();
	let mut m = Machine::restore(&vds, MachineConfig::default()).unwrap();

	assert_eq!((m.board.hw.svga.xres, m.board.hw.svga.yres), (1024, 768));

	let mut d = Display::new();
	let mut frame = Vec::new();
	for &(tw, th) in &[(1280u32, 696u32), (1600, 900), (1024, 768)] {
		let (aw, ah) = m.request_display_resize(tw, th);
		assert_eq!((aw, ah), (tw, th));
		for _ in 0..120 {
			m.run_instructions(200_000);
			if !m.board.display_resize.is_active() {
				break;
			}
		}
		assert!(
			!m.board.display_resize.is_active(),
			"win31 resize batch should complete for {tw}x{th}; log={:?}",
			m.board.display_resize.log
		);
		// Let WM_PAINT finish repainting the newly resized Program Manager.
		for _ in 0..20 {
			m.run_instructions(200_000);
		}
		assert_eq!((m.board.hw.svga.xres, m.board.hw.svga.yres), (tw, th));
		assert_eq!(m.board.hw.svga.virt_width, 2048);

		// Verify Program Manager's dark-blue titlebar spans edge-to-edge near the right side
		// (x = tw - 60, y = 10), proving Progman resized cleanly rather than staying at 1024px.
		d.present(&mut m);
		draw(&mut d, &m, &mut frame);
		ack(&d);
		assert_eq!((d.header().width, d.header().height), (tw, th));
		let px = frame[10 * tw as usize + (tw as usize - 60)];
		let (r, g, b) = (px & 0xFF, (px >> 8) & 0xFF, (px >> 16) & 0xFF);
		assert!(
			b >= 0x70 && r < 0x30 && g < 0x30,
			"expected Progman blue titlebar at ({}, 10) for {tw}x{th}, got rgb=({r:#x},{g:#x},{b:#x})",
			tw - 60
		);
	}
}
