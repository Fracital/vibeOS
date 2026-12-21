//! Host-side Seamless Mode backend for vibeBox on Linux/XFCE (X11 EWMH).
//!
//! Provides:
//! - Multi-monitor native-resolution virtual bounds calculation (and `xrandr` parser)
//! - X11 EWMH host window discovery and WM control (`_NET_CLIENT_LIST`, `_NET_WM_NAME`,
//!   `_NET_ACTIVE_WINDOW`, `_NET_WM_STATE`, `xwininfo` geometry)
//! - Host `.desktop` shortcut scanning (`~/Desktop/*.desktop` and `/usr/share/applications/*.desktop`)
//! - Allowlisted `host-exec:<id>` launcher lookup (no shell injection)
//! - Desktop-layer takeover state machine (normal windowed <-> borderless fullscreen stacked
//!   below Linux windows via `_NET_WM_STATE_BELOW`, cleanly restoring prior bounds & chrome)
//!
//! All parsing and state-machine logic is pure so tests run headlessly with no X server required.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;

/// Window flags shared with `vibe_dev::seamless_bridge`.
pub const FLAG_VISIBLE: u32 = 1 << 0;
pub const FLAG_MINIMIZED: u32 = 1 << 1;
pub const FLAG_MAXIMIZED: u32 = 1 << 2;
pub const FLAG_FOCUSED: u32 = 1 << 3;
pub const FLAG_LINUX_HOST: u32 = 1 << 4;

/// Prefix for safe allowlisted host application shortcut launches.
pub const HOST_EXEC_PREFIX: &str = "host-exec:";

/// Virtual bounding box spanning all active monitors at native resolution.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MonitorBounds {
	pub x: i32,
	pub y: i32,
	pub width: u32,
	pub height: u32,
	pub monitor_count: usize,
}

impl Default for MonitorBounds {
	fn default() -> Self {
		Self {
			x: 0,
			y: 0,
			width: 1280,
			height: 720,
			monitor_count: 1,
		}
	}
}

/// Computes the union bounding box covering all valid `(x, y, width, height)` monitors.
/// Handles negative coordinates (e.g. a secondary monitor positioned left of or above primary).
pub fn compute_virtual_monitor_bounds(monitors: &[(i32, i32, u32, u32)]) -> MonitorBounds {
	let mut min_x = i32::MAX;
	let mut min_y = i32::MAX;
	let mut max_x = i32::MIN;
	let mut max_y = i32::MIN;
	let mut count = 0usize;

	for &(x, y, w, h) in monitors {
		if w == 0 || h == 0 {
			continue;
		}
		let right = x.saturating_add(w.min(i32::MAX as u32) as i32);
		let bottom = y.saturating_add(h.min(i32::MAX as u32) as i32);
		if x < min_x {
			min_x = x;
		}
		if y < min_y {
			min_y = y;
		}
		if right > max_x {
			max_x = right;
		}
		if bottom > max_y {
			max_y = bottom;
		}
		count += 1;
	}

	if count == 0 {
		return MonitorBounds::default();
	}

	let width = (max_x as i64 - min_x as i64).max(1) as u32;
	let height = (max_y as i64 - min_y as i64).max(1) as u32;

	MonitorBounds {
		x: min_x,
		y: min_y,
		width,
		height,
		monitor_count: count,
	}
}

/// Parses `xrandr --listmonitors` output into `(x, y, width, height)` tuples.
/// Example line: ` 0: +*DP-1 1920/527x1080/296+0+0  DP-1`
pub fn parse_xrandr_listmonitors(output: &str) -> Vec<(i32, i32, u32, u32)> {
	let mut out = Vec::new();
	for line in output.lines() {
		let trimmed = line.trim();
		if trimmed.is_empty() || trimmed.starts_with("Monitors:") {
			continue;
		}
		let parts: Vec<&str> = trimmed.split_whitespace().collect();
		if parts.len() < 3 {
			continue;
		}
		let geom = parts[2];
		if let Some(parsed) = parse_xrandr_geom(geom) {
			out.push(parsed);
		}
	}
	out
}

fn parse_xrandr_geom(geom: &str) -> Option<(i32, i32, u32, u32)> {
	let (w_part, rest) = geom.split_once('x')?;
	let width_str = w_part.split('/').next()?;
	let width: u32 = width_str.parse().ok()?;

	let (h_part, x_rest) = split_signed_offset(rest)?;
	let height_str = h_part.split('/').next()?;
	let height: u32 = height_str.parse().ok()?;

	let (x_str, y_rest) = split_signed_offset_after_sign(x_rest)?;
	let x: i32 = x_str.parse().ok()?;
	let y: i32 = y_rest.parse().ok()?;

	if width == 0 || height == 0 {
		return None;
	}
	Some((x, y, width, height))
}

fn split_signed_offset(s: &str) -> Option<(&str, &str)> {
	let idx = s.find(['+', '-'])?;
	Some((&s[..idx], &s[idx..]))
}

