//! Zero-emulation 100% Rust Windows desktop engine for `vibe-wasm`.
//!
//! Backed directly by `vibe-win` (`NativeWindowsSession`, `dwm_exact`,
//! `explorer_hot`, and `cmd_conhost_exact`) so browser clients can instantiate
//! and interact with native Rust Windows desktops in WASM without any x86
//! emulator or Microsoft `.exe`/`.dll` binaries.

use vibe_win::cmd_conhost_exact::CmdRuntime;
use vibe_win::dwm_exact::{
	BlurScratch, ButtonState, CaptionButtonStates, DwmStyle, FrameMetrics, Rect, Rgba8, Surface,
	WindowFrameSpec, render_window_frame,
};
use vibe_win::explorer_hot::{ExplorerEdition, Rect as HotRect, StartHotController};
use vibe_win::native_win_host::{NativeWindowsSession, WindowsEdition};

const DEFAULT_WIDTH: u32 = 1024;
const DEFAULT_HEIGHT: u32 = 768;
const MIN_DIM: u32 = 320;
const MAX_DIM: u32 = 2560;

/// Resolves a numeric edition ID to a `WindowsEdition`.
pub fn edition_from_id(id: u32) -> WindowsEdition {
	match id {
		0 => WindowsEdition::Win31,
		1 => WindowsEdition::Win95,
		2 => WindowsEdition::Win98,
		3 => WindowsEdition::WinMe,
		4 => WindowsEdition::WinNt4,
		5 => WindowsEdition::Win2000,
		6 => WindowsEdition::WinXp,
		7 => WindowsEdition::WinVista,
		8 => WindowsEdition::Win7,
		9 => WindowsEdition::Win8,
		10 => WindowsEdition::Win81,
		11 => WindowsEdition::Win10,
		12 => WindowsEdition::Win11,
		_ => WindowsEdition::Win10,
	}
}

/// Resolves a preset key, OS family, or display title to a `WindowsEdition`.
pub fn edition_from_name(name: &str) -> WindowsEdition {
	let lower = name.to_ascii_lowercase();
	if lower.contains("win101")
		|| lower.contains("windows 1.")
		|| lower.contains("win203")
		|| lower.contains("windows 2.")
		|| lower.contains("win30")
		|| lower.contains("win31")
		|| lower.contains("windows 3.")
	{
		WindowsEdition::Win31
	} else if lower.contains("win95") || lower.contains("windows 95") {
		WindowsEdition::Win95
	} else if lower.contains("win98") || lower.contains("windows 98") {
		WindowsEdition::Win98
	} else if lower.contains("winme") || lower.contains("windows me") {
		WindowsEdition::WinMe
	} else if lower.contains("winnt4") || lower.contains("winnt3") || lower.contains("windows nt") {
		WindowsEdition::WinNt4
	} else if lower.contains("win2k") || lower.contains("windows 2000") {
		WindowsEdition::Win2000
	} else if lower.contains("winxp") || lower.contains("windows xp") {
		WindowsEdition::WinXp
	} else if lower.contains("vista") {
		WindowsEdition::WinVista
	} else if lower.contains("tiny7") || lower.contains("win7") || lower.contains("windows 7") {
		WindowsEdition::Win7
	} else if lower.contains("tiny81") || lower.contains("win81") || lower.contains("windows 8.1") {
		WindowsEdition::Win81
	} else if lower.contains("win8") || lower.contains("windows 8") {
		WindowsEdition::Win8
	} else if lower.contains("tiny11") || lower.contains("win11") || lower.contains("windows 11") {
		WindowsEdition::Win11
	} else {
		WindowsEdition::Win10
	}
}

fn dwm_style_for_edition(edition: WindowsEdition) -> DwmStyle {
	match edition {
		WindowsEdition::WinVista | WindowsEdition::Win7 => DwmStyle::AeroGlass7,
		WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win10 => DwmStyle::Acrylic10,
		WindowsEdition::Win11 => DwmStyle::Mica11,
		_ => DwmStyle::Classic,
	}
}

fn explorer_edition_for(edition: WindowsEdition) -> Option<ExplorerEdition> {
	match edition {
		WindowsEdition::Win7 => Some(ExplorerEdition::Win7),
		WindowsEdition::Win8 | WindowsEdition::Win81 => Some(ExplorerEdition::Win81),
		WindowsEdition::Win10 => Some(ExplorerEdition::Win10),
		WindowsEdition::Win11 => Some(ExplorerEdition::Win11),
		_ => None,
	}
}

fn taskbar_height_for(edition: WindowsEdition) -> i32 {
	match edition {
		WindowsEdition::Win31 => 0,
		WindowsEdition::Win95
		| WindowsEdition::Win98
		| WindowsEdition::WinMe
		| WindowsEdition::WinNt4
		| WindowsEdition::Win2000 => 28,
		WindowsEdition::WinXp => 30,
		WindowsEdition::WinVista | WindowsEdition::Win7 | WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win10 => 40,
		WindowsEdition::Win11 => 48,
	}
}

