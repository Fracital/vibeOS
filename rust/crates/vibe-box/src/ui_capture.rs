//! Real Windows UI draw-call and interactive state capture/replay system.
//!
//! Captures pixel-exact baseline surfaces (desktop, taskbar, Start button, tray) and
//! interactive state patches (hover, tooltips, Start menu, desktop context menu, icon
//! hover/selection, tray clock hover) by driving real Windows VMs on the Rust engine
//! and diffing live framebuffers against `desktop_idle`.
//!
//! `CapturedUiAtlas` loads `manifest.json` and all PNG sprites/patches into memory so
//! `NativeWinEngine` can replay real Windows-rendered UI elements pixel-for-pixel.

use std::collections::BTreeMap;
use std::fs::File;
use std::io::{BufReader, BufWriter};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use crate::engine::Engine;
use crate::ui::serde_json_lite::{self as json, Value};

#[path = "ui_capture_apps.rs"]
pub mod ui_capture_apps;

/// Structured replayable draw-call stream captured from a real Windows edition.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CapturedDrawCall {
	BlitSprite {
		sprite_id: String,
		dst_x: u32,
		dst_y: u32,
		w: u32,
		h: u32,
		alpha: u8,
	},
	NineSlice {
		sprite_id: String,
		dst: [u32; 4],
		border: [u32; 4],
	},
	FillRect {
		rect: [u32; 4],
		rgba: [u8; 4],
	},
	TextShadow {
		text: String,
		x: u32,
		y: u32,
		font: String,
		px: u32,
		color: [u8; 4],
		shadow: [u8; 4],
	},
	StatePatch {
		state_name: String,
		trigger_rect: [u32; 4],
		patch_rect: [u32; 4],
		sprite_file: String,
	},
}

/// One captured interactive UI state extracted by pixel-diffing against `desktop_idle`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CapturedStatePatch {
	pub name: String,
	pub trigger_rect: [u32; 4],
	pub patch_rect: [u32; 4],
	pub sprite_file: String,
	pub changed_pixels: u32,
	pub cursor_pos: [i32; 2],
	pub mouse_buttons: u8,
	pub dwell_ms: u32,
}

/// Complete UI capture manifest for one Windows edition.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UiCaptureManifest {
	pub edition: String,
	pub width: u32,
	pub height: u32,
	pub taskbar_rect: [u32; 4],
	pub start_btn_rect: [u32; 4],
	pub tray_rect: [u32; 4],
	pub draw_calls: Vec<CapturedDrawCall>,
	pub states: BTreeMap<String, CapturedStatePatch>,
}

/// Loaded RGBA sprite in memory (little-endian `[R, G, B, A]` per `u32`).
#[derive(Clone, Debug)]
pub struct LoadedSprite {
	pub width: u32,
	pub height: u32,
	pub pixels: Vec<u32>,
}

/// In-memory UI capture atlas for fast pixel-exact replay in `NativeWinEngine`.
#[derive(Clone, Debug)]
pub struct CapturedUiAtlas {
	pub manifest: UiCaptureManifest,
	pub sprites: BTreeMap<String, LoadedSprite>,
}

/// Default capture output directory: `$VIBEBOX_CACHE/ui-capture/<preset>` or `~/.cache/vibebox/ui-capture/<preset>`.
pub fn default_capture_dir(preset: &str) -> PathBuf {
	crate::snapcache::cache_dir().join("ui-capture").join(preset)
}

/// Edition-specific default shell geometry `(taskbar_rect, start_btn_rect, tray_rect)`.
pub fn edition_shell_rects(edition: &str, w: u32, h: u32) -> ([u32; 4], [u32; 4], [u32; 4]) {
	match edition {
		"win101" | "win203" | "win30" | "win31" | "winnt31" | "winnt35" => {
			([0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0])
		}
		"win95" | "win98" | "winme" => {
			let tb_h = 28u32.min(h);
			let tb_y = h.saturating_sub(tb_h);
			let tray_w = 82u32.min(w);
			let tray_x = w.saturating_sub(tray_w + 2);
			(
				[0, tb_y, w, tb_h],
				[2, tb_y + 2, 54u32.min(w), tb_h.saturating_sub(4)],
				[tray_x, tb_y + 2, tray_w, tb_h.saturating_sub(4)],
			)
		}
		"winnt4" | "win2k" | "win2k-smp" => {
			let tb_h = 28u32.min(h);
			let tb_y = h.saturating_sub(tb_h);
			let tray_w = 72u32.min(w);
			let tray_x = w.saturating_sub(tray_w + 2);
			(
				[0, tb_y, w, tb_h],
				[2, tb_y + 2, 54u32.min(w), tb_h.saturating_sub(4)],
				[tray_x, tb_y + 2, tray_w, tb_h.saturating_sub(4)],
			)
		}
		"winxp" | "reactos" => {
			let tb_h = 30u32.min(h);
			let tb_y = h.saturating_sub(tb_h);
			let tray_w = 96u32.min(w);
			([0, tb_y, w, tb_h], [0, tb_y, 99u32.min(w), tb_h], [w.saturating_sub(tray_w), tb_y, tray_w, tb_h])
		}
		"tiny7" => {
			let tb_h = 40u32.min(h);
			let tb_y = h.saturating_sub(tb_h);
			let tray_w = 112u32.min(w);
			([0, tb_y, w, tb_h], [0, tb_y, 54u32.min(w), tb_h], [w.saturating_sub(tray_w), tb_y, tray_w, tb_h])
		}
		"tiny81" | "tiny10" => {
			let tb_h = 40u32.min(h);
			let tb_y = h.saturating_sub(tb_h);
			let tray_w = 128u32.min(w);
			([0, tb_y, w, tb_h], [0, tb_y, 48u32.min(w), tb_h], [w.saturating_sub(tray_w), tb_y, tray_w, tb_h])
		}
		"tiny11" => {
			let tb_h = 48u32.min(h);
			let tb_y = h.saturating_sub(tb_h);
			let tray_w = 136u32.min(w);
			let start_w = 44u32.min(w);
			let start_x = (w / 2).saturating_sub(116);
			([0, tb_y, w, tb_h], [start_x, tb_y, start_w, tb_h], [w.saturating_sub(tray_w), tb_y, tray_w, tb_h])
		}
		_ => {
			let tb_h = 30u32.min(h);
			let tb_y = h.saturating_sub(tb_h);
			let tray_w = 96u32.min(w);
			([0, tb_y, w, tb_h], [0, tb_y, 80u32.min(w), tb_h], [w.saturating_sub(tray_w), tb_y, tray_w, tb_h])
		}
	}
}

/// Computes the exact tight bounding box `[x, y, w, h]` of all pixels where `base` and `cur`
/// differ. Returns `None` if the buffers are identical or dimensions are invalid.
pub fn compute_dirty_rect(base: &[u32], cur: &[u32], w: u32, h: u32) -> Option<[u32; 4]> {
	let len = (w as usize).checked_mul(h as usize)?;
	if len == 0 || base.len() < len || cur.len() < len {
		return None;
	}
	let mut min_x = w;
	let mut min_y = h;
	let mut max_x = 0u32;
	let mut max_y = 0u32;
	let mut any = false;
	for y in 0..h {
		let row = (y as usize) * (w as usize);
		for x in 0..w {
			let idx = row + x as usize;
			if base[idx] != cur[idx] {
				if !any {
					min_x = x;
					max_x = x;
					min_y = y;
					max_y = y;
					any = true;
				} else {
					if x < min_x {
						min_x = x;
					}
					if x > max_x {
						max_x = x;
					}
					if y < min_y {
						min_y = y;
					}
					if y > max_y {
						max_y = y;
					}
				}
			}
		}
	}
	if any {
		Some([min_x, min_y, max_x - min_x + 1, max_y - min_y + 1])
	} else {
		None
	}
}

/// Extracts an RGBA diff patch for `rect = [rx, ry, rw, rh]`:
/// - pixels where `cur[i] != base[i]` keep their exact RGB from `cur` with `alpha = 255`,
/// - pixels where `cur[i] == base[i]` get `0x0000_0000` (`alpha = 0`).
/// Returns `(patch_pixels, changed_pixel_count)`.
pub fn extract_diff_patch(base: &[u32], cur: &[u32], w: u32, h: u32, rect: [u32; 4]) -> (Vec<u32>, u32) {
	let [rx, ry, rw, rh] = rect;
	let mut out = vec![0u32; (rw as usize).saturating_mul(rh as usize)];
	let mut changed = 0u32;
	for dy in 0..rh {
		let sy = ry + dy;
		if sy >= h {
			break;
		}
		let src_row = (sy as usize) * (w as usize);
		let dst_row = (dy as usize) * (rw as usize);
		for dx in 0..rw {
			let sx = rx + dx;
			if sx >= w {
				break;
			}
			let sidx = src_row + sx as usize;
			if base[sidx] != cur[sidx] {
				out[dst_row + dx as usize] = cur[sidx] | 0xFF00_0000;
				changed += 1;
			}
		}
	}
	(out, changed)
}

/// Crops a rectangular opaque RGBA region `[rx, ry, rw, rh]` from `fb`.
pub fn crop_rgba(fb: &[u32], fb_w: u32, fb_h: u32, rect: [u32; 4]) -> Vec<u32> {
	let [rx, ry, rw, rh] = rect;
	let mut out = vec![0u32; (rw as usize).saturating_mul(rh as usize)];
	for dy in 0..rh {
		let sy = ry + dy;
		if sy >= fb_h {
			break;
		}
		let src_row = (sy as usize) * (fb_w as usize);
		let dst_row = (dy as usize) * (rw as usize);
		for dx in 0..rw {
			let sx = rx + dx;
			if sx >= fb_w {
				break;
			}
			out[dst_row + dx as usize] = fb[src_row + sx as usize] | 0xFF00_0000;
		}
	}
	out
}

