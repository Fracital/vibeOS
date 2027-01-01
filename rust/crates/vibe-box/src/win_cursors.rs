//! Authentic per-version Windows mouse cursors for GTK4 (`vibebox run --window` and `vibebox` GUI).
//!
//! Loads extracted Windows cursor PNGs and hotspot metadata from
//! `public/vibedos-boot/cursors-<era>/cursors.json`, crops frame 0 of horizontal animated cursor
//! strips (for example 576x32 `aero_busy.png` -> 32x32), and builds cached `gdk::Cursor` instances
//! that never shrink below native logical size.

use std::cell::RefCell;
use std::collections::HashMap;
use std::fs::File;
use std::io::BufReader;
use std::path::{Path, PathBuf};

use gtk4 as gtk;
use gtk::prelude::WidgetExt;
use gtk::{gdk, glib};

use crate::ui::serde_json_lite::{self, Value};

/// Maps a preset ID, OS family, or VM title to its Windows cursor era directory suffix
/// (`cursors-<era>`), or `None` for non-Windows guests.
pub fn cursor_era_for_preset(id: &str) -> Option<&'static str> {
	let s = id.trim().to_ascii_lowercase();
	if s.is_empty() {
		return None;
	}
	for non_win in [
		"msdos", "freedos", "drdos", "freegem", "psychdos", "cpm", "reactos", "elks",
		"openbsd", "linux", "ubuntu", "debian", "alpine", "kolibri", "haiku", "serenity",
		"redox", "bsd", "minix", "plan9",
	] {
		if s.contains(non_win) {
			return None;
		}
	}
	// Check early Windows 1.x/2.x/3.x before win10 so "win101" does not match "win10".
	if s.contains("win101")
		|| s.contains("windows 1.")
		|| s.contains("win203")
		|| s.contains("windows 2.")
		|| s.contains("win30")
		|| s.contains("win31")
		|| s.contains("windows 3")
	{
		return Some("win31");
	}
	if s.contains("wince")
		|| s.contains("windows ce")
		|| s.contains("win95")
		|| s.contains("windows 95")
		|| s.contains("win98")
		|| s.contains("windows 98")
		|| s.contains("winme")
		|| s.contains("windows me")
	{
		return Some("win9x");
	}
	if s.contains("winnt") || s.contains("windows nt") {
		return Some("nt4");
	}
	if s.contains("win2k") || s.contains("windows 2000") {
		return Some("win2k");
	}
	if s.contains("winxp") || s.contains("windows xp") || s.contains("sandboxp") {
		return Some("xp");
	}
	if s.contains("winvista")
		|| s.contains("vista")
		|| s.contains("tiny7")
		|| s.contains("win7")
		|| s.contains("windows 7")
	{
		return Some("win7");
	}
	if s.contains("tiny81")
		|| s.contains("win81")
		|| s.contains("windows 8.1")
		|| s.contains("win8")
		|| s.contains("windows 8")
	{
		return Some("win81");
	}
	if s.contains("tiny11") || s.contains("win11") || s.contains("windows 11") {
		return Some("win11");
	}
	if s.contains("tiny10") || s.contains("win10") || s.contains("windows 10") {
		return Some("win10");
	}
	None
}

/// Maps a CSS or engine cursor name to the canonical Windows cursor key in `cursors.json`.
pub fn css_to_win_cursor_name(css: &str) -> &'static str {
	match css.trim().to_ascii_lowercase().as_str() {
		"" | "default" | "auto" | "none" | "arrow" => "arrow",
		"text" | "ibeam" => "ibeam",
		"pointer" | "hand" => "hand",
		"wait" => "wait",
		"progress" | "appstarting" => "appstarting",
		"ew-resize" | "col-resize" | "e-resize" | "w-resize" | "sizewe" => "sizewe",
		"ns-resize" | "row-resize" | "n-resize" | "s-resize" | "sizens" => "sizens",
		"nwse-resize" | "nw-resize" | "se-resize" | "sizenwse" => "sizenwse",
		"nesw-resize" | "ne-resize" | "sw-resize" | "sizenesw" => "sizenesw",
		"move" | "all-scroll" | "sizeall" => "sizeall",
		"crosshair" | "cross" => "cross",
		"not-allowed" | "no-drop" | "no" => "no",
		"help" => "help",
		"uparrow" => "uparrow",
		"nwpen" => "nwpen",
		"person" => "person",
		"pin" => "pin",
		"icon" => "icon",
		"autorun" => "autorun",
		_ => "arrow",
	}
}

/// Windows Mouse Properties -> Pointers scheme and size selection.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum CursorScheme {
	#[default]
	Normal,
	Large,
	ExtraLarge,
	Inverted,
	InvertedLarge,
	InvertedExtraLarge,
	Black,
	BlackLarge,
	BlackExtraLarge,
	StandardLarge,
	StandardExtraLarge,
}

impl CursorScheme {
	#[allow(dead_code)]
	pub const ALL: [CursorScheme; 11] = [
		CursorScheme::Normal,
		CursorScheme::Large,
		CursorScheme::ExtraLarge,
		CursorScheme::Inverted,
		CursorScheme::InvertedLarge,
		CursorScheme::InvertedExtraLarge,
		CursorScheme::Black,
		CursorScheme::BlackLarge,
		CursorScheme::BlackExtraLarge,
		CursorScheme::StandardLarge,
		CursorScheme::StandardExtraLarge,
	];

	#[allow(dead_code)]
	pub const fn id(self) -> &'static str {
		match self {
			Self::Normal => "normal",
			Self::Large => "large",
			Self::ExtraLarge => "extra_large",
			Self::Inverted => "inverted",
			Self::InvertedLarge => "inverted_large",
			Self::InvertedExtraLarge => "inverted_extra_large",
			Self::Black => "black",
			Self::BlackLarge => "black_large",
			Self::BlackExtraLarge => "black_extra_large",
			Self::StandardLarge => "standard_large",
			Self::StandardExtraLarge => "standard_extra_large",
		}
	}

	#[allow(dead_code)]
	pub const fn label(self) -> &'static str {
		match self {
			Self::Normal => "Windows Aero (system scheme)",
			Self::Large => "Windows Aero (large)",
			Self::ExtraLarge => "Windows Aero (extra large)",
			Self::Inverted => "Windows Inverted",
			Self::InvertedLarge => "Windows Inverted (large)",
			Self::InvertedExtraLarge => "Windows Inverted (extra large)",
			Self::Black => "Windows Black",
			Self::BlackLarge => "Windows Black (large)",
			Self::BlackExtraLarge => "Windows Black (extra large)",
			Self::StandardLarge => "Windows Standard (large)",
			Self::StandardExtraLarge => "Windows Standard (extra large)",
		}
	}

	pub fn parse(raw: &str) -> Self {
		match raw.trim().to_ascii_lowercase().as_str() {
			"large" | "l" | "aero_large" | "windows aero (large)" => Self::Large,
			"extra_large" | "extra-large" | "xl" | "aero_xl" | "windows aero (extra large)" => {
				Self::ExtraLarge
			}
			"inverted" | "i" | "windows inverted" => Self::Inverted,
			"inverted_large" | "inverted-large" | "im" | "windows inverted (large)" => {
				Self::InvertedLarge
			}
			"inverted_extra_large" | "inverted-extra-large" | "il"
			| "windows inverted (extra large)" => Self::InvertedExtraLarge,
			"black" | "r" | "windows black" => Self::Black,
			"black_large" | "black-large" | "rm" | "windows black (large)" => Self::BlackLarge,
			"black_extra_large" | "black-extra-large" | "rl" | "windows black (extra large)" => {
				Self::BlackExtraLarge
			}
			"standard_large" | "standard-large" | "m" | "windows standard (large)" => {
				Self::StandardLarge
			}
			"standard_extra_large" | "standard-extra-large" | "windows standard (extra large)" => {
				Self::StandardExtraLarge
			}
			_ => Self::Normal,
		}
	}
}