fn build_wallpaper(edition: WindowsEdition, width: u32, height: u32) -> Surface {
	match edition {
		WindowsEdition::WinVista | WindowsEdition::Win7 => Surface::win7_harmony_wallpaper(width, height),
		WindowsEdition::Win31 => Surface::new(width, height, Rgba8::new(0xC0, 0xC0, 0xC0, 0xFF)),
		WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinMe | WindowsEdition::WinNt4 => {
			Surface::new(width, height, Rgba8::new(0x00, 0x80, 0x80, 0xFF))
		}
		WindowsEdition::Win2000 => Surface::new(width, height, Rgba8::new(0x3A, 0x6E, 0xA5, 0xFF)),
		WindowsEdition::WinXp => {
			let mut surf = Surface::new(width, height, Rgba8::new(0x3A, 0x7A, 0xD8, 0xFF));
			let h = height.max(1) as f32;
			for y in 0..height {
				let t = y as f32 / h;
				let col = if t < 0.56 {
					Rgba8::new(0x28, 0x6E, 0xD4, 0xFF).lerp(Rgba8::new(0x88, 0xBC, 0xF2, 0xFF), t / 0.56)
				} else {
					let g = (t - 0.56) / 0.44;
					Rgba8::new(0x52, 0x9C, 0x2E, 0xFF).lerp(Rgba8::new(0x2F, 0x6E, 0x1A, 0xFF), g)
				};
				surf.fill_rect(Rect::new(0, y as i32, width as i32, 1), col);
			}
			surf
		}
		WindowsEdition::Win8 | WindowsEdition::Win81 => {
			let mut surf = Surface::new(width, height, Rgba8::new(0x0E, 0x5A, 0x9A, 0xFF));
			let h = height.max(1) as f32;
			for y in 0..height {
				let t = y as f32 / h;
				let col = Rgba8::new(0x0B, 0x4F, 0x8A, 0xFF).lerp(Rgba8::new(0x1C, 0x8C, 0xB8, 0xFF), t);
				surf.fill_rect(Rect::new(0, y as i32, width as i32, 1), col);
			}
			surf
		}
		WindowsEdition::Win10 => {
			let mut surf = Surface::new(width, height, Rgba8::new(0x00, 0x42, 0x75, 0xFF));
			let h = height.max(1) as f32;
			for y in 0..height {
				let t = y as f32 / h;
				let col = Rgba8::new(0x00, 0x2C, 0x54, 0xFF).lerp(Rgba8::new(0x00, 0x6E, 0xB8, 0xFF), t);
				surf.fill_rect(Rect::new(0, y as i32, width as i32, 1), col);
			}
			surf
		}
		WindowsEdition::Win11 => {
			let mut surf = Surface::new(width, height, Rgba8::new(0x0E, 0x35, 0x6B, 0xFF));
			let h = height.max(1) as f32;
			for y in 0..height {
				let t = y as f32 / h;
				let col = Rgba8::new(0x0A, 0x23, 0x4E, 0xFF).lerp(Rgba8::new(0x28, 0x78, 0xD8, 0xFF), t);
				surf.fill_rect(Rect::new(0, y as i32, width as i32, 1), col);
			}
			surf
		}
	}
}

#[derive(Clone)]
struct NativeWasmWindow {
	id: u32,
	title: String,
	exe: String,
	bounds: Rect,
	maximized: bool,
	minimized: bool,
	is_console: bool,
	lines: Vec<String>,
}

/// Self-contained 100% Rust Windows desktop host exposed over the `vibe-wasm` C ABI.
pub struct NativeWinWasm {
	edition: WindowsEdition,
	dwm_style: DwmStyle,
	session: NativeWindowsSession,
	cmd: CmdRuntime,
	start_ctrl: Option<StartHotController>,
	width: u32,
	height: u32,
	wallpaper: Surface,
	framebuffer: Surface,
	blur_scratch: BlurScratch,
	windows: Vec<NativeWasmWindow>,
	next_win_id: u32,
	active_win_id: Option<u32>,
	dragging: Option<(u32, i32, i32)>,
	pointer_x: i32,
	pointer_y: i32,
	buttons: u8,
	start_open: bool,
	cmd_input: String,
	shift_held: bool,
	dirty: bool,
	frame_count: u64,
	elapsed_ms: f64,
	status_json: String,
}

impl NativeWinWasm {
	pub fn new(edition: WindowsEdition, width: u32, height: u32) -> Self {
		let w = width.clamp(MIN_DIM, MAX_DIM);
		let h = height.clamp(MIN_DIM, MAX_DIM);
		let session = NativeWindowsSession::boot(edition);
		let dwm_style = dwm_style_for_edition(edition);
		let tb_h = taskbar_height_for(edition);
		let start_hot_rect = HotRect::new(4, (h as i32 - tb_h + 4).max(0), 68, (tb_h - 8).max(20));
		let start_ctrl = explorer_edition_for(edition)
			.map(|ed| StartHotController::new(ed, w as i32, h as i32, tb_h, start_hot_rect, 96));
		let wallpaper = build_wallpaper(edition, w, h);
		let framebuffer = wallpaper.clone();
		let summary = session.session_summary();
		let (maj, min, build) = edition.version_tuple();

		let mut host = Self {
			edition,
			dwm_style,
			session,
			cmd: CmdRuntime::new(),
			start_ctrl,
			width: w,
			height: h,
			wallpaper,
			framebuffer,
			blur_scratch: BlurScratch::new(),
			windows: Vec::new(),
			next_win_id: 1,
			active_win_id: None,
			dragging: None,
			pointer_x: (w / 2) as i32,
			pointer_y: (h / 2) as i32,
			buttons: 0,
			start_open: false,
			cmd_input: String::new(),
			shift_held: false,
			dirty: true,
			frame_count: 0,
			elapsed_ms: 0.0,
			status_json: String::new(),
		};

		let welcome_lines = vec![
			format!("{} [Version {}.{}.{}]", edition.display_name(), maj, min, build),
			"vibeDOS Native (100% Rust, 0% MS EXE) via vibe-win WASM".to_string(),
			format!(
				"Native DLLs: {} | Native EXEs: {} | Boot processes: {}",
				summary.registered_dll_count, summary.registered_exe_count, summary.active_processes
			),
			"Type a command (ver, dir, echo, help, exit) and press Enter.".to_string(),
			String::new(),
		];
		host.open_window("Command Prompt", "cmd.exe", 72, 64, 580, 340, true, welcome_lines);
		host.render_internal();
		host
	}

