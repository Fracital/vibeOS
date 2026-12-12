//! Canvas 2D bitmaps of vibeNative apps: premultiplied RGBA8 in Rust, drawn by the host
//! functions prelude.js calls (rects, paths, images, text, image data) and handed to vibe-html
//! with html_dom_canvas_put once per frame when they changed.

pub type Mat = [f32; 6];

pub const IDENTITY: Mat = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];

pub fn apply(m: &Mat, x: f32, y: f32) -> (f32, f32) {
	(m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5])
}

fn invert(m: &Mat) -> Option<Mat> {
	let det = m[0] * m[3] - m[1] * m[2];
	if det.abs() < 1e-12 {
		return None;
	}
	let id = 1.0 / det;
	let a = m[3] * id;
	let b = -m[1] * id;
	let c = -m[2] * id;
	let d = m[0] * id;
	Some([a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])])
}

/// A decoded image: premultiplied RGBA8.
pub struct Image {
	pub w: u32,
	pub h: u32,
	pub px: Vec<u8>,
}

pub fn premultiply(px: &mut [u8]) {
	for p in px.chunks_exact_mut(4) {
		let a = p[3] as u32;
		if a != 255 {
			p[0] = ((p[0] as u32 * a + 127) / 255) as u8;
			p[1] = ((p[1] as u32 * a + 127) / 255) as u8;
			p[2] = ((p[2] as u32 * a + 127) / 255) as u8;
		}
	}
}

pub fn unpremultiply(px: &mut [u8]) {
	for p in px.chunks_exact_mut(4) {
		let a = p[3] as u32;
		if a != 255 && a != 0 {
			p[0] = ((p[0] as u32 * 255 + a / 2) / a).min(255) as u8;
			p[1] = ((p[1] as u32 * 255 + a / 2) / a).min(255) as u8;
			p[2] = ((p[2] as u32 * 255 + a / 2) / a).min(255) as u8;
		}
	}
}

/// Decodes PNG, JPEG, GIF (first frame), BMP or TGA through vibe-html's stb_image.
pub fn decode(bytes: &[u8]) -> Option<Image> {
	let (mut w, mut h, mut n) = (0, 0, 0);
	let p = unsafe { super::ffi::stbi_load_from_memory(bytes.as_ptr(), bytes.len() as i32, &mut w, &mut h, &mut n, 4) };
	if p.is_null() {
		return None;
	}
	let mut px = unsafe { std::slice::from_raw_parts(p, (w * h * 4) as usize) }.to_vec();
	unsafe { super::ffi::stbi_image_free(p as *mut _) };
	premultiply(&mut px);
	Some(Image { w: w as u32, h: h as u32, px })
}

#[derive(Clone, Copy, PartialEq)]
pub enum Op {
	SourceOver,
	Copy,
	DestinationOut,
	Lighter,
}

pub fn op_from(s: &str) -> Op {
	match s {
		"copy" => Op::Copy,
		"destination-out" => Op::DestinationOut,
		"lighter" => Op::Lighter,
		_ => Op::SourceOver,
	}
}

pub struct Canvas {
	pub w: u32,
	pub h: u32,
	/// premultiplied RGBA8
	pub px: Vec<u8>,
	pub dirty: bool,
	/// a bound Rust surface replaces the bitmap
	pub surface: Option<String>,
	pub surface_seq: u64,
}

impl Canvas {
	pub fn new(w: u32, h: u32) -> Canvas {
		Canvas { w, h, px: vec![0; (w * h * 4) as usize], dirty: true, surface: None, surface_seq: u64::MAX }
	}

	pub fn resize(&mut self, w: u32, h: u32) {
		self.w = w;
		self.h = h;
		self.px = vec![0; (w as usize) * (h as usize) * 4];
		self.dirty = true;
	}

