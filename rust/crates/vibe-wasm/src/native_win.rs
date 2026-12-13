//! Native Rust Windows desktop engine for `vibe-wasm`.
//!
//! Backed directly by `vibe-win` (`NativeWindowsSession`, `dwm_exact`,
//! `explorer_hot`, `cmd_conhost_exact`, and `win_admin_cli_suite::powershell`)
//! for browser clients with 1:1 edition and interactive app parity.

use vibe_win::cmd_conhost_exact::CmdRuntime;
use vibe_win::dwm_exact::{
	BlurScratch, ButtonState, CaptionButtonStates, DwmStyle, FrameMetrics, Rect, Rgba8, Surface,
	WindowFrameSpec, render_window_frame,
};
use vibe_win::explorer_hot::{ExplorerEdition, Rect as HotRect, StartHotController};
use vibe_win::native_win_host::{NativeWindowsSession, WindowsEdition};
use vibe_win::win_admin_cli_suite::AdminEnv;
use vibe_win::win_admin_cli_suite::powershell::run_powershell;

const DEFAULT_WIDTH: u32 = 1024;
const DEFAULT_HEIGHT: u32 = 768;
const MIN_DIM: u32 = 320;
const MAX_DIM: u32 = 2560;

/// Distinguishes early Windows 1.x/2.x/3.0 releases that share the base
/// `WindowsEdition::Win31` kernel host while booting MS-DOS Executive
/// (1.01/2.03) or Windows 3.0 Program Manager.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ClassicSubEdition {
	None,
	Win101,
	Win203,
	Win30,
}

/// Resolves a numeric edition ID to `(WindowsEdition, ClassicSubEdition)`.
///
/// IDs 0..=12 preserve the legacy numbering (`Win31`..`Win11`), and IDs
/// 13..=15 select `Win101`, `Win203`, and `Win30`.
pub fn edition_with_sub_from_id(id: u32) -> (WindowsEdition, ClassicSubEdition) {
	match id {
		0 => (WindowsEdition::Win31, ClassicSubEdition::None),
		1 => (WindowsEdition::Win95, ClassicSubEdition::None),
		2 => (WindowsEdition::Win98, ClassicSubEdition::None),
		3 => (WindowsEdition::WinMe, ClassicSubEdition::None),
		4 => (WindowsEdition::WinNt4, ClassicSubEdition::None),
		5 => (WindowsEdition::Win2000, ClassicSubEdition::None),
		6 => (WindowsEdition::WinXp, ClassicSubEdition::None),
		7 => (WindowsEdition::WinVista, ClassicSubEdition::None),
		8 => (WindowsEdition::Win7, ClassicSubEdition::None),
		9 => (WindowsEdition::Win8, ClassicSubEdition::None),
		10 => (WindowsEdition::Win81, ClassicSubEdition::None),
		11 => (WindowsEdition::Win10, ClassicSubEdition::None),
		12 => (WindowsEdition::Win11, ClassicSubEdition::None),
		13 => (WindowsEdition::Win31, ClassicSubEdition::Win101),
		14 => (WindowsEdition::Win31, ClassicSubEdition::Win203),
		15 => (WindowsEdition::Win31, ClassicSubEdition::Win30),
		_ => (WindowsEdition::Win10, ClassicSubEdition::None),
	}
}

/// Resolves a numeric edition ID to a `WindowsEdition`.
pub fn edition_from_id(id: u32) -> WindowsEdition {
	edition_with_sub_from_id(id).0
}

/// Resolves a preset key, OS family, or display title to
/// `(WindowsEdition, ClassicSubEdition)`.
pub fn edition_with_sub_from_name(name: &str) -> (WindowsEdition, ClassicSubEdition) {
	let lower = name.to_ascii_lowercase();
	if lower.contains("win101") || lower.contains("windows 1.") {
		(WindowsEdition::Win31, ClassicSubEdition::Win101)
	} else if lower.contains("win203") || lower.contains("windows 2.") || lower.contains("win2.") {
		(WindowsEdition::Win31, ClassicSubEdition::Win203)
	} else if lower.contains("win30") || lower.contains("windows 3.0") {
		(WindowsEdition::Win31, ClassicSubEdition::Win30)
	} else if lower.contains("win31") || lower.contains("windows 3.") {
		(WindowsEdition::Win31, ClassicSubEdition::None)
	} else if lower.contains("win95") || lower.contains("windows 95") {
		(WindowsEdition::Win95, ClassicSubEdition::None)
	} else if lower.contains("win98") || lower.contains("windows 98") {
		(WindowsEdition::Win98, ClassicSubEdition::None)
	} else if lower.contains("winme") || lower.contains("windows me") {
		(WindowsEdition::WinMe, ClassicSubEdition::None)
	} else if lower.contains("winnt4") || lower.contains("winnt3") || lower.contains("windows nt") {
		(WindowsEdition::WinNt4, ClassicSubEdition::None)
	} else if lower.contains("win2k") || lower.contains("windows 2000") {
		(WindowsEdition::Win2000, ClassicSubEdition::None)
	} else if lower.contains("winxp") || lower.contains("windows xp") {
		(WindowsEdition::WinXp, ClassicSubEdition::None)
	} else if lower.contains("vista") {
		(WindowsEdition::WinVista, ClassicSubEdition::None)
	} else if lower.contains("tiny7") || lower.contains("win7") || lower.contains("windows 7") {
		(WindowsEdition::Win7, ClassicSubEdition::None)
	} else if lower.contains("tiny81") || lower.contains("win81") || lower.contains("windows 8.1") {
		(WindowsEdition::Win81, ClassicSubEdition::None)
	} else if lower.contains("win8") || lower.contains("windows 8") {
		(WindowsEdition::Win8, ClassicSubEdition::None)
	} else if lower.contains("tiny11") || lower.contains("win11") || lower.contains("windows 11") {
		(WindowsEdition::Win11, ClassicSubEdition::None)
	} else if lower.contains("tiny10") || lower.contains("win10") || lower.contains("windows 10") {
		(WindowsEdition::Win10, ClassicSubEdition::None)
	} else {
		(WindowsEdition::Win10, ClassicSubEdition::None)
	}
}

/// Resolves a preset key, OS family, or display title to a `WindowsEdition`.
pub fn edition_from_name(name: &str) -> WindowsEdition {
	edition_with_sub_from_name(name).0
}

fn effective_edition_name(edition: WindowsEdition, sub: ClassicSubEdition) -> &'static str {
	match sub {
		ClassicSubEdition::Win101 => "Windows 1.01",
		ClassicSubEdition::Win203 => "Windows 2.03",
		ClassicSubEdition::Win30 => "Windows 3.0",
		ClassicSubEdition::None => edition.display_name(),
	}
}

fn effective_version_tuple(edition: WindowsEdition, sub: ClassicSubEdition) -> (u32, u32, u32) {
	match sub {
		ClassicSubEdition::Win101 => (1, 1, 0),
		ClassicSubEdition::Win203 => (2, 3, 0),
		ClassicSubEdition::Win30 => (3, 0, 0),
		ClassicSubEdition::None => edition.version_tuple(),
	}
}

fn cmd_banner_lines(edition: WindowsEdition, sub: ClassicSubEdition) -> Vec<String> {
	match (edition, sub) {
		(WindowsEdition::Win31, ClassicSubEdition::Win101) => vec![
			"Microsoft Windows 1.01".into(),
			"(C) Copyright 1985 Microsoft Corp.".into(),
			String::new(),
		],
		(WindowsEdition::Win31, ClassicSubEdition::Win203) => vec![
			"Microsoft Windows 2.03".into(),
			"(C) Copyright 1985-1987 Microsoft Corp.".into(),
			String::new(),
		],
		(WindowsEdition::Win31, ClassicSubEdition::Win30) => vec![
			"Microsoft Windows 3.0".into(),
			"(C) Copyright 1985-1990 Microsoft Corp.".into(),
			String::new(),
		],
		(WindowsEdition::Win31, ClassicSubEdition::None) => vec![
			"Microsoft Windows 3.1".into(),
			"(C) Copyright 1985-1992 Microsoft Corp.".into(),
			String::new(),
		],
		(WindowsEdition::Win95, _) => vec![
			"Microsoft(R) Windows 95".into(),
			"   (C)Copyright Microsoft Corp 1981-1996.".into(),
			String::new(),
		],
		(WindowsEdition::Win98, _) => vec![
			"Microsoft(R) Windows 98".into(),
			"   (C)Copyright Microsoft Corp 1981-1999.".into(),
			String::new(),
		],
		(WindowsEdition::WinMe, _) => vec![
			"Microsoft(R) Windows Millennium".into(),
			"   (C)Copyright Microsoft Corp 1981-2000.".into(),
			String::new(),
		],
		(WindowsEdition::WinNt4, _) => vec![
			"Microsoft(R) Windows NT(TM) [Version 4.00.1381]".into(),
			"(C) Copyright 1985-1996 Microsoft Corp.".into(),
			String::new(),
		],
		(WindowsEdition::Win2000, _) => vec![
			"Microsoft Windows 2000 [Version 5.00.2195]".into(),
			"(C) Copyright 1985-2000 Microsoft Corp.".into(),
			String::new(),
		],
		(WindowsEdition::WinXp, _) => vec![
			"Microsoft Windows XP [Version 5.1.2600]".into(),
			"(C) Copyright 1985-2001 Microsoft Corp.".into(),
			String::new(),
		],
		(WindowsEdition::WinVista, _) => vec![
			"Microsoft Windows [Version 6.0.6002]".into(),
			"Copyright (c) 2006 Microsoft Corporation.  All rights reserved.".into(),
			String::new(),
		],
		(WindowsEdition::Win7, _) => vec![
			"Microsoft Windows [Version 6.1.7601]".into(),
			"Copyright (c) 2009 Microsoft Corporation.  All rights reserved.".into(),
			String::new(),
		],
		(WindowsEdition::Win8, _) => vec![
			"Microsoft Windows [Version 6.2.9200]".into(),
			"(c) 2012 Microsoft Corporation. All rights reserved.".into(),
			String::new(),
		],
		(WindowsEdition::Win81, _) => vec![
			"Microsoft Windows [Version 6.3.9600]".into(),
			"(c) 2013 Microsoft Corporation. All rights reserved.".into(),
			String::new(),
		],
		(WindowsEdition::Win10, _) => vec![
			"Microsoft Windows [Version 10.0.19045.3803]".into(),
			"(c) Microsoft Corporation. All rights reserved.".into(),
			String::new(),
		],
		(WindowsEdition::Win11, _) => vec![
			"Microsoft Windows [Version 10.0.22631.3007]".into(),
			"(c) Microsoft Corporation. All rights reserved.".into(),
			String::new(),
		],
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
		WindowsEdition::WinVista
		| WindowsEdition::Win7
		| WindowsEdition::Win8
		| WindowsEdition::Win81
		| WindowsEdition::Win10 => 40,
		WindowsEdition::Win11 => 48,
	}
}

