//! The Windows XP boot screen of src/dom/vibebox/osBootSplash.ts (WINXP_SCREEN), drawn the same
//! way: ntoskrnl's boot bitmap (public/vibedos-boot/winxp-boot.png) on the 640x480 16-colour
//! mode, faded in over 19 palette steps of 80.11 ms (winxp-fade.png holds the 16-entry palette
//! of each step), then the progress cells (winxp-bar.png, 18 cells of 118x9) at (259, 354), one
//! cell per 80.11 ms from step 20 on.

use std::collections::HashMap;
use std::path::Path;

use crate::devtools::read_png;

pub const W: u32 = 640;
pub const H: u32 = 480;
const STEP_MS: f64 = 80.11;
const SPRITE: (u32, u32, u32, u32, u32) = (259, 354, 118, 9, 18);

pub struct XpSplash {
	/// palette index of every screen pixel, against the last fade step's palette
	index: Vec<u8>,
	/// fade steps x 16 entries of RGBA
	palettes: Vec<u8>,
	steps: usize,
	sheet: (u32, Vec<u8>),
}

impl XpSplash {
	pub fn load(boot_dir: &Path) -> Result<XpSplash, String> {
		let (bw, bh, boot) = read_png(&boot_dir.join("winxp-boot.png"))?;
		if (bw, bh) != (W, H) {
			return Err(format!("winxp-boot.png is {bw}x{bh}"));
		}
		let (fw, fh, palettes) = read_png(&boot_dir.join("winxp-fade.png"))?;
		if fw != 16 {
			return Err("winxp-fade.png must be 16 entries wide".into());
		}
		let (sw, _, sheet) = read_png(&boot_dir.join("winxp-bar.png"))?;
		// the lowest index wins for a colour that appears twice, as prepareFade's
		// descending loop leaves it
		let last = (fh as usize - 1) * 16 * 4;
		let mut lookup = HashMap::new();
		for i in (0..16).rev() {
			let p = &palettes[last + i * 4..last + i * 4 + 3];
			lookup.insert((p[0], p[1], p[2]), i as u8);
		}
		let index = boot.chunks(4).map(|p| lookup.get(&(p[0], p[1], p[2])).copied().unwrap_or(0)).collect();
		Ok(XpSplash { index, palettes, steps: fh as usize, sheet: (sw, sheet) })
	}

	/// The canvas `elapsed_ms` after show().
	pub fn frame(&self, elapsed_ms: f64) -> Vec<u8> {
		let step = ((elapsed_ms / STEP_MS).floor() as usize).min(self.steps - 1);
		let row = step * 16 * 4;
		let mut px = Vec::with_capacity((W * H * 4) as usize);
		for &i in &self.index {
			let c = row + i as usize * 4;
			px.extend_from_slice(&[self.palettes[c], self.palettes[c + 1], self.palettes[c + 2], 255]);
		}
		let start = 20.0 * STEP_MS;
		if elapsed_ms >= start {
			let cell = ((elapsed_ms - start) / STEP_MS).floor() as u32 % SPRITE.4;
			self.draw_cell(&mut px, cell);
		}
		px
	}

	fn draw_cell(&self, px: &mut [u8], cell: u32) {
		let (x0, y0, cw, ch, _) = SPRITE;
		let (sw, sheet) = (&self.sheet.0, &self.sheet.1);
		for y in 0..ch {
			for x in 0..cw {
				let s = ((y * sw + cell * cw + x) * 4) as usize;
				let d = (((y0 + y) * W + x0 + x) * 4) as usize;
				px[d..d + 4].copy_from_slice(&sheet[s..s + 4]);
			}
		}
	}

	/// The frame that matches a captured canvas best, over the times the capture could have
	/// been taken at (any fade step, any progress cell): returns (elapsed ms, differing pixels).
	pub fn best_match(&self, reference: &[u8]) -> (f64, usize) {
		let mut best = (0.0, usize::MAX);
		for k in 0..(20 + SPRITE.4 as usize) {
			let t = k as f64 * STEP_MS + 1.0;
			let f = self.frame(t);
			let d = f.chunks(4).zip(reference.chunks(4)).filter(|(a, b)| a[..3] != b[..3]).count();
			if d < best.1 {
				best = (t, d);
			}
		}
		best
	}
}