	fn open_window(
		&mut self,
		title: &str,
		exe: &str,
		x: i32,
		y: i32,
		w: i32,
		h: i32,
		is_console: bool,
		lines: Vec<String>,
	) -> u32 {
		let id = self.next_win_id;
		self.next_win_id += 1;
		let max_w = (self.width as i32 - 32).max(240);
		let max_h = (self.height as i32 - taskbar_height_for(self.edition) - 32).max(160);
		let win = NativeWasmWindow {
			id,
			title: title.to_string(),
			exe: exe.to_string(),
			bounds: Rect::new(
				x.clamp(8, (self.width as i32 - 120).max(8)),
				y.clamp(8, (self.height as i32 - 120).max(8)),
				w.min(max_w),
				h.min(max_h),
			),
			maximized: false,
			minimized: false,
			is_console,
			lines,
		};
		self.windows.push(win);
		self.active_win_id = Some(id);
		self.dirty = true;
		id
	}

	pub fn resize(&mut self, width: u32, height: u32) {
		let w = width.clamp(MIN_DIM, MAX_DIM);
		let h = height.clamp(MIN_DIM, MAX_DIM);
		if w == self.width && h == self.height {
			return;
		}
		self.width = w;
		self.height = h;
		self.wallpaper = build_wallpaper(self.edition, w, h);
		self.framebuffer = self.wallpaper.clone();
		self.dirty = true;
	}

	pub fn launch(&mut self, cmd_line: &str) -> i32 {
		let trimmed = cmd_line.trim();
		if trimmed.is_empty() {
			return -1;
		}
		let outcome = self.session.launch(trimmed);
		let lower = trimmed.to_ascii_lowercase();
		let title = if lower.contains("cmd") {
			"Command Prompt"
		} else if lower.contains("notepad") {
			"Untitled - Notepad"
		} else if lower.contains("taskmgr") {
			"Task Manager"
		} else if lower.contains("explorer") {
			"File Explorer"
		} else {
			trimmed
		};
		let is_console = lower.contains("cmd");
		let offset = (self.windows.len() as i32 % 5) * 28;
		let lines = vec![
			format!("Launched natively via vibe-win: {}", outcome.executable_name),
			format!(
				"PID: {} | Handler: {}",
				outcome.pid,
				outcome.rust_handler.unwrap_or("vibe_win::native")
			),
		];
		self.open_window(title, &outcome.executable_name, 96 + offset, 84 + offset, 540, 320, is_console, lines);
		outcome.pid as i32
	}