fn build_wallpaper(edition: WindowsEdition, sub: ClassicSubEdition, width: u32, height: u32) -> Surface {
	match (edition, sub) {
		(WindowsEdition::Win31, ClassicSubEdition::Win101) => {
			Surface::new(width, height, Rgba8::new(0x00, 0x78, 0x78, 0xFF))
		}
		(WindowsEdition::Win31, ClassicSubEdition::Win203) => {
			Surface::new(width, height, Rgba8::new(0x00, 0x80, 0x80, 0xFF))
		}
		(WindowsEdition::Win31, ClassicSubEdition::Win30 | ClassicSubEdition::None) => {
			Surface::new(width, height, Rgba8::new(0xC0, 0xC0, 0xC0, 0xFF))
		}
		(WindowsEdition::WinVista | WindowsEdition::Win7, _) => {
			Surface::win7_harmony_wallpaper(width, height)
		}
		(
			WindowsEdition::Win95
			| WindowsEdition::Win98
			| WindowsEdition::WinMe
			| WindowsEdition::WinNt4,
			_,
		) => Surface::new(width, height, Rgba8::new(0x00, 0x80, 0x80, 0xFF)),
		(WindowsEdition::Win2000, _) => Surface::new(width, height, Rgba8::new(0x3A, 0x6E, 0xA5, 0xFF)),
		(WindowsEdition::WinXp, _) => {
			let mut surf = Surface::new(width, height, Rgba8::new(0x3A, 0x7A, 0xD8, 0xFF));
			let h = height.max(1) as f32;
			let w = width.max(1) as f32;
			for y in 0..height {
				let t = y as f32 / h;
				let sky = Rgba8::new(0x20, 0x64, 0xD0, 0xFF)
					.lerp(Rgba8::new(0x98, 0xC8, 0xF8, 0xFF), (t / 0.60).clamp(0.0, 1.0));
				surf.fill_rect(Rect::new(0, y as i32, width as i32, 1), sky);
			}
			for x in 0..width {
				let u = x as f32 / w;
				let hill = 0.56 - 0.06 * ((u * 3.14159 * 1.4 - 0.5).sin());
				let hy = (hill * h) as u32;
				for y in hy..height {
					let g = ((y - hy) as f32 / (height.saturating_sub(hy).max(1) as f32)).clamp(0.0, 1.0);
					let col = Rgba8::new(0x64, 0xB4, 0x32, 0xFF)
						.lerp(Rgba8::new(0x2B, 0x6B, 0x16, 0xFF), g);
					surf.set_pixel(x as i32, y as i32, col);
				}
			}
			surf
		}
		(WindowsEdition::Win8 | WindowsEdition::Win81, _) => {
			let mut surf = Surface::new(width, height, Rgba8::new(0x0E, 0x5A, 0x9A, 0xFF));
			let h = height.max(1) as f32;
			for y in 0..height {
				let t = y as f32 / h;
				let col = Rgba8::new(0x0B, 0x4F, 0x8A, 0xFF)
					.lerp(Rgba8::new(0x1C, 0x8C, 0xB8, 0xFF), t);
				surf.fill_rect(Rect::new(0, y as i32, width as i32, 1), col);
			}
			surf
		}
		(WindowsEdition::Win10, _) => {
			let mut surf = Surface::new(width, height, Rgba8::new(0x00, 0x42, 0x75, 0xFF));
			let h = height.max(1) as f32;
			let w = width.max(1) as f32;
			for y in 0..height {
				let t = y as f32 / h;
				let col = Rgba8::new(0x00, 0x24, 0x48, 0xFF)
					.lerp(Rgba8::new(0x00, 0x64, 0xAC, 0xFF), t);
				surf.fill_rect(Rect::new(0, y as i32, width as i32, 1), col);
			}
			let cx = (w * 0.66) as i32;
			let cy = (h * 0.44) as i32;
			let pane = (width.min(height) as i32 / 7).max(28);
			let glow = Rgba8::new(0x38, 0xA8, 0xF0, 0xFF);
			surf.fill_rect(Rect::new(cx - pane - 4, cy - pane - 4, pane, pane), glow);
			surf.fill_rect(Rect::new(cx + 4, cy - pane - 4, pane, pane), glow);
			surf.fill_rect(Rect::new(cx - pane - 4, cy + 4, pane, pane), glow);
			surf.fill_rect(Rect::new(cx + 4, cy + 4, pane, pane), glow);
			surf
		}
		(WindowsEdition::Win11, _) => {
			let mut surf = Surface::new(width, height, Rgba8::new(0x0E, 0x35, 0x6B, 0xFF));
			let h = height.max(1) as f32;
			let w = width.max(1) as f32;
			let cx = w * 0.5;
			let cy = h * 0.46;
			let rad = w.min(h) * 0.42;
			for y in 0..height {
				let ty = y as f32 / h;
				let base = Rgba8::new(0x08, 0x1E, 0x46, 0xFF)
					.lerp(Rgba8::new(0x16, 0x4E, 0x9C, 0xFF), ty);
				let dy = y as f32 - cy;
				for x in 0..width {
					let dx = x as f32 - cx;
					let d = (dx * dx + dy * dy).sqrt();
					let col = if d < rad {
						let f = (1.0 - d / rad).powf(1.8);
						base.lerp(Rgba8::new(0x46, 0xA4, 0xFA, 0xFF), f * 0.72)
					} else {
						base
					};
					surf.set_pixel(x as i32, y as i32, col);
				}
			}
			surf
		}
	}
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WasmAppKind {
	CmdPrompt,
	PowerShell,
	Explorer,
	TaskManager,
	ControlPanel,
	Notepad,
	Calculator,
	Paint,
	ProgramManager,
	MsDosExecutive,
}

impl WasmAppKind {
	fn title(self, edition: WindowsEdition) -> &'static str {
		match self {
			Self::CmdPrompt => "Command Prompt",
			Self::PowerShell => "Windows PowerShell",
			Self::Explorer => match edition {
				WindowsEdition::Win31 => "File Manager",
				WindowsEdition::Win95
				| WindowsEdition::Win98
				| WindowsEdition::WinMe
				| WindowsEdition::WinNt4
				| WindowsEdition::Win2000
				| WindowsEdition::WinXp => "My Computer",
				_ => "File Explorer",
			},
			Self::TaskManager => match edition {
				WindowsEdition::Win10 | WindowsEdition::Win11 => "Task Manager",
				_ => "Windows Task Manager",
			},
			Self::ControlPanel => "Control Panel",
			Self::Notepad => "Untitled - Notepad",
			Self::Calculator => "Calculator",
			Self::Paint => "Untitled - Paint",
			Self::ProgramManager => "Program Manager",
			Self::MsDosExecutive => "MS-DOS Executive",
		}
	}

	fn exe_name(self) -> &'static str {
		match self {
			Self::CmdPrompt => "cmd.exe",
			Self::PowerShell => "powershell.exe",
			Self::Explorer => "explorer.exe",
			Self::TaskManager => "taskmgr.exe",
			Self::ControlPanel => "control.exe",
			Self::Notepad => "notepad.exe",
			Self::Calculator => "calc.exe",
			Self::Paint => "mspaint.exe",
			Self::ProgramManager => "progman.exe",
			Self::MsDosExecutive => "progman.exe",
		}
	}

	fn tag(self) -> &'static str {
		match self {
			Self::CmdPrompt => "cmd",
			Self::PowerShell => "powershell",
			Self::Explorer => "explorer",
			Self::TaskManager => "taskmgr",
			Self::ControlPanel => "control",
			Self::Notepad => "notepad",
			Self::Calculator => "calc",
			Self::Paint => "paint",
			Self::ProgramManager => "progman",
			Self::MsDosExecutive => "msdos_exec",
		}
	}
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TaskMgrTab {
	Applications,
	Processes,
	Performance,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ExplorerLoc {
	Computer,
	DriveC,
	WindowsDir,
	System32Dir,
	UsersDir,
	ControlPanel,
}

impl ExplorerLoc {
	fn path_label(self, edition: WindowsEdition) -> &'static str {
		match self {
			Self::Computer => match edition {
				WindowsEdition::Win10 | WindowsEdition::Win11 => "This PC",
				WindowsEdition::WinVista | WindowsEdition::Win7 | WindowsEdition::Win8 | WindowsEdition::Win81 => {
					"Computer"
				}
				_ => "My Computer",
			},
			Self::DriveC => "C:\\",
			Self::WindowsDir => "C:\\Windows",
			Self::System32Dir => "C:\\Windows\\System32",
			Self::UsersDir => "C:\\Users",
			Self::ControlPanel => "Control Panel",
		}
	}

	fn parent(self) -> Self {
		match self {
			Self::Computer => Self::Computer,
			Self::DriveC | Self::ControlPanel => Self::Computer,
			Self::WindowsDir | Self::UsersDir => Self::DriveC,
			Self::System32Dir => Self::WindowsDir,
		}
	}

	fn entries(self) -> &'static [(&'static str, &'static str, Option<ExplorerLoc>)] {
		match self {
			Self::Computer => &[
				("Local Disk (C:)", "Local Disk - 12.4 GB free of 32.0 GB", Some(ExplorerLoc::DriveC)),
				("Windows (C:\\Windows)", "System Folder", Some(ExplorerLoc::WindowsDir)),
				("Users (C:\\Users)", "User Profiles", Some(ExplorerLoc::UsersDir)),
				("Control Panel", "System Settings", Some(ExplorerLoc::ControlPanel)),
			],
			Self::DriveC => &[
				("Windows", "File Folder", Some(ExplorerLoc::WindowsDir)),
				("Users", "File Folder", Some(ExplorerLoc::UsersDir)),
				("Program Files", "File Folder", None),
				("pagefile.sys", "System File - 512 MB", None),
			],
			Self::WindowsDir => &[
				("System32", "File Folder", Some(ExplorerLoc::System32Dir)),
				("explorer.exe", "Application", None),
				("notepad.exe", "Application", None),
				("win.ini", "Configuration Settings", None),
			],
			Self::System32Dir => &[
				("kernel32.dll", "Application extension", None),
				("ntdll.dll", "Application extension", None),
				("user32.dll", "Application extension", None),
				("gdi32.dll", "Application extension", None),
				("cmd.exe", "Windows Command Processor", None),
				("taskmgr.exe", "Windows Task Manager", None),
			],
			Self::UsersDir => &[
				("User", "User Profile Folder", None),
				("Public", "Shared Folder", None),
			],
			Self::ControlPanel => &[
				("System and Security", "Review your computer's status", None),
				("Network and Internet", "View network status and tasks", None),
				("Appearance and Personalization", "Change the theme and desktop background", None),
				("Programs", "Uninstall or change a program", None),
				("User Accounts", "Change account type", None),
				("Clock, Language, and Region", "Change keyboards or input methods", None),
			],
		}
	}
}

#[derive(Clone)]
struct CalcState {
	display: String,
	accumulator: f64,
	pending_op: Option<char>,
	reset_on_digit: bool,
}

impl Default for CalcState {
	fn default() -> Self {
		Self {
			display: "0".to_string(),
			accumulator: 0.0,
			pending_op: None,
			reset_on_digit: true,
		}
	}
}

impl CalcState {
	fn press(&mut self, token: char) {
		match token {
			'0'..='9' => {
				if self.reset_on_digit || self.display == "0" {
					self.display.clear();
					self.reset_on_digit = false;
				}
				if self.display.len() < 14 {
					self.display.push(token);
				}
			}
			'.' => {
				if self.reset_on_digit {
					self.display = "0.".to_string();
					self.reset_on_digit = false;
				} else if !self.display.contains('.') {
					self.display.push('.');
				}
			}
			'C' | 'c' => {
				*self = Self::default();
			}
			'+' | '-' | '*' | '/' => {
				let cur = self.display.parse::<f64>().unwrap_or(0.0);
				if let Some(op) = self.pending_op {
					self.accumulator = apply_calc_op(self.accumulator, cur, op);
					self.display = format_calc_value(self.accumulator);
				} else {
					self.accumulator = cur;
				}
				self.pending_op = Some(token);
				self.reset_on_digit = true;
			}
			'=' => {
				if let Some(op) = self.pending_op.take() {
					let cur = self.display.parse::<f64>().unwrap_or(0.0);
					self.accumulator = apply_calc_op(self.accumulator, cur, op);
					self.display = format_calc_value(self.accumulator);
				}
				self.reset_on_digit = true;
			}
			_ => {}
		}
	}
}

fn apply_calc_op(a: f64, b: f64, op: char) -> f64 {
	match op {
		'+' => a + b,
		'-' => a - b,
		'*' => a * b,
		'/' => {
			if b.abs() < f64::EPSILON {
				0.0
			} else {
				a / b
			}
		}
		_ => b,
	}
}

fn format_calc_value(v: f64) -> String {
	if !v.is_finite() {
		return "0".to_string();
	}
	if (v - v.round()).abs() < 1e-9 && v.abs() < 1e12 {
		format!("{}", v.round() as i64)
	} else {
		let s = format!("{:.6}", v);
		s.trim_end_matches('0').trim_end_matches('.').to_string()
	}
}

#[derive(Clone)]
struct PaintState {
	canvas_w: u32,
	canvas_h: u32,
	pixels: Vec<Rgba8>,
	color_idx: usize,
}

const PAINT_PALETTE: [Rgba8; 8] = [
	Rgba8::new(0x10, 0x10, 0x10, 0xFF),
	Rgba8::new(0xE0, 0x20, 0x20, 0xFF),
	Rgba8::new(0x20, 0xA0, 0x28, 0xFF),
	Rgba8::new(0x18, 0x60, 0xE0, 0xFF),
	Rgba8::new(0xF0, 0xC8, 0x18, 0xFF),
	Rgba8::new(0x90, 0x28, 0xD0, 0xFF),
	Rgba8::new(0x18, 0xB8, 0xC8, 0xFF),
	Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
];

impl PaintState {
	fn new(w: u32, h: u32) -> Self {
		Self {
			canvas_w: w,
			canvas_h: h,
			pixels: vec![Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF); (w * h) as usize],
			color_idx: 0,
		}
	}

	fn paint_dot(&mut self, x: i32, y: i32) {
		let col = PAINT_PALETTE[self.color_idx % PAINT_PALETTE.len()];
		for dy in -2..=2 {
			for dx in -2..=2 {
				let px = x + dx;
				let py = y + dy;
				if px >= 0 && py >= 0 && (px as u32) < self.canvas_w && (py as u32) < self.canvas_h {
					self.pixels[(py as u32 * self.canvas_w + px as u32) as usize] = col;
				}
			}
		}
	}
}

#[derive(Clone)]
struct DesktopIcon {
	label: &'static str,
	app: WasmAppKind,
	rect: Rect,
	selected: bool,
}

#[derive(Clone)]
struct NativeWasmWindow {
	id: u32,
	app: WasmAppKind,
	title: String,
	exe: String,
	bounds: Rect,
	maximized: bool,
	minimized: bool,
	lines: Vec<String>,
	input_buf: String,
	explorer_loc: ExplorerLoc,
	selected_row: usize,
	taskmgr_tab: TaskMgrTab,
	calc: CalcState,
	paint: Option<PaintState>,
}

const START_MENU_ITEMS: [(&str, WasmAppKind); 8] = [
	("File Explorer", WasmAppKind::Explorer),
	("Command Prompt", WasmAppKind::CmdPrompt),
	("Windows PowerShell", WasmAppKind::PowerShell),
	("Notepad", WasmAppKind::Notepad),
	("Calculator", WasmAppKind::Calculator),
	("Paint", WasmAppKind::Paint),
	("Control Panel", WasmAppKind::ControlPanel),
	("Task Manager", WasmAppKind::TaskManager),
];

const PINNED_APPS: [WasmAppKind; 3] = [
	WasmAppKind::Explorer,
	WasmAppKind::CmdPrompt,
	WasmAppKind::Notepad,
];

/// Self-contained Windows desktop host exposed over the `vibe-wasm` C ABI.
pub struct NativeWinWasm {
	edition: WindowsEdition,
	sub_edition: ClassicSubEdition,
	dwm_style: DwmStyle,
	session: NativeWindowsSession,
	cmd: CmdRuntime,
	ps_env: AdminEnv,
	start_ctrl: Option<StartHotController>,
	width: u32,
	height: u32,
	wallpaper: Surface,
	framebuffer: Surface,
	blur_scratch: BlurScratch,
	desktop_icons: Vec<DesktopIcon>,
	windows: Vec<NativeWasmWindow>,
	next_win_id: u32,
	active_win_id: Option<u32>,
	dragging: Option<(u32, i32, i32)>,
	painting_win: Option<u32>,
	pointer_x: i32,
	pointer_y: i32,
	buttons: u8,
	start_open: bool,
	shift_held: bool,
	dirty: bool,
	frame_count: u64,
	elapsed_ms: f64,
	last_icon_click: Option<(usize, f64)>,
	cpu_history: [u8; 40],
	mem_history: [u8; 40],
	status_json: String,
}

impl NativeWinWasm {
	pub fn new(edition: WindowsEdition, width: u32, height: u32) -> Self {
		Self::new_with_sub(edition, ClassicSubEdition::None, width, height)
	}

