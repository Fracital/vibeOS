//! Automated live Windows VM UI draw-call and interactive state sweep for inbox apps.
//!
//! Boots a real Windows preset on `EngineKind::Rust`, captures a clean `desktop_idle`
//! baseline, launches each requested inbox app via `Win+R`, extracts tight dirty-rect
//! window sprites, hover state patches, and open dropdown menu patches, and writes
//! per-app manifests plus an aggregate `sweep-report.json`.

use std::collections::BTreeMap;
use std::path::Path;
use std::time::Instant;

use crate::engine::Engine;
use crate::ui::serde_json_lite::{self as json, Value};

use super::{
	CapturedDrawCall, CapturedStatePatch, compute_dirty_rect, copy_rect_between, crop_rgba,
	diff_pixel_count_masked, edition_shell_rects, extract_diff_patch, fmt_u32_4, json_quote,
	move_mouse_smooth, parse_str_field, parse_u32_4_field, parse_u32_field,
	pre_baseline_warm_settle, press_alt_f4, press_alt_key, press_escape, render_opaque, step_ms,
	type_text_paced, write_rgba_png,
};

/// Default inbox app list swept when `--apps` or `--apps all` is requested.
pub const DEFAULT_APPS: &[&str] = &[
	"control",
	"mspaint",
	"notepad",
	"calc",
	"taskmgr",
	"cmd",
	"explorer",
	"regedit",
	"wordpad",
];

/// Launch and interaction specification for one Windows inbox application.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AppLaunchSpec {
	pub id: String,
	pub command: String,
	/// Set 1 make scancode paired with Left Alt to open the app's first dropdown menu.
	pub menu_alt_key: u8,
	pub menu_label: String,
	pub launch_wait_ms: u64,
	pub max_wait_ms: u64,
}

/// Per-app capture manifest written to `<out_dir>/apps/<app>/manifest.json`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AppCaptureManifest {
	pub preset: String,
	pub app: String,
	pub command: String,
	pub desktop_width: u32,
	pub desktop_height: u32,
	pub window_rect: Option<[u32; 4]>,
	pub window_changed_pixels: u32,
	pub menu_rect: Option<[u32; 4]>,
	pub menu_changed_pixels: u32,
	pub hover_rect: Option<[u32; 4]>,
	pub hover_changed_pixels: u32,
	pub capture_ms: u64,
	pub draw_calls: Vec<CapturedDrawCall>,
	pub states: BTreeMap<String, CapturedStatePatch>,
}

/// Summary row for one app inside `AppSweepReport`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AppCaptureSummary {
	pub app: String,
	pub command: String,
	pub captured: bool,
	pub window_rect: Option<[u32; 4]>,
	pub window_changed_pixels: u32,
	pub menu_rect: Option<[u32; 4]>,
	pub menu_changed_pixels: u32,
	pub hover_rect: Option<[u32; 4]>,
	pub hover_changed_pixels: u32,
	pub draw_call_count: usize,
	pub capture_ms: u64,
	pub manifest_path: String,
}

/// Aggregate report written to `<out_dir>/apps/sweep-report.json`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AppSweepReport {
	pub preset: String,
	pub desktop_width: u32,
	pub desktop_height: u32,
	pub total_ms: u64,
	pub apps: Vec<AppCaptureSummary>,
}

/// Resolves an app name or common alias into its `AppLaunchSpec`.
pub fn app_launch_spec(raw: &str) -> AppLaunchSpec {
	let key = raw.trim().to_ascii_lowercase();
	let norm = key.strip_suffix(".exe").unwrap_or(&key);
	match norm {
		"control" | "controlpanel" | "cpl" => AppLaunchSpec {
			id: "control".into(),
			command: "control.exe".into(),
			menu_alt_key: 0x21, // F (File)
			menu_label: "Alt+F".into(),
			launch_wait_ms: 2800,
			max_wait_ms: 14000,
		},
		"mspaint" | "paint" => AppLaunchSpec {
			id: "mspaint".into(),
			command: "mspaint.exe".into(),
			menu_alt_key: 0x21, // F (File / Paint button)
			menu_label: "Alt+F".into(),
			launch_wait_ms: 1800,
			max_wait_ms: 8000,
		},
		"notepad" => AppLaunchSpec {
			id: "notepad".into(),
			command: "notepad.exe".into(),
			menu_alt_key: 0x21, // F (File)
			menu_label: "Alt+F".into(),
			launch_wait_ms: 1200,
			max_wait_ms: 6000,
		},
		"calc" | "calculator" => AppLaunchSpec {
			id: "calc".into(),
			command: "calc.exe".into(),
			menu_alt_key: 0x2F, // V (View)
			menu_label: "Alt+V".into(),
			launch_wait_ms: 1400,
			max_wait_ms: 6500,
		},
		"taskmgr" | "taskmanager" => AppLaunchSpec {
			id: "taskmgr".into(),
			command: "taskmgr.exe".into(),
			menu_alt_key: 0x21, // F (File)
			menu_label: "Alt+F".into(),
			launch_wait_ms: 1800,
			max_wait_ms: 8000,
		},
		"cmd" | "command" => AppLaunchSpec {
			id: "cmd".into(),
			command: "cmd.exe".into(),
			menu_alt_key: 0x39, // Space (System menu)
			menu_label: "Alt+Space".into(),
			launch_wait_ms: 1200,
			max_wait_ms: 6000,
		},
		"explorer" => AppLaunchSpec {
			id: "explorer".into(),
			command: "explorer.exe".into(),
			menu_alt_key: 0x21, // F (File)
			menu_label: "Alt+F".into(),
			launch_wait_ms: 2000,
			max_wait_ms: 8500,
		},
		"regedit" => AppLaunchSpec {
			id: "regedit".into(),
			command: "regedit.exe".into(),
			menu_alt_key: 0x21, // F (File)
			menu_label: "Alt+F".into(),
			launch_wait_ms: 1800,
			max_wait_ms: 8000,
		},
		"wordpad" | "write" => AppLaunchSpec {
			id: "wordpad".into(),
			command: "wordpad.exe".into(),
			menu_alt_key: 0x21, // F (File)
			menu_label: "Alt+F".into(),
			launch_wait_ms: 1800,
			max_wait_ms: 8000,
		},
		other => AppLaunchSpec {
			id: other.to_string(),
			command: format!("{other}.exe"),
			menu_alt_key: 0x21, // F (File)
			menu_label: "Alt+F".into(),
			launch_wait_ms: 1600,
			max_wait_ms: 7500,
		},
	}
}