	pub fn handle_mouse(&mut self, x: i32, y: i32, buttons: u32) -> bool {
		let prev_buttons = self.buttons;
		let next_buttons = (buttons & 7) as u8;
		self.pointer_x = x.clamp(0, self.width as i32 - 1);
		self.pointer_y = y.clamp(0, self.height as i32 - 1);
		self.buttons = next_buttons;

		let left_down = (next_buttons & 1) != 0;
		let left_pressed = left_down && (prev_buttons & 1) == 0;
		let left_released = !left_down && (prev_buttons & 1) != 0;

		if left_released && self.dragging.is_some() {
			self.dragging = None;
			self.dirty = true;
		}

		if left_down {
			if let Some((win_id, ox, oy)) = self.dragging {
				if let Some(win) = self.windows.iter_mut().find(|w| w.id == win_id) {
					let nx = (self.pointer_x - ox).clamp(0, (self.width as i32 - 64).max(0));
					let ny = (self.pointer_y - oy).clamp(0, (self.height as i32 - 48).max(0));
					if win.bounds.x != nx || win.bounds.y != ny {
						win.bounds.x = nx;
						win.bounds.y = ny;
						self.dirty = true;
					}
				}
				return self.dirty;
			}
		}

		if left_pressed {
			let tb_h = taskbar_height_for(self.edition);
			let tb_y = self.height as i32 - tb_h;
			// Start button hit test.
			if tb_h > 0 && self.pointer_y >= tb_y {
				let start_rect = self.start_button_rect(tb_y, tb_h);
				if rect_contains(start_rect, self.pointer_x, self.pointer_y) {
					self.start_open = !self.start_open;
					if let Some(ctrl) = self.start_ctrl.as_mut() {
						ctrl.toggle();
					}
					self.dirty = true;
					return true;
				}
				// Taskbar window buttons.
				let mut bx = start_rect.x + start_rect.w + 8;
				for i in 0..self.windows.len() {
					let r = Rect::new(bx, tb_y + 4, 144, (tb_h - 8).max(16));
					if rect_contains(r, self.pointer_x, self.pointer_y) {
						let id = self.windows[i].id;
						self.windows[i].minimized = false;
						self.active_win_id = Some(id);
						self.start_open = false;
						self.dirty = true;
						return true;
					}
					bx += 150;
				}
				self.start_open = false;
				self.dirty = true;
				return true;
			}

			// Start menu item click when open.
			if self.start_open {
				let menu_rect = self.start_menu_rect(tb_y);
				if rect_contains(menu_rect, self.pointer_x, self.pointer_y) {
					let rel_y = self.pointer_y - menu_rect.y - 36;
					if rel_y >= 0 {
						let idx = rel_y / 28;
						match idx {
							0 => {
								self.launch("cmd.exe");
							}
							1 => {
								self.launch("notepad.exe");
							}
							2 => {
								self.launch("explorer.exe");
							}
							3 => {
								self.launch("taskmgr.exe");
							}
							_ => {}
						}
					}
					self.start_open = false;
					self.dirty = true;
					return true;
				}
				self.start_open = false;
				self.dirty = true;
			}

			// Top-most window hit test.
			let mut hit_idx: Option<usize> = None;
			for i in (0..self.windows.len()).rev() {
				if self.windows[i].minimized {
					continue;
				}
				let bounds = self.effective_bounds(&self.windows[i]);
				if rect_contains(bounds, self.pointer_x, self.pointer_y) {
					hit_idx = Some(i);
					break;
				}
			}

			if let Some(idx) = hit_idx {
				let win = self.windows.remove(idx);
				let bounds = self.effective_bounds(&win);
				let metrics = FrameMetrics::for_style(self.dwm_style, bounds, win.maximized);
				let id = win.id;
				if rect_contains(metrics.close_btn, self.pointer_x, self.pointer_y) {
					self.active_win_id = self.windows.last().map(|w| w.id);
					self.dirty = true;
					return true;
				}
				let mut win = win;
				if rect_contains(metrics.min_btn, self.pointer_x, self.pointer_y) {
					win.minimized = true;
					self.windows.push(win);
					self.active_win_id = self.windows.iter().rev().find(|w| !w.minimized).map(|w| w.id);
					self.dirty = true;
					return true;
				}
				if rect_contains(metrics.max_btn, self.pointer_x, self.pointer_y) {
					win.maximized = !win.maximized;
					self.windows.push(win);
					self.active_win_id = Some(id);
					self.dirty = true;
					return true;
				}
				let title_rect = Rect::new(bounds.x, bounds.y, bounds.w, metrics.titlebar_height as i32);
				if !win.maximized && rect_contains(title_rect, self.pointer_x, self.pointer_y) {
					self.dragging = Some((id, self.pointer_x - bounds.x, self.pointer_y - bounds.y));
				}
				self.windows.push(win);
				self.active_win_id = Some(id);
				self.dirty = true;
				return true;
			}
		}

		self.dirty
	}

	pub fn handle_key(&mut self, scancode: u32, pressed: bool) -> bool {
		let code = scancode & 0xFF;
		// Shift tracking (Left 0x2A, Right 0x36).
		if code == 0x2A || code == 0x36 {
			self.shift_held = pressed;
			return false;
		}
		if !pressed {
			return false;
		}
		// Escape closes Start menu.
		if code == 0x01 && self.start_open {
			self.start_open = false;
			self.dirty = true;
			return true;
		}
		// Left/Right Windows key (0xE05B / 0xE05C) toggles Start menu.
		if scancode == 0xE05B || scancode == 0xE05C {
			self.start_open = !self.start_open;
			self.dirty = true;
			return true;
		}
		// Route typing to active console window if present.
		let active_id = self.active_win_id;
		let is_console = active_id
			.and_then(|id| self.windows.iter().find(|w| w.id == id && !w.minimized))
			.map(|w| w.is_console)
			.unwrap_or(false);
		if !is_console {
			return false;
		}
		if code == 0x0E {
			// Backspace.
			if self.cmd_input.pop().is_some() {
				self.dirty = true;
			}
			return self.dirty;
		}
		if code == 0x1C {
			// Enter: run command through vibe_win::cmd_conhost_exact::CmdRuntime.
			let line = std::mem::take(&mut self.cmd_input);
			let trimmed = line.trim();
			let mut out_lines = Vec::new();
			out_lines.push(format!("C:\\Users\\vibeOS>{}", line));
			if trimmed.eq_ignore_ascii_case("cls") {
				if let Some(id) = active_id {
					if let Some(w) = self.windows.iter_mut().find(|w| w.id == id) {
						w.lines.clear();
					}
				}
				self.dirty = true;
				return true;
			}
			if !trimmed.is_empty() {
				let res = self.cmd.run_batch(trimmed, "C:\\Users\\vibeOS\\interactive.cmd", &[]);
				for l in res.stdout.lines() {
					out_lines.push(l.to_string());
				}
				for l in res.stderr.lines() {
					out_lines.push(l.to_string());
				}
			}
			if let Some(id) = active_id {
				if let Some(w) = self.windows.iter_mut().find(|w| w.id == id) {
					w.lines.extend(out_lines);
					if w.lines.len() > 24 {
						let drain = w.lines.len() - 24;
						w.lines.drain(0..drain);
					}
				}
			}
			self.dirty = true;
			return true;
		}
		if let Some(ch) = scancode_to_ascii(code as u8, self.shift_held) {
			self.cmd_input.push(ch);
			self.dirty = true;
			return true;
		}
		false
	}