/// Writes an RGBA `u32` buffer (little-endian `[R, G, B, A]`) to a PNG file preserving alpha.
pub fn write_rgba_png(path: &Path, w: u32, h: u32, px: &[u32]) -> Result<(), String> {
	if w == 0 || h == 0 {
		return Err(format!("{}: cannot write 0x0 PNG", path.display()));
	}
	let f = File::create(path).map_err(|e| format!("{}: {e}", path.display()))?;
	let mut enc = png::Encoder::new(BufWriter::new(f), w, h);
	enc.set_color(png::ColorType::Rgba);
	enc.set_depth(png::BitDepth::Eight);
	let mut wr = enc.write_header().map_err(|e| format!("{}: {e}", path.display()))?;
	let mut bytes = Vec::with_capacity(px.len() * 4);
	for &p in px {
		bytes.extend_from_slice(&p.to_le_bytes());
	}
	wr.write_image_data(&bytes).map_err(|e| format!("{}: {e}", path.display()))
}

/// Reads an RGBA PNG file into `(width, height, pixels)` in little-endian `[R, G, B, A]` format.
pub fn read_rgba_png(path: &Path) -> Result<(u32, u32, Vec<u32>), String> {
	let f = File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
	let mut dec = png::Decoder::new(BufReader::new(f));
	dec.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
	let mut reader = dec.read_info().map_err(|e| format!("{}: {e}", path.display()))?;
	let mut buf = vec![0u8; reader.output_buffer_size()];
	let info = reader.next_frame(&mut buf).map_err(|e| format!("{}: {e}", path.display()))?;
	let raw = &buf[..info.buffer_size()];
	let count = (info.width as usize) * (info.height as usize);
	let mut px = Vec::with_capacity(count);
	match info.color_type {
		png::ColorType::Rgba => {
			for c in raw.chunks_exact(4) {
				px.push(u32::from_le_bytes([c[0], c[1], c[2], c[3]]));
			}
		}
		png::ColorType::Rgb => {
			for c in raw.chunks_exact(3) {
				px.push(u32::from_le_bytes([c[0], c[1], c[2], 255]));
			}
		}
		png::ColorType::GrayscaleAlpha => {
			for c in raw.chunks_exact(2) {
				px.push(u32::from_le_bytes([c[0], c[0], c[0], c[1]]));
			}
		}
		png::ColorType::Grayscale => {
			for &g in raw {
				px.push(u32::from_le_bytes([g, g, g, 255]));
			}
		}
		other => return Err(format!("{}: unsupported PNG color type {other:?}", path.display())),
	}
	Ok((info.width, info.height, px))
}

fn json_quote(s: &str) -> String {
	let mut out = String::with_capacity(s.len() + 2);
	out.push('"');
	for c in s.chars() {
		match c {
			'"' => out.push_str("\\\""),
			'\\' => out.push_str("\\\\"),
			'\n' => out.push_str("\\n"),
			'\r' => out.push_str("\\r"),
			'\t' => out.push_str("\\t"),
			c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
			c => out.push(c),
		}
	}
	out.push('"');
	out
}

fn fmt_u32_4(a: [u32; 4]) -> String {
	format!("[{}, {}, {}, {}]", a[0], a[1], a[2], a[3])
}

fn fmt_u8_4(a: [u8; 4]) -> String {
	format!("[{}, {}, {}, {}]", a[0], a[1], a[2], a[3])
}

fn parse_u32_field(v: &Value, key: &str) -> Result<u32, String> {
	v.get(key)
		.and_then(Value::num)
		.map(|n| n.max(0.0) as u32)
		.ok_or_else(|| format!("missing numeric field '{key}'"))
}

fn parse_i32_field(v: &Value, key: &str) -> Result<i32, String> {
	v.get(key)
		.and_then(Value::num)
		.map(|n| n as i32)
		.ok_or_else(|| format!("missing numeric field '{key}'"))
}

fn parse_str_field(v: &Value, key: &str) -> Result<String, String> {
	v.get(key)
		.and_then(Value::str)
		.map(str::to_string)
		.ok_or_else(|| format!("missing string field '{key}'"))
}

fn parse_u32_4_field(v: &Value, key: &str) -> Result<[u32; 4], String> {
	let arr = v.get(key).map(Value::arr).ok_or_else(|| format!("missing array field '{key}'"))?;
	if arr.len() != 4 {
		return Err(format!("field '{key}' expected 4 elements, got {}", arr.len()));
	}
	let mut out = [0u32; 4];
	for (i, item) in arr.iter().enumerate() {
		out[i] = item.num().ok_or_else(|| format!("field '{key}[{i}]' is not a number"))?.max(0.0) as u32;
	}
	Ok(out)
}

fn parse_u8_4_field(v: &Value, key: &str) -> Result<[u8; 4], String> {
	let arr = v.get(key).map(Value::arr).ok_or_else(|| format!("missing array field '{key}'"))?;
	if arr.len() != 4 {
		return Err(format!("field '{key}' expected 4 elements, got {}", arr.len()));
	}
	let mut out = [0u8; 4];
	for (i, item) in arr.iter().enumerate() {
		out[i] = item.num().ok_or_else(|| format!("field '{key}[{i}]' is not a number"))?.clamp(0.0, 255.0) as u8;
	}
	Ok(out)
}

fn parse_i32_2_field(v: &Value, key: &str) -> Result<[i32; 2], String> {
	let arr = v.get(key).map(Value::arr).ok_or_else(|| format!("missing array field '{key}'"))?;
	if arr.len() != 2 {
		return Err(format!("field '{key}' expected 2 elements, got {}", arr.len()));
	}
	let x = arr[0].num().ok_or_else(|| format!("field '{key}[0]' is not a number"))? as i32;
	let y = arr[1].num().ok_or_else(|| format!("field '{key}[1]' is not a number"))? as i32;
	Ok([x, y])
}

impl CapturedDrawCall {
	fn to_json(&self) -> String {
		match self {
			CapturedDrawCall::BlitSprite { sprite_id, dst_x, dst_y, w, h, alpha } => format!(
				"{{\"op\":\"BlitSprite\",\"sprite_id\":{},\"dst_x\":{dst_x},\"dst_y\":{dst_y},\"w\":{w},\"h\":{h},\"alpha\":{alpha}}}",
				json_quote(sprite_id)
			),
			CapturedDrawCall::NineSlice { sprite_id, dst, border } => format!(
				"{{\"op\":\"NineSlice\",\"sprite_id\":{},\"dst\":{},\"border\":{}}}",
				json_quote(sprite_id),
				fmt_u32_4(*dst),
				fmt_u32_4(*border)
			),
			CapturedDrawCall::FillRect { rect, rgba } => {
				format!("{{\"op\":\"FillRect\",\"rect\":{},\"rgba\":{}}}", fmt_u32_4(*rect), fmt_u8_4(*rgba))
			}
			CapturedDrawCall::TextShadow { text, x, y, font, px, color, shadow } => format!(
				"{{\"op\":\"TextShadow\",\"text\":{},\"x\":{x},\"y\":{y},\"font\":{},\"px\":{px},\"color\":{},\"shadow\":{}}}",
				json_quote(text),
				json_quote(font),
				fmt_u8_4(*color),
				fmt_u8_4(*shadow)
			),
			CapturedDrawCall::StatePatch { state_name, trigger_rect, patch_rect, sprite_file } => format!(
				"{{\"op\":\"StatePatch\",\"state_name\":{},\"trigger_rect\":{},\"patch_rect\":{},\"sprite_file\":{}}}",
				json_quote(state_name),
				fmt_u32_4(*trigger_rect),
				fmt_u32_4(*patch_rect),
				json_quote(sprite_file)
			),
		}
	}

	fn from_json(v: &Value) -> Result<Self, String> {
		let op = parse_str_field(v, "op")?;
		match op.as_str() {
			"BlitSprite" => Ok(CapturedDrawCall::BlitSprite {
				sprite_id: parse_str_field(v, "sprite_id")?,
				dst_x: parse_u32_field(v, "dst_x")?,
				dst_y: parse_u32_field(v, "dst_y")?,
				w: parse_u32_field(v, "w")?,
				h: parse_u32_field(v, "h")?,
				alpha: parse_u32_field(v, "alpha")?.min(255) as u8,
			}),
			"NineSlice" => Ok(CapturedDrawCall::NineSlice {
				sprite_id: parse_str_field(v, "sprite_id")?,
				dst: parse_u32_4_field(v, "dst")?,
				border: parse_u32_4_field(v, "border")?,
			}),
			"FillRect" => Ok(CapturedDrawCall::FillRect {
				rect: parse_u32_4_field(v, "rect")?,
				rgba: parse_u8_4_field(v, "rgba")?,
			}),
			"TextShadow" => Ok(CapturedDrawCall::TextShadow {
				text: parse_str_field(v, "text")?,
				x: parse_u32_field(v, "x")?,
				y: parse_u32_field(v, "y")?,
				font: parse_str_field(v, "font")?,
				px: parse_u32_field(v, "px")?,
				color: parse_u8_4_field(v, "color")?,
				shadow: parse_u8_4_field(v, "shadow")?,
			}),
			"StatePatch" => Ok(CapturedDrawCall::StatePatch {
				state_name: parse_str_field(v, "state_name")?,
				trigger_rect: parse_u32_4_field(v, "trigger_rect")?,
				patch_rect: parse_u32_4_field(v, "patch_rect")?,
				sprite_file: parse_str_field(v, "sprite_file")?,
			}),
			other => Err(format!("unknown draw call op '{other}'")),
		}
	}
}