/// Returns ordered candidate keys in `files.json` for a canonical cursor name and pointer scheme.
pub fn scheme_file_candidates(win_name: &str, scheme: CursorScheme) -> &'static [&'static str] {
	use CursorScheme::*;
	match (win_name, scheme) {
		("arrow", Normal) => &["aero_arrow.cur"],
		("arrow", Large) => &["aero_arrow_l.cur", "larrow.cur", "arrow_m.cur"],
		("arrow", ExtraLarge) => &["aero_arrow_xl.cur", "arrow_l.cur"],
		("arrow", Inverted) => &["arrow_i.cur"],
		("arrow", InvertedLarge) => &["arrow_im.cur"],
		("arrow", InvertedExtraLarge) => &["arrow_il.cur"],
		("arrow", Black) => &["arrow_r.cur"],
		("arrow", BlackLarge) => &["arrow_rm.cur"],
		("arrow", BlackExtraLarge) => &["arrow_rl.cur"],
		("arrow", StandardLarge) => &["larrow.cur", "arrow_m.cur"],
		("arrow", StandardExtraLarge) => &["arrow_l.cur"],

		("ibeam", Large) => &["libeam.cur", "beam_m.cur"],
		("ibeam", ExtraLarge) => &["beam_l.cur", "libeam.cur"],
		("ibeam", Inverted) => &["beam_i.cur"],
		("ibeam", InvertedLarge) => &["beam_im.cur"],
		("ibeam", InvertedExtraLarge) => &["beam_il.cur"],
		("ibeam", Black) => &["beam_r.cur"],
		("ibeam", BlackLarge) => &["beam_rm.cur"],
		("ibeam", BlackExtraLarge) => &["beam_rl.cur"],
		("ibeam", StandardLarge) => &["libeam.cur", "beam_m.cur"],
		("ibeam", StandardExtraLarge) => &["beam_l.cur"],

		("wait", Normal) => &["aero_busy.ani"],
		("wait", Large) => &["aero_busy_l.ani", "lwait.cur", "busy_m.cur"],
		("wait", ExtraLarge) => &["aero_busy_xl.ani", "busy_l.cur"],
		("wait", Inverted) => &["busy_i.cur"],
		("wait", InvertedLarge) => &["busy_im.cur"],
		("wait", InvertedExtraLarge) => &["busy_il.cur"],
		("wait", Black) => &["busy_r.cur"],
		("wait", BlackLarge) => &["busy_rm.cur"],
		("wait", BlackExtraLarge) => &["busy_rl.cur"],
		("wait", StandardLarge) => &["lwait.cur", "busy_m.cur"],
		("wait", StandardExtraLarge) => &["busy_l.cur"],

		("appstarting", Normal) => &["aero_working.ani"],
		("appstarting", Large) => &["aero_working_l.ani", "lappstrt.cur", "wait_m.cur"],
		("appstarting", ExtraLarge) => &["aero_working_xl.ani", "wait_l.cur"],
		("appstarting", Inverted) => &["wait_i.cur"],
		("appstarting", InvertedLarge) => &["wait_im.cur"],
		("appstarting", InvertedExtraLarge) => &["wait_il.cur"],
		("appstarting", Black) => &["wait_r.cur"],
		("appstarting", BlackLarge) => &["wait_rm.cur"],
		("appstarting", BlackExtraLarge) => &["wait_rl.cur"],
		("appstarting", StandardLarge) => &["lappstrt.cur", "wait_m.cur"],
		("appstarting", StandardExtraLarge) => &["wait_l.cur"],

		("cross", Large) => &["lcross.cur", "cross_m.cur"],
		("cross", ExtraLarge) => &["cross_l.cur", "lcross.cur"],
		("cross", Inverted) => &["cross_i.cur"],
		("cross", InvertedLarge) => &["cross_im.cur"],
		("cross", InvertedExtraLarge) => &["cross_il.cur"],
		("cross", Black) => &["cross_r.cur"],
		("cross", BlackLarge) => &["cross_rm.cur"],
		("cross", BlackExtraLarge) => &["cross_rl.cur"],
		("cross", StandardLarge) => &["lcross.cur", "cross_m.cur"],
		("cross", StandardExtraLarge) => &["cross_l.cur"],

		("uparrow", Normal) => &["aero_up.cur"],
		("uparrow", Large) => &["aero_up_l.cur", "up_m.cur"],
		("uparrow", ExtraLarge) => &["aero_up_xl.cur", "up_l.cur"],
		("uparrow", Inverted) => &["up_i.cur"],
		("uparrow", InvertedLarge) => &["up_im.cur"],
		("uparrow", InvertedExtraLarge) => &["up_il.cur"],
		("uparrow", Black) => &["up_r.cur"],
		("uparrow", BlackLarge) => &["up_rm.cur"],
		("uparrow", BlackExtraLarge) => &["up_rl.cur"],
		("uparrow", StandardLarge) => &["up_m.cur"],
		("uparrow", StandardExtraLarge) => &["up_l.cur"],

		("sizenwse", Normal) => &["aero_nwse.cur"],
		("sizenwse", Large) => &["aero_nwse_l.cur", "lnwse.cur", "size2_m.cur"],
		("sizenwse", ExtraLarge) => &["aero_nwse_xl.cur", "size2_l.cur"],
		("sizenwse", Inverted) => &["size2_i.cur"],
		("sizenwse", InvertedLarge) => &["size2_im.cur"],
		("sizenwse", InvertedExtraLarge) => &["size2_il.cur"],
		("sizenwse", Black) => &["size2_r.cur"],
		("sizenwse", BlackLarge) => &["size2_rm.cur"],
		("sizenwse", BlackExtraLarge) => &["size2_rl.cur"],
		("sizenwse", StandardLarge) => &["lnwse.cur", "size2_m.cur"],
		("sizenwse", StandardExtraLarge) => &["size2_l.cur"],

		("sizenesw", Normal) => &["aero_nesw.cur"],
		("sizenesw", Large) => &["aero_nesw_l.cur", "lnesw.cur", "size1_m.cur"],
		("sizenesw", ExtraLarge) => &["aero_nesw_xl.cur", "size1_l.cur"],
		("sizenesw", Inverted) => &["size1_i.cur"],
		("sizenesw", InvertedLarge) => &["size1_im.cur"],
		("sizenesw", InvertedExtraLarge) => &["size1_il.cur"],
		("sizenesw", Black) => &["size1_r.cur"],
		("sizenesw", BlackLarge) => &["size1_rm.cur"],
		("sizenesw", BlackExtraLarge) => &["size1_rl.cur"],
		("sizenesw", StandardLarge) => &["lnesw.cur", "size1_m.cur"],
		("sizenesw", StandardExtraLarge) => &["size1_l.cur"],

		("sizewe", Normal) => &["aero_ew.cur"],
		("sizewe", Large) => &["aero_ew_l.cur", "lwe.cur", "size3_m.cur"],
		("sizewe", ExtraLarge) => &["aero_ew_xl.cur", "size3_l.cur"],
		("sizewe", Inverted) => &["size3_i.cur"],
		("sizewe", InvertedLarge) => &["size3_im.cur"],
		("sizewe", InvertedExtraLarge) => &["size3_il.cur"],
		("sizewe", Black) => &["size3_r.cur"],
		("sizewe", BlackLarge) => &["size3_rm.cur"],
		("sizewe", BlackExtraLarge) => &["size3_rl.cur"],
		("sizewe", StandardLarge) => &["lwe.cur", "size3_m.cur"],
		("sizewe", StandardExtraLarge) => &["size3_l.cur"],

		("sizens", Normal) => &["aero_ns.cur"],
		("sizens", Large) => &["aero_ns_l.cur", "lns.cur", "size4_m.cur"],
		("sizens", ExtraLarge) => &["aero_ns_xl.cur", "size4_l.cur"],
		("sizens", Inverted) => &["size4_i.cur"],
		("sizens", InvertedLarge) => &["size4_im.cur"],
		("sizens", InvertedExtraLarge) => &["size4_il.cur"],
		("sizens", Black) => &["size4_r.cur"],
		("sizens", BlackLarge) => &["size4_rm.cur"],
		("sizens", BlackExtraLarge) => &["size4_rl.cur"],
		("sizens", StandardLarge) => &["lns.cur", "size4_m.cur"],
		("sizens", StandardExtraLarge) => &["size4_l.cur"],

		("sizeall", Normal) => &["aero_move.cur"],
		("sizeall", Large) => &["aero_move_l.cur", "lmove.cur", "move_m.cur"],
		("sizeall", ExtraLarge) => &["aero_move_xl.cur", "move_l.cur"],
		("sizeall", Inverted) => &["move_i.cur"],
		("sizeall", InvertedLarge) => &["move_im.cur"],
		("sizeall", InvertedExtraLarge) => &["move_il.cur"],
		("sizeall", Black) => &["move_r.cur"],
		("sizeall", BlackLarge) => &["move_rm.cur"],
		("sizeall", BlackExtraLarge) => &["move_rl.cur"],
		("sizeall", StandardLarge) => &["lmove.cur", "move_m.cur"],
		("sizeall", StandardExtraLarge) => &["move_l.cur"],

		("no", Normal) => &["aero_unavail.cur"],
		("no", Large) => &["aero_unavail_l.cur", "lnodrop.cur", "no_m.cur"],
		("no", ExtraLarge) => &["aero_unavail_xl.cur", "no_l.cur"],
		("no", Inverted) => &["no_i.cur"],
		("no", InvertedLarge) => &["no_im.cur"],
		("no", InvertedExtraLarge) => &["no_il.cur"],
		("no", Black) => &["no_r.cur"],
		("no", BlackLarge) => &["no_rm.cur"],
		("no", BlackExtraLarge) => &["no_rl.cur"],
		("no", StandardLarge) => &["lnodrop.cur", "no_m.cur"],
		("no", StandardExtraLarge) => &["no_l.cur"],

		("hand", Normal) => &["aero_link.cur"],
		("hand", Large) => &["aero_link_l.cur"],
		("hand", ExtraLarge) => &["aero_link_xl.cur"],
		("hand", Inverted) => &["aero_link_i.cur"],
		("hand", InvertedLarge) => &["aero_link_im.cur"],
		("hand", InvertedExtraLarge) => &["aero_link_il.cur"],

		("help", Normal) => &["aero_helpsel.cur"],
		("help", Large) => &["aero_helpsel_l.cur", "help_m.cur"],
		("help", ExtraLarge) => &["aero_helpsel_xl.cur", "help_l.cur"],
		("help", Inverted) => &["help_i.cur"],
		("help", InvertedLarge) => &["help_im.cur"],
		("help", InvertedExtraLarge) => &["help_il.cur"],
		("help", Black) => &["help_r.cur"],
		("help", BlackLarge) => &["help_rm.cur"],
		("help", BlackExtraLarge) => &["help_rl.cur"],
		("help", StandardLarge) => &["help_m.cur"],
		("help", StandardExtraLarge) => &["help_l.cur"],

		("nwpen", Normal) => &["aero_pen.cur"],
		("nwpen", Large) => &["aero_pen_l.cur", "pen_m.cur"],
		("nwpen", ExtraLarge) => &["aero_pen_xl.cur", "pen_l.cur"],
		("nwpen", Inverted) => &["pen_i.cur"],
		("nwpen", InvertedLarge) => &["pen_im.cur"],
		("nwpen", InvertedExtraLarge) => &["pen_il.cur"],
		("nwpen", Black) => &["pen_r.cur"],
		("nwpen", BlackLarge) => &["pen_rm.cur"],
		("nwpen", BlackExtraLarge) => &["pen_rl.cur"],
		("nwpen", StandardLarge) => &["pen_m.cur"],
		("nwpen", StandardExtraLarge) => &["pen_l.cur"],

		("person", Normal) => &["aero_person.cur"],
		("person", Large) => &["aero_person_l.cur", "lperson.cur", "person_m.cur"],
		("person", ExtraLarge) => &["aero_person_xl.cur", "person_l.cur"],
		("person", Inverted) => &["person_i.cur"],
		("person", InvertedLarge) => &["person_im.cur"],
		("person", InvertedExtraLarge) => &["person_il.cur"],
		("person", Black) => &["person_r.cur"],
		("person", BlackLarge) => &["person_rm.cur"],
		("person", BlackExtraLarge) => &["person_rl.cur"],
		("person", StandardLarge) => &["lperson.cur", "person_m.cur"],
		("person", StandardExtraLarge) => &["person_l.cur"],

		("pin", Normal) => &["aero_pin.cur"],
		("pin", Large) => &["aero_pin_l.cur", "lpin.cur", "pin_m.cur"],
		("pin", ExtraLarge) => &["aero_pin_xl.cur", "pin_l.cur"],
		("pin", Inverted) => &["pin_i.cur"],
		("pin", InvertedLarge) => &["pin_im.cur"],
		("pin", InvertedExtraLarge) => &["pin_il.cur"],
		("pin", Black) => &["pin_r.cur"],
		("pin", BlackLarge) => &["pin_rm.cur"],
		("pin", BlackExtraLarge) => &["pin_rl.cur"],
		("pin", StandardLarge) => &["lpin.cur", "pin_m.cur"],
		("pin", StandardExtraLarge) => &["pin_l.cur"],

		_ => &[],
	}
}

