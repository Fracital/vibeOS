//! Canvas text: CSS font shorthand parsing, the vibeOS web fonts (public/fonts) and glyph
//! bitmaps from FreeType through native/vibe-html/src/core/vh_canvas_text.c. Callers hold the
//! engine lock (the FreeType library in vibe-html is process-wide).

use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::{CString, c_char, c_int};
use std::path::{Path, PathBuf};

unsafe extern "C" {
	fn vhc_font_open(path: *const c_char) -> c_int;
	fn vhc_font_metrics(face: c_int, px: f32, ascent: *mut f32, descent: *mut f32);
	fn vhc_glyph(face: c_int, px: f32, cp: u32, w: *mut c_int, h: *mut c_int, pitch: *mut c_int, left: *mut c_int, top: *mut c_int, advance: *mut f32) -> *const u8;
}

#[derive(Clone, Debug, PartialEq)]
pub struct FontSpec {
	pub px: f32,
	pub weight: u32,
	pub italic: bool,
	pub families: Vec<String>,
}

impl Default for FontSpec {
	fn default() -> FontSpec {
		FontSpec { px: 10.0, weight: 400, italic: false, families: vec!["sans-serif".into()] }
	}
}

/// CSS `font` shorthand: [style] [variant] [weight] size[/line-height] family[, family...]
pub fn parse_font(s: &str) -> FontSpec {
	let mut f = FontSpec::default();
	let s = s.trim();
	// the size token is the first one that starts with a digit and has a unit
	let mut rest = s;
	let mut pre: Vec<&str> = Vec::new();
	let mut found = false;
	for (i, tok) in s.split_whitespace().enumerate() {
		let t = tok.split('/').next().unwrap_or(tok);
		let is_size = t.chars().next().map(|c| c.is_ascii_digit() || c == '.').unwrap_or(false) && (t.ends_with("px") || t.ends_with("pt") || t.ends_with("em") || t.ends_with("rem") || t.ends_with('%'));
		if is_size {
			let num: f32 = t.trim_end_matches(|c: char| c.is_ascii_alphabetic() || c == '%').parse().unwrap_or(10.0);
			f.px = if t.ends_with("pt") {
				num * 4.0 / 3.0
			} else if t.ends_with("em") {
				num * 16.0
			} else if t.ends_with('%') {
				num * 0.16
			} else {
				num
			};
			let off = s.split_whitespace().take(i + 1).map(|x| x.len() + 1).sum::<usize>();
			rest = s.get(off.min(s.len())..).unwrap_or("");
			found = true;
			break;
		}
		pre.push(tok);
	}
	if !found {
		return f;
	}
	for p in pre {
		match p {
			"italic" | "oblique" => f.italic = true,
			"bold" | "bolder" => f.weight = 700,
			"lighter" => f.weight = 300,
			_ => {
				if let Ok(w) = p.parse::<u32>() {
					f.weight = w;
				}
			}
		}
	}
	let fams: Vec<String> = rest.split(',').map(|x| x.trim().trim_matches(|c| c == '"' || c == '\'').to_ascii_lowercase()).filter(|x| !x.is_empty()).collect();
	if !fams.is_empty() {
		f.families = fams;
	}
	f
}

struct Glyph {
	w: i32,
	h: i32,
	left: i32,
	top: i32,
	advance: f32,
	cov: Vec<u8>,
}

#[derive(Default)]
struct Cache {
	faces: HashMap<PathBuf, i32>,
	glyphs: HashMap<(i32, u32, u32), Option<std::rc::Rc<Glyph>>>,
}

thread_local! {
	static CACHE: RefCell<Cache> = RefCell::new(Cache::default());
}

fn font_file(root: &Path, family: &str, weight: u32, italic: bool) -> Option<PathBuf> {
	let _ = italic;
	let bold = weight >= 600;
	let fonts = root.join("fonts");
	let pick = |dir: &str, name: &str, weights: &[u32]| -> Option<PathBuf> {
		let w = *weights.iter().min_by_key(|w| (**w as i32 - weight as i32).abs()).unwrap_or(&400);
		let p = fonts.join(dir).join(format!("{name}-latin-{w}-normal.woff2"));
		p.exists().then_some(p)
	};
	match family {
		"monospace" | "inconsolata" | "roboto mono" | "courier" | "courier new" | "consolas" | "lucida console" | "fixedsys" | "terminal" => {
			if bold { pick("noto-sans-mono", "noto-sans-mono", &[400, 700]) } else { pick("inconsolata", "inconsolata", &[400]) }
		}
		"noto sans mono" => pick("noto-sans-mono", "noto-sans-mono", &[400, 700]),
		"noto sans" => pick("noto-sans", "noto-sans", &[400, 600, 700]),
		"serif" | "times" | "times new roman" | "georgia" => {
			let p = PathBuf::from(if bold { "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf" } else { "/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf" });
			p.exists().then_some(p)
		}
		"open sans" | "sans-serif" | "system-ui" | "arial" | "helvetica" | "tahoma" | "verdana" | "segoe ui" | "ms sans serif" | "cantarell" => pick("open-sans", "open-sans", &[400, 600, 700]),
		_ => None,
	}
}