fn split_signed_offset_after_sign(s: &str) -> Option<(&str, &str)> {
	if s.is_empty() {
		return None;
	}
	let rest = &s[1..];
	let rel = rest.find(['+', '-'])?;
	let idx = rel + 1;
	Some((&s[..idx], &s[idx..]))
}

/// Queries live monitor geometry via `xrandr --listmonitors` when `DISPLAY` is set.
pub fn query_monitors() -> MonitorBounds {
	if std::env::var_os("DISPLAY").is_none() {
		return MonitorBounds::default();
	}
	let output = match Command::new("xrandr").arg("--listmonitors").output() {
		Ok(out) if out.status.success() => out,
		_ => return MonitorBounds::default(),
	};
	let stdout = String::from_utf8_lossy(&output.stdout);
	let monitors = parse_xrandr_listmonitors(&stdout);
	compute_virtual_monitor_bounds(&monitors)
}

/// Live host X11 window metadata discovered via EWMH.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostWindow {
	pub host_wid: u64,
	pub title: String,
	pub x: i32,
	pub y: i32,
	pub w: i32,
	pub h: i32,
	pub flags: u32,
	pub wm_class: String,
	pub window_type: String,
}

/// Parses `xprop -root _NET_CLIENT_LIST` output into window IDs.
pub fn parse_net_client_list(xprop_output: &str) -> Vec<u64> {
	let mut ids = Vec::new();
	let Some((_, rhs)) = xprop_output.split_once('#') else {
		return ids;
	};
	for token in rhs.split(',') {
		if let Some(wid) = parse_x11_window_id(token) {
			if wid != 0 {
				ids.push(wid);
			}
		}
	}
	ids
}

/// Parses `xprop -root _NET_ACTIVE_WINDOW` output into an optional window ID.
pub fn parse_net_active_window(xprop_output: &str) -> Option<u64> {
	let (_, rhs) = xprop_output.split_once('#')?;
	let first = rhs.split(',').next()?;
	let wid = parse_x11_window_id(first)?;
	if wid == 0 {
		None
	} else {
		Some(wid)
	}
}

fn parse_x11_window_id(token: &str) -> Option<u64> {
	let trimmed = token.trim();
	if trimmed.is_empty() {
		return None;
	}
	if let Some(hex) = trimmed.strip_prefix("0x").or_else(|| trimmed.strip_prefix("0X")) {
		u64::from_str_radix(hex, 16).ok()
	} else {
		trimmed.parse::<u64>().ok()
	}
}

/// Parses `xprop -id <wid> _NET_WM_NAME` (or `WM_NAME`) output into a string.
pub fn parse_net_wm_name(xprop_output: &str) -> Option<String> {
	let line = xprop_output.lines().next()?.trim();
	if line.contains("not found") || line.contains("no such atom") {
		return None;
	}
	let (_, rhs) = line.split_once('=')?;
	let trimmed = rhs.trim();
	if let Some(inner) = trimmed.strip_prefix('"').and_then(|s| s.strip_suffix('"')) {
		Some(unescape_xprop_string(inner))
	} else if !trimmed.is_empty() {
		Some(trimmed.to_string())
	} else {
		None
	}
}

fn unescape_xprop_string(s: &str) -> String {
	let mut out = String::with_capacity(s.len());
	let mut chars = s.chars();
	while let Some(ch) = chars.next() {
		if ch == '\\' {
			match chars.next() {
				Some('"') => out.push('"'),
				Some('\\') => out.push('\\'),
				Some('n') => out.push('\n'),
				Some('t') => out.push('\t'),
				Some(other) => out.push(other),
				None => out.push('\\'),
			}
		} else {
			out.push(ch);
		}
	}
	out
}

/// Parses `xprop -id <wid> _NET_WM_STATE` output into atom names.
pub fn parse_net_wm_state(xprop_output: &str) -> Vec<String> {
	let line = match xprop_output.lines().next() {
		Some(l) => l.trim(),
		None => return Vec::new(),
	};
	if line.contains("not found") || line.contains("no such atom") {
		return Vec::new();
	}
	let Some((_, rhs)) = line.split_once('=') else {
		return Vec::new();
	};
	rhs.split(',')
		.map(str::trim)
		.filter(|s| !s.is_empty())
		.map(str::to_string)
		.collect()
}

/// Parses `xwininfo -id <wid>` output into `(x, y, width, height)`.
pub fn parse_xwininfo_geometry(output: &str) -> Option<(i32, i32, i32, i32)> {
	let mut x: Option<i32> = None;
	let mut y: Option<i32> = None;
	let mut w: Option<i32> = None;
	let mut h: Option<i32> = None;

	for line in output.lines() {
		let trimmed = line.trim();
		if let Some(val) = trimmed.strip_prefix("Absolute upper-left X:") {
			x = val.trim().parse().ok();
		} else if let Some(val) = trimmed.strip_prefix("Absolute upper-left Y:") {
			y = val.trim().parse().ok();
		} else if let Some(val) = trimmed.strip_prefix("Width:") {
			w = val.trim().parse().ok();
		} else if let Some(val) = trimmed.strip_prefix("Height:") {
			h = val.trim().parse().ok();
		}
	}

	match (x, y, w, h) {
		(Some(x), Some(y), Some(w), Some(h)) if w > 0 && h > 0 => Some((x, y, w, h)),
		_ => None,
	}
}

