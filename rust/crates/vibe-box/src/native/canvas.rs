//! Canvas 2D bitmaps of vibeNative apps: premultiplied RGBA8 in Rust, drawn by the host
//! functions prelude.js calls (rects, paths, gradients, clip masks, images, text, image data)
//! and handed to vibe-html with html_dom_canvas_put once per frame when they changed.

pub type Mat = [f32; 6];

pub const IDENTITY: Mat = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];

pub fn apply(m: &Mat, x: f32, y: f32) -> (f32, f32) {
	(m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5])
}

pub fn invert(m: &Mat) -> Option<Mat> {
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
	SourceIn,
	SourceOut,
	SourceAtop,
	DestinationOver,
	DestinationIn,
	DestinationOut,
	DestinationAtop,
	Copy,
	Lighter,
	Xor,
	Multiply,
	Screen,
}

pub fn op_from(s: &str) -> Op {
	match s {
		"copy" => Op::Copy,
		"source-in" => Op::SourceIn,
		"source-out" => Op::SourceOut,
		"source-atop" => Op::SourceAtop,
		"destination-over" => Op::DestinationOver,
		"destination-in" => Op::DestinationIn,
		"destination-out" => Op::DestinationOut,
		"destination-atop" => Op::DestinationAtop,
		"lighter" => Op::Lighter,
		"xor" => Op::Xor,
		"multiply" => Op::Multiply,
		"screen" => Op::Screen,
		_ => Op::SourceOver,
	}
}

#[derive(Clone, Copy, PartialEq)]
pub enum LineCap {
	Butt,
	Round,
	Square,
}

pub fn cap_from(s: &str) -> LineCap {
	match s {
		"round" => LineCap::Round,
		"square" => LineCap::Square,
		_ => LineCap::Butt,
	}
}

#[derive(Clone, Copy, PartialEq)]
pub enum LineJoin {
	Miter,
	Bevel,
	Round,
}

pub fn join_from(s: &str) -> LineJoin {
	match s {
		"round" => LineJoin::Round,
		"bevel" => LineJoin::Bevel,
		_ => LineJoin::Miter,
	}
}

pub struct StrokeOpts<'a> {
	pub width: f32,
	pub cap: LineCap,
	pub join: LineJoin,
	pub miter_limit: f32,
	pub dash: &'a [f32],
	pub dash_offset: f32,
}

impl Default for StrokeOpts<'static> {
	fn default() -> Self {
		StrokeOpts { width: 1.0, cap: LineCap::Butt, join: LineJoin::Miter, miter_limit: 10.0, dash: &[], dash_offset: 0.0 }
	}
}

/// Fill or stroke paint: solid premultiplied RGBA or a linear/radial gradient evaluated in
/// user space through the inverse canvas transform.
#[derive(Clone)]
pub enum Paint {
	Solid([f32; 4]),
	Linear {
		x0: f32,
		y0: f32,
		dx: f32,
		dy: f32,
		len_sq: f32,
		inv: Mat,
		stops: Vec<(f32, [f32; 4])>,
		alpha: f32,
	},
	Radial {
		x0: f32,
		y0: f32,
		r0: f32,
		x1: f32,
		y1: f32,
		r1: f32,
		inv: Mat,
		stops: Vec<(f32, [f32; 4])>,
		alpha: f32,
	},
}

impl Paint {
	pub fn linear(x0: f32, y0: f32, x1: f32, y1: f32, m: &Mat, mut stops: Vec<(f32, [f32; 4])>, alpha: f32) -> Paint {
		stops.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
		let dx = x1 - x0;
		let dy = y1 - y0;
		let len_sq = dx * dx + dy * dy;
		let inv = invert(m).unwrap_or(IDENTITY);
		Paint::Linear { x0, y0, dx, dy, len_sq, inv, stops, alpha }
	}

	pub fn radial(x0: f32, y0: f32, r0: f32, x1: f32, y1: f32, r1: f32, m: &Mat, mut stops: Vec<(f32, [f32; 4])>, alpha: f32) -> Paint {
		stops.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
		let inv = invert(m).unwrap_or(IDENTITY);
		Paint::Radial { x0, y0, r0, x1, y1, r1, inv, stops, alpha }
	}