	#[inline]
	fn blend(&mut self, i: usize, c: [f32; 4], cov: f32, op: Op) {
		let p = &mut self.px[i..i + 4];
		let sa = c[3] * cov;
		match op {
			Op::SourceOver => {
				let k = 1.0 - sa;
				for ch in 0..3 {
					p[ch] = (c[ch] * cov * 255.0 + p[ch] as f32 * k + 0.5).min(255.0) as u8;
				}
				p[3] = (sa * 255.0 + p[3] as f32 * k + 0.5).min(255.0) as u8;
			}
			Op::Copy => {
				for ch in 0..3 {
					p[ch] = (c[ch] * cov * 255.0 + p[ch] as f32 * (1.0 - cov) + 0.5) as u8;
				}
				p[3] = (sa * 255.0 + p[3] as f32 * (1.0 - cov) + 0.5) as u8;
			}
			Op::DestinationOut => {
				let k = 1.0 - sa;
				for ch in 0..4 {
					p[ch] = (p[ch] as f32 * k + 0.5) as u8;
				}
			}
			Op::Lighter => {
				for ch in 0..3 {
					p[ch] = (p[ch] as f32 + c[ch] * cov * 255.0).min(255.0) as u8;
				}
				p[3] = (p[3] as f32 + sa * 255.0).min(255.0) as u8;
			}
		}
	}

	/// Fills polygons (device px) with nonzero or even-odd winding, anti-aliased with 4 sample
	/// rows per pixel row and exact horizontal span coverage. `c` is premultiplied 0..1.
	pub fn fill_polys(&mut self, polys: &[Vec<(f32, f32)>], c: [f32; 4], evenodd: bool, op: Op) {
		let (mut y0, mut y1) = (f32::MAX, f32::MIN);
		let mut edges: Vec<(f32, f32, f32, f32, i32)> = Vec::new();
		for poly in polys {
			let n = poly.len();
			if n < 3 {
				continue;
			}
			for i in 0..n {
				let (ax, ay) = poly[i];
				let (bx, by) = poly[(i + 1) % n];
				if ay == by {
					continue;
				}
				let (dir, (x0, ya), (x1, yb)) = if ay < by { (1, (ax, ay), (bx, by)) } else { (-1, (bx, by), (ax, ay)) };
				edges.push((x0, ya, x1, yb, dir));
				y0 = y0.min(ya);
				y1 = y1.max(yb);
			}
		}
		if edges.is_empty() {
			return;
		}
		let w = self.w as usize;
		let ys = (y0.floor().max(0.0)) as i32;
		let ye = (y1.ceil().min(self.h as f32)) as i32;
		let mut acc = vec![0f32; w + 2];
		let mut xs: Vec<(f32, i32)> = Vec::new();
		const SUB: i32 = 4;
		for py in ys..ye {
			acc.iter_mut().for_each(|v| *v = 0.0);
			let (mut minx, mut maxx) = (w as i32, -1);
			for s in 0..SUB {
				let sy = py as f32 + (s as f32 + 0.5) / SUB as f32;
				xs.clear();
				for &(x0, ya, x1, yb, dir) in &edges {
					if sy >= ya && sy < yb {
						xs.push((x0 + (sy - ya) / (yb - ya) * (x1 - x0), dir));
					}
				}
				if xs.is_empty() {
					continue;
				}
				xs.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
				let mut wind = 0;
				for k in 0..xs.len() {
					let inside_before = if evenodd { wind & 1 != 0 } else { wind != 0 };
					wind += if evenodd { 1 } else { xs[k].1 };
					let inside = if evenodd { wind & 1 != 0 } else { wind != 0 };
					if !inside_before && inside {
						// span starts at xs[k]; find where it ends
						let start = xs[k].0;
						let mut w2 = wind;
						let mut end = start;
						for x in xs.iter().skip(k + 1) {
							w2 += if evenodd { 1 } else { x.1 };
							let ins = if evenodd { w2 & 1 != 0 } else { w2 != 0 };
							if !ins {
								end = x.0;
								break;
							}
						}
						let a = start.max(0.0);
						let b = end.min(w as f32);
						if b <= a {
							continue;
						}
						let ia = a.floor() as usize;
						let ib = b.floor() as usize;
						let wgt = 1.0 / SUB as f32;
						if ia == ib {
							acc[ia] += (b - a) * wgt;
						} else {
							acc[ia] += (ia as f32 + 1.0 - a) * wgt;
							for v in acc.iter_mut().take(ib).skip(ia + 1) {
								*v += wgt;
							}
							if ib < w {
								acc[ib] += (b - ib as f32) * wgt;
							}
						}
						minx = minx.min(ia as i32);
						maxx = maxx.max(ib.min(w - 1) as i32);
					}
				}
			}
			if maxx < minx {
				continue;
			}
			let row = py as usize * w * 4;
			for x in minx..=maxx {
				let cov = acc[x as usize].min(1.0);
				if cov > 0.001 {
					self.blend(row + x as usize * 4, c, cov, op);
				}
			}
		}
		self.dirty = true;
	}