/// Maps a canonical Windows cursor key back to a CSS cursor name for GTK fallback.
pub fn win_cursor_to_css_fallback(win_name: &str) -> &'static str {
	match win_name {
		"arrow" => "default",
		"ibeam" => "text",
		"hand" => "pointer",
		"wait" => "wait",
		"appstarting" => "progress",
		"sizewe" => "ew-resize",
		"sizens" => "ns-resize",
		"sizenwse" => "nwse-resize",
		"sizenesw" => "nesw-resize",
		"sizeall" => "move",
		"cross" => "crosshair",
		"no" => "not-allowed",
		"help" => "help",
		_ => "default",
	}
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CursorMeta {
	pub file: String,
	pub width: u32,
	pub height: u32,
	pub hot_x: i32,
	pub hot_y: i32,
}

#[derive(Clone, Debug)]
pub struct DecodedCursor {
	pub width: u32,
	pub height: u32,
	pub hot_x: i32,
	pub hot_y: i32,
	pub rgba: Vec<u8>,
}

/// Locates `public/vibedos-boot/cursors-<era>` under the repo root, `CARGO_MANIFEST_DIR`, cwd,
/// or extracted embedded assets in `~/.cache/vibebox/ui/public/`.
pub fn find_cursor_set_dir(era: &str) -> Option<PathBuf> {
	let sub = format!("public/vibedos-boot/cursors-{era}");
	let candidates = [
		crate::repo_root().join(&sub),
		Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..").join(&sub),
		PathBuf::from(&sub),
	];
	if let Some(found) = candidates.into_iter().find(|d| d.join("cursors.json").is_file()) {
		return Some(found);
	}
	let cache_base = std::env::var_os("XDG_CACHE_HOME")
		.map(PathBuf::from)
		.unwrap_or_else(|| PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".cache"));
	let cache_pub = cache_base.join("vibebox/ui/public");
	let _ = std::fs::create_dir_all(&cache_pub);
	crate::vbui::ensure_embedded_public_assets(&cache_pub);
	let embedded_dir = cache_pub.join("vibedos-boot").join(format!("cursors-{era}"));
	embedded_dir.join("cursors.json").is_file().then_some(embedded_dir)
}

/// Parses a `cursors.json` file into a map of cursor name -> metadata.
pub fn parse_cursors_json(text: &str) -> Result<HashMap<String, CursorMeta>, String> {
	let root = serde_json_lite::parse(text)?;
	let Value::Obj(entries) = root else {
		return Err("cursors.json root must be an object".into());
	};
	let mut map = HashMap::with_capacity(entries.len());
	for (name, val) in entries {
		let file = val
			.get("file")
			.and_then(Value::str)
			.map(str::to_string)
			.unwrap_or_else(|| format!("{name}.png"));
		let width = val.get("width").and_then(Value::num).unwrap_or(32.0).max(1.0) as u32;
		let height = val.get("height").and_then(Value::num).unwrap_or(32.0).max(1.0) as u32;
		let hot_x = val.get("hotX").and_then(Value::num).unwrap_or(0.0).round() as i32;
		let hot_y = val.get("hotY").and_then(Value::num).unwrap_or(0.0).round() as i32;
		map.insert(name, CursorMeta { file, width, height, hot_x, hot_y });
	}
	Ok(map)
}