	#[inline]
	pub fn sample(&self, px: f32, py: f32) -> [f32; 4] {
		match self {
			Paint::Solid(c) => *c,
			Paint::Linear { x0, y0, dx, dy, len_sq, inv, stops, alpha } => {
				if stops.is_empty() {
					return [0.0; 4];
				}
				if *len_sq < 1e-12 {
					let c = stops.last().unwrap().1;
					return [c[0] * alpha, c[1] * alpha, c[2] * alpha, c[3] * alpha];
				}
				let (ux, uy) = apply(inv, px + 0.5, py + 0.5);
				let t = ((ux - x0) * dx + (uy - y0) * dy) / len_sq;
				let c = sample_stops(stops, t);
				[c[0] * alpha, c[1] * alpha, c[2] * alpha, c[3] * alpha]
			}
			Paint::Radial { x0, y0, r0, x1, y1, r1, inv, stops, alpha } => {
				if stops.is_empty() {
					return [0.0; 4];
				}
				let (ux, uy) = apply(inv, px + 0.5, py + 0.5);
				let cx = x1 - x0;
				let cy = y1 - y0;
				let dr = r1 - r0;
				let ox = ux - x0;
				let oy = uy - y0;
				let a = cx * cx + cy * cy - dr * dr;
				let b = -2.0 * (ox * cx + oy * cy + r0 * dr);
				let c_term = ox * ox + oy * oy - r0 * r0;
				let t = if a.abs() < 1e-9 {
					if b.abs() < 1e-9 {
						return [0.0; 4];
					}
					let root = -c_term / b;
					if r0 + root * dr >= 0.0 {
						root
					} else {
						return [0.0; 4];
					}
				} else {
					let disc = b * b - 4.0 * a * c_term;
					if disc < 0.0 {
						return [0.0; 4];
					}
					let sq = disc.sqrt();
					let t1 = (-b + sq) / (2.0 * a);
					let t2 = (-b - sq) / (2.0 * a);
					let (hi, lo) = if t1 > t2 { (t1, t2) } else { (t2, t1) };
					if r0 + hi * dr >= 0.0 {
						hi
					} else if r0 + lo * dr >= 0.0 {
						lo
					} else {
						return [0.0; 4];
					}
				};
				let col = sample_stops(stops, t);
				[col[0] * alpha, col[1] * alpha, col[2] * alpha, col[3] * alpha]
			}
		}
	}
}

#[inline]
fn sample_stops(stops: &[(f32, [f32; 4])], t: f32) -> [f32; 4] {
	let t = t.clamp(0.0, 1.0);
	if t <= stops[0].0 {
		return stops[0].1;
	}
	let last = stops.len() - 1;
	if t >= stops[last].0 {
		return stops[last].1;
	}
	for i in 0..last {
		let (o0, c0) = stops[i];
		let (o1, c1) = stops[i + 1];
		if t >= o0 && t <= o1 {
			let span = o1 - o0;
			let f = if span <= 1e-6 { 1.0 } else { (t - o0) / span };
			return [
				c0[0] + (c1[0] - c0[0]) * f,
				c0[1] + (c1[1] - c0[1]) * f,
				c0[2] + (c1[2] - c0[2]) * f,
				c0[3] + (c1[3] - c0[3]) * f,
			];
		}
	}
	stops[last].1
}

pub struct Canvas {
	pub w: u32,
	pub h: u32,
	/// premultiplied RGBA8
	pub px: Vec<u8>,
	/// optional active clip coverage mask (0..255 per pixel); None means unclipped
	pub clip: Option<Vec<u8>>,
	clip_stack: Vec<Option<Vec<u8>>>,
	pub dirty: bool,
	/// a bound Rust surface replaces the bitmap
	pub surface: Option<String>,
	pub surface_seq: u64,
}

impl Canvas {
	pub fn new(w: u32, h: u32) -> Canvas {
		Canvas {
			w,
			h,
			px: vec![0; (w as usize) * (h as usize) * 4],
			clip: None,
			clip_stack: Vec::new(),
			dirty: true,
			surface: None,
			surface_seq: u64::MAX,
		}
	}

	pub fn resize(&mut self, w: u32, h: u32) {
		self.w = w;
		self.h = h;
		self.px = vec![0; (w as usize) * (h as usize) * 4];
		self.clip = None;
		self.clip_stack.clear();
		self.dirty = true;
	}