fn face_for(root: &Path, spec: &FontSpec) -> i32 {
	let path = spec.families.iter().find_map(|f| font_file(root, f, spec.weight, spec.italic)).or_else(|| font_file(root, "sans-serif", spec.weight, spec.italic));
	let Some(path) = path else { return -1 };
	CACHE.with(|c| {
		let mut c = c.borrow_mut();
		if let Some(f) = c.faces.get(&path) {
			return *f;
		}
		let cs = CString::new(path.to_string_lossy().as_bytes()).unwrap();
		let f = unsafe { vhc_font_open(cs.as_ptr()) };
		c.faces.insert(path, f);
		f
	})
}

fn glyph(face: i32, px: f32, cp: u32) -> Option<std::rc::Rc<Glyph>> {
	let key = (face, (px * 4.0).round() as u32, cp);
	CACHE.with(|c| {
		if let Some(g) = c.borrow().glyphs.get(&key) {
			return g.clone();
		}
		let (mut w, mut h, mut pitch, mut left, mut top, mut adv) = (0, 0, 0, 0, 0, 0f32);
		let p = unsafe { vhc_glyph(face, px, cp, &mut w, &mut h, &mut pitch, &mut left, &mut top, &mut adv) };
		let g = if p.is_null() {
			None
		} else {
			let mut cov = vec![0u8; (w * h) as usize];
			for y in 0..h {
				let row = unsafe { std::slice::from_raw_parts(p.offset((y * pitch) as isize), w as usize) };
				cov[(y * w) as usize..((y + 1) * w) as usize].copy_from_slice(row);
			}
			Some(std::rc::Rc::new(Glyph { w, h, left, top, advance: adv, cov }))
		};
		c.borrow_mut().glyphs.insert(key, g.clone());
		g
	})
}

pub fn measure(root: &Path, spec: &FontSpec, text: &str) -> (f32, f32, f32) {
	let face = face_for(root, spec);
	let (mut a, mut d) = (spec.px * 0.8, spec.px * 0.2);
	unsafe { vhc_font_metrics(face, spec.px, &mut a, &mut d) };
	let w = text.chars().map(|c| glyph(face, spec.px, c as u32).map(|g| g.advance).unwrap_or(spec.px * 0.5)).sum();
	(w, a, d)
}

/// Calls `put(x, y, coverage)` for every covered device pixel of `text` drawn at (x, y) with the
/// given scale (the canvas transform's), alignment and baseline.
pub fn raster(root: &Path, spec: &FontSpec, text: &str, x: f32, y: f32, scale: f32, align: &str, baseline: &str, mut put: impl FnMut(i32, i32, u8)) {
	let px = (spec.px * scale).max(1.0);
	let face = face_for(root, spec);
	if face < 0 {
		return;
	}
	let sspec = FontSpec { px, ..spec.clone() };
	let (w, a, d) = measure(root, &sspec, text);
	let mut pen = x - match align {
		"center" => w / 2.0,
		"right" | "end" => w,
		_ => 0.0,
	};
	let base = y + match baseline {
		"top" | "hanging" => a,
		"middle" => (a - d) / 2.0,
		"bottom" | "ideographic" => -d,
		_ => 0.0,
	};
	for c in text.chars() {
		let Some(g) = glyph(face, px, c as u32) else {
			pen += px * 0.5;
			continue;
		};
		let gx = pen.round() as i32 + g.left;
		let gy = base.round() as i32 - g.top;
		for yy in 0..g.h {
			for xx in 0..g.w {
				let v = g.cov[(yy * g.w + xx) as usize];
				if v != 0 {
					put(gx + xx, gy + yy, v);
				}
			}
		}
		pen += g.advance;
	}
}