/// Converts EWMH `_NET_WM_STATE` atoms and active flag into `FLAG_*` bitmask.
pub fn compute_host_window_flags(wm_state: &[String], is_active: bool, is_mapped: bool) -> u32 {
	let mut flags = FLAG_LINUX_HOST;
	let minimized = wm_state.iter().any(|s| s == "_NET_WM_STATE_HIDDEN");
	let max_v = wm_state.iter().any(|s| s == "_NET_WM_STATE_MAXIMIZED_VERT");
	let max_h = wm_state.iter().any(|s| s == "_NET_WM_STATE_MAXIMIZED_HORZ");

	if is_mapped && !minimized {
		flags |= FLAG_VISIBLE;
	}
	if minimized {
		flags |= FLAG_MINIMIZED;
	}
	if max_v && max_h {
		flags |= FLAG_MAXIMIZED;
	}
	if is_active {
		flags |= FLAG_FOCUSED;
	}
	flags
}

/// Returns true for desktop/panel/dock windows and our own VM window so they do not
/// appear as duplicate entries in the guest taskbar or Alt+Tab switcher.
pub fn should_exclude_host_window(
	wm_class: &str,
	window_type: &str,
	self_wid: Option<u64>,
	wid: u64,
) -> bool {
	if self_wid == Some(wid) {
		return true;
	}
	let wt = window_type.to_ascii_uppercase();
	if wt.contains("_NET_WM_WINDOW_TYPE_DESKTOP")
		|| wt.contains("_NET_WM_WINDOW_TYPE_DOCK")
		|| wt.contains("_NET_WM_WINDOW_TYPE_SPLASH")
	{
		return true;
	}
	let cls = wm_class.to_ascii_lowercase();
	cls.contains("xfce4-panel") || cls.contains("xfdesktop") || cls.contains("wrapper-2.0")
}

/// Discovers live X11 host windows via `xprop` and `xwininfo`.
/// Returns an empty list cleanly when no X server is available.
pub fn discover_x11_windows(self_wid: Option<u64>) -> Vec<HostWindow> {
	if std::env::var_os("DISPLAY").is_none() {
		return Vec::new();
	}
	let client_list_out = match run_cmd("xprop", &["-root", "_NET_CLIENT_LIST"]) {
		Some(s) => s,
		None => return Vec::new(),
	};
	let wids = parse_net_client_list(&client_list_out);
	let active_wid = run_cmd("xprop", &["-root", "_NET_ACTIVE_WINDOW"])
		.and_then(|s| parse_net_active_window(&s));

	let mut out = Vec::new();
	for wid in wids {
		let wid_hex = format!("0x{wid:x}");
		let wm_class = run_cmd("xprop", &["-id", &wid_hex, "WM_CLASS"]).unwrap_or_default();
		let window_type =
			run_cmd("xprop", &["-id", &wid_hex, "_NET_WM_WINDOW_TYPE"]).unwrap_or_default();
		if should_exclude_host_window(&wm_class, &window_type, self_wid, wid) {
			continue;
		}
		let title = run_cmd("xprop", &["-id", &wid_hex, "_NET_WM_NAME"])
			.and_then(|s| parse_net_wm_name(&s))
			.or_else(|| {
				run_cmd("xprop", &["-id", &wid_hex, "WM_NAME"])
					.and_then(|s| parse_net_wm_name(&s))
			})
			.unwrap_or_default();
		let wm_state = run_cmd("xprop", &["-id", &wid_hex, "_NET_WM_STATE"])
			.map(|s| parse_net_wm_state(&s))
			.unwrap_or_default();
		let (x, y, w, h) = run_cmd("xwininfo", &["-id", &wid_hex])
			.and_then(|s| parse_xwininfo_geometry(&s))
			.unwrap_or((0, 0, 0, 0));

		let is_active = active_wid == Some(wid);
		let flags = compute_host_window_flags(&wm_state, is_active, w > 0 && h > 0);
		out.push(HostWindow {
			host_wid: wid,
			title,
			x,
			y,
			w,
			h,
			flags,
			wm_class,
			window_type,
		});
	}
	out
}