impl CapturedStatePatch {
	fn to_json(&self) -> String {
		format!(
			"{{\"name\":{},\"trigger_rect\":{},\"patch_rect\":{},\"sprite_file\":{},\"changed_pixels\":{},\"cursor_pos\":[{}, {}],\"mouse_buttons\":{},\"dwell_ms\":{}}}",
			json_quote(&self.name),
			fmt_u32_4(self.trigger_rect),
			fmt_u32_4(self.patch_rect),
			json_quote(&self.sprite_file),
			self.changed_pixels,
			self.cursor_pos[0],
			self.cursor_pos[1],
			self.mouse_buttons,
			self.dwell_ms
		)
	}

	fn from_json(v: &Value) -> Result<Self, String> {
		Ok(CapturedStatePatch {
			name: parse_str_field(v, "name")?,
			trigger_rect: parse_u32_4_field(v, "trigger_rect")?,
			patch_rect: parse_u32_4_field(v, "patch_rect")?,
			sprite_file: parse_str_field(v, "sprite_file")?,
			changed_pixels: parse_u32_field(v, "changed_pixels")?,
			cursor_pos: parse_i32_2_field(v, "cursor_pos")?,
			mouse_buttons: parse_i32_field(v, "mouse_buttons")?.clamp(0, 255) as u8,
			dwell_ms: parse_u32_field(v, "dwell_ms")?,
		})
	}
}

impl UiCaptureManifest {
	/// Serializes this manifest to human-readable JSON.
	pub fn to_json(&self) -> String {
		let mut s = String::new();
		s.push_str("{\n");
		s.push_str(&format!("  \"edition\": {},\n", json_quote(&self.edition)));
		s.push_str(&format!("  \"width\": {},\n", self.width));
		s.push_str(&format!("  \"height\": {},\n", self.height));
		s.push_str(&format!("  \"taskbar_rect\": {},\n", fmt_u32_4(self.taskbar_rect)));
		s.push_str(&format!("  \"start_btn_rect\": {},\n", fmt_u32_4(self.start_btn_rect)));
		s.push_str(&format!("  \"tray_rect\": {},\n", fmt_u32_4(self.tray_rect)));

		s.push_str("  \"draw_calls\": [\n");
		for (i, dc) in self.draw_calls.iter().enumerate() {
			s.push_str("    ");
			s.push_str(&dc.to_json());
			if i + 1 < self.draw_calls.len() {
				s.push(',');
			}
			s.push('\n');
		}
		s.push_str("  ],\n");

		s.push_str("  \"states\": {\n");
		let total_states = self.states.len();
		for (i, (k, st)) in self.states.iter().enumerate() {
			s.push_str(&format!("    {}: {}", json_quote(k), st.to_json()));
			if i + 1 < total_states {
				s.push(',');
			}
			s.push('\n');
		}
		s.push_str("  }\n");
		s.push_str("}\n");
		s
	}

	/// Parses a manifest from JSON produced by `to_json`.
	pub fn from_json(text: &str) -> Result<Self, String> {
		let root = json::parse(text)?;
		let edition = parse_str_field(&root, "edition")?;
		let width = parse_u32_field(&root, "width")?;
		let height = parse_u32_field(&root, "height")?;
		let taskbar_rect = parse_u32_4_field(&root, "taskbar_rect")?;
		let start_btn_rect = parse_u32_4_field(&root, "start_btn_rect")?;
		let tray_rect = root.get("tray_rect").map(|_| parse_u32_4_field(&root, "tray_rect")).transpose()?.unwrap_or([0, 0, 0, 0]);

		let mut draw_calls = Vec::new();
		for item in root.get("draw_calls").map(Value::arr).unwrap_or(&[]) {
			draw_calls.push(CapturedDrawCall::from_json(item)?);
		}

		let mut states = BTreeMap::new();
		if let Some(Value::Obj(entries)) = root.get("states") {
			for (k, v) in entries {
				let patch = CapturedStatePatch::from_json(v)?;
				states.insert(k.clone(), patch);
			}
		}

		Ok(UiCaptureManifest {
			edition,
			width,
			height,
			taskbar_rect,
			start_btn_rect,
			tray_rect,
			draw_calls,
			states,
		})
	}
}

/// Blits an RGBA sprite onto `dst` with per-pixel alpha and an optional `global_alpha` multiplier.
pub fn blit_rgba(dst: &mut [u32], dst_w: u32, dst_h: u32, src: &[u32], src_w: u32, src_h: u32, dst_x: i32, dst_y: i32, global_alpha: u8) {
	if global_alpha == 0 || src_w == 0 || src_h == 0 || dst_w == 0 || dst_h == 0 {
		return;
	}
	for sy in 0..src_h {
		let ty = dst_y + sy as i32;
		if ty < 0 || ty >= dst_h as i32 {
			continue;
		}
		let dst_row = (ty as usize) * (dst_w as usize);
		let src_row = (sy as usize) * (src_w as usize);
		for sx in 0..src_w {
			let tx = dst_x + sx as i32;
			if tx < 0 || tx >= dst_w as i32 {
				continue;
			}
			let sp = src[src_row + sx as usize];
			let [sr, sg, sb, sa] = sp.to_le_bytes();
			if sa == 0 {
				continue;
			}
			let eff_a = if global_alpha == 255 {
				sa
			} else {
				((sa as u16 * global_alpha as u16 + 127) / 255) as u8
			};
			if eff_a == 0 {
				continue;
			}
			let didx = dst_row + tx as usize;
			if eff_a == 255 {
				dst[didx] = u32::from_le_bytes([sr, sg, sb, 255]);
			} else {
				let [dr, dg, db, _] = dst[didx].to_le_bytes();
				let a = eff_a as u16;
				let inv = 255 - a;
				let r = ((sr as u16 * a + dr as u16 * inv + 127) / 255) as u8;
				let g = ((sg as u16 * a + dg as u16 * inv + 127) / 255) as u8;
				let b = ((sb as u16 * a + db as u16 * inv + 127) / 255) as u8;
				dst[didx] = u32::from_le_bytes([r, g, b, 255]);
			}
		}
	}
}

/// Fills a rectangle in `dst` with alpha-blended `rgba`.
#[allow(dead_code)]
fn fill_rect_rgba(dst: &mut [u32], dst_w: u32, dst_h: u32, rect: [u32; 4], rgba: [u8; 4]) {
	let [rx, ry, rw, rh] = rect;
	let [sr, sg, sb, sa] = rgba;
	if sa == 0 || rw == 0 || rh == 0 {
		return;
	}
	let x1 = (rx + rw).min(dst_w);
	let y1 = (ry + rh).min(dst_h);
	for y in ry..y1 {
		let row = (y as usize) * (dst_w as usize);
		for x in rx..x1 {
			let idx = row + x as usize;
			if sa == 255 {
				dst[idx] = u32::from_le_bytes([sr, sg, sb, 255]);
			} else {
				let [dr, dg, db, _] = dst[idx].to_le_bytes();
				let a = sa as u16;
				let inv = 255 - a;
				let r = ((sr as u16 * a + dr as u16 * inv + 127) / 255) as u8;
				let g = ((sg as u16 * a + dg as u16 * inv + 127) / 255) as u8;
				let b = ((sb as u16 * a + db as u16 * inv + 127) / 255) as u8;
				dst[idx] = u32::from_le_bytes([r, g, b, 255]);
			}
		}
	}
}

/// Renders a 9-slice sprite stretched into `dst_rect = [dx, dy, dw, dh]` with `border = [left, top, right, bottom]`.
#[allow(dead_code)]
fn blit_nine_slice(dst: &mut [u32], dst_w: u32, dst_h: u32, src: &LoadedSprite, dst_rect: [u32; 4], border: [u32; 4]) {
	let [dx, dy, dw, dh] = dst_rect;
	let [bl, bt, br, bb] = border;
	if dw == 0 || dh == 0 || src.width == 0 || src.height == 0 {
		return;
	}
	let sw = src.width;
	let sh = src.height;
	let mid_sw = sw.saturating_sub(bl + br).max(1);
	let mid_sh = sh.saturating_sub(bt + bb).max(1);
	let mid_dw = dw.saturating_sub(bl + br).max(1);
	let mid_dh = dh.saturating_sub(bt + bb).max(1);

	for py in 0..dh {
		let ty = dy + py;
		if ty >= dst_h {
			break;
		}
		let sy = if py < bt {
			py.min(sh - 1)
		} else if py >= dh.saturating_sub(bb) {
			let off = py.saturating_sub(dh.saturating_sub(bb));
			(sh.saturating_sub(bb) + off).min(sh - 1)
		} else {
			(bt + ((py - bt) * mid_sh / mid_dh).min(mid_sh - 1)).min(sh - 1)
		};
		let dst_row = (ty as usize) * (dst_w as usize);
		let src_row = (sy as usize) * (sw as usize);
		for px in 0..dw {
			let tx = dx + px;
			if tx >= dst_w {
				break;
			}
			let sx = if px < bl {
				px.min(sw - 1)
			} else if px >= dw.saturating_sub(br) {
				let off = px.saturating_sub(dw.saturating_sub(br));
				(sw.saturating_sub(br) + off).min(sw - 1)
			} else {
				(bl + ((px - bl) * mid_sw / mid_dw).min(mid_sw - 1)).min(sw - 1)
			};
			let sp = src.pixels[src_row + sx as usize];
			let [sr, sg, sb, sa] = sp.to_le_bytes();
			if sa == 0 {
				continue;
			}
			let didx = dst_row + tx as usize;
			if sa == 255 {
				dst[didx] = u32::from_le_bytes([sr, sg, sb, 255]);
			} else {
				let [dr, dg, db, _] = dst[didx].to_le_bytes();
				let a = sa as u16;
				let inv = 255 - a;
				let r = ((sr as u16 * a + dr as u16 * inv + 127) / 255) as u8;
				let g = ((sg as u16 * a + dg as u16 * inv + 127) / 255) as u8;
				let b = ((sb as u16 * a + db as u16 * inv + 127) / 255) as u8;
				dst[didx] = u32::from_le_bytes([r, g, b, 255]);
			}
		}
	}
}