/// Decodes a cursor PNG from disk, always cropping frame 0 `(0, 0, width, height)` so animated
/// horizontal cursor strips (e.g. 576x32 `aero_busy.png`) stay at single-frame cursor dimensions.
pub fn decode_cursor_png(path: &Path, meta: &CursorMeta) -> Result<DecodedCursor, String> {
	let file = File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
	let mut decoder = png::Decoder::new(BufReader::new(file));
	decoder.set_transformations(
		png::Transformations::EXPAND | png::Transformations::STRIP_16 | png::Transformations::ALPHA,
	);
	let mut reader = decoder.read_info().map_err(|e| format!("{}: {e}", path.display()))?;
	let mut buf = vec![0u8; reader.output_buffer_size()];
	let info = reader.next_frame(&mut buf).map_err(|e| format!("{}: {e}", path.display()))?;
	let src = &buf[..info.buffer_size()];
	let src_w = info.width;
	let src_h = info.height;
	if src_w == 0 || src_h == 0 {
		return Err(format!("{}: empty PNG", path.display()));
	}
	let frame_w = meta.width.min(src_w).max(1);
	let frame_h = meta.height.min(src_h).max(1);
	let mut rgba = vec![0u8; (frame_w * frame_h * 4) as usize];

	match info.color_type {
		png::ColorType::Rgba => {
			let src_stride = (src_w * 4) as usize;
			let dst_stride = (frame_w * 4) as usize;
			for y in 0..frame_h as usize {
				let s_off = y * src_stride;
				let d_off = y * dst_stride;
				rgba[d_off..d_off + dst_stride].copy_from_slice(&src[s_off..s_off + dst_stride]);
			}
		}
		png::ColorType::Rgb => {
			let src_stride = (src_w * 3) as usize;
			let dst_stride = (frame_w * 4) as usize;
			for y in 0..frame_h as usize {
				for x in 0..frame_w as usize {
					let s = y * src_stride + x * 3;
					let d = y * dst_stride + x * 4;
					rgba[d] = src[s];
					rgba[d + 1] = src[s + 1];
					rgba[d + 2] = src[s + 2];
					rgba[d + 3] = 255;
				}
			}
		}
		png::ColorType::GrayscaleAlpha => {
			let src_stride = (src_w * 2) as usize;
			let dst_stride = (frame_w * 4) as usize;
			for y in 0..frame_h as usize {
				for x in 0..frame_w as usize {
					let s = y * src_stride + x * 2;
					let d = y * dst_stride + x * 4;
					let g = src[s];
					rgba[d] = g;
					rgba[d + 1] = g;
					rgba[d + 2] = g;
					rgba[d + 3] = src[s + 1];
				}
			}
		}
		png::ColorType::Grayscale => {
			let src_stride = src_w as usize;
			let dst_stride = (frame_w * 4) as usize;
			for y in 0..frame_h as usize {
				for x in 0..frame_w as usize {
					let g = src[y * src_stride + x];
					let d = y * dst_stride + x * 4;
					rgba[d] = g;
					rgba[d + 1] = g;
					rgba[d + 2] = g;
					rgba[d + 3] = 255;
				}
			}
		}
		other => {
			return Err(format!("{}: unsupported PNG color type {other:?}", path.display()));
		}
	}

	let hot_x = meta.hot_x.clamp(0, frame_w as i32 - 1);
	let hot_y = meta.hot_y.clamp(0, frame_h as i32 - 1);
	Ok(DecodedCursor { width: frame_w, height: frame_h, hot_x, hot_y, rgba })
}

/// Parses a `files.json` alternate-scheme cursor manifest into a map of source filename -> metadata.
pub fn parse_cursor_files_json(text: &str) -> Result<HashMap<String, CursorMeta>, String> {
	parse_cursors_json(text)
}

/// Resolves cursor metadata for `(win_name, scheme)` by checking `files.json` variants first,
/// then falling back to `cursors.json`.
pub fn resolve_cursor_meta<'a>(
	metas: &'a HashMap<String, CursorMeta>,
	files: &'a HashMap<String, CursorMeta>,
	win_name: &str,
	scheme: CursorScheme,
) -> Option<&'a CursorMeta> {
	if scheme != CursorScheme::Normal {
		for candidate in scheme_file_candidates(win_name, scheme) {
			if let Some(meta) = files.get(*candidate) {
				return Some(meta);
			}
		}
	}
	metas.get(win_name).or_else(|| {
		scheme_file_candidates(win_name, scheme)
			.iter()
			.find_map(|candidate| files.get(*candidate))
	})
}

/// Loads and decodes a cursor from `public/vibedos-boot/cursors-<era>/` using the active scheme
/// (defaults to `CursorScheme::Normal`).
pub fn load_cursor_rgba(era: &str, win_name: &str) -> Option<DecodedCursor> {
	load_cursor_rgba_for_scheme(era, win_name, active_cursor_scheme())
}

/// Loads and decodes a cursor from `public/vibedos-boot/cursors-<era>/` for a Mouse Properties scheme.
pub fn load_cursor_rgba_for_scheme(
	era: &str,
	win_name: &str,
	scheme: CursorScheme,
) -> Option<DecodedCursor> {
	let dir = find_cursor_set_dir(era)?;
	let text = std::fs::read_to_string(dir.join("cursors.json")).ok()?;
	let metas = parse_cursors_json(&text).ok()?;
	let files = std::fs::read_to_string(dir.join("files.json"))
		.ok()
		.and_then(|raw| parse_cursor_files_json(&raw).ok())
		.unwrap_or_default();
	let meta = resolve_cursor_meta(&metas, &files, win_name, scheme)?;
	decode_cursor_png(&dir.join(&meta.file), meta).ok()
}

/// Lists all available cursor variant entries in `files.json` for a given era.
#[allow(dead_code)]
pub fn list_cursor_variants(era: &str) -> Vec<(String, CursorMeta)> {
	let Some(dir) = find_cursor_set_dir(era) else {
		return Vec::new();
	};
	let Ok(raw) = std::fs::read_to_string(dir.join("files.json")) else {
		return Vec::new();
	};
	let Ok(map) = parse_cursor_files_json(&raw) else {
		return Vec::new();
	};
	let mut out: Vec<(String, CursorMeta)> = map.into_iter().collect();
	out.sort_by(|a, b| a.0.cmp(&b.0));
	out
}

/// Returns true when the canonical Windows cursor (`ibeam` or `cross`) normally relies on
/// Windows XOR inversion and therefore needs a 1px white outer halo to stay visible over
/// pure-black `#000000` Command Prompt windows.
pub fn cursor_needs_white_halo(win_name: &str) -> bool {
	matches!(win_name.trim().to_ascii_lowercase().as_str(), "ibeam" | "cross")
}

/// Composites a crisp 1px white outer halo (`#FFFFFF`, alpha `220/255`) around every opaque dark
/// pixel in `rgba` so XOR-style cursors (`ibeam`, `cross`) remain legible on both black CMD and
/// white Notepad backgrounds.
pub fn apply_white_cursor_halo(rgba: &[u8], w: u32, h: u32) -> Vec<u8> {
	let width = w as usize;
	let height = h as usize;
	let pixel_count = width.saturating_mul(height);
	if width == 0 || height == 0 || rgba.len() != pixel_count * 4 {
		return rgba.to_vec();
	}

	let mut dark_mask = vec![false; pixel_count];
	for i in 0..pixel_count {
		let off = i * 4;
		if rgba[off + 3] >= 128 && rgba[off] < 96 && rgba[off + 1] < 96 && rgba[off + 2] < 96 {
			dark_mask[i] = true;
		}
	}

	const HALO_ALPHA: u8 = 220;
	let ha_f = HALO_ALPHA as f32 / 255.0;
	let mut out = rgba.to_vec();

	for y in 0..height {
		let y0 = y.saturating_sub(1);
		let y1 = (y + 1).min(height - 1);
		for x in 0..width {
			let idx = y * width + x;
			let off = idx * 4;
			let fa = rgba[off + 3];
			if fa == 255 {
				continue;
			}
			let x0 = x.saturating_sub(1);
			let x1 = (x + 1).min(width - 1);
			let mut near_dark = false;
			'neighbors: for ny in y0..=y1 {
				let row = ny * width;
				for nx in x0..=x1 {
					if dark_mask[row + nx] {
						near_dark = true;
						break 'neighbors;
					}
				}
			}
			if !near_dark {
				continue;
			}
			if fa == 0 {
				out[off] = 255;
				out[off + 1] = 255;
				out[off + 2] = 255;
				out[off + 3] = HALO_ALPHA;
			} else {
				let fa_f = fa as f32 / 255.0;
				let back_w = ha_f * (1.0 - fa_f);
				let out_a = (fa_f + back_w).clamp(0.0, 1.0);
				if out_a > 0.0 {
					out[off] = ((rgba[off] as f32 * fa_f + 255.0 * back_w) / out_a)
						.round()
						.clamp(0.0, 255.0) as u8;
					out[off + 1] = ((rgba[off + 1] as f32 * fa_f + 255.0 * back_w) / out_a)
						.round()
						.clamp(0.0, 255.0) as u8;
					out[off + 2] = ((rgba[off + 2] as f32 * fa_f + 255.0 * back_w) / out_a)
						.round()
						.clamp(0.0, 255.0) as u8;
					out[off + 3] = (out_a * 255.0).round().clamp(0.0, 255.0) as u8;
				}
			}
		}
	}

	out
}

