//! The worker display path, tile by tile: Display::present on a resumed MS-DOS machine (VGA
//! text), then a Bochs SVGA mode set through the DISPI ports and linear framebuffer writes,
//! checking the header, the dirty tile list, the acknowledge protocol, and that tiles
//! converted one by one put together equal the full-frame capture.

use std::io::Read;
use std::path::PathBuf;
use std::sync::atomic::Ordering;

use vibe_dev::disk::{Disk, MemSource, SectorSource};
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
		if tw == 1280 && th == 696 {
			if let Ok(out_dir) = std::env::var("WAVE41A_PNG_DIR") {
				save_rgba_png(&PathBuf::from(out_dir).join("win31_1280x696.png"), tw, th, &frame);
			}
		}
		let px = frame[10 * tw as usize + (tw as usize - 60)];
		let (r, g, b) = (px & 0xFF, (px >> 8) & 0xFF, (px >> 16) & 0xFF);
		assert!(
			b >= 0x70 && r < 0x30 && g < 0x30,
			"expected Progman blue titlebar at ({}, 10) for {tw}x{th}, got rgb=({r:#x},{g:#x},{b:#x})",
			tw - 60
		);
	}
}

fn save_rgba_png(path: &std::path::Path, w: u32, h: u32, pixels: &[u32]) {
	let mut bytes = Vec::with_capacity(pixels.len() * 4);
	for &px in pixels {
		bytes.extend_from_slice(&px.to_le_bytes());
	}
	let file = std::fs::File::create(path).expect("create png");
	let mut enc = png::Encoder::new(std::io::BufWriter::new(file), w, h);
	enc.set_color(png::ColorType::Rgba);
	enc.set_depth(png::BitDepth::Eight);
	let mut writer = enc.write_header().expect("png header");
	writer.write_image_data(&bytes).expect("png data");
}

struct CachedVextExtent {
	lba: u64,
	count: u64,
	pack: usize,
	off: u64,
}

struct CachedVextSource {
	cache_dir: PathBuf,
	total_sectors: u64,
	sector: u64,
	urls: Vec<String>,
	extents: Vec<CachedVextExtent>,
	packs: Vec<Option<Vec<u8>>>,
}

impl CachedVextSource {
	fn cache_file(dir: &std::path::Path, url: &str) -> PathBuf {
		let name: String = url
			.trim_start_matches("https://")
			.trim_start_matches("http://")
			.chars()
			.map(|c| if c.is_ascii_alphanumeric() || "._-".contains(c) { c } else { '_' })
			.collect();
		let mut collapsed = String::with_capacity(name.len());
		for c in name.chars() {
			if c == '_' && collapsed.ends_with('_') {
				continue;
			}
			collapsed.push(c);
		}
		dir.join(collapsed)
	}

	fn load_cached_pack(dir: &std::path::Path, url: &str) -> Option<Vec<u8>> {
		let path = Self::cache_file(dir, url);
		if !path.exists() {
			eprintln!("[cached-vext] MISS: {} (url={url})", path.display());
			return None;
		}
		let raw = std::fs::read(&path).ok()?;
		if url.ends_with(".br") {
			let mut out = Vec::new();
			brotli_decompressor::Decompressor::new(&raw[..], 1 << 16).read_to_end(&mut out).ok()?;
			Some(out)
		} else {
			Some(raw)
		}
	}

	fn varint(raw: &[u8], pos: &mut usize) -> Option<u64> {
		let mut v = 0u64;
		let mut shift = 0;
		loop {
			let b = *raw.get(*pos)?;
			*pos += 1;
			v |= ((b & 0x7F) as u64) << shift;
			if b & 0x80 == 0 {
				return Some(v);
			}
			shift += 7;
		}
	}