fn rect_contains(rect: [u32; 4], x: i32, y: i32) -> bool {
	if rect[2] == 0 || rect[3] == 0 || x < 0 || y < 0 {
		return false;
	}
	let ux = x as u32;
	let uy = y as u32;
	ux >= rect[0] && ux < rect[0] + rect[2] && uy >= rect[1] && uy < rect[1] + rect[3]
}

impl CapturedUiAtlas {
	/// Loads the captured UI atlas for `preset` from the default cache directory
	/// (`~/.cache/vibebox/ui-capture/<preset>/`). Returns `None` if not captured yet.
	pub fn load(preset: &str) -> Option<CapturedUiAtlas> {
		let dir = default_capture_dir(preset);
		Self::load_from_dir(&dir).ok()
	}

	/// Loads `manifest.json` and all referenced PNG sprites/patches from `dir`.
	pub fn load_from_dir(dir: &Path) -> Result<CapturedUiAtlas, String> {
		let manifest_path = dir.join("manifest.json");
		let text = std::fs::read_to_string(&manifest_path)
			.map_err(|e| format!("{}: {e}", manifest_path.display()))?;
		let manifest = UiCaptureManifest::from_json(&text)?;
		let mut sprites: BTreeMap<String, LoadedSprite> = BTreeMap::new();

		let mut load_file = |key: &str, filename: &str| -> Result<(), String> {
			if sprites.contains_key(key) {
				return Ok(());
			}
			let path = dir.join(filename);
			if !path.exists() {
				return Ok(());
			}
			let (w, h, pixels) = read_rgba_png(&path)?;
			sprites.insert(key.to_string(), LoadedSprite { width: w, height: h, pixels });
			Ok(())
		};

		for dc in &manifest.draw_calls {
			match dc {
				CapturedDrawCall::BlitSprite { sprite_id, .. } | CapturedDrawCall::NineSlice { sprite_id, .. } => {
					let fname = if sprite_id.ends_with(".png") {
						sprite_id.clone()
					} else {
						format!("{sprite_id}.png")
					};
					load_file(sprite_id, &fname)?;
				}
				CapturedDrawCall::StatePatch { sprite_file, .. } => {
					load_file(sprite_file, sprite_file)?;
				}
				CapturedDrawCall::FillRect { .. } | CapturedDrawCall::TextShadow { .. } => {}
			}
		}

		for st in manifest.states.values() {
			load_file(&st.sprite_file, &st.sprite_file)?;
		}

		Ok(CapturedUiAtlas { manifest, sprites })
	}

	/// Replays the base desktop/taskbar/Start/tray draw calls onto `fb`.
	#[allow(dead_code)]
	pub fn replay_base(&self, fb: &mut [u32], w: u32, h: u32) {
		for dc in &self.manifest.draw_calls {
			match dc {
				CapturedDrawCall::BlitSprite { sprite_id, dst_x, dst_y, alpha, .. } => {
					if let Some(sp) = self.sprites.get(sprite_id) {
						blit_rgba(fb, w, h, &sp.pixels, sp.width, sp.height, *dst_x as i32, *dst_y as i32, *alpha);
					}
				}
				CapturedDrawCall::NineSlice { sprite_id, dst, border } => {
					if let Some(sp) = self.sprites.get(sprite_id) {
						blit_nine_slice(fb, w, h, sp, *dst, *border);
					}
				}
				CapturedDrawCall::FillRect { rect, rgba } => {
					fill_rect_rgba(fb, w, h, *rect, *rgba);
				}
				CapturedDrawCall::TextShadow { .. } | CapturedDrawCall::StatePatch { .. } => {}
			}
		}
	}

	/// Replays one captured interactive state patch (e.g. `"start_hover"`, `"start_open"`,
	/// `"desktop_context_menu"`) onto `fb` at its exact captured screen coordinates.
	pub fn replay_state(&self, state_name: &str, fb: &mut [u32], w: u32, h: u32) -> bool {
		let Some(st) = self.manifest.states.get(state_name) else {
			return false;
		};
		let Some(sp) = self.sprites.get(&st.sprite_file) else {
			return false;
		};
		blit_rgba(fb, w, h, &sp.pixels, sp.width, sp.height, st.patch_rect[0] as i32, st.patch_rect[1] as i32, 255);
		true
	}

	/// Returns the hover state name whose `trigger_rect` contains `(x, y)`, if any.
	pub fn state_for_hover(&self, x: i32, y: i32) -> Option<&str> {
		const HOVER_ORDER: &[&str] = &["start_hover", "tray_clock_hover", "icon_hover"];
		for &name in HOVER_ORDER {
			if let Some(st) = self.manifest.states.get(name) {
				if rect_contains(st.trigger_rect, x, y) {
					return Some(st.name.as_str());
				}
			}
		}
		None
	}
}

fn step_ms(e: &mut dyn Engine, ms: u64) {
	let deadline = Instant::now() + Duration::from_millis(ms);
	e.run_until(deadline);
}

fn render_opaque(e: &mut dyn Engine, buf: &mut Vec<u32>) -> (u32, u32) {
	let (w, h) = e.render(buf);
	for p in buf.iter_mut() {
		*p |= 0xFF00_0000;
	}
	(w, h)
}

fn press_escape(e: &mut dyn Engine) {
	e.key(0x01);
	step_ms(e, 60);
	e.key(0x81);
	step_ms(e, 450);
}

fn is_modern_shell(edition: &str) -> bool {
	matches!(edition, "tiny7" | "tiny81" | "tiny10" | "tiny11")
}

fn is_win10_or_11(edition: &str) -> bool {
	matches!(edition, "tiny81" | "tiny10" | "tiny11")
}

fn press_win_key(e: &mut dyn Engine) {
	e.key(0xE0);
	e.key(0x5B); // Left Win make (back-to-back extended scancode)
	step_ms(e, 90);
	e.key(0xE0);
	e.key(0xDB); // Left Win break
}

fn press_shift_f10(e: &mut dyn Engine) {
	e.key(0x2A); // Left Shift make
	step_ms(e, 40);
	e.key(0x44); // F10 make
	step_ms(e, 70);
	e.key(0xC4); // F10 break
	step_ms(e, 40);
	e.key(0xAA); // Left Shift break
}

fn press_apps_key(e: &mut dyn Engine) {
	e.key(0xE0);
	e.key(0x5D); // Apps / Context Menu make (back-to-back extended scancode)
	step_ms(e, 80);
	e.key(0xE0);
	e.key(0xDD); // Apps / Context Menu break
}

fn press_ctrl_esc(e: &mut dyn Engine) {
	e.key(0x1D); // Left Ctrl make
	step_ms(e, 40);
	e.key(0x01); // Esc make
	step_ms(e, 60);
	e.key(0x81); // Esc break
	step_ms(e, 40);
	e.key(0x9D); // Left Ctrl break
}

fn press_alt_key(e: &mut dyn Engine, scancode: u8) {
	e.key(0x38); // Left Alt make
	step_ms(e, 50);
	e.key(scancode);
	step_ms(e, 70);
	e.key(scancode | 0x80);
	step_ms(e, 50);
	e.key(0xB8); // Left Alt break
}

fn press_alt_f4(e: &mut dyn Engine) {
	press_alt_key(e, 0x3E); // F4 make = 0x3E
}

fn type_text_paced(e: &mut dyn Engine, text: &str) {
	for c in text.chars() {
		let Some((sc, shift)) = crate::scancode(c) else { continue };
		if shift {
			e.key(0x2A);
			step_ms(e, 20);
		}
		e.key(sc);
		step_ms(e, 30);
		e.key(sc | 0x80);
		step_ms(e, 25);
		if shift {
			e.key(0xAA);
			step_ms(e, 20);
		}
	}
}