/// Resolves an app name for a specific Windows preset, handling Win9x (`command.com`)
/// and longer paint/settle timeouts on Windows 10/11 guests.
pub fn app_launch_spec_for_preset(preset: &str, raw: &str) -> AppLaunchSpec {
	let mut spec = app_launch_spec(raw);
	if matches!(preset, "win95" | "win98" | "winme") && spec.id == "cmd" {
		spec.command = "command.com".into();
	}
	if preset == "tiny7" {
		spec.launch_wait_ms = (spec.launch_wait_ms * 13) / 10;
		spec.max_wait_ms = (spec.max_wait_ms * 15) / 10;
	}
	if matches!(preset, "tiny81" | "tiny10" | "tiny11") {
		spec.launch_wait_ms = (spec.launch_wait_ms * 16) / 10;
		spec.max_wait_ms = (spec.max_wait_ms * 18) / 10;
	}
	spec
}

/// Parses a `--apps` value (`"all"` or comma-separated app names) into canonical app IDs.
pub fn parse_app_list(spec: &str) -> Vec<String> {
	let trimmed = spec.trim();
	if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("all") {
		return DEFAULT_APPS.iter().map(|s| (*s).to_string()).collect();
	}
	let mut out = Vec::new();
	for part in trimmed.split(',') {
		let p = part.trim();
		if p.is_empty() {
			continue;
		}
		if p.eq_ignore_ascii_case("all") {
			for &d in DEFAULT_APPS {
				let s = d.to_string();
				if !out.contains(&s) {
					out.push(s);
				}
			}
			continue;
		}
		let id = app_launch_spec(p).id;
		if !out.contains(&id) {
			out.push(id);
		}
	}
	out
}

/// Computes the tight dirty rect of `cur` against `base` while masking out `mask_rect`
/// (typically the taskbar/tray strip so taskbar buttons do not stretch the app window bounds).
pub fn extract_window_dirty_rect(
	base: &[u32],
	cur: &[u32],
	w: u32,
	h: u32,
	mask_rect: [u32; 4],
) -> Option<([u32; 4], u32)> {
	let len = (w as usize).checked_mul(h as usize)?;
	if len == 0 || base.len() < len || cur.len() < len {
		return None;
	}
	let mut masked;
	let cmp: &[u32] = if mask_rect[2] > 0 && mask_rect[3] > 0 {
		masked = cur[..len].to_vec();
		copy_rect_between(&mut masked, base, w, h, mask_rect);
		&masked
	} else {
		&cur[..len]
	};
	let rect = compute_dirty_rect(base, cmp, w, h)?;
	let (_patch, changed) = extract_diff_patch(base, cmp, w, h, rect);
	Some((rect, changed))
}

/// Finds the largest connected region of changed pixels (on an 8x8 tile grid, masking
/// `mask_rect`) and returns its exact pixel-tight `[x, y, w, h]` bounds and changed pixel count.
/// This prevents stray desktop icon focus rectangles or a parked cursor from stretching an
/// app window's bounding box across the whole desktop.
pub fn extract_dominant_window_rect(
	base: &[u32],
	cur: &[u32],
	w: u32,
	h: u32,
	mask_rect: [u32; 4],
) -> Option<([u32; 4], u32)> {
	let len = (w as usize).checked_mul(h as usize)?;
	if len == 0 || base.len() < len || cur.len() < len {
		return None;
	}
	let mut masked;
	let cmp: &[u32] = if mask_rect[2] > 0 && mask_rect[3] > 0 {
		masked = cur[..len].to_vec();
		copy_rect_between(&mut masked, base, w, h, mask_rect);
		&masked
	} else {
		&cur[..len]
	};

	const CELL: u32 = 8;
	let gw = (w + CELL - 1) / CELL;
	let gh = (h + CELL - 1) / CELL;
	let gcount = (gw as usize) * (gh as usize);
	let mut cell_px = vec![0u16; gcount];
	let mut any = false;

	for y in 0..h {
		let row = (y as usize) * (w as usize);
		let gy = (y / CELL) as usize;
		let grow = gy * (gw as usize);
		for x in 0..w {
			let idx = row + x as usize;
			if base[idx] != cmp[idx] {
				let gx = (x / CELL) as usize;
				cell_px[grow + gx] = cell_px[grow + gx].saturating_add(1);
				any = true;
			}
		}
	}
	if !any {
		return None;
	}

	let mut visited = vec![false; gcount];
	let mut best_cells: Vec<usize> = Vec::new();
	let mut best_weight: u32 = 0;
	let mut queue: Vec<usize> = Vec::new();
	let mut comp: Vec<usize> = Vec::new();

	for start in 0..gcount {
		if cell_px[start] == 0 || visited[start] {
			continue;
		}
		visited[start] = true;
		queue.clear();
		comp.clear();
		queue.push(start);
		let mut weight: u32 = 0;
		let mut head = 0;
		while head < queue.len() {
			let cur_idx = queue[head];
			head += 1;
			comp.push(cur_idx);
			weight += cell_px[cur_idx] as u32;
			let cx = (cur_idx % gw as usize) as i32;
			let cy = (cur_idx / gw as usize) as i32;
			for dy in -1i32..=1 {
				let ny = cy + dy;
				if ny < 0 || ny >= gh as i32 {
					continue;
				}
				for dx in -1i32..=1 {
					if dx == 0 && dy == 0 {
						continue;
					}
					let nx = cx + dx;
					if nx < 0 || nx >= gw as i32 {
						continue;
					}
					let nidx = (ny as usize) * (gw as usize) + (nx as usize);
					if cell_px[nidx] > 0 && !visited[nidx] {
						visited[nidx] = true;
						queue.push(nidx);
					}
				}
			}
		}
		if weight > best_weight {
			best_weight = weight;
			best_cells.clear();
			best_cells.extend_from_slice(&comp);
		}
	}

	if best_cells.is_empty() {
		return None;
	}

	let mut in_best = vec![false; gcount];
	for &c in &best_cells {
		in_best[c] = true;
	}

	let mut min_x = w;
	let mut min_y = h;
	let mut max_x = 0u32;
	let mut max_y = 0u32;
	let mut found = false;
	for &c in &best_cells {
		let gx = (c % gw as usize) as u32;
		let gy = (c / gw as usize) as u32;
		let x0 = gx * CELL;
		let y0 = gy * CELL;
		let x1 = (x0 + CELL).min(w);
		let y1 = (y0 + CELL).min(h);
		for y in y0..y1 {
			let row = (y as usize) * (w as usize);
			for x in x0..x1 {
				let idx = row + x as usize;
				if base[idx] != cmp[idx] {
					if !found {
						min_x = x;
						max_x = x;
						min_y = y;
						max_y = y;
						found = true;
					} else {
						if x < min_x { min_x = x; }
						if x > max_x { max_x = x; }
						if y < min_y { min_y = y; }
						if y > max_y { max_y = y; }
					}
				}
			}
		}
	}
	if found {
		Some(([min_x, min_y, max_x - min_x + 1, max_y - min_y + 1], best_weight))
	} else {
		None
	}
}