fn run_cmd(program: &str, args: &[&str]) -> Option<String> {
	let output = Command::new(program).args(args).output().ok()?;
	if !output.status.success() {
		return None;
	}
	Some(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn exec_status(program: &str, args: &[String]) -> bool {
	if std::env::var_os("DISPLAY").is_none() {
		return false;
	}
	Command::new(program)
		.args(args)
		.status()
		.map(|s| s.success())
		.unwrap_or(false)
}

/// Brings an X11 host window to the foreground and activates it.
pub fn focus_x11_window(wid: u64) -> bool {
	let wid_hex = format!("0x{wid:x}");
	exec_status("wmctrl", &["-i".into(), "-a".into(), wid_hex])
}

/// Minimizes an X11 host window.
pub fn minimize_x11_window(wid: u64) -> bool {
	let wid_dec = wid.to_string();
	exec_status("xdotool", &["windowminimize".into(), wid_dec])
}

/// Maximizes an X11 host window.
pub fn maximize_x11_window(wid: u64) -> bool {
	let wid_hex = format!("0x{wid:x}");
	exec_status(
		"wmctrl",
		&[
			"-i".into(),
			"-r".into(),
			wid_hex,
			"-b".into(),
			"add,maximized_vert,maximized_horz".into(),
		],
	)
}

/// Restores an X11 host window from minimized or maximized state.
pub fn restore_x11_window(wid: u64) -> bool {
	let wid_hex = format!("0x{wid:x}");
	exec_status(
		"wmctrl",
		&[
			"-i".into(),
			"-r".into(),
			wid_hex.clone(),
			"-b".into(),
			"remove,maximized_vert,maximized_horz,hidden".into(),
		],
	) && exec_status("wmctrl", &["-i".into(), "-a".into(), wid_hex])
}

/// Moves and resizes an X11 host window using EWMH gravity 0.
pub fn move_resize_x11_window(wid: u64, x: i32, y: i32, w: i32, h: i32) -> bool {
	let wid_hex = format!("0x{wid:x}");
	let geom = format!("0,{x},{y},{},{}", w.max(1), h.max(1));
	exec_status("wmctrl", &["-i".into(), "-r".into(), wid_hex, "-e".into(), geom])
}

/// Closes an X11 host window cleanly via `_NET_CLOSE_WINDOW`.
pub fn close_x11_window(wid: u64) -> bool {
	let wid_hex = format!("0x{wid:x}");
	exec_status("wmctrl", &["-i".into(), "-c".into(), wid_hex])
}

/// Scanned `.desktop` application shortcut entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostShortcut {
	pub id: String,
	pub name: String,
	pub exec: String,
	pub exec_args: Vec<String>,
	pub icon: String,
	pub source_path: PathBuf,
}

/// Parses a single freedesktop `.desktop` file into a `HostShortcut`.
/// Skips non-Application entries, `NoDisplay=true`, `Hidden=true`, and entries missing `Name=` or `Exec=`.
pub fn parse_desktop_entry(contents: &str, path: &Path) -> Option<HostShortcut> {
	let mut in_main_section = false;
	let mut entry_type: Option<String> = None;
	let mut name: Option<String> = None;
	let mut exec_raw: Option<String> = None;
	let mut icon = String::new();
	let mut no_display = false;
	let mut hidden = false;

	for raw_line in contents.lines() {
		let line = raw_line.trim();
		if line.is_empty() || line.starts_with('#') {
			continue;
		}
		if line.starts_with('[') && line.ends_with(']') {
			if line == "[Desktop Entry]" {
				in_main_section = true;
			} else if in_main_section {
				// Stop at subsequent sections such as [Desktop Action NewWindow].
				break;
			} else {
				in_main_section = false;
			}
			continue;
		}
		if !in_main_section {
			continue;
		}
		let Some((key, val)) = line.split_once('=') else {
			continue;
		};
		let key = key.trim();
		let val = val.trim();
		match key {
			"Type" => entry_type = Some(val.to_string()),
			"Name" => name = Some(val.to_string()),
			"Exec" => exec_raw = Some(val.to_string()),
			"Icon" => icon = val.to_string(),
			"NoDisplay" => no_display = val.eq_ignore_ascii_case("true"),
			"Hidden" => hidden = val.eq_ignore_ascii_case("true"),
			_ => {}
		}
	}

	if no_display || hidden {
		return None;
	}
	if entry_type.as_deref() != Some("Application") {
		return None;
	}
	let name = name.filter(|s| !s.is_empty())?;
	let exec_raw = exec_raw.filter(|s| !s.is_empty())?;
	let exec_args = parse_desktop_exec_args(&exec_raw);
	if exec_args.is_empty() {
		return None;
	}
	let exec = exec_args.join(" ");
	let id = sanitize_shortcut_id(path)?;

	Some(HostShortcut {
		id,
		name,
		exec,
		exec_args,
		icon,
		source_path: path.to_path_buf(),
	})
}

/// Tokenizes a `.desktop` `Exec=` line and strips freedesktop field codes (`%u`, `%U`, `%f`, `%F`, etc.).
pub fn parse_desktop_exec_args(exec: &str) -> Vec<String> {
	let mut tokens = Vec::new();
	let mut current = String::new();
	let mut in_single = false;
	let mut in_double = false;
	let mut escaped = false;

	for ch in exec.chars() {
		if escaped {
			current.push(ch);
			escaped = false;
			continue;
		}
		if ch == '\\' && !in_single {
			escaped = true;
			continue;
		}
		if ch == '\'' && !in_double {
			in_single = !in_single;
			continue;
		}
		if ch == '"' && !in_single {
			in_double = !in_double;
			continue;
		}
		if ch.is_whitespace() && !in_single && !in_double {
			if !current.is_empty() {
				push_stripped_desktop_token(&mut tokens, std::mem::take(&mut current));
			}
			continue;
		}
		current.push(ch);
	}
	if !current.is_empty() {
		push_stripped_desktop_token(&mut tokens, current);
	}
	tokens
}

fn push_stripped_desktop_token(out: &mut Vec<String>, token: String) {
	// Drop standalone field codes like %u, %U, %f, %F, %d, %D, %n, %N, %i, %c, %k, %v, %m.
	if token.len() == 2 && token.starts_with('%') {
		let code = token.as_bytes()[1];
		if matches!(
			code,
			b'f' | b'F' | b'u' | b'U' | b'd' | b'D' | b'n' | b'N' | b'i' | b'c' | b'k' | b'v' | b'm'
		) {
			return;
		}
	}
	let cleaned = strip_inline_field_codes(&token);
	if !cleaned.is_empty() {
		out.push(cleaned);
	}
}

fn strip_inline_field_codes(token: &str) -> String {
	let mut out = String::with_capacity(token.len());
	let mut chars = token.chars().peekable();
	while let Some(ch) = chars.next() {
		if ch == '%' {
			if let Some(&next) = chars.peek() {
				if next == '%' {
					out.push('%');
					chars.next();
					continue;
				}
				if matches!(
					next,
					'f' | 'F' | 'u' | 'U' | 'd' | 'D' | 'n' | 'N' | 'i' | 'c' | 'k' | 'v' | 'm'
				) {
					chars.next();
					continue;
				}
			}
		}
		out.push(ch);
	}
	out
}

fn sanitize_shortcut_id(path: &Path) -> Option<String> {
	let stem = path.file_stem()?.to_str()?;
	let mut out = String::with_capacity(stem.len());
	let mut last_dash = false;
	for ch in stem.chars() {
		let lower = ch.to_ascii_lowercase();
		if lower.is_ascii_alphanumeric() || lower == '_' || lower == '.' {
			out.push(lower);
			last_dash = false;
		} else if !last_dash && !out.is_empty() {
			out.push('-');
			last_dash = true;
		}
	}
	let trimmed = out.trim_matches('-').to_string();
	if trimmed.is_empty() || trimmed == "." || trimmed == ".." || trimmed.contains("..") {
		None
	} else {
		Some(trimmed)
	}
}

/// Scans `~/Desktop/*.desktop` and `/usr/share/applications/*.desktop` into a deduplicated list.
/// Shortcuts in `~/Desktop` take precedence over system shortcuts with the same ID.
pub fn scan_desktop_shortcuts() -> Vec<HostShortcut> {
	let mut map: BTreeMap<String, HostShortcut> = BTreeMap::new();
	let mut dirs: Vec<PathBuf> = Vec::new();
	if let Some(home) = std::env::var_os("HOME") {
		dirs.push(PathBuf::from(home).join("Desktop"));
	}
	dirs.push(PathBuf::from("/usr/share/applications"));

	for dir in dirs {
		let Ok(entries) = std::fs::read_dir(&dir) else {
			continue;
		};
		for entry in entries.flatten() {
			let path = entry.path();
			if path.extension().and_then(|e| e.to_str()) != Some("desktop") {
				continue;
			}
			let Ok(contents) = std::fs::read_to_string(&path) else {
				continue;
			};
			if let Some(shortcut) = parse_desktop_entry(&contents, &path) {
				map.entry(shortcut.id.clone()).or_insert(shortcut);
			}
		}
	}

	map.into_values().collect()
}

/// Allowlisted registry for safe `host-exec:<id>` launches.
/// Only verified scanned `.desktop` shortcut IDs can be resolved or executed.
#[derive(Debug, Default, Clone)]
pub struct HostShortcutRegistry {
	by_id: BTreeMap<String, HostShortcut>,
}

impl HostShortcutRegistry {
	pub fn from_shortcuts(shortcuts: Vec<HostShortcut>) -> Self {
		let mut by_id = BTreeMap::new();
		for sc in shortcuts {
			by_id.insert(sc.id.clone(), sc);
		}
		Self { by_id }
	}

	pub fn scan_system() -> Self {
		Self::from_shortcuts(scan_desktop_shortcuts())
	}

	#[allow(dead_code)]
	pub fn len(&self) -> usize {
		self.by_id.len()
	}

	#[allow(dead_code)]
	pub fn is_empty(&self) -> bool {
		self.by_id.is_empty()
	}

	pub fn list(&self) -> Vec<&HostShortcut> {
		self.by_id.values().collect()
	}

	pub fn resolve_by_id(&self, id: &str) -> Option<&HostShortcut> {
		if !is_safe_shortcut_id(id) {
			return None;
		}
		self.by_id.get(id)
	}

	/// Validates a `host-exec:<id>` target string and resolves it against scanned shortcuts.
	pub fn resolve_host_exec(&self, target: &str) -> Option<&HostShortcut> {
		let id = target.strip_prefix(HOST_EXEC_PREFIX)?;
		self.resolve_by_id(id)
	}

	/// Safely launches an allowlisted `host-exec:<id>` shortcut directly without a shell.
	pub fn launch(&self, target: &str) -> Result<u32, String> {
		let sc = self
			.resolve_host_exec(target)
			.ok_or_else(|| format!("host-exec target rejected or unknown: {target}"))?;
		let (program, args) = sc
			.exec_args
			.split_first()
			.ok_or_else(|| format!("shortcut '{}' has empty exec command", sc.id))?;
		let child = Command::new(program)
			.args(args)
			.spawn()
			.map_err(|e| format!("failed to spawn '{}': {e}", sc.id))?;
		Ok(child.id())
	}
}

fn is_safe_shortcut_id(id: &str) -> bool {
	if id.is_empty() || id.len() > 128 || id == "." || id == ".." || id.contains("..") {
		return false;
	}
	id.bytes()
		.all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.')
}

/// Stacking layer for the host VM window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StackingLayer {
	Normal,
	Below,
	#[allow(dead_code)]
	Above,
}