	fn open(vext_name: &str) -> Option<Self> {
		let home = std::env::var_os("HOME")?;
		let cache_dir = PathBuf::from(home).join(".cache/vibeos-vpack");
		let path = cache_dir.join(format!("pages.eli.gift_vibedos_catalogs_extents_{vext_name}.vext.br"));
		if !path.exists() {
			return None;
		}
		let bytes = std::fs::read(&path).ok()?;
		let mut raw = Vec::new();
		brotli_decompressor::Decompressor::new(&bytes[..], 1 << 16).read_to_end(&mut raw).ok()?;
		if raw.len() < 28 || !raw.starts_with(b"VEXT") {
			return None;
		}
		let u16_at = |o: usize| u16::from_le_bytes([raw[o], raw[o + 1]]);
		let u32_at = |o: usize| u32::from_le_bytes(raw[o..o + 4].try_into().unwrap());
		if u16_at(4) != 1 {
			return None;
		}
		let total_sectors = u64::from_le_bytes(raw[8..16].try_into().unwrap());
		let sector = u32_at(16) as u64;
		let packs_n = u32_at(20) as usize;
		let count = u32_at(24) as usize;
		let mut pos = 28;
		let mut urls = Vec::with_capacity(packs_n);
		for _ in 0..packs_n {
			let n = u16_at(pos) as usize;
			pos += 2;
			urls.push(String::from_utf8_lossy(raw.get(pos..pos + n)?).into_owned());
			pos += n;
		}
		let mut extents = Vec::with_capacity(count);
		let (mut prev_end, mut prev_pack, mut prev_pack_end) = (0u64, 0usize, 0i64);
		for _ in 0..count {
			let gap = Self::varint(&raw, &mut pos)?;
			let n = Self::varint(&raw, &mut pos)?;
			let pack = Self::varint(&raw, &mut pos)? as usize;
			let zz = Self::varint(&raw, &mut pos)? as i64;
			let delta = if zz % 2 == 0 { zz / 2 } else { -(zz + 1) / 2 };
			let lba = prev_end + gap;
			let expected = if pack == prev_pack { prev_pack_end } else { 0 };
			let off = (expected + delta) as u64;
			extents.push(CachedVextExtent { lba, count: n, pack, off });
			prev_end = lba + n;
			prev_pack = pack;
			prev_pack_end = (off + n * sector) as i64;
		}
		Some(Self {
			cache_dir,
			total_sectors,
			sector,
			packs: vec![None; urls.len()],
			urls,
			extents,
		})
	}

	fn read_sector(&mut self, lba: u64, out: &mut [u8]) {
		let idx = self.extents.partition_point(|e| e.lba + e.count <= lba);
		let Some(e) = self.extents.get(idx).filter(|e| e.lba <= lba) else {
			out.fill(0);
			return;
		};
		let off = (e.off + (lba - e.lba) * self.sector) as usize;
		let pack_id = e.pack;
		let s = self.sector as usize;
		if self.packs[pack_id].is_none() {
			self.packs[pack_id] = Self::load_cached_pack(&self.cache_dir, &self.urls[pack_id]);
		}
		match self.packs[pack_id].as_deref() {
			Some(p) if off < p.len() => {
				let n = s.min(p.len() - off);
				out[..n].copy_from_slice(&p[off..off + n]);
				out[n..].fill(0);
			}
			_ => out.fill(0),
		}
	}
}

impl SectorSource for CachedVextSource {
	fn size_bytes(&self) -> u64 {
		self.total_sectors * self.sector
	}

	fn read_at(&mut self, off: u64, buf: &mut [u8]) {
		let s = self.sector as usize;
		if s == 0 || buf.is_empty() {
			return;
		}
		for (i, chunk) in buf.chunks_mut(s).enumerate() {
			let lba = off / self.sector + i as u64;
			if chunk.len() == s {
				self.read_sector(lba, chunk);
			} else {
				let mut tmp = vec![0u8; s];
				self.read_sector(lba, &mut tmp);
				chunk.copy_from_slice(&tmp[..chunk.len()]);
			}
		}
	}
}

fn load_snapshot(name: &str, vext_name: Option<&str>) -> Option<Machine> {
	let snap = repo().join("public/vibedos-states").join(name);
	if !snap.exists() {
		eprintln!("skipping: {} missing", snap.display());
		return None;
	}
	let raw = std::fs::read(&snap).unwrap();
	let mut vds = Vec::new();
	brotli_decompressor::Decompressor::new(&raw[..], 1 << 16).read_to_end(&mut vds).unwrap();
	let mut cfg = MachineConfig::default();
	if let Some(vn) = vext_name {
		let Some(src) = CachedVextSource::open(vn) else {
			eprintln!("skipping: cached vext for {vn} missing");
			return None;
		};
		cfg.disks.push((0x80, Disk::new(Box::new(src), 0x80, true)));
	}
	Some(Machine::restore(&vds, cfg).unwrap())
}