/// Returns true if a captured dirty rect represents a genuine application window rather
/// than a stray cursor move or small transient tooltip.
pub fn is_valid_window_capture(rect: [u32; 4], changed_px: u32) -> bool {
	changed_px >= 2500 && rect[2] >= 120 && rect[3] >= 80
}

/// Returns true if a captured dirty rect represents a genuine Run dialog (filtering out
/// tiny cursor-only diffs).
pub fn is_valid_run_dialog(rect: [u32; 4], changed_px: u32) -> bool {
	changed_px > 4000 && rect[2] >= 120 && rect[3] >= 80
}

/// Returns true if `rect` matches a tall bottom-left Start Menu anchored to `taskbar_rect`
/// rather than a compact Run dialog.
pub fn is_start_menu_rect(rect: [u32; 4], taskbar_rect: [u32; 4]) -> bool {
	if taskbar_rect[1] == 0 {
		return false;
	}
	rect[0] <= 8 && rect[3] >= 300 && rect[1].saturating_add(rect[3]) >= taskbar_rect[1].saturating_sub(12)
}

fn count_diff_pixels(a: &[u32], b: &[u32]) -> u32 {
	a.iter().zip(b.iter()).filter(|(x, y)| x != y).count() as u32
}

fn fmt_opt_u32_4(r: Option<[u32; 4]>) -> String {
	match r {
		Some(v) => fmt_u32_4(v),
		None => "null".to_string(),
	}
}

#[allow(dead_code)]
fn parse_opt_u32_4_field(v: &Value, key: &str) -> Result<Option<[u32; 4]>, String> {
	match v.get(key) {
		None | Some(Value::Null) => Ok(None),
		Some(_) => Ok(Some(parse_u32_4_field(v, key)?)),
	}
}

#[allow(dead_code)]
fn parse_u64_field(v: &Value, key: &str) -> Result<u64, String> {
	v.get(key)
		.and_then(Value::num)
		.map(|n| n.max(0.0) as u64)
		.ok_or_else(|| format!("missing numeric field '{key}'"))
}

#[allow(dead_code)]
fn parse_bool_field(v: &Value, key: &str) -> Result<bool, String> {
	match v.get(key) {
		Some(Value::Bool(b)) => Ok(*b),
		_ => Err(format!("missing boolean field '{key}'")),
	}
}

impl AppCaptureManifest {
	/// Serializes a per-app capture manifest to readable JSON.
	pub fn to_json(&self) -> String {
		let mut s = String::new();
		s.push_str("{\n");
		s.push_str(&format!("  \"preset\": {},\n", json_quote(&self.preset)));
		s.push_str(&format!("  \"app\": {},\n", json_quote(&self.app)));
		s.push_str(&format!("  \"command\": {},\n", json_quote(&self.command)));
		s.push_str(&format!("  \"desktop_width\": {},\n", self.desktop_width));
		s.push_str(&format!("  \"desktop_height\": {},\n", self.desktop_height));
		s.push_str(&format!("  \"window_rect\": {},\n", fmt_opt_u32_4(self.window_rect)));
		s.push_str(&format!("  \"window_changed_pixels\": {},\n", self.window_changed_pixels));
		s.push_str(&format!("  \"menu_rect\": {},\n", fmt_opt_u32_4(self.menu_rect)));
		s.push_str(&format!("  \"menu_changed_pixels\": {},\n", self.menu_changed_pixels));
		s.push_str(&format!("  \"hover_rect\": {},\n", fmt_opt_u32_4(self.hover_rect)));
		s.push_str(&format!("  \"hover_changed_pixels\": {},\n", self.hover_changed_pixels));
		s.push_str(&format!("  \"capture_ms\": {},\n", self.capture_ms));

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
		let total = self.states.len();
		for (i, (k, st)) in self.states.iter().enumerate() {
			s.push_str(&format!("    {}: {}", json_quote(k), st.to_json()));
			if i + 1 < total {
				s.push(',');
			}
			s.push('\n');
		}
		s.push_str("  }\n");
		s.push_str("}\n");
		s
	}

	/// Parses a per-app capture manifest from JSON produced by `to_json`.
	#[allow(dead_code)]
	pub fn from_json(text: &str) -> Result<Self, String> {
		let root = json::parse(text)?;
		let mut draw_calls = Vec::new();
		for item in root.get("draw_calls").map(Value::arr).unwrap_or(&[]) {
			draw_calls.push(CapturedDrawCall::from_json(item)?);
		}
		let mut states = BTreeMap::new();
		if let Some(Value::Obj(entries)) = root.get("states") {
			for (k, v) in entries {
				states.insert(k.clone(), CapturedStatePatch::from_json(v)?);
			}
		}
		Ok(AppCaptureManifest {
			preset: parse_str_field(&root, "preset")?,
			app: parse_str_field(&root, "app")?,
			command: parse_str_field(&root, "command")?,
			desktop_width: parse_u32_field(&root, "desktop_width")?,
			desktop_height: parse_u32_field(&root, "desktop_height")?,
			window_rect: parse_opt_u32_4_field(&root, "window_rect")?,
			window_changed_pixels: parse_u32_field(&root, "window_changed_pixels")?,
			menu_rect: parse_opt_u32_4_field(&root, "menu_rect")?,
			menu_changed_pixels: parse_u32_field(&root, "menu_changed_pixels")?,
			hover_rect: parse_opt_u32_4_field(&root, "hover_rect")?,
			hover_changed_pixels: parse_u32_field(&root, "hover_changed_pixels")?,
			capture_ms: parse_u64_field(&root, "capture_ms")?,
			draw_calls,
			states,
		})
	}
}

