//! Native Rust Windows desktop engine for `vibe-wasm`.
//!
//! Backed directly by `vibe-win` (`NativeWindowsSession`, `dwm_exact`,
//! `explorer_hot`, `cmd_conhost_exact`, and `win_admin_cli_suite::powershell`)
//! for browser clients with 1:1 edition and interactive app parity.

use vibe_win::cmd_conhost_exact::CmdRuntime;
use vibe_win::dwm_exact::{
	BlurScratch, ButtonState, CGlassColorizationParameters, CaptionButtonStates, DwmStyle,
	FrameMetrics, GaussianBlurScratch, Rect, Rgba8, Surface, WIN7_TASKBAR_HEIGHT,
	Win7FrameMetrics, Win7TaskbarButton, Win7TaskbarSpec, Win7WindowSpec, WindowFrameSpec,
	compute_win7_taskbar_metrics, render_win7_taskbar, render_win7_udwm_window,
	render_window_frame,
};
use vibe_win::explorer_hot::{ExplorerEdition, Rect as HotRect, StartHotController};
use vibe_win::luna_exact::{
	LunaColorScheme, LunaPart, LunaPartState, LunaThemeEngine, Rgb as LunaRgb,
};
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
		WindowsEdition::WinVista | WindowsEdition::Win7 => WIN7_TASKBAR_HEIGHT,
		WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win10 => 40,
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

#[derive(Clone, Copy)]
struct WindowChromeMetrics {
	client_rect: Rect,
	min_btn: Rect,
	max_btn: Rect,
	close_btn: Rect,
	titlebar_height: i32,
}

#[derive(Clone, Copy)]
struct Win7TaskbarEntry {
	app: WasmAppKind,
	win_id: Option<u32>,
	active: bool,
	grouped_count: u8,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TrayFlyout {
	None,
	Overflow,
	Network,
	Volume,
	Clock,
}

impl TrayFlyout {
	fn tag(self) -> &'static str {
		match self {
			Self::None => "none",
			Self::Overflow => "overflow",
			Self::Network => "network",
			Self::Volume => "volume",
			Self::Clock => "clock",
		}
	}
}

#[derive(Clone, Copy)]
struct TrayMetrics {
	well: Rect,
	chevron: Rect,
	network: Rect,
	volume: Rect,
	clock: Rect,
	show_desktop: Option<Rect>,
}

const NETWORK_LIST: [(&str, u8); 3] = [
	("Ethernet", 4),
	("HomeWiFi-5G", 4),
	("OfficeNet", 3),
];

/// Self-contained Windows desktop host exposed over the `vibe-wasm` C ABI.
pub struct NativeWinWasm {
	edition: WindowsEdition,
	sub_edition: ClassicSubEdition,
	dwm_style: DwmStyle,
	luna_engine: LunaThemeEngine,
	win7_colorization: CGlassColorizationParameters,
	session: NativeWindowsSession,
	cmd: CmdRuntime,
	ps_env: AdminEnv,
	start_ctrl: Option<StartHotController>,
	width: u32,
	height: u32,
	wallpaper: Surface,
	framebuffer: Surface,
	blur_scratch: BlurScratch,
	gaussian_scratch: GaussianBlurScratch,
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
	active_flyout: TrayFlyout,
	volume_level: u8,
	volume_muted: bool,
	wifi_connected: bool,
	selected_network: usize,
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
			luna_engine: LunaThemeEngine::new(LunaColorScheme::Blue),
			win7_colorization: CGlassColorizationParameters::win7_sky_default(),
			session,
			cmd: CmdRuntime::new(),
			ps_env: AdminEnv::default(),
			start_ctrl,
			width: w,
			height: h,
			wallpaper,
			framebuffer,
			blur_scratch: BlurScratch::new(),
			gaussian_scratch: GaussianBlurScratch::new(),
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
			active_flyout: TrayFlyout::None,
			volume_level: 72,
			volume_muted: false,
			wifi_connected: true,
			selected_network: 0,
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

	fn is_win7_or_vista(&self) -> bool {
		matches!(self.edition, WindowsEdition::WinVista | WindowsEdition::Win7)
	}

	fn window_chrome_metrics(&self, bounds: Rect, maximized: bool) -> WindowChromeMetrics {
		match self.edition {
			WindowsEdition::WinXp => {
				let wm = self.luna_engine.metrics().window;
				let border_l = if maximized { 0 } else { wm.border_left as i32 };
				let border_r = if maximized { 0 } else { wm.border_right as i32 };
				let border_b = if maximized { 0 } else { wm.border_bottom as i32 };
				let cap_h = if maximized { 26 } else { wm.caption_height as i32 };
				let bw = wm.button_width as i32;
				let bh = wm.button_height as i32;
				let btn_y = bounds.y + if maximized { 2 } else { wm.button_top_offset as i32 };
				let close_btn = Rect::new(
					bounds.x + bounds.w - wm.close_right_offset as i32 - bw,
					btn_y,
					bw,
					bh,
				);
				let max_btn = Rect::new(
					bounds.x + bounds.w - wm.max_right_offset as i32 - bw,
					btn_y,
					bw,
					bh,
				);
				let min_btn = Rect::new(
					bounds.x + bounds.w - wm.min_right_offset as i32 - bw,
					btn_y,
					bw,
					bh,
				);
				let client_rect = Rect::new(
					bounds.x + border_l,
					bounds.y + cap_h,
					(bounds.w - border_l - border_r).max(0),
					(bounds.h - cap_h - border_b).max(0),
				);
				WindowChromeMetrics {
					client_rect,
					min_btn,
					max_btn,
					close_btn,
					titlebar_height: cap_h,
				}
			}
			WindowsEdition::WinVista | WindowsEdition::Win7 => {
				let m = Win7FrameMetrics::compute(bounds, maximized);
				WindowChromeMetrics {
					client_rect: m.client_rect,
					min_btn: m.min_btn,
					max_btn: m.max_btn,
					close_btn: m.close_btn,
					titlebar_height: m.caption_height,
				}
			}
			_ => {
				let m = FrameMetrics::for_style(self.dwm_style, bounds, maximized);
				let top_h = if self.dwm_style == DwmStyle::Classic && !maximized {
					m.border_left as i32 + m.titlebar_height as i32
				} else {
					m.titlebar_height as i32
				};
				WindowChromeMetrics {
					client_rect: m.client_rect,
					min_btn: m.min_btn,
					max_btn: m.max_btn,
					close_btn: m.close_btn,
					titlebar_height: top_h,
				}
			}
		}
	}

	fn current_time_string(&self) -> String {
		let total_mins = (self.elapsed_ms / 60_000.0) as u32;
		let hour = 12;
		let min = total_mins % 60;
		format!("{}:{:02} PM", hour, min)
	}

	fn tray_metrics(&self, tb_y: i32, tb_h: i32) -> TrayMetrics {
		let w = self.width as i32;
		let time_str = self.current_time_string();
		let tw = measure_text(&time_str);
		let show_desktop = if self.is_win7_or_vista() {
			Some(Rect::new(w - 15, tb_y, 15, tb_h))
		} else if matches!(
			self.edition,
			WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win10 | WindowsEdition::Win11
		) {
			Some(Rect::new(w - 6, tb_y, 6, tb_h))
		} else {
			None
		};
		let right_pad = match self.edition {
			WindowsEdition::WinXp => 16,
			WindowsEdition::WinVista | WindowsEdition::Win7 => 24,
			WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win10 | WindowsEdition::Win11 => 16,
			_ => 8,
		};
		let clock_w = (tw + 12).max(52);
		let clock_x = (w - right_pad - clock_w).max(8);
		let icon_h = (tb_h - 6).clamp(16, 26);
		let icon_y = tb_y + (tb_h - icon_h) / 2;
		let icon_w = if tb_h >= 40 { 20 } else { 18 };
		let vol_x = (clock_x - icon_w - 2).max(4);
		let net_x = (vol_x - icon_w - 2).max(4);
		let chev_w = if tb_h >= 40 { 18 } else { 15 };
		let chev_x = (net_x - chev_w - 2).max(4);

		let well = match self.edition {
			WindowsEdition::WinXp => {
				let wx = (chev_x - 8).max(106);
				Rect::new(wx, tb_y, (w - wx).max(84), tb_h)
			}
			WindowsEdition::Win95
			| WindowsEdition::Win98
			| WindowsEdition::WinMe
			| WindowsEdition::WinNt4
			| WindowsEdition::Win2000 => {
				let wx = (chev_x - 4).max(62);
				Rect::new(wx, tb_y + 3, (w - wx - 2).max(60), (tb_h - 6).max(18))
			}
			_ => {
				let wx = (chev_x - 4).max(8);
				Rect::new(wx, tb_y, (w - wx).max(60), tb_h)
			}
		};

		TrayMetrics {
			well,
			chevron: Rect::new(chev_x, icon_y, chev_w, icon_h),
			network: Rect::new(net_x, icon_y, icon_w, icon_h),
			volume: Rect::new(vol_x, icon_y, icon_w, icon_h),
			clock: Rect::new(clock_x, tb_y + 2, clock_w, (tb_h - 4).max(18)),
			show_desktop,
		}
	}

	fn tray_flyout_rect(&self, tb_y: i32, tb_h: i32) -> Rect {
		let tm = self.tray_metrics(tb_y, tb_h);
		let (fw, fh, anchor_cx) = match self.active_flyout {
			TrayFlyout::None => return Rect::new(0, 0, 0, 0),
			TrayFlyout::Overflow => (116, 86, tm.chevron.x + tm.chevron.w / 2),
			TrayFlyout::Network => (224, 190, tm.network.x + tm.network.w / 2),
			TrayFlyout::Volume => (156, 188, tm.volume.x + tm.volume.w / 2),
			TrayFlyout::Clock => (232, 214, tm.clock.x + tm.clock.w / 2),
		};
		let fx = (anchor_cx - fw / 2).clamp(8, (self.width as i32 - fw - 8).max(8));
		let fy = (tb_y - fh - 6).max(8);
		Rect::new(fx, fy, fw, fh)
	}

	fn toggle_tray_flyout(&mut self, target: TrayFlyout) {
		if self.active_flyout == target {
			self.active_flyout = TrayFlyout::None;
		} else {
			self.active_flyout = target;
		}
		self.start_open = false;
		self.dirty = true;
	}

	fn handle_tray_flyout_click(&mut self, fr: Rect) {
		let rx = self.pointer_x - fr.x;
		let ry = self.pointer_y - fr.y;
		match self.active_flyout {
			TrayFlyout::Volume => {
				// Interactive vertical slider (x in 52..104, y in 36..136).
				if (44..=112).contains(&rx) && (32..=142).contains(&ry) {
					let t = ((136 - ry).clamp(0, 100)) as u8;
					self.volume_level = t;
					if self.volume_level > 0 {
						self.volume_muted = false;
					}
					self.dirty = true;
					return;
				}
				// Mute / Unmute button at bottom (y in 150..176).
				if ry >= 148 && ry <= 178 {
					self.volume_muted = !self.volume_muted;
					self.dirty = true;
				}
			}
			TrayFlyout::Network => {
				// Clickable network rows (y in 46..136, 30px each).
				if ry >= 46 && ry < 136 {
					let idx = ((ry - 46) / 30) as usize;
					if idx < NETWORK_LIST.len() {
						self.selected_network = idx;
						self.wifi_connected = true;
						self.dirty = true;
						return;
					}
				}
				// Connect / Disconnect button at bottom (y in 150..178).
				if ry >= 148 && ry <= 180 {
					self.wifi_connected = !self.wifi_connected;
					self.dirty = true;
				}
			}
			TrayFlyout::Clock | TrayFlyout::Overflow | TrayFlyout::None => {}
		}
	}

	fn win7_taskbar_entries(&self) -> Vec<Win7TaskbarEntry> {
		let mut entries = Vec::new();
		for app in PINNED_APPS {
			let mut matching_ids = self.windows.iter().filter(|w| w.app == app);
			let first = matching_ids.next();
			let count = self.windows.iter().filter(|w| w.app == app).count().min(255) as u8;
			let active = self
				.active_win_id
				.and_then(|aid| self.windows.iter().find(|w| w.id == aid && !w.minimized))
				.map(|w| w.app == app)
				.unwrap_or(false);
			entries.push(Win7TaskbarEntry {
				app,
				win_id: first.map(|w| w.id),
				active,
				grouped_count: count.max(1),
			});
		}
		for win in &self.windows {
			if PINNED_APPS.contains(&win.app) {
				continue;
			}
			if entries.iter().any(|e| e.app == win.app) {
				continue;
			}
			let count = self.windows.iter().filter(|w| w.app == win.app).count().min(255) as u8;
			let active = self
				.active_win_id
				.and_then(|aid| self.windows.iter().find(|w| w.id == aid && !w.minimized))
				.map(|w| w.app == win.app)
				.unwrap_or(false);
			entries.push(Win7TaskbarEntry {
				app: win.app,
				win_id: Some(win.id),
				active,
				grouped_count: count.max(1),
			});
		}
		entries
	}