	pub fn fill_rect(&mut self, x: f32, y: f32, w: f32, h: f32, m: &Mat, c: [f32; 4], op: Op) {
		let p = [apply(m, x, y), apply(m, x + w, y), apply(m, x + w, y + h), apply(m, x, y + h)];
		self.fill_polys(&[p.to_vec()], c, false, op);
	}

	pub fn clear_rect(&mut self, x: f32, y: f32, w: f32, h: f32, m: &Mat) {
		let (ax, ay) = apply(m, x, y);
		let (bx, by) = apply(m, x + w, y + h);
		let (x0, x1) = (ax.min(bx).round().max(0.0) as usize, ax.max(bx).round().min(self.w as f32) as usize);
		let (y0, y1) = (ay.min(by).round().max(0.0) as usize, ay.max(by).round().min(self.h as f32) as usize);
		for yy in y0..y1 {
			let r = (yy * self.w as usize + x0) * 4;
			let e = (yy * self.w as usize + x1) * 4;
			if e > r {
				self.px[r..e].fill(0);
			}
		}
		self.dirty = true;
	}

	/// Strokes polylines as quads per segment plus square joins (good enough for UI lines).
	pub fn stroke_polys(&mut self, polys: &[(Vec<(f32, f32)>, bool)], lw: f32, c: [f32; 4], op: Op) {
		let hw = (lw / 2.0).max(0.35);
		let mut quads = Vec::new();
		for (pts, closed) in polys {
			let n = pts.len();
			if n < 2 {
				continue;
			}
			let segs = if *closed { n } else { n - 1 };
			for i in 0..segs {
				let (ax, ay) = pts[i];
				let (bx, by) = pts[(i + 1) % n];
				let (dx, dy) = (bx - ax, by - ay);
				let len = (dx * dx + dy * dy).sqrt();
				if len < 1e-6 {
					continue;
				}
				let (nx, ny) = (-dy / len * hw, dx / len * hw);
				quads.push(vec![(ax + nx, ay + ny), (bx + nx, by + ny), (bx - nx, by - ny), (ax - nx, ay - ny)]);
				// joins: a square of the half width at each inner vertex
				if i + 1 < segs || *closed {
					quads.push(vec![(bx - hw, by - hw), (bx + hw, by - hw), (bx + hw, by + hw), (bx - hw, by + hw)]);
				}
			}
		}
		self.fill_polys(&quads, c, false, op);
	}

	/// drawImage: source rect (sx, sy, sw, sh) of `src` to the dest rect in user space under m.
	#[allow(clippy::too_many_arguments)]
	pub fn draw_image(&mut self, src: &[u8], iw: u32, ih: u32, s: [f32; 4], d: [f32; 4], m: &Mat, alpha: f32, smooth: bool, op: Op) {
		if s[2] == 0.0 || s[3] == 0.0 || d[2] == 0.0 || d[3] == 0.0 || iw == 0 || ih == 0 {
			return;
		}
		let corners = [apply(m, d[0], d[1]), apply(m, d[0] + d[2], d[1]), apply(m, d[0] + d[2], d[1] + d[3]), apply(m, d[0], d[1] + d[3])];
		let minx = corners.iter().map(|c| c.0).fold(f32::MAX, f32::min).floor().max(0.0) as i32;
		let maxx = corners.iter().map(|c| c.0).fold(f32::MIN, f32::max).ceil().min(self.w as f32) as i32;
		let miny = corners.iter().map(|c| c.1).fold(f32::MAX, f32::min).floor().max(0.0) as i32;
		let maxy = corners.iter().map(|c| c.1).fold(f32::MIN, f32::max).ceil().min(self.h as f32) as i32;
		let Some(inv) = invert(m) else { return };
		let (kx, ky) = (s[2] / d[2], s[3] / d[3]);
		let axis = m[1] == 0.0 && m[2] == 0.0;
		let cw = self.w as usize;
		for py in miny..maxy {
			for px in minx..maxx {
				let (ux, uy) = apply(&inv, px as f32 + 0.5, py as f32 + 0.5);
				let (fx, fy) = ((ux - d[0]) / d[2], (uy - d[1]) / d[3]);
				if !(0.0..1.0).contains(&fx) || !(0.0..1.0).contains(&fy) {
					continue;
				}
				let (sxf, syf) = (s[0] + (ux - d[0]) * kx, s[1] + (uy - d[1]) * ky);
				let c = if smooth && !(axis && (kx - 1.0).abs() < 1e-4 && (ky - 1.0).abs() < 1e-4) {
					bilinear(src, iw, ih, sxf - 0.5, syf - 0.5, s)
				} else {
					let xi = (sxf.floor() as i32).clamp(0, iw as i32 - 1) as usize;
					let yi = (syf.floor() as i32).clamp(0, ih as i32 - 1) as usize;
					let o = (yi * iw as usize + xi) * 4;
					[src[o] as f32 / 255.0, src[o + 1] as f32 / 255.0, src[o + 2] as f32 / 255.0, src[o + 3] as f32 / 255.0]
				};
				if c[3] <= 0.0 && op == Op::SourceOver {
					continue;
				}
				let c = [c[0] * alpha, c[1] * alpha, c[2] * alpha, c[3] * alpha];
				self.blend((py as usize * cw + px as usize) * 4, c, 1.0, op);
			}
		}
		self.dirty = true;
	}