fn assert_nt_live_resize_instant_shell(name: &str, snap_file: &str, vext_name: &str, tw: u32, th: u32) {
	let Some(mut m) = load_snapshot(snap_file, Some(vext_name)) else { return };
	let (aw, ah) = m.request_display_resize(tw, th);
	assert_eq!((aw, ah), (tw, th));

	for _ in 0..400 {
		m.run_instructions(2_000_000);
		if !m.board.display_resize.is_active() {
			break;
		}
	}
	assert!(
		!m.board.display_resize.is_active(),
		"{name}: display resize + shell realign did not finish; log={:?}",
		m.board.display_resize.log
	);
	assert_eq!(
		(m.board.hw.svga.xres, m.board.hw.svga.yres),
		(tw, th),
		"{name}: SVGA did not switch to {tw}x{th}; log={:?}",
		m.board.display_resize.log
	);

	// Capture on the VERY NEXT frame right after DisplayResizer completes (zero extra instructions!)
	let mut d = Display::new();
	let mut frame = Vec::new();
	d.present(&mut m);
	draw(&mut d, &m, &mut frame);
	ack(&d);
	assert_eq!((d.header().width, d.header().height), (tw, th));

	if let Ok(out_dir) = std::env::var("WAVE41A_PNG_DIR") {
		save_rgba_png(&PathBuf::from(&out_dir).join(format!("{name}_{tw}x{th}.png")), tw, th, &frame);
	}

	// Verify top-left desktop icons painted on Frame 0 (distinct colors vs desktop background).
	let bg_px = frame[40 * tw as usize + (tw as usize - 40)] & 0x00FF_FFFF;
	let mut icon_pixels = 0usize;
	for y in 4..120 {
		for x in 4..140 {
			if (frame[y * tw as usize + x] & 0x00FF_FFFF) != bg_px {
				icon_pixels += 1;
			}
		}
	}
	assert!(
		icon_pixels > 800,
		"{name}: top-left desktop icons not painted on Frame 0 ({icon_pixels} icon px); log={:?}",
		m.board.display_resize.log
	);

	// Verify right-edge desktop region is painted (non-black wallpaper/desktop).
	let mut non_black_right_desktop = 0usize;
	for y in 40..(th as usize - 60) {
		for x in (tw as usize - 200)..(tw as usize - 10) {
			if (frame[y * tw as usize + x] & 0x00FF_FFFF) != 0 {
				non_black_right_desktop += 1;
			}
		}
	}
	assert!(
		non_black_right_desktop > 10_000,
		"{name}: right-edge desktop not painted immediately ({non_black_right_desktop}); log={:?}",
		m.board.display_resize.log
	);

	// Verify bottom-right taskbar + system tray clock region (far right 80px) is painted on Frame 0.
	let mut non_black_tray_clock = 0usize;
	for y in (th as usize - 24)..(th as usize - 4) {
		for x in (tw as usize - 75)..(tw as usize - 5) {
			if (frame[y * tw as usize + x] & 0x00FF_FFFF) != 0 {
				non_black_tray_clock += 1;
			}
		}
	}
	assert!(
		non_black_tray_clock > 1_000,
		"{name}: bottom-right tray clock not painted on Frame 0 ({non_black_tray_clock}); log={:?}",
		m.board.display_resize.log
	);
}

#[test]
fn winnt4_live_resize_shell_and_taskbar_realign() {
	assert_nt_live_resize_instant_shell("winnt4", "winnt4.vds.br", "winnt4", 1280, 696);
}

#[test]
fn winxp_live_resize_shell_and_taskbar_realign() {
	assert_nt_live_resize_instant_shell("winxp", "winxp.vds.br", "winxp", 1280, 696);
}