/// Applies the 1px white outer halo when `win_name` is `"ibeam"` or `"cross"`.
pub fn apply_cursor_halo_if_needed(win_name: &str, decoded: &DecodedCursor) -> DecodedCursor {
	if !cursor_needs_white_halo(win_name) {
		return decoded.clone();
	}
	DecodedCursor {
		width: decoded.width,
		height: decoded.height,
		hot_x: decoded.hot_x,
		hot_y: decoded.hot_y,
		rgba: apply_white_cursor_halo(&decoded.rgba, decoded.width, decoded.height),
	}
}

/// Returns true if the given Windows cursor era renders an OS cursor drop shadow
/// (`SPI_SETCURSORSHADOW`, introduced in Windows 2000).
///
/// Windows 3.1 (`"win31"`), 95/98/ME (`"win9x"`), and NT 4.0 (`"nt4"`) never drew cursor shadows.
pub fn era_uses_cursor_shadow(era: &str) -> bool {
	matches!(
		era.trim().to_ascii_lowercase().as_str(),
		"win2k" | "xp" | "win7" | "win81" | "win10" | "win11"
	)
}

/// Returns the authentic Windows cursor drop-shadow alpha multiplier for the era.
fn era_cursor_shadow_alpha(era: &str) -> f32 {
	match era.trim().to_ascii_lowercase().as_str() {
		"win2k" | "xp" => 0.30,
		"win7" | "win81" | "win10" | "win11" => 0.28,
		_ => 0.0,
	}
}

/// Detects whether a decoded RGBA cursor already contains baked soft dark shadow pixels
/// (for example Vista/7/11 `aero_arrow.png`) so we never double-shadow it.
pub fn has_baked_shadow(rgba: &[u8]) -> bool {
	let mut soft_dark = 0usize;
	for px in rgba.chunks_exact(4) {
		let (r, g, b, a) = (px[0], px[1], px[2], px[3]);
		if (8..=200).contains(&a) && r < 64 && g < 64 && b < 64 {
			soft_dark += 1;
			if soft_dark >= 4 {
				return true;
			}
		}
	}
	false
}

/// Composites a soft translucent black drop shadow behind an RGBA cursor bitmap using a fast
/// 3x3 separable Gaussian blur (`[1, 2, 1] / 4`) of the cursor alpha mask shifted by `(dx, dy)`.
///
/// Output stays clamped to `(w, h)` so cursor hotspots (`hot_x`, `hot_y`) remain exact.
pub fn apply_cursor_drop_shadow(
	rgba: &[u8],
	w: u32,
	h: u32,
	dx: i32,
	dy: i32,
	alpha_scale: f32,
) -> Vec<u8> {
	let width = w as usize;
	let height = h as usize;
	let pixel_count = width.saturating_mul(height);
	if width == 0 || height == 0 || rgba.len() != pixel_count * 4 || alpha_scale <= 0.0 {
		return rgba.to_vec();
	}

	// 1. Shift source alpha mask by (dx, dy) within (w, h).
	let mut shifted = vec![0.0f32; pixel_count];
	for y in 0..height {
		let sy = y as i32 - dy;
		if sy < 0 || sy >= height as i32 {
			continue;
		}
		let sy_u = sy as usize;
		for x in 0..width {
			let sx = x as i32 - dx;
			if sx < 0 || sx >= width as i32 {
				continue;
			}
			let src_a = rgba[(sy_u * width + sx as usize) * 4 + 3];
			shifted[y * width + x] = src_a as f32 / 255.0;
		}
	}

	// 2. Separable 3x3 Gaussian blur: horizontal [0.25, 0.5, 0.25], then vertical [0.25, 0.5, 0.25].
	let mut horiz = vec![0.0f32; pixel_count];
	for y in 0..height {
		let row = y * width;
		for x in 0..width {
			let left = if x > 0 { shifted[row + x - 1] } else { 0.0 };
			let center = shifted[row + x];
			let right = if x + 1 < width { shifted[row + x + 1] } else { 0.0 };
			horiz[row + x] = 0.25 * left + 0.5 * center + 0.25 * right;
		}
	}

	let mut blurred = vec![0.0f32; pixel_count];
	for y in 0..height {
		let row = y * width;
		for x in 0..width {
			let up = if y > 0 { horiz[(y - 1) * width + x] } else { 0.0 };
			let center = horiz[row + x];
			let down = if y + 1 < height { horiz[(y + 1) * width + x] } else { 0.0 };
			blurred[row + x] = 0.25 * up + 0.5 * center + 0.25 * down;
		}
	}

	// 3. Composite original cursor pixels OVER the blurred black shadow (straight alpha-over).
	let mut out = vec![0u8; pixel_count * 4];
	for i in 0..pixel_count {
		let off = i * 4;
		let fr = rgba[off];
		let fg = rgba[off + 1];
		let fb = rgba[off + 2];
		let fa = rgba[off + 3];
		let sa = (blurred[i] * alpha_scale).clamp(0.0, 1.0);

		if fa == 255 {
			out[off] = fr;
			out[off + 1] = fg;
			out[off + 2] = fb;
			out[off + 3] = 255;
		} else if fa == 0 {
			out[off] = 0;
			out[off + 1] = 0;
			out[off + 2] = 0;
			out[off + 3] = (sa * 255.0).round().clamp(0.0, 255.0) as u8;
		} else {
			let fa_f = fa as f32 / 255.0;
			let out_a = (fa_f + sa * (1.0 - fa_f)).clamp(0.0, 1.0);
			if out_a <= 0.0 {
				continue;
			}
			let scale_rgb = fa_f / out_a;
			out[off] = (fr as f32 * scale_rgb).round().clamp(0.0, 255.0) as u8;
			out[off + 1] = (fg as f32 * scale_rgb).round().clamp(0.0, 255.0) as u8;
			out[off + 2] = (fb as f32 * scale_rgb).round().clamp(0.0, 255.0) as u8;
			out[off + 3] = (out_a * 255.0).round().clamp(0.0, 255.0) as u8;
		}
	}
	out
}

/// Applies the era-accurate Windows cursor drop shadow when the era uses cursor shadows and the
/// cursor bitmap does not already have baked soft shadow pixels.
pub fn apply_era_cursor_shadow(era: &str, decoded: &DecodedCursor) -> DecodedCursor {
	if !era_uses_cursor_shadow(era) || has_baked_shadow(&decoded.rgba) {
		return decoded.clone();
	}
	let alpha = era_cursor_shadow_alpha(era);
	let rgba = apply_cursor_drop_shadow(&decoded.rgba, decoded.width, decoded.height, 2, 3, alpha);
	DecodedCursor {
		width: decoded.width,
		height: decoded.height,
		hot_x: decoded.hot_x,
		hot_y: decoded.hot_y,
		rgba,
	}
}