	pub fn tick(&mut self, dt_ms: f64) -> bool {
		if dt_ms > 0.0 && dt_ms.is_finite() {
			self.elapsed_ms += dt_ms;
		}
		self.dirty
	}

	fn effective_bounds(&self, win: &NativeWasmWindow) -> Rect {
		if win.maximized {
			let tb_h = taskbar_height_for(self.edition);
			Rect::new(0, 0, self.width as i32, (self.height as i32 - tb_h).max(120))
		} else {
			win.bounds
		}
	}

	fn start_button_rect(&self, tb_y: i32, tb_h: i32) -> Rect {
		if matches!(self.edition, WindowsEdition::Win11) {
			let cx = (self.width as i32 / 2) - 96;
			Rect::new(cx.max(8), tb_y + 6, 36, (tb_h - 12).max(20))
		} else {
			Rect::new(4, tb_y + 4, 68, (tb_h - 8).max(20))
		}
	}

	fn start_menu_rect(&self, tb_y: i32) -> Rect {
		let menu_w = 240;
		let menu_h = 180;
		let x = if matches!(self.edition, WindowsEdition::Win11) {
			((self.width as i32 - menu_w) / 2).max(8)
		} else {
			4
		};
		Rect::new(x, (tb_y - menu_h - 4).max(8), menu_w, menu_h)
	}