	pub fn new_with_sub(
		edition: WindowsEdition,
		sub_edition: ClassicSubEdition,
		width: u32,
		height: u32,
	) -> Self {
		let w = width.clamp(MIN_DIM, MAX_DIM);
		let h = height.clamp(MIN_DIM, MAX_DIM);
		let session = NativeWindowsSession::boot(edition);
		let dwm_style = dwm_style_for_edition(edition);
		let tb_h = taskbar_height_for(edition);
		let start_hot_rect = HotRect::new(4, (h as i32 - tb_h + 4).max(0), 68, (tb_h - 8).max(20));
		let start_ctrl = explorer_edition_for(edition)
			.map(|ed| StartHotController::new(ed, w as i32, h as i32, tb_h, start_hot_rect, 96));
		let wallpaper = build_wallpaper(edition, sub_edition, w, h);
		let framebuffer = wallpaper.clone();
		let desktop_icons = build_desktop_icons(edition, sub_edition, h);

		let mut cpu_history = [12u8; 40];
		let mut mem_history = [34u8; 40];
		for i in 0..40 {
			cpu_history[i] = (10 + ((i * 7 + 3) % 18)) as u8;
			mem_history[i] = (32 + ((i * 3) % 8)) as u8;
		}

		let mut host = Self {
			edition,
			sub_edition,
			dwm_style,
			session,
			cmd: CmdRuntime::new(),
			ps_env: AdminEnv::default(),
			start_ctrl,
			width: w,
			height: h,
			wallpaper,
			framebuffer,
			blur_scratch: BlurScratch::new(),
			desktop_icons,
			windows: Vec::new(),
			next_win_id: 1,
			active_win_id: None,
			dragging: None,
			painting_win: None,
			pointer_x: (w / 2) as i32,
			pointer_y: (h / 2) as i32,
			buttons: 0,
			start_open: false,
			shift_held: false,
			dirty: true,
			frame_count: 0,
			elapsed_ms: 0.0,
			last_icon_click: None,
			cpu_history,
			mem_history,
			status_json: String::new(),
		};

		match (edition, sub_edition) {
			(WindowsEdition::Win31, ClassicSubEdition::Win101 | ClassicSubEdition::Win203) => {
				host.open_app_window(WasmAppKind::MsDosExecutive);
			}
			(WindowsEdition::Win31, ClassicSubEdition::Win30 | ClassicSubEdition::None) => {
				host.open_app_window(WasmAppKind::ProgramManager);
			}
			_ => {
				host.open_app_window(WasmAppKind::CmdPrompt);
			}
		}

		host.render_internal();
		host
	}