	fn pointer_in_interactive_chrome(&self, x: i32, y: i32) -> bool {
		let tb_h = taskbar_height_for(self.edition);
		if tb_h > 0 && y >= self.height as i32 - tb_h {
			return true;
		}
		for win in self.windows.iter().rev() {
			if win.minimized {
				continue;
			}
			let bounds = self.effective_bounds(win);
			if rect_contains(bounds, x, y) {
				let m = self.window_chrome_metrics(bounds, win.maximized);
				return y < bounds.y + m.titlebar_height;
			}
		}
		false
	}

	pub fn handle_mouse(&mut self, x: i32, y: i32, buttons: u32) -> bool {
		let prev_x = self.pointer_x;
		let prev_y = self.pointer_y;
		let prev_buttons = self.buttons;
		let next_buttons = (buttons & 7) as u8;
		self.pointer_x = x.clamp(0, self.width as i32 - 1);
		self.pointer_y = y.clamp(0, self.height as i32 - 1);
		self.buttons = next_buttons;

		if (self.pointer_x != prev_x || self.pointer_y != prev_y)
			&& (self.pointer_in_interactive_chrome(prev_x, prev_y)
				|| self.pointer_in_interactive_chrome(self.pointer_x, self.pointer_y))
		{
			self.dirty = true;
		}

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
				let tray = self.tray_metrics(tb_y, tb_h);
				if rect_contains(tray.chevron, self.pointer_x, self.pointer_y) {
					self.toggle_tray_flyout(TrayFlyout::Overflow);
					return true;
				}
				if rect_contains(tray.network, self.pointer_x, self.pointer_y) {
					self.toggle_tray_flyout(TrayFlyout::Network);
					return true;
				}
				if rect_contains(tray.volume, self.pointer_x, self.pointer_y) {
					self.toggle_tray_flyout(TrayFlyout::Volume);
					return true;
				}
				if rect_contains(tray.clock, self.pointer_x, self.pointer_y) {
					self.toggle_tray_flyout(TrayFlyout::Clock);
					return true;
				}
				if let Some(sd) = tray.show_desktop {
					if rect_contains(sd, self.pointer_x, self.pointer_y) {
						let any_visible = self.windows.iter().any(|w| !w.minimized);
						for w in &mut self.windows {
							w.minimized = any_visible;
						}
						self.active_win_id = if any_visible {
							None
						} else {
							self.windows.last().map(|w| w.id)
						};
						self.start_open = false;
						self.active_flyout = TrayFlyout::None;
						self.dirty = true;
						return true;
					}
				}

				if self.is_win7_or_vista() {
					let entries = self.win7_taskbar_entries();
					let tm = compute_win7_taskbar_metrics(
						Rect::new(0, tb_y, self.width as i32, tb_h),
						entries.len(),
					);
					if rect_contains(tm.start_orb, self.pointer_x, self.pointer_y) {
						self.start_open = !self.start_open;
						self.active_flyout = TrayFlyout::None;
						if let Some(ctrl) = self.start_ctrl.as_mut() {
							ctrl.toggle();
						}
						self.dirty = true;
						return true;
					}
					for (rect, entry) in tm.button_rects.iter().zip(entries.iter()) {
						if rect_contains(*rect, self.pointer_x, self.pointer_y) {
							if let Some(id) = entry.win_id {
								if let Some(pos) = self.windows.iter().position(|w| w.id == id) {
									if self.active_win_id == Some(id) && !self.windows[pos].minimized {
										self.windows[pos].minimized = true;
										self.active_win_id = self
											.windows
											.iter()
											.rev()
											.find(|w| !w.minimized && w.id != id)
											.map(|w| w.id);
									} else {
										self.windows[pos].minimized = false;
										self.active_win_id = Some(id);
									}
								}
							} else {
								self.session.launch(entry.app.exe_name());
								self.open_app_window(entry.app);
							}
							self.start_open = false;
							self.active_flyout = TrayFlyout::None;
							self.dirty = true;
							return true;
						}
					}
					self.start_open = false;
					self.active_flyout = TrayFlyout::None;
					self.dirty = true;
					return true;
				}

				let start_rect = self.start_button_rect(tb_y, tb_h);
				if rect_contains(start_rect, self.pointer_x, self.pointer_y) {
					self.start_open = !self.start_open;
					self.active_flyout = TrayFlyout::None;
					if let Some(ctrl) = self.start_ctrl.as_mut() {
						ctrl.toggle();
					}
					self.dirty = true;
					return true;
				}

				// Pinned quick-launch icons on 8/8.1/10/11.
				let mut bx = start_rect.x + start_rect.w + 8;
				if matches!(
					self.edition,
					WindowsEdition::Win8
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
							self.active_flyout = TrayFlyout::None;
							self.dirty = true;
							return true;
						}
						bx += 38;
					}
					bx += 6;
				}

				for i in 0..self.windows.len() {
					if bx + 144 > tray.well.x - 4 {
						break;
					}
					let r = Rect::new(bx, tb_y + 3, 144, (tb_h - 6).max(16));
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
						self.active_flyout = TrayFlyout::None;
						self.dirty = true;
						return true;
					}
					bx += 150;
				}
				self.start_open = false;
				self.active_flyout = TrayFlyout::None;
				self.dirty = true;
				return true;
			}

			// Active tray flyout click when open.
			if self.active_flyout != TrayFlyout::None && tb_h > 0 {
				let fr = self.tray_flyout_rect(tb_y, tb_h);
				if rect_contains(fr, self.pointer_x, self.pointer_y) {
					self.handle_tray_flyout_click(fr);
					return true;
				}
				self.active_flyout = TrayFlyout::None;
				self.dirty = true;
			}

			// Start menu item click when open.
			if self.start_open {
				let menu_rect = self.start_menu_rect(tb_y);
				if rect_contains(menu_rect, self.pointer_x, self.pointer_y) {
					if self.edition == WindowsEdition::WinXp {
						let sp = self.luna_engine.metrics().start_panel;
						let rel_x = self.pointer_x - menu_rect.x;
						let rel_y = self.pointer_y - menu_rect.y - sp.header_height as i32 - 6;
						if rel_y >= 0 && self.pointer_y < menu_rect.y + menu_rect.h - sp.footer_height as i32 {
							if rel_x < sp.left_col_width as i32 {
								let idx = (rel_y / 28) as usize;
								if let Some((_, app)) = START_MENU_ITEMS.get(idx) {
									self.session.launch(app.exe_name());
									self.open_app_window(*app);
								}
							} else {
								let places_apps = [
									WasmAppKind::Explorer,
									WasmAppKind::Explorer,
									WasmAppKind::Explorer,
									WasmAppKind::ControlPanel,
									WasmAppKind::CmdPrompt,
									WasmAppKind::TaskManager,
								];
								let idx = (rel_y / 28) as usize;
								if let Some(app) = places_apps.get(idx) {
									self.session.launch(app.exe_name());
									self.open_app_window(*app);
								}
							}
						}
					} else {
						let rel_y = self.pointer_y - menu_rect.y - 36;
						if rel_y >= 0 {
							let idx = (rel_y / 28) as usize;
							if let Some((_, app)) = START_MENU_ITEMS.get(idx) {
								self.session.launch(app.exe_name());
								self.open_app_window(*app);
							}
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
				let metrics = self.window_chrome_metrics(bounds, win.maximized);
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
				let title_rect = Rect::new(bounds.x, bounds.y, bounds.w, metrics.titlebar_height);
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
				let xp_pane_w = if self.edition == WindowsEdition::WinXp && cr.w >= 340 {
					172.min(cr.w / 3)
				} else {
					0
				};
				if xp_pane_w > 0 && rx < xp_pane_w {
					// Interactive XP Common Tasks "Other Places" links in left pane.
					let places_y0 = 30 + 142;
					if ry >= places_y0 {
						let idx = ((ry - places_y0) / 18) as usize;
						let targets = [
							ExplorerLoc::Computer,
							ExplorerLoc::DriveC,
							ExplorerLoc::WindowsDir,
							ExplorerLoc::ControlPanel,
						];
						if let Some(loc) = targets.get(idx) {
							self.windows[pos].explorer_loc = *loc;
							self.windows[pos].selected_row = 0;
						}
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
		let metrics = self.window_chrome_metrics(bounds, self.windows[pos].maximized);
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
			if self.active_flyout != TrayFlyout::None {
				self.active_flyout = TrayFlyout::None;
				self.dirty = true;
				return true;
			}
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
				let tm = compute_win7_taskbar_metrics(Rect::new(0, tb_y, self.width as i32, tb_h), 0);
				tm.start_orb
			}
			WindowsEdition::WinXp => {
				let sb = self.luna_engine.metrics().start_button;
				Rect::new(0, tb_y, sb.width as i32, sb.height as i32)
			}
			WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win10 => {
				Rect::new(0, tb_y, 44, tb_h)
			}
			_ => Rect::new(2, tb_y + 3, 54, 22),
		}
	}

	fn start_menu_rect(&self, tb_y: i32) -> Rect {
		if self.edition == WindowsEdition::WinXp {
			let sp = self.luna_engine.metrics().start_panel;
			let menu_w = sp.width as i32;
			let body_h = (START_MENU_ITEMS.len() as i32) * 28 + 20;
			let menu_h = sp.header_height as i32 + body_h + sp.footer_height as i32;
			return Rect::new(0, (tb_y - menu_h).max(4), menu_w, menu_h);
		}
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

	fn caption_button_state_for(&self, rect: Rect, active: bool) -> ButtonState {
		if rect_contains(rect, self.pointer_x, self.pointer_y) {
			if (self.buttons & 1) != 0 {
				ButtonState::Pressed
			} else {
				ButtonState::Hover
			}
		} else if active {
			ButtonState::Normal
		} else {
			ButtonState::Normal
		}
	}

	fn luna_button_state_for(&self, rect: Rect, active: bool) -> LunaPartState {
		if rect_contains(rect, self.pointer_x, self.pointer_y) {
			if (self.buttons & 1) != 0 {
				LunaPartState::Pressed
			} else {
				LunaPartState::Hot
			}
		} else if active {
			LunaPartState::Normal
		} else {
			LunaPartState::Inactive
		}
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
			let cr = match self.edition {
				WindowsEdition::WinXp => {
					let m = self.window_chrome_metrics(bounds, win.maximized);
					let cap_state = if active {
						LunaPartState::Normal
					} else {
						LunaPartState::Inactive
					};
					let wm = self.luna_engine.metrics().window;
					let sc = self.luna_engine.metrics().sys_colors;

					// Real 12-stop glossy Luna Blue rounded titlebar + 4px glossy frame borders.
					blit_luna_sprite(
						&mut self.framebuffer,
						&self.luna_engine,
						LunaPart::WpCaption,
						cap_state,
						Rect::new(bounds.x, bounds.y, bounds.w, m.titlebar_height),
					);
					if !win.maximized {
						let side_h = (bounds.h - m.titlebar_height - wm.border_bottom as i32).max(0);
						blit_luna_sprite(
							&mut self.framebuffer,
							&self.luna_engine,
							LunaPart::WpFrameLeft,
							cap_state,
							Rect::new(bounds.x, bounds.y + m.titlebar_height, wm.border_left as i32, side_h),
						);
						blit_luna_sprite(
							&mut self.framebuffer,
							&self.luna_engine,
							LunaPart::WpFrameRight,
							cap_state,
							Rect::new(
								bounds.x + bounds.w - wm.border_right as i32,
								bounds.y + m.titlebar_height,
								wm.border_right as i32,
								side_h,
							),
						);
						blit_luna_sprite(
							&mut self.framebuffer,
							&self.luna_engine,
							LunaPart::WpFrameBottom,
							cap_state,
							Rect::new(
								bounds.x,
								bounds.y + bounds.h - wm.border_bottom as i32,
								bounds.w,
								wm.border_bottom as i32,
							),
						);
					}

					// 21x21 glossy rounded-square Min/Max/Close buttons.
					let min_st = self.luna_button_state_for(m.min_btn, active);
					let max_st = self.luna_button_state_for(m.max_btn, active);
					let close_st = self.luna_button_state_for(m.close_btn, active);
					let max_part = if win.maximized {
						LunaPart::WpRestoreButton
					} else {
						LunaPart::WpMaxButton
					};
					blit_luna_sprite(&mut self.framebuffer, &self.luna_engine, LunaPart::WpMinButton, min_st, m.min_btn);
					blit_luna_sprite(&mut self.framebuffer, &self.luna_engine, max_part, max_st, m.max_btn);
					blit_luna_sprite(&mut self.framebuffer, &self.luna_engine, LunaPart::WpCloseButton, close_st, m.close_btn);

					// Exact aligned 16x16 app icon + crisp Luna caption text with 1px drop shadow (#0A1883).
					let border_l = if win.maximized { 0 } else { wm.border_left as i32 };
					let icon_x = bounds.x + border_l + 4;
					let icon_y = bounds.y + ((m.titlebar_height - 16) / 2).max(2);
					draw_app_icon_16(&mut self.framebuffer, icon_x, icon_y, win.app);
					let title_x = icon_x + 20;
					let title_y = bounds.y + ((m.titlebar_height - 11) / 2).max(4);
					let max_title_w = (m.min_btn.x - title_x - 8).max(24);
					let title_shown = truncate_to_width(&win.title, max_title_w);
					if active {
						draw_text_bold(
							&mut self.framebuffer,
							title_x + wm.text_shadow.offset_x,
							title_y + wm.text_shadow.offset_y,
							&title_shown,
							rgb_to_rgba8(wm.text_shadow.color),
						);
					}
					let title_fg = if active {
						rgb_to_rgba8(sc.caption_text)
					} else {
						rgb_to_rgba8(sc.inactive_caption_text)
					};
					draw_text_bold(&mut self.framebuffer, title_x, title_y, &title_shown, title_fg);
					m.client_rect
				}
				WindowsEdition::WinVista | WindowsEdition::Win7 => {
					let m = Win7FrameMetrics::compute(bounds, win.maximized);
					// Pass empty title to bypass boxy inner halo; draw smooth elliptical Gaussian
					// title glow + aligned 16x16 app icon + crisp mixed-case title below.
					let mut spec = Win7WindowSpec::new(bounds, active, "");
					spec.maximized = win.maximized;
					spec.colorization = self.win7_colorization;
					spec.draw_shadow = !win.maximized;
					spec.buttons = CaptionButtonStates {
						minimize: self.caption_button_state_for(m.min_btn, active),
						maximize: self.caption_button_state_for(m.max_btn, active),
						close: self.caption_button_state_for(m.close_btn, active),
					};
					let rendered = render_win7_udwm_window(
						&self.wallpaper,
						&mut self.framebuffer,
						&spec,
						None,
						&mut self.gaussian_scratch,
					);
					let icon_x = bounds.x + if win.maximized { 6 } else { 8 };
					let icon_y = bounds.y + ((m.caption_height - 16) / 2).max(2);
					draw_app_icon_16(&mut self.framebuffer, icon_x, icon_y, win.app);

					let title_x = icon_x + 20;
					let title_y = bounds.y + ((m.caption_height - 11) / 2).max(4);
					let max_title_w = (m.min_btn.x - title_x - 10).max(16);
					let title_shown = truncate_to_width(&win.title, max_title_w);
					let clip_rect = Rect::new(
						bounds.x + 2,
						bounds.y + 2,
						(m.min_btn.x - bounds.x - 4).max(0),
						(m.caption_height - 3).max(0),
					);
					draw_win7_elliptical_title_glow(
						&mut self.framebuffer,
						title_x,
						title_y,
						&title_shown,
						active,
						clip_rect,
					);
					let title_fg = if active {
						Rgba8::new(0x00, 0x00, 0x00, 0xFF)
					} else {
						Rgba8::new(0x1E, 0x26, 0x30, 0xFF)
					};
					draw_text(&mut self.framebuffer, title_x, title_y, &title_shown, title_fg);
					rendered.client_rect
				}
				_ => {
					let pre_m = FrameMetrics::for_style(self.dwm_style, bounds, win.maximized);
					let mut spec = match self.dwm_style {
						DwmStyle::AeroGlass7 => WindowFrameSpec::win7_default(bounds, active),
						DwmStyle::Acrylic10 => WindowFrameSpec::win10_acrylic(bounds, active, false),
						DwmStyle::Mica11 => WindowFrameSpec::win11_mica(bounds, active, false),
						DwmStyle::Classic => WindowFrameSpec::win7_default(bounds, active),
					};
					spec.maximized = win.maximized;
					spec.buttons = CaptionButtonStates {
						minimize: self.caption_button_state_for(pre_m.min_btn, active),
						maximize: self.caption_button_state_for(pre_m.max_btn, active),
						close: self.caption_button_state_for(pre_m.close_btn, active),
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
					let border_l = metrics.border_left as i32;
					if self.dwm_style == DwmStyle::Classic {
						let cap_y = bounds.y + border_l;
						let icon_x = bounds.x + border_l + 2;
						let icon_y = cap_y + 1;
						draw_app_icon_16(&mut self.framebuffer, icon_x, icon_y, win.app);
						let title_x = icon_x + 19;
						let title_y = cap_y + 4;
						let max_title_w = (metrics.min_btn.x - title_x - 6).max(16);
						let title_shown = truncate_to_width(&win.title, max_title_w);
						let title_col = if active {
							Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF)
						} else {
							Rgba8::new(0xD4, 0xD0, 0xC8, 0xFF)
						};
						draw_text_bold(&mut self.framebuffer, title_x, title_y, &title_shown, title_col);
					} else {
						let icon_x = bounds.x + border_l + 8;
						let icon_y = bounds.y + ((metrics.titlebar_height as i32 - 16) / 2).max(2);
						draw_app_icon_16(&mut self.framebuffer, icon_x, icon_y, win.app);
						let title_x = icon_x + 20;
						let title_y = bounds.y + ((metrics.titlebar_height as i32 - 11) / 2).max(4);
						let max_title_w = (metrics.min_btn.x - title_x - 8).max(16);
						let title_shown = truncate_to_width(&win.title, max_title_w);
						let title_col = if active {
							Rgba8::new(0x10, 0x18, 0x24, 0xFF)
						} else {
							Rgba8::new(0x64, 0x6C, 0x78, 0xFF)
						};
						draw_text(&mut self.framebuffer, title_x, title_y, &title_shown, title_col);
					}
					metrics.client_rect
				}
			};

			if cr.w > 0 && cr.h > 0 {
				render_window_client(
					&mut self.framebuffer,
					cr,
					win,
					self.edition,
					&self.luna_engine,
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
			let time_str = self.current_time_string();
			let tray = self.tray_metrics(tb_y, tb_h);

			if self.edition == WindowsEdition::WinXp {
				let tb_rect = Rect::new(0, tb_y, self.width as i32, tb_h);
				// #245EDC glossy Luna Blue taskbar background.
				blit_luna_sprite(
					&mut self.framebuffer,
					&self.luna_engine,
					LunaPart::TbpBackgroundBottom,
					LunaPartState::Normal,
					tb_rect,
				);

				// 98x30 rounded-right glossy green Start button with 4-color flag + aligned bold "start".
				let start_rect = self.start_button_rect(tb_y, tb_h);
				let start_state = if self.start_open {
					LunaPartState::Pressed
				} else if rect_contains(start_rect, self.pointer_x, self.pointer_y) {
					if (self.buttons & 1) != 0 {
						LunaPartState::Pressed
					} else {
						LunaPartState::Hot
					}
				} else {
					LunaPartState::Normal
				};
				blit_luna_sprite(
					&mut self.framebuffer,
					&self.luna_engine,
					LunaPart::StartButton,
					start_state,
					start_rect,
				);
				let sb = self.luna_engine.metrics().start_button;
				let press_shift = if start_state == LunaPartState::Pressed { 1 } else { 0 };
				let label_x = start_rect.x + 32 + press_shift;
				let label_y = start_rect.y + ((start_rect.h - 11) / 2).max(4) + press_shift;
				draw_text_bold(
					&mut self.framebuffer,
					label_x + sb.text_shadow.offset_x.min(1),
					label_y + sb.text_shadow.offset_y.min(1),
					sb.label,
					rgb_to_rgba8(sb.text_shadow.color),
				);
				draw_text_bold(
					&mut self.framebuffer,
					label_x,
					label_y,
					sb.label,
					rgb_to_rgba8(sb.text_color),
				);

				// #0F8FEF light-blue system tray well on right with chevron, network, volume, clock.
				blit_luna_sprite(
					&mut self.framebuffer,
					&self.luna_engine,
					LunaPart::TnpBackground,
					LunaPartState::Normal,
					tray.well,
				);

				// Glossy Luna taskband buttons for open windows.
				let mut bx = start_rect.x + start_rect.w + 8;
				for win in &self.windows {
					if bx + 144 > tray.well.x - 4 {
						break;
					}
					let is_active = self.active_win_id == Some(win.id) && !win.minimized;
					let r = Rect::new(bx, tb_y + 3, 144, (tb_h - 6).max(16));
					let is_hot = rect_contains(r, self.pointer_x, self.pointer_y);
					let st = if is_active {
						if is_hot {
							LunaPartState::CheckedHot
						} else {
							LunaPartState::Pressed
						}
					} else if is_hot {
						LunaPartState::Hot
					} else {
						LunaPartState::Normal
					};
					blit_luna_sprite(
						&mut self.framebuffer,
						&self.luna_engine,
						LunaPart::TbpTaskbandButton,
						st,
						r,
					);
					let label = truncate_to_width(&win.title, r.w - 16);
					draw_text(
						&mut self.framebuffer,
						r.x + 8,
						r.y + ((r.h - 11) / 2).max(2),
						&label,
						Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
					);
					bx += 150;
				}
			} else if self.is_win7_or_vista() {
				// Real 40px Windows 7 Aero Glass taskbar + 54x40 Start Orb +
				// 60x38 Color Hot-Track tiles + 15px Show Desktop sliver.
				let entries = self.win7_taskbar_entries();
				let tb_bounds = Rect::new(0, tb_y, self.width as i32, tb_h);
				let preview_tm = compute_win7_taskbar_metrics(tb_bounds, entries.len());
				let tb_buttons: Vec<Win7TaskbarButton> = entries
					.iter()
					.enumerate()
					.map(|(idx, entry)| {
						let mut b = Win7TaskbarButton::new(app_dominant_color(entry.app), entry.active);
						b.grouped_count = entry.grouped_count;
						if let Some(rect) = preview_tm.button_rects.get(idx) {
							if rect_contains(*rect, self.pointer_x, self.pointer_y) {
								b.state = if (self.buttons & 1) != 0 {
									ButtonState::Pressed
								} else {
									ButtonState::Hover
								};
								b.hover_x_rel =
									((self.pointer_x - rect.x) as f32 / rect.w.max(1) as f32).clamp(0.0, 1.0);
							}
						}
						b
					})
					.collect();
				let mut tb_spec = Win7TaskbarSpec::bottom_bar(
					self.width as i32,
					self.height as i32,
					&tb_buttons,
				);
				tb_spec.colorization = self.win7_colorization;
				tb_spec.start_orb_state = if self.start_open {
					ButtonState::Pressed
				} else if rect_contains(preview_tm.start_orb, self.pointer_x, self.pointer_y) {
					if (self.buttons & 1) != 0 {
						ButtonState::Pressed
					} else {
						ButtonState::Hover
					}
				} else {
					ButtonState::Normal
				};
				tb_spec.show_desktop_state =
					if rect_contains(preview_tm.show_desktop, self.pointer_x, self.pointer_y) {
						if (self.buttons & 1) != 0 {
							ButtonState::Pressed
						} else {
							ButtonState::Hover
						}
					} else {
						ButtonState::Normal
					};

				let tm = render_win7_taskbar(
					&self.wallpaper,
					&mut self.framebuffer,
					&tb_spec,
					None,
					&mut self.gaussian_scratch,
				);

				// Draw centered app icons inside each 60x38 Color Hot-Track glass tile.
				for (rect, entry) in tm.button_rects.iter().zip(entries.iter()) {
					draw_taskbar_app_glyph(&mut self.framebuffer, *rect, entry.app);
				}
			} else {
				draw_taskbar_bg(&mut self.framebuffer, self.width as i32, tb_y, tb_h, self.edition);

				let start_rect = self.start_button_rect(tb_y, tb_h);
				draw_start_button(&mut self.framebuffer, start_rect, self.edition, self.start_open);

				let mut bx = start_rect.x + start_rect.w + 8;
				if matches!(
					self.edition,
					WindowsEdition::Win8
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
					if bx + 144 > tray.well.x - 4 {
						break;
					}
					let is_active = self.active_win_id == Some(win.id) && !win.minimized;
					let (btn_bg, btn_border, btn_fg) = match self.edition {
						WindowsEdition::Win95
						| WindowsEdition::Win98
						| WindowsEdition::WinMe
						| WindowsEdition::WinNt4
						| WindowsEdition::Win2000 => (
							if is_active {
								Rgba8::new(0xE0, 0xE0, 0xE0, 0xFF)
							} else {
								Rgba8::new(0xC0, 0xC0, 0xC0, 0xFF)
							},
							Rgba8::new(0x80, 0x80, 0x80, 0xFF),
							Rgba8::new(0x00, 0x00, 0x00, 0xFF),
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
					let r = Rect::new(bx, tb_y + 3, 144, (tb_h - 6).max(16));
					if matches!(
						self.edition,
						WindowsEdition::Win95
							| WindowsEdition::Win98
							| WindowsEdition::WinMe
							| WindowsEdition::WinNt4
							| WindowsEdition::Win2000
					) {
						draw_classic_bevel_rect(&mut self.framebuffer, r, btn_bg, is_active);
					} else {
						self.framebuffer.fill_rect(r, btn_bg);
						draw_rect_outline(&mut self.framebuffer, r, btn_border);
					}
					let label = truncate_to_width(&win.title, r.w - 14);
					draw_text(
						&mut self.framebuffer,
						r.x + 8,
						r.y + ((r.h - 11) / 2).max(2),
						&label,
						btn_fg,
					);
					bx += 150;
				}
			}

			// Render era-authentic system tray (7x4 1px chevron, network, volume, clock).
			draw_system_tray(
				&mut self.framebuffer,
				tray,
				self.edition,
				&time_str,
				self.volume_muted,
				self.volume_level,
				self.wifi_connected,
				self.active_flyout,
				(self.pointer_x, self.pointer_y),
			);

			// Start Menu overlay when open.
			if self.start_open {
				let mr = self.start_menu_rect(tb_y);
				let ed_name = self.effective_edition_name();
				draw_start_menu(&mut self.framebuffer, mr, self.edition, ed_name, &self.luna_engine);
			}

			// Interactive Tray Flyout overlay when open.
			if self.active_flyout != TrayFlyout::None {
				let fr = self.tray_flyout_rect(tb_y, tb_h);
				draw_tray_flyout(
					&mut self.framebuffer,
					fr,
					self.edition,
					self.active_flyout,
					&time_str,
					self.volume_level,
					self.volume_muted,
					self.wifi_connected,
					self.selected_network,
				);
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
			"trayFlyout": self.active_flyout.tag(),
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
			// Exact 54x22 Classic 3D beveled Start button + 16x16 4-color flag + crisp bold "Start".
			draw_classic_bevel_rect(surf, r, Rgba8::new(0xC0, 0xC0, 0xC0, 0xFF), open);
			let shift = if open { 1 } else { 0 };
			draw_classic_windows_flag_16(surf, r.x + 3 + shift, r.y + 3 + shift);
			draw_text_bold(
				surf,
				r.x + 21 + shift,
				r.y + 6 + shift,
				"Start",
				Rgba8::new(0x00, 0x00, 0x00, 0xFF),
			);
		}
	}
}

fn draw_classic_bevel_rect(surf: &mut Surface, r: Rect, face: Rgba8, sunken: bool) {
	if r.w <= 0 || r.h <= 0 {
		return;
	}
	surf.fill_rect(r, face);
	let (tl_out, tl_in, br_in, br_out) = if sunken {
		(
			Rgba8::new(0x00, 0x00, 0x00, 0xFF),
			Rgba8::new(0x80, 0x80, 0x80, 0xFF),
			Rgba8::new(0xDF, 0xDF, 0xDF, 0xFF),
			Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
		)
	} else {
		(
			Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
			Rgba8::new(0xDF, 0xDF, 0xDF, 0xFF),
			Rgba8::new(0x80, 0x80, 0x80, 0xFF),
			Rgba8::new(0x00, 0x00, 0x00, 0xFF),
		)
	};
	// Outer 1px border.
	surf.fill_rect(Rect::new(r.x, r.y, r.w, 1), tl_out);
	surf.fill_rect(Rect::new(r.x, r.y, 1, r.h), tl_out);
	surf.fill_rect(Rect::new(r.x, r.y + r.h - 1, r.w, 1), br_out);
	surf.fill_rect(Rect::new(r.x + r.w - 1, r.y, 1, r.h), br_out);
	// Inner 1px bevel.
	if r.w > 2 && r.h > 2 {
		surf.fill_rect(Rect::new(r.x + 1, r.y + 1, r.w - 2, 1), tl_in);
		surf.fill_rect(Rect::new(r.x + 1, r.y + 1, 1, r.h - 2), tl_in);
		surf.fill_rect(Rect::new(r.x + 1, r.y + r.h - 2, r.w - 2, 1), br_in);
		surf.fill_rect(Rect::new(r.x + r.w - 2, r.y + 1, 1, r.h - 2), br_in);
	}
}

/// Crisp 16x16 Classic 4-color Windows waving flag icon for the 54x22 Start button.
fn draw_classic_windows_flag_16(surf: &mut Surface, x: i32, y: i32) {
	let black = Rgba8::new(0x00, 0x00, 0x00, 0xFF);
	let red = Rgba8::new(0xD8, 0x20, 0x18, 0xFF);
	let green = Rgba8::new(0x28, 0x98, 0x20, 0xFF);
	let blue = Rgba8::new(0x10, 0x60, 0xD8, 0xFF);
	let yellow = Rgba8::new(0xF0, 0xC8, 0x10, 0xFF);
	// Trailing motion pixels on left edge (classic Win95/98 flag).
	surf.fill_rect(Rect::new(x + 1, y + 4, 2, 2), black);
	surf.fill_rect(Rect::new(x + 2, y + 7, 2, 2), black);
	surf.fill_rect(Rect::new(x + 1, y + 10, 2, 2), black);
	// Dark frame around the 4 flag panes.
	surf.fill_rect(Rect::new(x + 4, y + 2, 11, 12), black);
	// Four crisp color panes (with 1px black mullion).
	surf.fill_rect(Rect::new(x + 5, y + 3, 4, 4), red);
	surf.fill_rect(Rect::new(x + 10, y + 4, 4, 4), green);
	surf.fill_rect(Rect::new(x + 5, y + 8, 4, 4), blue);
	surf.fill_rect(Rect::new(x + 10, y + 9, 4, 4), yellow);
}

/// Crisp 16x16 app icon for window titlebars across all Windows editions.
fn draw_app_icon_16(surf: &mut Surface, x: i32, y: i32, app: WasmAppKind) {
	match app {
		WasmAppKind::Explorer => {
			surf.fill_rect(Rect::new(x + 1, y + 2, 6, 3), Rgba8::new(0xF6, 0xD4, 0x64, 0xFF));
			surf.fill_rect(Rect::new(x + 1, y + 4, 14, 10), Rgba8::new(0xE8, 0xB8, 0x38, 0xFF));
			draw_rect_outline(surf, Rect::new(x + 1, y + 4, 14, 10), Rgba8::new(0x8A, 0x64, 0x10, 0xFF));
		}
		WasmAppKind::CmdPrompt => {
			surf.fill_rect(Rect::new(x + 1, y + 2, 14, 12), Rgba8::new(0x10, 0x10, 0x14, 0xFF));
			surf.fill_rect(Rect::new(x + 1, y + 2, 14, 3), Rgba8::new(0x2A, 0x64, 0xB8, 0xFF));
			draw_rect_outline(surf, Rect::new(x + 1, y + 2, 14, 12), Rgba8::new(0x80, 0x88, 0x94, 0xFF));
			// Crisp ">_" prompt pixels.
			surf.set_pixel(x + 4, y + 7, Rgba8::new(0xF0, 0xF0, 0xF0, 0xFF));
			surf.set_pixel(x + 5, y + 8, Rgba8::new(0xF0, 0xF0, 0xF0, 0xFF));
			surf.set_pixel(x + 4, y + 9, Rgba8::new(0xF0, 0xF0, 0xF0, 0xFF));
			surf.fill_rect(Rect::new(x + 7, y + 10, 4, 1), Rgba8::new(0xF0, 0xF0, 0xF0, 0xFF));
		}
		WasmAppKind::PowerShell => {
			surf.fill_rect(Rect::new(x + 1, y + 2, 14, 12), Rgba8::new(0x01, 0x24, 0x56, 0xFF));
			surf.fill_rect(Rect::new(x + 1, y + 2, 14, 3), Rgba8::new(0x4C, 0x98, 0xE8, 0xFF));
			draw_rect_outline(surf, Rect::new(x + 1, y + 2, 14, 12), Rgba8::new(0xA0, 0xC8, 0xF4, 0xFF));
			surf.set_pixel(x + 4, y + 7, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
			surf.set_pixel(x + 5, y + 8, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
			surf.set_pixel(x + 4, y + 9, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
			surf.fill_rect(Rect::new(x + 7, y + 10, 4, 1), Rgba8::new(0x88, 0xD0, 0xFF, 0xFF));
		}
		WasmAppKind::Notepad => {
			surf.fill_rect(Rect::new(x + 2, y + 1, 12, 14), Rgba8::new(0xF8, 0xFA, 0xFF, 0xFF));
			surf.fill_rect(Rect::new(x + 2, y + 1, 12, 3), Rgba8::new(0x30, 0x80, 0xD8, 0xFF));
			draw_rect_outline(surf, Rect::new(x + 2, y + 1, 12, 14), Rgba8::new(0x40, 0x60, 0x88, 0xFF));
			surf.fill_rect(Rect::new(x + 4, y + 6, 8, 1), Rgba8::new(0x70, 0x84, 0xA0, 0xFF));
			surf.fill_rect(Rect::new(x + 4, y + 9, 8, 1), Rgba8::new(0x70, 0x84, 0xA0, 0xFF));
			surf.fill_rect(Rect::new(x + 4, y + 12, 6, 1), Rgba8::new(0x70, 0x84, 0xA0, 0xFF));
		}
		WasmAppKind::TaskManager => {
			surf.fill_rect(Rect::new(x + 1, y + 2, 14, 12), Rgba8::new(0x08, 0x1C, 0x10, 0xFF));
			draw_line(surf, x + 2, y + 11, x + 6, y + 7, Rgba8::new(0x00, 0xF0, 0x48, 0xFF));
			draw_line(surf, x + 6, y + 7, x + 9, y + 10, Rgba8::new(0x00, 0xF0, 0x48, 0xFF));
			draw_line(surf, x + 9, y + 10, x + 13, y + 5, Rgba8::new(0x00, 0xF0, 0x48, 0xFF));
			draw_rect_outline(surf, Rect::new(x + 1, y + 2, 14, 12), Rgba8::new(0x50, 0x88, 0x64, 0xFF));
		}
		WasmAppKind::Calculator => {
			surf.fill_rect(Rect::new(x + 2, y + 1, 12, 14), Rgba8::new(0x38, 0x6C, 0xA4, 0xFF));
			surf.fill_rect(Rect::new(x + 4, y + 3, 8, 3), Rgba8::new(0xE8, 0xF4, 0xFF, 0xFF));
			surf.fill_rect(Rect::new(x + 4, y + 8, 3, 2), Rgba8::new(0xE0, 0xE6, 0xF0, 0xFF));
			surf.fill_rect(Rect::new(x + 9, y + 8, 3, 2), Rgba8::new(0xE0, 0xE6, 0xF0, 0xFF));
			surf.fill_rect(Rect::new(x + 4, y + 11, 3, 2), Rgba8::new(0xE0, 0xE6, 0xF0, 0xFF));
			surf.fill_rect(Rect::new(x + 9, y + 11, 3, 2), Rgba8::new(0xF0, 0xA8, 0x28, 0xFF));
		}
		WasmAppKind::Paint => {
			surf.fill_rect(Rect::new(x + 1, y + 2, 14, 12), Rgba8::new(0xFA, 0xF6, 0xF0, 0xFF));
			surf.fill_rect(Rect::new(x + 3, y + 4, 4, 4), Rgba8::new(0xE0, 0x28, 0x38, 0xFF));
			surf.fill_rect(Rect::new(x + 8, y + 4, 4, 4), Rgba8::new(0x28, 0xA4, 0x40, 0xFF));
			surf.fill_rect(Rect::new(x + 5, y + 8, 5, 4), Rgba8::new(0x24, 0x6C, 0xE0, 0xFF));
			draw_rect_outline(surf, Rect::new(x + 1, y + 2, 14, 12), Rgba8::new(0x68, 0x70, 0x7C, 0xFF));
		}
		WasmAppKind::ControlPanel => {
			surf.fill_rect(Rect::new(x + 1, y + 2, 14, 12), Rgba8::new(0x34, 0x80, 0xCC, 0xFF));
			surf.fill_rect(Rect::new(x + 3, y + 5, 10, 2), Rgba8::new(0xF4, 0xF8, 0xFF, 0xFF));
			surf.fill_rect(Rect::new(x + 3, y + 9, 10, 2), Rgba8::new(0xF4, 0xF8, 0xFF, 0xFF));
			surf.fill_rect(Rect::new(x + 9, y + 4, 3, 4), Rgba8::new(0xFF, 0xD0, 0x40, 0xFF));
			surf.fill_rect(Rect::new(x + 5, y + 8, 3, 4), Rgba8::new(0xFF, 0xD0, 0x40, 0xFF));
		}
		_ => {
			surf.fill_rect(Rect::new(x + 2, y + 2, 12, 12), app_dominant_color(app));
			draw_rect_outline(surf, Rect::new(x + 2, y + 2, 12, 12), Rgba8::new(0x20, 0x30, 0x48, 0xFF));
		}
	}
}

/// Smooth elliptical Gaussian titlebar glow behind Windows 7 / Vista Aero caption text.
/// Zero rectangular box: intensity vanishes smoothly to 0.0 at the ellipse boundary (d2 == 1.0).
fn draw_win7_elliptical_title_glow(
	surf: &mut Surface,
	title_x: i32,
	title_y: i32,
	title: &str,
	active: bool,
	clip: Rect,
) {
	if title.is_empty() || clip.w <= 0 || clip.h <= 0 {
		return;
	}
	let tw = measure_text(title).max(8);
	let cx = title_x as f32 + tw as f32 * 0.5;
	let cy = title_y as f32 + 5.0;
	let rx = (tw as f32 * 0.5) + 18.0;
	let ry = 13.0f32;
	let peak_alpha = if active { 0.78f32 } else { 0.46f32 };

	let x0 = ((cx - rx).floor() as i32).max(clip.x);
	let x1 = ((cx + rx).ceil() as i32).min(clip.x + clip.w - 1);
	let y0 = ((cy - ry).floor() as i32).max(clip.y);
	let y1 = ((cy + ry).ceil() as i32).min(clip.y + clip.h - 1);
	if x0 > x1 || y0 > y1 {
		return;
	}
	let inv_rx = 1.0 / rx;
	let inv_ry = 1.0 / ry;
	for y in y0..=y1 {
		let ny = (y as f32 - cy) * inv_ry;
		let ny2 = ny * ny;
		if ny2 >= 1.0 {
			continue;
		}
		for x in x0..=x1 {
			let nx = (x as f32 - cx) * inv_rx;
			let d2 = nx * nx + ny2;
			if d2 >= 1.0 {
				continue;
			}
			// Smooth elliptical Gaussian with C1-continuous zero at d2 == 1.0.
			let smooth_edge = (1.0 - d2).powf(1.5);
			let gauss = (-2.2 * d2).exp();
			let a = (peak_alpha * smooth_edge * gauss * 255.0 + 0.5) as u8;
			if a > 0 {
				surf.blend_pixel(x, y, Rgba8::new(0xFF, 0xFF, 0xFF, a));
			}
		}
	}
}

/// Exact 7x4 1px crisp tray chevron (`^`) centered inside `r`.
fn draw_tray_chevron_7x4(surf: &mut Surface, r: Rect, col: Rgba8, shadow: Option<Rgba8>) {
	let x0 = r.x + (r.w - 7) / 2;
	let y0 = r.y + (r.h - 4) / 2;
	let pts = [
		(x0 + 3, y0),
		(x0 + 2, y0 + 1),
		(x0 + 4, y0 + 1),
		(x0 + 1, y0 + 2),
		(x0 + 5, y0 + 2),
		(x0, y0 + 3),
		(x0 + 6, y0 + 3),
	];
	if let Some(sh) = shadow {
		for (px, py) in pts {
			surf.blend_pixel(px, py + 1, sh);
		}
	}
	for (px, py) in pts {
		surf.set_pixel(px, py, col);
	}
}

/// Crisp era-authentic system tray network / signal-bars icon.
fn draw_tray_network_icon(surf: &mut Surface, r: Rect, connected: bool, fg: Rgba8) {
	let x0 = r.x + (r.w - 11) / 2;
	let y0 = r.y + (r.h - 10) / 2;
	let dim = Rgba8::new(fg.r, fg.g, fg.b, 0x60);
	let bar_col = if connected { fg } else { dim };
	// 4 ascending 2px signal bars with 1px spacing.
	surf.fill_rect(Rect::new(x0, y0 + 7, 2, 3), bar_col);
	surf.fill_rect(Rect::new(x0 + 3, y0 + 5, 2, 5), bar_col);
	surf.fill_rect(Rect::new(x0 + 6, y0 + 3, 2, 7), bar_col);
	surf.fill_rect(Rect::new(x0 + 9, y0 + 1, 2, 9), bar_col);
	if !connected {
		let red = Rgba8::new(0xE8, 0x24, 0x24, 0xFF);
		for i in 0..5 {
			surf.set_pixel(x0 + 6 + i, y0 + 5 + i, red);
			surf.set_pixel(x0 + 10 - i, y0 + 5 + i, red);
		}
	}
}

/// Crisp system tray speaker / volume icon (with wave arcs or red mute X).
fn draw_tray_volume_icon(surf: &mut Surface, r: Rect, muted: bool, level: u8, fg: Rgba8) {
	let x0 = r.x + (r.w - 12) / 2;
	let y0 = r.y + (r.h - 10) / 2;
	// Speaker body + cone.
	surf.fill_rect(Rect::new(x0, y0 + 3, 3, 4), fg);
	surf.fill_rect(Rect::new(x0 + 3, y0 + 2, 1, 6), fg);
	surf.fill_rect(Rect::new(x0 + 4, y0 + 1, 1, 8), fg);
	surf.fill_rect(Rect::new(x0 + 5, y0, 1, 10), fg);
	if muted || level == 0 {
		let red = Rgba8::new(0xE8, 0x24, 0x24, 0xFF);
		for i in 0..5 {
			surf.set_pixel(x0 + 7 + i, y0 + 3 + i, red);
			surf.set_pixel(x0 + 11 - i, y0 + 3 + i, red);
		}
	} else {
		// Inner sound wave.
		surf.set_pixel(x0 + 7, y0 + 3, fg);
		surf.set_pixel(x0 + 8, y0 + 4, fg);
		surf.set_pixel(x0 + 8, y0 + 5, fg);
		surf.set_pixel(x0 + 7, y0 + 6, fg);
		if level >= 45 {
			// Outer sound wave.
			surf.set_pixel(x0 + 9, y0 + 2, fg);
			surf.set_pixel(x0 + 10, y0 + 3, fg);
			surf.set_pixel(x0 + 10, y0 + 4, fg);
			surf.set_pixel(x0 + 10, y0 + 5, fg);
			surf.set_pixel(x0 + 10, y0 + 6, fg);
			surf.set_pixel(x0 + 9, y0 + 7, fg);
		}
	}
}

#[allow(clippy::too_many_arguments)]
fn draw_system_tray(
	surf: &mut Surface,
	tray: TrayMetrics,
	edition: WindowsEdition,
	time_str: &str,
	muted: bool,
	volume_level: u8,
	wifi_connected: bool,
	active_flyout: TrayFlyout,
	pointer: (i32, i32),
) {
	let is_classic = matches!(
		edition,
		WindowsEdition::Win95
			| WindowsEdition::Win98
			| WindowsEdition::WinMe
			| WindowsEdition::WinNt4
			| WindowsEdition::Win2000
	);
	if is_classic {
		// Classic sunken 1px system tray well.
		let w = tray.well;
		surf.fill_rect(w, Rgba8::new(0xC0, 0xC0, 0xC0, 0xFF));
		surf.fill_rect(Rect::new(w.x, w.y, w.w, 1), Rgba8::new(0x80, 0x80, 0x80, 0xFF));
		surf.fill_rect(Rect::new(w.x, w.y, 1, w.h), Rgba8::new(0x80, 0x80, 0x80, 0xFF));
		surf.fill_rect(Rect::new(w.x, w.y + w.h - 1, w.w, 1), Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
		surf.fill_rect(Rect::new(w.x + w.w - 1, w.y, 1, w.h), Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
	}

	let (fg, shadow, hover_bg) = match edition {
		WindowsEdition::Win95
		| WindowsEdition::Win98
		| WindowsEdition::WinMe
		| WindowsEdition::WinNt4
		| WindowsEdition::Win2000 => (
			Rgba8::new(0x00, 0x00, 0x00, 0xFF),
			None,
			Rgba8::new(0xD8, 0xD8, 0xD8, 0xFF),
		),
		WindowsEdition::Win11 => (
			Rgba8::new(0x18, 0x1C, 0x24, 0xFF),
			None,
			Rgba8::new(0xDF, 0xE5, 0xEE, 0xC0),
		),
		WindowsEdition::WinVista | WindowsEdition::Win7 => (
			Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
			Some(Rgba8::new(0x00, 0x00, 0x00, 0xA0)),
			Rgba8::new(0xFF, 0xFF, 0xFF, 0x38),
		),
		_ => (
			Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
			None,
			Rgba8::new(0xFF, 0xFF, 0xFF, 0x30),
		),
	};

	let buttons = [
		(tray.chevron, TrayFlyout::Overflow),
		(tray.network, TrayFlyout::Network),
		(tray.volume, TrayFlyout::Volume),
		(tray.clock, TrayFlyout::Clock),
	];
	for (rect, kind) in buttons {
		if active_flyout == kind || rect_contains(rect, pointer.0, pointer.1) {
			if is_classic {
				draw_classic_bevel_rect(surf, rect, hover_bg, active_flyout == kind);
			} else {
				for y in rect.y..(rect.y + rect.h) {
					for x in rect.x..(rect.x + rect.w) {
						surf.blend_pixel(x, y, hover_bg);
					}
				}
			}
		}
	}

	draw_tray_chevron_7x4(surf, tray.chevron, fg, shadow);
	draw_tray_network_icon(surf, tray.network, wifi_connected, fg);
	draw_tray_volume_icon(surf, tray.volume, muted, volume_level, fg);

	let tw = measure_text(time_str);
	let tx = tray.clock.x + ((tray.clock.w - tw) / 2).max(2);
	let ty = tray.clock.y + ((tray.clock.h - 11) / 2).max(2);
	if let Some(sh) = shadow {
		draw_text(surf, tx + 1, ty + 1, time_str, sh);
	}
	draw_text(surf, tx, ty, time_str, fg);
}

#[allow(clippy::too_many_arguments)]
fn draw_tray_flyout(
	surf: &mut Surface,
	fr: Rect,
	edition: WindowsEdition,
	kind: TrayFlyout,
	time_str: &str,
	volume_level: u8,
	volume_muted: bool,
	wifi_connected: bool,
	selected_network: usize,
) {
	if fr.w <= 0 || fr.h <= 0 {
		return;
	}
	let is_classic = matches!(
		edition,
		WindowsEdition::Win95
			| WindowsEdition::Win98
			| WindowsEdition::WinMe
			| WindowsEdition::WinNt4
			| WindowsEdition::Win2000
	);
	let (bg, border, fg, muted_fg, accent) = match edition {
		WindowsEdition::Win95
		| WindowsEdition::Win98
		| WindowsEdition::WinMe
		| WindowsEdition::WinNt4
		| WindowsEdition::Win2000 => (
			Rgba8::new(0xC0, 0xC0, 0xC0, 0xFF),
			Rgba8::new(0x00, 0x00, 0x00, 0xFF),
			Rgba8::new(0x00, 0x00, 0x00, 0xFF),
			Rgba8::new(0x50, 0x50, 0x50, 0xFF),
			Rgba8::new(0x00, 0x00, 0x80, 0xFF),
		),
		WindowsEdition::WinXp => (
			Rgba8::new(0xEC, 0xE9, 0xD8, 0xFF),
			Rgba8::new(0x00, 0x54, 0xE3, 0xFF),
			Rgba8::new(0x10, 0x10, 0x10, 0xFF),
			Rgba8::new(0x54, 0x54, 0x54, 0xFF),
			Rgba8::new(0x24, 0x5E, 0xDC, 0xFF),
		),
		WindowsEdition::WinVista | WindowsEdition::Win7 => (
			Rgba8::new(0xF2, 0xF6, 0xFC, 0xF5),
			Rgba8::new(0x4C, 0x7A, 0xA8, 0xFF),
			Rgba8::new(0x12, 0x1C, 0x28, 0xFF),
			Rgba8::new(0x58, 0x68, 0x7A, 0xFF),
			Rgba8::new(0x1E, 0x74, 0xC8, 0xFF),
		),
		WindowsEdition::Win11 => (
			Rgba8::new(0xF6, 0xF8, 0xFC, 0xFA),
			Rgba8::new(0xC8, 0xD0, 0xDC, 0xFF),
			Rgba8::new(0x18, 0x1C, 0x24, 0xFF),
			Rgba8::new(0x60, 0x68, 0x74, 0xFF),
			Rgba8::new(0x00, 0x67, 0xC0, 0xFF),
		),
		_ => (
			Rgba8::new(0x1F, 0x26, 0x33, 0xF8),
			Rgba8::new(0x40, 0x50, 0x68, 0xFF),
			Rgba8::new(0xF2, 0xF6, 0xFF, 0xFF),
			Rgba8::new(0xA4, 0xB2, 0xC4, 0xFF),
			Rgba8::new(0x00, 0x78, 0xD7, 0xFF),
		),
	};

	if is_classic {
		draw_classic_bevel_rect(surf, fr, bg, false);
	} else {
		surf.fill_rect(fr, bg);
		draw_rect_outline(surf, fr, border);
	}

	match kind {
		TrayFlyout::Overflow => {
			draw_text_bold(surf, fr.x + 10, fr.y + 8, "Hidden Icons", fg);
			let badges = [
				("USB", Rgba8::new(0x28, 0x8C, 0x48, 0xFF)),
				("SEC", Rgba8::new(0x1C, 0x6C, 0xC8, 0xFF)),
				("BT", Rgba8::new(0x20, 0x58, 0xB8, 0xFF)),
				("UPD", Rgba8::new(0xD8, 0x8C, 0x18, 0xFF)),
			];
			for (i, (label, col)) in badges.iter().enumerate() {
				let col_i = (i % 2) as i32;
				let row_i = (i / 2) as i32;
				let bx = fr.x + 12 + col_i * 48;
				let by = fr.y + 28 + row_i * 26;
				surf.fill_rect(Rect::new(bx, by, 42, 20), *col);
				draw_text(surf, bx + 8, by + 5, label, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
			}
		}
		TrayFlyout::Volume => {
			draw_text_bold(surf, fr.x + 12, fr.y + 10, "Speakers", fg);
			let pct = if volume_muted {
				"Muted".to_string()
			} else {
				format!("{}%", volume_level)
			};
			let pw = measure_text(&pct);
			draw_text(surf, fr.x + fr.w - pw - 12, fr.y + 10, &pct, accent);

			// Vertical slider track (y in 36..136, height 100).
			let track_x = fr.x + fr.w / 2 - 2;
			let track_y = fr.y + 36;
			surf.fill_rect(Rect::new(track_x, track_y, 4, 100), muted_fg);
			let fill_h = if volume_muted { 0 } else { volume_level.min(100) as i32 };
			if fill_h > 0 {
				surf.fill_rect(Rect::new(track_x, track_y + 100 - fill_h, 4, fill_h), accent);
			}
			// Draggable thumb.
			let thumb_y = track_y + 100 - fill_h - 4;
			let thumb_r = Rect::new(track_x - 8, thumb_y, 20, 8);
			if is_classic {
				draw_classic_bevel_rect(surf, thumb_r, Rgba8::new(0xD4, 0xD0, 0xC8, 0xFF), false);
			} else {
				surf.fill_rect(thumb_r, accent);
				draw_rect_outline(surf, thumb_r, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
			}

			// Mute / Unmute button.
			let btn_r = Rect::new(fr.x + 18, fr.y + 150, fr.w - 36, 24);
			if is_classic {
				draw_classic_bevel_rect(surf, btn_r, Rgba8::new(0xC0, 0xC0, 0xC0, 0xFF), volume_muted);
			} else {
				surf.fill_rect(
					btn_r,
					if volume_muted {
						Rgba8::new(0xC8, 0x30, 0x30, 0xFF)
					} else {
						accent
					},
				);
			}
			let btn_label = if volume_muted { "Unmute" } else { "Mute" };
			let bw = measure_text(btn_label);
			let btn_fg = if is_classic {
				Rgba8::new(0x00, 0x00, 0x00, 0xFF)
			} else {
				Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF)
			};
			draw_text(surf, btn_r.x + (btn_r.w - bw) / 2, btn_r.y + 6, btn_label, btn_fg);
		}
		TrayFlyout::Network => {
			draw_text_bold(surf, fr.x + 12, fr.y + 10, "Network Connections", fg);
			let status = if wifi_connected {
				"Connected - Internet access"
			} else {
				"Not connected"
			};
			draw_text(surf, fr.x + 12, fr.y + 26, status, muted_fg);
			for (i, (name, bars)) in NETWORK_LIST.iter().enumerate() {
				let ry = fr.y + 46 + (i as i32) * 30;
				let row_r = Rect::new(fr.x + 8, ry, fr.w - 16, 26);
				let is_sel = i == selected_network;
				if is_sel {
					surf.fill_rect(row_r, accent);
				} else {
					draw_rect_outline(surf, row_r, border);
				}
				let row_fg = if is_sel {
					Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF)
				} else {
					fg
				};
				draw_text(surf, row_r.x + 8, row_r.y + 7, name, row_fg);
				// Mini signal strength bars on right of row.
				for b in 0..4u8 {
					let bh = 3 + (b as i32) * 2;
					let bx = row_r.x + row_r.w - 24 + (b as i32) * 4;
					let by = row_r.y + 18 - bh;
					let col = if b < *bars { row_fg } else { muted_fg };
					surf.fill_rect(Rect::new(bx, by, 2, bh), col);
				}
			}
			let btn_r = Rect::new(fr.x + 16, fr.y + 150, fr.w - 32, 26);
			if is_classic {
				draw_classic_bevel_rect(surf, btn_r, Rgba8::new(0xC0, 0xC0, 0xC0, 0xFF), false);
			} else {
				surf.fill_rect(btn_r, accent);
			}
			let btn_label = if wifi_connected { "Disconnect" } else { "Connect" };
			let bw = measure_text(btn_label);
			let btn_fg = if is_classic {
				Rgba8::new(0x00, 0x00, 0x00, 0xFF)
			} else {
				Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF)
			};
			draw_text(surf, btn_r.x + (btn_r.w - bw) / 2, btn_r.y + 7, btn_label, btn_fg);
		}
		TrayFlyout::Clock => {
			draw_text_bold(surf, fr.x + 14, fr.y + 10, time_str, fg);
			draw_text(surf, fr.x + 14, fr.y + 26, "Sunday, December 13, 2026", muted_fg);
			surf.fill_rect(Rect::new(fr.x + 10, fr.y + 42, fr.w - 20, 1), border);
			draw_text_bold(surf, fr.x + 14, fr.y + 48, "December 2026", fg);
			let headers = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
			for (c, h) in headers.iter().enumerate() {
				draw_text(surf, fr.x + 14 + (c as i32) * 30, fr.y + 66, h, muted_fg);
			}
			// December 2026 starts on Tuesday (column 2), 31 days.
			let start_col = 2i32;
			for day in 1..=31i32 {
				let idx = start_col + day - 1;
				let col = idx % 7;
				let row = idx / 7;
				let dx = fr.x + 12 + col * 30;
				let dy = fr.y + 84 + row * 22;
				let is_today = day == 13;
				if is_today {
					surf.fill_rect(Rect::new(dx - 2, dy - 2, 24, 18), accent);
				}
				let dstr = format!("{:2}", day);
				let dcol = if is_today {
					Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF)
				} else {
					fg
				};
				draw_text(surf, dx + 2, dy + 1, &dstr, dcol);
			}
		}
		TrayFlyout::None => {}
	}
}

fn rgb_to_rgba8(c: LunaRgb) -> Rgba8 {
	Rgba8::new(c.r, c.g, c.b, 0xFF)
}

fn blit_luna_sprite(
	surf: &mut Surface,
	engine: &LunaThemeEngine,
	part: LunaPart,
	state: LunaPartState,
	r: Rect,
) {
	if r.w <= 0 || r.h <= 0 {
		return;
	}
	let sprite = engine.sprite(part, state);
	sprite.blit_nine_slice(
		&mut surf.pixels,
		surf.width,
		surf.height,
		r.x,
		r.y,
		r.w as u32,
		r.h as u32,
	);
}

fn app_dominant_color(app: WasmAppKind) -> Rgba8 {
	match app {
		WasmAppKind::Explorer => Rgba8::new(0xE8, 0xB8, 0x38, 0xFF),
		WasmAppKind::CmdPrompt => Rgba8::new(0x48, 0x84, 0xD0, 0xFF),
		WasmAppKind::PowerShell => Rgba8::new(0x18, 0x64, 0xD8, 0xFF),
		WasmAppKind::Notepad => Rgba8::new(0x4C, 0xA2, 0xEE, 0xFF),
		WasmAppKind::TaskManager => Rgba8::new(0x28, 0xB4, 0x58, 0xFF),
		WasmAppKind::ControlPanel => Rgba8::new(0x3C, 0x8C, 0xD8, 0xFF),
		WasmAppKind::Calculator => Rgba8::new(0x40, 0x88, 0xC8, 0xFF),
		WasmAppKind::Paint => Rgba8::new(0xE0, 0x60, 0x90, 0xFF),
		_ => Rgba8::new(0x50, 0x88, 0xD0, 0xFF),
	}
}

fn draw_taskbar_app_glyph(surf: &mut Surface, r: Rect, app: WasmAppKind) {
	let cx = r.x + (r.w - 20) / 2;
	let cy = r.y + ((r.h - 16) / 2).max(2);
	match app {
		WasmAppKind::Explorer => {
			surf.fill_rect(Rect::new(cx, cy + 3, 20, 13), Rgba8::new(0xE8, 0xB8, 0x38, 0xFF));
			surf.fill_rect(Rect::new(cx + 2, cy, 8, 4), Rgba8::new(0xF6, 0xD4, 0x64, 0xFF));
			draw_rect_outline(surf, Rect::new(cx, cy + 3, 20, 13), Rgba8::new(0x8A, 0x64, 0x10, 0xFF));
		}
		WasmAppKind::CmdPrompt => {
			surf.fill_rect(Rect::new(cx, cy + 1, 20, 15), Rgba8::new(0x14, 0x14, 0x18, 0xFF));
			surf.fill_rect(Rect::new(cx, cy + 1, 20, 3), Rgba8::new(0x3C, 0x74, 0xB8, 0xFF));
			draw_text(surf, cx + 3, cy + 4, ">_", Rgba8::new(0xE8, 0xE8, 0xE8, 0xFF));
		}
		WasmAppKind::PowerShell => {
			surf.fill_rect(Rect::new(cx, cy + 1, 20, 15), Rgba8::new(0x01, 0x24, 0x56, 0xFF));
			surf.fill_rect(Rect::new(cx, cy + 1, 20, 3), Rgba8::new(0x4C, 0x98, 0xE8, 0xFF));
			draw_text(surf, cx + 3, cy + 4, "PS", Rgba8::new(0xF0, 0xF6, 0xFF, 0xFF));
		}
		WasmAppKind::Notepad => {
			surf.fill_rect(Rect::new(cx + 2, cy + 1, 16, 15), Rgba8::new(0xF4, 0xF8, 0xFF, 0xFF));
			surf.fill_rect(Rect::new(cx + 2, cy + 1, 16, 3), Rgba8::new(0x38, 0x84, 0xD8, 0xFF));
			surf.fill_rect(Rect::new(cx + 5, cy + 7, 10, 1), Rgba8::new(0x70, 0x88, 0xA4, 0xFF));
			surf.fill_rect(Rect::new(cx + 5, cy + 10, 10, 1), Rgba8::new(0x70, 0x88, 0xA4, 0xFF));
		}
		WasmAppKind::TaskManager => {
			surf.fill_rect(Rect::new(cx, cy + 1, 20, 15), Rgba8::new(0x10, 0x24, 0x18, 0xFF));
			draw_line(surf, cx + 2, cy + 12, cx + 7, cy + 7, Rgba8::new(0x00, 0xF0, 0x48, 0xFF));
			draw_line(surf, cx + 7, cy + 7, cx + 12, cy + 11, Rgba8::new(0x00, 0xF0, 0x48, 0xFF));
			draw_line(surf, cx + 12, cy + 11, cx + 17, cy + 4, Rgba8::new(0x00, 0xF0, 0x48, 0xFF));
			draw_rect_outline(surf, Rect::new(cx, cy + 1, 20, 15), Rgba8::new(0x60, 0x90, 0x70, 0xFF));
		}
		WasmAppKind::Calculator => {
			surf.fill_rect(Rect::new(cx + 2, cy, 16, 16), Rgba8::new(0x38, 0x70, 0xA8, 0xFF));
			surf.fill_rect(Rect::new(cx + 4, cy + 2, 12, 4), Rgba8::new(0xE8, 0xF4, 0xFF, 0xFF));
			surf.fill_rect(Rect::new(cx + 4, cy + 8, 5, 3), Rgba8::new(0xD8, 0xE2, 0xEC, 0xFF));
			surf.fill_rect(Rect::new(cx + 11, cy + 8, 5, 3), Rgba8::new(0xD8, 0xE2, 0xEC, 0xFF));
			surf.fill_rect(Rect::new(cx + 4, cy + 12, 5, 3), Rgba8::new(0xD8, 0xE2, 0xEC, 0xFF));
			surf.fill_rect(Rect::new(cx + 11, cy + 12, 5, 3), Rgba8::new(0xF0, 0xA8, 0x30, 0xFF));
		}
		WasmAppKind::Paint => {
			surf.fill_rect(Rect::new(cx + 1, cy + 1, 18, 14), Rgba8::new(0xF8, 0xF4, 0xEE, 0xFF));
			surf.fill_rect(Rect::new(cx + 3, cy + 3, 5, 5), Rgba8::new(0xE0, 0x30, 0x40, 0xFF));
			surf.fill_rect(Rect::new(cx + 9, cy + 3, 5, 5), Rgba8::new(0x30, 0xA8, 0x48, 0xFF));
			surf.fill_rect(Rect::new(cx + 6, cy + 8, 6, 5), Rgba8::new(0x28, 0x70, 0xE0, 0xFF));
		}
		_ => {
			surf.fill_rect(Rect::new(cx + 2, cy + 2, 16, 14), app_dominant_color(app));
			draw_rect_outline(surf, Rect::new(cx + 2, cy + 2, 16, 14), Rgba8::new(0xFF, 0xFF, 0xFF, 0x80));
		}
	}
}

fn draw_pinned_taskbar_icon(surf: &mut Surface, r: Rect, app: WasmAppKind) {
	surf.fill_rect(r, Rgba8::new(0xFF, 0xFF, 0xFF, 0x1A));
	draw_taskbar_app_glyph(surf, r, app);
}

fn draw_start_menu(
	surf: &mut Surface,
	mr: Rect,
	edition: WindowsEdition,
	ed_name: &str,
	luna_engine: &LunaThemeEngine,
) {
	if edition == WindowsEdition::WinXp {
		// Exact Windows XP two-column Luna Start Menu using StartPanelMetrics.
		let sp = luna_engine.metrics().start_panel;
		let header_h = sp.header_height as i32;
		let footer_h = sp.footer_height as i32;
		let left_w = sp.left_col_width as i32;
		let body_y = mr.y + header_h;
		let body_h = (mr.h - header_h - footer_h).max(40);
		let footer_y = body_y + body_h;

		// Glossy Luna Blue user header gradient.
		for dy in 0..header_h {
			let t = (dy as u32 * 256) / (header_h.max(2) as u32 - 1);
			let col = rgb_to_rgba8(sp.header_grad_top.lerp(sp.header_grad_bottom, t));
			surf.fill_rect(Rect::new(mr.x, mr.y + dy, mr.w, 1), col);
		}
		// User avatar tile with white bevel border + "User" label with drop shadow.
		let av = (sp.avatar_size as i32 - 8).max(32);
		let av_rect = Rect::new(mr.x + 8, mr.y + (header_h - av) / 2, av, av);
		surf.fill_rect(av_rect, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
		surf.fill_rect(
			Rect::new(av_rect.x + 2, av_rect.y + 2, av - 4, av - 4),
			Rgba8::new(0x4C, 0x94, 0xE6, 0xFF),
		);
		surf.fill_rect(
			Rect::new(av_rect.x + av / 2 - 6, av_rect.y + 8, 12, 12),
			Rgba8::new(0xF6, 0xE2, 0xC8, 0xFF),
		);
		surf.fill_rect(
			Rect::new(av_rect.x + 7, av_rect.y + 22, av - 14, av - 26),
			Rgba8::new(0x1C, 0x52, 0xA8, 0xFF),
		);
		let ux = av_rect.x + av + 10;
		let uy = mr.y + (header_h - 12) / 2;
		draw_text(
			surf,
			ux + sp.header_text_shadow.offset_x.min(1),
			uy + sp.header_text_shadow.offset_y.min(1),
			"User",
			rgb_to_rgba8(sp.header_text_shadow.color),
		);
		draw_text(surf, ux, uy, "User", rgb_to_rgba8(sp.header_text_color));

		// Left white programs column (#FFFFFF).
		surf.fill_rect(Rect::new(mr.x, body_y, left_w, body_h), rgb_to_rgba8(sp.left_bg));
		let left_fg = rgb_to_rgba8(sp.left_text);
		for (i, (item, _)) in START_MENU_ITEMS.iter().enumerate() {
			let iy = body_y + 6 + (i as i32) * 28;
			if iy + 20 >= footer_y - 20 {
				break;
			}
			draw_text(surf, mr.x + 14, iy + 6, item, left_fg);
		}
		// Bottom "All Programs" row with green arrow.
		let ap_y = footer_y - 20;
		surf.fill_rect(Rect::new(mr.x + 10, ap_y - 3, left_w - 20, 1), Rgba8::new(0xD8, 0xDC, 0xE4, 0xFF));
		draw_text(surf, mr.x + 36, ap_y + 2, "All Programs", left_fg);
		let arrow_col = rgb_to_rgba8(sp.all_programs_arrow);
		for row in 0..7 {
			let half = if row <= 3 { row } else { 6 - row };
			surf.fill_rect(Rect::new(mr.x + 124, ap_y + 4 + row, half + 2, 1), arrow_col);
		}

		// Right light-blue Places column (#D3E5FA) with #95BDEE left divider.
		let right_x = mr.x + left_w;
		let right_w = (mr.w - left_w).max(40);
		surf.fill_rect(Rect::new(right_x, body_y, right_w, body_h), rgb_to_rgba8(sp.right_bg));
		surf.fill_rect(Rect::new(right_x, body_y, 1, body_h), rgb_to_rgba8(sp.right_left_border));
		let right_fg = rgb_to_rgba8(sp.right_text);
		let places = [
			"My Documents",
			"My Pictures",
			"My Computer",
			"Control Panel",
			"Command Prompt",
			"Task Manager",
		];
		for (i, p) in places.iter().enumerate() {
			let py = body_y + 6 + (i as i32) * 28;
			if py + 18 >= footer_y {
				break;
			}
			draw_text(surf, right_x + 12, py + 6, p, right_fg);
		}

		// Glossy Luna Blue footer gradient (Log Off / Turn Off Computer).
		for dy in 0..footer_h {
			let t = (dy as u32 * 256) / (footer_h.max(2) as u32 - 1);
			let col = rgb_to_rgba8(sp.footer_grad_top.lerp(sp.footer_grad_bottom, t));
			surf.fill_rect(Rect::new(mr.x, footer_y + dy, mr.w, 1), col);
		}
		let footer_fg = rgb_to_rgba8(sp.footer_text);
		let fy = footer_y + (footer_h - 14) / 2;
		// Log Off badge (amber) + label.
		let logoff_x = mr.x + mr.w - 196;
		surf.fill_rect(Rect::new(logoff_x, fy, 14, 14), Rgba8::new(0xE8, 0xA8, 0x20, 0xFF));
		draw_rect_outline(surf, Rect::new(logoff_x, fy, 14, 14), Rgba8::new(0xFF, 0xFF, 0xFF, 0xD0));
		draw_text(surf, logoff_x + 18, fy + 1, "Log Off", footer_fg);
		// Turn Off badge (red) + label.
		let shut_x = mr.x + mr.w - 114;
		surf.fill_rect(Rect::new(shut_x, fy, 14, 14), Rgba8::new(0xD8, 0x3C, 0x24, 0xFF));
		draw_rect_outline(surf, Rect::new(shut_x, fy, 14, 14), Rgba8::new(0xFF, 0xFF, 0xFF, 0xD0));
		draw_text(surf, shut_x + 18, fy + 1, "Turn Off", footer_fg);

		// Double outer Luna frame (#0A246A outer + #245EDC inner).
		draw_rect_outline(surf, mr, rgb_to_rgba8(sp.outer_frame_dark));
		draw_rect_outline(
			surf,
			Rect::new(mr.x + 1, mr.y + 1, (mr.w - 2).max(0), (mr.h - 2).max(0)),
			rgb_to_rgba8(sp.outer_frame_light),
		);
		return;
	}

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

	let work_h = (height as i32 - taskbar_height_for(edition) - 8).max(160);
	let cell_w = 75;
	let cell_h = 75;
	let rows = (work_h / cell_h).max(1) as usize;
	defs.into_iter()
		.enumerate()
		.map(|(i, (label, app))| {
			let col = (i / rows) as i32;
			let row = (i % rows) as i32;
			DesktopIcon {
				label,
				app,
				rect: Rect::new(4 + col * cell_w, 4 + row * cell_h, cell_w - 2, cell_h - 2),
				selected: false,
			}
		})
		.collect()
}

fn classic_desktop_tint(edition: WindowsEdition) -> Rgba8 {
	match edition {
		WindowsEdition::Win31 => Rgba8::new(0xC0, 0xC0, 0xC0, 0xFF),
		WindowsEdition::Win2000 => Rgba8::new(0x3A, 0x6E, 0xA5, 0xFF),
		_ => Rgba8::new(0x00, 0x80, 0x80, 0xFF),
	}
}

fn wrap_icon_label(label: &str, max_w: i32) -> (String, Option<String>) {
	if measure_text(label) <= max_w {
		return (label.to_string(), None);
	}
	if let Some(sp) = label.find(' ') {
		let l1 = truncate_to_width(&label[..sp], max_w);
		let l2 = truncate_to_width(label[sp + 1..].trim(), max_w);
		return (l1, Some(l2));
	}
	(truncate_to_width(label, max_w), None)
}

fn draw_desktop_icon(surf: &mut Surface, icon: &DesktopIcon, edition: WindowsEdition) {
	let is_classic = matches!(
		edition,
		WindowsEdition::Win31
			| WindowsEdition::Win95
			| WindowsEdition::Win98
			| WindowsEdition::WinMe
			| WindowsEdition::WinNt4
			| WindowsEdition::Win2000
	);
	if icon.selected && !is_classic {
		for y in icon.rect.y..(icon.rect.y + icon.rect.h) {
			for x in icon.rect.x..(icon.rect.x + icon.rect.w) {
				surf.blend_pixel(x, y, Rgba8::new(0x32, 0x7A, 0xD4, 0x70));
			}
		}
		draw_rect_outline(surf, icon.rect, Rgba8::new(0xA8, 0xD2, 0xFF, 0xD8));
	}
	let ix = icon.rect.x + (icon.rect.w - 32) / 2;
	let iy = icon.rect.y + 4;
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
	surf.fill_rect(Rect::new(ix, iy, 32, 28), badge_col);
	surf.fill_rect(Rect::new(ix + 2, iy + 2, 28, 4), Rgba8::new(0xFF, 0xFF, 0xFF, 0x70));
	draw_rect_outline(surf, Rect::new(ix, iy, 32, 28), Rgba8::new(0x10, 0x18, 0x24, 0xA0));

	let (line1, line2) = wrap_icon_label(icon.label, icon.rect.w - 4);
	let lines: [&str; 2] = [&line1, line2.as_deref().unwrap_or("")];
	let line_count = if line2.is_some() { 2 } else { 1 };
	let base_y = icon.rect.y + 38;

	for (row_idx, text) in lines.iter().take(line_count).enumerate() {
		let lw = measure_text(text);
		let lx = icon.rect.x + ((icon.rect.w - lw) / 2).max(2);
		let ly = base_y + (row_idx as i32) * 13;
		if is_classic {
			// Classic: clean solid desktop-tint label background (no drop shadow).
			let label_bg = if icon.selected {
				Rgba8::new(0x00, 0x00, 0x80, 0xFF)
			} else {
				classic_desktop_tint(edition)
			};
			let label_fg = if matches!(edition, WindowsEdition::Win31) && !icon.selected {
				Rgba8::new(0x00, 0x00, 0x00, 0xFF)
			} else {
				Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF)
			};
			let box_r = Rect::new((lx - 2).max(icon.rect.x), ly - 1, (lw + 4).min(icon.rect.w), 12);
			surf.fill_rect(box_r, label_bg);
			draw_text(surf, lx, ly, text, label_fg);
		} else {
			// XP / Vista / 7 / 8 / 10 / 11: crisp 1px soft alpha-blended drop shadow.
			draw_text(surf, lx + 1, ly + 1, text, Rgba8::new(0x00, 0x00, 0x00, 0xB8));
			draw_text(surf, lx, ly, text, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
		}
	}
}

#[allow(clippy::too_many_arguments)]
fn render_window_client(
	surf: &mut Surface,
	cr: Rect,
	win: &NativeWasmWindow,
	edition: WindowsEdition,
	luna_engine: &LunaThemeEngine,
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
			surf.fill_rect(cr, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
			let toolbar_bg = if edition == WindowsEdition::WinXp {
				rgb_to_rgba8(luna_engine.metrics().sys_colors.btn_face)
			} else {
				Rgba8::new(0xEA, 0xEE, 0xF4, 0xFF)
			};
			surf.fill_rect(Rect::new(cr.x, cr.y, cr.w, 30), toolbar_bg);
			let up_rect = Rect::new(cr.x + 6, cr.y + 4, 48, 22);
			if edition == WindowsEdition::WinXp {
				blit_luna_sprite(surf, luna_engine, LunaPart::BpPushButton, LunaPartState::Normal, up_rect);
			} else {
				surf.fill_rect(up_rect, Rgba8::new(0xD4, 0xDC, 0xE8, 0xFF));
			}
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

			let mut list_x = cr.x;
			let mut list_w = cr.w;

			// Authentic Windows XP Common Tasks blue left pane in Explorer.
			if edition == WindowsEdition::WinXp && cr.w >= 340 {
				let eb = luna_engine.metrics().explorer_bar;
				let pane_w = 172.min(cr.w / 3);
				let pane_y = cr.y + 30;
				let pane_h = (cr.h - 30).max(0);
				for dy in 0..pane_h {
					let t = (dy as u32 * 256) / (pane_h.max(2) as u32 - 1);
					let col = rgb_to_rgba8(eb.pane_backdrop_top.lerp(eb.pane_backdrop_bottom, t));
					surf.fill_rect(Rect::new(cr.x, pane_y + dy, pane_w, 1), col);
				}

				let card_x = cr.x + 8;
				let card_w = (pane_w - 16).max(60);

				// Special group card: "System Tasks"
				if pane_h >= 108 {
					let head1 = Rect::new(card_x, pane_y + 10, card_w, 24);
					blit_luna_sprite(
						surf,
						luna_engine,
						LunaPart::EbpSpecialGroupHead,
						LunaPartState::Normal,
						head1,
					);
					draw_text(
						surf,
						head1.x + 8,
						head1.y + 6,
						"System Tasks",
						rgb_to_rgba8(eb.special_head_text),
					);
					let body1 = Rect::new(card_x, head1.y + head1.h, card_w, 64);
					surf.fill_rect(body1, rgb_to_rgba8(eb.special_body_bg));
					draw_rect_outline(surf, body1, rgb_to_rgba8(eb.special_body_border));
					let spec_fg = rgb_to_rgba8(eb.special_body_text);
					for (i, label) in ["View system info", "Add or remove", "Change a setting"]
						.iter()
						.enumerate()
					{
						draw_text(surf, body1.x + 10, body1.y + 8 + (i as i32) * 18, label, spec_fg);
					}
				}

				// Normal group card: "Other Places"
				if pane_h >= 224 {
					let head2 = Rect::new(card_x, pane_y + 110, card_w, 24);
					blit_luna_sprite(
						surf,
						luna_engine,
						LunaPart::EbpNormalGroupHead,
						LunaPartState::Normal,
						head2,
					);
					draw_text(
						surf,
						head2.x + 8,
						head2.y + 6,
						"Other Places",
						rgb_to_rgba8(eb.normal_head_text),
					);
					let body2 = Rect::new(card_x, head2.y + head2.h, card_w, 82);
					surf.fill_rect(body2, rgb_to_rgba8(eb.normal_body_bg));
					draw_rect_outline(surf, body2, rgb_to_rgba8(eb.normal_body_border));
					let norm_fg = rgb_to_rgba8(eb.normal_body_text);
					for (i, label) in ["My Computer", "Local Disk (C:)", "Windows", "Control Panel"]
						.iter()
						.enumerate()
					{
						draw_text(surf, body2.x + 10, body2.y + 8 + (i as i32) * 18, label, norm_fg);
					}
				}

				list_x = cr.x + pane_w;
				list_w = (cr.w - pane_w).max(40);
			}

			let entries = win.explorer_loc.entries();
			for (i, (name, detail, _)) in entries.iter().enumerate() {
				let ry = cr.y + 38 + (i as i32) * 24;
				if ry + 20 >= cr.y + cr.h {
					break;
				}
				if i == win.selected_row {
					let sel_bg = if edition == WindowsEdition::WinXp {
						rgb_to_rgba8(luna_engine.metrics().sys_colors.highlight)
					} else {
						Rgba8::new(0xD8, 0xEA, 0xFC, 0xFF)
					};
					surf.fill_rect(Rect::new(list_x + 6, ry, (list_w - 12).max(20), 22), sel_bg);
				}
				let row_fg = if i == win.selected_row && edition == WindowsEdition::WinXp {
					rgb_to_rgba8(luna_engine.metrics().sys_colors.highlight_text)
				} else {
					Rgba8::new(0x16, 0x16, 0x16, 0xFF)
				};
				let row_text = truncate_to_width(&format!("{}  -  {}", name, detail), (list_w - 24).max(40));
				draw_text(surf, list_x + 14, ry + 5, &row_text, row_fg);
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
						if color.a == 0xFF {
							surf.set_pixel(x + col, y + row as i32, color);
						} else {
							surf.blend_pixel(x + col, y + row as i32, color);
						}
					}
				}
			}
		}
		x += adv as i32;
	}
}

fn draw_text_bold(surf: &mut Surface, x: i32, y: i32, text: &str, color: Rgba8) {
	draw_text(surf, x, y, text, color);
	draw_text(surf, x + 1, y, text, color);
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

	#[test]
	fn winxp_luna_exact_chrome_taskbar_start_menu_and_explorer_pane() {
		let mut host = NativeWinWasm::new(WindowsEdition::WinXp, 800, 600);
		host.launch("explorer.exe");
		host.render_internal();

		let tb_y = 600 - 30;
		// 98x30 green Start button: strong green channel at (76, tb_y + 15) inside the glossy pill.
		let start_px = host.framebuffer.get_pixel(76, tb_y + 15);
		assert!(
			start_px.g > start_px.r && start_px.g > start_px.b,
			"XP Luna Start button should be green, got {start_px:?}"
		);

		// #245EDC glossy blue taskbar body at (400, tb_y + 15).
		let tb_px = host.framebuffer.get_pixel(400, tb_y + 15);
		assert!(
			tb_px.b > 150 && tb_px.b > tb_px.r + 80,
			"XP Luna taskbar should be glossy blue, got {tb_px:?}"
		);

		// #0F8FEF light-blue system tray well on far right.
		let tray_px = host.framebuffer.get_pixel(790, tb_y + 15);
		assert!(
			tray_px.b > 180 && tray_px.g > 110,
			"XP Luna tray well should be light blue, got {tray_px:?}"
		);

		// Explorer window has Luna 21x21 caption buttons and Common Tasks blue left pane.
		let exp = host.windows.last().expect("explorer window");
		let m = host.window_chrome_metrics(exp.bounds, exp.maximized);
		assert_eq!(m.close_btn.w, 21);
		assert_eq!(m.close_btn.h, 21);
		assert_eq!(m.titlebar_height, 30);
		let pane_px = host.framebuffer.get_pixel(m.client_rect.x + 2, m.client_rect.y + 40);
		assert!(
			pane_px.b > pane_px.r + 40,
			"XP Explorer Common Tasks left pane should be blue, got {pane_px:?}"
		);

		// Click Start button to open 380px 2-column Luna Start Menu.
		assert!(host.handle_mouse(40, tb_y + 15, 1));
		assert!(host.start_open);
		host.render_internal();
		let mr = host.start_menu_rect(tb_y);
		assert_eq!(mr.w, 380);
		let left_px = host.framebuffer.get_pixel(mr.x + 20, mr.y + 70);
		let right_px = host.framebuffer.get_pixel(mr.x + 300, mr.y + 70);
		assert!(left_px.r > 240 && left_px.g > 240 && left_px.b > 240);
		assert!(right_px.b > right_px.r, "Luna right column should be light blue, got {right_px:?}");
	}

	#[test]
	fn win7_and_vista_udwm_exact_glass_caption_and_superbar() {
		for ed in [WindowsEdition::Win7, WindowsEdition::WinVista] {
			let mut host = NativeWinWasm::new(ed, 800, 600);
			let tb_y = 600 - WIN7_TASKBAR_HEIGHT;
			let win = host.windows[0].clone();
			let m = Win7FrameMetrics::compute(win.bounds, win.maximized);
			assert_eq!(m.min_btn.w, 26);
			assert_eq!(m.max_btn.w, 26);
			assert_eq!(m.close_btn.w, 44);

			// Hover Close button -> triggers dirty and renders bright crimson glow.
			let close_before = host.framebuffer.get_pixel(m.close_btn.x + 8, m.close_btn.y + 12);
			assert!(host.handle_mouse(m.close_btn.x + 8, m.close_btn.y + 12, 0));
			host.render_internal();
			let close_hover = host.framebuffer.get_pixel(m.close_btn.x + 8, m.close_btn.y + 12);
			assert!(
				close_hover.r > close_before.r && close_hover.r > close_hover.b + 60,
				"hovered Win7 Close pill should glow crimson: before={close_before:?} hover={close_hover:?}"
			);

			// Clicking 15px Show Desktop sliver toggles minimize-all / restore-all.
			assert!(host.handle_mouse(795, tb_y + 20, 1));
			assert!(host.windows.iter().all(|w| w.minimized));
			assert!(host.handle_mouse(795, tb_y + 20, 0));
			assert!(host.handle_mouse(795, tb_y + 20, 1));
			assert!(host.windows.iter().all(|w| !w.minimized));
		}
	}

	#[test]
	fn wave253_classic_start_button_borders_and_75x75_icon_grid() {
		let mut host = NativeWinWasm::new(WindowsEdition::Win98, 800, 600);
		let tb_h = taskbar_height_for(WindowsEdition::Win98);
		let tb_y = 600 - tb_h;
		let sr = host.start_button_rect(tb_y, tb_h);
		assert_eq!(sr.w, 54);
		assert_eq!(sr.h, 22);

		// Top-left outer bevel is white; bottom-right outer bevel is black.
		assert_eq!(host.framebuffer.get_pixel(sr.x, sr.y), Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
		assert_eq!(
			host.framebuffer.get_pixel(sr.x + sr.w - 1, sr.y + sr.h - 1),
			Rgba8::new(0x00, 0x00, 0x00, 0xFF)
		);
		// Classic 16x16 4-color flag top-left pane (red) inside Start button.
		let flag_red = host.framebuffer.get_pixel(sr.x + 9, sr.y + 7);
		assert!(flag_red.r > 180 && flag_red.g < 60, "expected red flag pane, got {flag_red:?}");

		// Uncut 4px Classic window borders.
		let win = host.windows[0].clone();
		let m = host.window_chrome_metrics(win.bounds, false);
		assert_eq!(m.client_rect.x - win.bounds.x, 4);
		assert_eq!((win.bounds.x + win.bounds.w) - (m.client_rect.x + m.client_rect.w), 4);
		assert_eq!((win.bounds.y + win.bounds.h) - (m.client_rect.y + m.client_rect.h), 4);

		// 75x75 desktop icon grid spacing.
		assert!(host.desktop_icons.len() >= 2);
		assert_eq!(host.desktop_icons[1].rect.y - host.desktop_icons[0].rect.y, 75);
		assert_eq!(host.desktop_icons[0].rect.w, 73);
		assert_eq!(host.desktop_icons[0].rect.h, 73);
		host.render_internal();
	}

	#[test]
	fn wave253_win7_smooth_elliptical_title_glow_no_white_square() {
		// Render elliptical glow directly onto a dark backdrop and verify smooth falloff
		// with zero white square at bounding box corners.
		let mut surf = Surface::new(320, 60, Rgba8::new(0x18, 0x38, 0x60, 0xFF));
		let clip = Rect::new(2, 2, 316, 30);
		draw_win7_elliptical_title_glow(&mut surf, 32, 10, "Command Prompt", true, clip);
		let tw = measure_text("Command Prompt");
		let center_px = surf.get_pixel(32 + tw / 2, 15);
		let corner_px = surf.get_pixel(32 - 17, 3);
		assert!(
			center_px.r > 150 && center_px.g > 150 && center_px.b > 170,
			"center of elliptical glow should be bright, got {center_px:?}"
		);
		assert_eq!(
			corner_px,
			Rgba8::new(0x18, 0x38, 0x60, 0xFF),
			"outer corner outside ellipse must remain untouched (no white square), got {corner_px:?}"
		);
	}

	#[test]
	fn wave253_tray_chevron_7x4_and_interactive_flyouts() {
		for ed in [
			WindowsEdition::Win98,
			WindowsEdition::WinXp,
			WindowsEdition::Win7,
			WindowsEdition::Win10,
			WindowsEdition::Win11,
		] {
			let mut host = NativeWinWasm::new(ed, 800, 600);
			let tb_h = taskbar_height_for(ed);
			let tb_y = 600 - tb_h;
			let tray = host.tray_metrics(tb_y, tb_h);

			// Verify 7x4 1px crisp tray chevron apex pixel exists and matches era foreground.
			let x0 = tray.chevron.x + (tray.chevron.w - 7) / 2;
			let y0 = tray.chevron.y + (tray.chevron.h - 4) / 2;
			let apex = host.framebuffer.get_pixel(x0 + 3, y0);
			let left_base = host.framebuffer.get_pixel(x0, y0 + 3);
			let right_base = host.framebuffer.get_pixel(x0 + 6, y0 + 3);
			assert_eq!(apex, left_base, "chevron apex and left base should match on {ed:?}");
			assert_eq!(apex, right_base, "chevron apex and right base should match on {ed:?}");

			// Click Volume tray icon -> opens Volume flyout -> click Mute -> toggles muted.
			assert!(host.handle_mouse(tray.volume.x + 4, tray.volume.y + 4, 1));
			assert_eq!(host.active_flyout, TrayFlyout::Volume);
			assert!(host.handle_mouse(tray.volume.x + 4, tray.volume.y + 4, 0));
			host.render_internal();
			let vol_fr = host.tray_flyout_rect(tb_y, tb_h);
			assert!(!host.volume_muted);
			assert!(host.handle_mouse(vol_fr.x + vol_fr.w / 2, vol_fr.y + 162, 1));
			assert!(host.volume_muted);
			assert!(host.handle_mouse(vol_fr.x + vol_fr.w / 2, vol_fr.y + 162, 0));

			// Click Network tray icon -> opens Network flyout -> click Disconnect.
			assert!(host.handle_mouse(tray.network.x + 4, tray.network.y + 4, 1));
			assert_eq!(host.active_flyout, TrayFlyout::Network);
			assert!(host.handle_mouse(tray.network.x + 4, tray.network.y + 4, 0));
			host.render_internal();
			let net_fr = host.tray_flyout_rect(tb_y, tb_h);
			assert!(host.wifi_connected);
			assert!(host.handle_mouse(net_fr.x + net_fr.w / 2, net_fr.y + 162, 1));
			assert!(!host.wifi_connected);
			assert!(host.handle_mouse(net_fr.x + net_fr.w / 2, net_fr.y + 162, 0));

			// Click Clock -> opens Clock/Calendar flyout -> Esc closes it.
			assert!(host.handle_mouse(tray.clock.x + 8, tray.clock.y + 6, 1));
			assert_eq!(host.active_flyout, TrayFlyout::Clock);
			host.render_internal();
			assert!(host.handle_key(0x01, true));
			assert_eq!(host.active_flyout, TrayFlyout::None);
		}
	}
}