	pub fn save(&mut self) {
		self.clip_stack.push(self.clip.clone());
	}

	pub fn restore(&mut self) {
		if let Some(prev) = self.clip_stack.pop() {
			self.clip = prev;
		}
	}

	pub fn reset_clip(&mut self) {
		self.clip = None;
		self.clip_stack.clear();
	}

	/// Intersects the current clip region with the rasterized coverage of `polys`.
	pub fn clip_polys(&mut self, polys: &[Vec<(f32, f32)>], evenodd: bool) {
		let w = self.w as usize;
		let h = self.h as usize;
		if w == 0 || h == 0 {
			return;
		}
		let mut mask = vec![0u8; w * h];
		rasterize_polys(polys, w, h, evenodd, |py, minx, maxx, acc| {
			let row = py * w;
			for x in minx..=maxx {
				let cov = acc[x].min(1.0);
				if cov > 0.001 {
					mask[row + x] = (cov * 255.0 + 0.5) as u8;
				}
			}
		});
		match &mut self.clip {
			Some(existing) => {
				for (e, m) in existing.iter_mut().zip(mask.iter()) {
					*e = ((*e as u32 * *m as u32 + 127) / 255) as u8;
				}
			}
			None => self.clip = Some(mask),
		}
	}

	#[inline]
	fn blend(&mut self, px_idx: usize, c: [f32; 4], mut cov: f32, op: Op) {
		if let Some(mask) = &self.clip {
			let m = mask[px_idx];
			if m == 0 {
				return;
			}
			if m < 255 {
				cov *= m as f32 / 255.0;
			}
		}
		let i = px_idx * 4;
		let p = &mut self.px[i..i + 4];
		let sr = c[0] * cov;
		let sg = c[1] * cov;
		let sb = c[2] * cov;
		let sa = c[3] * cov;
		match op {
			Op::SourceOver => {
				let k = 1.0 - sa;
				p[0] = (sr * 255.0 + p[0] as f32 * k + 0.5).min(255.0) as u8;
				p[1] = (sg * 255.0 + p[1] as f32 * k + 0.5).min(255.0) as u8;
				p[2] = (sb * 255.0 + p[2] as f32 * k + 0.5).min(255.0) as u8;
				p[3] = (sa * 255.0 + p[3] as f32 * k + 0.5).min(255.0) as u8;
			}
			Op::Copy => {
				let k = 1.0 - cov;
				p[0] = (sr * 255.0 + p[0] as f32 * k + 0.5).min(255.0) as u8;
				p[1] = (sg * 255.0 + p[1] as f32 * k + 0.5).min(255.0) as u8;
				p[2] = (sb * 255.0 + p[2] as f32 * k + 0.5).min(255.0) as u8;
				p[3] = (sa * 255.0 + p[3] as f32 * k + 0.5).min(255.0) as u8;
			}
			Op::SourceIn => {
				let da = p[3] as f32 / 255.0;
				let k = 1.0 - cov;
				p[0] = (sr * da * 255.0 + p[0] as f32 * k + 0.5).min(255.0) as u8;
				p[1] = (sg * da * 255.0 + p[1] as f32 * k + 0.5).min(255.0) as u8;
				p[2] = (sb * da * 255.0 + p[2] as f32 * k + 0.5).min(255.0) as u8;
				p[3] = (sa * da * 255.0 + p[3] as f32 * k + 0.5).min(255.0) as u8;
			}
			Op::SourceOut => {
				let inv_da = 1.0 - p[3] as f32 / 255.0;
				let k = 1.0 - cov;
				p[0] = (sr * inv_da * 255.0 + p[0] as f32 * k + 0.5).min(255.0) as u8;
				p[1] = (sg * inv_da * 255.0 + p[1] as f32 * k + 0.5).min(255.0) as u8;
				p[2] = (sb * inv_da * 255.0 + p[2] as f32 * k + 0.5).min(255.0) as u8;
				p[3] = (sa * inv_da * 255.0 + p[3] as f32 * k + 0.5).min(255.0) as u8;
			}
			Op::SourceAtop => {
				let da = p[3] as f32 / 255.0;
				let inv_sa = 1.0 - sa;
				p[0] = ((sr * da) * 255.0 + p[0] as f32 * inv_sa + 0.5).min(255.0) as u8;
				p[1] = ((sg * da) * 255.0 + p[1] as f32 * inv_sa + 0.5).min(255.0) as u8;
				p[2] = ((sb * da) * 255.0 + p[2] as f32 * inv_sa + 0.5).min(255.0) as u8;
			}
			Op::DestinationOver => {
				let inv_da = 1.0 - p[3] as f32 / 255.0;
				p[0] = (p[0] as f32 + sr * inv_da * 255.0 + 0.5).min(255.0) as u8;
				p[1] = (p[1] as f32 + sg * inv_da * 255.0 + 0.5).min(255.0) as u8;
				p[2] = (p[2] as f32 + sb * inv_da * 255.0 + 0.5).min(255.0) as u8;
				p[3] = (p[3] as f32 + sa * inv_da * 255.0 + 0.5).min(255.0) as u8;
			}
			Op::DestinationIn => {
				let k = sa + (1.0 - cov);
				for ch in 0..4 {
					p[ch] = (p[ch] as f32 * k + 0.5).min(255.0) as u8;
				}
			}
			Op::DestinationOut => {
				let k = 1.0 - sa;
				for ch in 0..4 {
					p[ch] = (p[ch] as f32 * k + 0.5) as u8;
				}
			}
			Op::DestinationAtop => {
				let inv_da = 1.0 - p[3] as f32 / 255.0;
				let k = sa + (1.0 - cov);
				p[0] = (p[0] as f32 * k + sr * inv_da * 255.0 + 0.5).min(255.0) as u8;
				p[1] = (p[1] as f32 * k + sg * inv_da * 255.0 + 0.5).min(255.0) as u8;
				p[2] = (p[2] as f32 * k + sb * inv_da * 255.0 + 0.5).min(255.0) as u8;
				p[3] = (sa * 255.0 + p[3] as f32 * (1.0 - cov) + 0.5).min(255.0) as u8;
			}
			Op::Lighter => {
				p[0] = (p[0] as f32 + sr * 255.0).min(255.0) as u8;
				p[1] = (p[1] as f32 + sg * 255.0).min(255.0) as u8;
				p[2] = (p[2] as f32 + sb * 255.0).min(255.0) as u8;
				p[3] = (p[3] as f32 + sa * 255.0).min(255.0) as u8;
			}
			Op::Xor => {
				let inv_da = 1.0 - p[3] as f32 / 255.0;
				let inv_sa = 1.0 - sa;
				p[0] = (sr * inv_da * 255.0 + p[0] as f32 * inv_sa + 0.5).min(255.0) as u8;
				p[1] = (sg * inv_da * 255.0 + p[1] as f32 * inv_sa + 0.5).min(255.0) as u8;
				p[2] = (sb * inv_da * 255.0 + p[2] as f32 * inv_sa + 0.5).min(255.0) as u8;
				p[3] = (sa * inv_da * 255.0 + p[3] as f32 * inv_sa + 0.5).min(255.0) as u8;
			}
			Op::Multiply => {
				let dr = p[0] as f32 / 255.0;
				let dg = p[1] as f32 / 255.0;
				let db = p[2] as f32 / 255.0;
				let da = p[3] as f32 / 255.0;
				let out_r = sr * dr + sr * (1.0 - da) + dr * (1.0 - sa);
				let out_g = sg * dg + sg * (1.0 - da) + dg * (1.0 - sa);
				let out_b = sb * db + sb * (1.0 - da) + db * (1.0 - sa);
				let out_a = sa + da - sa * da;
				p[0] = (out_r * 255.0 + 0.5).min(255.0) as u8;
				p[1] = (out_g * 255.0 + 0.5).min(255.0) as u8;
				p[2] = (out_b * 255.0 + 0.5).min(255.0) as u8;
				p[3] = (out_a * 255.0 + 0.5).min(255.0) as u8;
			}
			Op::Screen => {
				let dr = p[0] as f32 / 255.0;
				let dg = p[1] as f32 / 255.0;
				let db = p[2] as f32 / 255.0;
				let da = p[3] as f32 / 255.0;
				let out_r = sr + dr - sr * dr;
				let out_g = sg + dg - sg * dg;
				let out_b = sb + db - sb * db;
				let out_a = sa + da - sa * da;
				p[0] = (out_r * 255.0 + 0.5).min(255.0) as u8;
				p[1] = (out_g * 255.0 + 0.5).min(255.0) as u8;
				p[2] = (out_b * 255.0 + 0.5).min(255.0) as u8;
				p[3] = (out_a * 255.0 + 0.5).min(255.0) as u8;
			}
		}
	}