/// Snapshot of host window geometry, chrome, and EWMH stacking state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowChromeState {
	pub bounds: MonitorBounds,
	pub decorated: bool,
	pub fullscreen: bool,
	pub maximized: bool,
	pub stacking: StackingLayer,
}

impl Default for WindowChromeState {
	fn default() -> Self {
		Self {
			bounds: MonitorBounds {
				x: 100,
				y: 80,
				width: 1024,
				height: 768,
				monitor_count: 1,
			},
			decorated: true,
			fullscreen: false,
			maximized: false,
			stacking: StackingLayer::Normal,
		}
	}
}

/// State machine toggling cleanly between normal windowed mode and full-bleed
/// borderless desktop-layer takeover (`_NET_WM_STATE_BELOW` behind Linux windows).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SeamlessTakeoverState {
	active: bool,
	saved_chrome: Option<WindowChromeState>,
	current_chrome: WindowChromeState,
}

impl SeamlessTakeoverState {
	pub fn new(initial: WindowChromeState) -> Self {
		Self {
			active: false,
			saved_chrome: None,
			current_chrome: initial,
		}
	}

	pub fn is_active(&self) -> bool {
		self.active
	}

	#[allow(dead_code)]
	pub fn saved_chrome(&self) -> Option<&WindowChromeState> {
		self.saved_chrome.as_ref()
	}