impl AppCaptureSummary {
	fn to_json(&self) -> String {
		format!(
			"{{\"app\":{},\"command\":{},\"captured\":{},\"window_rect\":{},\"window_changed_pixels\":{},\"menu_rect\":{},\"menu_changed_pixels\":{},\"hover_rect\":{},\"hover_changed_pixels\":{},\"draw_call_count\":{},\"capture_ms\":{},\"manifest_path\":{}}}",
			json_quote(&self.app),
			json_quote(&self.command),
			self.captured,
			fmt_opt_u32_4(self.window_rect),
			self.window_changed_pixels,
			fmt_opt_u32_4(self.menu_rect),
			self.menu_changed_pixels,
			fmt_opt_u32_4(self.hover_rect),
			self.hover_changed_pixels,
			self.draw_call_count,
			self.capture_ms,
			json_quote(&self.manifest_path)
		)
	}

	#[allow(dead_code)]
	fn from_json(v: &Value) -> Result<Self, String> {
		Ok(AppCaptureSummary {
			app: parse_str_field(v, "app")?,
			command: parse_str_field(v, "command")?,
			captured: parse_bool_field(v, "captured")?,
			window_rect: parse_opt_u32_4_field(v, "window_rect")?,
			window_changed_pixels: parse_u32_field(v, "window_changed_pixels")?,
			menu_rect: parse_opt_u32_4_field(v, "menu_rect")?,
			menu_changed_pixels: parse_u32_field(v, "menu_changed_pixels")?,
			hover_rect: parse_opt_u32_4_field(v, "hover_rect")?,
			hover_changed_pixels: parse_u32_field(v, "hover_changed_pixels")?,
			draw_call_count: parse_u32_field(v, "draw_call_count")? as usize,
			capture_ms: parse_u64_field(v, "capture_ms")?,
			manifest_path: parse_str_field(v, "manifest_path")?,
		})
	}
}

impl AppSweepReport {
	/// Serializes this aggregate sweep report to readable JSON.
	pub fn to_json(&self) -> String {
		let mut s = String::new();
		s.push_str("{\n");
		s.push_str(&format!("  \"preset\": {},\n", json_quote(&self.preset)));
		s.push_str(&format!("  \"desktop_width\": {},\n", self.desktop_width));
		s.push_str(&format!("  \"desktop_height\": {},\n", self.desktop_height));
		s.push_str(&format!("  \"total_ms\": {},\n", self.total_ms));
		s.push_str("  \"apps\": [\n");
		for (i, app) in self.apps.iter().enumerate() {
			s.push_str("    ");
			s.push_str(&app.to_json());
			if i + 1 < self.apps.len() {
				s.push(',');
			}
			s.push('\n');
		}
		s.push_str("  ]\n");
		s.push_str("}\n");
		s
	}

	/// Parses an aggregate sweep report from JSON produced by `to_json`.
	#[allow(dead_code)]
	pub fn from_json(text: &str) -> Result<Self, String> {
		let root = json::parse(text)?;
		let mut apps = Vec::new();
		for item in root.get("apps").map(Value::arr).unwrap_or(&[]) {
			apps.push(AppCaptureSummary::from_json(item)?);
		}
		Ok(AppSweepReport {
			preset: parse_str_field(&root, "preset")?,
			desktop_width: parse_u32_field(&root, "desktop_width")?,
			desktop_height: parse_u32_field(&root, "desktop_height")?,
			total_ms: parse_u64_field(&root, "total_ms")?,
			apps,
		})
	}
}

fn press_win_r(e: &mut dyn Engine) {
	e.key(0xE0);
	e.key(0x5B); // Left Win make (back-to-back extended scancode)
	step_ms(e, 150);
	e.key(0x13); // R make
	step_ms(e, 120);
	e.key(0x93); // R break
	step_ms(e, 120);
	e.key(0xE0);
	e.key(0xDB); // Left Win break
}

fn press_ctrl_esc_local(e: &mut dyn Engine) {
	e.key(0x1D); // Left Ctrl make
	step_ms(e, 45);
	e.key(0x01); // Esc make
	step_ms(e, 70);
	e.key(0x81); // Esc break
	step_ms(e, 45);
	e.key(0x9D); // Left Ctrl break
}

/// Polls the guest framebuffer until a region of at least `min_changed` pixels differs from
/// `baseline` (masking `mask_rect`) and two consecutive polls differ by at most `caret_tol`
/// pixels (tolerating blinking text carets in Notepad/CMD).
fn wait_for_window_paint(
	e: &mut dyn Engine,
	baseline: &[u32],
	w: u32,
	h: u32,
	mask_rect: [u32; 4],
	out: &mut Vec<u32>,
	min_ms: u64,
	max_ms: u64,
	min_changed: u32,
	caret_tol: u32,
) -> Option<([u32; 4], u32)> {
	let t0 = Instant::now();
	step_ms(e, min_ms);
	render_opaque(e, out);
	let mut last = out.clone();
	let mut best: Option<([u32; 4], u32)> = extract_dominant_window_rect(baseline, out, w, h, mask_rect);

	while (t0.elapsed().as_millis() as u64) < max_ms {
		step_ms(e, 350);
		render_opaque(e, out);
		let frame_delta = count_diff_pixels(&last, out);
		best = extract_dominant_window_rect(baseline, out, w, h, mask_rect);
		let big_enough = best.map(|(_, c)| c >= min_changed).unwrap_or(false);
		if big_enough && frame_delta <= caret_tol {
			return best;
		}
		last.clone_from(out);
	}
	best.filter(|(_, c)| *c >= min_changed)
}

fn wait_for_desktop_clean(
	e: &mut dyn Engine,
	baseline: &[u32],
	w: u32,
	h: u32,
	mask_rect: [u32; 4],
	out: &mut Vec<u32>,
	max_ms: u64,
) -> bool {
	let t0 = Instant::now();
	while (t0.elapsed().as_millis() as u64) < max_ms {
		step_ms(e, 300);
		render_opaque(e, out);
		let changed = extract_window_dirty_rect(baseline, out, w, h, mask_rect)
			.map(|(_, c)| c)
			.unwrap_or(0);
		if changed < 2500 {
			return true;
		}
	}
	false
}