/// Scales a decoded cursor by an integer factor >= 1 using nearest-neighbor sampling so the cursor
/// never shrinks below its native 32x32 pixel size and stays crisp on HiDPI displays.
pub fn scale_cursor_rgba(decoded: &DecodedCursor, scale: u32) -> DecodedCursor {
	let s = scale.max(1);
	if s == 1 {
		return decoded.clone();
	}
	let sw = decoded.width as usize;
	let sh = decoded.height as usize;
	let dw = sw * s as usize;
	let dh = sh * s as usize;
	let mut out = vec![0u8; dw * dh * 4];
	let sf = s as usize;
	for y in 0..sh {
		for x in 0..sw {
			let src_off = (y * sw + x) * 4;
			let px = &decoded.rgba[src_off..src_off + 4];
			for dy in 0..sf {
				let row = (y * sf + dy) * dw;
				for dx in 0..sf {
					let dst_off = (row + x * sf + dx) * 4;
					out[dst_off..dst_off + 4].copy_from_slice(px);
				}
			}
		}
	}
	DecodedCursor {
		width: dw as u32,
		height: dh as u32,
		hot_x: (decoded.hot_x * s as i32).clamp(0, dw as i32 - 1),
		hot_y: (decoded.hot_y * s as i32).clamp(0, dh as i32 - 1),
		rgba: out,
	}
}

/// Returns the integer cursor texture scale for a GTK4 widget.
/// Always matches `widget.scale_factor()` (>= 1) so custom cursors never shrink on HiDPI displays.
pub fn cursor_scale_for_widget(widget: &impl WidgetExt) -> u32 {
	widget.scale_factor().max(1) as u32
}

struct EraSet {
	dir: PathBuf,
	metas: HashMap<String, CursorMeta>,
	files: HashMap<String, CursorMeta>,
}

/// Thread-local cache of parsed `cursors.json` / `files.json` sets and built `gdk::Cursor` instances.
#[derive(Default)]
pub struct WinCursorCache {
	sets: HashMap<String, Option<EraSet>>,
	cursors: HashMap<(String, String, CursorScheme, u32), Option<gdk::Cursor>>,
	active_scheme: CursorScheme,
}

impl WinCursorCache {
	fn from_env() -> Self {
		let active_scheme = std::env::var("VIBEBOX_CURSOR_SCHEME")
			.ok()
			.map(|raw| CursorScheme::parse(&raw))
			.unwrap_or_default();
		Self {
			sets: HashMap::new(),
			cursors: HashMap::new(),
			active_scheme,
		}
	}

	pub fn active_scheme(&self) -> CursorScheme {
		self.active_scheme
	}

	#[allow(dead_code)]
	pub fn set_active_scheme(&mut self, scheme: CursorScheme) {
		self.active_scheme = scheme;
	}

	#[allow(dead_code)]
	pub fn get_or_load(&mut self, era: &str, raw_name: &str, scale: u32) -> Option<gdk::Cursor> {
		self.get_or_load_with_scheme(era, raw_name, self.active_scheme(), scale)
	}

	pub fn get_or_load_with_scheme(
		&mut self,
		era: &str,
		raw_name: &str,
		scheme: CursorScheme,
		scale: u32,
	) -> Option<gdk::Cursor> {
		let win_name = css_to_win_cursor_name(raw_name);
		let s = scale.max(1);
		let key = (era.to_string(), win_name.to_string(), scheme, s);
		if let Some(hit) = self.cursors.get(&key) {
			return hit.clone();
		}
		if !self.sets.contains_key(era) {
			let loaded = find_cursor_set_dir(era).and_then(|dir| {
				let text = std::fs::read_to_string(dir.join("cursors.json")).ok()?;
				let metas = parse_cursors_json(&text).ok()?;
				let files = std::fs::read_to_string(dir.join("files.json"))
					.ok()
					.and_then(|raw| parse_cursor_files_json(&raw).ok())
					.unwrap_or_default();
				Some(EraSet { dir, metas, files })
			});
			self.sets.insert(era.to_string(), loaded);
		}
		let fallback_css = win_cursor_to_css_fallback(win_name);
		let fallback = gdk::Cursor::from_name(fallback_css, None);
		let built = self
			.sets
			.get(era)
			.and_then(|opt| opt.as_ref())
			.and_then(|set| {
				let meta = resolve_cursor_meta(&set.metas, &set.files, win_name, scheme)?;
				let decoded = decode_cursor_png(&set.dir.join(&meta.file), meta).ok()?;
				let haloed = apply_cursor_halo_if_needed(win_name, &decoded);
				let shadowed = apply_era_cursor_shadow(era, &haloed);
				let scaled = scale_cursor_rgba(&shadowed, s);
				let bytes = glib::Bytes::from(&scaled.rgba[..]);
				let tex = gdk::MemoryTexture::new(
					scaled.width as i32,
					scaled.height as i32,
					gdk::MemoryFormat::R8g8b8a8,
					&bytes,
					(scaled.width * 4) as usize,
				);
				Some(gdk::Cursor::from_texture(&tex, scaled.hot_x, scaled.hot_y, fallback.as_ref()))
			})
			.or(fallback);
		self.cursors.insert(key, built.clone());
		built
	}
}

thread_local! {
	static CACHE: RefCell<WinCursorCache> = RefCell::new(WinCursorCache::from_env());
}

/// Sets the active Windows Mouse Properties -> Pointers scheme for GTK4 cursors.
#[allow(dead_code)]
pub fn set_active_cursor_scheme(scheme: CursorScheme) {
	CACHE.with(|c| c.borrow_mut().set_active_scheme(scheme));
}

/// Returns the active Windows Mouse Properties -> Pointers scheme.
pub fn active_cursor_scheme() -> CursorScheme {
	CACHE.with(|c| c.borrow().active_scheme())
}

/// Returns a cached GTK4 `gdk::Cursor` for the given Windows cursor era, CSS/Windows cursor name,
/// and integer scale (>= 1) using the active Mouse Properties scheme.
pub fn cursor_for(era: &str, raw_name: &str, scale: u32) -> Option<gdk::Cursor> {
	cursor_for_scheme(era, raw_name, active_cursor_scheme(), scale)
}