	#[allow(dead_code)]
	pub fn current_chrome(&self) -> &WindowChromeState {
		&self.current_chrome
	}

	/// Updates the tracked normal-mode window bounds while not in takeover mode.
	pub fn update_windowed_chrome(&mut self, chrome: WindowChromeState) {
		if !self.active {
			self.current_chrome = chrome;
		}
	}

	/// Enters desktop-layer takeover across all monitors at native resolution,
	/// saving the exact previous windowed bounds, decoration, and stacking state.
	pub fn enter(&mut self, monitors: MonitorBounds) -> WindowChromeState {
		if !self.active {
			self.saved_chrome = Some(self.current_chrome);
			self.active = true;
		}
		self.current_chrome = WindowChromeState {
			bounds: monitors,
			decorated: false,
			fullscreen: true,
			maximized: false,
			stacking: StackingLayer::Below,
		};
		self.current_chrome
	}

	/// Exits desktop-layer takeover and restores the exact saved bounds, chrome, and stacking.
	pub fn exit(&mut self) -> WindowChromeState {
		if self.active {
			if let Some(saved) = self.saved_chrome.take() {
				self.current_chrome = saved;
			}
			self.active = false;
		}
		self.current_chrome
	}

	/// Toggles desktop-layer takeover (`Host+L`), returning `(now_active, new_chrome_state)`.
	#[allow(dead_code)]
	pub fn toggle(&mut self, monitors: MonitorBounds) -> (bool, WindowChromeState) {
		if self.active {
			let state = self.exit();
			(false, state)
		} else {
			let state = self.enter(monitors);
			(true, state)
		}
	}

	/// Generates exact `wmctrl` argument vectors representing the current takeover state.
	#[allow(dead_code)]
	pub fn to_ewmh_commands(&self, wid: u64) -> Vec<Vec<String>> {
		let wid_hex = format!("0x{wid:x}");
		let b = self.current_chrome.bounds;
		let geom = format!("0,{},{},{},{}", b.x, b.y, b.width, b.height);

		if self.active {
			vec![
				vec![
					"-i".into(),
					"-r".into(),
					wid_hex.clone(),
					"-b".into(),
					"add,fullscreen,below".into(),
				],
				vec!["-i".into(), "-r".into(), wid_hex, "-e".into(), geom],
			]
		} else {
			let mut cmds = vec![
				vec![
					"-i".into(),
					"-r".into(),
					wid_hex.clone(),
					"-b".into(),
					"remove,fullscreen,below".into(),
				],
				vec!["-i".into(), "-r".into(), wid_hex.clone(), "-e".into(), geom],
			];
			if self.current_chrome.maximized {
				cmds.push(vec![
					"-i".into(),
					"-r".into(),
					wid_hex,
					"-b".into(),
					"add,maximized_vert,maximized_horz".into(),
				]);
			}
			cmds
		}
	}