/// Boots `preset` on `EngineKind::Rust`, captures a clean `desktop_idle` baseline, and runs
/// an automated live UI draw-call and interactive state sweep across every app in `apps`.
pub fn capture_apps_for_preset(
	preset: &str,
	apps: &[&str],
	out_dir: &Path,
) -> Result<AppSweepReport, String> {
	let sweep_t0 = Instant::now();
	let apps_root = out_dir.join("apps");
	std::fs::create_dir_all(&apps_root).map_err(|e| format!("{}: {e}", apps_root.display()))?;

	let o = crate::parse_run(&[preset.to_string()])?;
	let (vds, _origin, ram) = crate::snapcache::load_with_ram(&o.snapshot)?;
	let mut e = crate::open_engine_with_ram(crate::EngineKind::Rust, &o, &vds, ram)?;

	let mut fb_tmp = Vec::new();
	let (w0, h0) = render_opaque(e.as_mut(), &mut fb_tmp);
	if w0 == 0 || h0 == 0 {
		return Err(format!("{preset}: initial framebuffer is {w0}x{h0}"));
	}

	let (taskbar_rect0, _start_btn_rect0, tray_rect0) = edition_shell_rects(preset, w0, h0);

	// Pre-baseline warm-settle (dismiss transient balloons / startup windows), then capture
	// cursor-free `desktop_idle` baseline by parking the pointer in two corners.
	let mut mouse_pos = (0i32, 0i32);
	e.mouse_abs(0, 0, 0);
	step_ms(e.as_mut(), 150);
	pre_baseline_warm_settle(preset, e.as_mut(), &mut mouse_pos, w0, h0, taskbar_rect0, tray_rect0);
	press_escape(e.as_mut());

	let park_alt_x = (w0 as i32 - 1).max(0);
	let park_alt_y = (h0 as i32 / 2).max(0);
	move_mouse_smooth(e.as_mut(), &mut mouse_pos, park_alt_x, park_alt_y, 0);
	step_ms(e.as_mut(), 250);
	let mut fb_clean_corner = Vec::new();
	render_opaque(e.as_mut(), &mut fb_clean_corner);

	let park_x = (w0 as i32 - 1).max(0);
	let park_y = 0i32;
	move_mouse_smooth(e.as_mut(), &mut mouse_pos, park_x, park_y, 0);
	step_ms(e.as_mut(), 300);
	let mut fb_base = Vec::new();
	let (w, h) = render_opaque(e.as_mut(), &mut fb_base);
	if fb_clean_corner.len() == fb_base.len() {
		let corner = [w.saturating_sub(32), 0, 32.min(w), 32.min(h)];
		copy_rect_between(&mut fb_base, &fb_clean_corner, w, h, corner);
	}

	let (taskbar_rect, start_btn_rect, _tray_rect) = edition_shell_rects(preset, w, h);
	// Mask out taskbar (and top-right 32x32 cursor park corner is handled per-diff via desktop_idle).
	write_rgba_png(&apps_root.join("desktop_idle.png"), w, h, &fb_base)?;

	let mut summaries = Vec::with_capacity(apps.len());
	let mut fb_cur = Vec::new();
	let mut fb_win = Vec::new();
	let mut fb_hover = Vec::new();
	let mut fb_menu = Vec::new();

	for &raw_app in apps {
		let spec = app_launch_spec_for_preset(preset, raw_app);
		let app_t0 = Instant::now();
		let app_dir = apps_root.join(&spec.id);
		std::fs::create_dir_all(&app_dir).map_err(|err| format!("{}: {err}", app_dir.display()))?;

		// Click an empty desktop spot to ensure explorer.exe has focus before Win+R, then
		// park pointer at top-right so the cursor does not obscure the Run dialog or app.
		let empty_x = (w / 2) as i32;
		let empty_y = (h / 2) as i32;
		move_mouse_smooth(e.as_mut(), &mut mouse_pos, empty_x, empty_y, 0);
		e.mouse_abs(empty_x, empty_y, 1);
		step_ms(e.as_mut(), 70);
		e.mouse_abs(empty_x, empty_y, 0);
		step_ms(e.as_mut(), 200);
		move_mouse_smooth(e.as_mut(), &mut mouse_pos, park_x, park_y, 0);
		step_ms(e.as_mut(), 150);
		render_opaque(e.as_mut(), &mut fb_cur);

		// 1. Open Run dialog via Win+R and verify a genuine Run dialog (> 4000 changed px,
		//    >= 120x80) appeared, falling back to Start Menu Search via Ctrl+Esc if needed.
		let slow_shell = matches!(preset, "tiny7" | "tiny81" | "tiny10" | "tiny11");
		let run_min_ms = if slow_shell { 1100 } else { 550 };
		let run_max_ms = if slow_shell { 6500 } else { 2800 };
		let before_run = fb_cur.clone();
		let mut used_start_search = false;
		press_win_r(e.as_mut());
		let run_dialog = wait_for_window_paint(
			e.as_mut(),
			&before_run,
			w,
			h,
			taskbar_rect,
			&mut fb_cur,
			run_min_ms,
			run_max_ms,
			4001,
			256,
		);
		let start_menu_opened = run_dialog
			.map(|(r, c)| is_valid_run_dialog(r, c) && is_start_menu_rect(r, taskbar_rect))
			.unwrap_or(false);
		let run_opened = run_dialog
			.map(|(r, c)| is_valid_run_dialog(r, c) && !is_start_menu_rect(r, taskbar_rect))
			.unwrap_or(false);
		if !run_opened {
			if !start_menu_opened {
				// Fallback: click the Start button directly (reliable on Win7 where Win+R
				// or Ctrl+Esc can lag), falling back to Ctrl+Esc if click did not open Start.
				let mut start_shown = false;
				if start_btn_rect[2] > 0 && start_btn_rect[3] > 0 {
					let sx = (start_btn_rect[0] + (start_btn_rect[2] / 2).min(24)) as i32;
					let sy = h.saturating_sub(14) as i32;
					move_mouse_smooth(e.as_mut(), &mut mouse_pos, sx, sy, 0);
					e.mouse_abs(sx, sy, 1);
					step_ms(e.as_mut(), 90);
					e.mouse_abs(sx, sy, 0);
					let st = wait_for_window_paint(
						e.as_mut(),
						&before_run,
						w,
						h,
						taskbar_rect,
						&mut fb_cur,
						if slow_shell { 1100 } else { 700 },
						if slow_shell { 5200 } else { 3200 },
						8000,
						256,
					);
					start_shown = st.is_some();
				}
				if !start_shown {
					press_ctrl_esc_local(e.as_mut());
					let _ = wait_for_window_paint(
						e.as_mut(),
						&before_run,
						w,
						h,
						taskbar_rect,
						&mut fb_cur,
						if slow_shell { 1100 } else { 650 },
						if slow_shell { 5200 } else { 2800 },
						8000,
						256,
					);
				}
			}
			if preset.starts_with("tiny7")
				|| preset.starts_with("tiny81")
				|| preset.starts_with("tiny10")
				|| preset.starts_with("tiny11")
			{
				used_start_search = true;
			} else {
				type_text_paced(e.as_mut(), "r");
				step_ms(e.as_mut(), 800);
				render_opaque(e.as_mut(), &mut fb_cur);
			}
		}
		let fb_launcher = fb_cur.clone();

		// 2. Type `<app>.exe` + Enter and wait for the real app window to paint and stabilize.
		if used_start_search {
			type_text_paced(e.as_mut(), &spec.command);
			step_ms(e.as_mut(), 1500);
			type_text_paced(e.as_mut(), "\r");
		} else {
			let launch_line = format!("{}\r", spec.command);
			type_text_paced(e.as_mut(), &launch_line);
		}
		let raw_win_info = wait_for_window_paint(
			e.as_mut(),
			&before_run,
			w,
			h,
			taskbar_rect,
			&mut fb_win,
			spec.launch_wait_ms,
			spec.max_wait_ms,
			2500,
			256,
		);
		let diff_vs_launcher = diff_pixel_count_masked(&fb_launcher, &fb_win, w, h, taskbar_rect);
		let win_info = raw_win_info.filter(|(r, c)| {
			is_valid_window_capture(*r, *c)
				&& !is_start_menu_rect(*r, taskbar_rect)
				&& diff_vs_launcher >= 2500
		});
		if win_info.is_none() {
			println!(
				"[capture-ui/apps] {preset}/{}: diag run_opened={run_opened} start_opened={start_menu_opened} raw_win={raw_win_info:?} diff_vs_launcher={diff_vs_launcher}",
				spec.id
			);
		}

		let mut draw_calls = Vec::new();
		let mut states = BTreeMap::new();
		let mut window_rect: Option<[u32; 4]> = None;
		let mut window_changed_pixels = 0u32;
		let mut hover_rect: Option<[u32; 4]> = None;
		let mut hover_changed_pixels = 0u32;
		let mut menu_rect: Option<[u32; 4]> = None;
		let mut menu_changed_pixels = 0u32;

		if let Some((wrect, wchanged)) = win_info {
			window_rect = Some(wrect);
			window_changed_pixels = wchanged;

			// Save crisp opaque tight crop of the newly opened window.
			let win_px = crop_rgba(&fb_win, w, h, wrect);
			write_rgba_png(&app_dir.join("window_normal.png"), wrect[2], wrect[3], &win_px)?;
			draw_calls.push(CapturedDrawCall::BlitSprite {
				sprite_id: "window_normal".into(),
				dst_x: wrect[0],
				dst_y: wrect[1],
				w: wrect[2],
				h: wrect[3],
				alpha: 255,
			});
			states.insert(
				"window_normal".into(),
				CapturedStatePatch {
					name: "window_normal".into(),
					trigger_rect: wrect,
					patch_rect: wrect,
					sprite_file: "window_normal.png".into(),
					changed_pixels: wchanged,
					cursor_pos: [park_x, park_y],
					mouse_buttons: 0,
					dwell_ms: spec.launch_wait_ms as u32,
				},
			);
			println!(
				"[capture-ui/apps] {preset}/{}: window_normal rect=({}, {}, {}x{}) changed={} px",
				spec.id, wrect[0], wrect[1], wrect[2], wrect[3], wchanged
			);

			// 3. Hover sweep across titlebar caption buttons (landing on Close button).
			let close_x = (wrect[0] + wrect[2].saturating_sub(14)).min(w.saturating_sub(1)) as i32;
			let close_y = (wrect[1] + 12).min(h.saturating_sub(1)) as i32;
			let sweep_start_x = (wrect[0] + wrect[2].saturating_sub(68)).min(w.saturating_sub(1)) as i32;
			move_mouse_smooth(e.as_mut(), &mut mouse_pos, sweep_start_x, close_y, 0);
			step_ms(e.as_mut(), 180);
			move_mouse_smooth(e.as_mut(), &mut mouse_pos, close_x, close_y, 0);
			step_ms(e.as_mut(), 350);
			render_opaque(e.as_mut(), &mut fb_hover);

			let hover_trigger = [
				wrect[0] + wrect[2].saturating_sub(72),
				wrect[1],
				72.min(wrect[2]),
				28.min(wrect[3]),
			];
			if let Some((hrect, hchanged)) = extract_window_dirty_rect(&fb_win, &fb_hover, w, h, taskbar_rect) {
				hover_rect = Some(hrect);
				hover_changed_pixels = hchanged;
				let hover_px = crop_rgba(&fb_hover, w, h, hrect);
				write_rgba_png(&app_dir.join("window_hover.png"), hrect[2], hrect[3], &hover_px)?;
				draw_calls.push(CapturedDrawCall::StatePatch {
					state_name: "window_hover".into(),
					trigger_rect: hover_trigger,
					patch_rect: hrect,
					sprite_file: "window_hover.png".into(),
				});
				states.insert(
					"window_hover".into(),
					CapturedStatePatch {
						name: "window_hover".into(),
						trigger_rect: hover_trigger,
						patch_rect: hrect,
						sprite_file: "window_hover.png".into(),
						changed_pixels: hchanged,
						cursor_pos: [close_x, close_y],
						mouse_buttons: 0,
						dwell_ms: 350,
					},
				);
				println!(
					"[capture-ui/apps] {preset}/{}: window_hover rect=({}, {}, {}x{}) changed={} px",
					spec.id, hrect[0], hrect[1], hrect[2], hrect[3], hchanged
				);
			}

			// Park cursor away before opening the app menu so the cursor does not obscure menu items.
			move_mouse_smooth(e.as_mut(), &mut mouse_pos, park_x, park_y, 0);
			step_ms(e.as_mut(), 180);
			// Refresh `fb_win` right before opening menu so hover highlight / cursor fade has settled.
			render_opaque(e.as_mut(), &mut fb_win);

			// 4. Open first dropdown menu via Alt+<key>, with fallback click on top-left menu bar.
			press_alt_key(e.as_mut(), spec.menu_alt_key);
			let mut menu_info = wait_for_window_paint(
				e.as_mut(),
				&fb_win,
				w,
				h,
				taskbar_rect,
				&mut fb_menu,
				450,
				1800,
				500,
				128,
			);
			if menu_info.map(|(_, c)| c < 500).unwrap_or(true) {
				let mx = (wrect[0] + 20).min(w.saturating_sub(1)) as i32;
				let my = (wrect[1] + 38).min(h.saturating_sub(1)) as i32;
				move_mouse_smooth(e.as_mut(), &mut mouse_pos, mx, my, 0);
				e.mouse_abs(mx, my, 1);
				step_ms(e.as_mut(), 80);
				e.mouse_abs(mx, my, 0);
				menu_info = wait_for_window_paint(
					e.as_mut(),
					&fb_win,
					w,
					h,
					taskbar_rect,
					&mut fb_menu,
					450,
					1600,
					500,
					128,
				);
			}

			let menu_trigger = [
				wrect[0],
				wrect[1] + 24.min(wrect[3]),
				72.min(wrect[2]),
				24.min(wrect[3]),
			];
			if let Some((mrect, mchanged)) = menu_info {
				if mchanged >= 100 {
					menu_rect = Some(mrect);
					menu_changed_pixels = mchanged;
					let menu_px = crop_rgba(&fb_menu, w, h, mrect);
					write_rgba_png(&app_dir.join("menu_open.png"), mrect[2], mrect[3], &menu_px)?;
					draw_calls.push(CapturedDrawCall::StatePatch {
						state_name: "menu_open".into(),
						trigger_rect: menu_trigger,
						patch_rect: mrect,
						sprite_file: "menu_open.png".into(),
					});
					states.insert(
						"menu_open".into(),
						CapturedStatePatch {
							name: "menu_open".into(),
							trigger_rect: menu_trigger,
							patch_rect: mrect,
							sprite_file: "menu_open.png".into(),
							changed_pixels: mchanged,
							cursor_pos: [menu_trigger[0] as i32 + 12, menu_trigger[1] as i32 + 10],
							mouse_buttons: 0,
							dwell_ms: 450,
						},
					);
					println!(
						"[capture-ui/apps] {preset}/{}: menu_open ({}) rect=({}, {}, {}x{}) changed={} px",
						spec.id, spec.menu_label, mrect[0], mrect[1], mrect[2], mrect[3], mchanged
					);
				}
			}

			// Dismiss open menu cleanly before closing the app window.
			press_escape(e.as_mut());
			press_escape(e.as_mut());

			// 5. Close app via Alt+F4 and wait for desktop to return near `desktop_idle`.
			press_alt_f4(e.as_mut());
			let mut closed = wait_for_desktop_clean(e.as_mut(), &fb_base, w, h, taskbar_rect, &mut fb_cur, 3500);
			if !closed {
				press_escape(e.as_mut());
				press_alt_f4(e.as_mut());
				closed = wait_for_desktop_clean(e.as_mut(), &fb_base, w, h, taskbar_rect, &mut fb_cur, 2500);
			}
			if !closed {
				// Last-resort close: click the captured window's top-right Close (X) button.
				let cx = (wrect[0] + wrect[2].saturating_sub(14)).min(w.saturating_sub(1)) as i32;
				let cy = (wrect[1] + 12).min(h.saturating_sub(1)) as i32;
				move_mouse_smooth(e.as_mut(), &mut mouse_pos, cx, cy, 0);
				e.mouse_abs(cx, cy, 1);
				step_ms(e.as_mut(), 80);
				e.mouse_abs(cx, cy, 0);
				move_mouse_smooth(e.as_mut(), &mut mouse_pos, park_x, park_y, 0);
				let _ = wait_for_desktop_clean(e.as_mut(), &fb_base, w, h, taskbar_rect, &mut fb_cur, 2500);
			}
		} else {
			println!("[capture-ui/apps] {preset}/{}: no valid window diff detected after launching {}", spec.id, spec.command);
			// Dismiss any open Run dialog or Start menu without sending Alt+F4 to an empty desktop.
			press_escape(e.as_mut());
			press_escape(e.as_mut());
			let _ = wait_for_desktop_clean(e.as_mut(), &fb_base, w, h, taskbar_rect, &mut fb_cur, 1500);
		}

		let capture_ms = app_t0.elapsed().as_millis() as u64;
		let manifest = AppCaptureManifest {
			preset: preset.to_string(),
			app: spec.id.clone(),
			command: spec.command.clone(),
			desktop_width: w,
			desktop_height: h,
			window_rect,
			window_changed_pixels,
			menu_rect,
			menu_changed_pixels,
			hover_rect,
			hover_changed_pixels,
			capture_ms,
			draw_calls,
			states,
		};
		let manifest_path = app_dir.join("manifest.json");
		std::fs::write(&manifest_path, manifest.to_json())
			.map_err(|err| format!("{}: {err}", manifest_path.display()))?;

		summaries.push(AppCaptureSummary {
			app: spec.id.clone(),
			command: spec.command.clone(),
			captured: window_rect.is_some(),
			window_rect,
			window_changed_pixels,
			menu_rect,
			menu_changed_pixels,
			hover_rect,
			hover_changed_pixels,
			draw_call_count: manifest.draw_calls.len(),
			capture_ms,
			manifest_path: format!("{}/manifest.json", spec.id),
		});
	}

	let report = AppSweepReport {
		preset: preset.to_string(),
		desktop_width: w,
		desktop_height: h,
		total_ms: sweep_t0.elapsed().as_millis() as u64,
		apps: summaries,
	};

	let report_path = apps_root.join("sweep-report.json");
	std::fs::write(&report_path, report.to_json())
		.map_err(|err| format!("{}: {err}", report_path.display()))?;

	let ok_count = report.apps.iter().filter(|a| a.captured).count();
	println!(
		"[capture-ui/apps] swept {} ({}x{}): {}/{} apps captured -> {} in {:.2} s",
		preset,
		w,
		h,
		ok_count,
		report.apps.len(),
		report_path.display(),
		sweep_t0.elapsed().as_secs_f64()
	);

	Ok(report)
}