/// Performs edition-specific pre-baseline warm-settle before capturing `desktop_idle`.
///
/// - On `tiny7`: dismisses the driver-install tray balloon (clicking its close `X` and
///   waiting until the balloon disappears and the desktop stays stable for 1000 ms).
/// - On `tiny81`: waits for any auto-opened startup `cmd.exe` window, closes it via
///   `Alt+F4` (with titlebar close-button fallback), and waits for 1000 ms of stability.
fn pre_baseline_warm_settle(
	preset: &str,
	e: &mut dyn Engine,
	mouse_pos: &mut (i32, i32),
	w: u32,
	h: u32,
	taskbar_rect: [u32; 4],
	tray_rect: [u32; 4],
) {
	let park_x = (w as i32 - 1).max(0);
	let park_y = 0i32;

	if preset == "tiny7" {
		let t0 = Instant::now();
		let mut fb_init = Vec::new();
		render_opaque(e, &mut fb_init);

		// Click the driver-install tray balloon's close `X` (for 800x600: balloon at
		// (398, 512, 316x48), close `X` near (695, 528)).
		let bx = w.saturating_sub(105) as i32;
		let by = h.saturating_sub(72) as i32;
		move_mouse_smooth(e, mouse_pos, bx, by, 0);
		e.mouse_abs(bx, by, 1);
		step_ms(e, 80);
		e.mouse_abs(bx, by, 0);
		// Move cursor away immediately so hovering does not keep the tray balloon open.
		move_mouse_smooth(e, mouse_pos, park_x, park_y, 0);

		let mut fb_cur = Vec::new();
		render_opaque(e, &mut fb_cur);
		let mut last = fb_cur.clone();
		let mut stable_ms = 0u64;
		let mut balloon_gone = false;

		while (t0.elapsed().as_millis() as u64) < 6500 {
			step_ms(e, 350);
			render_opaque(e, &mut fb_cur);
			let frame_delta = diff_pixel_count_masked(&last, &fb_cur, w, h, tray_rect);
			let diff_init = diff_pixel_count_masked(&fb_init, &fb_cur, w, h, tray_rect);
			if diff_init >= 6_000 {
				balloon_gone = true;
			}
			if frame_delta <= 128 {
				stable_ms += 350;
			} else {
				stable_ms = 0;
			}
			let elapsed = t0.elapsed().as_millis() as u64;
			if stable_ms >= 1000 && ((balloon_gone && elapsed >= 1500) || elapsed >= 4500) {
				break;
			}
			last.clone_from(&fb_cur);
		}
		println!(
			"[capture-ui] {preset}/warm-settle: {} ms (balloon_gone={balloon_gone})",
			t0.elapsed().as_millis()
		);
	} else if preset == "tiny81" {
		let t0 = Instant::now();
		let mut fb_init = Vec::new();
		render_opaque(e, &mut fb_init);
		move_mouse_smooth(e, mouse_pos, park_x, park_y, 0);

		let mut fb_cur = Vec::new();
		render_opaque(e, &mut fb_cur);
		let mut last = fb_cur.clone();
		let mut stable_ms = 0u64;
		let mut closed_popup = false;

		while (t0.elapsed().as_millis() as u64) < 6000 {
			step_ms(e, 350);
			render_opaque(e, &mut fb_cur);
			let diff_init = diff_pixel_count_masked(&fb_init, &fb_cur, w, h, taskbar_rect);
			if diff_init >= 10_000 && !closed_popup {
				// Auto-opened foreground window (e.g. startup cmd.exe) detected. On tiny81
				// conhost.exe sits in "(Not Responding)" briefly after snapshot resume, so
				// let it finish initializing while tapping Shift to keep the display awake,
				// then close it cleanly via `exit\r` (and a single Alt+F4 fallback without
				// any subsequent Enter so Shut Down Windows can never be confirmed).
				let wait_cleared = |e: &mut dyn Engine, fb_cur: &mut Vec<u32>, max_ms: u64| -> bool {
					let ct0 = Instant::now();
					while (ct0.elapsed().as_millis() as u64) < max_ms {
						step_ms(e, 350);
						render_opaque(e, fb_cur);
						if diff_pixel_count_masked(&fb_init, fb_cur, w, h, taskbar_rect) < 4_000 {
							return true;
						}
					}
					false
				};

				let mut cleared = false;
				// Wait up to 10 s for conhost.exe to finish initializing, tapping Shift
				// every 3.5 s to prevent the guest screen-blank timer from firing.
				let init_t0 = Instant::now();
				let mut last_shift = Instant::now();
				while (init_t0.elapsed().as_millis() as u64) < 10_000 {
					step_ms(e, 350);
					render_opaque(e, &mut fb_cur);
					if diff_pixel_count_masked(&fb_init, &fb_cur, w, h, taskbar_rect) < 4_000 {
						cleared = true;
						break;
					}
					if last_shift.elapsed().as_millis() >= 3500 {
						e.key(0x2A);
						step_ms(e, 40);
						e.key(0xAA);
						last_shift = Instant::now();
					}
				}

				if !cleared {
					type_text_paced(e, "exit\r");
					cleared = wait_cleared(e, &mut fb_cur, 5000);
				}
				if !cleared {
					press_alt_f4(e);
					cleared = wait_cleared(e, &mut fb_cur, 4500);
				}

				move_mouse_smooth(e, mouse_pos, park_x, park_y, 0);
				closed_popup = cleared;
				stable_ms = 0;
				render_opaque(e, &mut fb_cur);
				last.clone_from(&fb_cur);
				if closed_popup {
					// Wait 1000 ms of frame stability after the popup disappears.
					let st0 = Instant::now();
					while (st0.elapsed().as_millis() as u64) < 2500 {
						step_ms(e, 350);
						render_opaque(e, &mut fb_cur);
						if diff_pixel_count_masked(&last, &fb_cur, w, h, tray_rect) <= 128 {
							stable_ms += 350;
							if stable_ms >= 1000 {
								break;
							}
						} else {
							stable_ms = 0;
						}
						last.clone_from(&fb_cur);
					}
					break;
				}
				continue;
			}

			let frame_delta = diff_pixel_count_masked(&last, &fb_cur, w, h, tray_rect);
			if frame_delta <= 128 {
				stable_ms += 350;
			} else {
				stable_ms = 0;
			}
			let elapsed = t0.elapsed().as_millis() as u64;
			if stable_ms >= 1000 && (closed_popup || elapsed >= 3500) {
				break;
			}
			last.clone_from(&fb_cur);
		}
		println!(
			"[capture-ui] {preset}/warm-settle: {} ms (closed_popup={closed_popup})",
			t0.elapsed().as_millis()
		);
	}
}

fn diff_pixel_count_masked(base: &[u32], cur: &[u32], w: u32, h: u32, mask_rect: [u32; 4]) -> u32 {
	let len = (w as usize).saturating_mul(h as usize);
	if len == 0 || base.len() < len || cur.len() < len {
		return 0;
	}
	let [mx, my, mw, mh] = mask_rect;
	let has_mask = mw > 0 && mh > 0;
	let mx1 = mx.saturating_add(mw);
	let my1 = my.saturating_add(mh);
	let mut count = 0u32;
	for y in 0..h {
		let in_my = has_mask && y >= my && y < my1;
		let row = (y as usize) * (w as usize);
		for x in 0..w {
			if in_my && x >= mx && x < mx1 {
				continue;
			}
			let idx = row + x as usize;
			if base[idx] != cur[idx] {
				count += 1;
			}
		}
	}
	count
}

/// Waits at least `min_ms`, then polls in 300 ms slices up to `max_ms` until at least
/// `min_changed` pixels (excluding `mask_rect`) differ from `prev` and two consecutive
/// renders stabilize (differ by at most 128 pixels).
fn wait_for_ui_settle_min_diff(
	e: &mut dyn Engine,
	prev: &[u32],
	w: u32,
	h: u32,
	mask_rect: [u32; 4],
	out: &mut Vec<u32>,
	min_ms: u64,
	max_ms: u64,
	min_changed: u32,
) {
	let t0 = Instant::now();
	step_ms(e, min_ms);
	render_opaque(e, out);
	let mut last = out.clone();
	let mut saw_change = diff_pixel_count_masked(prev, out, w, h, mask_rect) >= min_changed;
	while (t0.elapsed().as_millis() as u64) < max_ms {
		step_ms(e, 300);
		render_opaque(e, out);
		let frame_delta = diff_pixel_count_masked(&last, out, w, h, mask_rect);
		if diff_pixel_count_masked(prev, out, w, h, mask_rect) >= min_changed {
			saw_change = true;
		}
		if saw_change && frame_delta <= 128 {
			break;
		}
		last.clone_from(out);
	}
}

fn copy_rect_between(dst: &mut [u32], src: &[u32], w: u32, h: u32, rect: [u32; 4]) {
	let [rx, ry, rw, rh] = rect;
	let x1 = (rx + rw).min(w);
	let y1 = (ry + rh).min(h);
	for y in ry..y1 {
		let row = (y as usize) * (w as usize);
		for x in rx..x1 {
			let idx = row + x as usize;
			dst[idx] = src[idx];
		}
	}
}

/// Moves the mouse in small increments so PS/2 i8042 guests drain every packet without
/// overflowing the FIFO, while absolute-pointer guests (USB tablet / VBoxVmmDev) still
/// land at the exact pixel.
fn move_mouse_smooth(e: &mut dyn Engine, cur: &mut (i32, i32), tx: i32, ty: i32, buttons: u8) {
	let (sx, sy) = *cur;
	let dist = (tx - sx).abs().max((ty - sy).abs());
	let steps = (dist / 64).clamp(1, 16);
	for s in 1..=steps {
		let x = sx + (tx - sx) * s / steps;
		let y = sy + (ty - sy) * s / steps;
		e.mouse_abs(x, y, buttons);
		step_ms(e, 25);
	}
	*cur = (tx, ty);
}