	/// putImageData: straight RGBA `data` (iw x ih), its dirty rect placed at (dx, dy).
	#[allow(clippy::too_many_arguments)]
	pub fn put_image_data(&mut self, data: &[u8], iw: u32, ih: u32, dx: i32, dy: i32, rx: i32, ry: i32, rw: i32, rh: i32) {
		let x0 = rx.max(0).max(-dx);
		let y0 = ry.max(0).max(-dy);
		let x1 = (rx + rw).min(iw as i32).min(self.w as i32 - dx);
		let y1 = (ry + rh).min(ih as i32).min(self.h as i32 - dy);
		if x1 <= x0 || y1 <= y0 {
			return;
		}
		for y in y0..y1 {
			let s = (y as usize * iw as usize + x0 as usize) * 4;
			let e = (y as usize * iw as usize + x1 as usize) * 4;
			let d = ((y + dy) as usize * self.w as usize + (x0 + dx) as usize) * 4;
			let dst = &mut self.px[d..d + (e - s)];
			dst.copy_from_slice(&data[s..e]);
			premultiply(dst);
		}
		self.dirty = true;
	}

	/// getImageData: straight RGBA of the rect (outside the canvas reads transparent).
	pub fn get_image_data(&self, x: i32, y: i32, w: u32, h: u32) -> Vec<u8> {
		let mut out = vec![0u8; (w as usize) * (h as usize) * 4];
		for yy in 0..h as i32 {
			let sy = y + yy;
			if sy < 0 || sy >= self.h as i32 {
				continue;
			}
			for xx in 0..w as i32 {
				let sx = x + xx;
				if sx < 0 || sx >= self.w as i32 {
					continue;
				}
				let s = (sy as usize * self.w as usize + sx as usize) * 4;
				let d = (yy as usize * w as usize + xx as usize) * 4;
				out[d..d + 4].copy_from_slice(&self.px[s..s + 4]);
			}
		}
		unpremultiply(&mut out);
		out
	}

	pub fn coverage(&mut self, x: i32, y: i32, cov: u8, c: [f32; 4], op: Op) {
		if x < 0 || y < 0 || x >= self.w as i32 || y >= self.h as i32 {
			return;
		}
		let i = (y as usize * self.w as usize + x as usize) * 4;
		self.blend(i, c, cov as f32 / 255.0, op);
	}

	/// The bitmap as straight RGBA (what html_dom_canvas_put takes).
	pub fn straight(&self) -> Vec<u8> {
		let mut v = self.px.clone();
		unpremultiply(&mut v);
		v
	}
}