#[cfg(test)]
mod tests {
	use super::*;

	fn rgba(r: u8, g: u8, b: u8, a: u8) -> u32 {
		u32::from_le_bytes([r, g, b, a])
	}

	#[test]
	fn app_launch_specs_and_list_parsing() {
		let control = app_launch_spec("control");
		assert_eq!(control.id, "control");
		assert_eq!(control.command, "control.exe");
		assert_eq!(control.menu_alt_key, 0x21);

		let paint = app_launch_spec("PAINT.exe");
		assert_eq!(paint.id, "mspaint");
		assert_eq!(paint.command, "mspaint.exe");

		let calc = app_launch_spec("calc");
		assert_eq!(calc.id, "calc");
		assert_eq!(calc.command, "calc.exe");
		assert_eq!(calc.menu_alt_key, 0x2F);

		let cmd = app_launch_spec("cmd");
		assert_eq!(cmd.id, "cmd");
		assert_eq!(cmd.menu_alt_key, 0x39);

		let cmd98 = app_launch_spec_for_preset("win98", "cmd");
		assert_eq!(cmd98.command, "command.com");
		let cmd2k = app_launch_spec_for_preset("win2k", "cmd");
		assert_eq!(cmd2k.command, "cmd.exe");
		let notepad10 = app_launch_spec_for_preset("tiny10", "notepad");
		assert!(notepad10.max_wait_ms > app_launch_spec("notepad").max_wait_ms);

		assert_eq!(parse_app_list("all").len(), DEFAULT_APPS.len());
		assert_eq!(parse_app_list(""), DEFAULT_APPS.iter().map(|s| (*s).to_string()).collect::<Vec<_>>());
		assert_eq!(
			parse_app_list("control, paint, notepad, control"),
			vec!["control".to_string(), "mspaint".to_string(), "notepad".to_string()]
		);
	}