	pub fn effective_edition_name(&self) -> &'static str {
		effective_edition_name(self.edition, self.sub_edition)
	}

	fn open_app_window(&mut self, app: WasmAppKind) -> u32 {
		let eff_name = self.effective_edition_name();
		let offset = (self.windows.len() as i32 % 5) * 24;
		let (bx, by, bw, bh) = match app {
			WasmAppKind::Calculator => (180 + offset, 96 + offset, 264, 316),
			WasmAppKind::Paint => (120 + offset, 64 + offset, 520, 368),
			WasmAppKind::TaskManager => (150 + offset, 72 + offset, 540, 396),
			WasmAppKind::Notepad => (130 + offset, 66 + offset, 560, 364),
			WasmAppKind::MsDosExecutive | WasmAppKind::ProgramManager => (64, 40, 560, 360),
			_ => (108 + offset, 56 + offset, 580, 356),
		};

		let lines = match app {
			WasmAppKind::CmdPrompt => cmd_banner_lines(self.edition, self.sub_edition),
			WasmAppKind::PowerShell => vec![
				"Windows PowerShell".to_string(),
				"Copyright (C) Microsoft Corporation. All rights reserved.".to_string(),
				String::new(),
			],
			WasmAppKind::Notepad => vec![String::new()],
			WasmAppKind::MsDosExecutive => vec![
				format!("{} - MS-DOS Executive", eff_name),
				"C:\\WINDOWS".to_string(),
			],
			WasmAppKind::ProgramManager => vec![
				format!("{} - Program Manager [Main]", eff_name),
			],
			_ => Vec::new(),
		};

		let id = self.next_win_id;
		self.next_win_id += 1;
		let max_w = (self.width as i32 - 32).max(240);
		let max_h = (self.height as i32 - taskbar_height_for(self.edition) - 32).max(160);
		let paint = if app == WasmAppKind::Paint {
			Some(PaintState::new(480, 260))
		} else {
			None
		};
		let explorer_loc = if app == WasmAppKind::ControlPanel {
			ExplorerLoc::ControlPanel
		} else {
			ExplorerLoc::Computer
		};

		let win = NativeWasmWindow {
			id,
			app,
			title: app.title(self.edition).to_string(),
			exe: app.exe_name().to_string(),
			bounds: Rect::new(
				bx.clamp(8, (self.width as i32 - 120).max(8)),
				by.clamp(8, (self.height as i32 - 120).max(8)),
				bw.min(max_w),
				bh.min(max_h),
			),
			maximized: false,
			minimized: false,
			lines,
			input_buf: String::new(),
			explorer_loc,
			selected_row: 0,
			taskmgr_tab: TaskMgrTab::Processes,
			calc: CalcState::default(),
			paint,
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
		self.wallpaper = build_wallpaper(self.edition, self.sub_edition, w, h);
		self.framebuffer = self.wallpaper.clone();
		self.desktop_icons = build_desktop_icons(self.edition, self.sub_edition, h);
		let tb_h = taskbar_height_for(self.edition);
		let start_hot_rect = HotRect::new(4, (h as i32 - tb_h + 4).max(0), 68, (tb_h - 8).max(20));
		self.start_ctrl = explorer_edition_for(self.edition)
			.map(|ed| StartHotController::new(ed, w as i32, h as i32, tb_h, start_hot_rect, 96));
		let max_x = (w as i32 - 96).max(8);
		let max_y = (h as i32 - tb_h - 64).max(8);
		for win in &mut self.windows {
			win.bounds.x = win.bounds.x.clamp(0, max_x);
			win.bounds.y = win.bounds.y.clamp(0, max_y);
			win.bounds.w = win.bounds.w.min((w as i32 - 16).max(200));
			win.bounds.h = win.bounds.h.min((h as i32 - tb_h - 16).max(140));
		}
		self.dirty = true;
	}

	pub fn launch(&mut self, cmd_line: &str) -> i32 {
		let trimmed = cmd_line.trim();
		if trimmed.is_empty() {
			return -1;
		}
		let outcome = self.session.launch(trimmed);
		let lower = trimmed.to_ascii_lowercase();
		let app = if lower.contains("powershell") || lower.contains("pwsh") {
			WasmAppKind::PowerShell
		} else if lower.contains("cmd") {
			WasmAppKind::CmdPrompt
		} else if lower.contains("notepad") {
			WasmAppKind::Notepad
		} else if lower.contains("taskmgr") {
			WasmAppKind::TaskManager
		} else if lower.contains("control") {
			WasmAppKind::ControlPanel
		} else if lower.contains("calc") {
			WasmAppKind::Calculator
		} else if lower.contains("paint") || lower.contains("mspaint") {
			WasmAppKind::Paint
		} else if lower.contains("explorer") {
			WasmAppKind::Explorer
		} else {
			WasmAppKind::CmdPrompt
		};
		self.open_app_window(app);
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

		if left_released {
			if self.dragging.is_some() || self.painting_win.is_some() {
				self.dragging = None;
				self.painting_win = None;
				self.dirty = true;
			}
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
			if let Some(win_id) = self.painting_win {
				self.paint_at_pointer(win_id);
				return self.dirty;
			}
		}

		if left_pressed {
			let tb_h = taskbar_height_for(self.edition);
			let tb_y = self.height as i32 - tb_h;

			// Taskbar hit test.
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

				// Pinned quick-launch icons on Vista/7/8/10/11.
				let mut bx = start_rect.x + start_rect.w + 8;
				if matches!(
					self.edition,
					WindowsEdition::WinVista
						| WindowsEdition::Win7
						| WindowsEdition::Win8
						| WindowsEdition::Win81
						| WindowsEdition::Win10
						| WindowsEdition::Win11
				) {
					for app in PINNED_APPS {
						let pr = Rect::new(bx, tb_y + 4, 34, (tb_h - 8).max(20));
						if rect_contains(pr, self.pointer_x, self.pointer_y) {
							self.session.launch(app.exe_name());
							self.open_app_window(app);
							self.start_open = false;
							self.dirty = true;
							return true;
						}
						bx += 38;
					}
					bx += 6;
				}

				for i in 0..self.windows.len() {
					let r = Rect::new(bx, tb_y + 4, 144, (tb_h - 8).max(16));
					if rect_contains(r, self.pointer_x, self.pointer_y) {
						let id = self.windows[i].id;
						if self.active_win_id == Some(id) && !self.windows[i].minimized {
							self.windows[i].minimized = true;
							self.active_win_id = self
								.windows
								.iter()
								.rev()
								.find(|w| !w.minimized && w.id != id)
								.map(|w| w.id);
						} else {
							self.windows[i].minimized = false;
							self.active_win_id = Some(id);
						}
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
						let idx = (rel_y / 28) as usize;
						if let Some((_, app)) = START_MENU_ITEMS.get(idx) {
							self.session.launch(app.exe_name());
							self.open_app_window(*app);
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
					self.active_win_id = self.windows.iter().rev().find(|w| !w.minimized).map(|w| w.id);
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
				self.handle_client_click(id, metrics.client_rect);
				self.dirty = true;
				return true;
			}

			// Desktop icon hit test.
			let mut clicked_icon: Option<usize> = None;
			for (i, icon) in self.desktop_icons.iter().enumerate() {
				if rect_contains(icon.rect, self.pointer_x, self.pointer_y) {
					clicked_icon = Some(i);
					break;
				}
			}
			for (i, icon) in self.desktop_icons.iter_mut().enumerate() {
				icon.selected = clicked_icon == Some(i);
			}
			if let Some(idx) = clicked_icon {
				let is_double = self
					.last_icon_click
					.map(|(prev_idx, prev_ms)| prev_idx == idx && (self.elapsed_ms - prev_ms) <= 600.0)
					.unwrap_or(false);
				self.last_icon_click = Some((idx, self.elapsed_ms));
				if is_double {
					let app = self.desktop_icons[idx].app;
					self.session.launch(app.exe_name());
					self.open_app_window(app);
					self.last_icon_click = None;
				}
				self.dirty = true;
				return true;
			}
			self.last_icon_click = None;
			self.dirty = true;
		}

		self.dirty
	}

	fn handle_client_click(&mut self, win_id: u32, cr: Rect) {
		if !rect_contains(cr, self.pointer_x, self.pointer_y) {
			return;
		}
		let rx = self.pointer_x - cr.x;
		let ry = self.pointer_y - cr.y;
		let Some(pos) = self.windows.iter().position(|w| w.id == win_id) else {
			return;
		};
		let app = self.windows[pos].app;
		match app {
			WasmAppKind::TaskManager => {
				// Menubar is 0..22, tab strip is 24..48.
				if ry >= 24 && ry < 48 {
					if rx >= 8 && rx < 104 {
						self.windows[pos].taskmgr_tab = TaskMgrTab::Applications;
					} else if rx >= 106 && rx < 192 {
						self.windows[pos].taskmgr_tab = TaskMgrTab::Processes;
					} else if rx >= 194 && rx < 292 {
						self.windows[pos].taskmgr_tab = TaskMgrTab::Performance;
					}
				} else if ry >= 72 && self.windows[pos].taskmgr_tab != TaskMgrTab::Performance {
					self.windows[pos].selected_row = ((ry - 72) / 20) as usize;
				}
			}
			WasmAppKind::Explorer | WasmAppKind::ControlPanel => {
				if ry < 30 {
					if rx >= 6 && rx < 56 {
						self.windows[pos].explorer_loc = self.windows[pos].explorer_loc.parent();
						self.windows[pos].selected_row = 0;
					}
					return;
				}
				if ry >= 38 {
					let row = ((ry - 38) / 24) as usize;
					let entries = self.windows[pos].explorer_loc.entries();
					if let Some((_, _, next_loc)) = entries.get(row) {
						self.windows[pos].selected_row = row;
						if let Some(loc) = next_loc {
							self.windows[pos].explorer_loc = *loc;
							self.windows[pos].selected_row = 0;
						}
					}
				}
			}
			WasmAppKind::Calculator => {
				let keys: [[char; 4]; 4] = [
					['7', '8', '9', '/'],
					['4', '5', '6', '*'],
					['1', '2', '3', '-'],
					['C', '0', '=', '+'],
				];
				let grid_y = 50;
				let btn_w = ((cr.w - 20) / 4).max(36);
				let btn_h = ((cr.h - grid_y - 16) / 4).max(28);
				if ry >= grid_y {
					let col = ((rx - 10) / btn_w) as usize;
					let row = ((ry - grid_y) / btn_h) as usize;
					if row < 4 && col < 4 {
						self.windows[pos].calc.press(keys[row][col]);
					}
				}
			}
			WasmAppKind::Paint => {
				if ry < 28 {
					let idx = ((rx - 8) / 24) as usize;
					if idx < PAINT_PALETTE.len() {
						if let Some(p) = self.windows[pos].paint.as_mut() {
							p.color_idx = idx;
						}
					}
				} else {
					self.painting_win = Some(win_id);
					self.paint_at_pointer(win_id);
				}
			}
			WasmAppKind::MsDosExecutive | WasmAppKind::ProgramManager => {
				let launchables = [
					WasmAppKind::CmdPrompt,
					WasmAppKind::Notepad,
					WasmAppKind::Calculator,
					WasmAppKind::Paint,
					WasmAppKind::Explorer,
				];
				if ry >= 56 {
					let idx = ((ry - 56) / 24) as usize;
					if let Some(target) = launchables.get(idx) {
						self.session.launch(target.exe_name());
						self.open_app_window(*target);
					}
				}
			}
			_ => {}
		}
	}

	fn paint_at_pointer(&mut self, win_id: u32) {
		let Some(pos) = self.windows.iter().position(|w| w.id == win_id) else {
			return;
		};
		let bounds = self.effective_bounds(&self.windows[pos]);
		let metrics = FrameMetrics::for_style(self.dwm_style, bounds, self.windows[pos].maximized);
		let cr = metrics.client_rect;
		let px = self.pointer_x - cr.x - 8;
		let py = self.pointer_y - cr.y - 32;
		if let Some(p) = self.windows[pos].paint.as_mut() {
			if px >= 0 && py >= 0 {
				p.paint_dot(px, py);
				self.dirty = true;
			}
		}
	}

	pub fn handle_key(&mut self, scancode: u32, pressed: bool) -> bool {
		let code = scancode & 0xFF;
		if code == 0x2A || code == 0x36 {
			self.shift_held = pressed;
			return false;
		}
		if !pressed {
			return false;
		}
		if code == 0x01 {
			if self.start_open {
				self.start_open = false;
				self.dirty = true;
				return true;
			}
			if let Some(id) = self.active_win_id {
				if let Some(w) = self.windows.iter_mut().find(|w| w.id == id && !w.minimized) {
					if w.app == WasmAppKind::Calculator {
						w.calc.press('C');
						self.dirty = true;
						return true;
					}
				}
			}
			return false;
		}
		if scancode == 0xE05B || scancode == 0xE05C {
			if taskbar_height_for(self.edition) > 0 {
				self.start_open = !self.start_open;
				self.dirty = true;
				return true;
			}
			return false;
		}

		let Some(active_id) = self.active_win_id else {
			return false;
		};
		let Some(pos) = self.windows.iter().position(|w| w.id == active_id && !w.minimized) else {
			return false;
		};
		let app = self.windows[pos].app;

		match app {
			WasmAppKind::CmdPrompt | WasmAppKind::PowerShell => {
				if code == 0x0E {
					if self.windows[pos].input_buf.pop().is_some() {
						self.dirty = true;
					}
					return self.dirty;
				}
				if code == 0x1C {
					let line = std::mem::take(&mut self.windows[pos].input_buf);
					let trimmed = line.trim().to_string();
					let prompt = if app == WasmAppKind::PowerShell {
						format!("PS C:\\Users\\User> {}", line)
					} else {
						format!("C:\\Users\\User>{}", line)
					};
					if trimmed.eq_ignore_ascii_case("cls") || trimmed.eq_ignore_ascii_case("clear") {
						self.windows[pos].lines.clear();
						self.dirty = true;
						return true;
					}
					if trimmed.eq_ignore_ascii_case("exit") {
						self.windows.remove(pos);
						self.active_win_id = self.windows.iter().rev().find(|w| !w.minimized).map(|w| w.id);
						self.dirty = true;
						return true;
					}
					let mut out_lines = vec![prompt];
					if !trimmed.is_empty() {
						if app == WasmAppKind::PowerShell {
							let res = run_powershell(&mut self.ps_env, &[&trimmed]);
							for l in res.stdout.lines() {
								out_lines.push(l.to_string());
							}
							for l in res.stderr.lines() {
								out_lines.push(l.to_string());
							}
						} else {
							let res = self.cmd.run_batch(&trimmed, "C:\\Users\\User\\interactive.cmd", &[]);
							for l in res.stdout.lines() {
								out_lines.push(l.to_string());
							}
							for l in res.stderr.lines() {
								out_lines.push(l.to_string());
							}
						}
					}
					self.windows[pos].lines.extend(out_lines);
					if self.windows[pos].lines.len() > 22 {
						let drain = self.windows[pos].lines.len() - 22;
						self.windows[pos].lines.drain(0..drain);
					}
					self.dirty = true;
					return true;
				}
				if let Some(ch) = scancode_to_ascii(code as u8, self.shift_held) {
					self.windows[pos].input_buf.push(ch);
					self.dirty = true;
					return true;
				}
				false
			}
			WasmAppKind::Notepad => {
				if code == 0x0E {
					if let Some(last) = self.windows[pos].lines.last_mut() {
						if last.pop().is_none() && self.windows[pos].lines.len() > 1 {
							self.windows[pos].lines.pop();
						}
						self.dirty = true;
						return true;
					}
					return false;
				}
				if code == 0x1C {
					self.windows[pos].lines.push(String::new());
					if self.windows[pos].lines.len() > 24 {
						self.windows[pos].lines.remove(0);
					}
					self.dirty = true;
					return true;
				}
				if let Some(ch) = scancode_to_ascii(code as u8, self.shift_held) {
					if self.windows[pos].lines.is_empty() {
						self.windows[pos].lines.push(String::new());
					}
					if let Some(last) = self.windows[pos].lines.last_mut() {
						last.push(ch);
					}
					self.dirty = true;
					return true;
				}
				false
			}
			WasmAppKind::Calculator => {
				if code == 0x1C {
					self.windows[pos].calc.press('=');
					self.dirty = true;
					return true;
				}
				if code == 0x0E {
					self.windows[pos].calc.press('C');
					self.dirty = true;
					return true;
				}
				if let Some(ch) = scancode_to_ascii(code as u8, self.shift_held) {
					if matches!(ch, '0'..='9' | '.' | '+' | '-' | '*' | '/' | '=' | 'c' | 'C') {
						self.windows[pos].calc.press(ch);
						self.dirty = true;
						return true;
					}
				}
				false
			}
			_ => false,
		}
	}

	pub fn tick(&mut self, dt_ms: f64) -> bool {
		if dt_ms > 0.0 && dt_ms.is_finite() {
			let prev_sec = (self.elapsed_ms / 500.0) as u64;
			self.elapsed_ms += dt_ms;
			let next_sec = (self.elapsed_ms / 500.0) as u64;
			if next_sec != prev_sec {
				self.cpu_history.rotate_left(1);
				self.mem_history.rotate_left(1);
				let wave = ((next_sec * 13 + self.windows.len() as u64 * 5) % 24) as u8;
				self.cpu_history[39] = 6 + wave;
				self.mem_history[39] = (30 + (self.windows.len() as u8 * 3).min(40)).min(88);
				self.dirty = true;
			}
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
		match self.edition {
			WindowsEdition::Win11 => {
				let cx = (self.width as i32 / 2) - 108;
				Rect::new(cx.max(8), tb_y + 6, 36, (tb_h - 12).max(20))
			}
			WindowsEdition::WinVista | WindowsEdition::Win7 => {
				Rect::new(6, tb_y + 2, 36, (tb_h - 4).max(32))
			}
			WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win10 => {
				Rect::new(0, tb_y, 44, tb_h)
			}
			_ => Rect::new(4, tb_y + 3, 66, (tb_h - 6).max(20)),
		}
	}

	fn start_menu_rect(&self, tb_y: i32) -> Rect {
		let menu_w = if matches!(self.edition, WindowsEdition::WinVista | WindowsEdition::Win7) {
			360
		} else {
			264
		};
		let menu_h = 36 + (START_MENU_ITEMS.len() as i32) * 28 + 38;
		let x = if matches!(self.edition, WindowsEdition::Win11) {
			((self.width as i32 - menu_w) / 2).max(8)
		} else {
			4
		};
		Rect::new(x, (tb_y - menu_h - 2).max(8), menu_w, menu_h)
	}

	pub fn render_internal(&mut self) {
		self.framebuffer.pixels.copy_from_slice(&self.wallpaper.pixels);

		for icon in &self.desktop_icons {
			draw_desktop_icon(&mut self.framebuffer, icon, self.edition);
		}

		let active_id = self.active_win_id;
		let caret_on = ((self.elapsed_ms / 500.0) as u64) % 2 == 0;
		let win_snapshot: Vec<NativeWasmWindow> = self.windows.clone();
		for win in &win_snapshot {
			if win.minimized {
				continue;
			}
			let bounds = self.effective_bounds(win);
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
			spec.title_width = (measure_text(&win.title) as u32).max(64);
			let metrics = render_window_frame(
				self.dwm_style,
				&self.wallpaper,
				&mut self.framebuffer,
				&spec,
				None,
				&mut self.blur_scratch,
			);
			let title_col = match self.dwm_style {
				DwmStyle::Classic => Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
				_ => Rgba8::new(0x10, 0x18, 0x24, 0xFF),
			};
			draw_text(
				&mut self.framebuffer,
				bounds.x + metrics.border_left as i32 + 10,
				bounds.y + ((metrics.titlebar_height as i32 - 12) / 2).max(4),
				&win.title,
				title_col,
			);

			let cr = metrics.client_rect;
			if cr.w > 0 && cr.h > 0 {
				render_window_client(
					&mut self.framebuffer,
					cr,
					win,
					self.edition,
					active && caret_on,
					&win_snapshot,
					&self.cpu_history,
					&self.mem_history,
				);
			}
		}

		// Render taskbar.
		let tb_h = taskbar_height_for(self.edition);
		if tb_h > 0 {
			let tb_y = self.height as i32 - tb_h;
			draw_taskbar_bg(&mut self.framebuffer, self.width as i32, tb_y, tb_h, self.edition);

			let start_rect = self.start_button_rect(tb_y, tb_h);
			draw_start_button(&mut self.framebuffer, start_rect, self.edition, self.start_open);

			let mut bx = start_rect.x + start_rect.w + 8;
			if matches!(
				self.edition,
				WindowsEdition::WinVista
					| WindowsEdition::Win7
					| WindowsEdition::Win8
					| WindowsEdition::Win81
					| WindowsEdition::Win10
					| WindowsEdition::Win11
			) {
				for app in PINNED_APPS {
					let pr = Rect::new(bx, tb_y + 4, 34, (tb_h - 8).max(20));
					draw_pinned_taskbar_icon(&mut self.framebuffer, pr, app);
					bx += 38;
				}
				bx += 6;
			}

			for win in &self.windows {
				let is_active = self.active_win_id == Some(win.id) && !win.minimized;
				let (btn_bg, btn_border, btn_fg) = match self.edition {
					WindowsEdition::Win95
					| WindowsEdition::Win98
					| WindowsEdition::WinMe
					| WindowsEdition::WinNt4
					| WindowsEdition::Win2000 => (
						if is_active {
							Rgba8::new(0xE8, 0xE6, 0xE0, 0xFF)
						} else {
							Rgba8::new(0xC8, 0xC4, 0xBC, 0xFF)
						},
						Rgba8::new(0x80, 0x80, 0x80, 0xFF),
						Rgba8::new(0x10, 0x10, 0x10, 0xFF),
					),
					WindowsEdition::Win11 => (
						if is_active {
							Rgba8::new(0xE2, 0xE8, 0xF0, 0xFF)
						} else {
							Rgba8::new(0xEC, 0xEE, 0xF2, 0xD8)
						},
						Rgba8::new(0xB8, 0xC4, 0xD4, 0xFF),
						Rgba8::new(0x18, 0x1C, 0x24, 0xFF),
					),
					_ => (
						if is_active {
							Rgba8::new(0x46, 0x7A, 0xB8, 0xD8)
						} else {
							Rgba8::new(0x22, 0x3A, 0x56, 0xB8)
						},
						Rgba8::new(0x88, 0xB8, 0xE8, 0xB0),
						Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
					),
				};
				let r = Rect::new(bx, tb_y + 4, 144, (tb_h - 8).max(16));
				self.framebuffer.fill_rect(r, btn_bg);
				draw_rect_outline(&mut self.framebuffer, r, btn_border);
				let label = truncate_to_width(&win.title, r.w - 14);
				draw_text(
					&mut self.framebuffer,
					r.x + 8,
					r.y + ((r.h - 12) / 2).max(2),
					&label,
					btn_fg,
				);
				bx += 150;
			}

			// Authentic system tray clock on the right.
			let clock_col = if matches!(
				self.edition,
				WindowsEdition::Win11
					| WindowsEdition::Win95
					| WindowsEdition::Win98
					| WindowsEdition::WinMe
					| WindowsEdition::WinNt4
					| WindowsEdition::Win2000
			) {
				Rgba8::new(0x18, 0x18, 0x18, 0xFF)
			} else {
				Rgba8::new(0xF4, 0xF8, 0xFF, 0xFF)
			};
			let total_mins = (self.elapsed_ms / 60_000.0) as u32;
			let hour = 12;
			let min = total_mins % 60;
			let time_str = format!("{}:{:02} PM", hour, min);
			let tw = measure_text(&time_str);
			draw_text(
				&mut self.framebuffer,
				(self.width as i32 - tw - 16).max(8),
				tb_y + ((tb_h - 12) / 2).max(4),
				&time_str,
				clock_col,
			);

			// Start Menu overlay when open.
			if self.start_open {
				let mr = self.start_menu_rect(tb_y);
				let ed_name = self.effective_edition_name();
				draw_start_menu(&mut self.framebuffer, mr, self.edition, ed_name);
			}
		}

		self.frame_count += 1;
		self.dirty = false;
	}

	pub fn build_status_json(&mut self) -> usize {
		let summary = self.session.session_summary();
		let (maj, min, build) = effective_version_tuple(self.edition, self.sub_edition);
		self.status_json = serde_json::json!({
			"engine": "native-win",
			"edition": self.effective_edition_name(),
			"version": format!("{}.{}.{}", maj, min, build),
			"width": self.width,
			"height": self.height,
			"frames": self.frame_count,
			"startOpen": self.start_open,
			"desktopIconCount": self.desktop_icons.len(),
			"dllCount": summary.registered_dll_count,
			"exeCount": summary.registered_exe_count,
			"processCount": summary.active_processes,
			"windows": self.windows.iter().map(|w| serde_json::json!({
				"id": w.id,
				"app": w.app.tag(),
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

fn draw_taskbar_bg(surf: &mut Surface, width: i32, tb_y: i32, tb_h: i32, edition: WindowsEdition) {
	match edition {
		WindowsEdition::WinVista | WindowsEdition::Win7 => {
			// Translucent Aero Glass taskbar with top specular highlight.
			for dy in 0..tb_h {
				let t = dy as f32 / tb_h.max(1) as f32;
				let top_col = Rgba8::new(0x28, 0x54, 0x82, 0xCC);
				let bot_col = Rgba8::new(0x0E, 0x24, 0x40, 0xDF);
				let col = if dy == 0 {
					Rgba8::new(0x10, 0x20, 0x34, 0xFF)
				} else if dy == 1 {
					Rgba8::new(0xA4, 0xD0, 0xF8, 0xD0)
				} else if dy < tb_h / 2 {
					Rgba8::new(0x38, 0x6C, 0xA0, 0xC8).lerp(top_col, t * 2.0)
				} else {
					top_col.lerp(bot_col, (t - 0.5) * 2.0)
				};
				surf.fill_rect(Rect::new(0, tb_y + dy, width, 1), col);
			}
		}
		WindowsEdition::WinXp => {
			for dy in 0..tb_h {
				let t = dy as f32 / tb_h.max(1) as f32;
				let col = if dy < 3 {
					Rgba8::new(0x4C, 0x8C, 0xF8, 0xFF)
				} else {
					Rgba8::new(0x24, 0x5E, 0xDC, 0xFF).lerp(Rgba8::new(0x19, 0x41, 0xA5, 0xFF), t)
				};
				surf.fill_rect(Rect::new(0, tb_y + dy, width, 1), col);
			}
		}
		WindowsEdition::Win95
		| WindowsEdition::Win98
		| WindowsEdition::WinMe
		| WindowsEdition::WinNt4
		| WindowsEdition::Win2000 => {
			surf.fill_rect(Rect::new(0, tb_y, width, tb_h), Rgba8::new(0xC0, 0xC0, 0xC0, 0xFF));
			surf.fill_rect(Rect::new(0, tb_y, width, 1), Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
		}
		WindowsEdition::Win11 => {
			surf.fill_rect(Rect::new(0, tb_y, width, tb_h), Rgba8::new(0xF3, 0xF4, 0xF6, 0xF0));
			surf.fill_rect(Rect::new(0, tb_y, width, 1), Rgba8::new(0xD8, 0xDC, 0xE2, 0xFF));
		}
		_ => {
			surf.fill_rect(Rect::new(0, tb_y, width, tb_h), Rgba8::new(0x14, 0x18, 0x20, 0xF2));
			surf.fill_rect(Rect::new(0, tb_y, width, 1), Rgba8::new(0x2A, 0x34, 0x44, 0xFF));
		}
	}
}

fn draw_start_button(surf: &mut Surface, r: Rect, edition: WindowsEdition, open: bool) {
	match edition {
		WindowsEdition::WinVista | WindowsEdition::Win7 => {
			// Real circular glossy Windows 7 Aero Start Orb with 4-quadrant Windows flag.
			let cx = r.x as f32 + r.w as f32 * 0.5;
			let cy = r.y as f32 + r.h as f32 * 0.5;
			let radius = (r.w.min(r.h) as f32 * 0.48).max(12.0);
			let y0 = (cy - radius - 1.0) as i32;
			let y1 = (cy + radius + 1.0) as i32;
			let x0 = (cx - radius - 1.0) as i32;
			let x1 = (cx + radius + 1.0) as i32;
			for py in y0..=y1 {
				for px in x0..=x1 {
					let dx = px as f32 - cx;
					let dy = py as f32 - cy;
					let dist = (dx * dx + dy * dy).sqrt();
					if dist <= radius {
						let ny = (dy / radius).clamp(-1.0, 1.0);
						let mut col = if open {
							Rgba8::new(0x28, 0x8A, 0xD8, 0xFF).lerp(Rgba8::new(0x0E, 0x44, 0x82, 0xFF), (ny + 1.0) * 0.5)
						} else {
							Rgba8::new(0x1E, 0x6A, 0xB4, 0xFF).lerp(Rgba8::new(0x08, 0x28, 0x52, 0xFF), (ny + 1.0) * 0.5)
						};
						// Top glossy glass specular crescent.
						if dy < -radius * 0.12 && dist < radius * 0.86 {
							let sheen = ((-dy / radius) * 0.65).clamp(0.0, 0.55);
							col = col.lerp(Rgba8::new(0xD8, 0xF2, 0xFF, 0xFF), sheen);
						}
						// Outer rim highlight.
						if dist > radius - 1.6 {
							col = Rgba8::new(0x8E, 0xCE, 0xFA, 0xFF);
						}
						surf.set_pixel(px, py, col);
					}
				}
			}
			// 4-quadrant Windows flag in the center of the orb.
			let fx = cx as i32;
			let fy = cy as i32;
			surf.fill_rect(Rect::new(fx - 7, fy - 7, 6, 6), Rgba8::new(0xF2, 0x50, 0x22, 0xFF));
			surf.fill_rect(Rect::new(fx + 1, fy - 7, 6, 6), Rgba8::new(0x7F, 0xBA, 0x00, 0xFF));
			surf.fill_rect(Rect::new(fx - 7, fy + 1, 6, 6), Rgba8::new(0x00, 0xA4, 0xEF, 0xFF));
			surf.fill_rect(Rect::new(fx + 1, fy + 1, 6, 6), Rgba8::new(0xFF, 0xB9, 0x00, 0xFF));
		}
		WindowsEdition::Win11 => {
			let bg = if open {
				Rgba8::new(0xDC, 0xE6, 0xF4, 0xFF)
			} else {
				Rgba8::new(0xE8, 0xEC, 0xF2, 0xFF)
			};
			surf.fill_rect(r, bg);
			let lx = r.x + (r.w - 14) / 2;
			let ly = r.y + (r.h - 14) / 2;
			let blue = Rgba8::new(0x00, 0x78, 0xD4, 0xFF);
			surf.fill_rect(Rect::new(lx, ly, 6, 6), blue);
			surf.fill_rect(Rect::new(lx + 8, ly, 6, 6), blue);
			surf.fill_rect(Rect::new(lx, ly + 8, 6, 6), blue);
			surf.fill_rect(Rect::new(lx + 8, ly + 8, 6, 6), blue);
		}
		WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win10 => {
			if open {
				surf.fill_rect(r, Rgba8::new(0x28, 0x34, 0x44, 0xFF));
			}
			let lx = r.x + (r.w - 14) / 2;
			let ly = r.y + (r.h - 14) / 2;
			let fg = Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF);
			surf.fill_rect(Rect::new(lx, ly, 6, 6), fg);
			surf.fill_rect(Rect::new(lx + 8, ly, 6, 6), fg);
			surf.fill_rect(Rect::new(lx, ly + 8, 6, 6), fg);
			surf.fill_rect(Rect::new(lx + 8, ly + 8, 6, 6), fg);
		}
		WindowsEdition::WinXp => {
			let bg = if open {
				Rgba8::new(0x2E, 0x82, 0x2E, 0xFF)
			} else {
				Rgba8::new(0x3B, 0x9C, 0x3B, 0xFF)
			};
			surf.fill_rect(r, bg);
			draw_text(
				surf,
				r.x + 14,
				r.y + ((r.h - 12) / 2).max(2),
				"start",
				Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
			);
		}
		_ => {
			surf.fill_rect(r, Rgba8::new(0xD4, 0xD0, 0xC8, 0xFF));
			draw_rect_outline(surf, r, Rgba8::new(0x60, 0x60, 0x60, 0xFF));
			draw_text(
				surf,
				r.x + 14,
				r.y + ((r.h - 12) / 2).max(2),
				"Start",
				Rgba8::new(0x10, 0x10, 0x10, 0xFF),
			);
		}
	}
}

fn draw_pinned_taskbar_icon(surf: &mut Surface, r: Rect, app: WasmAppKind) {
	surf.fill_rect(r, Rgba8::new(0xFF, 0xFF, 0xFF, 0x1A));
	let cx = r.x + 7;
	let cy = r.y + ((r.h - 16) / 2).max(2);
	match app {
		WasmAppKind::Explorer => {
			surf.fill_rect(Rect::new(cx, cy + 3, 20, 13), Rgba8::new(0xE8, 0xB8, 0x38, 0xFF));
			surf.fill_rect(Rect::new(cx + 2, cy, 8, 4), Rgba8::new(0xF6, 0xD4, 0x64, 0xFF));
		}
		WasmAppKind::CmdPrompt => {
			surf.fill_rect(Rect::new(cx, cy + 1, 20, 15), Rgba8::new(0x14, 0x14, 0x18, 0xFF));
			surf.fill_rect(Rect::new(cx, cy + 1, 20, 3), Rgba8::new(0x3C, 0x74, 0xB8, 0xFF));
			draw_text(surf, cx + 3, cy + 4, ">_", Rgba8::new(0xE8, 0xE8, 0xE8, 0xFF));
		}
		WasmAppKind::Notepad => {
			surf.fill_rect(Rect::new(cx + 2, cy + 1, 16, 15), Rgba8::new(0xF4, 0xF8, 0xFF, 0xFF));
			surf.fill_rect(Rect::new(cx + 2, cy + 1, 16, 3), Rgba8::new(0x38, 0x84, 0xD8, 0xFF));
			surf.fill_rect(Rect::new(cx + 5, cy + 7, 10, 1), Rgba8::new(0x70, 0x88, 0xA4, 0xFF));
			surf.fill_rect(Rect::new(cx + 5, cy + 10, 10, 1), Rgba8::new(0x70, 0x88, 0xA4, 0xFF));
		}
		_ => {
			surf.fill_rect(Rect::new(cx + 2, cy + 2, 16, 14), Rgba8::new(0x50, 0x84, 0xC8, 0xFF));
		}
	}
}

fn draw_start_menu(surf: &mut Surface, mr: Rect, edition: WindowsEdition, ed_name: &str) {
	if matches!(edition, WindowsEdition::WinVista | WindowsEdition::Win7) {
		// Windows 7 two-column Aero Start Menu.
		surf.fill_rect(mr, Rgba8::new(0x1A, 0x36, 0x56, 0xEB));
		draw_rect_outline(surf, mr, Rgba8::new(0x88, 0xB8, 0xE4, 0xE0));
		let left_w = 224;
		// White left programs column.
		surf.fill_rect(
			Rect::new(mr.x + 8, mr.y + 8, left_w, mr.h - 44),
			Rgba8::new(0xFC, 0xFC, 0xFC, 0xFF),
		);
		draw_text(surf, mr.x + 16, mr.y + 14, ed_name, Rgba8::new(0x14, 0x34, 0x62, 0xFF));
		for (i, (item, _)) in START_MENU_ITEMS.iter().enumerate() {
			let iy = mr.y + 36 + (i as i32) * 28;
			draw_text(surf, mr.x + 18, iy + 6, item, Rgba8::new(0x18, 0x1C, 0x24, 0xFF));
		}
		// Right translucent Places column.
		let rx = mr.x + left_w + 18;
		let places = ["User", "Documents", "Pictures", "Computer", "Control Panel", "Default Programs"];
		for (i, p) in places.iter().enumerate() {
			draw_text(surf, rx, mr.y + 24 + (i as i32) * 28, p, Rgba8::new(0xF0, 0xF6, 0xFF, 0xFF));
		}
		// Bottom search box & Shut down button.
		surf.fill_rect(Rect::new(mr.x + 8, mr.y + mr.h - 30, left_w, 22), Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
		draw_text(
			surf,
			mr.x + 14,
			mr.y + mr.h - 25,
			"Search programs and files",
			Rgba8::new(0x70, 0x78, 0x84, 0xFF),
		);
		surf.fill_rect(Rect::new(rx, mr.y + mr.h - 30, 86, 22), Rgba8::new(0x36, 0x5E, 0x88, 0xFF));
		draw_rect_outline(surf, Rect::new(rx, mr.y + mr.h - 30, 86, 22), Rgba8::new(0x90, 0xBC, 0xE8, 0xFF));
		draw_text(surf, rx + 12, mr.y + mr.h - 25, "Shut down", Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
		return;
	}

	let (menu_bg, header_bg, text_col) = match edition {
		WindowsEdition::Win95
		| WindowsEdition::Win98
		| WindowsEdition::WinMe
		| WindowsEdition::WinNt4
		| WindowsEdition::Win2000 => (
			Rgba8::new(0xD4, 0xD0, 0xC8, 0xFF),
			Rgba8::new(0x0A, 0x24, 0x6A, 0xFF),
			Rgba8::new(0x10, 0x10, 0x10, 0xFF),
		),
		WindowsEdition::Win11 => (
			Rgba8::new(0xF6, 0xF7, 0xFA, 0xFA),
			Rgba8::new(0x00, 0x67, 0xC0, 0xFF),
			Rgba8::new(0x18, 0x1C, 0x24, 0xFF),
		),
		_ => (
			Rgba8::new(0x1E, 0x28, 0x3A, 0xF5),
			Rgba8::new(0x00, 0x5A, 0x9E, 0xFF),
			Rgba8::new(0xF2, 0xF6, 0xFF, 0xFF),
		),
	};
	surf.fill_rect(mr, menu_bg);
	surf.fill_rect(Rect::new(mr.x, mr.y, mr.w, 30), header_bg);
	draw_text(surf, mr.x + 12, mr.y + 9, ed_name, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
	for (i, (item, _)) in START_MENU_ITEMS.iter().enumerate() {
		let iy = mr.y + 36 + (i as i32) * 28;
		draw_text(surf, mr.x + 14, iy + 7, item, text_col);
	}
}

fn build_desktop_icons(
	edition: WindowsEdition,
	sub: ClassicSubEdition,
	height: u32,
) -> Vec<DesktopIcon> {
	if matches!(edition, WindowsEdition::Win31)
		&& matches!(sub, ClassicSubEdition::Win101 | ClassicSubEdition::Win203)
	{
		return Vec::new();
	}
	let computer_label = match edition {
		WindowsEdition::Win10 | WindowsEdition::Win11 => "This PC",
		WindowsEdition::WinVista | WindowsEdition::Win7 | WindowsEdition::Win8 | WindowsEdition::Win81 => {
			"Computer"
		}
		_ => "My Computer",
	};
	let mut defs: Vec<(&'static str, WasmAppKind)> = vec![
		(computer_label, WasmAppKind::Explorer),
		("Command Prompt", WasmAppKind::CmdPrompt),
		("Notepad", WasmAppKind::Notepad),
		("Calculator", WasmAppKind::Calculator),
		("Paint", WasmAppKind::Paint),
		("Control Panel", WasmAppKind::ControlPanel),
		("Task Manager", WasmAppKind::TaskManager),
	];
	if !matches!(
		edition,
		WindowsEdition::Win31
			| WindowsEdition::Win95
			| WindowsEdition::Win98
			| WindowsEdition::WinMe
			| WindowsEdition::WinNt4
			| WindowsEdition::Win2000
	) {
		defs.insert(2, ("PowerShell", WasmAppKind::PowerShell));
	}

	let work_h = (height as i32 - taskbar_height_for(edition) - 16).max(160);
	let cell_w = 88;
	let cell_h = 72;
	let rows = (work_h / cell_h).max(1) as usize;
	defs.into_iter()
		.enumerate()
		.map(|(i, (label, app))| {
			let col = (i / rows) as i32;
			let row = (i % rows) as i32;
			DesktopIcon {
				label,
				app,
				rect: Rect::new(10 + col * cell_w, 12 + row * cell_h, cell_w - 4, cell_h - 4),
				selected: false,
			}
		})
		.collect()
}

fn draw_desktop_icon(surf: &mut Surface, icon: &DesktopIcon, edition: WindowsEdition) {
	if icon.selected {
		surf.fill_rect(icon.rect, Rgba8::new(0x32, 0x7A, 0xD4, 0x9C));
		draw_rect_outline(surf, icon.rect, Rgba8::new(0xA8, 0xD2, 0xFF, 0xCC));
	}
	let ix = icon.rect.x + (icon.rect.w - 30) / 2;
	let iy = icon.rect.y + 6;
	let badge_col = match icon.app {
		WasmAppKind::Explorer => Rgba8::new(0xE8, 0xB8, 0x38, 0xFF),
		WasmAppKind::CmdPrompt => Rgba8::new(0x16, 0x18, 0x1E, 0xFF),
		WasmAppKind::PowerShell => Rgba8::new(0x01, 0x24, 0x56, 0xFF),
		WasmAppKind::Notepad => Rgba8::new(0xF4, 0xF8, 0xFF, 0xFF),
		WasmAppKind::Calculator => Rgba8::new(0x36, 0x6A, 0x9C, 0xFF),
		WasmAppKind::Paint => Rgba8::new(0xE0, 0x60, 0x90, 0xFF),
		WasmAppKind::ControlPanel => Rgba8::new(0x3C, 0x8C, 0xD8, 0xFF),
		WasmAppKind::TaskManager => Rgba8::new(0x20, 0x88, 0x48, 0xFF),
		_ => Rgba8::new(0x60, 0x80, 0xB0, 0xFF),
	};
	surf.fill_rect(Rect::new(ix, iy, 30, 26), badge_col);
	surf.fill_rect(Rect::new(ix + 2, iy + 2, 26, 4), Rgba8::new(0xFF, 0xFF, 0xFF, 0x60));
	draw_rect_outline(surf, Rect::new(ix, iy, 30, 26), Rgba8::new(0x10, 0x18, 0x24, 0x60));

	let label_col = if matches!(edition, WindowsEdition::Win31) {
		Rgba8::new(0x10, 0x10, 0x10, 0xFF)
	} else {
		Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF)
	};
	let shown = truncate_to_width(icon.label, icon.rect.w - 4);
	let lw = measure_text(&shown);
	let lx = icon.rect.x + ((icon.rect.w - lw) / 2).max(2);
	if !matches!(edition, WindowsEdition::Win31) {
		draw_text(surf, lx + 1, icon.rect.y + 39, &shown, Rgba8::new(0x00, 0x00, 0x00, 0xA0));
	}
	draw_text(surf, lx, icon.rect.y + 38, &shown, label_col);
}

#[allow(clippy::too_many_arguments)]
fn render_window_client(
	surf: &mut Surface,
	cr: Rect,
	win: &NativeWasmWindow,
	edition: WindowsEdition,
	caret_on: bool,
	all_windows: &[NativeWasmWindow],
	cpu_history: &[u8; 40],
	mem_history: &[u8; 40],
) {
	match win.app {
		WasmAppKind::CmdPrompt | WasmAppKind::PowerShell => {
			let bg = if win.app == WasmAppKind::PowerShell {
				Rgba8::new(0x01, 0x24, 0x56, 0xFF)
			} else {
				Rgba8::new(0x0C, 0x0C, 0x0C, 0xFF)
			};
			let fg = Rgba8::new(0xE0, 0xE0, 0xE0, 0xFF);
			surf.fill_rect(cr, bg);
			let mut ty = cr.y + 8;
			for line in &win.lines {
				if ty + 14 >= cr.y + cr.h {
					break;
				}
				draw_text(surf, cr.x + 8, ty, line, fg);
				ty += 15;
			}
			if ty + 14 < cr.y + cr.h {
				let cursor = if caret_on { "_" } else { "" };
				let prompt = if win.app == WasmAppKind::PowerShell {
					format!("PS C:\\Users\\User> {}{}", win.input_buf, cursor)
				} else {
					format!("C:\\Users\\User>{}{}", win.input_buf, cursor)
				};
				draw_text(surf, cr.x + 8, ty, &prompt, Rgba8::new(0xF8, 0xF8, 0xF8, 0xFF));
			}
		}
		WasmAppKind::Notepad => {
			surf.fill_rect(cr, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
			// Menubar.
			let menu_h = 22;
			surf.fill_rect(Rect::new(cr.x, cr.y, cr.w, menu_h), Rgba8::new(0xF4, 0xF6, 0xFA, 0xFF));
			surf.fill_rect(Rect::new(cr.x, cr.y + menu_h - 1, cr.w, 1), Rgba8::new(0xD4, 0xDA, 0xE4, 0xFF));
			draw_text(
				surf,
				cr.x + 8,
				cr.y + 5,
				"File   Edit   Format   View   Help",
				Rgba8::new(0x18, 0x18, 0x18, 0xFF),
			);

			let status_h = 22;
			let sb_w = 16;
			let sb_h = 16;
			let doc_w = (cr.w - sb_w).max(40);
			let doc_h = (cr.h - menu_h - status_h - sb_h).max(32);

			// Editable text area.
			let mut ty = cr.y + menu_h + 6;
			let line_count = win.lines.len().max(1);
			let last_col = win.lines.last().map(|l| l.len()).unwrap_or(0) + 1;
			for (i, line) in win.lines.iter().enumerate() {
				if ty + 14 >= cr.y + menu_h + doc_h {
					break;
				}
				draw_text(surf, cr.x + 8, ty, line, Rgba8::new(0x14, 0x14, 0x14, 0xFF));
				if caret_on && i + 1 == win.lines.len() {
					let cx = cr.x + 8 + measure_text(line);
					surf.fill_rect(Rect::new(cx, ty, 1, 13), Rgba8::new(0x10, 0x10, 0x10, 0xFF));
				}
				ty += 16;
			}

			// Vertical scrollbar.
			let vsb = Rect::new(cr.x + doc_w, cr.y + menu_h, sb_w, doc_h);
			surf.fill_rect(vsb, Rgba8::new(0xF0, 0xF0, 0xF0, 0xFF));
			surf.fill_rect(Rect::new(vsb.x + 2, vsb.y + 18, sb_w - 4, (doc_h / 3).max(24)), Rgba8::new(0xCC, 0xD0, 0xD8, 0xFF));
			draw_rect_outline(surf, vsb, Rgba8::new(0xD8, 0xDC, 0xE2, 0xFF));

			// Horizontal scrollbar.
			let hsb = Rect::new(cr.x, cr.y + menu_h + doc_h, doc_w, sb_h);
			surf.fill_rect(hsb, Rgba8::new(0xF0, 0xF0, 0xF0, 0xFF));
			surf.fill_rect(Rect::new(hsb.x + 18, hsb.y + 2, (doc_w / 3).max(24), sb_h - 4), Rgba8::new(0xCC, 0xD0, 0xD8, 0xFF));
			draw_rect_outline(surf, hsb, Rgba8::new(0xD8, 0xDC, 0xE2, 0xFF));

			// Status bar.
			let sy = cr.y + cr.h - status_h;
			surf.fill_rect(Rect::new(cr.x, sy, cr.w, status_h), Rgba8::new(0xF2, 0xF4, 0xF8, 0xFF));
			surf.fill_rect(Rect::new(cr.x, sy, cr.w, 1), Rgba8::new(0xD4, 0xDA, 0xE4, 0xFF));
			let status_str = format!("Ln {}, Col {}", line_count, last_col);
			let sw = measure_text(&status_str);
			draw_text(
				surf,
				(cr.x + cr.w - sw - 16).max(cr.x + 8),
				sy + 5,
				&status_str,
				Rgba8::new(0x28, 0x28, 0x28, 0xFF),
			);
		}
		WasmAppKind::TaskManager => {
			surf.fill_rect(cr, Rgba8::new(0xF0, 0xF0, 0xF0, 0xFF));
			// Menubar.
			surf.fill_rect(Rect::new(cr.x, cr.y, cr.w, 22), Rgba8::new(0xF6, 0xF8, 0xFC, 0xFF));
			surf.fill_rect(Rect::new(cr.x, cr.y + 21, cr.w, 1), Rgba8::new(0xD4, 0xDA, 0xE4, 0xFF));
			draw_text(
				surf,
				cr.x + 8,
				cr.y + 5,
				"File   Options   View   Help",
				Rgba8::new(0x18, 0x18, 0x18, 0xFF),
			);

			// Clickable Tabs: Applications | Processes | Performance.
			let tabs = [
				("Applications", TaskMgrTab::Applications, 8, 96),
				("Processes", TaskMgrTab::Processes, 106, 86),
				("Performance", TaskMgrTab::Performance, 194, 98),
			];
			for (label, tab, tx, tw) in tabs {
				let active = win.taskmgr_tab == tab;
				let tr = Rect::new(cr.x + tx, cr.y + 25, tw, 23);
				surf.fill_rect(
					tr,
					if active {
						Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF)
					} else {
						Rgba8::new(0xE4, 0xE8, 0xEE, 0xFF)
					},
				);
				draw_rect_outline(surf, tr, Rgba8::new(0xB8, 0xC0, 0xCC, 0xFF));
				draw_text(surf, tr.x + 10, tr.y + 5, label, Rgba8::new(0x14, 0x14, 0x14, 0xFF));
			}

			let body = Rect::new(cr.x + 8, cr.y + 48, (cr.w - 16).max(60), (cr.h - 76).max(60));
			surf.fill_rect(body, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
			draw_rect_outline(surf, body, Rgba8::new(0xB8, 0xC0, 0xCC, 0xFF));

			let sys_procs: [(&str, &str, &str, &str); 10] = [
				("System Idle Process", "0", "88", "24 K"),
				("System", "4", "01", "268 K"),
				("smss.exe", "248", "00", "1,120 K"),
				("csrss.exe", "336", "00", "4,240 K"),
				("wininit.exe", "384", "00", "4,512 K"),
				("services.exe", "432", "00", "9,140 K"),
				("lsass.exe", "448", "00", "11,280 K"),
				("svchost.exe", "612", "01", "18,640 K"),
				("dwm.exe", "824", "02", "24,320 K"),
				("explorer.exe", "1024", "02", "36,480 K"),
			];

			match win.taskmgr_tab {
				TaskMgrTab::Applications => {
					surf.fill_rect(Rect::new(body.x + 1, body.y + 1, body.w - 2, 22), Rgba8::new(0xEC, 0xF0, 0xF6, 0xFF));
					draw_text(surf, body.x + 10, body.y + 5, "Task", Rgba8::new(0x18, 0x18, 0x18, 0xFF));
					draw_text(surf, body.x + body.w - 92, body.y + 5, "Status", Rgba8::new(0x18, 0x18, 0x18, 0xFF));
					for (i, w) in all_windows.iter().enumerate() {
						let ry = body.y + 26 + (i as i32) * 20;
						if ry + 18 >= body.y + body.h {
							break;
						}
						if i == win.selected_row {
							surf.fill_rect(Rect::new(body.x + 2, ry, body.w - 4, 18), Rgba8::new(0xD8, 0xEA, 0xFC, 0xFF));
						}
						draw_text(surf, body.x + 10, ry + 3, &w.title, Rgba8::new(0x18, 0x18, 0x18, 0xFF));
						draw_text(surf, body.x + body.w - 92, ry + 3, "Running", Rgba8::new(0x18, 0x64, 0x28, 0xFF));
					}
				}
				TaskMgrTab::Processes => {
					surf.fill_rect(Rect::new(body.x + 1, body.y + 1, body.w - 2, 22), Rgba8::new(0xEC, 0xF0, 0xF6, 0xFF));
					draw_text(surf, body.x + 10, body.y + 5, "Image Name", Rgba8::new(0x18, 0x18, 0x18, 0xFF));
					draw_text(surf, body.x + 190, body.y + 5, "PID", Rgba8::new(0x18, 0x18, 0x18, 0xFF));
					draw_text(surf, body.x + 260, body.y + 5, "CPU", Rgba8::new(0x18, 0x18, 0x18, 0xFF));
					draw_text(surf, body.x + 320, body.y + 5, "Mem Usage", Rgba8::new(0x18, 0x18, 0x18, 0xFF));
					let mut row_idx = 0usize;
					for (name, pid, cpu, mem) in sys_procs {
						let ry = body.y + 26 + (row_idx as i32) * 20;
						if ry + 18 >= body.y + body.h {
							break;
						}
						if row_idx == win.selected_row {
							surf.fill_rect(Rect::new(body.x + 2, ry, body.w - 4, 18), Rgba8::new(0xD8, 0xEA, 0xFC, 0xFF));
						}
						draw_text(surf, body.x + 10, ry + 3, name, Rgba8::new(0x18, 0x18, 0x18, 0xFF));
						draw_text(surf, body.x + 190, ry + 3, pid, Rgba8::new(0x18, 0x18, 0x18, 0xFF));
						draw_text(surf, body.x + 260, ry + 3, cpu, Rgba8::new(0x18, 0x18, 0x18, 0xFF));
						draw_text(surf, body.x + 320, ry + 3, mem, Rgba8::new(0x18, 0x18, 0x18, 0xFF));
						row_idx += 1;
					}
					for w in all_windows {
						let ry = body.y + 26 + (row_idx as i32) * 20;
						if ry + 18 >= body.y + body.h {
							break;
						}
						if row_idx == win.selected_row {
							surf.fill_rect(Rect::new(body.x + 2, ry, body.w - 4, 18), Rgba8::new(0xD8, 0xEA, 0xFC, 0xFF));
						}
						let pid = format!("{}", 1200 + w.id * 16);
						draw_text(surf, body.x + 10, ry + 3, &w.exe, Rgba8::new(0x18, 0x18, 0x18, 0xFF));
						draw_text(surf, body.x + 190, ry + 3, &pid, Rgba8::new(0x18, 0x18, 0x18, 0xFF));
						draw_text(surf, body.x + 260, ry + 3, "01", Rgba8::new(0x18, 0x18, 0x18, 0xFF));
						draw_text(surf, body.x + 320, ry + 3, "6,420 K", Rgba8::new(0x18, 0x18, 0x18, 0xFF));
						row_idx += 1;
					}
				}
				TaskMgrTab::Performance => {
					let half_h = ((body.h - 24) / 2).max(56);
					draw_perf_graph(
						surf,
						Rect::new(body.x + 12, body.y + 20, (body.w - 24).max(80), half_h - 16),
						"CPU Usage History",
						cpu_history,
						Rgba8::new(0x00, 0xF0, 0x38, 0xFF),
					);
					draw_perf_graph(
						surf,
						Rect::new(body.x + 12, body.y + half_h + 22, (body.w - 24).max(80), half_h - 16),
						"Physical Memory Usage History",
						mem_history,
						Rgba8::new(0xF0, 0xE0, 0x20, 0xFF),
					);
				}
			}

			// Status bar.
			let sy = cr.y + cr.h - 22;
			surf.fill_rect(Rect::new(cr.x, sy, cr.w, 22), Rgba8::new(0xE8, 0xEC, 0xF2, 0xFF));
			let cpu_cur = cpu_history[39];
			let mem_cur = mem_history[39];
			let footer = format!(
				"Processes: {}     CPU Usage: {}%     Physical Memory: {}%",
				sys_procs.len() + all_windows.len(),
				cpu_cur,
				mem_cur
			);
			draw_text(surf, cr.x + 10, sy + 5, &footer, Rgba8::new(0x1C, 0x1C, 0x1C, 0xFF));
		}
		WasmAppKind::Explorer | WasmAppKind::ControlPanel => {
			surf.fill_rect(cr, Rgba8::new(0xFC, 0xFC, 0xFC, 0xFF));
			surf.fill_rect(Rect::new(cr.x, cr.y, cr.w, 30), Rgba8::new(0xEA, 0xEE, 0xF4, 0xFF));
			surf.fill_rect(Rect::new(cr.x + 6, cr.y + 4, 48, 22), Rgba8::new(0xD4, 0xDC, 0xE8, 0xFF));
			draw_text(surf, cr.x + 14, cr.y + 9, "< Up", Rgba8::new(0x14, 0x1C, 0x28, 0xFF));
			surf.fill_rect(
				Rect::new(cr.x + 62, cr.y + 4, (cr.w - 70).max(40), 22),
				Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
			);
			draw_rect_outline(
				surf,
				Rect::new(cr.x + 62, cr.y + 4, (cr.w - 70).max(40), 22),
				Rgba8::new(0xB8, 0xC4, 0xD4, 0xFF),
			);
			draw_text(
				surf,
				cr.x + 68,
				cr.y + 9,
				win.explorer_loc.path_label(edition),
				Rgba8::new(0x18, 0x20, 0x2C, 0xFF),
			);
			let entries = win.explorer_loc.entries();
			for (i, (name, detail, _)) in entries.iter().enumerate() {
				let ry = cr.y + 38 + (i as i32) * 24;
				if ry + 20 >= cr.y + cr.h {
					break;
				}
				if i == win.selected_row {
					surf.fill_rect(
						Rect::new(cr.x + 6, ry, (cr.w - 12).max(20), 22),
						Rgba8::new(0xD8, 0xEA, 0xFC, 0xFF),
					);
				}
				let row_text = format!("{}  -  {}", name, detail);
				draw_text(surf, cr.x + 14, ry + 5, &row_text, Rgba8::new(0x16, 0x16, 0x16, 0xFF));
			}
		}
		WasmAppKind::Calculator => {
			surf.fill_rect(cr, Rgba8::new(0xF0, 0xF2, 0xF6, 0xFF));
			let disp = Rect::new(cr.x + 10, cr.y + 8, (cr.w - 20).max(60), 34);
			surf.fill_rect(disp, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
			draw_rect_outline(surf, disp, Rgba8::new(0xB4, 0xBE, 0xCC, 0xFF));
			let dw = measure_text(&win.calc.display);
			draw_text(
				surf,
				(disp.x + disp.w - dw - 10).max(disp.x + 8),
				disp.y + 11,
				&win.calc.display,
				Rgba8::new(0x10, 0x10, 0x10, 0xFF),
			);
			let keys: [[&str; 4]; 4] = [
				["7", "8", "9", "/"],
				["4", "5", "6", "*"],
				["1", "2", "3", "-"],
				["C", "0", "=", "+"],
			];
			let grid_y = cr.y + 50;
			let btn_w = ((cr.w - 20) / 4).max(36);
			let btn_h = ((cr.h - 66) / 4).max(28);
			for (r, row) in keys.iter().enumerate() {
				for (c, label) in row.iter().enumerate() {
					let bx = cr.x + 10 + (c as i32) * btn_w;
					let by = grid_y + (r as i32) * btn_h;
					let bg = if *label == "=" {
						Rgba8::new(0x00, 0x67, 0xC0, 0xFF)
					} else {
						Rgba8::new(0xDF, 0xE4, 0xEC, 0xFF)
					};
					let fg = if *label == "=" {
						Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF)
					} else {
						Rgba8::new(0x14, 0x14, 0x14, 0xFF)
					};
					surf.fill_rect(Rect::new(bx + 2, by + 2, btn_w - 4, btn_h - 4), bg);
					draw_text(surf, bx + btn_w / 2 - 4, by + btn_h / 2 - 6, label, fg);
				}
			}
		}
		WasmAppKind::Paint => {
			surf.fill_rect(cr, Rgba8::new(0xE8, 0xEC, 0xF0, 0xFF));
			let active_idx = win.paint.as_ref().map(|p| p.color_idx).unwrap_or(0);
			for (i, col) in PAINT_PALETTE.iter().enumerate() {
				let sx = cr.x + 8 + (i as i32) * 24;
				let sy = cr.y + 5;
				if i == active_idx {
					surf.fill_rect(Rect::new(sx - 2, sy - 2, 22, 22), Rgba8::new(0x00, 0x78, 0xD4, 0xFF));
				}
				surf.fill_rect(Rect::new(sx, sy, 18, 18), *col);
			}
			if let Some(p) = win.paint.as_ref() {
				let max_w = (cr.w - 16).max(0) as u32;
				let max_h = (cr.h - 40).max(0) as u32;
				let cw = p.canvas_w.min(max_w);
				let ch = p.canvas_h.min(max_h);
				for py in 0..ch {
					let row = (py * p.canvas_w) as usize;
					for px in 0..cw {
						surf.set_pixel(cr.x + 8 + px as i32, cr.y + 32 + py as i32, p.pixels[row + px as usize]);
					}
				}
			}
		}
		WasmAppKind::MsDosExecutive | WasmAppKind::ProgramManager => {
			surf.fill_rect(cr, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
			let mut ty = cr.y + 10;
			for line in &win.lines {
				draw_text(surf, cr.x + 10, ty, line, Rgba8::new(0x10, 0x10, 0x10, 0xFF));
				ty += 18;
			}
			let items = [
				"Command Prompt (CMD.EXE)",
				"Notepad (NOTEPAD.EXE)",
				"Calculator (CALC.EXE)",
				"Paintbrush (MSPAINT.EXE)",
				"File Manager (EXPLORER.EXE)",
			];
			for (i, label) in items.iter().enumerate() {
				let ry = cr.y + 56 + (i as i32) * 24;
				if ry + 20 >= cr.y + cr.h {
					break;
				}
				surf.fill_rect(Rect::new(cr.x + 10, ry, (cr.w - 20).max(40), 20), Rgba8::new(0xEC, 0xF0, 0xF6, 0xFF));
				draw_text(surf, cr.x + 16, ry + 4, label, Rgba8::new(0x0A, 0x24, 0x6A, 0xFF));
			}
		}
	}
}

fn draw_perf_graph(surf: &mut Surface, rect: Rect, label: &str, samples: &[u8; 40], line_col: Rgba8) {
	draw_text(surf, rect.x, rect.y - 16, label, Rgba8::new(0x20, 0x20, 0x20, 0xFF));
	surf.fill_rect(rect, Rgba8::new(0x00, 0x00, 0x00, 0xFF));
	let grid = Rgba8::new(0x00, 0x58, 0x24, 0xFF);
	let mut gx = rect.x + 12;
	while gx < rect.x + rect.w {
		surf.fill_rect(Rect::new(gx, rect.y, 1, rect.h), grid);
		gx += 14;
	}
	let mut gy = rect.y + 12;
	while gy < rect.y + rect.h {
		surf.fill_rect(Rect::new(rect.x, gy, rect.w, 1), grid);
		gy += 14;
	}
	let n = samples.len();
	for i in 1..n {
		let x0 = rect.x + ((i - 1) as i32 * (rect.w - 2)) / (n as i32 - 1);
		let x1 = rect.x + (i as i32 * (rect.w - 2)) / (n as i32 - 1);
		let y0 = rect.y + rect.h - 2 - ((samples[i - 1].min(100) as i32 * (rect.h - 4)) / 100);
		let y1 = rect.y + rect.h - 2 - ((samples[i].min(100) as i32 * (rect.h - 4)) / 100);
		draw_line(surf, x0, y0, x1, y1, line_col);
	}
	draw_rect_outline(surf, rect, Rgba8::new(0x70, 0x78, 0x80, 0xFF));
}

fn draw_line(surf: &mut Surface, mut x0: i32, mut y0: i32, x1: i32, y1: i32, col: Rgba8) {
	let dx = (x1 - x0).abs();
	let sx = if x0 < x1 { 1 } else { -1 };
	let dy = -(y1 - y0).abs();
	let sy = if y0 < y1 { 1 } else { -1 };
	let mut err = dx + dy;
	loop {
		surf.set_pixel(x0, y0, col);
		if x0 == x1 && y0 == y1 {
			break;
		}
		let e2 = 2 * err;
		if e2 >= dy {
			err += dy;
			x0 += sx;
		}
		if e2 <= dx {
			err += dx;
			y0 += sy;
		}
	}
}

fn draw_rect_outline(surf: &mut Surface, r: Rect, col: Rgba8) {
	if r.w <= 0 || r.h <= 0 {
		return;
	}
	surf.fill_rect(Rect::new(r.x, r.y, r.w, 1), col);
	surf.fill_rect(Rect::new(r.x, r.y + r.h - 1, r.w, 1), col);
	surf.fill_rect(Rect::new(r.x, r.y, 1, r.h), col);
	surf.fill_rect(Rect::new(r.x + r.w - 1, r.y, 1, r.h), col);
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

// Crisp mixed-case proportional 8x12 bitmap font (full uppercase + lowercase + digits + punctuation).
fn measure_text(text: &str) -> i32 {
	let mut w = 0i32;
	for b in text.bytes() {
		w += glyph_8x12(b).0 as i32;
	}
	w
}

fn truncate_to_width(text: &str, max_w: i32) -> String {
	let mut out = String::new();
	let mut w = 0i32;
	for ch in text.chars() {
		let adv = glyph_8x12(ch as u8).0 as i32;
		if w + adv > max_w {
			break;
		}
		out.push(ch);
		w += adv;
	}
	out
}

fn draw_text(surf: &mut Surface, mut x: i32, y: i32, text: &str, color: Rgba8) {
	for b in text.bytes() {
		let (adv, rows) = glyph_8x12(b);
		if b != b' ' {
			for (row, bits) in rows.iter().enumerate() {
				if *bits == 0 {
					continue;
				}
				for col in 0..8 {
					if (bits >> (7 - col)) & 1 != 0 {
						surf.set_pixel(x + col, y + row as i32, color);
					}
				}
			}
		}
		x += adv as i32;
	}
}

fn glyph_8x12(ch: u8) -> (u8, [u8; 12]) {
	match ch {
		b' ' => (4, [0; 12]),
		// Uppercase letters
		b'A' => (7, [0x00, 0x18, 0x24, 0x42, 0x42, 0x7E, 0x42, 0x42, 0x42, 0x00, 0x00, 0x00]),
		b'B' => (7, [0x00, 0x7C, 0x42, 0x42, 0x7C, 0x42, 0x42, 0x42, 0x7C, 0x00, 0x00, 0x00]),
		b'C' => (7, [0x00, 0x3C, 0x42, 0x40, 0x40, 0x40, 0x40, 0x42, 0x3C, 0x00, 0x00, 0x00]),
		b'D' => (7, [0x00, 0x78, 0x44, 0x42, 0x42, 0x42, 0x42, 0x44, 0x78, 0x00, 0x00, 0x00]),
		b'E' => (6, [0x00, 0x7C, 0x40, 0x40, 0x78, 0x40, 0x40, 0x40, 0x7C, 0x00, 0x00, 0x00]),
		b'F' => (6, [0x00, 0x7C, 0x40, 0x40, 0x78, 0x40, 0x40, 0x40, 0x40, 0x00, 0x00, 0x00]),
		b'G' => (7, [0x00, 0x3C, 0x42, 0x40, 0x40, 0x4E, 0x42, 0x42, 0x3C, 0x00, 0x00, 0x00]),
		b'H' => (7, [0x00, 0x42, 0x42, 0x42, 0x7E, 0x42, 0x42, 0x42, 0x42, 0x00, 0x00, 0x00]),
		b'I' => (4, [0x00, 0xE0, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0xE0, 0x00, 0x00, 0x00]),
		b'J' => (6, [0x00, 0x1C, 0x08, 0x08, 0x08, 0x08, 0x48, 0x48, 0x30, 0x00, 0x00, 0x00]),
		b'K' => (7, [0x00, 0x42, 0x44, 0x48, 0x70, 0x48, 0x44, 0x42, 0x42, 0x00, 0x00, 0x00]),
		b'L' => (6, [0x00, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x7C, 0x00, 0x00, 0x00]),
		b'M' => (8, [0x00, 0x82, 0xC6, 0xAA, 0x92, 0x82, 0x82, 0x82, 0x82, 0x00, 0x00, 0x00]),
		b'N' => (7, [0x00, 0x42, 0x62, 0x52, 0x4A, 0x46, 0x42, 0x42, 0x42, 0x00, 0x00, 0x00]),
		b'O' => (7, [0x00, 0x3C, 0x42, 0x42, 0x42, 0x42, 0x42, 0x42, 0x3C, 0x00, 0x00, 0x00]),
		b'P' => (7, [0x00, 0x7C, 0x42, 0x42, 0x7C, 0x40, 0x40, 0x40, 0x40, 0x00, 0x00, 0x00]),
		b'Q' => (7, [0x00, 0x3C, 0x42, 0x42, 0x42, 0x42, 0x4A, 0x44, 0x3A, 0x00, 0x00, 0x00]),
		b'R' => (7, [0x00, 0x7C, 0x42, 0x42, 0x7C, 0x48, 0x44, 0x42, 0x42, 0x00, 0x00, 0x00]),
		b'S' => (7, [0x00, 0x3C, 0x42, 0x40, 0x3C, 0x02, 0x02, 0x42, 0x3C, 0x00, 0x00, 0x00]),
		b'T' => (7, [0x00, 0x7E, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x00, 0x00, 0x00]),
		b'U' => (7, [0x00, 0x42, 0x42, 0x42, 0x42, 0x42, 0x42, 0x42, 0x3C, 0x00, 0x00, 0x00]),
		b'V' => (7, [0x00, 0x42, 0x42, 0x42, 0x42, 0x24, 0x24, 0x18, 0x18, 0x00, 0x00, 0x00]),
		b'W' => (8, [0x00, 0x82, 0x82, 0x82, 0x82, 0x92, 0xAA, 0xC6, 0x82, 0x00, 0x00, 0x00]),
		b'X' => (7, [0x00, 0x42, 0x42, 0x24, 0x18, 0x18, 0x24, 0x42, 0x42, 0x00, 0x00, 0x00]),
		b'Y' => (7, [0x00, 0x42, 0x42, 0x24, 0x18, 0x18, 0x18, 0x18, 0x18, 0x00, 0x00, 0x00]),
		b'Z' => (7, [0x00, 0x7E, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x7E, 0x00, 0x00, 0x00]),
		// Lowercase letters (crisp proportional mixed-case with ascenders and descenders)
		b'a' => (6, [0x00, 0x00, 0x00, 0x38, 0x04, 0x3C, 0x44, 0x44, 0x3C, 0x00, 0x00, 0x00]),
		b'b' => (6, [0x00, 0x40, 0x40, 0x58, 0x64, 0x44, 0x44, 0x64, 0x58, 0x00, 0x00, 0x00]),
		b'c' => (6, [0x00, 0x00, 0x00, 0x38, 0x44, 0x40, 0x40, 0x44, 0x38, 0x00, 0x00, 0x00]),
		b'd' => (6, [0x00, 0x04, 0x04, 0x34, 0x4C, 0x44, 0x44, 0x4C, 0x34, 0x00, 0x00, 0x00]),
		b'e' => (6, [0x00, 0x00, 0x00, 0x38, 0x44, 0x7C, 0x40, 0x44, 0x38, 0x00, 0x00, 0x00]),
		b'f' => (5, [0x00, 0x18, 0x24, 0x20, 0x70, 0x20, 0x20, 0x20, 0x20, 0x00, 0x00, 0x00]),
		b'g' => (6, [0x00, 0x00, 0x00, 0x34, 0x4C, 0x44, 0x44, 0x3C, 0x04, 0x44, 0x38, 0x00]),
		b'h' => (6, [0x00, 0x40, 0x40, 0x58, 0x64, 0x44, 0x44, 0x44, 0x44, 0x00, 0x00, 0x00]),
		b'i' => (3, [0x00, 0x40, 0x00, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x00, 0x00, 0x00]),
		b'j' => (4, [0x00, 0x20, 0x00, 0x20, 0x20, 0x20, 0x20, 0x20, 0x20, 0xA0, 0x40, 0x00]),
		b'k' => (6, [0x00, 0x40, 0x40, 0x44, 0x48, 0x70, 0x48, 0x44, 0x44, 0x00, 0x00, 0x00]),
		b'l' => (3, [0x00, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x00, 0x00, 0x00]),
		b'm' => (8, [0x00, 0x00, 0x00, 0xEC, 0x92, 0x92, 0x92, 0x92, 0x92, 0x00, 0x00, 0x00]),
		b'n' => (6, [0x00, 0x00, 0x00, 0x58, 0x64, 0x44, 0x44, 0x44, 0x44, 0x00, 0x00, 0x00]),
		b'o' => (6, [0x00, 0x00, 0x00, 0x38, 0x44, 0x44, 0x44, 0x44, 0x38, 0x00, 0x00, 0x00]),
		b'p' => (6, [0x00, 0x00, 0x00, 0x58, 0x64, 0x44, 0x44, 0x64, 0x58, 0x40, 0x40, 0x00]),
		b'q' => (6, [0x00, 0x00, 0x00, 0x34, 0x4C, 0x44, 0x44, 0x4C, 0x34, 0x04, 0x04, 0x00]),
		b'r' => (5, [0x00, 0x00, 0x00, 0x58, 0x60, 0x40, 0x40, 0x40, 0x40, 0x00, 0x00, 0x00]),
		b's' => (6, [0x00, 0x00, 0x00, 0x38, 0x44, 0x30, 0x0C, 0x44, 0x38, 0x00, 0x00, 0x00]),
		b't' => (5, [0x00, 0x20, 0x20, 0x70, 0x20, 0x20, 0x20, 0x24, 0x18, 0x00, 0x00, 0x00]),
		b'u' => (6, [0x00, 0x00, 0x00, 0x44, 0x44, 0x44, 0x44, 0x4C, 0x34, 0x00, 0x00, 0x00]),
		b'v' => (6, [0x00, 0x00, 0x00, 0x44, 0x44, 0x44, 0x28, 0x28, 0x10, 0x00, 0x00, 0x00]),
		b'w' => (8, [0x00, 0x00, 0x00, 0x82, 0x82, 0x92, 0x92, 0xAA, 0x44, 0x00, 0x00, 0x00]),
		b'x' => (6, [0x00, 0x00, 0x00, 0x44, 0x28, 0x10, 0x28, 0x44, 0x44, 0x00, 0x00, 0x00]),
		b'y' => (6, [0x00, 0x00, 0x00, 0x44, 0x44, 0x44, 0x44, 0x3C, 0x04, 0x44, 0x38, 0x00]),
		b'z' => (6, [0x00, 0x00, 0x00, 0x7C, 0x08, 0x10, 0x20, 0x40, 0x7C, 0x00, 0x00, 0x00]),
		// Digits
		b'0' => (6, [0x00, 0x38, 0x44, 0x4C, 0x54, 0x64, 0x44, 0x44, 0x38, 0x00, 0x00, 0x00]),
		b'1' => (6, [0x00, 0x10, 0x30, 0x50, 0x10, 0x10, 0x10, 0x10, 0x7C, 0x00, 0x00, 0x00]),
		b'2' => (6, [0x00, 0x38, 0x44, 0x04, 0x08, 0x10, 0x20, 0x40, 0x7C, 0x00, 0x00, 0x00]),
		b'3' => (6, [0x00, 0x38, 0x44, 0x04, 0x18, 0x04, 0x04, 0x44, 0x38, 0x00, 0x00, 0x00]),
		b'4' => (6, [0x00, 0x08, 0x18, 0x28, 0x48, 0x7C, 0x08, 0x08, 0x08, 0x00, 0x00, 0x00]),
		b'5' => (6, [0x00, 0x7C, 0x40, 0x40, 0x78, 0x04, 0x04, 0x44, 0x38, 0x00, 0x00, 0x00]),
		b'6' => (6, [0x00, 0x38, 0x40, 0x40, 0x78, 0x44, 0x44, 0x44, 0x38, 0x00, 0x00, 0x00]),
		b'7' => (6, [0x00, 0x7C, 0x04, 0x08, 0x10, 0x10, 0x20, 0x20, 0x20, 0x00, 0x00, 0x00]),
		b'8' => (6, [0x00, 0x38, 0x44, 0x44, 0x38, 0x44, 0x44, 0x44, 0x38, 0x00, 0x00, 0x00]),
		b'9' => (6, [0x00, 0x38, 0x44, 0x44, 0x3C, 0x04, 0x04, 0x44, 0x38, 0x00, 0x00, 0x00]),
		// Punctuation
		b'.' => (3, [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x60, 0x60, 0x00, 0x00, 0x00]),
		b',' => (3, [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x60, 0x20, 0x40, 0x00, 0x00]),
		b':' => (3, [0x00, 0x00, 0x00, 0x60, 0x60, 0x00, 0x00, 0x60, 0x60, 0x00, 0x00, 0x00]),
		b';' => (3, [0x00, 0x00, 0x00, 0x60, 0x60, 0x00, 0x00, 0x60, 0x20, 0x40, 0x00, 0x00]),
		b'-' => (5, [0x00, 0x00, 0x00, 0x00, 0x00, 0x70, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
		b'+' => (6, [0x00, 0x00, 0x00, 0x10, 0x10, 0x7C, 0x10, 0x10, 0x00, 0x00, 0x00, 0x00]),
		b'*' => (6, [0x00, 0x00, 0x00, 0x44, 0x28, 0x7C, 0x28, 0x44, 0x00, 0x00, 0x00, 0x00]),
		b'_' => (6, [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x7C, 0x00, 0x00]),
		b'/' => (5, [0x00, 0x04, 0x04, 0x08, 0x10, 0x10, 0x20, 0x40, 0x40, 0x00, 0x00, 0x00]),
		b'\\' => (5, [0x00, 0x40, 0x40, 0x20, 0x10, 0x10, 0x08, 0x04, 0x04, 0x00, 0x00, 0x00]),
		b'>' => (6, [0x00, 0x00, 0x40, 0x20, 0x10, 0x08, 0x10, 0x20, 0x40, 0x00, 0x00, 0x00]),
		b'<' => (6, [0x00, 0x00, 0x08, 0x10, 0x20, 0x40, 0x20, 0x10, 0x08, 0x00, 0x00, 0x00]),
		b'(' => (4, [0x00, 0x10, 0x20, 0x40, 0x40, 0x40, 0x40, 0x20, 0x10, 0x00, 0x00, 0x00]),
		b')' => (4, [0x00, 0x40, 0x20, 0x10, 0x10, 0x10, 0x10, 0x20, 0x40, 0x00, 0x00, 0x00]),
		b'[' => (4, [0x00, 0x70, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x70, 0x00, 0x00, 0x00]),
		b']' => (4, [0x00, 0x70, 0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x70, 0x00, 0x00, 0x00]),
		b'%' => (7, [0x00, 0x62, 0x64, 0x08, 0x10, 0x10, 0x20, 0x4C, 0x8C, 0x00, 0x00, 0x00]),
		b'|' => (3, [0x00, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x00, 0x00]),
		b'!' => (3, [0x00, 0x40, 0x40, 0x40, 0x40, 0x40, 0x00, 0x40, 0x40, 0x00, 0x00, 0x00]),
		b'?' => (6, [0x00, 0x38, 0x44, 0x04, 0x08, 0x10, 0x10, 0x00, 0x10, 0x00, 0x00, 0x00]),
		b'=' => (6, [0x00, 0x00, 0x00, 0x00, 0x7C, 0x00, 0x7C, 0x00, 0x00, 0x00, 0x00, 0x00]),
		b'\'' => (3, [0x00, 0x40, 0x40, 0x40, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
		b'"' => (5, [0x00, 0x50, 0x50, 0x50, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
		_ => (5, [0; 12]),
	}
}

unsafe fn native_win<'a>(h: *mut NativeWinWasm) -> Option<&'a mut NativeWinWasm> {
	unsafe { h.as_mut() }
}

/// Creates a native Windows desktop backed by `vibe-win`.
#[unsafe(no_mangle)]
pub extern "C" fn vibe_native_win_create(edition: u32, width: u32, height: u32) -> *mut NativeWinWasm {
	let w = if width == 0 { DEFAULT_WIDTH } else { width };
	let h = if height == 0 { DEFAULT_HEIGHT } else { height };
	let (ed, sub) = edition_with_sub_from_id(edition);
	Box::into_raw(Box::new(NativeWinWasm::new_with_sub(ed, sub, w, h)))
}

/// Creates a native Windows desktop from a preset/OS name string.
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
	let (edition, sub) = if name_ptr.is_null() || name_len == 0 {
		(WindowsEdition::Win10, ClassicSubEdition::None)
	} else {
		let bytes = unsafe { std::slice::from_raw_parts(name_ptr, name_len) };
		let s = std::str::from_utf8(bytes).unwrap_or("win10");
		edition_with_sub_from_name(s)
	};
	let w = if width == 0 { DEFAULT_WIDTH } else { width };
	let h = if height == 0 { DEFAULT_HEIGHT } else { height };
	Box::into_raw(Box::new(NativeWinWasm::new_with_sub(edition, sub, w, h)))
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

/// Resizes the native desktop framebuffer.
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

/// Launches a Windows command through `NativeWindowsSession`; returns the PID or -1.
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

/// Serializes live desktop status and window metadata as JSON; returns byte length.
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

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn all_15_windows_editions_resolve_and_render() {
		let presets = [
			("win101", "Windows 1.01"),
			("win203", "Windows 2.03"),
			("win30", "Windows 3.0"),
			("win31", "Windows 3.1"),
			("win95", "Windows 95"),
			("win98", "Windows 98"),
			("winme", "Windows Me"),
			("winnt4", "Windows NT 4.0"),
			("win2k", "Windows 2000"),
			("winxp", "Windows XP"),
			("vista", "Windows Vista"),
			("tiny7", "Windows 7"),
			("tiny81", "Windows 8.1"),
			("tiny10", "Windows 10"),
			("tiny11", "Windows 11"),
		];
		for (preset, expected_prefix) in presets {
			let (ed, sub) = edition_with_sub_from_name(preset);
			let mut host = NativeWinWasm::new_with_sub(ed, sub, 800, 600);
			assert!(
				host.effective_edition_name().starts_with(expected_prefix),
				"preset {preset} resolved to {}",
				host.effective_edition_name()
			);
			assert_eq!(host.framebuffer.pixels.len(), 800 * 600 * 4);
			assert!(!host.windows.is_empty());
			assert!(host.build_status_json() > 0);
		}
	}

	#[test]
	fn interactive_apps_start_menu_and_resize() {
		let mut host = NativeWinWasm::new(WindowsEdition::Win7, 1024, 768);
		assert!(!host.desktop_icons.is_empty());
		for cmd in [
			"explorer.exe",
			"cmd.exe",
			"powershell.exe",
			"taskmgr.exe",
			"control.exe",
			"notepad.exe",
			"calc.exe",
			"mspaint.exe",
		] {
			assert!(host.launch(cmd) > 0, "launch {cmd}");
		}
		// Toggle Start menu via Win key, then close with Esc.
		assert!(host.handle_key(0xE05B, true));
		assert!(host.start_open);
		assert!(host.handle_key(0x01, true));
		assert!(!host.start_open);

		// Resize and re-render cleanly.
		host.resize(800, 600);
		host.render_internal();
		assert_eq!(host.width, 800);
		assert_eq!(host.height, 600);
	}
}