/// Boots the real preset on the Rust engine, drives Windows through all interactive UI states,
/// diffs each state against `desktop_idle`, and writes `manifest.json` + all PNG sprites/patches
/// into `out_dir`.
pub fn capture_preset(preset: &str, out_dir: &Path) -> Result<UiCaptureManifest, String> {
	let t0 = Instant::now();
	std::fs::create_dir_all(out_dir).map_err(|e| format!("{}: {e}", out_dir.display()))?;

	let o = crate::parse_run(&[preset.to_string()])?;
	let (vds, _origin, ram) = crate::snapcache::load_with_ram(&o.snapshot)?;
	let mut e = crate::open_engine_with_ram(crate::EngineKind::Rust, &o, &vds, ram)?;

	let mut fb_tmp = Vec::new();
	let (w, h) = render_opaque(e.as_mut(), &mut fb_tmp);
	if w == 0 || h == 0 {
		return Err(format!("{preset}: initial framebuffer is {w}x{h}"));
	}
	let (taskbar_rect, start_btn_rect, tray_rect) = edition_shell_rects(preset, w, h);

	// 1. Pre-baseline warm-settle (dismiss transient balloons / startup windows), then
	//    capture cursor-free `desktop_idle` baseline by taking two parked-cursor renders
	//    and patching the 32x32 top-right park corner from the first render.
	let mut mouse_pos = (0i32, 0i32);
	e.mouse_abs(0, 0, 0);
	step_ms(e.as_mut(), 150);
	pre_baseline_warm_settle(preset, e.as_mut(), &mut mouse_pos, w, h, taskbar_rect, tray_rect);
	press_escape(e.as_mut());

	let park_alt_x = (w as i32 - 1).max(0);
	let park_alt_y = (h as i32 / 2).max(0);
	move_mouse_smooth(e.as_mut(), &mut mouse_pos, park_alt_x, park_alt_y, 0);
	step_ms(e.as_mut(), 250);
	let mut fb_clean_corner = Vec::new();
	render_opaque(e.as_mut(), &mut fb_clean_corner);

	let park_x = (w as i32 - 1).max(0);
	let park_y = 0;
	move_mouse_smooth(e.as_mut(), &mut mouse_pos, park_x, park_y, 0);
	step_ms(e.as_mut(), if is_win10_or_11(preset) { 900 } else { 300 });
	let mut fb_base = Vec::new();
	let (bw, bh) = render_opaque(e.as_mut(), &mut fb_base);
	let w = bw;
	let h = bh;
	if fb_clean_corner.len() == fb_base.len() {
		let corner = [w.saturating_sub(32), 0, 32.min(w), 32.min(h)];
		copy_rect_between(&mut fb_base, &fb_clean_corner, w, h, corner);
	}

	// Write baseline desktop and extracted shell chrome sprites.
	write_rgba_png(&out_dir.join("desktop_idle.png"), w, h, &fb_base)?;
	let mut draw_calls = Vec::new();
	let mut states = BTreeMap::new();

	draw_calls.push(CapturedDrawCall::BlitSprite {
		sprite_id: "desktop_idle".into(),
		dst_x: 0,
		dst_y: 0,
		w,
		h,
		alpha: 255,
	});
	states.insert(
		"desktop_idle".into(),
		CapturedStatePatch {
			name: "desktop_idle".into(),
			trigger_rect: [0, 0, w, h],
			patch_rect: [0, 0, w, h],
			sprite_file: "desktop_idle.png".into(),
			changed_pixels: w * h,
			cursor_pos: [park_x, park_y],
			mouse_buttons: 0,
			dwell_ms: 350,
		},
	);

	if taskbar_rect[2] > 0 && taskbar_rect[3] > 0 {
		let px = crop_rgba(&fb_base, w, h, taskbar_rect);
		write_rgba_png(&out_dir.join("taskbar_normal.png"), taskbar_rect[2], taskbar_rect[3], &px)?;
		draw_calls.push(CapturedDrawCall::BlitSprite {
			sprite_id: "taskbar_normal".into(),
			dst_x: taskbar_rect[0],
			dst_y: taskbar_rect[1],
			w: taskbar_rect[2],
			h: taskbar_rect[3],
			alpha: 255,
		});
	}
	if start_btn_rect[2] > 0 && start_btn_rect[3] > 0 {
		let px = crop_rgba(&fb_base, w, h, start_btn_rect);
		write_rgba_png(&out_dir.join("start_normal.png"), start_btn_rect[2], start_btn_rect[3], &px)?;
		draw_calls.push(CapturedDrawCall::BlitSprite {
			sprite_id: "start_normal".into(),
			dst_x: start_btn_rect[0],
			dst_y: start_btn_rect[1],
			w: start_btn_rect[2],
			h: start_btn_rect[3],
			alpha: 255,
		});
	}
	if tray_rect[2] > 0 && tray_rect[3] > 0 {
		let px = crop_rgba(&fb_base, w, h, tray_rect);
		write_rgba_png(&out_dir.join("tray_normal.png"), tray_rect[2], tray_rect[3], &px)?;
		draw_calls.push(CapturedDrawCall::BlitSprite {
			sprite_id: "tray_normal".into(),
			dst_x: tray_rect[0],
			dst_y: tray_rect[1],
			w: tray_rect[2],
			h: tray_rect[3],
			alpha: 255,
		});
	}

	let mut record_diff = |name: &str, trigger_rect: [u32; 4], cursor_pos: [i32; 2], mouse_buttons: u8, dwell_ms: u32, mask_tray: bool, fb_cur: &[u32]| -> Result<(), String> {
		let mut cmp_buf;
		let cmp_slice: &[u32] = if mask_tray && tray_rect[2] > 0 && tray_rect[3] > 0 && fb_cur.len() == fb_base.len() {
			cmp_buf = fb_cur.to_vec();
			copy_rect_between(&mut cmp_buf, &fb_base, w, h, tray_rect);
			&cmp_buf
		} else {
			fb_cur
		};
		if let Some(rect) = compute_dirty_rect(&fb_base, cmp_slice, w, h) {
			let (patch_px, changed) = extract_diff_patch(&fb_base, cmp_slice, w, h, rect);
			let sprite_file = format!("{name}.png");
			write_rgba_png(&out_dir.join(&sprite_file), rect[2], rect[3], &patch_px)?;
			println!(
				"[capture-ui] {preset}/{name}: rect=({}, {}, {}x{}) changed={changed} px -> {sprite_file}",
				rect[0], rect[1], rect[2], rect[3]
			);
			draw_calls.push(CapturedDrawCall::StatePatch {
				state_name: name.into(),
				trigger_rect,
				patch_rect: rect,
				sprite_file: sprite_file.clone(),
			});
			states.insert(
				name.into(),
				CapturedStatePatch {
					name: name.into(),
					trigger_rect,
					patch_rect: rect,
					sprite_file,
					changed_pixels: changed,
					cursor_pos,
					mouse_buttons,
					dwell_ms,
				},
			);
		} else {
			println!("[capture-ui] {preset}/{name}: no pixel diff from desktop_idle");
		}
		Ok(())
	};

	let mut fb_cur = Vec::new();
	let empty_x = ((w * 2) / 3) as i32;
	let empty_y = (h / 2) as i32;

	// 2. `start_hover` & 3. `start_tooltip` & 4. `start_open`
	if start_btn_rect[2] > 0 && start_btn_rect[3] > 0 {
		let sx = (start_btn_rect[0] + (start_btn_rect[2] / 2).min(24)) as i32;
		let sy = h.saturating_sub(14) as i32;

		move_mouse_smooth(e.as_mut(), &mut mouse_pos, sx, sy, 0);
		step_ms(e.as_mut(), 350);
		render_opaque(e.as_mut(), &mut fb_cur);
		record_diff("start_hover", start_btn_rect, [sx, sy], 0, 350, true, &fb_cur)?;

		// Hold cursor on Start button for tooltip dwell (~1250 ms).
		step_ms(e.as_mut(), 1250);
		render_opaque(e.as_mut(), &mut fb_cur);
		record_diff("start_tooltip", start_btn_rect, [sx, sy], 0, 1600, true, &fb_cur)?;

		// Left-click Start button to open real Start Menu.
		let (start_min_ms, start_max_ms) = if is_win10_or_11(preset) {
			(1400u64, 7000u64)
		} else if is_modern_shell(preset) {
			(1000u64, 4500u64)
		} else {
			(700u64, 3200u64)
		};
		let before_click = fb_cur.clone();
		e.mouse_abs(sx, sy, 1);
		step_ms(e.as_mut(), 90);
		e.mouse_abs(sx, sy, 0);
		wait_for_ui_settle_min_diff(e.as_mut(), &before_click, w, h, tray_rect, &mut fb_cur, start_min_ms, start_max_ms, 8_000);

		// If the mouse click did not open a full Start Menu (e.g. PS/2 relative offset or
		// Win10/11 XAML StartMenuExperienceHost wake), send Left Win key first, then Ctrl+Esc.
		let mut opened_px = diff_pixel_count_masked(&fb_base, &fb_cur, w, h, tray_rect);
		if opened_px < 8_000 {
			let before_win = fb_cur.clone();
			press_win_key(e.as_mut());
			wait_for_ui_settle_min_diff(e.as_mut(), &before_win, w, h, tray_rect, &mut fb_cur, start_min_ms, start_max_ms, 8_000);
			opened_px = diff_pixel_count_masked(&fb_base, &fb_cur, w, h, tray_rect);
		}
		if opened_px < 8_000 {
			let before_key = fb_cur.clone();
			press_ctrl_esc(e.as_mut());
			wait_for_ui_settle_min_diff(e.as_mut(), &before_key, w, h, tray_rect, &mut fb_cur, start_min_ms, start_max_ms, 8_000);
		}
		record_diff("start_open", start_btn_rect, [sx, sy], 1, start_min_ms as u32, true, &fb_cur)?;

		// Dismiss Start Menu / Start Screen cleanly and wait for settle back to `desktop_idle`
		// before right-clicking for `desktop_context_menu`.
		let center_x = (w / 2) as i32;
		let center_y = (h / 2) as i32;
		press_escape(e.as_mut());
		step_ms(e.as_mut(), if is_win10_or_11(preset) { 900 } else { 400 });
		render_opaque(e.as_mut(), &mut fb_cur);

		// On Windows 8.1 / 10 / 11, if the Start Screen/Menu is still open after Escape,
		// toggle Win key first so clicking the desktop does not launch a Start tile.
		if is_win10_or_11(preset)
			&& diff_pixel_count_masked(&fb_base, &fb_cur, w, h, tray_rect) >= 8_000
		{
			press_win_key(e.as_mut());
			step_ms(e.as_mut(), 900);
			render_opaque(e.as_mut(), &mut fb_cur);
		}

		// Click empty desktop spot (w/2, h/2) and wait until screen settles back to `desktop_idle`.
		move_mouse_smooth(e.as_mut(), &mut mouse_pos, center_x, center_y, 0);
		e.mouse_abs(center_x, center_y, 1);
		step_ms(e.as_mut(), 80);
		e.mouse_abs(center_x, center_y, 0);

		let dismiss_t0 = Instant::now();
		let mut stable_ms = 0u64;
		render_opaque(e.as_mut(), &mut fb_cur);
		let mut last_dismiss = fb_cur.clone();
		let mut retried = false;
		while (dismiss_t0.elapsed().as_millis() as u64) < 3500 {
			step_ms(e.as_mut(), 300);
			render_opaque(e.as_mut(), &mut fb_cur);
			let diff_base = diff_pixel_count_masked(&fb_base, &fb_cur, w, h, tray_rect);
			let frame_delta = diff_pixel_count_masked(&last_dismiss, &fb_cur, w, h, tray_rect);
			if diff_base < 4_000 && frame_delta <= 128 {
				stable_ms += 300;
				if stable_ms >= 600 {
					break;
				}
			} else {
				stable_ms = 0;
				if !retried && dismiss_t0.elapsed().as_millis() >= 1400 {
					retried = true;
					press_escape(e.as_mut());
					e.mouse_abs(center_x, center_y, 1);
					step_ms(e.as_mut(), 80);
					e.mouse_abs(center_x, center_y, 0);
				}
			}
			last_dismiss.clone_from(&fb_cur);
		}
	}

	// 5. `desktop_context_menu`: left-click empty desktop to focus, then right-click
	//    (with Shift+F10 and Apps-key fallbacks when right-click only moves the cursor).
	let (ctx_min_ms, ctx_max_ms) = if is_win10_or_11(preset) {
		(1200u64, 6000u64)
	} else if is_modern_shell(preset) {
		(1000u64, 4800u64)
	} else {
		(700u64, 2600u64)
	};
	move_mouse_smooth(e.as_mut(), &mut mouse_pos, empty_x, empty_y, 0);
	e.mouse_abs(empty_x, empty_y, 1);
	step_ms(e.as_mut(), 70);
	e.mouse_abs(empty_x, empty_y, 0);
	step_ms(e.as_mut(), if is_win10_or_11(preset) { 500 } else { 300 });
	render_opaque(e.as_mut(), &mut fb_cur);
	let before_ctx = fb_cur.clone();

	e.mouse_abs(empty_x, empty_y, 2);
	step_ms(e.as_mut(), 100);
	e.mouse_abs(empty_x, empty_y, 0);
	wait_for_ui_settle_min_diff(e.as_mut(), &before_ctx, w, h, tray_rect, &mut fb_cur, ctx_min_ms, ctx_max_ms, 2_500);

	if start_btn_rect[2] > 0 {
		let mut ctx_px = diff_pixel_count_masked(&fb_base, &fb_cur, w, h, tray_rect);
		if ctx_px < 2_500 {
			let before_sf10 = fb_cur.clone();
			press_shift_f10(e.as_mut());
			wait_for_ui_settle_min_diff(e.as_mut(), &before_sf10, w, h, tray_rect, &mut fb_cur, ctx_min_ms, ctx_max_ms, 2_500);
			ctx_px = diff_pixel_count_masked(&fb_base, &fb_cur, w, h, tray_rect);
		}
		if ctx_px < 2_500 {
			let before_apps = fb_cur.clone();
			press_apps_key(e.as_mut());
			wait_for_ui_settle_min_diff(e.as_mut(), &before_apps, w, h, tray_rect, &mut fb_cur, ctx_min_ms, ctx_max_ms, 2_500);
		}
	}
	record_diff(
		"desktop_context_menu",
		[0, 0, w, taskbar_rect[1].max(h.saturating_sub(taskbar_rect[3]))],
		[empty_x, empty_y],
		2,
		ctx_min_ms as u32,
		true,
		&fb_cur,
	)?;
	press_escape(e.as_mut());

	// 6. `icon_hover` & `icon_selected` (top-left desktop icon slot: 0..75, 0..75)
	let icon_rect = [0, 0, 75u32.min(w), 75u32.min(h)];
	let ix = 36i32.min(w as i32 - 1);
	let iy = 36i32.min(h as i32 - 1);
	move_mouse_smooth(e.as_mut(), &mut mouse_pos, ix, iy, 0);
	step_ms(e.as_mut(), 400);
	render_opaque(e.as_mut(), &mut fb_cur);
	record_diff("icon_hover", icon_rect, [ix, iy], 0, 400, true, &fb_cur)?;

	e.mouse_abs(ix, iy, 1);
	step_ms(e.as_mut(), 90);
	e.mouse_abs(ix, iy, 0);
	step_ms(e.as_mut(), 500);
	render_opaque(e.as_mut(), &mut fb_cur);
	record_diff("icon_selected", icon_rect, [ix, iy], 1, 500, true, &fb_cur)?;

	// Deselect icon by clicking empty desktop before tray clock hover.
	move_mouse_smooth(e.as_mut(), &mut mouse_pos, empty_x, empty_y, 0);
	e.mouse_abs(empty_x, empty_y, 1);
	step_ms(e.as_mut(), 70);
	e.mouse_abs(empty_x, empty_y, 0);
	step_ms(e.as_mut(), 300);

	// 7. `tray_clock_hover` (bottom-right tray clock + date tooltip)
	if tray_rect[2] > 0 && tray_rect[3] > 0 {
		let tx = w.saturating_sub(36) as i32;
		let ty = h.saturating_sub(14) as i32;
		move_mouse_smooth(e.as_mut(), &mut mouse_pos, tx, ty, 0);
		step_ms(e.as_mut(), 1350);
		render_opaque(e.as_mut(), &mut fb_cur);
		record_diff("tray_clock_hover", tray_rect, [tx, ty], 0, 1350, false, &fb_cur)?;
	}

	let manifest = UiCaptureManifest {
		edition: preset.to_string(),
		width: w,
		height: h,
		taskbar_rect,
		start_btn_rect,
		tray_rect,
		draw_calls,
		states,
	};

	let manifest_path = out_dir.join("manifest.json");
	std::fs::write(&manifest_path, manifest.to_json())
		.map_err(|err| format!("{}: {err}", manifest_path.display()))?;

	println!(
		"[capture-ui] captured {} ({}x{}, {} states, {} draw calls) to {} in {:.2} s",
		preset,
		w,
		h,
		manifest.states.len(),
		manifest.draw_calls.len(),
		out_dir.display(),
		t0.elapsed().as_secs_f64()
	);
	Ok(manifest)
}