	#[test]
	fn extract_window_dirty_rect_masks_taskbar_button() {
		let w = 32u32;
		let h = 24u32;
		let taskbar = [0, 20, 32, 4];
		let base = vec![rgba(20, 40, 80, 255); (w * h) as usize];
		let mut cur = base.clone();

		// Draw an app window at [4, 3, 12, 10].
		for y in 3..13 {
			for x in 4..16 {
				cur[(y * w + x) as usize] = rgba(240, 240, 240, 255);
			}
		}
		// Also change taskbar pixels at bottom to simulate a taskbar button appearing.
		for y in 20..24 {
			for x in 6..18 {
				cur[(y * w + x) as usize] = rgba(80, 140, 220, 255);
			}
		}

		let (rect, changed) = extract_window_dirty_rect(&base, &cur, w, h, taskbar).unwrap();
		assert_eq!(rect, [4, 3, 12, 10]);
		assert_eq!(changed, 120);

		// Add a disconnected 2x2 desktop icon focus noise at top-right (28, 1); dominant
		// connected-component extraction must still return exact window bounds [4, 3, 12, 10].
		cur[(1 * w + 28) as usize] = rgba(255, 255, 0, 255);
		cur[(1 * w + 29) as usize] = rgba(255, 255, 0, 255);
		let (dom_rect, dom_changed) = extract_dominant_window_rect(&base, &cur, w, h, taskbar).unwrap();
		assert_eq!(dom_rect, [4, 3, 12, 10]);
		assert_eq!(dom_changed, 120);
	}