fn bilinear(src: &[u8], iw: u32, ih: u32, x: f32, y: f32, s: [f32; 4]) -> [f32; 4] {
	let (lx, ly) = (s[0].floor().max(0.0) as i32, s[1].floor().max(0.0) as i32);
	let (hx, hy) = (((s[0] + s[2]).ceil() as i32).min(iw as i32) - 1, ((s[1] + s[3]).ceil() as i32).min(ih as i32) - 1);
	let x0 = x.floor();
	let y0 = y.floor();
	let (fx, fy) = (x - x0, y - y0);
	let at = |xi: i32, yi: i32| -> [f32; 4] {
		let xi = xi.clamp(lx, hx.max(lx)) as usize;
		let yi = yi.clamp(ly, hy.max(ly)) as usize;
		let o = (yi * iw as usize + xi) * 4;
		[src[o] as f32, src[o + 1] as f32, src[o + 2] as f32, src[o + 3] as f32]
	};
	let (a, b, c, d) = (at(x0 as i32, y0 as i32), at(x0 as i32 + 1, y0 as i32), at(x0 as i32, y0 as i32 + 1), at(x0 as i32 + 1, y0 as i32 + 1));
	let mut out = [0f32; 4];
	for i in 0..4 {
		let top = a[i] + (b[i] - a[i]) * fx;
		let bot = c[i] + (d[i] - c[i]) * fx;
		out[i] = (top + (bot - top) * fy) / 255.0;
	}
	out
}

/// CSS color to premultiplied 0..1 (named colors limited to the common ones).
pub fn parse_color(s: &str) -> Option<[f32; 4]> {
	let s = s.trim().to_ascii_lowercase();
	let straight = if let Some(h) = s.strip_prefix('#') {
		let v: Vec<u32> = h.chars().filter_map(|c| c.to_digit(16)).collect();
		match v.len() {
			3 => [v[0] * 17, v[1] * 17, v[2] * 17, 255],
			4 => [v[0] * 17, v[1] * 17, v[2] * 17, v[3] * 17],
			6 => [v[0] * 16 + v[1], v[2] * 16 + v[3], v[4] * 16 + v[5], 255],
			8 => [v[0] * 16 + v[1], v[2] * 16 + v[3], v[4] * 16 + v[5], v[6] * 16 + v[7]],
			_ => return None,
		}
		.map(|x| x as f32 / 255.0)
	} else if let Some(inner) = s.strip_prefix("rgba(").or_else(|| s.strip_prefix("rgb(")) {
		let inner = inner.trim_end_matches(')');
		let parts: Vec<&str> = inner.split(|c| c == ',' || c == '/' || c == ' ').filter(|p| !p.is_empty()).collect();
		let num = |p: &str, scale: f32| -> f32 {
			if let Some(pc) = p.strip_suffix('%') {
				pc.parse::<f32>().unwrap_or(0.0) / 100.0
			} else {
				p.parse::<f32>().unwrap_or(0.0) / scale
			}
		};
		if parts.len() < 3 {
			return None;
		}
		[num(parts[0], 255.0), num(parts[1], 255.0), num(parts[2], 255.0), parts.get(3).map(|p| num(p, 1.0)).unwrap_or(1.0)]
	} else {
		let rgb: (u8, u8, u8) = match s.as_str() {
			"transparent" => return Some([0.0; 4]),
			"black" => (0, 0, 0),
			"white" => (255, 255, 255),
			"red" => (255, 0, 0),
			"green" => (0, 128, 0),
			"lime" => (0, 255, 0),
			"blue" => (0, 0, 255),
			"yellow" => (255, 255, 0),
			"cyan" | "aqua" => (0, 255, 255),
			"magenta" | "fuchsia" => (255, 0, 255),
			"gray" | "grey" => (128, 128, 128),
			"silver" => (192, 192, 192),
			"maroon" => (128, 0, 0),
			"navy" => (0, 0, 128),
			"teal" => (0, 128, 128),
			"olive" => (128, 128, 0),
			"purple" => (128, 0, 128),
			"orange" => (255, 165, 0),
			"darkgray" | "darkgrey" => (169, 169, 169),
			"lightgray" | "lightgrey" => (211, 211, 211),
			_ => return None,
		};
		[rgb.0 as f32 / 255.0, rgb.1 as f32 / 255.0, rgb.2 as f32 / 255.0, 1.0]
	};
	let a = straight[3].clamp(0.0, 1.0);
	Some([straight[0].clamp(0.0, 1.0) * a, straight[1].clamp(0.0, 1.0) * a, straight[2].clamp(0.0, 1.0) * a, a])
}