	/// Fills polygons (device px) with nonzero or even-odd winding, anti-aliased with 4 sample
	/// rows per pixel row and exact horizontal span coverage.
	pub fn fill_polys(&mut self, polys: &[Vec<(f32, f32)>], paint: &Paint, evenodd: bool, op: Op) {
		let w = self.w as usize;
		let h = self.h as usize;
		if w == 0 || h == 0 {
			return;
		}
		rasterize_polys(polys, w, h, evenodd, |py, minx, maxx, acc| {
			let row = py * w;
			for x in minx..=maxx {
				let cov = acc[x].min(1.0);
				if cov > 0.001 {
					let c = paint.sample(x as f32, py as f32);
					self.blend(row + x, c, cov, op);
				}
			}
		});
		self.dirty = true;
	}

	pub fn fill_rect(&mut self, x: f32, y: f32, w: f32, h: f32, m: &Mat, paint: &Paint, op: Op) {
		let p = [apply(m, x, y), apply(m, x + w, y), apply(m, x + w, y + h), apply(m, x, y + h)];
		self.fill_polys(&[p.to_vec()], paint, false, op);
	}

	pub fn clear_rect(&mut self, x: f32, y: f32, w: f32, h: f32, m: &Mat) {
		if self.clip.is_some() || m[1] != 0.0 || m[2] != 0.0 {
			let p = [apply(m, x, y), apply(m, x + w, y), apply(m, x + w, y + h), apply(m, x, y + h)];
			self.fill_polys(&[p.to_vec()], &Paint::Solid([0.0, 0.0, 0.0, 1.0]), false, Op::DestinationOut);
			return;
		}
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

	/// Strokes polylines with lineCap, lineJoin, and dash pattern support.
	pub fn stroke_polys(&mut self, polys: &[(Vec<(f32, f32)>, bool)], opts: &StrokeOpts<'_>, paint: &Paint, op: Op) {
		let hw = (opts.width / 2.0).max(0.35);
		let dashed: Vec<(Vec<(f32, f32)>, bool)> = if !opts.dash.is_empty() && opts.dash.iter().any(|&v| v > 0.0) {
			dash_polys(polys, opts.dash, opts.dash_offset)
		} else {
			polys.to_vec()
		};
		let mut quads: Vec<Vec<(f32, f32)>> = Vec::new();
		for (pts, closed) in &dashed {
			let n = pts.len();
			if n < 2 {
				continue;
			}
			let segs = if *closed { n } else { n - 1 };
			let mut prev_dir: Option<(f32, f32)> = None;
			let mut first_dir: Option<(f32, f32)> = None;
			for i in 0..segs {
				let (ax, ay) = pts[i];
				let (bx, by) = pts[(i + 1) % n];
				let (dx, dy) = (bx - ax, by - ay);
				let len = (dx * dx + dy * dy).sqrt();
				if len < 1e-6 {
					continue;
				}
				let (ux, uy) = (dx / len, dy / len);
				let (nx, ny) = (-uy * hw, ux * hw);
				quads.push(vec![(ax + nx, ay + ny), (bx + nx, by + ny), (bx - nx, by - ny), (ax - nx, ay - ny)]);
				if first_dir.is_none() {
					first_dir = Some((ux, uy));
					if !*closed {
						push_cap(&mut quads, ax, ay, -ux, -uy, hw, opts.cap);
					}
				}
				if let Some((px, py)) = prev_dir {
					push_join(&mut quads, ax, ay, px, py, ux, uy, hw, opts.join, opts.miter_limit);
				}
				prev_dir = Some((ux, uy));
			}
			if let (Some((lx, ly)), Some((fx, fy))) = (prev_dir, first_dir) {
				if *closed {
					let (sx, sy) = pts[0];
					push_join(&mut quads, sx, sy, lx, ly, fx, fy, hw, opts.join, opts.miter_limit);
				} else {
					let (ex, ey) = pts[n - 1];
					push_cap(&mut quads, ex, ey, lx, ly, hw, opts.cap);
				}
			}
		}
		self.fill_polys(&quads, paint, false, op);
	}

	/// drawImage: source rect (sx, sy, sw, sh) of `src` to the dest rect in user space under m.
	/// Uses area-averaged box downsampling when `smooth` is true and downscaling exceeds 1.5x.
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
		// Effective source texels covered per single destination device pixel
		let step_x = ((inv[0] * kx).hypot(inv[1] * kx)).abs();
		let step_y = ((inv[2] * ky).hypot(inv[3] * ky)).abs();
		let use_box = smooth && (step_x > 1.5 || step_y > 1.5);
		let cw = self.w as usize;
		for py in miny..maxy {
			for px in minx..maxx {
				let (ux, uy) = apply(&inv, px as f32 + 0.5, py as f32 + 0.5);
				let (fx, fy) = ((ux - d[0]) / d[2], (uy - d[1]) / d[3]);
				if !(0.0..1.0).contains(&fx) || !(0.0..1.0).contains(&fy) {
					continue;
				}
				let (sxf, syf) = (s[0] + (ux - d[0]) * kx, s[1] + (uy - d[1]) * ky);
				let c = if use_box {
					box_sample(src, iw, ih, sxf, syf, step_x, step_y, s)
				} else if smooth && !(axis && (kx - 1.0).abs() < 1e-4 && (ky - 1.0).abs() < 1e-4) {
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
				self.blend(py as usize * cw + px as usize, c, 1.0, op);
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

	pub fn coverage(&mut self, x: i32, y: i32, cov: u8, paint: &Paint, op: Op) {
		if x < 0 || y < 0 || x >= self.w as i32 || y >= self.h as i32 {
			return;
		}
		let c = paint.sample(x as f32, y as f32);
		self.blend(y as usize * self.w as usize + x as usize, c, cov as f32 / 255.0, op);
	}

	/// The bitmap as straight RGBA (what html_dom_canvas_put takes).
	pub fn straight(&self) -> Vec<u8> {
		let mut v = self.px.clone();
		unpremultiply(&mut v);
		v
	}
}

fn rasterize_polys(polys: &[Vec<(f32, f32)>], w: usize, h: usize, evenodd: bool, mut row_cb: impl FnMut(usize, usize, usize, &[f32])) {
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
	let ys = (y0.floor().max(0.0)) as i32;
	let ye = (y1.ceil().min(h as f32)) as i32;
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
		if maxx >= minx {
			row_cb(py as usize, minx as usize, maxx as usize, &acc);
		}
	}
}

fn push_disc(quads: &mut Vec<Vec<(f32, f32)>>, cx: f32, cy: f32, r: f32) {
	let steps = (r * 2.5).ceil().clamp(8.0, 24.0) as usize;
	let mut poly = Vec::with_capacity(steps);
	for i in 0..steps {
		let a = std::f32::consts::TAU * i as f32 / steps as f32;
		poly.push((cx + a.cos() * r, cy + a.sin() * r));
	}
	quads.push(poly);
}

fn push_cap(quads: &mut Vec<Vec<(f32, f32)>>, x: f32, y: f32, ux: f32, uy: f32, hw: f32, cap: LineCap) {
	match cap {
		LineCap::Butt => {}
		LineCap::Square => {
			let (nx, ny) = (-uy * hw, ux * hw);
			let (ex, ey) = (x + ux * hw, y + uy * hw);
			quads.push(vec![(x + nx, y + ny), (ex + nx, ey + ny), (ex - nx, ey - ny), (x - nx, y - ny)]);
		}
		LineCap::Round => push_disc(quads, x, y, hw),
	}
}

#[allow(clippy::too_many_arguments)]
fn push_join(quads: &mut Vec<Vec<(f32, f32)>>, x: f32, y: f32, px: f32, py: f32, ux: f32, uy: f32, hw: f32, join: LineJoin, miter_limit: f32) {
	let cross = px * uy - py * ux;
	if cross.abs() < 1e-4 {
		return;
	}
	match join {
		LineJoin::Round => push_disc(quads, x, y, hw),
		LineJoin::Bevel | LineJoin::Miter => {
			let s = if cross > 0.0 { -1.0 } else { 1.0 };
			let (n1x, n1y) = (-py * hw * s, px * hw * s);
			let (n2x, n2y) = (-uy * hw * s, ux * hw * s);
			if join == LineJoin::Miter {
				let dot = (px * ux + py * uy).clamp(-1.0, 1.0);
				let half_sin = ((1.0 + dot) * 0.5).max(0.0).sqrt();
				if half_sin > 1e-4 && (1.0 / half_sin) <= miter_limit {
					let bx = n1x + n2x;
					let by = n1y + n2y;
					let blen = (bx * bx + by * by).sqrt();
					if blen > 1e-5 {
						let mlen = hw / half_sin;
						let (mx, my) = (x + bx / blen * mlen, y + by / blen * mlen);
						quads.push(vec![(x, y), (x + n1x, y + n1y), (mx, my), (x + n2x, y + n2y)]);
						return;
					}
				}
			}
			quads.push(vec![(x, y), (x + n1x, y + n1y), (x + n2x, y + n2y)]);
		}
	}
}

fn dash_polys(polys: &[(Vec<(f32, f32)>, bool)], dash: &[f32], offset: f32) -> Vec<(Vec<(f32, f32)>, bool)> {
	let pat: Vec<f32> = if dash.len() % 2 == 1 {
		dash.iter().chain(dash.iter()).copied().collect()
	} else {
		dash.to_vec()
	};
	let total: f32 = pat.iter().sum();
	if total <= 1e-6 {
		return polys.to_vec();
	}
	let mut out = Vec::new();
	for (pts, closed) in polys {
		let n = pts.len();
		if n < 2 {
			continue;
		}
		let segs = if *closed { n } else { n - 1 };
		let mut off = offset.rem_euclid(total);
		let mut idx = 0usize;
		while idx < pat.len() && off >= pat[idx] {
			off -= pat[idx];
			idx = (idx + 1) % pat.len();
		}
		let mut rem = pat[idx] - off;
		let mut drawing = idx % 2 == 0;
		let mut cur: Vec<(f32, f32)> = Vec::new();
		for i in 0..segs {
			let (mut ax, mut ay) = pts[i];
			let (bx, by) = pts[(i + 1) % n];
			let mut left = (bx - ax).hypot(by - ay);
			if left < 1e-6 {
				continue;
			}
			let (ux, uy) = ((bx - ax) / left, (by - ay) / left);
			if drawing && cur.is_empty() {
				cur.push((ax, ay));
			}
			while left > 1e-6 {
				if left >= rem {
					ax += ux * rem;
					ay += uy * rem;
					left -= rem;
					if drawing {
						cur.push((ax, ay));
						if cur.len() >= 2 {
							out.push((std::mem::take(&mut cur), false));
						} else {
							cur.clear();
						}
					}
					idx = (idx + 1) % pat.len();
					rem = pat[idx];
					drawing = idx % 2 == 0;
					if drawing && left > 1e-6 {
						cur.push((ax, ay));
					}
				} else {
					ax = bx;
					ay = by;
					rem -= left;
					left = 0.0;
					if drawing {
						cur.push((ax, ay));
					}
				}
			}
		}
		if cur.len() >= 2 {
			out.push((cur, false));
		}
	}
	out
}

/// Area-averaged box/mip filter for smooth downscaling when step_x or step_y > 1.5.
fn box_sample(src: &[u8], iw: u32, ih: u32, cx: f32, cy: f32, step_x: f32, step_y: f32, s: [f32; 4]) -> [f32; 4] {
	let lx = s[0].max(0.0);
	let ly = s[1].max(0.0);
	let hx = (s[0] + s[2]).min(iw as f32);
	let hy = (s[1] + s[3]).min(ih as f32);
	let x0 = (cx - step_x * 0.5).max(lx);
	let x1 = (cx + step_x * 0.5).min(hx);
	let y0 = (cy - step_y * 0.5).max(ly);
	let y1 = (cy + step_y * 0.5).min(hy);
	if x1 <= x0 || y1 <= y0 {
		return bilinear(src, iw, ih, cx - 0.5, cy - 0.5, s);
	}
	// For moderate downscales integrate exact pixel overlap; for extreme downscales (> 8x)
	// take an 8x8 bilinear grid across the footprint so cost stays bounded.
	let span_x = x1 - x0;
	let span_y = y1 - y0;
	if span_x > 8.0 || span_y > 8.0 {
		let nx = (span_x.ceil() as usize).clamp(2, 8);
		let ny = (span_y.ceil() as usize).clamp(2, 8);
		let mut acc = [0.0f32; 4];
		for iy in 0..ny {
			let sy = y0 + (iy as f32 + 0.5) * span_y / ny as f32 - 0.5;
			for ix in 0..nx {
				let sx = x0 + (ix as f32 + 0.5) * span_x / nx as f32 - 0.5;
				let p = bilinear(src, iw, ih, sx, sy, s);
				for ch in 0..4 {
					acc[ch] += p[ch];
				}
			}
		}
		let inv = 1.0 / (nx * ny) as f32;
		return [acc[0] * inv, acc[1] * inv, acc[2] * inv, acc[3] * inv];
	}
	let ix0 = (x0.floor() as i32).clamp(0, iw as i32 - 1);
	let ix1 = ((x1.ceil() as i32) - 1).clamp(ix0, iw as i32 - 1);
	let iy0 = (y0.floor() as i32).clamp(0, ih as i32 - 1);
	let iy1 = ((y1.ceil() as i32) - 1).clamp(iy0, ih as i32 - 1);
	let mut acc = [0.0f32; 4];
	let mut wsum = 0.0f32;
	for yi in iy0..=iy1 {
		let wy = (y1.min(yi as f32 + 1.0) - y0.max(yi as f32)).max(0.0);
		if wy <= 0.0 {
			continue;
		}
		let row = yi as usize * iw as usize;
		for xi in ix0..=ix1 {
			let wx = (x1.min(xi as f32 + 1.0) - x0.max(xi as f32)).max(0.0);
			let w = wx * wy;
			if w <= 0.0 {
				continue;
			}
			let o = (row + xi as usize) * 4;
			acc[0] += src[o] as f32 * w;
			acc[1] += src[o + 1] as f32 * w;
			acc[2] += src[o + 2] as f32 * w;
			acc[3] += src[o + 3] as f32 * w;
			wsum += w;
		}
	}
	if wsum <= 1e-6 {
		return [0.0; 4];
	}
	let inv = 1.0 / (wsum * 255.0);
	[acc[0] * inv, acc[1] * inv, acc[2] * inv, acc[3] * inv]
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
	} else if let Some(inner) = s.strip_prefix("hsla(").or_else(|| s.strip_prefix("hsl(")) {
		let inner = inner.trim_end_matches(')');
		let parts: Vec<&str> = inner.split(|c| c == ',' || c == '/' || c == ' ').filter(|p| !p.is_empty()).collect();
		if parts.len() < 3 {
			return None;
		}
		let h = parts[0].trim_end_matches("deg").parse::<f32>().unwrap_or(0.0).rem_euclid(360.0) / 60.0;
		let sat = parts[1].trim_end_matches('%').parse::<f32>().unwrap_or(0.0).clamp(0.0, 100.0) / 100.0;
		let lit = parts[2].trim_end_matches('%').parse::<f32>().unwrap_or(0.0).clamp(0.0, 100.0) / 100.0;
		let a = parts
			.get(3)
			.map(|p| if let Some(pc) = p.strip_suffix('%') { pc.parse::<f32>().unwrap_or(100.0) / 100.0 } else { p.parse::<f32>().unwrap_or(1.0) })
			.unwrap_or(1.0);
		let c = (1.0 - (2.0 * lit - 1.0).abs()) * sat;
		let x = c * (1.0 - (h % 2.0 - 1.0).abs());
		let m = lit - c * 0.5;
		let (r, g, b) = match h as i32 {
			0 => (c, x, 0.0),
			1 => (x, c, 0.0),
			2 => (0.0, c, x),
			3 => (0.0, x, c),
			4 => (x, 0.0, c),
			_ => (c, 0.0, x),
		};
		[r + m, g + m, b + m, a]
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