	#[test]
	fn app_sweep_report_and_manifest_json_round_trip() {
		let mut states = BTreeMap::new();
		states.insert(
			"window_normal".into(),
			CapturedStatePatch {
				name: "window_normal".into(),
				trigger_rect: [80, 40, 640, 480],
				patch_rect: [80, 40, 640, 480],
				sprite_file: "window_normal.png".into(),
				changed_pixels: 307_200,
				cursor_pos: [799, 0],
				mouse_buttons: 0,
				dwell_ms: 1800,
			},
		);
		let manifest = AppCaptureManifest {
			preset: "winxp".into(),
			app: "mspaint".into(),
			command: "mspaint.exe".into(),
			desktop_width: 800,
			desktop_height: 600,
			window_rect: Some([80, 40, 640, 480]),
			window_changed_pixels: 307_200,
			menu_rect: Some([84, 82, 140, 210]),
			menu_changed_pixels: 28_900,
			hover_rect: Some([695, 44, 24, 22]),
			hover_changed_pixels: 412,
			capture_ms: 4120,
			draw_calls: vec![
				CapturedDrawCall::BlitSprite {
					sprite_id: "window_normal".into(),
					dst_x: 80,
					dst_y: 40,
					w: 640,
					h: 480,
					alpha: 255,
				},
				CapturedDrawCall::StatePatch {
					state_name: "menu_open".into(),
					trigger_rect: [80, 64, 72, 24],
					patch_rect: [84, 82, 140, 210],
					sprite_file: "menu_open.png".into(),
				},
			],
			states,
		};
		let m_json = manifest.to_json();
		let m_parsed = AppCaptureManifest::from_json(&m_json).unwrap();
		assert_eq!(m_parsed, manifest);

		let report = AppSweepReport {
			preset: "winxp".into(),
			desktop_width: 800,
			desktop_height: 600,
			total_ms: 14_500,
			apps: vec![
				AppCaptureSummary {
					app: "control".into(),
					command: "control.exe".into(),
					captured: true,
					window_rect: Some([48, 32, 704, 512]),
					window_changed_pixels: 350_000,
					menu_rect: Some([52, 72, 128, 164]),
					menu_changed_pixels: 20_100,
					hover_rect: Some([720, 36, 26, 22]),
					hover_changed_pixels: 390,
					draw_call_count: 3,
					capture_ms: 5200,
					manifest_path: "control/manifest.json".into(),
				},
				AppCaptureSummary {
					app: "notepad".into(),
					command: "notepad.exe".into(),
					captured: false,
					window_rect: None,
					window_changed_pixels: 0,
					menu_rect: None,
					menu_changed_pixels: 0,
					hover_rect: None,
					hover_changed_pixels: 0,
					draw_call_count: 0,
					capture_ms: 3100,
					manifest_path: "notepad/manifest.json".into(),
				},
			],
		};
		let r_json = report.to_json();
		let r_parsed = AppSweepReport::from_json(&r_json).unwrap();
		assert_eq!(r_parsed, report);
	}

	#[test]
	fn window_and_run_dialog_validation_rejects_cursor_noise() {
		// Tiny cursor-only diffs must be rejected.
		assert!(!is_valid_window_capture([799, 0, 1, 8], 8));
		assert!(!is_valid_window_capture([200, 100, 20, 20], 400));
		assert!(!is_valid_window_capture([100, 100, 119, 100], 5000));
		assert!(!is_valid_window_capture([100, 100, 200, 79], 5000));
		assert!(!is_valid_window_capture([100, 100, 200, 120], 2499));
		// Genuine app windows pass.
		assert!(is_valid_window_capture([100, 100, 120, 80], 2500));
		assert!(is_valid_window_capture([40, 30, 500, 360], 140_000));

		// Run dialog requires > 4000 changed px and >= 120x80 bounds.
		assert!(!is_valid_run_dialog([799, 0, 1, 8], 8));
		assert!(!is_valid_run_dialog([10, 400, 340, 170], 4000));
		assert!(is_valid_run_dialog([10, 400, 340, 170], 4001));
		assert!(is_valid_run_dialog([10, 400, 340, 170], 32_000));

		// Start menu vs Run dialog detection.
		let tb7 = [0, 560, 800, 40];
		assert!(is_start_menu_rect([0, 167, 412, 393], tb7));
		assert!(!is_start_menu_rect([10, 380, 340, 170], tb7));
	}
}