	/// Applies the current takeover state to the live X11 window `wid` via `wmctrl`.
	#[allow(dead_code)]
	pub fn apply_to_x11(&self, wid: u64) -> bool {
		let mut ok = true;
		for args in self.to_ewmh_commands(wid) {
			if !exec_status("wmctrl", &args) {
				ok = false;
			}
		}
		ok
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn virtual_monitor_bounds_single_and_multi_with_negative_offsets() {
		let single = compute_virtual_monitor_bounds(&[(0, 0, 1920, 1080)]);
		assert_eq!(
			single,
			MonitorBounds {
				x: 0,
				y: 0,
				width: 1920,
				height: 1080,
				monitor_count: 1,
			}
		);

		let dual = compute_virtual_monitor_bounds(&[
			(-1920, 0, 1920, 1080),
			(0, -120, 2560, 1440),
		]);
		assert_eq!(
			dual,
			MonitorBounds {
				x: -1920,
				y: -120,
				width: 4480,
				height: 1440,
				monitor_count: 2,
			}
		);

		let empty = compute_virtual_monitor_bounds(&[(0, 0, 0, 1080)]);
		assert_eq!(empty, MonitorBounds::default());
	}

	#[test]
	fn xrandr_listmonitors_parser_handles_vnc_and_dual_head() {
		let sample = "\
Monitors: 2
 0: +*DP-1 1920/527x1080/296+0+0  DP-1
 1: +HDMI-1 1280/376x1024/301-1280+56  HDMI-1
";
		let parsed = parse_xrandr_listmonitors(sample);
		assert_eq!(parsed, vec![(0, 0, 1920, 1080), (-1280, 56, 1280, 1024)]);
		let bounds = compute_virtual_monitor_bounds(&parsed);
		assert_eq!(bounds.x, -1280);
		assert_eq!(bounds.y, 0);
		assert_eq!(bounds.width, 3200);
		assert_eq!(bounds.height, 1080);
		assert_eq!(bounds.monitor_count, 2);
	}

	#[test]
	fn ewmh_parsers_extract_client_list_active_name_state_and_geometry() {
		let clients = parse_net_client_list("_NET_CLIENT_LIST(WINDOW): window id # 0x2a00003, 0x3200007, 0x0");
		assert_eq!(clients, vec![0x2a00003, 0x3200007]);

		assert_eq!(
			parse_net_active_window("_NET_ACTIVE_WINDOW(WINDOW): window id # 0x3200007"),
			Some(0x3200007)
		);
		assert_eq!(
			parse_net_active_window("_NET_ACTIVE_WINDOW(WINDOW): window id # 0x0"),
			None
		);

		assert_eq!(
			parse_net_wm_name(r#"_NET_WM_NAME(UTF8_STRING) = "Mozilla \"Firefox\" \\ Dev""#),
			Some(r#"Mozilla "Firefox" \ Dev"#.to_string())
		);
		assert_eq!(parse_net_wm_name("_NET_WM_NAME:  not found."), None);

		let state = parse_net_wm_state(
			"_NET_WM_STATE(ATOM) = _NET_WM_STATE_MAXIMIZED_VERT, _NET_WM_STATE_MAXIMIZED_HORZ, _NET_WM_STATE_FOCUSED",
		);
		let flags = compute_host_window_flags(&state, true, true);
		assert_ne!(flags & FLAG_LINUX_HOST, 0);
		assert_ne!(flags & FLAG_VISIBLE, 0);
		assert_ne!(flags & FLAG_MAXIMIZED, 0);
		assert_ne!(flags & FLAG_FOCUSED, 0);
		assert_eq!(flags & FLAG_MINIMIZED, 0);

		let min_state = parse_net_wm_state("_NET_WM_STATE(ATOM) = _NET_WM_STATE_HIDDEN");
		let min_flags = compute_host_window_flags(&min_state, false, true);
		assert_eq!(min_flags & FLAG_VISIBLE, 0);
		assert_ne!(min_flags & FLAG_MINIMIZED, 0);

		let wininfo = "\
xwininfo: Window id: 0x3200007 \"Terminal\"

  Absolute upper-left X:  140
  Absolute upper-left Y:  92
  Relative upper-left X:  1
  Relative upper-left Y:  28
  Width: 960
  Height: 600
";
		assert_eq!(parse_xwininfo_geometry(wininfo), Some((140, 92, 960, 600)));

		assert!(should_exclude_host_window("xfce4-panel", "", None, 0x1));
		assert!(should_exclude_host_window("app", "_NET_WM_WINDOW_TYPE_DOCK", None, 0x2));
		assert!(should_exclude_host_window("vibebox", "_NET_WM_WINDOW_TYPE_NORMAL", Some(0x99), 0x99));
		assert!(!should_exclude_host_window("firefox", "_NET_WM_WINDOW_TYPE_NORMAL", Some(0x99), 0x42));
	}

	#[test]
	fn desktop_entry_parser_strips_field_codes_and_skips_hidden_or_nodisplay() {
		let firefox = "\
[Desktop Entry]
Type=Application
Name=Firefox Web Browser
Exec=firefox --new-window %u
Icon=firefox
Categories=Network;WebBrowser;

[Desktop Action new-private-window]
Name=New Private Window
Exec=firefox --private-window
";
		let sc = parse_desktop_entry(firefox, Path::new("/usr/share/applications/Firefox.desktop"))
			.expect("valid desktop entry");
		assert_eq!(sc.id, "firefox");
		assert_eq!(sc.name, "Firefox Web Browser");
		assert_eq!(sc.exec_args, vec!["firefox", "--new-window"]);
		assert_eq!(sc.exec, "firefox --new-window");
		assert_eq!(sc.icon, "firefox");

		let quoted = "\
[Desktop Entry]
Type=Application
Name=My Tool
Exec=\"/opt/My Tool/bin/tool\" --flag=100%% %F
";
		let sc_q = parse_desktop_entry(quoted, Path::new("/home/dev/Desktop/My Tool.desktop"))
			.expect("quoted desktop entry");
		assert_eq!(sc_q.id, "my-tool");
		assert_eq!(sc_q.exec_args, vec!["/opt/My Tool/bin/tool", "--flag=100%"]);

		let nodisplay = "\
[Desktop Entry]
Type=Application
Name=Internal Helper
Exec=/usr/lib/helper
NoDisplay=true
";
		assert!(parse_desktop_entry(nodisplay, Path::new("/tmp/helper.desktop")).is_none());

		let hidden = "\
[Desktop Entry]
Type=Application
Name=Hidden App
Exec=/usr/bin/hidden
Hidden=true
";
		assert!(parse_desktop_entry(hidden, Path::new("/tmp/hidden.desktop")).is_none());

		let link = "\
[Desktop Entry]
Type=Link
Name=Docs
URL=https://example.com
";
		assert!(parse_desktop_entry(link, Path::new("/tmp/docs.desktop")).is_none());
	}

	#[test]
	fn host_exec_registry_enforces_allowlist_and_blocks_injection() {
		let sc = parse_desktop_entry(
			"[Desktop Entry]\nType=Application\nName=Term\nExec=xfce4-terminal %f\nIcon=terminal\n",
			Path::new("/usr/share/applications/xfce4-terminal.desktop"),
		)
		.unwrap();
		let registry = HostShortcutRegistry::from_shortcuts(vec![sc]);

		assert!(registry.resolve_host_exec("host-exec:xfce4-terminal").is_some());
		assert!(registry.resolve_host_exec("xfce4-terminal").is_none());
		assert!(registry.resolve_host_exec("host-exec:unknown").is_none());
		assert!(registry.resolve_host_exec("host-exec:../etc/passwd").is_none());
		assert!(registry.resolve_host_exec("host-exec:term;rm -rf /").is_none());
		assert!(registry.resolve_host_exec("host-exec:term$(whoami)").is_none());
		assert!(registry.launch("host-exec:term;id").is_err());
	}

	#[test]
	fn takeover_state_machine_roundtrips_bounds_chrome_and_stacking() {
		let initial = WindowChromeState {
			bounds: MonitorBounds {
				x: 120,
				y: 90,
				width: 1024,
				height: 768,
				monitor_count: 1,
			},
			decorated: true,
			fullscreen: false,
			maximized: false,
			stacking: StackingLayer::Normal,
		};
		let monitors = MonitorBounds {
			x: -1920,
			y: 0,
			width: 3840,
			height: 1080,
			monitor_count: 2,
		};

		let mut sm = SeamlessTakeoverState::new(initial);
		assert!(!sm.is_active());
		assert!(sm.saved_chrome().is_none());

		let (now_active, entered) = sm.toggle(monitors);
		assert!(now_active);
		assert!(sm.is_active());
		assert_eq!(entered.bounds, monitors);
		assert!(!entered.decorated);
		assert!(entered.fullscreen);
		assert_eq!(entered.stacking, StackingLayer::Below);
		assert_eq!(sm.saved_chrome(), Some(&initial));

		let enter_cmds = sm.to_ewmh_commands(0x2200001);
		assert!(enter_cmds[0].contains(&"add,fullscreen,below".to_string()));
		assert!(enter_cmds[1].contains(&"0,-1920,0,3840,1080".to_string()));

		// Repeated enter preserves the original windowed snapshot.
		let _ = sm.enter(monitors);
		assert_eq!(sm.saved_chrome(), Some(&initial));

		let (now_active_after, exited) = sm.toggle(monitors);
		assert!(!now_active_after);
		assert!(!sm.is_active());
		assert_eq!(exited, initial);
		assert!(sm.saved_chrome().is_none());

		let exit_cmds = sm.to_ewmh_commands(0x2200001);
		assert!(exit_cmds[0].contains(&"remove,fullscreen,below".to_string()));
		assert!(exit_cmds[1].contains(&"0,120,90,1024,768".to_string()));
	}
}