/// Returns a cached GTK4 `gdk::Cursor` for an explicit Mouse Properties cursor scheme.
pub fn cursor_for_scheme(
	era: &str,
	raw_name: &str,
	scheme: CursorScheme,
	scale: u32,
) -> Option<gdk::Cursor> {
	CACHE.with(|c| c.borrow_mut().get_or_load_with_scheme(era, raw_name, scheme, scale))
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn cursor_era_for_preset_maps_all_windows_eras_and_excludes_non_windows() {
		assert_eq!(cursor_era_for_preset("win101"), Some("win31"));
		assert_eq!(cursor_era_for_preset("win203"), Some("win31"));
		assert_eq!(cursor_era_for_preset("win30"), Some("win31"));
		assert_eq!(cursor_era_for_preset("win31"), Some("win31"));
		assert_eq!(cursor_era_for_preset("win95"), Some("win9x"));
		assert_eq!(cursor_era_for_preset("win98"), Some("win9x"));
		assert_eq!(cursor_era_for_preset("winme"), Some("win9x"));
		assert_eq!(cursor_era_for_preset("wince500"), Some("win9x"));
		assert_eq!(cursor_era_for_preset("winnt31"), Some("nt4"));
		assert_eq!(cursor_era_for_preset("winnt4"), Some("nt4"));
		assert_eq!(cursor_era_for_preset("Windows NT 4.0"), Some("nt4"));

		assert_eq!(cursor_era_for_preset("win2k"), Some("win2k"));
		assert_eq!(cursor_era_for_preset("win2k-smp"), Some("win2k"));
		assert_eq!(cursor_era_for_preset("Windows 2000"), Some("win2k"));

		assert_eq!(cursor_era_for_preset("winxp"), Some("xp"));
		assert_eq!(cursor_era_for_preset("vibedos-winxp"), Some("xp"));
		assert_eq!(cursor_era_for_preset("Windows XP"), Some("xp"));

		assert_eq!(cursor_era_for_preset("winvista"), Some("win7"));
		assert_eq!(cursor_era_for_preset("tinyvista"), Some("win7"));
		assert_eq!(cursor_era_for_preset("Windows Vista (TinyVista Rev02)"), Some("win7"));
		assert_eq!(cursor_era_for_preset("win7"), Some("win7"));
		assert_eq!(cursor_era_for_preset("tiny7"), Some("win7"));
		assert_eq!(cursor_era_for_preset("Windows 7 (Tiny 7)"), Some("win7"));

		assert_eq!(cursor_era_for_preset("win8"), Some("win81"));
		assert_eq!(cursor_era_for_preset("win81"), Some("win81"));
		assert_eq!(cursor_era_for_preset("tiny81"), Some("win81"));

		assert_eq!(cursor_era_for_preset("win10"), Some("win10"));
		assert_eq!(cursor_era_for_preset("tiny10"), Some("win10"));
		assert_eq!(cursor_era_for_preset("Windows 10"), Some("win10"));

		assert_eq!(cursor_era_for_preset("win11"), Some("win11"));
		assert_eq!(cursor_era_for_preset("tiny11"), Some("win11"));
		assert_eq!(cursor_era_for_preset("Windows 11"), Some("win11"));

		assert_eq!(cursor_era_for_preset("msdos"), None);
		assert_eq!(cursor_era_for_preset("freedos"), None);
		assert_eq!(cursor_era_for_preset("linux"), None);
		assert_eq!(cursor_era_for_preset("reactos"), None);
		assert_eq!(cursor_era_for_preset("openbsd"), None);
		assert_eq!(cursor_era_for_preset("elks"), None);
		assert_eq!(cursor_era_for_preset(""), None);
	}

	#[test]
	fn css_to_win_cursor_name_maps_css_and_passthrough_names() {
		assert_eq!(css_to_win_cursor_name(""), "arrow");
		assert_eq!(css_to_win_cursor_name("default"), "arrow");
		assert_eq!(css_to_win_cursor_name("auto"), "arrow");
		assert_eq!(css_to_win_cursor_name("none"), "arrow");
		assert_eq!(css_to_win_cursor_name("arrow"), "arrow");
		assert_eq!(css_to_win_cursor_name("text"), "ibeam");
		assert_eq!(css_to_win_cursor_name("ibeam"), "ibeam");
		assert_eq!(css_to_win_cursor_name("pointer"), "hand");
		assert_eq!(css_to_win_cursor_name("hand"), "hand");
		assert_eq!(css_to_win_cursor_name("wait"), "wait");
		assert_eq!(css_to_win_cursor_name("progress"), "appstarting");
		assert_eq!(css_to_win_cursor_name("appstarting"), "appstarting");
		assert_eq!(css_to_win_cursor_name("ew-resize"), "sizewe");
		assert_eq!(css_to_win_cursor_name("col-resize"), "sizewe");
		assert_eq!(css_to_win_cursor_name("sizewe"), "sizewe");
		assert_eq!(css_to_win_cursor_name("ns-resize"), "sizens");
		assert_eq!(css_to_win_cursor_name("row-resize"), "sizens");
		assert_eq!(css_to_win_cursor_name("sizens"), "sizens");
		assert_eq!(css_to_win_cursor_name("nwse-resize"), "sizenwse");
		assert_eq!(css_to_win_cursor_name("sizenwse"), "sizenwse");
		assert_eq!(css_to_win_cursor_name("nesw-resize"), "sizenesw");
		assert_eq!(css_to_win_cursor_name("sizenesw"), "sizenesw");
		assert_eq!(css_to_win_cursor_name("move"), "sizeall");
		assert_eq!(css_to_win_cursor_name("all-scroll"), "sizeall");
		assert_eq!(css_to_win_cursor_name("sizeall"), "sizeall");
		assert_eq!(css_to_win_cursor_name("crosshair"), "cross");
		assert_eq!(css_to_win_cursor_name("cross"), "cross");
		assert_eq!(css_to_win_cursor_name("not-allowed"), "no");
		assert_eq!(css_to_win_cursor_name("no-drop"), "no");
		assert_eq!(css_to_win_cursor_name("no"), "no");
		assert_eq!(css_to_win_cursor_name("help"), "help");
	}

	#[test]
	fn all_nine_cursor_sets_parse_and_decode_arrow_and_crop_strips() {
		for era in ["win31", "win9x", "nt4", "win2k", "xp", "win7", "win81", "win10", "win11"] {
			let dir = find_cursor_set_dir(era)
				.unwrap_or_else(|| panic!("missing public/vibedos-boot/cursors-{era}/cursors.json"));
			let text = std::fs::read_to_string(dir.join("cursors.json"))
				.unwrap_or_else(|e| panic!("failed reading {era}/cursors.json: {e}"));
			let metas = parse_cursors_json(&text)
				.unwrap_or_else(|e| panic!("failed parsing {era}/cursors.json: {e}"));
			let arrow_meta = metas
				.get("arrow")
				.unwrap_or_else(|| panic!("{era}/cursors.json missing arrow entry"));
			let arrow = decode_cursor_png(&dir.join(&arrow_meta.file), arrow_meta)
				.unwrap_or_else(|e| panic!("failed decoding {era} arrow PNG: {e}"));
			assert_eq!(arrow.width, arrow_meta.width, "{era} arrow width mismatch");
			assert_eq!(arrow.height, arrow_meta.height, "{era} arrow height mismatch");
			assert!(arrow.width >= 16 && arrow.width <= 64, "{era} unexpected arrow width {}", arrow.width);
			assert!(arrow.height >= 16 && arrow.height <= 64, "{era} unexpected arrow height {}", arrow.height);
			assert!(arrow.hot_x >= 0 && arrow.hot_x < arrow.width as i32, "{era} invalid hot_x {}", arrow.hot_x);
			assert!(arrow.hot_y >= 0 && arrow.hot_y < arrow.height as i32, "{era} invalid hot_y {}", arrow.hot_y);
			assert_eq!(arrow.rgba.len(), (arrow.width * arrow.height * 4) as usize);
			assert!(
				arrow.rgba.chunks_exact(4).any(|px| px[3] > 0),
				"{era} arrow PNG has no visible pixels"
			);

			// Verify animated horizontal strip (e.g. aero_busy.png = 576x32) crops cleanly to frame 0.
			if let Some(wait_meta) = metas.get("wait") {
				let wait = decode_cursor_png(&dir.join(&wait_meta.file), wait_meta)
					.unwrap_or_else(|e| panic!("failed decoding {era} wait PNG: {e}"));
				assert_eq!(wait.width, wait_meta.width, "{era} wait strip was not cropped to frame width");
				assert_eq!(wait.height, wait_meta.height, "{era} wait strip height mismatch");
				assert_eq!(wait.rgba.len(), (wait.width * wait.height * 4) as usize);
			}
		}
	}

	#[test]
	fn scale_cursor_rgba_never_shrinks_and_upscales_cleanly() {
		let arrow = load_cursor_rgba("win7", "arrow").expect("win7 arrow should load");
		let s0 = scale_cursor_rgba(&arrow, 0);
		assert_eq!((s0.width, s0.height), (arrow.width, arrow.height));
		let s2 = scale_cursor_rgba(&arrow, 2);
		assert_eq!((s2.width, s2.height), (arrow.width * 2, arrow.height * 2));
		assert_eq!((s2.hot_x, s2.hot_y), (arrow.hot_x * 2, arrow.hot_y * 2));
		assert_eq!(s2.rgba.len(), (s2.width * s2.height * 4) as usize);
	}

	#[test]
	fn era_uses_cursor_shadow_matches_windows_history() {
		assert!(!era_uses_cursor_shadow("win31"));
		assert!(!era_uses_cursor_shadow("win9x"));
		assert!(!era_uses_cursor_shadow("nt4"));
		assert!(!era_uses_cursor_shadow(""));
		assert!(!era_uses_cursor_shadow("msdos"));
		for era in ["win2k", "xp", "win7", "win81", "win10", "win11"] {
			assert!(era_uses_cursor_shadow(era), "{era} should enable cursor shadows");
		}
	}

	#[test]
	fn nt4_arrow_gets_no_drop_shadow() {
		let arrow = load_cursor_rgba("nt4", "arrow").expect("nt4 arrow should load");
		let result = apply_era_cursor_shadow("nt4", &arrow);
		assert_eq!(result.rgba, arrow.rgba);
		assert_eq!((result.hot_x, result.hot_y), (arrow.hot_x, arrow.hot_y));
	}

	#[test]
	fn win2k_and_xp_arrow_gain_soft_drop_shadow_offset_with_exact_hotspots() {
		for era in ["win2k", "xp"] {
			let raw = load_cursor_rgba(era, "arrow")
				.unwrap_or_else(|| panic!("{era} arrow should load"));
			assert!(!has_baked_shadow(&raw.rgba), "{era} raw arrow should have no baked shadow");

			let shadowed = apply_era_cursor_shadow(era, &raw);
			assert_eq!((shadowed.width, shadowed.height), (raw.width, raw.height));
			assert_eq!((shadowed.hot_x, shadowed.hot_y), (raw.hot_x, raw.hot_y));
			assert_ne!(shadowed.rgba, raw.rgba, "{era} arrow should gain drop shadow pixels");

			// Every originally opaque cursor pixel must remain untouched on top of the shadow.
			for (src, dst) in raw.rgba.chunks_exact(4).zip(shadowed.rgba.chunks_exact(4)) {
				if src[3] == 255 {
					assert_eq!(dst, src, "{era} opaque cursor pixel must not be altered by shadow");
				}
			}

			// Verify shifted (+2, +3) shadow pixels exist in previously transparent areas.
			let w = raw.width as usize;
			let h = raw.height as usize;
			let mut shifted_shadow_hits = 0usize;
			for y in 0..h {
				for x in 0..w {
					let src_a = raw.rgba[(y * w + x) * 4 + 3];
					if src_a == 255 && x + 2 < w && y + 3 < h {
						let dst_idx = ((y + 3) * w + (x + 2)) * 4;
						if raw.rgba[dst_idx + 3] == 0 {
							let (r, g, b, a) = (
								shadowed.rgba[dst_idx],
								shadowed.rgba[dst_idx + 1],
								shadowed.rgba[dst_idx + 2],
								shadowed.rgba[dst_idx + 3],
							);
							assert_eq!((r, g, b), (0, 0, 0), "{era} shadow pixel should be black");
							assert!(
								a > 0 && a <= 90,
								"{era} shadow alpha should be soft semi-transparent, got {a}"
							);
							shifted_shadow_hits += 1;
						}
					}
				}
			}
			assert!(shifted_shadow_hits > 10, "{era} expected shifted (+2, +3) shadow pixels");
			assert!(has_baked_shadow(&shadowed.rgba), "{era} shadowed arrow should now detect shadow");
		}
	}

	#[test]
	fn win7_aero_arrow_not_double_shadowed_while_ibeam_gets_soft_shadow() {
		let aero_arrow = load_cursor_rgba("win7", "arrow").expect("win7 arrow should load");
		assert!(has_baked_shadow(&aero_arrow.rgba), "win7 aero_arrow.png already has baked shadow");
		let aero_result = apply_era_cursor_shadow("win7", &aero_arrow);
		assert_eq!(
			aero_result.rgba, aero_arrow.rgba,
			"win7 aero_arrow.png must not be double-shadowed"
		);
		assert_eq!((aero_result.hot_x, aero_result.hot_y), (aero_arrow.hot_x, aero_arrow.hot_y));

		let ibeam = load_cursor_rgba("win7", "ibeam").expect("win7 ibeam should load");
		assert!(!has_baked_shadow(&ibeam.rgba), "win7 ibeam.png has no baked shadow");
		let ibeam_result = apply_era_cursor_shadow("win7", &ibeam);
		assert_ne!(ibeam_result.rgba, ibeam.rgba, "win7 ibeam.png should receive a soft drop shadow");
		assert_eq!((ibeam_result.hot_x, ibeam_result.hot_y), (ibeam.hot_x, ibeam.hot_y));
		assert!(has_baked_shadow(&ibeam_result.rgba), "win7 shadowed ibeam should have soft shadow");
	}

	#[test]
	fn ibeam_and_cross_get_crisp_white_halo_for_dark_cmd_visibility() {
		assert!(cursor_needs_white_halo("ibeam"));
		assert!(cursor_needs_white_halo("cross"));
		assert!(!cursor_needs_white_halo("arrow"));
		assert!(!cursor_needs_white_halo("hand"));

		let arrow = load_cursor_rgba("win10", "arrow").expect("win10 arrow should load");
		let arrow_halo = apply_cursor_halo_if_needed("arrow", &arrow);
		assert_eq!(arrow_halo.rgba, arrow.rgba, "arrow must not receive white halo");

		for era in ["win31", "win9x", "nt4", "xp", "win7", "win10", "win11"] {
			let ibeam = load_cursor_rgba(era, "ibeam")
				.unwrap_or_else(|| panic!("{era} ibeam should load"));
			let haloed = apply_cursor_halo_if_needed("ibeam", &ibeam);
			assert_eq!((haloed.width, haloed.height), (ibeam.width, ibeam.height));
			assert_eq!((haloed.hot_x, haloed.hot_y), (ibeam.hot_x, ibeam.hot_y));
			assert_ne!(haloed.rgba, ibeam.rgba, "{era} ibeam must gain white halo pixels");

			// Every opaque dark pixel of the I-beam stays intact, and adjacent transparent pixels
			// receive the crisp (255, 255, 255, 220) white halo so it is visible on #000000 CMD.
			let mut white_halo_pixels = 0usize;
			for (src, dst) in ibeam.rgba.chunks_exact(4).zip(haloed.rgba.chunks_exact(4)) {
				if src[3] == 255 {
					assert_eq!(dst, src, "{era} opaque ibeam pixel must remain untouched");
				} else if src[3] == 0 && dst == [255, 255, 255, 220] {
					white_halo_pixels += 1;
				}
			}
			assert!(
				white_halo_pixels >= 16,
				"{era} ibeam expected crisp white halo pixels around stem/serifs, got {white_halo_pixels}"
			);
		}

		// Crosshair also receives white halo pixels around its dark arms.
		let cross = load_cursor_rgba("xp", "cross").expect("xp cross should load");
		let cross_halo = apply_cursor_halo_if_needed("cross", &cross);
		let cross_white_pixels = cross
			.rgba
			.chunks_exact(4)
			.zip(cross_halo.rgba.chunks_exact(4))
			.filter(|(src, dst)| src[3] == 0 && *dst == [255, 255, 255, 220])
			.count();
		assert!(
			cross_white_pixels >= 16,
			"xp cross expected white halo pixels around dark arms, got {cross_white_pixels}"
		);
	}

	#[test]
	fn cursor_schemes_load_real_variants_from_files_json_and_fallback_cleanly() {
		assert_eq!(CursorScheme::parse("large"), CursorScheme::Large);
		assert_eq!(CursorScheme::parse("extra_large"), CursorScheme::ExtraLarge);
		assert_eq!(CursorScheme::parse("inverted"), CursorScheme::Inverted);
		assert_eq!(CursorScheme::parse("black_extra_large"), CursorScheme::BlackExtraLarge);

		for era in ["win7", "win11"] {
			let variants = list_cursor_variants(era);
			assert!(
				variants.len() >= 150,
				"{era} files.json should list all cursor variants, got {}",
				variants.len()
			);
			for scheme in CursorScheme::ALL {
				let arrow = load_cursor_rgba_for_scheme(era, "arrow", scheme)
					.unwrap_or_else(|| panic!("{era} arrow failed for scheme {:?}", scheme));
				assert!(arrow.width >= 16 && arrow.height >= 16);
				assert!(
					arrow.rgba.chunks_exact(4).any(|px| px[3] > 0),
					"{era} arrow {:?} has no visible pixels",
					scheme
				);
			}
			// Verify Large and ExtraLarge decode distinct PNGs from Normal.
			let normal = load_cursor_rgba_for_scheme(era, "arrow", CursorScheme::Normal).unwrap();
			let large = load_cursor_rgba_for_scheme(era, "arrow", CursorScheme::Large).unwrap();
			let xl = load_cursor_rgba_for_scheme(era, "arrow", CursorScheme::ExtraLarge).unwrap();
			let inv = load_cursor_rgba_for_scheme(era, "arrow", CursorScheme::Inverted).unwrap();
			assert_ne!(normal.rgba, large.rgba, "{era} large arrow should differ from normal");
			assert_ne!(large.rgba, xl.rgba, "{era} xl arrow should differ from large");
			assert_ne!(normal.rgba, inv.rgba, "{era} inverted arrow should differ from normal");
		}

		// Eras with empty or absent files.json fall back cleanly to cursors.json.
		for era in ["win31", "win9x", "nt4", "win2k", "xp", "win81", "win10"] {
			let arrow = load_cursor_rgba_for_scheme(era, "arrow", CursorScheme::ExtraLarge)
				.unwrap_or_else(|| panic!("{era} arrow should fall back cleanly"));
			assert!(arrow.width >= 16 && arrow.height >= 16);
		}
	}
}