	pub fn render_internal(&mut self) {
		self.framebuffer.pixels.copy_from_slice(&self.wallpaper.pixels);

		// Render windows back-to-front using vibe-win::dwm_exact::render_window_frame.
		let active_id = self.active_win_id;
		let win_count = self.windows.len();
		for idx in 0..win_count {
			if self.windows[idx].minimized {
				continue;
			}
			let win = self.windows[idx].clone();
			let bounds = self.effective_bounds(&win);
			let active = active_id == Some(win.id);
			let mut spec = match self.dwm_style {
				DwmStyle::AeroGlass7 => WindowFrameSpec::win7_default(bounds, active),
				DwmStyle::Acrylic10 => WindowFrameSpec::win10_acrylic(bounds, active, false),
				DwmStyle::Mica11 => WindowFrameSpec::win11_mica(bounds, active, false),
				DwmStyle::Classic => WindowFrameSpec::win7_default(bounds, active),
			};
			spec.maximized = win.maximized;
			spec.buttons = CaptionButtonStates {
				minimize: ButtonState::Normal,
				maximize: ButtonState::Normal,
				close: ButtonState::Normal,
			};
			spec.title_width = (win.title.len() as u32 * 8).max(64);
			let metrics = render_window_frame(
				self.dwm_style,
				&self.wallpaper,
				&mut self.framebuffer,
				&spec,
				None,
				&mut self.blur_scratch,
			);
			// Draw window title.
			let title_col = match self.dwm_style {
				DwmStyle::Classic => Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
				_ => Rgba8::new(0x10, 0x18, 0x24, 0xFF),
			};
			draw_text(
				&mut self.framebuffer,
				bounds.x + metrics.border_left as i32 + 8,
				bounds.y + ((metrics.titlebar_height as i32 - 8) / 2).max(4),
				&win.title,
				title_col,
			);
			// Draw client area.
			let cr = metrics.client_rect;
			if cr.w > 0 && cr.h > 0 {
				let bg = if win.is_console {
					Rgba8::new(0x0C, 0x0C, 0x0C, 0xFF)
				} else {
					Rgba8::new(0xFA, 0xFA, 0xFA, 0xFF)
				};
				let fg = if win.is_console {
					Rgba8::new(0xDC, 0xDC, 0xDC, 0xFF)
				} else {
					Rgba8::new(0x18, 0x18, 0x18, 0xFF)
				};
				self.framebuffer.fill_rect(cr, bg);
				let mut ty = cr.y + 8;
				for line in &win.lines {
					if ty + 10 >= cr.y + cr.h {
						break;
					}
					draw_text(&mut self.framebuffer, cr.x + 8, ty, line, fg);
					ty += 12;
				}
				if win.is_console && ty + 10 < cr.y + cr.h {
					let prompt = format!("C:\\Users\\vibeOS>{}_", self.cmd_input);
					draw_text(&mut self.framebuffer, cr.x + 8, ty, &prompt, Rgba8::new(0xF0, 0xF0, 0xF0, 0xFF));
				}
			}
		}

		// Render taskbar.
		let tb_h = taskbar_height_for(self.edition);
		if tb_h > 0 {
			let tb_y = self.height as i32 - tb_h;
			let tb_bg = match self.edition {
				WindowsEdition::Win95
				| WindowsEdition::Win98
				| WindowsEdition::WinMe
				| WindowsEdition::WinNt4
				| WindowsEdition::Win2000 => Rgba8::new(0xC0, 0xC0, 0xC0, 0xFF),
				WindowsEdition::WinXp => Rgba8::new(0x24, 0x5E, 0xDC, 0xFF),
				WindowsEdition::WinVista | WindowsEdition::Win7 => Rgba8::new(0x18, 0x36, 0x58, 0xE6),
				WindowsEdition::Win11 => Rgba8::new(0xF3, 0xF3, 0xF3, 0xEB),
				_ => Rgba8::new(0x14, 0x18, 0x20, 0xF2),
			};
			self.framebuffer.fill_rect(Rect::new(0, tb_y, self.width as i32, tb_h), tb_bg);
			let start_rect = self.start_button_rect(tb_y, tb_h);
			let start_bg = if matches!(self.edition, WindowsEdition::WinXp) {
				Rgba8::new(0x3B, 0x9C, 0x3B, 0xFF)
			} else if matches!(self.edition, WindowsEdition::Win11) {
				Rgba8::new(0x00, 0x78, 0xD4, 0xFF)
			} else {
				Rgba8::new(0x26, 0x62, 0xB8, 0xFF)
			};
			self.framebuffer.fill_rect(start_rect, start_bg);
			let start_label = if matches!(self.edition, WindowsEdition::Win11) { "W" } else { "Start" };
			draw_text(
				&mut self.framebuffer,
				start_rect.x + 8,
				start_rect.y + ((start_rect.h - 8) / 2).max(2),
				start_label,
				Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
			);

			let mut bx = start_rect.x + start_rect.w + 8;
			for win in &self.windows {
				let is_active = self.active_win_id == Some(win.id) && !win.minimized;
				let btn_bg = if is_active {
					Rgba8::new(0x3C, 0x78, 0xC8, 0xE8)
				} else {
					Rgba8::new(0x28, 0x38, 0x4E, 0xCC)
				};
				let r = Rect::new(bx, tb_y + 4, 144, (tb_h - 8).max(16));
				self.framebuffer.fill_rect(r, btn_bg);
				let label: String = win.title.chars().take(15).collect();
				draw_text(
					&mut self.framebuffer,
					r.x + 6,
					r.y + ((r.h - 8) / 2).max(2),
					&label,
					Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
				);
				bx += 150;
			}

			// Right-side badge.
			let badge = "100% Rust";
			let badge_col = if matches!(self.edition, WindowsEdition::Win11 | WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinMe | WindowsEdition::WinNt4 | WindowsEdition::Win2000) {
				Rgba8::new(0x18, 0x18, 0x18, 0xFF)
			} else {
				Rgba8::new(0xF0, 0xF0, 0xF0, 0xFF)
			};
			draw_text(
				&mut self.framebuffer,
				(self.width as i32 - 84).max(8),
				tb_y + ((tb_h - 8) / 2).max(4),
				badge,
				badge_col,
			);

			// Start Menu overlay when open.
			if self.start_open {
				let mr = self.start_menu_rect(tb_y);
				self.framebuffer.fill_rect(mr, Rgba8::new(0x1E, 0x28, 0x3A, 0xF5));
				self.framebuffer.fill_rect(Rect::new(mr.x, mr.y, mr.w, 28), Rgba8::new(0x00, 0x5A, 0x9E, 0xFF));
				draw_text(&mut self.framebuffer, mr.x + 10, mr.y + 10, self.edition.display_name(), Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
				for (i, item) in ["Command Prompt", "Notepad", "File Explorer", "Task Manager"].iter().enumerate() {
					let iy = mr.y + 36 + (i as i32) * 28;
					draw_text(&mut self.framebuffer, mr.x + 14, iy + 8, item, Rgba8::new(0xF2, 0xF6, 0xFF, 0xFF));
				}
			}
		}

		self.frame_count += 1;
		self.dirty = false;
	}

	pub fn build_status_json(&mut self) -> usize {
		let summary = self.session.session_summary();
		let (maj, min, build) = self.edition.version_tuple();
		self.status_json = serde_json::json!({
			"engine": "vibedos-native",
			"edition": self.edition.display_name(),
			"version": format!("{}.{}.{}", maj, min, build),
			"width": self.width,
			"height": self.height,
			"frames": self.frame_count,
			"dllCount": summary.registered_dll_count,
			"exeCount": summary.registered_exe_count,
			"processCount": summary.active_processes,
			"nativeLaunches": summary.native_launches,
			"realExeFallbacks": summary.real_exe_fallbacks,
			"zeroExeClean": summary.zero_exe_clean,
			"windows": self.windows.iter().map(|w| serde_json::json!({
				"id": w.id,
				"title": w.title,
				"exe": w.exe,
				"x": w.bounds.x,
				"y": w.bounds.y,
				"width": w.bounds.w,
				"height": w.bounds.h,
				"minimized": w.minimized,
				"maximized": w.maximized,
			})).collect::<Vec<_>>(),
		})
		.to_string();
		self.status_json.len()
	}
}

fn rect_contains(r: Rect, x: i32, y: i32) -> bool {
	x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h
}

fn scancode_to_ascii(code: u8, shift: bool) -> Option<char> {
	let pair = match code {
		0x02 => ('1', '!'), 0x03 => ('2', '@'), 0x04 => ('3', '#'), 0x05 => ('4', '$'),
		0x06 => ('5', '%'), 0x07 => ('6', '^'), 0x08 => ('7', '&'), 0x09 => ('8', '*'),
		0x0A => ('9', '('), 0x0B => ('0', ')'), 0x0C => ('-', '_'), 0x0D => ('=', '+'),
		0x10 => ('q', 'Q'), 0x11 => ('w', 'W'), 0x12 => ('e', 'E'), 0x13 => ('r', 'R'),
		0x14 => ('t', 'T'), 0x15 => ('y', 'Y'), 0x16 => ('u', 'U'), 0x17 => ('i', 'I'),
		0x18 => ('o', 'O'), 0x19 => ('p', 'P'), 0x1A => ('[', '{'), 0x1B => (']', '}'),
		0x1E => ('a', 'A'), 0x1F => ('s', 'S'), 0x20 => ('d', 'D'), 0x21 => ('f', 'F'),
		0x22 => ('g', 'G'), 0x23 => ('h', 'H'), 0x24 => ('j', 'J'), 0x25 => ('k', 'K'),
		0x26 => ('l', 'L'), 0x27 => (';', ':'), 0x28 => ('\'', '"'), 0x29 => ('`', '~'),
		0x2B => ('\\', '|'), 0x2C => ('z', 'Z'), 0x2D => ('x', 'X'), 0x2E => ('c', 'C'),
		0x2F => ('v', 'V'), 0x30 => ('b', 'B'), 0x31 => ('n', 'N'), 0x32 => ('m', 'M'),
		0x33 => (',', '<'), 0x34 => ('.', '>'), 0x35 => ('/', '?'), 0x39 => (' ', ' '),
		_ => return None,
	};
	Some(if shift { pair.1 } else { pair.0 })
}

// Compact 5x7 ASCII bitmap font (32..=126) for zero-dependency WASM text rendering.
fn draw_text(surf: &mut Surface, mut x: i32, y: i32, text: &str, color: Rgba8) {
	for b in text.bytes() {
		if b == b' ' {
			x += 6;
			continue;
		}
		let glyph = glyph_5x7(b);
		for (row, bits) in glyph.iter().enumerate() {
			for col in 0..5 {
				if (bits >> (4 - col)) & 1 != 0 {
					surf.set_pixel(x + col, y + row as i32, color);
				}
			}
		}
		x += 6;
	}
}

fn glyph_5x7(ch: u8) -> [u8; 7] {
	match ch.to_ascii_uppercase() {
		b'A' => [0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
		b'B' => [0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E],
		b'C' => [0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E],
		b'D' => [0x1C, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1C],
		b'E' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F],
		b'F' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10],
		b'G' => [0x0E, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0F],
		b'H' => [0x11, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
		b'I' => [0x0E, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
		b'J' => [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0C],
		b'K' => [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
		b'L' => [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1F],
		b'M' => [0x11, 0x1B, 0x15, 0x15, 0x11, 0x11, 0x11],
		b'N' => [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
		b'O' => [0x0E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
		b'P' => [0x1E, 0x11, 0x11, 0x1E, 0x10, 0x10, 0x10],
		b'Q' => [0x0E, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0D],
		b'R' => [0x1E, 0x11, 0x11, 0x1E, 0x14, 0x12, 0x11],
		b'S' => [0x0F, 0x10, 0x10, 0x0E, 0x01, 0x01, 0x1E],
		b'T' => [0x1F, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
		b'U' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
		b'V' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x0A, 0x04],
		b'W' => [0x11, 0x11, 0x11, 0x15, 0x15, 0x1B, 0x11],
		b'X' => [0x11, 0x11, 0x0A, 0x04, 0x0A, 0x11, 0x11],
		b'Y' => [0x11, 0x11, 0x0A, 0x04, 0x04, 0x04, 0x04],
		b'Z' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1F],
		b'0' => [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E],
		b'1' => [0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E],
		b'2' => [0x0E, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1F],
		b'3' => [0x1E, 0x01, 0x01, 0x0E, 0x01, 0x01, 0x1E],
		b'4' => [0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02],
		b'5' => [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E],
		b'6' => [0x0E, 0x10, 0x1E, 0x11, 0x11, 0x11, 0x0E],
		b'7' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
		b'8' => [0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E],
		b'9' => [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C],
		b'.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C],
		b',' => [0x00, 0x00, 0x00, 0x00, 0x04, 0x04, 0x08],
		b':' => [0x00, 0x0C, 0x0C, 0x00, 0x0C, 0x0C, 0x00],
		b'-' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
		b'_' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1F],
		b'/' => [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
		b'\\' => [0x10, 0x08, 0x08, 0x04, 0x02, 0x02, 0x01],
		b'>' => [0x10, 0x08, 0x04, 0x02, 0x04, 0x08, 0x10],
		b'<' => [0x02, 0x04, 0x08, 0x10, 0x08, 0x04, 0x02],
		b'(' => [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
		b')' => [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
		b'[' => [0x0E, 0x08, 0x08, 0x08, 0x08, 0x08, 0x0E],
		b']' => [0x0E, 0x02, 0x02, 0x02, 0x02, 0x02, 0x0E],
		b'%' => [0x19, 0x19, 0x02, 0x04, 0x08, 0x13, 0x13],
		b'|' => [0x04, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
		b'!' => [0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04],
		b'=' => [0x00, 0x00, 0x1F, 0x00, 0x1F, 0x00, 0x00],
		_ => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
	}
}

unsafe fn native_win<'a>(h: *mut NativeWinWasm) -> Option<&'a mut NativeWinWasm> {
	unsafe { h.as_mut() }
}

/// Creates a 100% Rust zero-emulation Windows desktop backed by `vibe-win`.
#[unsafe(no_mangle)]
pub extern "C" fn vibe_native_win_create(edition: u32, width: u32, height: u32) -> *mut NativeWinWasm {
	let w = if width == 0 { DEFAULT_WIDTH } else { width };
	let h = if height == 0 { DEFAULT_HEIGHT } else { height };
	Box::into_raw(Box::new(NativeWinWasm::new(edition_from_id(edition), w, h)))
}

/// Creates a 100% Rust zero-emulation Windows desktop from a preset/OS name string.
///
/// # Safety
/// `name_ptr` must point to `name_len` valid UTF-8 bytes (or be null for default Windows 10).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_create_from_name(
	name_ptr: *const u8,
	name_len: usize,
	width: u32,
	height: u32,
) -> *mut NativeWinWasm {
	let edition = if name_ptr.is_null() || name_len == 0 {
		WindowsEdition::Win10
	} else {
		let bytes = unsafe { std::slice::from_raw_parts(name_ptr, name_len) };
		let s = std::str::from_utf8(bytes).unwrap_or("win10");
		edition_from_name(s)
	};
	let w = if width == 0 { DEFAULT_WIDTH } else { width };
	let h = if height == 0 { DEFAULT_HEIGHT } else { height };
	Box::into_raw(Box::new(NativeWinWasm::new(edition, w, h)))
}

/// Destroys a `NativeWinWasm` handle created by `vibe_native_win_create*`.
///
/// # Safety
/// `h` must come from `vibe_native_win_create*` and not be used afterwards.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_destroy(h: *mut NativeWinWasm) {
	if !h.is_null() {
		drop(unsafe { Box::from_raw(h) });
	}
}

/// Resizes the native Rust desktop framebuffer.
///
/// # Safety
/// `h` must come from `vibe_native_win_create*`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_resize(h: *mut NativeWinWasm, width: u32, height: u32) -> i32 {
	let Some(h) = (unsafe { native_win(h) }) else { return -1 };
	h.resize(width, height);
	0
}

/// Renders the desktop if dirty and returns a pointer to `width * height * 4` RGBA bytes.
///
/// # Safety
/// `h` must come from `vibe_native_win_create*`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_render(h: *mut NativeWinWasm) -> *const u8 {
	let Some(h) = (unsafe { native_win(h) }) else { return std::ptr::null() };
	if h.dirty {
		h.render_internal();
	}
	h.framebuffer.pixels.as_ptr()
}

/// Current desktop width in pixels.
///
/// # Safety
/// `h` must come from `vibe_native_win_create*`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_width(h: *mut NativeWinWasm) -> u32 {
	unsafe { native_win(h) }.map(|h| h.width).unwrap_or(0)
}

/// Current desktop height in pixels.
///
/// # Safety
/// `h` must come from `vibe_native_win_create*`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_height(h: *mut NativeWinWasm) -> u32 {
	unsafe { native_win(h) }.map(|h| h.height).unwrap_or(0)
}

/// Delivers an absolute mouse event in desktop pixels; returns 1 when the screen needs repainting.
///
/// # Safety
/// `h` must come from `vibe_native_win_create*`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_mouse(h: *mut NativeWinWasm, x: i32, y: i32, buttons: u32) -> u32 {
	let Some(h) = (unsafe { native_win(h) }) else { return 0 };
	h.handle_mouse(x, y, buttons) as u32
}