/// CLI handler for `vibebox capture-ui <preset> [--out DIR] [--apps [all|a,b,...]]`.
pub fn cmd_capture_ui(args: &[String]) -> Result<(), String> {
	let mut preset: Option<String> = None;
	let mut out_dir: Option<PathBuf> = None;
	let mut apps_spec: Option<String> = None;
	let mut i = 0;
	while i < args.len() {
		match args[i].as_str() {
			"--out" => {
				i += 1;
				let val = args.get(i).ok_or("--out requires a directory path")?;
				out_dir = Some(PathBuf::from(val));
			}
			a if a.starts_with("--out=") => {
				out_dir = Some(PathBuf::from(&a["--out=".len()..]));
			}
			"--apps" => {
				if let Some(next) = args.get(i + 1) {
					if !next.starts_with('-') {
						i += 1;
						apps_spec = Some(next.clone());
					} else {
						apps_spec = Some("all".to_string());
					}
				} else {
					apps_spec = Some("all".to_string());
				}
			}
			a if a.starts_with("--apps=") => {
				apps_spec = Some(a["--apps=".len()..].to_string());
			}
			"-h" | "--help" => {
				println!("usage: vibebox capture-ui <preset> [--out DIR] [--apps [all|control,mspaint,notepad,calc,taskmgr,cmd,explorer]]");
				return Ok(());
			}
			a if a.starts_with('-') => return Err(format!("unknown option {a} (usage: vibebox capture-ui <preset> [--out DIR] [--apps [all|a,b,...]])")),
			a => {
				if preset.is_some() {
					return Err(format!("unexpected extra argument {a}"));
				}
				preset = Some(a.to_string());
			}
		}
		i += 1;
	}
	let preset = preset.ok_or("usage: vibebox capture-ui <preset> [--out DIR] [--apps [all|a,b,...]]")?;
	let dir = out_dir.unwrap_or_else(|| default_capture_dir(&preset));
	if let Some(spec) = apps_spec {
		let parsed = ui_capture_apps::parse_app_list(&spec);
		let refs: Vec<&str> = parsed.iter().map(String::as_str).collect();
		ui_capture_apps::capture_apps_for_preset(&preset, &refs, &dir)?;
	} else {
		capture_preset(&preset, &dir)?;
	}
	Ok(())
}

