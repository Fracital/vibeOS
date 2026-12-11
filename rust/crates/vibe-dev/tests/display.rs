//! The worker display path: Display::present on a resumed MS-DOS machine (VGA text), then
//! a Bochs SVGA mode set through the DISPI ports and linear framebuffer writes, checking the
//! frame header, the dirty rectangles and the acknowledge protocol.

use std::io::Read;
use std::path::PathBuf;
use std::sync::atomic::Ordering;

use vibe_dev::disk::{Disk, MemSource};
use vibe_dev::display::{Display, Rect, MAGIC};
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
	Some(Machine::restore(&vds, MachineConfig { disks: vec![(0, disk)] }).unwrap())
}

fn ack(d: &Display) {
	let h = d.header();
	h.consumed.store(h.seq.load(Ordering::Acquire), Ordering::Release);
}

fn dispi(m: &mut Machine, index: u16, v: u16) {
	m.board.hw.svga.io_write(0x1CE, 2, index as u32);
	m.board.hw.svga.io_write(0x1CF, 2, v as u32);
}

#[test]
fn present_vga_then_svga() {
	let Some(mut m) = machine() else { return };
	m.run_instructions(1_000_000);
	let mut d = Display::new();
	let addr = d.header_addr();

	// first frame: the whole text screen
	assert_eq!(d.present(&mut m), 1);
	let (px, w, h) = d.frame();
	assert_eq!(d.header().magic, MAGIC);
	assert_eq!(d.header().seq.load(Ordering::Relaxed), 2, "even once complete");
	assert_eq!(d.rects(), &[Rect { x: 0, y: 0, w, h }]);
	assert_eq!(d.header().pixels as usize, px.as_ptr() as usize & 0xFFFF_FFFF);
	assert_eq!(px.len(), (w * h) as usize);
	ack(&d);

	// 640x480x32 Bochs SVGA with the linear framebuffer: a full repaint at the new size
	dispi(&mut m, 4, 0);
	dispi(&mut m, 1, 640);
	dispi(&mut m, 2, 480);
	dispi(&mut m, 3, 32);
	dispi(&mut m, 4, 0x41);
	assert_eq!(d.present(&mut m), 1);
	assert_eq!(d.rects(), &[Rect { x: 0, y: 0, w: 640, h: 480 }]);
	assert_eq!(d.header_addr(), addr, "the header never moves");
	ack(&d);

	// nothing written: an idle frame with no rectangles and no rendering
	assert_eq!(d.present(&mut m), 0);
	ack(&d);

	// one white pixel at (130, 300): tile column 2, tile row 4
	let off = (300 * 640 + 130) * 4;
	m.board.hw.svga.lfb_write(off, &[0xFF, 0xFF, 0xFF, 0x00]);
	assert_eq!(d.present(&mut m), 1);
	assert_eq!(d.rects(), &[Rect { x: 128, y: 256, w: 64, h: 64 }]);
	let (px, _, _) = d.frame();
	assert_eq!(px[300 * 640 + 130], 0xFFFF_FFFF);

	// not acknowledged: the next frame still carries the first rectangle
	m.board.hw.svga.lfb_write(10 * 4, &[0x00, 0x00, 0xFF, 0x00]);
	assert_eq!(d.present(&mut m), 2);
	assert_eq!(d.rects(), &[Rect { x: 128, y: 256, w: 64, h: 64 }, Rect { x: 0, y: 0, w: 64, h: 64 }]);
	ack(&d);
	assert_eq!(d.present(&mut m), 0);

	// writing the same bytes again marks the band dirty but changes no pixel
	m.board.hw.svga.lfb_write(off, &[0xFF, 0xFF, 0xFF, 0x00]);
	assert_eq!(d.present(&mut m), 0);

	// panning repaints every tile that changed
	dispi(&mut m, 9, 1);
	assert!(d.present(&mut m) >= 1);
}