/// Delivers a Set-1 keyboard scancode event; returns 1 when the screen needs repainting.
///
/// # Safety
/// `h` must come from `vibe_native_win_create*`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_key(h: *mut NativeWinWasm, scancode: u32, pressed: u32) -> u32 {
	let Some(h) = (unsafe { native_win(h) }) else { return 0 };
	h.handle_key(scancode, pressed != 0) as u32
}

/// Launches a Windows command natively through `NativeWindowsSession`; returns the PID or -1.
///
/// # Safety
/// `h` must come from `vibe_native_win_create*`; `cmd_ptr` must point to `cmd_len` UTF-8 bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_launch(
	h: *mut NativeWinWasm,
	cmd_ptr: *const u8,
	cmd_len: usize,
) -> i32 {
	let Some(h) = (unsafe { native_win(h) }) else { return -1 };
	if cmd_ptr.is_null() || cmd_len == 0 {
		return -1;
	}
	let bytes = unsafe { std::slice::from_raw_parts(cmd_ptr, cmd_len) };
	let Ok(cmd) = std::str::from_utf8(bytes) else { return -1 };
	h.launch(cmd)
}

/// Advances desktop timers by `dt_ms` milliseconds; returns 1 when dirty.
///
/// # Safety
/// `h` must come from `vibe_native_win_create*`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_tick(h: *mut NativeWinWasm, dt_ms: f64) -> u32 {
	let Some(h) = (unsafe { native_win(h) }) else { return 0 };
	h.tick(dt_ms) as u32
}

/// Serializes live native desktop status and window metadata as JSON; returns byte length.
///
/// # Safety
/// `h` must come from `vibe_native_win_create*`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_status_json(h: *mut NativeWinWasm) -> u32 {
	let Some(h) = (unsafe { native_win(h) }) else { return 0 };
	h.build_status_json() as u32
}

/// Pointer to the UTF-8 JSON buffer populated by `vibe_native_win_status_json`.
///
/// # Safety
/// `h` must come from `vibe_native_win_create*`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_status_ptr(h: *mut NativeWinWasm) -> *const u8 {
	unsafe { native_win(h) }.map(|h| h.status_json.as_ptr()).unwrap_or(std::ptr::null())
}