#[cfg(test)]
mod tests {
	use super::*;

	fn rgba(r: u8, g: u8, b: u8, a: u8) -> u32 {
		u32::from_le_bytes([r, g, b, a])
	}

	#[test]
	fn compute_dirty_rect_exact_tight_bounds_and_empty_diff() {
		let w = 16u32;
		let h = 12u32;
		let base = vec![rgba(10, 20, 30, 255); (w * h) as usize];
		let mut cur = base.clone();

		// Empty diff returns None.
		assert_eq!(compute_dirty_rect(&base, &cur, w, h), None);

		// Single pixel diff gives 1x1 tight rect.
		cur[(5 * w + 7) as usize] = rgba(255, 0, 0, 255);
		assert_eq!(compute_dirty_rect(&base, &cur, w, h), Some([7, 5, 1, 1]));

		// Multiple pixels span exact min/max bounds.
		cur[(2 * w + 11) as usize] = rgba(0, 255, 0, 255);
		cur[(9 * w + 3) as usize] = rgba(0, 0, 255, 255);
		assert_eq!(compute_dirty_rect(&base, &cur, w, h), Some([3, 2, 9, 8]));

		// Extract diff patch preserves only changed pixels with alpha=255 and unchanged with alpha=0.
		let rect = compute_dirty_rect(&base, &cur, w, h).unwrap();
		let (patch, count) = extract_diff_patch(&base, &cur, w, h, rect);
		assert_eq!(count, 3);
		assert_eq!(patch.len(), (9 * 8) as usize);
		// (7, 5) relative to (3, 2) is (4, 3)
		assert_eq!(patch[(3 * 9 + 4) as usize], rgba(255, 0, 0, 255));
		// (3, 2) is unchanged -> alpha 0
		assert_eq!(patch[0], 0);
	}

	#[test]
	fn manifest_json_round_trip_and_atlas_replay_pixel_exact() {
		let tmp = std::env::temp_dir().join(format!("vibebox-ui-capture-test-{}", std::process::id()));
		let _ = std::fs::remove_dir_all(&tmp);
		std::fs::create_dir_all(&tmp).unwrap();

		let w = 20u32;
		let h = 16u32;
		let base = vec![rgba(30, 60, 120, 255); (w * h) as usize];
		let mut hovered = base.clone();
		for y in 12..16 {
			for x in 0..6 {
				hovered[(y * w + x) as usize] = rgba(60, 190, 70, 255);
			}
		}

		write_rgba_png(&tmp.join("desktop_idle.png"), w, h, &base).unwrap();
		let dirty = compute_dirty_rect(&base, &hovered, w, h).unwrap();
		assert_eq!(dirty, [0, 12, 6, 4]);
		let (patch_px, changed) = extract_diff_patch(&base, &hovered, w, h, dirty);
		assert_eq!(changed, 24);
		write_rgba_png(&tmp.join("start_hover.png"), dirty[2], dirty[3], &patch_px).unwrap();

		let mut states = BTreeMap::new();
		states.insert(
			"desktop_idle".into(),
			CapturedStatePatch {
				name: "desktop_idle".into(),
				trigger_rect: [0, 0, w, h],
				patch_rect: [0, 0, w, h],
				sprite_file: "desktop_idle.png".into(),
				changed_pixels: w * h,
				cursor_pos: [19, 0],
				mouse_buttons: 0,
				dwell_ms: 300,
			},
		);
		states.insert(
			"start_hover".into(),
			CapturedStatePatch {
				name: "start_hover".into(),
				trigger_rect: [0, 12, 6, 4],
				patch_rect: dirty,
				sprite_file: "start_hover.png".into(),
				changed_pixels: changed,
				cursor_pos: [3, 14],
				mouse_buttons: 0,
				dwell_ms: 350,
			},
		);

		let manifest = UiCaptureManifest {
			edition: "winxp".into(),
			width: w,
			height: h,
			taskbar_rect: [0, 12, w, 4],
			start_btn_rect: [0, 12, 6, 4],
			tray_rect: [14, 12, 6, 4],
			draw_calls: vec![
				CapturedDrawCall::BlitSprite { sprite_id: "desktop_idle".into(), dst_x: 0, dst_y: 0, w, h, alpha: 255 },
				CapturedDrawCall::NineSlice { sprite_id: "desktop_idle".into(), dst: [2, 2, 8, 6], border: [1, 1, 1, 1] },
				CapturedDrawCall::FillRect { rect: [14, 12, 6, 4], rgba: [18, 144, 232, 0] },
				CapturedDrawCall::TextShadow {
					text: "Start".into(),
					x: 1,
					y: 13,
					font: "Tahoma".into(),
					px: 11,
					color: [255, 255, 255, 255],
					shadow: [0, 0, 0, 180],
				},
				CapturedDrawCall::StatePatch {
					state_name: "start_hover".into(),
					trigger_rect: [0, 12, 6, 4],
					patch_rect: dirty,
					sprite_file: "start_hover.png".into(),
				},
			],
			states,
		};

		let json_str = manifest.to_json();
		let parsed = UiCaptureManifest::from_json(&json_str).unwrap();
		assert_eq!(parsed, manifest);

		std::fs::write(tmp.join("manifest.json"), &json_str).unwrap();
		let atlas = CapturedUiAtlas::load_from_dir(&tmp).unwrap();
		assert_eq!(atlas.state_for_hover(3, 14), Some("start_hover"));
		assert_eq!(atlas.state_for_hover(10, 5), None);

		let mut fb = vec![0u32; (w * h) as usize];
		atlas.replay_base(&mut fb, w, h);
		assert_eq!(fb, base);

		assert!(atlas.replay_state("start_hover", &mut fb, w, h));
		assert_eq!(fb, hovered);

		let _ = std::fs::remove_dir_all(&tmp);
	}

	#[test]
	fn edition_shell_rects_classic_and_modern_geometry() {
		// Pre-95 Program Manager editions have no taskbar.
		assert_eq!(edition_shell_rects("win31", 1024, 768), ([0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]));
		assert_eq!(edition_shell_rects("winnt31", 800, 600), ([0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]));

		// Win95 / Win98 / WinMe: 28px taskbar, 54px Start, 82px tray with 2px right margin.
		let (tb95, st95, tr95) = edition_shell_rects("win95", 1024, 768);
		assert_eq!(tb95, [0, 740, 1024, 28]);
		assert_eq!(st95, [2, 742, 54, 24]);
		assert_eq!(tr95, [940, 742, 82, 24]);

		let (tb98, st98, tr98) = edition_shell_rects("win98", 640, 480);
		assert_eq!(tb98, [0, 452, 640, 28]);
		assert_eq!(st98, [2, 454, 54, 24]);
		assert_eq!(tr98, [556, 454, 82, 24]);

		let (tbme, _, _) = edition_shell_rects("winme", 800, 600);
		assert_eq!(tbme, [0, 572, 800, 28]);

		// NT4 / Win2k: 28px taskbar, 54px Start, 72px tray with 2px right margin.
		let (tb2k, st2k, tr2k) = edition_shell_rects("win2k", 640, 480);
		assert_eq!(tb2k, [0, 452, 640, 28]);
		assert_eq!(st2k, [2, 454, 54, 24]);
		assert_eq!(tr2k, [566, 454, 72, 24]);

		let (tbnt4, _, _) = edition_shell_rects("winnt4", 800, 600);
		assert_eq!(tbnt4, [0, 572, 800, 28]);

		// Modern editions.
		let (tb10, st10, _) = edition_shell_rects("tiny10", 1024, 768);
		assert_eq!(tb10, [0, 728, 1024, 40]);
		assert_eq!(st10, [0, 728, 48, 40]);

		let (tb11, st11, _) = edition_shell_rects("tiny11", 1024, 768);
		assert_eq!(tb11, [0, 720, 1024, 48]);
		assert_eq!(st11, [396, 720, 44, 48]);
	}

	#[test]
	fn diff_pixel_count_masked_ignores_mask_rect() {
		let w = 16u32;
		let h = 12u32;
		let base = vec![rgba(10, 20, 30, 255); (w * h) as usize];
		let mut cur = base.clone();
		// Change 4 pixels inside tray mask [10, 8, 6, 4] and 3 pixels outside.
		for x in 10..14 {
			cur[(9 * w + x) as usize] = rgba(255, 255, 255, 255);
		}
		for x in 1..4 {
			cur[(2 * w + x) as usize] = rgba(0, 255, 0, 255);
		}
		assert_eq!(diff_pixel_count_masked(&base, &cur, w, h, [0, 0, 0, 0]), 7);
		assert_eq!(diff_pixel_count_masked(&base, &cur, w, h, [10, 8, 6, 4]), 3);
	}
}
